// The Chat view of Claude panes: which panes have one, the transcript polling, and the focus.
// The transcript is only read. Everything here is in memory. It goes when the Chat closes, but an
// unsent message and the queue stay until their pane closes.
// Open: the pane has an entry in `chats`. Visible: the pane also has a box now. `appState.chatPanes`
// holds the visible ones, and the input guard reads it (`focusedPaneShowsChat`).

import { invoke } from "@tauri-apps/api/core";
import type { AgentStatus } from "./agents";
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
import { createChatQueue } from "./chat/queue";
import { parseTranscript, type TranscriptLine } from "./chat/transcript";
import { CANT_SEE, pendingRequests, turnFacts, type PendingRequest } from "./chat/turn";
import { listAgents } from "./kanbanPlan";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { formatAge } from "./notifications/statusAge";
import { onPaneBoxes, type PaneBox } from "./paneChrome/paneChrome";
import { DEFAULT_FONT_SIZE_PX } from "./render/renderer";
import { shortcutDisplay } from "./shortcuts";
import { subscribeSnapshot } from "./snapshotBus";
import { createChatView, createTerminalSwitch, withoutSent, type ChatFooter, type ChatStatus, type ChatView } from "./ui/chatView";
import { closeFindBar } from "./ui/findBar";
import { toDataUrl } from "./ui/screenshotPanel";

const POLL_MS = 1500;
const QUEUE_MS = 250;
/** The wait after a failed session check. */
const CHECK_MS = 2000;
const NO_CHECK = "Cowbell can't check which Claude is in this pane. The queue waits and tries again.";
/** A read after a change to blocked has this long. */
const REQUEST_MS = 3000;
/** `MAX_MESSAGE_CHARS` of `src-tauri/src/agent_suspend.rs`. */
const MAX_MESSAGE = 15_000;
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
  status: AgentStatus;
  /** `null` until the first draw. */
  footer: ChatFooter | null;
  /** The number of state changes. A read that started before the last one can miss its lines. */
  changes: number;
  /** A read that started after the last change has the end of the file in `lines`. */
  fresh: boolean;
  /** Claude is blocked, and no such read came in time. */
  late: boolean;
  lateTimer: number | undefined;
  reading: boolean;
  /** The note says that a message waits in Claude's queue. */
  queued: boolean;
  /** A read that waits for the current one. */
  next: ReadKind | null;
}

/** The code of a failed send. The message stays in the box or in the queue. */
const SEND_ERRORS = new Map(Object.entries({
  prompt_has_draft: "Not sent. The terminal prompt has unsent text. Send or clear it there first.",
  prompt_not_sent: "Claude's prompt still has text. Check the terminal before you send again.",
  send_unknown: "Cowbell can't tell if Claude got the message. Check the terminal before you send again.",
  agent_blocked: "Not sent. Claude waits for your answer in the terminal.",
  agent_not_ready: "Not sent. Claude is not at its prompt. Check the terminal.",
  invalid_argument: "Not sent. The message is empty or longer than 15,000 characters.",
}));

const chats = new Map<string, Chat>();
/** The unsent text of closed Chats, by pane. */
const drafts = new Map<string, string>();
/** The panes with a send that has no answer yet. */
const sending = new Set<string>();
const queue = createChatQueue(() => Date.now());
let queueTimer: number | undefined;
/** The panes whose session is checked now, before a send. */
const checking = new Set<string>();
/** The view switch over each Claude terminal that shows no Chat, by pane. */
const switches = new Map<string, ReturnType<typeof createTerminalSwitch>>();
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

/** `null`: the pane has no Claude that can take a message. */
function statusIn(paneId: string): AgentStatus | null {
  const agent = claudeIn(paneId);
  if (!agent || suspendedIn(paneId)) return null;
  return seenDoneTabs.effectiveStatus(agent.tab_id, agent.agent_status);
}

function isLive(status: AgentStatus | null): boolean {
  return status === "working" || status === "blocked";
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
  const { status, footer, newer, fresh } = chat;
  const live = isLive(status);
  const items = parseTranscript(chat.lines, live, status === "blocked");
  chat.view.setItems(items, { older: chat.older, newer, live });
  chat.view.setStatus(statusOf(chat, items));
  // Old lines and old messages (`newer`) must not name a request or a fact.
  let request: PendingRequest | undefined;
  if (footer === "blocked" && (newer || chat.late)) request = { title: CANT_SEE, calls: [] };
  if (footer === "blocked" && fresh && !newer) request = pendingRequests(items);
  chat.view.setFooter(footer ?? "normal", request);
  const ended = footer === "normal" && (status === "idle" || status === "done");
  chat.view.setFacts(ended && fresh && !newer ? turnFacts(items) : null);
}

/** The lines in memory are too old now for a request or a fact. */
function expectRead(chat: Chat): void {
  chat.changes++;
  chat.fresh = false;
  chat.late = false;
  window.clearTimeout(chat.lateTimer);
  if (chat.footer !== "blocked") return;
  chat.lateTimer = window.setTimeout(() => {
    chat.late = true;
    draw(chat);
  }, REQUEST_MS);
}

/** The header, the queue, and all the rest when the state of Claude changes. */
function updateFrame(chat: Chat): void {
  const { paneId } = chat;
  const agent = claudeIn(paneId);
  const record = suspendedIn(paneId);
  const status = agent ? seenDoneTabs.effectiveStatus(agent.tab_id, agent.agent_status) : "idle";
  const age = agent ? formatAge(statusAge.ageMs(paneId, Date.now())) : "";
  chat.view.setHeader(status, agentTaskTitle(agent) ?? record?.title ?? "Claude", age);
  let footer: ChatFooter = "normal";
  if (record) footer = "suspended";
  else if (!agent) footer = "ended";
  else if (status === "blocked") footer = "blocked";
  if (status !== chat.status || footer !== chat.footer) {
    if (isLive(status) !== isLive(chat.status)) {
      if (chat.queued) chat.view.setNote("");
      chat.queued = false;
    }
    // From done to idle, the user only saw the pane.
    const isEnd = (value: AgentStatus): boolean => value === "idle" || value === "done";
    const same = footer === chat.footer && isEnd(status) && isEnd(chat.status);
    Object.assign(chat, { status, footer });
    if (!same) expectRead(chat);
    draw(chat);
    // The last lines are new in the file, and the next poll can be more than a second away.
    if (chat.visible && !chat.newer) void read(chat, "follow");
  }
  drawQueue(paneId);
}

function drawQueue(paneId: string): void {
  chats.get(paneId)?.view.setQueue({
    messages: queue.messages(paneId),
    sendingId: queue.sendingId(paneId),
    error: queue.error(paneId),
    status: statusIn(paneId),
  });
}

function updateButton(): void {
  const paneId = focusedPaneId();
  chatBtn.hidden = !canShowChat(paneId);
  chatBtn.setAttribute("aria-pressed", String(paneId !== undefined && chats.has(paneId)));
}

function syncSwitches(): void {
  const shown = new Set<string>();
  for (const box of boxes) {
    const { paneId } = box;
    if (chats.has(paneId) || !canShowChat(paneId)) continue;
    shown.add(paneId);
    let item = switches.get(paneId);
    if (!item) {
      item = createTerminalSwitch(() => {
        closeFindBar();
        openChat(paneId);
        if (paneId !== focusedPaneId()) void api("pane.focus", { pane_id: paneId });
      });
      switches.set(paneId, item);
      chatLayerEl.append(item.el);
      applyChatZoom();
    }
    item.place(box);
  }
  for (const [paneId, item] of Array.from(switches)) {
    if (shown.has(paneId)) continue;
    item.el.remove();
    switches.delete(paneId);
  }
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
  const { changes } = chat;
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
    // An older page does not have the end of the file.
    const fresh = chunk !== null && kind !== "older" && changes === chat.changes && !chat.fresh;
    if (fresh) chat.fresh = true;
    if (first || changed || fresh || wasFailed !== chat.failed) draw(chat);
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
  Object.assign(chat, { sessionId, lines: [], end: null, older: false, newer: false, failed: false, answered: false, fresh: false });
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
    if (agents) noteSessions(agents);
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

// --- Messages to Claude ---

/** Sends one message. The answer is the reason of a failure, or `null`. `id`: the message is in the queue. */
async function deliver(paneId: string, id: number | null, text: string): Promise<string | null> {
  sending.add(paneId);
  queue.setStatus(paneId, statusIn(paneId));
  queue.begin(paneId, id);
  let error: string | null = null;
  try {
    await invoke("herdr_cli", { op: { op: "send_claude", pane_id: paneId, text: fixMentions(text) } });
  } catch (err) {
    const code = String((err as { code?: unknown } | null)?.code);
    error = SEND_ERRORS.get(code) ?? "Not sent. Check the terminal, then try again.";
  }
  sending.delete(paneId);
  queue.end(paneId, error);
  return error;
}

/** Enter in the message box. The message waits if Claude is busy or another message goes first. */
async function sendMessage(paneId: string, text: string): Promise<void> {
  // The text of a send that did not wait is still in the box.
  if (sending.has(paneId) && queue.sendingId(paneId) === null) return;
  if (isLive(statusIn(paneId)) || queue.holds(paneId)) return addToQueue(paneId, text);
  chats.get(paneId)?.view.setSending(true);
  const error = await deliver(paneId, null, text);
  // The Chat can be closed or new by now.
  const chat = chats.get(paneId);
  chat?.view.setSending(false);
  if (error !== null) {
    if (chat) chat.view.setNote(error);
    else showInfoNotice(error);
    return;
  }
  if (!chat) {
    drafts.set(paneId, withoutSent(drafts.get(paneId) ?? "", text));
    return;
  }
  chat.view.sent(text);
  if (!chat.newer) void read(chat, "follow");
}

function addToQueue(paneId: string, text: string): void {
  const view = chats.get(paneId)?.view;
  // Nobody can make a message shorter in the queue.
  if (Array.from(text.trim()).length > MAX_MESSAGE) return view?.setNote(SEND_ERRORS.get("invalid_argument") ?? "");
  queue.add(paneId, text, chats.get(paneId)?.sessionId ?? null);
  view?.setDraft(withoutSent(view.draft(), text));
  runQueues();
  drawQueue(paneId);
}

/** Sends a message of the queue. While Claude works, Claude reads it during the turn. */
async function sendQueued(paneId: string, id: number): Promise<void> {
  const message = queue.messages(paneId).find((m) => m.id === id);
  const status = statusIn(paneId);
  if (!message || sending.has(paneId) || status === null || status === "blocked") return;
  const answer = deliver(paneId, id, message.text);
  drawQueue(paneId);
  const error = await answer;
  const chat = chats.get(paneId);
  if (error === null && chat) {
    if (status === "working" && isLive(chat.status)) {
      chat.queued = true;
      chat.view.setNote("Queued. Claude reads it next.");
    }
    if (!chat.newer) void read(chat, "follow");
  }
  if (error !== null) queueStopped(paneId);
  runQueues();
  drawQueue(paneId);
}

/** Shows why the queue stopped, also without a Chat. It has no error when the pane closed during a send. */
function queueStopped(paneId: string): void {
  const error = queue.error(paneId);
  if (error !== null && !chats.get(paneId)?.visible) showInfoNotice(`The queue of a Chat stopped. ${error}`);
  drawQueue(paneId);
}

/** Another session in a pane stops its queue. */
function noteSessions(agents: readonly CliAgent[]): void {
  for (const paneId of queue.panes()) {
    const session = agents.find((a) => a.pane_id === paneId)?.agent_session;
    const id = session?.agent === "claude" && session.kind === "id" ? session.value : null;
    if (queue.setSession(paneId, id)) queueStopped(paneId);
  }
}

/** The snapshot has no session ids, and without a Chat nothing lists them. So this checks before each send. */
async function sendDue(paneId: string, id: number): Promise<void> {
  if (checking.has(paneId)) return;
  checking.add(paneId);
  let agents = await listAgents().catch(() => null);
  while (!agents && queue.due(paneId)?.id === id) {
    // It can be another Claude, so the message waits.
    chats.get(paneId)?.view.setNote(NO_CHECK);
    await new Promise((resolve) => window.setTimeout(resolve, CHECK_MS));
    agents = await listAgents().catch(() => null);
    if (agents) chats.get(paneId)?.view.setNote("");
  }
  checking.delete(paneId);
  if (!agents) return;
  noteSessions(agents);
  if (queue.stopIfAway(paneId)) queueStopped(paneId);
  if (queue.due(paneId)?.id === id) await sendQueued(paneId, id);
}

/** Sends what is due. It runs on each snapshot, and on a timer while a message waits, also without a Chat. */
function runQueues(): void {
  for (const paneId of queue.panes()) {
    // Any record, also before the exit: a snapshot can come before the record says `exited`.
    const record = appState.settings.suspendedAgents[paneId];
    const isOpenPane = appState.snapshot?.panes.some((p) => p.pane_id === paneId);
    const left = isOpenPane && !record && !claudeIn(paneId) && queue.claudeLeft(paneId);
    const other = record && queue.setSession(paneId, record.sessionId);
    // After `setSession`: a suspended Claude stays away until the agent list shows its session.
    queue.setStatus(paneId, statusIn(paneId));
    if (left || other) queueStopped(paneId);
    const message = queue.due(paneId);
    if (message) void sendDue(paneId, message.id);
  }
  if (queue.active()) queueTimer ??= window.setInterval(runQueues, QUEUE_MS);
  else {
    window.clearInterval(queueTimer);
    queueTimer = undefined;
  }
}

/** The path as Claude reads a file mention. */
function fileMention(path: string): string {
  if (/^[\w./\\:~-]+$/.test(path)) return `@${path}`;
  return /["\n\r]/.test(path) ? path : `@"${path}"`;
}

/** A curly quote around a mention, from macOS or a paste, hides the file from Claude. */
function fixMentions(text: string): string {
  return text.replace(/@["“”]([^"“”\n]+)["“”]/g, '@"$1"');
}

/** Adds dropped files to the message box of a visible Chat. False: the Chat has no box now. */
export function addFilesToChat(paneId: string, paths: readonly string[]): boolean {
  return chats.get(paneId)?.view.insert(paths.map(fileMention).join(" ")) ?? false;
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
    onSend: (text) => void sendMessage(paneId, text),
    onSendNow: (id) => void sendQueued(paneId, id),
    onUnqueue: (id) => {
      queue.remove(paneId, id);
      runQueues(); // the X of a failed message starts a stopped queue
      drawQueue(paneId);
    },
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
    status: "unknown",
    footer: null,
    changes: 0,
    fresh: false,
    late: false,
    lateTimer: undefined,
    reading: false,
    queued: false,
    next: null,
  };
  view.el.addEventListener("pointerdown", () => {
    if (paneId !== focusedPaneId()) void api("pane.focus", { pane_id: paneId });
  });
  chats.set(paneId, chat);
  chatLayerEl.append(view.el);
  applyChatZoom();
  updateFrame(chat);
  view.setDraft(drafts.get(paneId) ?? "");
  if (sending.has(paneId) && queue.sendingId(paneId) === null) view.setSending(true);
  place(chat);
  if (chat.visible) view.focus();
  updateButton();
  syncSwitches();
  timer ??= window.setInterval(tick, POLL_MS);
  if (suspendedIn(paneId)) checkSession(chat);
  else void listSessions();
}

function dropChat(chat: Chat): void {
  chats.delete(chat.paneId);
  appState.chatPanes.delete(chat.paneId);
  drafts.set(chat.paneId, chat.view.draft());
  window.clearTimeout(chat.lateTimer);
  chat.view.dispose();
  if (chats.size > 0) return;
  window.clearInterval(timer);
  timer = undefined;
}

function closeChat(chat: Chat): void {
  dropChat(chat);
  updateButton();
  syncSwitches();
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
  else if (chat.visible) chat.view.focus();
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
    if (!chat.view.el.contains(active)) chat.view.focus();
  } else if (lost) focusKeyboardCapture();
}

function onSnapshot(snapshot: RawSnapshot): void {
  const moved = focusedPane !== (snapshot.focused_pane_id ?? undefined);
  let dropped = false;
  focusedPane = snapshot.focused_pane_id ?? undefined;
  const isOpenPane = (paneId: string): boolean => snapshot.panes.some((p) => p.pane_id === paneId);
  // A starting server sends no panes: it must not drop the queues and the drafts.
  const hasPanes = snapshot.panes.length > 0;
  if (hasPanes) queue.keep(isOpenPane);
  runQueues();
  let list = false;
  for (const chat of Array.from(chats.values())) {
    if (!isOpenPane(chat.paneId)) {
      dropChat(chat);
      dropped = true;
      continue;
    }
    updateFrame(chat);
    list = checkSession(chat) || list;
  }
  for (const paneId of Array.from(drafts.keys())) {
    if (hasPanes && !isOpenPane(paneId)) drafts.delete(paneId);
  }
  if (list) void listSessions();
  updateButton();
  syncSwitches();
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
  syncSwitches();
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
