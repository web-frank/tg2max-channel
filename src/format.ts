export interface TelegramEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}

export interface DesktopTextEntity {
  type: string;
  text: string;
  href?: string;
}

export type DesktopText = string | Array<string | DesktopTextEntity>;

/**
 * Literal characters that MAX would read as formatting (UNVERIFIED: assumes CommonMark-style backslash escapes).
 * Posts are always sent as markdown, so a plain "2*3*4" or "snake_case_name" must not turn into italics.
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_~\[\]])/g, '\\$1');
}

function wrapMarkdown(type: string, content: string, url?: string): string {
  if (!content) return '';
  switch (type) {
    case 'bold':
      return `**${escapeMarkdown(content)}**`;
    case 'italic':
      return `*${escapeMarkdown(content)}*`;
    case 'strikethrough':
      return `~~${escapeMarkdown(content)}~~`;
    case 'code':
      return `\`${content}\``;
    case 'pre':
      return `\`\`\`\n${content}\n\`\`\``;
    case 'text_link':
      return url ? `[${escapeMarkdown(content)}](${url})` : escapeMarkdown(content);
    case 'link':
    case 'url':
      return content;
    default:
      return escapeMarkdown(content);
  }
}

/**
 * Converts Telegram Bot API text + entities array to MAX-compatible Markdown.
 * Non-overlapping top-level entities are formatted in offset order.
 */
export function tgEntitiesToMarkdown(text: string, entities?: readonly TelegramEntity[]): string {
  if (!text) return text;
  if (!entities || entities.length === 0) return escapeMarkdown(text);

  const sorted = [...entities].sort((a, b) => a.offset - b.offset || b.length - a.length);
  let out = '';
  let cursor = 0;

  for (const ent of sorted) {
    if (ent.offset < cursor) {
      // Skip nested/overlapping entities to keep Markdown well-formed.
      continue;
    }
    if (ent.offset > cursor) {
      out += escapeMarkdown(text.slice(cursor, ent.offset));
    }
    const slice = text.slice(ent.offset, ent.offset + ent.length);
    out += wrapMarkdown(ent.type, slice, ent.url);
    cursor = ent.offset + ent.length;
  }

  if (cursor < text.length) {
    out += escapeMarkdown(text.slice(cursor));
  }
  return out;
}

/**
 * Converts Telegram Desktop export `text` (string or array of strings/entity objects) to Markdown.
 */
export function desktopTextToMarkdown(text: DesktopText | undefined): string {
  if (!text) return '';
  if (typeof text === 'string') return escapeMarkdown(text);

  let out = '';
  for (const part of text) {
    if (typeof part === 'string') {
      out += escapeMarkdown(part);
    } else {
      out += wrapMarkdown(part.type, part.text, part.href);
    }
  }
  return out;
}
