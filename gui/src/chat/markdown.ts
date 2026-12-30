// Chat view: the Markdown that Claude writes, as DOM nodes. It covers headings, lists, tables,
// fenced code, quotes, emphasis, inline code and links. The text is untrusted: every node gets its
// text with `textContent`, HTML tags show as text, and a link is a button that Rust checks again.
// Each scan is linear and nesting has a limit, because one message can hold 256 KB of any text.

import { invokeSafe } from "../appApi";
import { languageFor, tokenizeLine, type LineState } from "../files/highlight";
import { writeToClipboard } from "../paneActions";

const MAX_DEPTH = 10;
/** Code with more than `SHORTEN_OVER` lines shows its first `SHORT_LINES`. */
const SHORTEN_OVER = 24;
const SHORT_LINES = 16;
const COPY_FEEDBACK_MS = 1600;
const MAX_IMAGE_PATHS = 5;

const FENCE = /^([ \t]*)(`{3,}|~{3,})([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const LINK = /\[([^[\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/y;
const URL_TEXT = /https?:\/\/[^\s<>"'`*|\\]+/y;
const WEB_URL = /^https?:\/\/\S+$/;
const WORD_CHAR = /[\p{L}\p{N}_]/u;

const EXTENSIONS: Record<string, string> = { typescript: "ts", javascript: "js", kotlin: "kt", markdown: "md" };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Set only while `renderMarkdown` runs. Null in Chat: a link to a file shows as it is written. */
let fileLink: ((target: string) => (() => void) | null) | null = null;

/** `onFileLink` is for a Markdown file: it gives the action of a link that has no web address, or null for plain text. */
export function renderMarkdown(source: string, onFileLink: typeof fileLink = null): DocumentFragment {
  const out = document.createDocumentFragment();
  fileLink = onFileLink;
  try {
    blocks(source.replace(/\r\n?/g, "\n").split("\n"), out, 0);
  } finally {
    fileLink = null;
  }
  return out;
}

// --- Blocks ---------------------------------------------------------------

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** The cells of a table row. `\|` is a bar in a cell. */
function cells(line: string): string[] {
  const parts: string[] = [""];
  const text = line.trim();
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && text[i + 1] === "|") {
      parts[parts.length - 1] += "|";
      i++;
    } else if (text[i] === "|") parts.push("");
    else parts[parts.length - 1] += text[i];
  }
  if (parts[0] === "") parts.shift();
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.map((part) => part.trim());
}

function isTable(lines: readonly string[], i: number): boolean {
  if (!lines[i].includes("|") || !lines[i + 1]?.includes("-")) return false;
  const rule = cells(lines[i + 1]);
  return rule.length > 0 && rule.every((cell) => /^:?-+:?$/.test(cell)) && rule.length === cells(lines[i]).length;
}

/** A line that ends the paragraph before it. */
function startsBlock(lines: readonly string[], i: number): boolean {
  const line = lines[i];
  if (line.trim() === "" || FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true;
  const item = ITEM.exec(line);
  // "2024. That year" can continue a sentence, so only a first number starts a list here.
  if (item?.[3] !== undefined && (item[2].length === 1 || /^1[.)]$/.test(item[2]))) return true;
  return isTable(lines, i);
}

function blocks(lines: readonly string[], parent: Node, depth: number): void {
  if (depth > MAX_DEPTH) {
    parent.appendChild(el("p", "", lines.join("\n")));
    return;
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      i = fencedCode(lines, i, fence, parent);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const node = el(`h${heading[1].length}` as "h1");
      inline(heading[2].trim().replace(/ #+$/, ""), node, 0);
      parent.appendChild(node);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      parent.appendChild(el("hr"));
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(QUOTE, ""));
      const quote = el("blockquote");
      blocks(inner, quote, depth + 1);
      parent.appendChild(quote);
      continue;
    }
    if (ITEM.test(line)) {
      i = listBlock(lines, i, parent, depth);
      continue;
    }
    if (isTable(lines, i)) {
      i = tableBlock(lines, i, parent);
      continue;
    }
    const text = [line];
    i++;
    while (i < lines.length && !startsBlock(lines, i)) text.push(lines[i++]);
    const paragraph = el("p");
    inline(text.map((part) => part.trim()).join("\n"), paragraph, 0);
    parent.appendChild(paragraph);
  }
}

/** Each block function returns the index of the first line after the block. */
function fencedCode(lines: readonly string[], start: number, fence: RegExpExecArray, parent: Node): number {
  const [, indent, marks, info] = fence;
  const code: string[] = [];
  let i = start + 1;
  for (; i < lines.length; i++) {
    const text = lines[i].trim();
    if (text.length >= marks.length && text === marks[0].repeat(text.length)) {
      i++;
      break;
    }
    code.push(lines[i].slice(Math.min(indentOf(lines[i]), indent.length)));
  }
  parent.appendChild(codeCard(code.join("\n"), info.trim().split(/\s/)[0]));
  return i;
}

function listBlock(lines: readonly string[], start: number, parent: Node, depth: number): number {
  const first = ITEM.exec(lines[start])!;
  const base = first[1].length;
  const ordered = first[2].length > 1;
  const list = el(ordered ? "ol" : "ul");
  if (ordered) (list as HTMLOListElement).start = parseInt(first[2], 10);

  let i = start;
  while (i < lines.length) {
    const item = ITEM.exec(lines[i]);
    if (!item || item[1].length > base + 1 || item[1].length < base || item[2].length > 1 !== ordered) break;
    if (RULE.test(lines[i])) break;
    const inner = [item[3] ?? ""];
    const width = item[1].length + item[2].length + 1;
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === "") {
        // A blank line stays in the item only when indented text follows.
        let next = i;
        while (next < lines.length && lines[next].trim() === "") next++;
        if (next === lines.length || indentOf(lines[next]) <= base + 1) {
          i = next;
          break;
        }
        for (; i < next; i++) inner.push("");
        continue;
      }
      const inside = indentOf(line) > base + 1;
      if (!inside && (inner[inner.length - 1] === "" || startsBlock(lines, i) || ITEM.test(line))) break;
      inner.push(line.slice(Math.min(indentOf(line), width)));
      i++;
    }
    const node = el("li");
    blocks(inner, node, depth + 1);
    list.appendChild(node);
  }
  parent.appendChild(list);
  return i;
}

function tableBlock(lines: readonly string[], start: number, parent: Node): number {
  const head = cells(lines[start]);
  const table = el("table");
  const addRow = (section: HTMLElement, tag: "th" | "td", values: readonly string[]): void => {
    const row = el("tr");
    // Only the cells that the row has: columns times rows can be millions of cells in a small text.
    for (const value of values.slice(0, head.length)) {
      const cell = el(tag);
      inline(value, cell, 0);
      row.appendChild(cell);
    }
    section.appendChild(row);
  };
  const thead = el("thead");
  addRow(thead, "th", head);
  const tbody = el("tbody");
  let i = start + 2;
  for (; i < lines.length && lines[i].includes("|"); i++) addRow(tbody, "td", cells(lines[i]));
  table.append(thead, tbody);
  const scroller = el("div", "chat-table");
  scroller.appendChild(table);
  parent.appendChild(scroller);
  return i;
}

// --- Inline ---------------------------------------------------------------

/** The index of the closing `mark` at or after `from`, or -1. */
function closingMark(text: string, mark: string, from: number): number {
  const char = mark[0];
  for (let i = text.indexOf(mark, from); i >= 0; i = text.indexOf(mark, i)) {
    let end = i;
    while (text[end] === char) end++;
    const wordAfter = char === "_" && WORD_CHAR.test(text[end] ?? "");
    const fits = mark.length === 2 ? end - i >= 2 : (end - i) % 2 === 1;
    // A longer run closes an inner mark first, so this mark takes its end.
    if (fits && i > from && !/\s/.test(text[i - 1]) && !wordAfter) return end - mark.length;
    i = end;
  }
  return -1;
}

function webLink(label: string, url: string): HTMLElement {
  return linkSpan(label, url, () => void invokeSafe("open_external_url", { url }));
}

function linkSpan(label: string, title: string, open: () => void): HTMLElement {
  // A span, not a button: a button does not wrap with the text around it. No `href`: the URL is untrusted.
  const link = el("span", "chat-link", label);
  link.setAttribute("role", "link");
  link.tabIndex = 0;
  link.title = title;
  link.addEventListener("click", open);
  link.addEventListener("keydown", (event) => {
    if (event.key === "Enter") open();
  });
  return link;
}

/** A sentence can end right after a URL. A `)` stays only with its `(`. */
function trimUrl(url: string): string {
  let end = url.length;
  let open = 0;
  for (const char of url) open += char === "(" ? 1 : char === ")" ? -1 : 0;
  for (; end > 0; end--) {
    if (url[end - 1] === ")" && open < 0) open++;
    else if (!".,;:!?".includes(url[end - 1])) break;
  }
  return url.slice(0, end);
}

function inline(text: string, parent: Node, depth: number): void {
  let plain = "";
  const flush = (): void => {
    if (plain) parent.appendChild(document.createTextNode(plain));
    plain = "";
  };
  const add = (node: Node): void => {
    flush();
    parent.appendChild(node);
  };
  /** Marks without a closing mark in the rest of the text: do not search for them again. */
  const unclosed = new Set<string>();

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? "")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "`") {
      let end = i;
      while (text[end] === "`") end++;
      const marks = text.slice(i, end);
      const close = unclosed.has(marks) ? -1 : closingTicks(text, marks.length, end);
      if (close < 0) {
        unclosed.add(marks);
        plain += marks;
        i = end;
      } else {
        const code = text.slice(end, close);
        add(el("code", "", code.trim() === "" ? code : code.replace(/^ (.*) $/s, "$1")));
        i = close + marks.length;
      }
      continue;
    }
    if (char === "*" || char === "_") {
      const mark = text[i + 1] === char ? char + char : char;
      const from = i + mark.length;
      const opens = !/\s/.test(text[from] ?? " ") && !(char === "_" && WORD_CHAR.test(text[i - 1] ?? ""));
      const close = opens && depth < MAX_DEPTH && !unclosed.has(mark) ? closingMark(text, mark, from) : -1;
      if (close > from) {
        const node = el(mark.length === 2 ? "strong" : "em");
        inline(text.slice(from, close), node, depth + 1);
        add(node);
        i = close + mark.length;
      } else {
        if (opens) unclosed.add(mark);
        plain += mark;
        i = from;
      }
      continue;
    }
    if (char === "[") {
      LINK.lastIndex = i;
      const link = LINK.exec(text);
      if (link) {
        const label = link[1] || link[2];
        const isWeb = WEB_URL.test(link[2]);
        const isFile = fileLink !== null && link[2] !== "" && !/^[a-z][a-z\d+.-]*:/i.test(link[2]);
        // A picture in a file shows as a link to it, without its `!`.
        if (fileLink && (isWeb || isFile) && plain.endsWith("!")) plain = plain.slice(0, -1);
        const open = isFile ? fileLink?.(link[2]) : null;
        if (isWeb) add(webLink(label, link[2]));
        else if (open) add(linkSpan(label, link[2], open));
        else plain += isFile ? label : link[0];
        i += link[0].length;
        continue;
      }
    }
    if (char === "h" && !WORD_CHAR.test(text[i - 1] ?? "")) {
      URL_TEXT.lastIndex = i;
      const url = trimUrl(URL_TEXT.exec(text)?.[0] ?? "");
      if (url) {
        add(webLink(url, url));
        i += url.length;
        continue;
      }
    }
    plain += char;
    i++;
  }
  flush();
}

/** The index of the next run of exactly `count` backticks, or -1. */
function closingTicks(text: string, count: number, from: number): number {
  for (let i = text.indexOf("`", from); i >= 0; i = text.indexOf("`", i)) {
    let end = i;
    while (text[end] === "`") end++;
    if (end - i === count) return i;
    i = end;
  }
  return -1;
}

// --- Code -----------------------------------------------------------------

/** Code with a language label and a Copy button. Copy always takes the full code. */
export function codeCard(code: string, label: string): HTMLElement {
  const card = el("div", "chat-code");
  const header = el("div", "chat-code__header");
  header.append(el("span", "chat-code__label", label), copyButton(code));
  const name = label.toLowerCase();
  // `in {}`: the label is untrusted, and `languageFor` looks up its last part in a plain object.
  const lang = name.slice(name.lastIndexOf(".") + 1) in {} ? null : languageFor(`x.${EXTENSIONS[name] ?? name}`);
  const body = shortened(code.split("\n"), (lines) => {
    const pre = el("pre", "chat-code__body");
    const text = el("code");
    if (name === "diff" || name === "patch") {
      // The newline stays in the row: an empty line keeps its height, and a selection keeps the lines.
      text.append(...lines.map((line) => el("span", diffRow(line), `${line}\n`)));
      pre.appendChild(text);
      return pre;
    }
    let state: LineState = null;
    lines.forEach((line, i) => {
      if (i > 0) text.append("\n");
      const result = tokenizeLine(line, lang, state);
      state = result.state;
      for (const token of result.tokens) {
        text.append(token.kind === "plain" ? token.text : el("span", `tok-${token.kind}`, token.text));
      }
    });
    pre.appendChild(text);
    return pre;
  });
  card.append(header, body);
  return card;
}

function diffRow(line: string): string {
  if (/^(\+\+\+|---) /.test(line)) return "diff-row--meta";
  if (line.startsWith("+")) return "diff-row--add";
  if (line.startsWith("-")) return "diff-row--del";
  return line.startsWith("@@") ? "diff-row--hunk" : "";
}

function copyButton(code: string): HTMLElement {
  const button = el("button", "chat-copy", "Copy");
  button.type = "button";
  copyOnClick(button, code, (result) => {
    button.textContent = result === null ? "Copy" : result ? "Copied" : "Couldn't copy";
    button.classList.toggle("is-error", result === false);
  });
  return button;
}

/** `show` gets the result, and `null` after a moment. */
export function copyOnClick(button: HTMLButtonElement, text: string, show: (result: boolean | null) => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener("click", () => {
    void writeToClipboard(text).then((ok) => {
      show(ok);
      clearTimeout(timer);
      timer = setTimeout(() => show(null), COPY_FEEDBACK_MS);
    });
  });
}

/** Shows the first 16 lines when there are more than 24, with "Show all". */
export function shortened(lines: readonly string[], render: (lines: readonly string[]) => HTMLElement): HTMLElement {
  if (lines.length <= SHORTEN_OVER) return render(lines);
  const box = el("div", "chat-short");
  const more = el("div", "chat-short__more");
  const button = el("button", "chat-link", "Show all");
  button.type = "button";
  button.addEventListener("click", () => box.replaceChildren(render(lines)));
  more.append(el("span", "", `Showing ${SHORT_LINES} of ${lines.length} lines`), button);
  box.append(render(lines.slice(0, SHORT_LINES)), more);
  return box;
}

// --- Mentioned images -----------------------------------------------------

/** Unique image paths in a message, at most 5, without URLs. */
// ponytail: a path with a space is cut at the space; read whole code spans if people miss them.
export function imagePaths(source: string): string[] {
  const found = new Set<string>();
  for (let word of source.split(/[\s`"'<>()[\]{}|*,]+/)) {
    while (word && ".:;!?".includes(word[word.length - 1])) word = word.slice(0, -1);
    if (!/[^\\/]\.(?:png|jpe?g|gif|webp)$/i.test(word) || word.includes("//")) continue;
    found.add(word);
    if (found.size === MAX_IMAGE_PATHS) break;
  }
  return [...found];
}
