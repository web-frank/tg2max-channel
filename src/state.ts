import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface MirrorStateData {
  lastUpdateId: number;
  messages: Record<string, string>; // tg_message_id -> max_message_id
}

export class JsonStateStore {
  private readonly filePath: string;
  private data: MirrorStateData;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): MirrorStateData {
    if (!existsSync(this.filePath)) {
      return { lastUpdateId: 0, messages: {} };
    }
    const raw = readFileSync(this.filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<MirrorStateData>;
    return {
      lastUpdateId: typeof parsed.lastUpdateId === 'number' ? parsed.lastUpdateId : 0,
      messages: parsed.messages && typeof parsed.messages === 'object' ? parsed.messages : {},
    };
  }

  save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmpPath, this.filePath);
  }

  getLastUpdateId(): number {
    return this.data.lastUpdateId;
  }

  setLastUpdateId(id: number): void {
    if (id > this.data.lastUpdateId) {
      this.data.lastUpdateId = id;
      this.save();
    }
  }

  getMaxMessageId(tgMessageId: number | string): string | undefined {
    return this.data.messages[String(tgMessageId)];
  }

  hasMirrored(tgMessageId: number | string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data.messages, String(tgMessageId));
  }

  setMapping(tgMessageId: number | string, maxMessageId: string): void {
    this.data.messages[String(tgMessageId)] = maxMessageId;
    this.save();
  }

  count(): number {
    return Object.keys(this.data.messages).length;
  }
}
