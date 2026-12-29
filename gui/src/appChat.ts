// The Chat view of Claude panes: which panes have one, the transcript polling, and the focus.
// The transcript is only read. Everything here is in memory and goes when the Chat closes.
// Open: the pane has an entry in `chats`. Visible: the pane also has a box now. `appState.chatPanes`
// holds the visible ones, and the input guard reads it (`focusedPaneShowsChat`).

import { invoke } from "@tauri-apps/api/core";
import { visibleSuspendedPaneIds, type CliAgent, type SuspendedAgent } from "./agentSuspend";
import { agentTaskTitle } from "./agentText";
import { requestResume } from "./appAgentSuspend";
import { api, showInfoNotice } from "./appApi";
import { chatBtn, chatLayerEl, diffViewEl, fileViewerEl, kanbanViewEl, keyboardCapture, mainEl } from "./appDom";
import { hideFileViewer } from "./appFiles";
import { closeKanban } from "./appKanban";
import { focusedPaneId } from "./appLookups";
import { closeDiff } from "./appSourceControl";
import { appState, seenDoneTabs, statusAge } from "./appState";
import type { RawAgent, RawSnapshot } from "./appTypes";
import { parseTranscript, type TranscriptLine } from "./chat/transcript";
import { listAgents } from "./kanbanPlan";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { formatAge } from "./notifications/statusAge";
import { onPaneBoxes, type PaneBox } from "./paneChrome/paneChrome";
import { DEFAULT_FONT_SIZE_PX } from "./render/renderer";
import { shortcutDisplay } from "./shortcuts";
import { subscribeSnapshot } from "./snapshotBus";
import { createChatView, type ChatFooter, type ChatStatus, type ChatView } from "./ui/chatView";
import { closeFindBar } from "./ui/findBar";
import { toDataUrl } from "./ui/screenshotPanel";

const POLL_MS = 1500;
/** The most lines in memory for one Chat. When it follows the end, it then keeps the newest `KEEP_LINES`. */
const MAX_LINES = 600;
const KEEP_LINES = 400;
const DIALOGS = ".modal-backdrop, .wizard-backdrop";

/** `TranscriptChunk` of `src-tauri/src/transcript.rs`. */
interface TranscriptChunk {
  replace: boolean;
  more: boolean;
  end: number;
  lines: TranscriptLine[];
}

/** follow: the new lines. older: the page before the first line. newest: the tail again. */
type ReadKind = "follow" | "older" | "newest";

interface Chat {
  paneId: string;
  view: ChatView;
  visible: boolean;
  sessionId: string | null;
  cwd: string | null;
  /** `state_change_seq` of the agent at the start of the last list call. */
  listedSeq: number | undefined;
  /** The answer of the last list call, while no session is known. */
  listed: "waiting" | "none" | "failed";
  lines: TranscriptLine[];
  /** The next `after`. `null` until the first answer. */
  end: number | null;
  older: boolean;
  newer: boolean;
  /** The last read failed for another reason than `not_found`. */
  failed: boolean;
  answered: boolean;
  /** Claude works, so a tool call without a result still runs. */
  live: boolean;
  reading: boolean;
  /** A read that waits for the current one. */
  next: ReadKind | null;
}

const chats = new Map<string, Chat>();
let boxes: readonly PaneBox[] = [];
let timer: number | undefined;
let listing = false;
let listAgain = false;
let focusedPane: string | undefined;

// --- Lookups ---

function claudeIn(paneId: string): RawAgent | undefined {
  return appState.snapshot?.agents.find((a) => a.pane_id === paneId && a.agent === "claude");
}

function suspendedIn(paneId: string): SuspendedAgent | undefined {
  const records = appState.settings.suspendedAgents;
  const visible = visibleSuspendedPaneIds(records, appState.snapshot?.agents ?? []);
  return visible.includes(paneId) ? records[paneId] : undefined;
}

function canShowChat(paneId: string | undefined): paneId is string {
  return paneId !== undefined && (chats.has(paneId) || !!claudeIn(paneId) || !!suspendedIn(paneId));
}

function isCovered(): boolean {
  return !kanbanViewEl.hidden || !fileViewerEl.hidden || !diffViewEl.hidden;
}

function isOpen(chat: Chat): boolean {
  return chats.get(chat.paneId) === chat;
}

// --- Drawing ---

function statusOf(chat: Chat, items: ReturnType<typeof parseTranscript>): ChatStatus {
  if (items.length > 0) return items.every((item) => item.kind === "unknown") ? "unreadable" : "ready";
  if (chat.sessionId === null) return ({ waiting: "loading", none: "empty", failed: "unreadable" } as const)[chat.listed];
  if (!chat.answered) return "loading";
  return chat.failed ? "unreadable" : "empty";
}

function draw(chat: Chat): void {
  const items = parseTranscript(chat.lines, chat.live);
  chat.view.setItems(items, { older: chat.older, newer: chat.newer });
  chat.view.setStatus(statusOf(chat, items));
}

/** The header and the footer, and the tool rows when Claude starts or stops. */
function updateFrame(chat: Chat): void {
  const agent = claudeIn(chat.paneId);
  const record = suspendedIn(chat.paneId);
  const status = agent ? seenDoneTabs.effectiveStatus(agent.tab_id, agent.agent_status) : "idle";
  const age = agent ? formatAge(statusAge.ageMs(chat.paneId, Date.now())) : "";
  chat.view.setHeader(status, agentTaskTitle(agent) ?? record?.title ?? "Claude", age);
  let footer: ChatFooter = "normal";
  if (record) footer = "suspended";
  else if (!agent) footer = "ended";
  else if (status === "blocked") footer = "blocked";
  chat.view.setFooter(footer);
  const live = status === "working" || status === "blocked";
  if (live === chat.live) return;
  chat.live = live;
  draw(chat);
}

function updateButton(): void {
  const paneId = focusedPaneId();
  chatBtn.hidden = !canShowChat(paneId);
  chatBtn.setAttribute("aria-pressed", String(paneId !== undefined && chats.has(paneId)));
}

/** The only place that shows or hides a view, so `chatPanes` always agrees with the screen. */
function place(chat: Chat): boolean {
  const box = boxes.find((b) => b.paneId === chat.paneId) ?? null;
  const changed = chat.visible !== (box !== null);
  chat.visible = box !== null;
  // The set first: a blur can end an IME composition, and that text must not reach the terminal.
  if (box) appState.chatPanes.add(chat.paneId);
  else appState.chatPanes.delete(chat.paneId);
  chat.view.place(box);
  return changed;
}

// --- Transcript ---

async function read(chat: Chat, kind: ReadKind): Promise<void> {
  const { sessionId, lines } = chat;
  if (sessionId === null) return;
  if (chat.reading) {
    if (kind !== "follow" || chat.next === null) chat.next = kind;
    return;
  }
  const after = kind === "follow" ? chat.end : null;
  const before = kind === "older" ? (lines[0]?.offset ?? null) : null;
  chat.reading = true;
  let chunk: TranscriptChunk | null = null;
  let code: unknown;
  try {
    chunk = await invoke<TranscriptChunk>("transcript_read", { sessionId, after, before });
  } catch (err) {
    code = (err as { code?: unknown } | null)?.code;
  }
  chat.reading = false;
  if (!isOpen(chat)) return;
  if (chat.sessionId === sessionId) {
    const first = !chat.answered;
    const wasFailed = chat.failed;
    chat.answered = true;
    chat.failed = chunk === null && code !== "not_found";
    if (chunk) store(chat, kind, chunk);
    const changed = chunk !== null && (kind !== "follow" || chunk.replace || chunk.lines.length > 0);
    if (first || changed || wasFailed !== chat.failed) draw(chat);
  }
  const { next } = chat;
  chat.next = null;
  if (next) void read(chat, next);
}

function store(chat: Chat, kind: ReadKind, chunk: TranscriptChunk): void {
  if (kind === "older") {
    chat.lines = [...chunk.lines, ...chat.lines];
    chat.older = chunk.more;
    if (chat.lines.length > MAX_LINES) {
      chat.lines = chat.lines.slice(0, MAX_LINES);
      chat.newer = true;
    }
    return;
  }
  const fresh = kind === "newest" || chat.end === null || chunk.replace;
  chat.end = chunk.end;
  if (fresh) {
    chat.lines = chunk.lines;
    chat.older = chunk.more;
    chat.newer = false;
    return;
  }
  chat.lines = [...chat.lines, ...chunk.lines];
  if (chat.lines.length > MAX_LINES) {
    chat.lines = chat.lines.slice(-KEEP_LINES);
    chat.older = true;
  }
}

// --- Session ---

function useSession(chat: Chat, sessionId: string, cwd: string | null): void {
  chat.cwd = cwd ?? chat.cwd;
  if (sessionId === chat.sessionId) return;
  Object.assign(chat, { sessionId, lines: [], end: null, older: false, newer: false, failed: false, answered: false });
  chat.next = null;
  draw(chat);
  void read(chat, "follow"); // behind a read of the old session, it waits in `next`
}

function useListed(chat: Chat, agents: readonly CliAgent[]): void {
  const agent = agents.find((a) => a.pane_id === chat.paneId);
  const session = agent?.agent_session;
  if (session?.agent === "claude" && session.kind === "id") useSession(chat, session.value, agent?.cwd ?? null);
  else if (chat.sessionId === null) {
    chat.listed = "none";
    draw(chat);
  }
}

/** The snapshot has no session ids. One `herdr agent list` call serves all open Chats. */
async function listSessions(): Promise<void> {
  if (listing) {
    listAgain = true;
    return;
  }
  listing = true;
  do {
    listAgain = false;
    // Before the call: a change during the call lists again.
    for (const chat of chats.values()) chat.listedSeq = claudeIn(chat.paneId)?.state_change_seq;
    const agents = await listAgents().catch(() => null);
    for (const chat of Array.from(chats.values())) {
      if (suspendedIn(chat.paneId)) continue; // the record has the session
      if (agents) useListed(chat, agents);
      else if (chat.sessionId === null) {
        chat.listed = "failed";
        draw(chat);
      }
    }
  } while (listAgain && chats.size > 0);
  listing = false;
}

/** Takes the session from the suspended record, or lists again when the agent changed. */
function checkSession(chat: Chat): boolean {
  const record = suspendedIn(chat.paneId);
  if (record) {
    useSession(chat, record.sessionId, record.cwd);
    return false;
  }
  const seq = claudeIn(chat.paneId)?.state_change_seq;
  return seq !== undefined && seq !== chat.listedSeq;
}

// --- Open and close ---

function tick(): void {
  if (document.hidden) return;
  for (const chat of chats.values()) {
    if (!chat.visible) continue;
    updateFrame(chat); // the age
    if (!chat.newer && !chat.reading) void read(chat, "follow"); // a slow read must not queue another one
  }
}

function openChat(paneId: string): void {
  const view = createChatView({
    onTerminal: () => {
      closeChat(chat);
      if (paneId !== focusedPaneId()) void api("pane.focus", { pane_id: paneId });
    },
    onResume: () => void requestResume(paneId),
    onOlder: () => void read(chat, "older"),
    onNewest: () => void read(chat, "newest"),
    loadImage: ({ offset, index }) => invoke<string>("transcript_image", { sessionId: chat.sessionId, offset, index }),
    loadImageFile: async (path) => toDataUrl(await invoke<ArrayBuffer>("chat_image_file", { root: chat.cwd ?? "", path })),
  });
  const chat: Chat = {
    paneId,
    view,
    visible: false,
    sessionId: null,
    cwd: null,
    listedSeq: undefined,
    listed: "waiting",
    lines: [],
    end: null,
    older: false,
    newer: false,
    failed: false,
    answered: false,
    live: false,
    reading: false,
    next: null,
  };
  view.el.addEventListener("pointerdown", () => {
    if (paneId !== focusedPaneId()) void api("pane.focus", { pane_id: paneId });
  });
  chats.set(paneId, chat);
  chatLayerEl.append(view.el);
  applyChatZoom();
  updateFrame(chat);
  place(chat);
  if (chat.visible) view.el.focus({ preventScroll: true });
  updateButton();
  timer ??= window.setInterval(tick, POLL_MS);
  if (suspendedIn(paneId)) checkSession(chat);
  else void listSessions();
}

function dropChat(chat: Chat): void {
  chats.delete(chat.paneId);
  appState.chatPanes.delete(chat.paneId);
  chat.view.dispose();
  if (chats.size > 0) return;
  window.clearInterval(timer);
  timer = undefined;
}

function closeChat(chat: Chat): void {
  dropChat(chat);
  updateButton();
  focusKeyboardCapture();
}

export function toggleChat(): void {
  if (document.querySelector(DIALOGS)) return; // Chat would take the focus from the dialog
  const paneId = focusedPaneId();
  if (!canShowChat(paneId)) {
    showInfoNotice("Chat works in panes that run Claude Code.");
    return;
  }
  const chat = chats.get(paneId);
  if (chat && !isCovered()) return closeChat(chat);
  closeDiff(false);
  hideFileViewer();
  closeKanban();
  closeFindBar();
  if (!chat) openChat(paneId);
  else if (chat.visible) chat.view.el.focus({ preventScroll: true });
}

/** App zoom: the Chat text grows as the terminal text does. */
export function applyChatZoom(): void {
  chatLayerEl.style.setProperty("--chat-zoom", String(appState.settings.fontSize / DEFAULT_FONT_SIZE_PX));
}

// --- Focus ---

/** Puts the focus on the Chat of the focused pane, or on the terminal. It never takes the focus from a text field, a menu or a view. */
function syncFocus(): void {
  if (document.querySelector(DIALOGS) || isCovered() || mainEl.classList.contains("sidebar-open")) return;
  const active = document.activeElement;
  // A hidden or removed Chat leaves the focus on `body`.
  const lost = active === null || active === document.body || chatLayerEl.contains(active);
  if (!lost && active !== keyboardCapture) return;
  const chat = chats.get(focusedPaneId() ?? "");
  if (chat?.visible) {
    if (!chat.view.el.contains(active)) chat.view.el.focus({ preventScroll: true });
  } else if (lost) focusKeyboardCapture();
}

function onSnapshot(snapshot: RawSnapshot): void {
  const moved = focusedPane !== (snapshot.focused_pane_id ?? undefined);
  let dropped = false;
  focusedPane = snapshot.focused_pane_id ?? undefined;
  let list = false;
  for (const chat of Array.from(chats.values())) {
    if (!snapshot.panes.some((p) => p.pane_id === chat.paneId)) {
      dropChat(chat);
      dropped = true;
      continue;
    }
    updateFrame(chat);
    list = checkSession(chat) || list;
  }
  if (list) void listSessions();
  updateButton();
  if (dropped || (moved && chats.size > 0)) syncFocus();
}

function onBoxes(next: readonly PaneBox[]): void {
  boxes = next;
  let changed = false;
  for (const chat of chats.values()) {
    if (!place(chat)) continue;
    changed = true;
    if (chat.visible && !chat.newer) void read(chat, "follow");
  }
  if (changed) syncFocus();
}

/** Call it after `initSourceControl`, `initFiles` and `initKanban`: their capture-focus listeners must run first. */
export function initChat(): void {
  const key = shortcutDisplay("view.chat");
  chatBtn.title = key ? `Chat (${key})` : "Chat";
  chatBtn.addEventListener("mousedown", (event) => event.preventDefault());
  chatBtn.addEventListener("click", toggleChat);
  // Popovers, menus and modals give the terminal the focus when they close.
  keyboardCapture.addEventListener("focus", syncFocus);
  window.addEventListener("focus", () => {
    if (chats.size > 0) void listSessions();
  });
  onPaneBoxes(onBoxes);
  subscribeSnapshot(onSnapshot);
}
