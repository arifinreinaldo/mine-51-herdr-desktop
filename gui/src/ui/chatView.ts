// The Chat view of one pane: header, log and footer. DOM only: `appChat.ts` owns the data, the
// polling and the focus. Transcript text is untrusted, so it goes in with `textContent` only.
// The screen states and the measures are in `docs/chat-view-spec.md`, section "ui direction".

import type { AgentStatus } from "../agents";
import { allCommands, commandName, exactCommand, waitsForClaude, type Command, type Skill } from "../chat/commands";
import { copyOnClick, imagePaths, renderMarkdown, shortened } from "../chat/markdown";
import { canMention, fileName, joinDraft, mentionParts, shortMentions, splitDraft, withoutSent, type Draft } from "../chat/mentions";
import type { GitCard, GitStep } from "../chat/gitCard";
import type { LiveState } from "../chat/live";
import type { Effort } from "../chat/model";
import type { ChatImage, ChatItem, ToolState } from "../chat/transcript";
import type { QueuedMessage } from "../chat/queue";
import { hasQuote, makeQuote, splitQuote, type Quote } from "../chat/reply";
import { DISMISS, type Answer, type AnswerOption } from "../chat/answer";
import { rowMarks, textRoles, timeOf, type PendingRequest, type RequestPart, type RowMark, type TurnFacts } from "../chat/turn";
import { debounce } from "../debounce";
import type { PaneBox } from "../paneChrome/paneChrome";
import { isSendNowKey, isStopKey, SEND_NOW_DISPLAY, STOP_DISPLAY } from "../shortcuts";
import { diffLinesElement } from "./diffView";
import { writeToClipboard } from "../paneActions";
import { openMenu, type MenuItemSpec } from "./menu";
import { openModal } from "./modal";
import { createModelLabel, type ModelLabelState } from "./modelMenu";
import { createSlashMenu } from "./slashMenu";
import { createStatusDotOrSlot, statusWord } from "./statusDot";
import { createSwitchCard } from "./switchCard";
import { createFindBar, findMatches, paintMarks, rangeIn, SEARCH_DELAY_MS, stepIndex, type FindBar, type LineMatch } from "./viewerFind";
import { createZoomImage } from "./zoomImage";

export type ChatStatus = "empty" | "cleared" | "loading" | "unreadable" | "ready";
export type ChatFooter = "normal" | "blocked" | "suspended" | "ended";

export interface ChatCallbacks {
  onTerminal(): void;
  /** Exits Claude and goes back to the terminal. */
  onClose(): void;
  /** The user chose an option of Claude. `null`: the end of a question with checkboxes. */
  /** `text`: the user's own answer, for an option that takes one. */
  onAnswer(answer: Answer, number: number | null, text?: string): void;
  onResume(): void;
  onOlder(): void;
  onNewest(): void;
  /** The items of the whole session that can show the query. `more`: older ones are not in the answer. */
  onFind(query: string): Promise<{ items: readonly ChatItem[]; more: boolean }>;
  /** Loads the lines around the line at `offset`. Then call `setItems` or `pageFailed`. `null`: the last page is not
   * needed any more, and it must not replace the lines. */
  onFindPage(offset: number | null): void;
  /** Call `setSending` and then `sent` or `setNote`. */
  onSend(text: string): void;
  /** Stops the present turn of Claude. */
  onStop(): void;
  /** The user closed the card of a failed commit or push. */
  onCloseGit(key: string): void;
  /** And here the user also sends `text` to Claude. */
  onFixGit(key: string, text: string): void;
  /** These take the id of a message in the queue. */
  onSendNow(id: number): void;
  onUnqueue(id: number): void;
  /** Call `startEdit` with the text of the message. */
  onEdit(id: number): void;
  /** Save, or Cancel with `null`. Call `endEdit`. */
  onEndEdit(text: string | null): void;
  /** Both give a data URL. A failure rejects with the `ApiError` of the command. */
  loadImage(image: ChatImage): Promise<string>;
  loadImageFile(path: string): Promise<string>;
  /** Gives the path of the saved image. A failure rejects with the `ApiError` of the command. */
  savePastedImage(image: Blob): Promise<string>;
  /** Shows a file in its folder. */
  onReveal(path: string): void;
  /** Opens the file dialog and adds the files. */
  onPickFiles(): Promise<void>;
  /** The user chose another model or effort. */
  onModel(id: string): void;
  onEffort(effort: Effort): void;
  /** For the "/" menu: the recent names, the last skills of the pane, and a new read of them. */
  recentCommands(): readonly string[];
  skills(): readonly Skill[];
  loadSkills(): Promise<unknown>;
  onCommandUsed(name: string): void;
}

export interface QueueState {
  messages: readonly QueuedMessage[];
  sendingId: number | null;
  /** Why the queue stopped. */
  error: string | null;
  /** `null`: no Claude, or a suspended one. */
  status: AgentStatus | null;
  /** The status is `working`, but Claude only waits for a background agent. */
  ready: boolean;
  /** The message that the user edits in the message box. */
  editingId: number | null;
  /** A stop has no answer yet. */
  stopping: boolean;
}

export interface ChatView {
  el: HTMLElement;
  setHeader(status: AgentStatus, title: string, age: string): void;
  /** `request`: what a blocked Claude waits for, when it is known. */
  /** `answer`: the options that the user can choose here. `busy`: a choice is on its way. */
  setFooter(footer: ChatFooter, request?: PendingRequest, answer?: Answer | null, busy?: boolean): void;
  /** The line above the message box. `null` hides it. */
  setFacts(facts: TurnFacts | null): void;
  /** The line above the message box. `still`: the window is hidden, so nothing moves. */
  setLive(state: LiveState | null, still: boolean): void;
  /** The card of a commit and a push. `null` hides it. `canAsk`: Claude can take a message. */
  setGit(card: GitCard | null, canAsk: boolean): void;
  setQueue(queue: QueueState): void;
  /** The model label next to Send. */
  setModel(state: ModelLabelState): void;
  setStatus(status: ChatStatus): void;
  /** Wipes the messages on the screen away, from the bottom up. Call it before the new items. */
  wipe(): void;
  /** Shows the messages from the top down. Call it after the new items. */
  reveal(): void;
  /** The list of `/resume`, over the message box. A title is untrusted: the menu shows it as text. */
  showSessions(rows: readonly { id: string; title: string; age: string }[], onPick: (id: string) => void): void;
  /** `older`: the file has lines before these items. `newer`: the items do not reach the end of the file.
   * `live`: Claude did not end the last turn. */
  setItems(items: readonly ChatItem[], options: { older: boolean; newer: boolean; live?: boolean }): void;
  /** Opens the find bar, or searches again when it is open. */
  openFind(): void;
  closeFind(): void;
  /** The read for `onFindPage` failed. */
  pageFailed(): void;
  /** `null` hides the view. */
  place(box: PaneBox | null): void;
  /** Focuses the message box, or the view when the box does not show. */
  focus(): void;
  /** The quote, the text and then the mentions of the files. During an edit, `draft` and `setDraft` are for the
   * draft from before it. */
  draft(): string;
  setDraft(text: string): void;
  /** Adds files to the message. False: the box does not show. */
  addFiles(paths: readonly string[]): boolean;
  /** Puts a queued message in the box. The draft comes back with `endEdit`. */
  startEdit(text: string): void;
  endEdit(): void;
  setSending(sending: boolean): void;
  /** Cowbell asks where the message goes, so the text must not change. */
  setLocked(locked: boolean): void;
  /** Takes the sent text out of the box and goes to the newest message. */
  sent(text: string): void;
  /** The default is an error. */
  setNote(text: string, kind?: "info"): void;
  /** The number of files over the pane. 0: none. */
  setDrop(files: number): void;
  dispose(): void;
}

const BOTTOM_PX = 24;
const LINE_SCROLL_PX = 40;
/** The space above a row that a fact goes to. */
const ROW_MARGIN_PX = 12;
const VIEW_MARGIN_PX = 800;
const MAX_TILES = 20;
const ERROR_LINES = 3;
/** How long a found message has its highlight. */
const FOUND_MS = 1500;
/** Find stops at this number of matches. */
const MAX_HITS = 1000;
/** Find works this long at a time, so typing and scrolling stay smooth. */
const SLICE_MS = 12;
/** What Find searches: the text of the user and of Claude, commands and diffs. A match is always inside one of these. */
const FIND_BLOCKS =
  ".chat-user__text, .chat-text :is(p, h1, h2, h3, h4, h5, h6, th, td, pre), .chat-tool__command, .chat-diff .diff-row:not(.diff-row--hunk) .diff-row__text";
const RESIZE_MS = 200;
const WIPE_MS = 420;
/** More new rows than this show with no fade: each fade is a layer for a moment. */
const NEW_ROWS = 12;
const NEW_MS = 160;
const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
/** A tile that grows past this factor draws again. A smaller one only scales in CSS. */
const REDRAW_FACTOR = 1.25;
/** The same width as the `.chat-preview` rule in `style.css`. */
const PREVIEW_BESIDE = "(min-width: 1500px)";
const CANT_SHOW = "Can't show this image";
/** A small text must not build many nodes. */
const MAX_FILE_LINKS = 200;
const ADDING = "Adding the image";
const PASTE_ERRORS = new Map([
  ["not_an_image", "Can't add this image. Chat takes PNG, JPEG, GIF and WebP."],
  ["too_large", "Can't add this image. The limit is 20 MB and 50 megapixels."],
]);
/** More than twice the 34 px of the picture, for a sharp screen. */
const THUMB_PX = 80;
/** The name of a saved image, from `src-tauri/src/transcript.rs`. */
const PASTED = /[\\/]chat-images[\\/]pasted-[^\\/]+$/;

/** `normal` shows no footer. The message box shows with `normal` and `blocked`: a message can wait in the queue. */
/** A new question takes no click in this time. */
const ARM_MS = 400;

const FOOTERS: Record<Exclude<ChatFooter, "normal">, { icon: string; text: string; button: string }> = {
  blocked: { icon: "question", text: "Claude is waiting for your answer", button: "Answer in Terminal" },
  suspended: {
    icon: "debug-pause",
    text: "Suspended to save memory. The chat is safe. Resume to continue.",
    button: "Resume",
  },
  ended: {
    icon: "circle-slash",
    text: "Claude has exited. You can still read and copy this chat.",
    button: "Open Terminal",
  },
};

const STATES: Record<Exclude<ChatStatus, "ready">, { icon: string; title: string; text: string }> = {
  empty: { icon: "comment-discussion", title: "Nothing here yet", text: "Your messages and the answers show here." },
  cleared: { icon: "trash", title: "Cleared", text: "/resume brings it back." },
  loading: { icon: "loading codicon-modifier-spin", title: "Opening the chat", text: "The newest messages show first." },
  unreadable: {
    icon: "warning",
    title: "Cowbell can't read this chat",
    text: "Claude Code may have changed its file format. The terminal still works.",
  },
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name: string): HTMLElement {
  const node = el("i", `codicon codicon-${name}`);
  node.setAttribute("aria-hidden", "true");
  return node;
}

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** Tile images load one at a time in all Chats, so at most one full-size image is decoded. */
let imageQueue: Promise<void> = Promise.resolve();

interface Tile {
  button: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  load: () => Promise<string>;
  onDrawn?: (width: number, height: number) => void;
  onError?: (error: unknown) => void;
  inView: boolean;
  queued: boolean;
  /** The tile width in CSS px at the last draw. 0: nothing is drawn. */
  drawnWidth: number;
  /** The canvas has every pixel of the image, so a larger tile needs no new draw. */
  natural: boolean;
}

interface Held {
  sig: string;
  node: HTMLElement;
  /** A head or a day line. It can go, so it holds no scroll place. */
  isMark: boolean;
}

/** One match of Find. `line` is the number of the block in the row of the item `key`. */
type Hit = LineMatch & { key: string };

function createSwitch(active: "Chat" | "Terminal", onChat: () => void, onTerminal: () => void): HTMLElement {
  const switcher = el("div", "chat__switch");
  switcher.setAttribute("role", "group");
  switcher.setAttribute("aria-label", "View");
  const tab = (name: "Chat" | "Terminal", onClick: () => void): HTMLElement => {
    const node = button(name === active ? "is-active" : "", name, onClick);
    node.setAttribute("aria-pressed", String(name === active));
    return node;
  };
  switcher.append(tab("Chat", onChat), tab("Terminal", onTerminal));
  return switcher;
}

/** The same switch over the terminal of a Claude pane, at the same place as in the Chat header. */
export function createTerminalSwitch(onChat: () => void, onStay: () => void): { el: HTMLElement; place(box: PaneBox): void } {
  const corner = el("div", "chat-corner");
  const switcher = createSwitch("Terminal", onChat, onStay);
  // The terminal keeps the focus, and gets no press for its selection.
  switcher.addEventListener("mousedown", (event) => event.preventDefault());
  switcher.addEventListener("pointerdown", (event) => event.stopPropagation());
  corner.append(switcher);
  return {
    el: corner,
    place({ left, top, width, height, pillWidth }) {
      Object.assign(corner.style, { left, top, width, height });
      corner.style.setProperty("--chat-pill", `${pillWidth}px`);
    },
  };
}

/** Small pictures of the pasted images as data URLs, by path. A closed Chat needs them again. */
const thumbs = new Map<string, string>();

/** The middle square of the image. */
async function thumbnail(image: Blob): Promise<string> {
  const bitmap = await createImageBitmap(image);
  const canvas = el("canvas");
  canvas.width = THUMB_PX;
  canvas.height = THUMB_PX;
  const { width, height } = bitmap;
  const side = Math.min(width, height);
  canvas.getContext("2d")?.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, THUMB_PX, THUMB_PX);
  bitmap.close();
  return canvas.toDataURL();
}

/** A button with a file name. A long name is cut before its extension. */
function fileButton(className: string, path: string, onReveal: (path: string) => void): HTMLButtonElement {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  const cut = dot > 0 && name.length - dot <= 10 ? dot : name.length;
  const node = button(`chat-file ${className}`, "", () => onReveal(path));
  node.append(el("span", "chat-file__stem", name.slice(0, cut)), el("span", "", name.slice(cut)));
  return node;
}

/** A user message. Each file that it mentions is a link with the file name. */
function userText(text: string, onReveal: (path: string) => void): HTMLElement {
  const node = el("div", "chat-user__text");
  const parts = mentionParts(text);
  const drawn = parts.slice(0, MAX_FILE_LINKS * 2);
  for (const { text: part, path } of drawn) {
    if (path === null) {
      node.append(part);
      continue;
    }
    const link = fileButton("chat-link", path, onReveal);
    link.title = path;
    node.append(link);
  }
  const rest = parts.slice(drawn.length).map((part) => part.text);
  if (rest.length > 0) node.append(rest.join(""));
  return node;
}

function headOf(name: "You" | "Claude", time: string, title: string): HTMLElement {
  const node = el("div", `chat-head is-${name.toLowerCase()}`);
  const square = el("span", "chat-head__square", name[0]);
  square.setAttribute("aria-hidden", "true");
  node.append(square, el("strong", "", name));
  if (time !== "") {
    const timeEl = el("span", "chat-head__time", time);
    timeEl.title = title;
    node.append(timeEl);
  }
  return node;
}

function markRow({ kind, label, title }: RowMark): HTMLElement {
  if (kind === "head") return headOf("Claude", label, title);
  const node = el("div", "chat-divider chat-day", label);
  node.title = title;
  return node;
}

/** The tool bar of a message. */
function messageTools(text: string, onReply: () => void): HTMLElement {
  const node = el("div", "chat-tools");
  const reply = button("icon-btn chat-reply", "", onReply);
  reply.title = "Reply";
  reply.setAttribute("aria-label", "Reply");
  reply.append(icon("reply"));
  // A click can clear the selection, and that is the quote.
  reply.addEventListener("mousedown", (event) => event.preventDefault());
  const copy = button("icon-btn", "", () => {});
  const show = (result: boolean | null): void => {
    const label = result === null ? "Copy message" : result ? "Copied" : "Couldn't copy";
    copy.title = label;
    copy.setAttribute("aria-label", label);
    copy.replaceChildren(icon(result === null ? "copy" : result ? "check" : "error"));
  };
  show(null);
  copyOnClick(copy, text, show);
  node.append(reply, copy);
  return node;
}

/** The title and the first line of a quote. The tooltip has all of it. */
function fillQuote(node: HTMLElement, { from, time, text }: Quote): void {
  const title = `Reply to ${from === "claude" ? "Claude" : "your message"}${time && `, ${time}`}`;
  const line = text.split("\n").find((part) => part !== "") ?? "";
  node.title = text;
  node.replaceChildren(el("span", "chat-quote__title", title), el("span", "chat-quote__line", line));
}

/** The selected text, if all of the selection is in the node. */
function selectedIn(node: HTMLElement): string {
  const selection = window.getSelection();
  const isInside = !!selection && node.contains(selection.anchorNode) && node.contains(selection.focusNode);
  return isInside ? selection.toString().trim() : "";
}

/** Text is selected in the page or in the field with the focus. */
function hasSelection(): boolean {
  const field = document.activeElement;
  const isField = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement;
  return (isField && field.selectionStart !== field.selectionEnd) || (window.getSelection()?.toString() ?? "") !== "";
}

export function createChatView(callbacks: ChatCallbacks): ChatView {
  let disposed = false;

  // --- Frame ---

  const root = el("section", "chat");
  root.tabIndex = -1;
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Chat");
  root.hidden = true;

  const header = el("div", "chat__header");
  let dot = createStatusDotOrSlot("unknown");
  let dotStatus: AgentStatus = "unknown";
  const titleEl = el("span", "chat__title");
  const wordEl = el("span", "chat__word");
  const ageEl = el("span", "chat__age");
  const switcher = createSwitch("Chat", focus, () => callbacks.onTerminal());
  const close = button("icon-btn chat__close", "", () => callbacks.onClose());
  close.title = "Close Claude";
  close.setAttribute("aria-label", "Close Claude");
  close.append(icon("close"));
  header.append(titleEl, dot, wordEl, ageEl, el("span", "chat__spacer"), switcher, close);

  const body = el("div", "chat__body");
  const log = el("div", "chat__log");
  const column = el("div", "chat__column");
  const olderButton = button("btn chat__older", "Show earlier messages", () => {
    holdPlace(); // the button is at the top, but a short log can be at the bottom too
    callbacks.onOlder();
  });
  olderButton.hidden = true;
  column.append(olderButton);
  log.append(column);
  const stateEl = el("div", "chat__state");
  const pillText = el("span");
  const pill = button("chat__pill", "", () => {
    goToEnd();
    focus();
  });
  pill.append(pillText, icon("chevron-down"));
  pill.hidden = true;
  const preview = el("aside", "chat-preview");
  preview.setAttribute("aria-label", "Image preview");
  body.append(log, stateEl, pill, preview);

  const factsEl = el("div", "chat__facts");
  factsEl.hidden = true;
  const gitEl = el("div", "chat-git");
  gitEl.hidden = true;
  const gitSay = el("span", "shot-sr chat-git__say");
  gitSay.setAttribute("role", "status");
  const liveEl = el("div", "chat__live");
  liveEl.hidden = true;
  const liveMark = el("span", "chat__live-mark");
  liveMark.setAttribute("aria-hidden", "true");
  const liveLabel = el("span", "chat__live-label");
  let liveStep = el("span", "chat__live-step");
  const liveTotal = el("span", "chat__live-total");
  liveEl.append(liveMark, liveLabel, liveStep, liveTotal);
  // Out of the line: a screen reader must not miss the first state of a hidden line.
  const liveSay = el("span", "shot-sr chat__live-say");
  liveSay.setAttribute("role", "status");
  const queueEl = el("div", "chat__queue");
  queueEl.setAttribute("role", "group");
  queueEl.setAttribute("aria-label", "Queued messages");
  queueEl.hidden = true;

  const footer = el("div", "chat__footer");
  footer.setAttribute("role", "status");

  const composer = el("div", "chat__composer");
  const editBar = el("div", "chat__edit");
  editBar.append(el("span", "", "Editing a queued message"), button("chat-link", "Cancel", () => callbacks.onEndEdit(null)));
  editBar.hidden = true;
  const quoteEl = el("div", "chat-quote");
  const quoteText = el("div", "chat-quote__text");
  const quoteRemove = button("icon-btn", "", () => {
    setQuote(null);
    focus();
  });
  quoteRemove.setAttribute("aria-label", "Remove the quote");
  quoteRemove.append(icon("close"));
  quoteEl.append(quoteText, quoteRemove);
  quoteEl.hidden = true;
  const chips = el("div", "chat-chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "Files");
  chips.hidden = true;
  const input = el("textarea");
  input.rows = 1;
  input.placeholder = "Message Claude";
  // macOS changes `"` and `--` while the user types, and that breaks file mentions and commands.
  input.spellcheck = false;
  input.setAttribute("autocorrect", "off");
  input.setAttribute("aria-label", "Message Claude");
  const note = el("span", "chat__note");
  note.setAttribute("role", "status");
  const noteText = el("span");
  note.append(icon("warning"), noteText);
  let picking = false;
  const addButton = button("chat__add", "", () => {
    if (picking) return;
    picking = true;
    void callbacks.onPickFiles().finally(() => (picking = false));
  });
  addButton.title = "Add files";
  addButton.setAttribute("aria-label", "Add files");
  addButton.append(icon("add"));
  const sendButton = button("btn btn--primary chat__send", "", send);
  const sendText = el("span");
  sendButton.append(icon("arrow-up"), sendText);
  const stopText = el("span");
  const stopButton = button("chat__stop", "", () => {
    callbacks.onStop();
    focus();
  });
  stopButton.append(icon("debug-stop"), stopText);
  stopButton.hidden = true;
  const actions = el("div", "chat__actions");
  const modelLabel = createModelLabel({ onModel: callbacks.onModel, onEffort: callbacks.onEffort, onClose: () => focus() });
  actions.append(addButton, note, modelLabel.el, stopButton, sendButton);
  const dropEl = el("div", "chat__drop");
  dropEl.hidden = true;
  composer.append(editBar, quoteEl, chips, input, actions, dropEl);
  const foot = el("div", "chat__foot");
  const stateHint = el("span");
  const keyHint = el("span", "chat__keys");
  foot.append(stateHint, keyHint);
  root.append(header, body, factsEl, gitEl, liveEl, queueEl, footer, composer, foot, liveSay, gitSay);
  const slash = createSlashMenu({
    input,
    root,
    box: composer,
    allowed: () => !beforeEdit && !composer.hidden,
    busy: () => waits || stopping,
    recent: callbacks.recentCommands,
    skills: callbacks.skills,
    load: callbacks.loadSkills,
    run,
  });

  // The view has the focus, not the log, so the scroll keys need help.
  root.addEventListener("keydown", (event) => {
    if (!event.isComposing && isStopKey(event, hasSelection())) {
      event.preventDefault();
      if (!event.repeat) callbacks.onStop();
      return;
    }
    // With a text in the box, the box takes the key.
    if (nextId !== null && !hasContent() && !event.isComposing && event.keyCode !== 229 && isSendNowKey(event)) {
      event.preventDefault();
      if (!event.repeat) callbacks.onSendNow(nextId);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const inBox = event.target === input && (event.key === "PageUp" || event.key === "PageDown");
    if (event.target !== root && !inBox) return;
    // After a click on a message, a typed character still goes to the box.
    if (event.key.length === 1) return focus();
    const page = log.clientHeight * 0.9;
    const steps: Record<string, number> = {
      ArrowUp: -LINE_SCROLL_PX,
      ArrowDown: LINE_SCROLL_PX,
      PageUp: -page,
      PageDown: page,
      Home: -log.scrollHeight,
      End: log.scrollHeight,
    };
    if (!Object.keys(steps).includes(event.key)) return;
    event.preventDefault();
    log.scrollTop += steps[event.key];
  });

  /** Tells that the request in the footer goes on below. */
  let updateMore = (): void => {};

  // --- Scroll place ---

  const nodes = new Map<string, Held>();
  let shownItems: readonly ChatItem[] = [];
  let atBottom = true;
  /** The first visible item and its top, relative to the log. */
  let anchor: { key: string; top: number } | null = null;
  let unseen = 0;
  let newer = false;

  function topOf(node: HTMLElement): number {
    return node.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }

  function holdPlace(): void {
    atBottom = false;
    anchor = null;
    for (const [key, { node, isMark }] of nodes) {
      if (isMark) continue;
      const top = topOf(node);
      if (top + node.offsetHeight > 0 && (!anchor || top < anchor.top)) anchor = { key, top };
    }
  }

  function restorePlace(): void {
    if (log.clientHeight === 0) return; // hidden
    const node = anchor && nodes.get(anchor.key)?.node;
    if (atBottom) log.scrollTop = log.scrollHeight;
    else if (anchor && node) log.scrollTop += topOf(node) - anchor.top;
    updateFacts();
  }

  function goToRow(key: string | null): void {
    const node = key === null ? undefined : nodes.get(key)?.node;
    if (!node) return;
    log.scrollTop += topOf(node) - ROW_MARGIN_PX;
    holdPlace();
    updateFacts();
  }

  function updatePill(): void {
    pill.hidden = !newer && unseen === 0;
    setText(pillText, newer ? "Newest messages" : `${unseen} new ${unseen === 1 ? "message" : "messages"}`);
  }

  log.addEventListener("scroll", () => {
    if (log.clientHeight === 0) return;
    // A match in the last half screen also ends the scroll at the bottom. The view must stay on it.
    if (hitIndex < 0 && log.scrollHeight - log.scrollTop - log.clientHeight <= BOTTOM_PX) {
      atBottom = true;
      unseen = 0;
      updatePill();
    } else {
      holdPlace();
    }
    updateFacts();
  });

  // --- Facts ---

  let facts: TurnFacts | null = null;
  const factsLabel = el("span", "", "Since your last message:");
  const filesFact = button("chat-fact", "", () => goToRow(facts?.firstEdit ?? null));
  const failuresFact = button("chat-fact is-failed", "", () => goToRow(facts?.lastFailure ?? null));
  const answerFact = button("chat-fact", "Start of answer ↑", () => goToRow(facts?.answer ?? null));
  factsEl.append(factsLabel, filesFact, failuresFact, answerFact);

  /** The answer has a fact only while its start is above the visible part. */
  function updateFacts(): void {
    const height = log.clientHeight;
    const { atLeast = false, files = 0, failures = 0, answer = null } = facts ?? {};
    const count = (n: number, noun: string, rest: string): string =>
      `${atLeast ? "At least " : ""}${n} ${noun}${n === 1 ? "" : "s"} ${rest}`;
    setText(filesFact, count(files, "file", "edited here"));
    setText(failuresFact, count(failures, "failure", "not fixed"));
    const node = answer === null ? undefined : nodes.get(answer)?.node;
    filesFact.hidden = files === 0;
    failuresFact.hidden = failures === 0;
    answerFact.hidden = !node || topOf(node) >= 0;
    const hadFocus = factsEl.contains(document.activeElement);
    factsEl.hidden = filesFact.hidden && failuresFact.hidden && answerFact.hidden;
    if (hadFocus && (document.activeElement as HTMLElement).closest("[hidden]")) focus();
    // At once: a scroll event before the size observer would read the lower log as a scroll by the user.
    if (atBottom && log.clientHeight !== height) log.scrollTop = log.scrollHeight;
  }

  // --- Images ---

  const tiles = new Map<Element, Tile>();

  function canDraw(tile: Tile): boolean {
    return !disposed && tile.inView && tiles.has(tile.button) && tile.button.clientWidth > 0;
  }

  function needsDraw(tile: Tile): boolean {
    return canDraw(tile) && !tile.natural && tile.button.clientWidth > tile.drawnWidth * REDRAW_FACTOR;
  }

  function queueDraw(tile: Tile): void {
    if (tile.queued || !needsDraw(tile)) return;
    tile.queued = true;
    imageQueue = imageQueue.then(async () => {
      try {
        if (needsDraw(tile)) await drawTile(tile);
      } catch (error) {
        if (!disposed && tiles.has(tile.button)) failTile(tile, error);
      } finally {
        tile.queued = false;
      }
    });
  }

  async function drawTile(tile: Tile): Promise<void> {
    const url = await tile.load();
    if (!canDraw(tile)) return;
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      if (!canDraw(tile)) return;
      const { naturalWidth, naturalHeight } = image;
      const { clientWidth, clientHeight } = tile.button;
      const fit = Math.min(clientWidth / naturalWidth, clientHeight / naturalHeight);
      const scale = Math.min(1, fit * (window.devicePixelRatio || 1));
      tile.canvas.width = Math.max(1, Math.round(naturalWidth * scale));
      tile.canvas.height = Math.max(1, Math.round(naturalHeight * scale));
      const context = tile.canvas.getContext("2d");
      if (!context) throw new Error("no canvas context");
      context.drawImage(image, 0, 0, tile.canvas.width, tile.canvas.height);
      tile.drawnWidth = clientWidth;
      tile.natural = scale === 1;
      tile.onDrawn?.(naturalWidth, naturalHeight);
    } finally {
      image.removeAttribute("src"); // the browser can drop the decoded image
    }
  }

  function clearTile(tile: Tile): void {
    tile.canvas.width = 0;
    tile.canvas.height = 0;
    tile.drawnWidth = 0;
    tile.natural = false;
  }

  function dropTile(tile: Tile): void {
    tiles.delete(tile.button);
    viewObserver.unobserve(tile.button);
    clearTile(tile);
  }

  function failTile(tile: Tile, error: unknown): void {
    dropTile(tile);
    tile.button.disabled = true;
    tile.button.classList.add("is-failed");
    tile.button.replaceChildren(CANT_SHOW);
    tile.onError?.(error);
  }

  const viewObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const tile = tiles.get(entry.target);
        if (!tile) continue;
        tile.inView = entry.isIntersecting;
        if (tile.inView) queueDraw(tile);
        else if (root.hidden) clearTile(tile); // a drawn tile is small: a scroll must not load its image again
      }
    },
    { root: log, rootMargin: `${VIEW_MARGIN_PX}px 0px` },
  );

  const redrawTiles = debounce(() => tiles.forEach(queueDraw), RESIZE_MS);
  // The column too: the app zoom changes the text height, not the log.
  const sizeObserver = new ResizeObserver(() => {
    slash.resize();
    restorePlace();
    redrawTiles();
    updateMore();
  });
  sizeObserver.observe(log);
  sizeObserver.observe(column);

  function makeTile(name: string, label: string, load: () => Promise<string>): Tile {
    const node = button("chat-tile", "", () => enlarge(name, load));
    node.title = name;
    node.setAttribute("aria-label", label);
    const canvas = el("canvas");
    canvas.width = 0;
    canvas.height = 0;
    node.append(canvas);
    const tile = { button: node, canvas, load, inView: false, queued: false, drawnWidth: 0, natural: false };
    tiles.set(node, tile);
    viewObserver.observe(node);
    return tile;
  }

  let dropPreview: (() => void) | null = null;
  function closePreview(): void {
    dropPreview?.();
    dropPreview = null;
    preview.replaceChildren();
    root.classList.remove("has-preview");
  }

  function enlarge(name: string, load: () => Promise<string>): void {
    if (root.classList.contains("is-single") && window.matchMedia?.(PREVIEW_BESIDE).matches) {
      closePreview();
      const zoom = createZoomImage(name, load);
      dropPreview = zoom.drop;
      preview.onkeydown = zoom.onKeydown;
      const title = el("span", "chat-preview__name", name);
      title.title = name;
      const bar = el("div", "chat-preview__header");
      const close = button("btn", "Close", () => {
        closePreview();
        root.focus();
      });
      bar.append(title, zoom.tools, close);
      preview.append(bar, zoom.stage);
      root.classList.add("has-preview");
      return;
    }
    const zoom = createZoomImage(name, load);
    const close = openModal(
      name,
      (modalBody) => {
        const bar = el("div", "chat-image-modal__bar");
        bar.append(zoom.tools, button("btn", "Close", () => close()));
        modalBody.append(zoom.stage, bar);
      },
      {
        className: "chat-image-modal",
        onClose: zoom.drop,
      },
    );
    zoom.stage.closest<HTMLElement>(".modal")?.addEventListener("keydown", zoom.onKeydown);
  }

  function gallery(images: readonly ChatImage[]): HTMLElement {
    const count = images.length;
    const size = count <= 2 ? 160 : count <= 4 ? 140 : count <= 9 ? 100 : 72;
    const grid = el("div", size < 120 ? "chat-gallery is-small" : "chat-gallery");
    grid.style.setProperty("--tile", `${size}px`);
    const make = (image: ChatImage, i: number): Tile =>
      makeTile(image.name, `Enlarge image ${i + 1} of ${count}`, () => callbacks.loadImage(image));
    const all = images.slice(0, MAX_TILES).map(make);
    grid.append(...all.map((tile) => tile.button));
    if (count > MAX_TILES) {
      const rest = images.slice(MAX_TILES);
      const more = button("chat-gallery__more", `+${rest.length}`, () => {
        const added = rest.map((image, i) => make(image, MAX_TILES + i).button);
        more.replaceWith(...added);
        added[0].focus();
      });
      more.setAttribute("aria-label", `Show ${rest.length} more images`);
      grid.append(more);
    }
    if (count > 1) return grid;
    return withCaption(all[0], grid, images[0].name, images[0].name);
  }

  function withCaption(tile: Tile, grid: HTMLElement, name: string, before: string): HTMLElement {
    const figure = el("figure", "chat-figure");
    const caption = el("figcaption");
    const label = el("span", "", before);
    const open = button("chat-link", "Open", () => tile.button.click());
    open.setAttribute("aria-label", `Open ${name}`);
    caption.append(label, open);
    tile.onDrawn = (width, height) => setText(label, `${name} · ${width} × ${height}`);
    figure.append(grid, caption);
    return figure;
  }

  /** An image path that Claude wrote. Nothing loads before the click. */
  function mentionedImage(path: string): HTMLElement {
    const name = fileName(path);
    const row = el("div", "chat-mention");
    const show = button("chat-link", "Show preview", () => {
      const tile = makeTile(name, `Enlarge ${name}`, () => callbacks.loadImageFile(path));
      const grid = el("div", "chat-gallery");
      grid.style.setProperty("--tile", "160px");
      grid.append(tile.button);
      tile.onError = (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        const lines =
          code === "not_found"
            ? [`Can't find ${name}`, `Claude named it ${path}.`]
            : [code === "outside_root" ? "Cowbell only previews images in this project." : CANT_SHOW];
        row.replaceChildren(icon("warning"), ...lines.map((line) => el("span", "", line)));
      };
      row.replaceChildren(withCaption(tile, grid, name, `Loading ${name}`));
    });
    const pathEl = el("span", "chat-mention__path", path);
    pathEl.title = path;
    row.append(icon("file-media"), pathEl, show);
    return row;
  }

  // --- Items ---

  function summary(...parts: HTMLElement[]): HTMLElement {
    const node = el("summary");
    node.append(icon("chevron-right"), ...parts);
    return node;
  }

  function detail(text: string): HTMLElement {
    const node = el("span", "chat-detail", text);
    node.title = text;
    return node;
  }

  function toolRow(item: Extract<ChatItem, { kind: "tool" }>): HTMLElement {
    const node = el("details", "chat-tool");
    const state = el("span", `chat-tool__state is-${item.state}`, stateText(item.state, item));
    const label = detail(item.detail);
    if (item.description) label.title = `${item.description}\n${item.detail}`;
    node.append(summary(el("span", "chat-verb", item.verb), label, state));
    // Most rows stay closed, so the body waits for the first opening.
    node.addEventListener("toggle", () => {
      if (!node.open || node.childElementCount > 1) return;
      const content = el("div", "chat-tool__body");
      if (item.description) content.append(el("div", "chat-tool__description", item.description));
      for (const [className, text] of [[item.command ? "chat-tool__command" : "", item.input], ["", item.output]]) {
        if (text === "") continue;
        const lines = text.replace(/\n$/, "").split("\n");
        content.append(shortened(lines, (part) => el("pre", className, part.join("\n"))));
      }
      node.append(content);
    });
    const lines = item.state === "failed" ? lastLines(item.output) : [];
    if (lines.length === 0) return node;
    // Not in the `details`: these lines show also while the row is closed.
    const row = el("div", "chat-failed");
    const error = el("div", "chat-error");
    error.append(...lines.map((line) => el("div", "", line)));
    row.append(node, error);
    return row;
  }

  function diffCard(item: Extract<ChatItem, { kind: "diff" }>): HTMLElement {
    const node = el("details", "chat-diff");
    node.append(
      summary(
        el("span", "chat-verb", item.verb),
        detail(item.path),
        el("span", "chat-diff__added", `+${item.added}`),
        el("span", "chat-diff__removed", `-${item.removed}`),
      ),
      shortened(item.diff.split("\n"), (lines) => {
        const scroller = el("div", "chat-diff__body");
        scroller.append(diffLinesElement(lines.join("\n")));
        return scroller;
      }),
    );
    return node;
  }

  function unknownNote(): HTMLElement {
    const node = el("div", "chat-note");
    node.append(icon("warning"), el("span", "", "Cowbell can't show this part of the chat yet."));
    return node;
  }

  /** One item that fails must not stop the rest of the chat. */
  function safeBuild(item: ChatItem): HTMLElement {
    try {
      return build(item);
    } catch {
      return unknownNote(); // no log: the error can hold chat text
    }
  }

  function build(item: ChatItem): HTMLElement {
    switch (item.kind) {
      case "user": {
        const node = el("div", "chat-user");
        const { time, title } = timeOf(item.time);
        node.append(headOf("You", time, title));
        const { quote, text } = splitQuote(item.text);
        if (quote) {
          const card = button("chat-quote__text", "", () => goToQuote(item.key, quote));
          fillQuote(card, quote);
          node.append(card);
        }
        const body = userText(text, callbacks.onReveal);
        if (text) node.append(body);
        if (item.text) {
          node.append(messageTools(item.text, () => reply("user", time, text, selectedIn(body))));
          addMessageMenu(node, body, item.text, (selected) => reply("user", time, text, selected));
        }
        if (item.images.length > 0) node.append(gallery(item.images));
        return node;
      }
      case "text": {
        const node = el("div", "chat-text");
        const answer = (selected: string): void => reply("claude", timeOf(item.time).time, item.markdown, selected);
        const tools = messageTools(item.markdown, () => answer(selectedIn(node)));
        addMessageMenu(node, node, item.markdown, answer);
        node.append(renderMarkdown(item.markdown), ...imagePaths(item.markdown).map(mentionedImage), tools);
        return node;
      }
      case "tool":
        return toolRow(item);
      case "diff":
        return diffCard(item);
      case "images":
        return gallery(item.images);
      case "note":
        if (item.note === "info") return el("div", "chat-note", item.text);
        if (item.note === "setting") {
          const { time, title } = timeOf(item.time);
          return createSwitchCard(item, headOf("You", time, title));
        }
        return item.note === "compacted"
          ? el("div", "chat-divider", "Claude shortened the chat here")
          : el("div", "chat-note", "You stopped Claude here.");
      case "unknown":
        return unknownNote();
    }
  }

  /** The quote is the selection in the message, or all of the message. */
  function reply(from: Quote["from"], time: string, text: string, selected: string): void {
    const quote = makeQuote(from, time, selected || text);
    if (quote.text !== "") setQuote(quote);
    focus();
  }

  /** The right-click menu of a message. `body` holds the text that a quote can have. */
  function addMessageMenu(node: HTMLElement, body: HTMLElement, raw: string, onReply: (selected: string) => void): void {
    // WebKit selects the word under a right click before `contextmenu`, and that is not a choice of the user.
    let pressed: string | null = null;
    node.addEventListener("mousedown", (event) => {
      pressed = event.button === 2 || (event.button === 0 && event.ctrlKey) ? selectedIn(body) : null;
    });
    node.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const selected = pressed ?? selectedIn(body);
      pressed = null;
      if (selected === "") window.getSelection()?.removeAllRanges();
      const copy = (text: string) => (): void => {
        focus();
        void writeToClipboard(text).then((ok) => ok || setNote("Couldn't copy."));
      };
      const items: MenuItemSpec[] = [
        { id: "reply", label: selected ? "Reply to Selection" : "Reply", icon: "reply", disabled: composer.hidden, onSelect: () => onReply(selected) },
        ...(selected ? [{ id: "copySelection", label: "Copy Selection", icon: "copy", separatorBefore: true, onSelect: copy(selected) }] : []),
        { id: "copy", label: "Copy Message", icon: "copy", onSelect: copy(raw) },
      ];
      const layer = document.getElementById("overlay-root") ?? document.body;
      openMenu(layer, { left: event.clientX, top: event.clientY }, items, { returnFocusTo: composer.hidden ? root : input });
      // `openMenu` does not keep the menu in the window.
      const menu = layer.lastElementChild as HTMLElement;
      const { width, height } = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(event.clientX, window.innerWidth - width - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(event.clientY, window.innerHeight - height - 4))}px`;
    });
  }

  /** Goes to the quoted message. With none or two of them in memory, nothing moves. */
  function goToQuote(key: string, quote: Quote): void {
    const before = shownItems.slice(0, shownItems.findIndex((item) => item.key === key));
    const found = before.filter((item) => {
      const node = nodes.get(item.key)?.node;
      if (quote.from === "claude") return item.kind === "text" && hasQuote(quote, item.markdown, node?.textContent ?? "");
      const shown = node?.querySelector(".chat-user__text")?.textContent ?? "";
      return item.kind === "user" && hasQuote(quote, splitQuote(item.text).text, shown);
    });
    const node = found.length === 1 ? nodes.get(found[0].key)?.node : undefined;
    if (!node) return;
    goToRow(found[0].key);
    node.classList.add("is-found");
    window.setTimeout(() => node.classList.remove("is-found"), FOUND_MS);
  }

  function release(node: HTMLElement): void {
    for (const tile of Array.from(tiles.values())) if (node.contains(tile.button)) dropTile(tile);
  }

  function setItems(items: readonly ChatItem[], options: { older: boolean; newer: boolean; live?: boolean }): void {
    if (disposed) return;
    shownItems = items;
    let lastKnown = -1;
    items.forEach((item, i) => {
      if (nodes.has(item.key)) lastKnown = i;
    });
    // After a window of old lines (`newer` of the last call), the rows at the end are not new.
    if (lastKnown >= 0 && !atBottom && !newer) unseen += items.length - 1 - lastKnown;
    if (lastKnown < 0) unseen = 0;
    if (items.length === 0) {
      atBottom = true; // the next items are another chat
      closePreview();
      closeFind();
    }

    const marks = rowMarks(items, new Date());
    const rows = items.flatMap((item) => [
      ...(marks.get(item.key) ?? []).map((mark) => ({
        key: mark.key,
        sig: `${mark.label}|${mark.title}`,
        isMark: true,
        make: () => markRow(mark),
      })),
      { key: item.key, sig: item.sig, isMark: false, make: () => safeBuild(item) },
    ]);
    const keys = new Set(rows.map((row) => row.key));
    for (const [key, { node }] of Array.from(nodes)) {
      if (keys.has(key)) continue;
      release(node);
      node.remove();
      nodes.delete(key);
    }
    // The rows after the rows on the screen fade in. A first draw and an older page have none.
    let lastHeld = -1;
    rows.forEach((row, i) => {
      if (nodes.has(row.key)) lastHeld = i;
    });
    const fades = lastHeld >= 0 && rows.length - 1 - lastHeld <= NEW_ROWS && !noSweep();
    // A stable node must not move: a move drops the text selection.
    let cursor = olderButton.nextElementSibling;
    for (const [i, { key, sig, isMark, make }] of rows.entries()) {
      const held = nodes.get(key);
      if (held?.sig === sig) {
        if (held.node === cursor) cursor = cursor.nextElementSibling;
        else column.insertBefore(held.node, cursor);
        continue;
      }
      const node = make();
      if (held) {
        const before = detailsOf(held.node);
        const after = detailsOf(node);
        if (before && after) after.open = before.open;
        if (held.node === cursor) cursor = cursor.nextElementSibling;
        release(held.node);
        held.node.remove();
      }
      column.insertBefore(node, cursor);
      nodes.set(key, { sig, node, isMark });
      // Only the opacity: the scroll place reads the position of a row.
      if (!held && fades && i > lastHeld) node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: NEW_MS, easing: "ease-out" });
    }
    const roles = textRoles(items, options.live ?? false);
    for (const [key, { node }] of nodes) {
      node.classList.toggle("is-remark", roles.get(key) === "remark");
      node.classList.toggle("is-answer", roles.get(key) === "answer");
    }
    olderButton.hidden = !options.older;
    newer = options.newer;
    restorePlace();
    updatePill();
    if (hitWaits) showHit(false);
    else markHits();
  }

  // --- Find ---

  let findBar: FindBar | null = null;
  /** The newest match is the first. */
  let hits: Hit[] = [];
  let hitIndex = -1;
  /** The session has more matches than `hits`. */
  let hitsCut = false;
  /** The lines around the current match are not in the page yet. */
  let hitWaits = false;
  /** Drops the answer to an older query. */
  let findSeq = 0;
  let findTimer: number | undefined;

  // The user opens a row or presses "Show all". This listener runs before the one that adds the text, so the marks wait.
  for (const kind of ["toggle", "click"]) {
    log.addEventListener(kind, () => void (findBar && window.setTimeout(markHits)), true);
  }

  /** Builds each row as Chat shows it, because the file has the marks of Markdown. Only one row is in memory at a time.
   * It stops when `seq` is old. */
  async function hitsIn(items: readonly ChatItem[], query: string, seq: number): Promise<Hit[]> {
    const found: Hit[] = [];
    let since = performance.now();
    for (const item of [...items].reverse()) {
      if (seq !== findSeq || found.length >= MAX_HITS) break;
      const isSearched = item.kind === "tool" ? item.command : item.kind === "user" || item.kind === "text" || item.kind === "diff";
      if (!isSearched) continue;
      const row = safeBuild(item);
      openDetails(row);
      showAll(row);
      const texts = findBlocks(row).map((block) => block.textContent ?? "");
      for (const match of findMatches(texts, query).reverse()) found.push({ key: item.key, ...match });
      release(row);
      if (performance.now() - since < SLICE_MS) continue;
      await new Promise((resolve) => window.setTimeout(resolve));
      since = performance.now();
    }
    return found;
  }

  /** `null`: the row is not in the page, or the match is in a part that is not open. */
  function rangeOf({ key, line, start, end }: Hit, blocks = new Map<string, HTMLElement[]>()): Range | null {
    const node = nodes.get(key)?.node;
    if (!node) return null;
    if (!blocks.has(key)) blocks.set(key, findBlocks(node));
    const block = blocks.get(key)?.[line];
    return block ? rangeIn(block, start, end) : null;
  }

  function markHits(): void {
    if (!findBar) return; // the marks can be those of another bar
    const blocks = new Map<string, HTMLElement[]>();
    const ranges = hits.map((hit) => rangeOf(hit, blocks));
    paintMarks(ranges.filter((range) => range !== null), ranges[hitIndex] ?? null);
  }

  /** Goes to the current match. `ask`: a match outside the lines in memory asks for its page, and `setItems` comes back
   * here. Any other draw can come first, so that call does not ask again. */
  function showHit(ask: boolean): void {
    const hit: Hit | undefined = hits[hitIndex];
    const node = hit && nodes.get(hit.key)?.node;
    if (hit && !node) {
      const at = offsetOf(hit);
      const isHere = (olderButton.hidden || offsetOf(shownItems[0]) <= at) && (!newer || at <= offsetOf(shownItems[shownItems.length - 1]));
      if (isHere) {
        // Chat does not show this line, such as the `/clear` at the start of a session. The next match can need a page.
        hits.splice(hitIndex, 1);
        hitIndex = Math.min(hitIndex, hits.length - 1);
        return showHit(true);
      }
      hitWaits = true;
      if (!ask || !findBar) return;
      setText(findBar.count, "Loading…");
      return callbacks.onFindPage(at);
    }
    dropPage();
    if (hit && node) {
      openDetails(node);
      let range = rangeOf(hit);
      if (!range) {
        showAll(node);
        range = rangeOf(hit);
      }
      const place = (range ?? node).getBoundingClientRect();
      // A long line of code scrolls in its own box.
      const code = range?.startContainer.parentElement?.closest("pre, .chat-diff__body, .chat-table");
      if (code) code.scrollLeft += place.left - code.getBoundingClientRect().left - code.clientWidth / 2;
      log.scrollTop += place.top - log.getBoundingClientRect().top - log.clientHeight / 2;
      holdPlace();
      updateFacts();
    }
    showCount();
    markHits();
  }

  function showCount(): void {
    if (findBar) setText(findBar.count, `${hitIndex + 1}/${hits.length}${hitsCut ? "+" : ""}`);
  }

  /** The row of the match is here, or the user left it. So a page that comes late must not replace the lines. */
  function dropPage(): void {
    if (!hitWaits) return;
    hitWaits = false;
    callbacks.onFindPage(null);
    showCount();
  }

  function pageFailed(): void {
    if (hitWaits && findBar) setText(findBar.count, "Can't load");
  }

  function stepHit(step: 1 | -1): void {
    if (hits.length === 0) return;
    // The page of this match did not come yet. Its read can have failed, so this asks again.
    if (!hitWaits) hitIndex = stepIndex(hitIndex, hits.length, step);
    showHit(true);
  }

  function findNow(): void {
    if (!findBar) return;
    const query = findBar.input.value;
    const isEmpty = query.trim() === "";
    const seq = ++findSeq;
    window.clearTimeout(findTimer);
    hits = [];
    hitIndex = -1;
    dropPage();
    markHits();
    setText(findBar.count, isEmpty ? "" : "Searching…");
    if (isEmpty) return;
    findTimer = window.setTimeout(async () => {
      try {
        const { items, more } = await callbacks.onFind(query);
        const found = await hitsIn(items, query, seq);
        if (seq !== findSeq) return;
        hits = found.slice(0, MAX_HITS);
        hitsCut = more || found.length >= MAX_HITS;
        hitIndex = hits.length > 0 ? 0 : -1;
        showHit(true);
      } catch {
        if (seq === findSeq && findBar) setText(findBar.count, "Can't search");
      }
    }, SEARCH_DELAY_MS);
  }

  function openFind(): void {
    if (root.hidden || log.hidden) return;
    const selected = selectedIn(log);
    if (!findBar) {
      findBar = createFindBar("Find in chat", findNow, stepHit, (byKey) => {
        closeFind();
        if (byKey) focus();
      }, 1);
      switcher.before(findBar.el); // in the header, left of Chat | Terminal
    }
    if (selected && !selected.includes("\n")) findBar.input.value = selected;
    findNow(); // also for the same text: the chat can have new messages
    findBar.input.focus();
    findBar.input.select();
  }

  function closeFind(): void {
    const wasOpen = findBar !== null;
    findBar?.remove();
    findBar = null;
    window.clearTimeout(findTimer);
    findSeq++;
    hits = [];
    hitIndex = -1;
    dropPage();
    // A match at the end did not scroll, so no event follows. A hidden log has no height.
    if (wasOpen && log.clientHeight > 0 && log.scrollHeight - log.scrollTop - log.clientHeight <= BOTTOM_PX) {
      atBottom = true;
      unseen = 0;
      updatePill();
    }
  }

  // --- Message box ---

  let sending = false;
  let locked = false;
  /** The content of the message box. Only `input` has the present text. */
  let box: Draft = { quote: null, text: "", files: [] };
  /** The box from before the edit of a queued message. */
  let beforeEdit: Draft | null = null;
  /** The pastes that are not saved yet. */
  let saving = 0;
  let pasteError = "";
  /** A new message waits in the queue. */
  let waits = false;
  let stopping = false;
  /** The box at the last Send. */
  let atSend: Draft | null = null;
  /** The box had the focus when a footer replaced it. */
  let boxHadFocus = false;

  function focus(): void {
    (composer.hidden ? root : input).focus({ preventScroll: true });
  }

  function goToEnd(): void {
    dropPage();
    atBottom = true;
    unseen = 0;
    if (newer) callbacks.onNewest();
    restorePlace();
    updatePill();
  }

  /** The box grows with its text. The CSS has the limit. */
  function fitInput(): void {
    input.style.height = "auto";
    if (input.scrollHeight > 0) input.style.height = `${input.scrollHeight}px`;
    restorePlace(); // the measure makes the log higher for a moment, and that moves its scroll place
  }

  function content(): Draft {
    return { ...box, text: input.value };
  }

  /** A quote alone is not a message. */
  function hasContent(): boolean {
    return input.value.trim() !== "" || box.files.length > 0;
  }

  function ready(): boolean {
    return !sending && !locked && saving === 0 && hasContent();
  }

  function setNote(text: string, kind?: "info"): void {
    note.classList.toggle("is-error", text !== "" && kind !== "info");
    setText(noteText, text);
  }

  function updateSend(): void {
    slash.refresh(); // the box, the lock or the state of Claude is new
    const isReady = ready();
    const name = beforeEdit ? "Save" : sending ? "Sending" : waits ? "Queue" : "Send";
    sendButton.disabled = !isReady;
    sendButton.classList.toggle("is-wide", name === "Sending" || (name !== "Send" && hasContent()));
    sendButton.title = name;
    sendButton.setAttribute("aria-label", name);
    setText(sendText, name);
    const next = nextId !== null && !hasContent() ? `${SEND_NOW_DISPLAY} to send the next message now` : "";
    setText(keyHint, !isReady ? next : beforeEdit ? "Return to save" : waits ? "Return to queue" : "Return to send, Shift-Return for a new line");
  }

  function onDraft(): void {
    updateSend();
    setNote(saving > 0 ? ADDING : "", "info");
    fitInput();
  }

  /** The object stays: an image that is not saved yet goes to it. */
  function setDraft(next: Draft): void {
    Object.assign(beforeEdit ?? box, next);
    if (!beforeEdit) drawBox();
  }

  function drawBox(): void {
    input.value = box.text;
    setQuote(box.quote);
    setFiles(box.files);
  }

  function setQuote(quote: Quote | null): void {
    box.quote = quote;
    quoteEl.hidden = quote === null;
    if (quote) fillQuote(quoteText, quote);
    fitInput();
  }

  function send(): void {
    if (!ready()) return;
    if (beforeEdit) return callbacks.onEndEdit(joinDraft(content()));
    const commands = allCommands(callbacks.skills());
    const exact = exactCommand(input.value, commands);
    if (exact) return run(exact);
    const name = commandName(input.value);
    if (commands.some((c) => c.name === name)) callbacks.onCommandUsed(name as string);
    slash.dismiss();
    atSend = content();
    callbacks.onSend(joinDraft(atSend));
  }

  /** A command from the menu, or a full name in the box. */
  function run({ name, kind }: Command): void {
    if (sending || locked || saving > 0) return;
    callbacks.onCommandUsed(name);
    if (kind === "menu") {
      input.value = "";
      onDraft();
      if (modelLabel.open(name === "effort")) return;
    }
    const text = `/${name}`;
    input.value = text;
    slash.dismiss();
    onDraft();
    // The quote stays in the box: before the "/", it would make the command a text.
    atSend = { quote: null, text, files: waitsForClaude(text) ? [] : box.files };
    callbacks.onSend(joinDraft(atSend));
  }

  function setFiles(next: readonly string[]): void {
    const files = Array.from(new Set(next));
    box.files = files;
    const old = Array.from(chips.children) as HTMLElement[];
    for (const node of old) if (!files.includes(node.title)) node.remove();
    // A tile that stays does not move, so it keeps the focus.
    files.forEach((path, i) => {
      const at = chips.children[i] as HTMLElement | undefined;
      if (at?.title !== path) chips.insertBefore(old.find((node) => node.title === path) ?? chip(path), at ?? null);
    });
    chips.hidden = files.length === 0;
    onDraft();
  }

  function chip(path: string): HTMLElement {
    const node = el("div", "chat-chip");
    node.title = path;
    const thumb = thumbs.get(path);
    const picture = el("span", "chat-chip__picture");
    picture.append(thumb === undefined ? icon("file") : Object.assign(el("img", "chat-chip__thumb"), { src: thumb, alt: "", draggable: false }));
    const label = el("div", "chat-chip__label");
    const from = PASTED.test(path) ? "Pasted image" : (path.split(/[\\/]/).filter(Boolean).at(-2) ?? "");
    label.append(fileButton("chat-chip__name", path, callbacks.onReveal), el("span", "chat-chip__from", from));
    const remove = button("icon-btn", "", () => {
      const index = box.files.indexOf(path);
      setFiles(box.files.filter((file) => file !== path));
      const next = chips.querySelectorAll<HTMLElement>(".icon-btn")[index];
      if (next) next.focus();
      else focus();
    });
    remove.setAttribute("aria-label", `Remove ${fileName(path)}`);
    remove.append(icon("close"));
    node.append(picture, label, remove);
    return node;
  }

  function addFiles(paths: readonly string[]): boolean {
    if (composer.hidden) return false;
    // Claude cannot read such a path as a mention, so it goes in the text.
    const plain = paths.filter((path) => !canMention(path));
    if (plain.length > 0) {
      const { selectionStart: from, selectionEnd: to, value } = input;
      const space = from > 0 && !/\s/.test(value[from - 1]) ? " " : "";
      input.setRangeText(`${space}${plain.join(" ")} `, from, to, "end");
    }
    setFiles([...box.files, ...paths.filter(canMention)]);
    chips.scrollTop = chips.scrollHeight;
    focus();
    return true;
  }

  async function addImages(images: readonly Blob[]): Promise<void> {
    if (saving === 0) pasteError = "";
    saving++;
    onDraft();
    const target = box; // an edit of a queued message can start or end during the save
    let other = ""; // for example the reason of a failed send
    let otherKind: "info" | undefined;
    for (const image of images) {
      try {
        const path = await callbacks.savePastedImage(image);
        const thumb = await thumbnail(image).catch(() => null); // the chip then has an icon
        if (thumb !== null) thumbs.set(path, thumb);
        if (noteText.textContent !== ADDING) {
          other = noteText.textContent ?? "";
          otherKind = note.classList.contains("is-error") ? undefined : "info";
        }
        target.files = [...target.files, path];
        if (target !== box) continue;
        setFiles(target.files);
        chips.scrollTop = chips.scrollHeight;
      } catch (error) {
        const code = String((error as { code?: unknown } | null)?.code);
        pasteError = PASTE_ERRORS.get(code) ?? "Can't add this image. Try again.";
      }
    }
    saving--;
    onDraft();
    if (saving === 0) setNote(pasteError || other, pasteError ? undefined : otherKind);
  }

  input.addEventListener("input", onDraft);
  input.addEventListener("paste", (event) => {
    const data = event.clipboardData;
    const images = Array.from(data?.files ?? []).filter((file) => file.type.startsWith("image/"));
    const text = data?.getData("text/plain") ?? "";
    // Finder can add the names of the copied files as text.
    const onlyNames = text.split(/[\r\n]+/).every((line) => line === "" || images.some((file) => file.name === fileName(line)));
    if (images.length === 0 || !onlyNames) return; // a normal paste
    event.preventDefault();
    void addImages(images);
  });
  input.addEventListener("keydown", (event) => {
    // 229: WebKit sends the Enter that ends an IME composition after `compositionend`.
    if (event.isComposing || event.keyCode === 229) return;
    if (slash.onKeydown(event)) return;
    if (event.key === "Backspace" && input.value === "" && box.files.length > 0 && !event.repeat && !event.isComposing) {
      event.preventDefault();
      return setFiles(box.files.slice(0, -1));
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) send();
  });

  composer.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !beforeEdit || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    callbacks.onEndEdit(null);
  });

  // --- Queue ---

  let queueSig = "";
  /** The messages of the last draw. Another message rises out of the message box. */
  let queuedIds: readonly number[] = [];
  /** The first message of the queue, when "Send now" can send it. */
  let nextId: number | null = null;
  /** The place of the message that the user removes now. */
  let removedAt: number | null = null;

  function setQueue(next: QueueState): void {
    const { messages, sendingId, error, status: agent, ready: isBetweenTurns, editingId } = next;
    const sig = JSON.stringify(next);
    if (sig === queueSig) return;
    queueSig = sig;
    const inTurn = agent === "working" && !isBetweenTurns;
    waits = inTurn || agent === "blocked" || messages.length > 0;
    stopping = next.stopping;
    const canSend = agent !== null && agent !== "blocked" && editingId === null;
    nextId = canSend && sendingId === null && !stopping ? (messages[0]?.id ?? null) : null;
    updateSend();
    setText(stateHint, agent === "blocked" ? "Messages wait until you answer" : "");
    stopButton.hidden = !inTurn && !stopping;
    stopButton.disabled = stopping;
    stopButton.title = stopping ? "Stopping" : `Stop (${STOP_DISPLAY})`;
    stopButton.setAttribute("aria-label", stopping ? "Stopping" : "Stop");
    setText(stopText, stopping ? "Stopping" : "");
    const active = document.activeElement;
    const hadFocus = queueEl.contains(active);
    const focusedKey = hadFocus ? (active as HTMLElement).dataset.key : undefined;
    const { scrollTop } = queueEl;
    const isStopped = editingId === null && (error !== null || agent === null);
    let state = canSend ? "Sends when Claude finishes" : "Waits for your answer";
    if (editingId !== null) state = "Waits for your edit";
    if (isStopped) state = "Stopped";
    const title = el("div", "chat__queue-title");
    title.append(el("span", "", `${messages.length} queued`), el("span", isStopped ? "chat__queue-state is-stopped" : "chat__queue-state", state));
    if (isStopped && canSend && messages.length > 0) {
      const go = button("chat-link", "Continue", () => callbacks.onSendNow(messages[0].id));
      go.disabled = sendingId !== null || stopping;
      go.dataset.key = "continue";
      title.append(go);
    }
    const removers: (HTMLButtonElement | null)[] = [];
    const rows = messages.map(({ id, text, failed }, i) => {
      const row = el("div", failed === null ? "chat__queue-row" : "chat__queue-row is-failed");
      const short = shortMentions(text);
      const label = el("span", "chat__queue-text", short);
      label.title = text;
      if (splitQuote(text).quote) row.append(icon("reply"));
      row.append(label);
      if (id === sendingId) {
        row.append(el("span", "chat__queue-sending", "Sending"));
        removers.push(null);
        return row;
      }
      if (id === editingId) row.append(el("span", "chat__queue-sending", "Editing"));
      // One edit at a time, or the text of the first one would be lost.
      else if (editingId === null && agent !== null) {
        const edit = button("icon-btn", "", () => callbacks.onEdit(id));
        edit.dataset.key = `${id}:edit`;
        edit.title = "Edit";
        edit.setAttribute("aria-label", `Edit: ${short.slice(0, 40)}`);
        edit.append(icon("edit"));
        row.append(edit);
      }
      if (canSend) {
        const now = button("chat-link", "Send now", () => callbacks.onSendNow(id));
        now.disabled = sendingId !== null || stopping;
        now.dataset.key = `${id}:send`;
        if (i === 0) now.title = `Send now (${SEND_NOW_DISPLAY})`;
        row.append(now);
      }
      const remove = button("icon-btn", "", () => {
        removedAt = i;
        callbacks.onUnqueue(id);
        removedAt = null;
      });
      remove.dataset.key = `${id}:remove`;
      remove.title = "Remove from queue";
      remove.setAttribute("aria-label", `Remove from queue: ${short.slice(0, 40)}`);
      remove.append(icon("close"));
      removers.push(remove);
      row.append(remove);
      return row;
    });
    const parts = [title, ...rows];
    if (error !== null) {
      const reason = el("div", "chat__queue-error", error);
      reason.setAttribute("role", "alert");
      parts.push(reason);
    }
    queueEl.replaceChildren(...parts);
    if (!noSweep()) {
      rows.forEach((row, i) => {
        if (!queuedIds.includes(messages[i].id)) row.animate?.([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: NEW_MS, easing: EASE_OUT });
      });
    }
    queuedIds = messages.map((m) => m.id);
    queueEl.hidden = messages.length === 0;
    queueEl.scrollTop = scrollTop;
    restorePlace();
    if (removedAt !== null) {
      const next = removers.slice(removedAt).find((node) => node !== null);
      if (next) next.focus();
      else focus();
    } else if (hadFocus) {
      // Not to the X of another message: a key press can be on its way.
      const same = Array.from(queueEl.querySelectorAll("button")).find((b) => b.dataset.key === focusedKey && !b.disabled);
      if (same) same.focus();
      else focus();
    }
  }

  // --- Status, header, footer ---

  let status: ChatStatus | null = null;
  function setStatus(next: ChatStatus): void {
    if (next === status) return;
    status = next;
    log.hidden = next !== "ready";
    stateEl.hidden = next === "ready";
    stateEl.replaceChildren();
    if (next === "ready") {
      restorePlace();
      return;
    }
    const { icon: name, title, text } = STATES[next];
    stateEl.append(icon(name), el("strong", "", title), el("span", "", text));
    if (next === "unreadable") {
      stateEl.append(button("btn btn--primary", "Open Terminal", () => callbacks.onTerminal()));
    }
  }

  const noSweep = (): boolean => disposed || root.hidden || log.hidden || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  function reveal(): void {
    if (noSweep()) return;
    const line = el("div", "chat__wipe");
    body.append(line);
    if (!line.animate) return line.remove();
    line.animate([{ top: "0%" }, { top: "100%" }], WIPE_MS).onfinish = () => line.remove();
    log.animate([{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }], WIPE_MS);
  }

  let closeSessions = (): void => {};

  function showSessions(rows: Parameters<ChatView["showSessions"]>[0], onPick: (id: string) => void): void {
    closeSessions();
    if (disposed || root.hidden || composer.hidden) return;
    const layer = document.getElementById("overlay-root") ?? document.body;
    const items: MenuItemSpec[] = rows.map(({ id, title, age }) => ({ id, label: title, shortcut: age, onSelect: () => onPick(id) }));
    if (items.length === 0) items.push({ id: "none", label: "No earlier sessions", disabled: true });
    const box = composer.getBoundingClientRect();
    closeSessions = openMenu(layer, { left: box.left, top: box.top }, items, { heading: "Resume", returnFocusTo: input });
    const menu = layer.lastElementChild as HTMLElement;
    menu.classList.add("chat-sessions");
    menu.style.width = `${box.width}px`;
    menu.style.maxHeight = `${Math.max(0, Math.min(box.top - 12, 320))}px`;
    menu.style.top = `${Math.max(4, box.top - menu.offsetHeight - 6)}px`;
    // With no row, the menu takes the focus: Esc in the message box can stop Claude.
    if (rows.length === 0) {
      menu.tabIndex = -1;
      menu.focus();
    }
  }

  // A copy of the old messages goes away. The real log changes below it at once.
  function wipe(): void {
    if (noSweep()) return;
    const ghost = log.cloneNode(true) as HTMLElement;
    ghost.classList.add("chat__ghost");
    ghost.inert = true;
    ghost.setAttribute("aria-hidden", "true");
    const line = el("div", "chat__wipe");
    body.append(ghost, line);
    ghost.scrollTop = log.scrollTop;
    const done = (): void => {
      ghost.remove();
      line.remove();
    };
    if (!ghost.animate) return done();
    line.animate([{ top: "100%" }, { top: "0%" }], WIPE_MS);
    ghost.animate([{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 0 100% 0)" }], { duration: WIPE_MS, fill: "forwards" }).onfinish = done;
  }

  /** The state and the request of the footer on the screen. */
  let footerSig = "";
  /** The question on the screen, and when it came. */
  let answerKey = "";
  /** The open box for an own answer, with its text. `key`: the question. */
  let writing: { key: string; number: number; text: string } | null = null;
  let answerSince = 0;
  function setFooter(next: ChatFooter, request?: PendingRequest, answer: Answer | null = null, busy = false): void {
    const sig = JSON.stringify([next, request, answer, busy]);
    if (sig === footerSig) return;
    footerSig = sig;
    const withFocus = document.activeElement;
    const choice = withFocus instanceof HTMLElement ? withFocus.dataset.choice : undefined;
    const sameQuestion = answer !== null && answer.key === answerKey;
    if (answer !== null && writing?.key !== answer.key) writing = null;
    if (!sameQuestion) answerSince = performance.now();
    answerKey = answer?.key ?? "";
    const scrolled = footer.querySelector(".chat-request")?.scrollTop ?? 0;
    const boxShows = next === "normal" || next === "blocked";
    footer.hidden = next === "normal";
    const inFooter = footer.contains(withFocus);
    composer.hidden = !boxShows;
    foot.hidden = !boxShows;
    if (!boxShows) modelLabel.close();
    if (boxShows) fitInput();
    // A hidden element loses the focus, and the keys must stay in Chat.
    else if (composer.contains(withFocus)) boxHadFocus = true;
    slash.refresh();
    footer.replaceChildren();
    updateMore = () => {};
    if (next !== "normal") {
      const { icon: name, text, button: label } = FOOTERS[next];
      const action = button(answer ? "btn" : "btn btn--primary", label, () => (next === "suspended" ? callbacks.onResume() : callbacks.onTerminal()));
      footer.className = `chat__footer is-${next}`;
      const hasCalls = request !== undefined && request.calls.length > 0;
      if (hasCalls) footer.append(...requestCard(request, action, answer, busy));
      else footer.append(icon(name), el("span", "chat__footer-text", request?.title ?? text), action);
      footer.classList.toggle("is-request", hasCalls);
      footer.classList.toggle("has-answer", hasCalls && answer !== null);
      const content = footer.querySelector<HTMLElement>(".chat-request");
      if (sameQuestion && content) content.scrollTop = scrolled;
      updateMore();
      if (choice !== undefined && answer !== null) {
        // To the same option, or to the text of a new question: the next Enter must not choose.
        const same = sameQuestion ? Array.from(footer.querySelectorAll<HTMLElement>("[data-choice]")).find((b) => b.dataset.choice === choice) : null;
        restorePlace();
        return (same ?? content)?.focus({ preventScroll: true });
      }
    }
    restorePlace();
    if (inFooter || (boxHadFocus && (!boxShows || withFocus === root))) focus();
    if (boxShows) boxHadFocus = false;
  }

  /** The title and the content. Every command and text shows in full, and the content scrolls. */
  function requestCard({ title: cardTitle, calls }: PendingRequest, action: HTMLElement, answer: Answer | null, busy: boolean): HTMLElement[] {
    const content = el("div", "chat-request");
    content.tabIndex = 0; // for the scroll keys
    content.setAttribute("role", "group");
    content.setAttribute("aria-label", "Request");
    for (const { title, parts } of calls) {
      if (title !== cardTitle) content.append(el("div", "chat-request__title", title));
      content.append(...parts.map(requestPart));
    }
    const more = el("span", "chat-request__more");
    // The scroll bar of macOS is hidden, so a cut command would look complete.
    updateMore = () => {
      const cut = content.scrollHeight - content.scrollTop - content.clientHeight > 2;
      setText(more, cut ? "Scroll to see all of it ↓" : "");
    };
    content.addEventListener("scroll", () => updateMore());
    const bar = el("div", "chat-request__bar");
    bar.append(more, action);
    const choose = (number: number | null, text?: string): void => {
      // The second click of a double click must not answer the next question.
      if (busy || answer === null || performance.now() - answerSince < ARM_MS) return;
      if (text === undefined) callbacks.onAnswer(answer, number);
      else callbacks.onAnswer(answer, number, text);
    };
    if (answer !== null) {
      const dismiss = button("btn", "Dismiss", () => choose(DISMISS));
      dismiss.title = "Esc in the terminal";
      dismiss.dataset.choice = String(DISMISS);
      dismiss.setAttribute("aria-disabled", String(busy));
      action.before(dismiss);
    }
    if (answer !== null && answer.submit !== null) {
      const submit = button("btn btn--primary", answer.submit, () => choose(null));
      submit.dataset.choice = "submit";
      submit.setAttribute("aria-disabled", String(busy));
      bar.append(submit);
    }
    return [el("strong", "chat__footer-title", cardTitle), content, ...(answer ? [answerList(answer, busy, choose)] : []), bar];
  }

  /** The options of Claude, in the order and with the numbers of the terminal. */
  function answerList(answer: Answer, busy: boolean, choose: (number: number, text?: string) => void): HTMLElement {
    const node = el("div", "chat-answer");
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", "Options");
    node.setAttribute("aria-busy", String(busy));
    const row = ({ number, label, description, checked, typed }: AnswerOption): HTMLElement => {
      // ponytail: a typed option with a checkbox needs more keys, so it stays in the terminal.
      const here = typed && checked === null;
      if (here && writing?.key === answer.key && writing.number === number) return writeRow(number, label, choose);
      const choice = button("chat-answer__option", "", () => {
        if (!here) return typed ? callbacks.onTerminal() : choose(number);
        writing = { key: answer.key, number, text: "" };
        const form = writeRow(number, label, choose);
        choice.replaceWith(form);
        form.querySelector("input")?.focus();
      });
      choice.dataset.choice = String(number);
      choice.setAttribute("aria-disabled", String(busy));
      const text = el("span", "chat-answer__text");
      text.append(el("span", "chat-answer__label", label));
      if (description !== "") text.append(el("span", "chat-answer__about", description));
      if (checked !== null && !typed) {
        choice.setAttribute("role", "checkbox");
        choice.setAttribute("aria-checked", String(checked));
        const box = el("span", "chat-answer__box");
        if (checked) box.append(icon("check"));
        choice.append(box, text);
      } else {
        const mark = el("span", "chat-answer__number", String(number));
        mark.setAttribute("aria-hidden", "true");
        choice.append(mark, text);
      }
      if (typed && !here) choice.append(el("span", "chat-answer__about", "In Terminal"));
      return choice;
    };
    node.append(...answer.options.map(row));
    return node;
  }

  /** The box for the user's own answer. It keeps its text when the footer is built again. */
  function writeRow(number: number, label: string, choose: (number: number, text: string) => void): HTMLElement {
    const form = el("form", "chat-answer__write");
    const input = el("input", "chat-answer__input");
    input.type = "text";
    input.maxLength = 500; // `MAX_ANSWER_CHARS` of `agent_suspend.rs`
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.dataset.choice = String(number);
    input.value = writing?.text ?? "";
    input.addEventListener("input", () => writing && (writing.text = input.value));
    const send = el("button", "btn btn--primary", "Send");
    send.type = "submit";
    form.append(input, send);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (text !== "") choose(number, text);
    });
    return form;
  }

  function requestPart({ kind, text, label }: RequestPart): HTMLElement {
    if (kind === "plan") {
      const node = el("div", "chat-text");
      node.append(renderMarkdown(text));
      return node;
    }
    if (kind !== "code") return el("div", `chat-request__${kind}`, text);
    const node = el("div", "chat-request__block");
    if (label) node.append(el("div", "chat-request__label", label));
    node.append(el("pre", "chat-request__code", text));
    return node;
  }

  function setFacts(next: TurnFacts | null): void {
    facts = next;
    updateFacts();
  }

  let liveKind: LiveState["kind"] | null = null;
  /** A new mark starts its motion again, so only another mark replaces it. */
  let markKind = "";
  /** The step on the screen. A new one fades in. */
  let stepKey = "";
  function setLive(next: LiveState | null, still: boolean): void {
    liveEl.hidden = next === null;
    liveEl.classList.toggle("is-still", still);
    const kind = next?.kind ?? null;
    if (kind !== liveKind) {
      liveKind = kind;
      liveEl.className = `chat__live is-${kind}${still ? " is-still" : ""}`;
      const mark = kind === "waits" || kind === "finished" || kind === "lost" || kind === "reading" ? kind : "star";
      if (mark !== markKind) liveMark.replaceChildren(liveMarkOf(kind));
      markKind = mark;
      // Said once for each state, not each second or step. A read is no state.
      if (kind !== "reading") setText(liveSay, next ? (kind === "background" ? next.text : next.label) : "");
    }
    const key = next?.step ?? "";
    if (key !== stepKey) {
      stepKey = key;
      const node = el("span", key === "" ? "chat__live-step" : "chat__live-step is-new");
      liveStep.replaceWith(node);
      liveStep = node;
    }
    setText(liveLabel, next?.label ?? "");
    setText(liveStep, next?.text ?? "");
    setText(liveTotal, next?.total ?? "");
  }

  let git: GitCard | null = null;
  let gitSig = "";
  let gitTime = el("span", "chat-git__time");
  function setGit(next: GitCard | null, canAsk: boolean): void {
    // The time changes each second. A new card would start the motion again.
    const sig = next === null ? "" : JSON.stringify([{ ...next, time: "" }, canAsk]);
    if (sig === gitSig) return setText(gitTime, next?.time ?? "");
    const before = git?.key === next?.key ? git : null;
    const height = gitEl.offsetHeight;
    const hadFocus = gitEl.contains(document.activeElement);
    gitSig = sig;
    git = next;
    gitEl.hidden = next === null;
    gitTime = el("span", "chat-git__time", next?.time ?? "");
    gitEl.replaceChildren(...(next ? gitParts(next, before, canAsk) : []));
    gitEl.className = `chat-git is-${next?.kind}`;
    setText(gitSay, next?.title ?? "");
    if (hadFocus) focus();
    if (gitEl.offsetHeight !== height) restorePlace();
  }

  function gitParts(card: GitCard, before: GitCard | null, canAsk: boolean): HTMLElement[] {
    const { key, kind, title, detail, steps, error } = card;
    const top = el("div", "chat-git__top");
    const words = el("div", "chat-git__words");
    words.append(el("div", "chat-git__title", title));
    if (detail !== "") {
      const about = el("div", "chat-git__detail", detail);
      about.title = detail;
      words.append(about);
    }
    // A tick draws only when the user saw the work before it.
    top.append(gitMark(kind, kind === "ok" && before !== null), words, gitTime);
    const parts: HTMLElement[] = [top];
    if (steps.length > 0) {
      const row = el("div", "chat-git__steps");
      for (const { label, state } of steps) {
        const step = el("div", `chat-git__step is-${state}`);
        const track = el("div", "chat-git__track");
        track.append(el("i"));
        const name = el("span", "chat-git__name");
        if (state === "wait") name.append(el("i", "chat-git__square"));
        else if (GIT_ICONS[state]) name.append(icon(GIT_ICONS[state]));
        name.append(label);
        const word = GIT_WORDS[state];
        name.append(el("span", "shot-sr", `, ${word}`));
        step.append(track, name);
        row.append(step);
      }
      parts.push(row);
    }
    if (error !== "") parts.push(el("pre", "chat-git__error", error));
    const bar = el("div", "chat-git__bar");
    if (kind === "wait") {
      bar.append(
        button("btn", "Show the question", () => {
          const request = footer.querySelector<HTMLElement>(".chat-request") ?? footer.querySelector<HTMLElement>("button");
          request?.focus();
        }),
      );
    }
    if (kind === "bad") {
      if (canAsk) {
        const text = `${title.split(".")[0]}. Find the cause and fix it, then try again. Do not force push.`;
        bar.append(button("btn", "Ask Claude to fix it", () => callbacks.onFixGit(key, text)));
      }
      bar.append(button("btn", "Close", () => callbacks.onCloseGit(key)));
    }
    if (bar.childElementCount > 0) parts.push(bar);
    return parts;
  }

  function setHeader(next: AgentStatus, title: string, age: string): void {
    if (next !== dotStatus) {
      const newDot = createStatusDotOrSlot(next);
      dot.replaceWith(newDot);
      dot = newDot;
      dotStatus = next;
    }
    setText(titleEl, title);
    titleEl.title = title;
    setText(wordEl, statusWord(next));
    setText(ageEl, age);
  }

  setStatus("loading");
  setFooter("normal");
  onDraft();

  return {
    el: root,
    setHeader,
    setFooter,
    setFacts,
    setLive,
    setGit,
    setQueue,
    setModel: modelLabel.set,
    setStatus,
    wipe,
    reveal,
    showSessions,
    setItems,
    openFind,
    closeFind,
    pageFailed,
    focus,
    draft: () => joinDraft(beforeEdit ?? content()),
    setDraft: (text) => setDraft(splitDraft(text)),
    addFiles,
    startEdit(text) {
      if (beforeEdit) return;
      box.text = input.value;
      beforeEdit = box;
      box = splitDraft(text);
      editBar.hidden = false;
      drawBox();
      focus();
      input.setSelectionRange(input.value.length, input.value.length);
    },
    endEdit() {
      if (!beforeEdit) return;
      box = beforeEdit;
      beforeEdit = null;
      editBar.hidden = true;
      drawBox();
      focus();
    },
    setLocked(next) {
      locked = next;
      input.readOnly = next;
      updateSend();
    },
    setSending(next) {
      sending = next;
      onDraft();
    },
    sent(text) {
      if (atSend && joinDraft(atSend) === text) {
        // Not `setDraft`: it would make a chip of a path that the user types now.
        const old = atSend;
        const now = beforeEdit ?? content();
        setDraft({
          quote: now.quote === old.quote ? null : now.quote, // the user can reply to another message during the send
          text: now.text.startsWith(old.text) ? now.text.slice(old.text.length) : now.text,
          files: now.files.filter((file) => !old.files.includes(file)),
        });
      } else setDraft(splitDraft(withoutSent(joinDraft(beforeEdit ?? content()), text))); // the Chat closed and opened during the send
      goToEnd();
    },
    setNote,
    setDrop(count) {
      dropEl.hidden = count === 0;
      setText(dropEl, `Drop to add ${count} ${count === 1 ? "file" : "files"}`);
    },
    place(box) {
      const shows = root.hidden && box !== null;
      root.hidden = box === null;
      if (!box) {
        closeFind();
        closeSessions();
        return modelLabel.close(); // these menus are outside the view
      }
      const { left, top, width, height } = box;
      Object.assign(root.style, { left, top, width, height });
      root.classList.toggle("is-single", box.single);
      root.style.setProperty("--chat-pill", `${box.pillWidth}px`);
      if (shows) fitInput(); // a hidden box has no height
    },
    dispose() {
      disposed = true;
      closeFind();
      closeSessions();
      closePreview();
      modelLabel.close();
      for (const tile of Array.from(tiles.values())) dropTile(tile);
      viewObserver.disconnect();
      sizeObserver.disconnect();
      nodes.clear();
      root.remove();
    },
  };
}

function stateText(state: ToolState, item: { command: boolean; exitCode: number | null; seconds: number | null }): string {
  switch (state) {
    case "running":
      return "Running";
    case "waiting":
      return "Waiting";
    case "refused":
      return "You refused";
    case "stopped":
      return "Stopped";
    case "failed":
      return item.exitCode === null ? "Failed" : `Failed, exit code ${item.exitCode}`;
    case "ok":
      if (!item.command) return "";
      return item.seconds === null ? "Exit 0" : `Exit 0 in ${item.seconds} s`;
    case "none":
      return "";
  }
}

const GIT_ICONS: Record<GitStep["state"], string> = { todo: "", run: "", wait: "", ok: "check", bad: "close", unknown: "question" };
const GIT_WORDS: Record<GitStep["state"], string> = { todo: "not started", run: "running", wait: "waits for you", ok: "done", bad: "failed", unknown: "not known" };

function gitMark(kind: GitCard["kind"], draws: boolean): HTMLElement {
  const mark = el("span", draws ? "chat-git__mark is-new" : "chat-git__mark");
  mark.setAttribute("aria-hidden", "true");
  if (kind === "run") mark.append(el("i", "chat-git__spin"));
  else if (kind === "wait") mark.append(el("i", "chat-git__square"));
  else if (kind === "ok") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("pathLength", "1");
    path.setAttribute("d", "M3 8.5l3.2 3.2L13 4.8");
    svg.append(path);
    mark.append(svg);
  } else mark.append(icon(kind === "bad" ? "close" : "info"));
  return mark;
}

/** The mark of the live line. A star moves while Claude works. */
function liveMarkOf(kind: LiveState["kind"] | null): Node {
  if (kind === "waits") return el("i");
  if (kind === "reading") return document.createTextNode("");
  if (kind === "finished" || kind === "lost") return document.createTextNode(kind === "finished" ? "✓" : "?");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2");
  svg.append(path);
  return svg;
}

function detailsOf(node: HTMLElement): HTMLDetailsElement | null {
  return node instanceof HTMLDetailsElement ? node : node.querySelector<HTMLDetailsElement>(":scope > details");
}

/** The place in the file of the line that made the item. */
function offsetOf(item: { key: string } | undefined): number {
  return parseInt(item?.key ?? "", 10);
}

function findBlocks(row: HTMLElement): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>(FIND_BLOCKS));
}

/** The body of a tool row waits for the event, and the browser sends its own only later. */
function openDetails(row: HTMLElement): void {
  const details = detailsOf(row);
  if (!details) return;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
}

/** Presses "Show all" where Find searches. The output of a tool stays short. */
function showAll(row: HTMLElement): void {
  for (const box of Array.from(row.querySelectorAll(".chat-short"))) {
    if (box.querySelector(FIND_BLOCKS)) box.querySelector<HTMLElement>(".chat-short__more button")?.click();
  }
}

/** The end of the output tells why a step failed. The row already shows the exit code. */
function lastLines(output: string): string[] {
  return output
    .split("\n")
    .filter((line, i) => line.trim() !== "" && !(i === 0 && /^Exit code \d+$/.test(line.trim())))
    .slice(-ERROR_LINES);
}
