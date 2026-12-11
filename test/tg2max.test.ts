import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  desktopTextToMarkdown,
  importDesktopExport,
  JsonStateStore,
  MaxChannelClient,
  parseRatePerMin,
  processTelegramUpdates,
  TelegramClient,
  tgEntitiesToMarkdown,
} from '../src/index.js';
import type { TelegramUpdate } from '../src/clients.js';

describe('formatting conversion', () => {
  it('converts Telegram Bot API entities to MAX Markdown', () => {
    const text = 'Hello bold italic code link';
    const md = tgEntitiesToMarkdown(text, [
      { type: 'bold', offset: 6, length: 4 },
      { type: 'italic', offset: 11, length: 6 },
      { type: 'code', offset: 18, length: 4 },
      { type: 'text_link', offset: 23, length: 4, url: 'https://example.test' },
    ]);
    expect(md).toBe('Hello **bold** *italic* `code` [link](https://example.test)');
  });

  it('converts Telegram Desktop export mixed text arrays to Markdown', () => {
    const md = desktopTextToMarkdown([
      { type: 'bold', text: 'Title' },
      ': see ',
      { type: 'text_link', text: 'guide', href: 'https://example.test/g' },
      ' and ',
      { type: 'code', text: 'cli' },
    ]);
    expect(md).toBe('**Title**: see [guide](https://example.test/g) and `cli`');
  });

  it('parses rate strings', () => {
    expect(parseRatePerMin('20/min')).toBe(3000);
    expect(parseRatePerMin('60/min')).toBe(1000);
    expect(() => parseRatePerMin('fast')).toThrow();
  });
});

describe('watch pipeline: text, photo, album, edit, and idempotency', () => {
  it('mirrors text, photo, album as grouped attachments, and edits mirrored post', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tg2max-test-'));
    try {
      const state = new JsonStateStore(join(tmpDir, 'state.json'));
      const sentPayloads: Array<{ method: string; url: string; body?: unknown }> = [];
      let midCounter = 0;

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        if (url.includes('/getFile')) {
          return new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/pic.jpg' } }));
        }
        if (url.includes('/file/bot')) {
          return new Response(new Uint8Array([1, 2, 3, 4]));
        }
        if (url.includes('/uploads')) {
          return new Response(JSON.stringify({ url: 'https://upload.max.test/put', token: 'up-tok' }));
        }
        if (url === 'https://upload.max.test/put') {
          return new Response(JSON.stringify({ photos: { p1: { token: 'img-tok' } } }));
        }
        if (url.includes('/messages')) {
          const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
          sentPayloads.push({ method, url, body: parsedBody });
          if (method === 'POST') {
            midCounter += 1;
            return new Response(JSON.stringify({ message: { body: { mid: `max-${midCounter}` } } }));
          }
          return new Response(JSON.stringify({ success: true }));
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof globalThis.fetch;

      const tg = new TelegramClient({ token: 'synthetic-tg', fetch: mockFetch });
      const max = new MaxChannelClient({
        token: 'synthetic-max',
        chatId: -100,
        fetch: mockFetch,
        sleep: async () => {},
      });

      const updates: TelegramUpdate[] = [
        {
          update_id: 1,
          channel_post: {
            message_id: 10,
            date: 1700000000,
            chat: { id: -500, username: 'mychannel' },
            text: 'Hello world',
            entities: [{ type: 'bold', offset: 0, length: 5 }],
          },
        },
        {
          update_id: 2,
          channel_post: {
            message_id: 11,
            date: 1700000001,
            chat: { id: -500, username: 'mychannel' },
            caption: 'Album caption',
            media_group_id: 'grp-1',
            photo: [{ file_id: 'f1', width: 100, height: 100 }],
          },
        },
        {
          update_id: 3,
          channel_post: {
            message_id: 12,
            date: 1700000002,
            chat: { id: -500, username: 'mychannel' },
            media_group_id: 'grp-1',
            photo: [{ file_id: 'f2', width: 100, height: 100 }],
          },
        },
        {
          update_id: 4,
          edited_channel_post: {
            message_id: 10,
            date: 1700000003,
            chat: { id: -500, username: 'mychannel' },
            text: 'Hello edited',
          },
        },
      ];

      const res = await processTelegramUpdates(updates, { tg, max, state, channelFilter: '@mychannel' });
      expect(res).toEqual({ sent: 2, edited: 1, skipped: 0 });

      // Post 1: formatted text
      expect(sentPayloads[0].method).toBe('POST');
      expect((sentPayloads[0].body as { text: string }).text).toBe('**Hello** world');

      // Post 2: grouped album with 2 image attachments
      expect(sentPayloads[1].method).toBe('POST');
      expect((sentPayloads[1].body as { text: string; attachments: unknown[] }).text).toBe('Album caption');
      expect((sentPayloads[1].body as { attachments: unknown[] }).attachments).toHaveLength(2);

      // Edit: PUT /messages?message_id=max-1
      expect(sentPayloads[2].method).toBe('PUT');
      expect(sentPayloads[2].url).toContain('message_id=max-1');

      // Re-running the same post updates must be idempotent (sent=0)
      const second = await processTelegramUpdates(updates.slice(0, 3), { tg, max, state, channelFilter: '@mychannel' });
      expect(second.sent).toBe(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('importDesktopExport (20-post fixture & idempotency)', () => {
  it('imports 19 regular messages (skips 1 service), uploads photo, retries 429, and is idempotent on restart', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tg2max-import-'));
    try {
      const statePath = join(tmpDir, 'state.json');
      const state = new JsonStateStore(statePath);
      let postCalls = 0;
      let rateLimitedOnce = false;

      const mockFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/uploads')) {
          return new Response(JSON.stringify({ url: 'https://upload.max.test/put', token: 't' }));
        }
        if (url === 'https://upload.max.test/put') {
          return new Response(JSON.stringify({ ok: true }));
        }
        if (url.includes('/messages')) {
          if (!rateLimitedOnce) {
            rateLimitedOnce = true;
            return new Response('slow down', { status: 429 });
          }
          postCalls += 1;
          return new Response(JSON.stringify({ message: { body: { mid: `m-${postCalls}` } } }));
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof globalThis.fetch;

      const max = new MaxChannelClient({
        token: 'synthetic-max',
        chatId: -200,
        fetch: mockFetch,
        sleep: async () => {},
      });

      const fixturePath = join(process.cwd(), 'test', 'fixtures', 'result.json');
      const firstRun = await importDesktopExport({
        exportPath: fixturePath,
        max,
        state,
        rate: '60/min',
        sleep: async () => {},
      });
      expect(firstRun).toEqual({ imported: 19, skipped: 1 });
      expect(postCalls).toBe(19);

      // Simulate restart by reloading state from disk
      const reloadedState = new JsonStateStore(statePath);
      const secondRun = await importDesktopExport({
        exportPath: fixturePath,
        max,
        state: reloadedState,
        rate: '60/min',
        sleep: async () => {},
      });
      expect(secondRun).toEqual({ imported: 0, skipped: 20 });
      expect(postCalls).toBe(19);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('filters messages by --from-date', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'tg2max-date-'));
    try {
      const state = new JsonStateStore(join(tmpDir, 'state.json'));
      const mockFetch = (async () =>
        new Response(JSON.stringify({ message: { body: { mid: 'm-1' } } }))) as typeof globalThis.fetch;
      const max = new MaxChannelClient({ token: 'synthetic', chatId: -200, fetch: mockFetch, sleep: async () => {} });

      const fixturePath = join(process.cwd(), 'test', 'fixtures', 'result.json');
      const res = await importDesktopExport({
        exportPath: fixturePath,
        max,
        state,
        fromDate: '2026-01-18T00:00:00',
        sleep: async () => {},
      });
      expect(res.imported).toBe(3); // Jan 18, 19, 20
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('markdown escaping of literal characters', () => {
  it('escapes formatting characters in plain Telegram text and keeps entities intact', () => {
    expect(tgEntitiesToMarkdown('2*3*4 and snake_case', undefined)).toBe('2\\*3\\*4 and snake\\_case');
    expect(tgEntitiesToMarkdown('a_b bold c*', [{ type: 'bold', offset: 4, length: 4 }])).toBe('a\\_b **bold** c\\*');
  });
  it('does not escape inside code', () => {
    expect(tgEntitiesToMarkdown('x_y', [{ type: 'code', offset: 0, length: 3 }])).toBe('`x_y`');
  });
  it('escapes plain strings in Telegram Desktop exports', () => {
    expect(desktopTextToMarkdown(['a*b ', { type: 'bold', text: 'c' }])).toBe('a\\*b **c**');
  });
});
