// File mentions in a message: `@path` or `@"path with spaces"`. Pure: no DOM, no Tauri.
// The draft of a message stays one string. The mentions at its end show as chips in the message box, and a
// quote at its start shows as a card (`reply.ts`).

import { quoteForm, splitQuote, type Quote } from "./reply";

/** `text` as in the source. `path`: this part is a mention of a file. */
export interface TextPart {
  text: string;
  path: string | null;
}

export interface Draft {
  quote: Quote | null;
  text: string;
  files: string[];
}

/** After the start, a space or an opening mark only, so an email address is no mention. */
const MENTION = /(^|[\s([{'"“‘`])@(?:["“”]([^"“”\n]+)["“”]|([^\s"“”]+))/g;
const END_MARKS = ".,:;!?…)]}>'’`";

export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** False: a quote or a new line in the path would end the mention. */
export function canMention(path: string): boolean {
  return !/["“”\n\r]/.test(path);
}

/** The path as Claude reads a file mention. */
export function fileMention(path: string): string {
  // A mark at the end gets quotes, or it would belong to the sentence.
  return /^[\w./\\:~-]*[\w/\\~-]$/.test(path) ? `@${path}` : `@"${path}"`;
}

/** The parts of a text. Together they give the same text again. A name without a separator is no path. */
export function mentionParts(source: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of source.matchAll(MENTION)) {
    const [, before, quoted, word] = match;
    let length = (quoted ?? word).length;
    if (quoted === undefined) while (length > 0 && END_MARKS.includes(word[length - 1])) length--;
    const path = (quoted ?? word).slice(0, length);
    if (!/[\\/]/.test(path)) continue;
    const start = match.index + before.length;
    if (start > end) parts.push({ text: source.slice(end, start), path: null });
    end = start + 1 + length + (quoted === undefined ? 0 : 2);
    parts.push({ text: source.slice(start, end), path });
  }
  if (end < source.length) parts.push({ text: source.slice(end), path: null });
  return parts;
}

/** The text of the user with file names in place of the mentions. */
export function shortMentions(source: string): string {
  return mentionParts(splitQuote(source).text)
    .map(({ text, path }) => (path === null ? text : fileName(path)))
    .join("");
}

export function joinDraft({ quote, text, files }: Draft): string {
  const start = quote ? quoteForm(quote) : "";
  if (files.length === 0) return start + text;
  const space = text === "" || /\s$/.test(text) ? "" : " ";
  return `${start}${text}${space}${files.map(fileMention).join(" ")}`;
}

/** Takes the mentions at the end as files. A mention before other text stays text. */
export function splitDraft(draft: string): Draft {
  const { quote, text: rest } = splitQuote(draft);
  const parts = mentionParts(rest);
  const files = new Set<string>();
  while (parts.length > 0) {
    const { text, path } = parts[parts.length - 1];
    const before = parts[parts.length - 2]?.text ?? " ";
    if (path === null ? text.trim() !== "" : !/\s$/.test(before)) break;
    if (path !== null) files.add(path);
    parts.pop();
  }
  if (files.size === 0) return { quote, text: rest, files: [] };
  const text = parts.map((part) => part.text).join("");
  return { quote, text: text.replace(/ $/, ""), files: Array.from(files).reverse() };
}

/** The user can type on during a send, and add or remove files. That stays. */
export function withoutSent(value: string, sent: string): string {
  if (value.startsWith(sent)) return value.slice(sent.length);
  const now = splitDraft(value);
  const old = splitDraft(sent);
  const isSame = now.quote !== null && old.quote !== null && quoteForm(now.quote) === quoteForm(old.quote);
  const text = now.text.startsWith(old.text) ? now.text.slice(old.text.length) : now.text;
  return joinDraft({ quote: isSame ? null : now.quote, text, files: now.files.filter((file) => !old.files.includes(file)) });
}
