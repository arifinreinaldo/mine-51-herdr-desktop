// The Chat view of one pane: header, log and footer. DOM only: `appChat.ts` owns the data, the
// polling and the focus. Transcript text is untrusted, so it goes in with `textContent` only.
// The screen states and the measures are in `docs/chat-view-spec.md`, section "ui direction".

import type { AgentStatus } from "../agents";
import { imagePaths, renderMarkdown, shortened } from "../chat/markdown";
import type { ChatImage, ChatItem, ToolState } from "../chat/transcript";
import { debounce } from "../debounce";
import type { PaneBox } from "../paneChrome/paneChrome";
import { diffLinesElement } from "./diffView";
import { openModal } from "./modal";
import { createStatusDotOrSlot, statusWord } from "./statusDot";

export type ChatStatus = "empty" | "loading" | "unreadable" | "ready";
export type ChatFooter = "normal" | "blocked" | "suspended" | "ended";

export interface ChatCallbacks {
  onTerminal(): void;
  onResume(): void;
  onOlder(): void;
  onNewest(): void;
  /** Call `setSending` and then `sent` or `setNote`. */
  onSend(text: string): void;
  /** Both give a data URL. A failure rejects with the `ApiError` of the command. */
  loadImage(image: ChatImage): Promise<string>;
  loadImageFile(path: string): Promise<string>;
}

export interface ChatView {
  el: HTMLElement;
  setHeader(status: AgentStatus, title: string, age: string): void;
  setFooter(footer: ChatFooter): void;
  setStatus(status: ChatStatus): void;
  /** `older`: the file has lines before these items. `newer`: the items do not reach the end of the file. */
  setItems(items: readonly ChatItem[], options: { older: boolean; newer: boolean }): void;
  /** `null` hides the view. */
  place(box: PaneBox | null): void;
  /** Focuses the message box, or the view when the box does not show. */
  focus(): void;
  draft(): string;
  setDraft(text: string): void;
  /** Adds text at the cursor of the message box. False: the box does not show. */
  insert(text: string): boolean;
  setSending(sending: boolean): void;
  /** Takes the sent text out of the box and goes to the newest message. */
  sent(text: string): void;
  setNote(text: string): void;
  dispose(): void;
}

const BOTTOM_PX = 24;
const LINE_SCROLL_PX = 40;
const VIEW_MARGIN_PX = 800;
const MAX_TILES = 20;
const RESIZE_MS = 200;
/** A tile that grows past this factor draws again. A smaller one only scales in CSS. */
const REDRAW_FACTOR = 1.25;
/** The same width as the `.chat-preview` rule in `style.css`. */
const PREVIEW_BESIDE = "(min-width: 1500px)";
const CANT_SHOW = "Can't show this image";

/** `normal` shows the message box in place of the footer. */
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

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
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
  kind: ChatItem["kind"];
  node: HTMLElement;
}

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
export function createTerminalSwitch(onChat: () => void): { el: HTMLElement; place(box: PaneBox): void } {
  const corner = el("div", "chat-corner");
  const switcher = createSwitch("Terminal", onChat, () => {});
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

/** The user can type on during a send. That text stays. */
export function withoutSent(value: string, sent: string): string {
  return value.startsWith(sent) ? value.slice(sent.length) : value;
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
  header.append(dot, titleEl, wordEl, ageEl, el("span", "chat__spacer"), switcher);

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

  const footer = el("div", "chat__footer");
  footer.setAttribute("role", "status");

  const composer = el("div", "chat__composer");
  const input = el("textarea");
  input.rows = 1;
  input.placeholder = "Message Claude";
  // macOS changes `"` and `--` while the user types, and that breaks file mentions and commands.
  input.spellcheck = false;
  input.setAttribute("autocorrect", "off");
  input.setAttribute("aria-label", "Message Claude");
  const note = el("span", "chat__note");
  note.setAttribute("role", "status");
  const terminalButton = button("icon-btn", "", () => callbacks.onTerminal());
  terminalButton.title = "Open Terminal";
  terminalButton.setAttribute("aria-label", "Open Terminal");
  terminalButton.append(icon("terminal"));
  const sendButton = button("btn btn--primary", "Send", send);
  const actions = el("div", "chat__actions");
  actions.append(note, terminalButton, sendButton);
  composer.append(input, actions);
  root.append(header, body, footer, composer);

  // The view has the focus, not the log, so the scroll keys need help.
  root.addEventListener("keydown", (event) => {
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

  // --- Scroll place ---

  const nodes = new Map<string, Held>();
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
    for (const [key, { node }] of nodes) {
      const top = topOf(node);
      if (top + node.offsetHeight > 0 && (!anchor || top < anchor.top)) anchor = { key, top };
    }
  }

  function restorePlace(): void {
    if (log.clientHeight === 0) return; // hidden
    if (atBottom) {
      log.scrollTop = log.scrollHeight;
      return;
    }
    const node = anchor && nodes.get(anchor.key)?.node;
    if (anchor && node) log.scrollTop += topOf(node) - anchor.top;
  }

  function updatePill(): void {
    pill.hidden = !newer && unseen === 0;
    setText(pillText, newer ? "Newest messages" : `${unseen} new ${unseen === 1 ? "message" : "messages"}`);
  }

  log.addEventListener("scroll", () => {
    if (log.clientHeight === 0) return;
    if (log.scrollHeight - log.scrollTop - log.clientHeight <= BOTTOM_PX) {
      atBottom = true;
      unseen = 0;
      updatePill();
    } else {
      holdPlace();
    }
  });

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
        else clearTile(tile);
      }
    },
    { root: log, rootMargin: `${VIEW_MARGIN_PX}px 0px` },
  );

  const redrawTiles = debounce(() => tiles.forEach(queueDraw), RESIZE_MS);
  // The column too: the app zoom changes the text height, not the log.
  const sizeObserver = new ResizeObserver(() => {
    restorePlace();
    redrawTiles();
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

  /** The full size. `drop` frees it, also while it loads. */
  function fullImage(name: string, load: () => Promise<string>): { nodes: HTMLElement[]; drop: () => void } {
    const image = el("img");
    image.alt = name;
    image.hidden = true;
    const note = el("p", "chat-image-modal__note", `Loading ${name}`);
    let dropped = false;
    load().then(
      (url) => {
        if (dropped) return;
        image.src = url;
        image.hidden = false;
        note.remove();
      },
      () => setText(note, CANT_SHOW),
    );
    return {
      nodes: [note, image],
      drop: () => {
        dropped = true;
        image.removeAttribute("src");
      },
    };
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
      const { nodes: parts, drop } = fullImage(name, load);
      dropPreview = drop;
      const title = el("span", "chat-preview__name", name);
      title.title = name;
      const bar = el("div", "chat-preview__header");
      const close = button("btn", "Close", () => {
        closePreview();
        root.focus();
      });
      bar.append(title, close);
      const content = el("div", "chat-preview__body");
      content.append(...parts);
      preview.append(bar, content);
      root.classList.add("has-preview");
      return;
    }
    const { nodes: parts, drop } = fullImage(name, load);
    const close = openModal(
      name,
      (modalBody) => modalBody.append(...parts, button("btn", "Close", () => close())),
      {
        className: "chat-image-modal",
        onClose: drop,
      },
    );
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
    node.append(summary(el("span", "chat-verb", item.verb), detail(item.detail), state));
    // Most rows stay closed, so the body waits for the first opening.
    node.addEventListener("toggle", () => {
      if (!node.open || node.childElementCount > 1) return;
      const content = el("div", "chat-tool__body");
      for (const text of [item.input, item.output]) {
        if (text === "") continue;
        const lines = text.replace(/\n$/, "").split("\n");
        content.append(shortened(lines, (part) => el("pre", "", part.join("\n"))));
      }
      node.append(content);
    });
    return node;
  }

  function diffCard(item: Extract<ChatItem, { kind: "diff" }>): HTMLElement {
    const node = el("details", "chat-diff");
    node.open = true;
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
        if (item.text) node.append(el("div", "chat-user__text", item.text));
        if (item.images.length > 0) node.append(gallery(item.images));
        return node;
      }
      case "text": {
        const node = el("div", "chat-text");
        node.append(renderMarkdown(item.markdown), ...imagePaths(item.markdown).map(mentionedImage));
        return node;
      }
      case "tool":
        return toolRow(item);
      case "diff":
        return diffCard(item);
      case "images":
        return gallery(item.images);
      case "note":
        return item.note === "compacted"
          ? el("div", "chat-divider", "Claude shortened the chat here")
          : el("div", "chat-note", "You stopped Claude here.");
      case "unknown":
        return unknownNote();
    }
  }

  function release(node: HTMLElement): void {
    for (const tile of Array.from(tiles.values())) if (node.contains(tile.button)) dropTile(tile);
  }

  function setItems(items: readonly ChatItem[], options: { older: boolean; newer: boolean }): void {
    if (disposed) return;
    let lastKnown = -1;
    items.forEach((item, i) => {
      if (nodes.has(item.key)) lastKnown = i;
    });
    if (lastKnown >= 0 && !atBottom) unseen += items.length - 1 - lastKnown;
    if (lastKnown < 0) unseen = 0;
    if (items.length === 0) {
      atBottom = true; // the next items are another chat
      closePreview();
    }

    const keys = new Set(items.map((item) => item.key));
    for (const [key, { node }] of Array.from(nodes)) {
      if (keys.has(key)) continue;
      release(node);
      node.remove();
      nodes.delete(key);
    }
    // A stable node must not move: a move drops the text selection.
    let cursor = olderButton.nextElementSibling;
    for (const item of items) {
      const held = nodes.get(item.key);
      if (held?.sig === item.sig) {
        if (held.node === cursor) cursor = cursor.nextElementSibling;
        else column.insertBefore(held.node, cursor);
        continue;
      }
      const node = safeBuild(item);
      if (held) {
        // The row of a running edit becomes a diff card. That one starts open.
        const keepOpen =
          held.kind === item.kind && held.node instanceof HTMLDetailsElement && node instanceof HTMLDetailsElement;
        if (keepOpen) (node as HTMLDetailsElement).open = (held.node as HTMLDetailsElement).open;
        if (held.node === cursor) cursor = cursor.nextElementSibling;
        release(held.node);
        held.node.remove();
      }
      column.insertBefore(node, cursor);
      nodes.set(item.key, { sig: item.sig, kind: item.kind, node });
    }
    olderButton.hidden = !options.older;
    newer = options.newer;
    restorePlace();
    updatePill();
  }

  // --- Message box ---

  let sending = false;
  /** The box had the focus when a footer replaced it. */
  let boxHadFocus = false;

  function focus(): void {
    (composer.hidden ? root : input).focus({ preventScroll: true });
  }

  function goToEnd(): void {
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

  function onDraft(): void {
    sendButton.disabled = sending || input.value.trim() === "";
    setText(note, "");
    fitInput();
  }

  function send(): void {
    if (!sending && input.value.trim() !== "") callbacks.onSend(input.value);
  }

  input.addEventListener("input", onDraft);
  input.addEventListener("keydown", (event) => {
    // 229: WebKit sends the Enter that ends an IME composition after `compositionend`.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) send();
  });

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

  let footerState: ChatFooter | null = null;
  function setFooter(next: ChatFooter): void {
    if (next === footerState) return;
    footerState = next;
    const withFocus = document.activeElement;
    if (next === "normal") {
      footer.hidden = true;
      composer.hidden = false;
      fitInput();
      if (footer.contains(withFocus) || (boxHadFocus && withFocus === root)) focus();
      boxHadFocus = false;
      return;
    }
    composer.hidden = true;
    footer.hidden = false;
    // A hidden element loses the focus, and the keys must stay in Chat.
    if (composer.contains(withFocus)) {
      boxHadFocus = true;
      focus();
    }
    const { icon: name, text, button: label } = FOOTERS[next];
    footer.className = `chat__footer is-${next}`;
    footer.replaceChildren(
      icon(name),
      el("span", "chat__footer-text", text),
      button("btn btn--primary", label, () => (next === "suspended" ? callbacks.onResume() : callbacks.onTerminal())),
    );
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
    setStatus,
    setItems,
    focus,
    draft: () => input.value,
    setDraft(text) {
      input.value = text;
      onDraft();
    },
    insert(text) {
      if (composer.hidden) return false;
      const { selectionStart: from, selectionEnd: to, value } = input;
      const space = from > 0 && !/\s/.test(value[from - 1]) ? " " : "";
      input.setRangeText(`${space}${text} `, from, to, "end");
      onDraft();
      focus();
      return true;
    },
    setSending(next) {
      sending = next;
      setText(sendButton, next ? "Sending" : "Send");
      onDraft();
    },
    sent(text) {
      input.value = withoutSent(input.value, text);
      onDraft();
      goToEnd();
    },
    setNote: (text) => setText(note, text),
    place(box) {
      const shows = root.hidden && box !== null;
      root.hidden = box === null;
      if (!box) return;
      const { left, top, width, height } = box;
      Object.assign(root.style, { left, top, width, height });
      root.classList.toggle("is-single", box.single);
      root.style.setProperty("--chat-pill", `${box.pillWidth}px`);
      if (shows) fitInput(); // a hidden box has no height
    },
    dispose() {
      disposed = true;
      closePreview();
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
    case "stopped":
      return "Stopped";
    case "failed":
      return item.exitCode === null ? "Failed" : `Failed, exit code ${item.exitCode}`;
    case "ok":
      if (!item.command) return "";
      return item.seconds === null ? "Passed" : `Passed in ${item.seconds} s`;
    case "none":
      return "";
  }
}
