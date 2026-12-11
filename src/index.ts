import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  MaxChannelClient,
  TelegramClient,
  type MaxAttachment,
  type MaxUploadType,
  type TelegramMessage,
  type TelegramUpdate,
} from './clients.js';
import { desktopTextToMarkdown, tgEntitiesToMarkdown, type DesktopText } from './format.js';
import { JsonStateStore } from './state.js';

export { desktopTextToMarkdown, tgEntitiesToMarkdown } from './format.js';
export { JsonStateStore } from './state.js';
export { MaxChannelClient, TelegramClient } from './clients.js';

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

const defaultLogger: Logger = {
  info: (m) => console.log(`[INFO] ${m}`),
  warn: (m) => console.warn(`[WARN] ${m}`),
  error: (m) => console.error(`[ERROR] ${m}`),
};

export function parseRatePerMin(rateStr: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*\/\s*min$/i.exec(rateStr.trim());
  if (!match) {
    throw new Error(`Invalid rate format "${rateStr}". Expected "<number>/min", e.g. "20/min".`);
  }
  const perMin = Number(match[1]);
  if (!Number.isFinite(perMin) || perMin <= 0) {
    throw new Error(`Rate must be positive: "${rateStr}"`);
  }
  return Math.ceil(60_000 / perMin);
}

function matchesChannel(msg: TelegramMessage, channelFilter?: string): boolean {
  if (!channelFilter) return true;
  const clean = channelFilter.trim().replace(/^@/, '').toLowerCase();
  if (String(msg.chat.id) === clean) return true;
  if (msg.chat.username && msg.chat.username.toLowerCase() === clean) return true;
  return false;
}

async function uploadTelegramMedia(
  tg: TelegramClient,
  max: MaxChannelClient,
  msg: TelegramMessage,
): Promise<MaxAttachment | null> {
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    const file = await tg.downloadFile(largest.file_id);
    return max.uploadMedia('image', file.data, file.fileName);
  }
  if (msg.video) {
    const file = await tg.downloadFile(msg.video.file_id);
    return max.uploadMedia('video', file.data, msg.video.file_name ?? file.fileName);
  }
  if (msg.document) {
    const file = await tg.downloadFile(msg.document.file_id);
    return max.uploadMedia('file', file.data, msg.document.file_name ?? file.fileName);
  }
  return null;
}

/**
 * Processes a batch of Telegram updates (channel_post & edited_channel_post),
 * grouping albums by media_group_id and persisting idempotent state.
 */
export async function processTelegramUpdates(
  updates: readonly TelegramUpdate[],
  deps: {
    tg: TelegramClient;
    max: MaxChannelClient;
    state: JsonStateStore;
    channelFilter?: string;
    logger?: Logger;
  },
): Promise<{ sent: number; edited: number; skipped: number }> {
  const logger = deps.logger ?? defaultLogger;
  let sent = 0;
  let edited = 0;
  let skipped = 0;

  // Group album posts within this batch by media_group_id
  const albums = new Map<string, TelegramMessage[]>();
  const orderedEvents: Array<{ kind: 'single' | 'album' | 'edit'; msg?: TelegramMessage; groupId?: string }> = [];

  for (const upd of updates) {
    if (upd.channel_post) {
      const msg = upd.channel_post;
      if (!matchesChannel(msg, deps.channelFilter)) {
        skipped += 1;
      } else if (msg.media_group_id) {
        let group = albums.get(msg.media_group_id);
        if (!group) {
          group = [];
          albums.set(msg.media_group_id, group);
          orderedEvents.push({ kind: 'album', groupId: msg.media_group_id });
        }
        group.push(msg);
      } else {
        orderedEvents.push({ kind: 'single', msg });
      }
    } else if (upd.edited_channel_post) {
      const msg = upd.edited_channel_post;
      if (!matchesChannel(msg, deps.channelFilter)) {
        skipped += 1;
      } else {
        orderedEvents.push({ kind: 'edit', msg });
      }
    }
    deps.state.setLastUpdateId(upd.update_id);
  }

  for (const ev of orderedEvents) {
    if (ev.kind === 'single' && ev.msg) {
      const msg = ev.msg;
      if (deps.state.hasMirrored(msg.message_id)) {
        skipped += 1;
        continue;
      }
      const rawText = msg.text ?? msg.caption ?? '';
      const entities = msg.text ? msg.entities : msg.caption_entities;
      const md = tgEntitiesToMarkdown(rawText, entities);
      const attachment = await uploadTelegramMedia(deps.tg, deps.max, msg);
      const maxMid = await deps.max.sendMessage(md, attachment ? [attachment] : undefined);
      deps.state.setMapping(msg.message_id, maxMid);
      sent += 1;
    } else if (ev.kind === 'album' && ev.groupId) {
      const group = albums.get(ev.groupId) ?? [];
      if (group.length === 0 || group.every((m) => deps.state.hasMirrored(m.message_id))) {
        skipped += group.length;
        continue;
      }
      const captionMsg = group.find((m) => Boolean(m.caption || m.text));
      const md = captionMsg
        ? tgEntitiesToMarkdown(
            captionMsg.caption ?? captionMsg.text ?? '',
            captionMsg.caption ? captionMsg.caption_entities : captionMsg.entities,
          )
        : '';
      const attachments: MaxAttachment[] = [];
      for (const m of group) {
        const att = await uploadTelegramMedia(deps.tg, deps.max, m);
        if (att) attachments.push(att);
      }
      const maxMid = await deps.max.sendMessage(md, attachments);
      for (const m of group) {
        deps.state.setMapping(m.message_id, maxMid);
      }
      sent += 1;
    } else if (ev.kind === 'edit' && ev.msg) {
      const msg = ev.msg;
      const maxMid = deps.state.getMaxMessageId(msg.message_id);
      if (!maxMid) {
        logger.warn(`Skipping edit for unmirrored Telegram message ${msg.message_id}`);
        skipped += 1;
        continue;
      }
      const rawText = msg.text ?? msg.caption ?? '';
      const entities = msg.text ? msg.entities : msg.caption_entities;
      const md = tgEntitiesToMarkdown(rawText, entities);
      await deps.max.editMessage(maxMid, md);
      edited += 1;
    }
  }

  return { sent, edited, skipped };
}

export interface DesktopExportMessage {
  id: number;
  type: string;
  date: string;
  text?: DesktopText;
  photo?: string;
  file?: string;
  media_type?: string;
}

export interface DesktopExportFile {
  name?: string;
  messages: DesktopExportMessage[];
}

/**
 * Imports historical posts from a Telegram Desktop result.json export file.
 * Idempotent: skips any message ID already recorded in JsonStateStore.
 */
export async function importDesktopExport(opts: {
  exportPath: string;
  max: MaxChannelClient;
  state: JsonStateStore;
  fromDate?: string;
  rate?: string;
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
}): Promise<{ imported: number; skipped: number }> {
  const logger = opts.logger ?? defaultLogger;
  const delayMs = parseRatePerMin(opts.rate ?? '20/min');
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const fromTs = opts.fromDate ? Date.parse(opts.fromDate) : Number.NEGATIVE_INFINITY;
  if (opts.fromDate && Number.isNaN(fromTs)) {
    throw new Error(`Invalid --from-date value: "${opts.fromDate}"`);
  }

  const raw = readFileSync(opts.exportPath, 'utf8');
  const parsed = JSON.parse(raw) as DesktopExportFile;
  const baseDir = dirname(opts.exportPath);

  let imported = 0;
  let skipped = 0;

  for (const msg of parsed.messages) {
    if (msg.type !== 'message') {
      skipped += 1;
      continue;
    }
    const msgTs = Date.parse(msg.date);
    if (!Number.isNaN(msgTs) && msgTs < fromTs) {
      skipped += 1;
      continue;
    }
    if (depsAlreadyMirrored(opts.state, msg.id)) {
      skipped += 1;
      continue;
    }

    const md = desktopTextToMarkdown(msg.text);
    const attachments: MaxAttachment[] = [];

    const mediaRel = msg.photo ?? msg.file;
    if (mediaRel) {
      const absMedia = resolve(baseDir, mediaRel);
      if (existsSync(absMedia)) {
        const bytes = new Uint8Array(readFileSync(absMedia));
        const uploadType: MaxUploadType = msg.photo
          ? 'image'
          : msg.media_type === 'video_file'
            ? 'video'
            : 'file';
        const att = await opts.max.uploadMedia(uploadType, bytes, mediaRel.split('/').pop() || 'media.bin');
        attachments.push(att);
      } else {
        logger.warn(`Media file not found for export post ${msg.id}: ${mediaRel}`);
      }
    }

    if (!md && attachments.length === 0) {
      skipped += 1;
      continue;
    }

    if (imported > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    const maxMid = await opts.max.sendMessage(md, attachments.length > 0 ? attachments : undefined);
    opts.state.setMapping(msg.id, maxMid);
    imported += 1;
  }

  return { imported, skipped };
}

function depsAlreadyMirrored(state: JsonStateStore, id: number): boolean {
  return state.hasMirrored(id);
}

export function startHealthServer(port: number, getStats: () => Record<string, unknown>): Server {
  const server = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ...getStats() }));
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  server.listen(port, '127.0.0.1');
  return server;
}
