import type { TelegramEntity } from './format.js';

export type MaxUploadType = 'image' | 'video' | 'audio' | 'file';

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number; username?: string; title?: string };
  text?: string;
  caption?: string;
  entities?: TelegramEntity[];
  caption_entities?: TelegramEntity[];
  media_group_id?: string;
  photo?: Array<{ file_id: string; width: number; height: number }>;
  video?: { file_id: string; file_name?: string; mime_type?: string };
  document?: { file_id: string; file_name?: string; mime_type?: string };
}

export interface TelegramUpdate {
  update_id: number;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
}

export interface MaxAttachment {
  type: MaxUploadType;
  payload: Record<string, unknown>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TelegramClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(opts: { token: string; baseUrl?: string; fetch?: typeof globalThis.fetch }) {
    this.token = opts.token;
    this.baseUrl = (opts.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  async getUpdates(offset?: number, timeoutSec = 25): Promise<TelegramUpdate[]> {
    const params = new URLSearchParams({
      timeout: String(timeoutSec),
      allowed_updates: JSON.stringify(['channel_post', 'edited_channel_post']),
    });
    if (offset !== undefined && offset > 0) {
      params.set('offset', String(offset));
    }
    const res = await this.fetchImpl(`${this.baseUrl}/bot${this.token}/getUpdates?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`Telegram getUpdates failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { ok: boolean; result?: TelegramUpdate[] };
    if (!data.ok) {
      throw new Error('Telegram getUpdates returned ok=false');
    }
    return data.result ?? [];
  }

  async downloadFile(fileId: string): Promise<{ data: Uint8Array; fileName: string }> {
    const infoRes = await this.fetchImpl(
      `${this.baseUrl}/bot${this.token}/getFile?file_id=${encodeURIComponent(fileId)}`,
    );
    if (!infoRes.ok) {
      throw new Error(`Telegram getFile failed with HTTP ${infoRes.status}`);
    }
    const info = (await infoRes.json()) as { ok: boolean; result?: { file_path?: string } };
    const filePath = info.result?.file_path;
    if (!info.ok || !filePath) {
      throw new Error(`Telegram getFile returned no file_path for ${fileId}`);
    }

    const fileRes = await this.fetchImpl(`${this.baseUrl}/file/bot${this.token}/${filePath}`);
    if (!fileRes.ok) {
      throw new Error(`Telegram file download failed with HTTP ${fileRes.status}`);
    }
    const buf = new Uint8Array(await fileRes.arrayBuffer());
    const fileName = filePath.split('/').pop() || 'file.bin';
    return { data: buf, fileName };
  }
}

export class MaxChannelClient {
  private readonly token: string;
  private readonly chatId: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  constructor(opts: {
    token: string;
    chatId: string | number;
    baseUrl?: string;
    fetch?: typeof globalThis.fetch;
    sleep?: (ms: number) => Promise<void>;
    maxRetries?: number;
  }) {
    this.token = opts.token;
    this.chatId = String(opts.chatId);
    this.baseUrl = (opts.baseUrl ?? 'https://platform-api2.max.ru').replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.maxRetries = opts.maxRetries ?? 4;
  }

  private async requestJson<T>(
    method: 'POST' | 'PUT',
    pathAndQuery: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${pathAndQuery}`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: this.token,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

      const text = await res.text();
      if (res.ok) {
        return (text ? JSON.parse(text) : {}) as T;
      }

      // Retry on 429 rate limits or MAX's transient attachment.not.ready response
      const isAttachmentNotReady = res.status === 400 && text.includes('attachment.not.ready');
      if ((res.status === 429 || isAttachmentNotReady) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const delayMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : 500 * Math.pow(2, attempt);
        await this.sleep(delayMs);
        continue;
      }

      const safe = text.split(this.token).join('[REDACTED]');
      throw new Error(`MAX API ${method} ${pathAndQuery} failed (HTTP ${res.status}): ${safe.slice(0, 200)}`);
    }

    throw new Error(`MAX API ${method} ${pathAndQuery} exceeded retries`);
  }

  async uploadMedia(type: MaxUploadType, data: Uint8Array, fileName: string): Promise<MaxAttachment> {
    // Step 1: Request upload URL from POST /uploads?type=<type>
    const init = await this.requestJson<{ url?: string; token?: string }>(
      'POST',
      `/uploads?type=${encodeURIComponent(type)}`,
    );
    if (!init.url) {
      throw new Error('MAX /uploads did not return an upload url');
    }

    // Step 2: Upload binary via multipart/form-data
    const form = new FormData();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    form.append('data', new Blob([copy]), fileName);
    const upRes = await this.fetchImpl(init.url, { method: 'POST', body: form });
    if (!upRes.ok) {
      throw new Error(`MAX media binary upload failed with HTTP ${upRes.status}`);
    }
    const upJson = (await upRes.json()) as Record<string, unknown>;
    // UNVERIFIED: verify exact attachment payload structure returned by /uploads binary endpoint (photos/token) on live MAX API.
    const payload = init.token ? { token: init.token, ...upJson } : upJson;
    return { type, payload };
  }

  async sendMessage(text: string, attachments?: MaxAttachment[]): Promise<string> {
    const body: Record<string, unknown> = {
      text,
      format: 'markdown',
    };
    if (attachments && attachments.length > 0) {
      body.attachments = attachments;
    }
    const res = await this.requestJson<{ message?: { body?: { mid?: string } } }>(
      'POST',
      `/messages?chat_id=${encodeURIComponent(this.chatId)}`,
      body,
    );
    return res.message?.body?.mid ?? `sent-${Date.now()}`;
  }

  async editMessage(maxMessageId: string, text: string, attachments?: MaxAttachment[]): Promise<void> {
    const body: Record<string, unknown> = {
      text,
      format: 'markdown',
    };
    if (attachments && attachments.length > 0) {
      body.attachments = attachments;
    }
    // UNVERIFIED: verify PUT /messages?message_id=<mid> exact query/body contract on live MAX API.
    await this.requestJson(
      'PUT',
      `/messages?message_id=${encodeURIComponent(maxMessageId)}`,
      body,
    );
  }
}
