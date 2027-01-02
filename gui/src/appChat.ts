// The Chat view of Claude panes: which panes have one, the transcript polling, and the focus.
// The transcript is only read. Everything here is in memory. It goes when the Chat closes, but an
// unsent message and the queue stay until their pane closes.
// Open: the pane has an entry in `chats`. Visible: the pane also has a box now. `appState.chatPanes`
// holds the visible ones, and the input guard reads it (`focusedPaneShowsChat`).

import { invoke } from "@tauri-apps/api/core";
import type { AgentStatus } from "./agents";
import { visibleSuspendedPaneIds, type CliAgent, type SuspendedAgent } from "./agentSuspend";
import { agentTaskTitle } from "./agentText";
import { claimPane, requestExitClaude, requestResume } from "./appAgentSuspend";
import { api, invokeSafe, showInfoNotice } from "./appApi";
import { chatLayerEl, diffViewEl, fileViewerEl, kanbanViewEl, keyboardCapture, mainEl } from "./appDom";
import { hideFileViewer } from "./appFiles";
import { closeKanban } from "./appKanban";
import { focusedPaneId } from "./appLookups";
import { closeDiff } from "./appSourceControl";
import { appState, persistSettings, seenDoneTabs, statusAge } from "./appState";
import type { RawAgent, RawSnapshot } from "./appTypes";
import { modelLabel } from "./claudeModels";
import { commandName, waitsForClaude, withRecent, type Skill } from "./chat/commands";
import { gitCard, type GitCard } from "./chat/gitCard";
import { failedLast, liveState, type LiveState } from "./chat/live";
import { fileMention, fileName, withoutSent } from "./chat/mentions";
import { modelUse, toEffort, type ModelUse } from "./chat/model";
import { CLAUDE_FAILED, createChatQueue, type ReadyWord } from "./chat/queue";
import { createScreenWatch, type ScreenWord } from "./chat/screenWatch";
import { parseTranscript, type ChatItem, type TranscriptLine } from "./chat/transcript";
import { answerOf, DISMISS, type Answer, type ClaudeMenu } from "./chat/answer";
import { CANT_SEE, pendingRequests, turnFacts, type PendingRequest } from "./chat/turn";
import { listAgents } from "./kanbanPlan";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { formatAge } from "./notifications/statusAge";
import { onPaneBoxes, type PaneBox } from "./paneChrome/paneChrome";
import { DEFAULT_FONT_SIZE_PX } from "./render/renderer";
import { subscribeSnapshot } from "./snapshotBus";
import { createChatView, createTerminalSwitch, type ChatFooter, type ChatStatus, type ChatView } from "./ui/chatView";
import { closeFindBar } from "./ui/findBar";
import { toDataUrl } from "./ui/screenshotPanel";

const POLL_MS = 1500;
const QUEUE_MS = 250;
/** The times of the live line count in seconds. */
const LIVE_MS = 1000;
/** After a path in a message: `#L10-20`, `:12` or `'s`. */
const LINE_SUFFIX = /(?:#L\d+(?:-L?\d+)?|:\d+(?:[:-]\d+)?|['’]s)$/;
/** The wait after a failed session check. */
const CHECK_MS = 2000;
/** The longest time that Enter waits for the answer if Claude is ready. */
const ENTER_MS = 1500;
const NO_CHECK = "Cowbell can't check which Claude is in this pane. The queue waits and tries again.";
/** A read after a change to blocked has this long. */
const REQUEST_MS = 3000;
/** `MAX_MESSAGE_CHARS` of `src-tauri/src/agent_suspend.rs`. */
const MAX_MESSAGE = 15_000;
/** `MAX_IMAGE_BYTES` of `src-tauri/src/transcript.rs`. */
const MAX_IMAGE = 20 * 1024 * 1024;
/** The most lines in memory for one Chat. When it follows the end, it then keeps the newest `KEEP_LINES`. */
const MAX_LINES = 600;
const KEEP_LINES = 400;
/** A Chat that is not on the screen keeps less. */
const HIDDEN_LINES = 200;
const DIALOGS = ".modal-backdrop, .wizard-backdrop";
/** After `/clear` or a picked `/resume`, the session id changes while the status stays `idle`. So Chat lists for this time. */
const CLEAR_CHECKS = 5;
const WAIT_NOTE = "Wait until Claude finishes.";

/** `TranscriptChunk` of `src-tauri/src/transcript.rs`. */
interface TranscriptChunk {
  replace: boolean;
  more: boolean;
  /** Only for a page around a line: the file has newer lines than these. */
  newer?: boolean;
  end: number;
  lines: TranscriptLine[];
}

/** follow: the new lines. older: the page before the first line. newest: the tail again. A number: the page around the
 * line at this offset, and it can be 0. */
type ReadKind = "follow" | "older" | "newest" | number;

interface Chat {
  paneId: string;
  view: ChatView;
  visible: boolean;
  sessionId: string | null;
  /** A `/clear` from Chat waits for its new session. */
  clearing: boolean;
  /** The session comes from a `/clear`, and it has no read yet. */
  cleared: boolean;
  cwd: string | null;
  /** `state_change_seq` of the agent at the start of the last list call. */
  listedSeq: number | undefined;
  /** The answer of the last list call, while no session is known. */
  listed: "waiting" | "none" | "failed";
  lines: TranscriptLine[];
  /** The items of `lines` at the last draw. */
  items: ChatItem[];
  /** When the status changed to `working`, or `null` when Chat did not see it. */
  workingSince: number | null;
  /** The live line on the screen. */
  live: LiveState | null;
  /** The card of a commit and a push on the screen. */
  git: GitCard | null;
  /** The rows of the failed card that the user saw, and of the one that the user closed. */
  gitKept: string | null;
  gitClosed: string | null;
  /** The live line has a time that runs. */
  ticking: boolean;
  /** The last known model. Old lines (`newer`) do not change it. */
  use: ModelUse | null;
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
  /** The menu on the screen of a Claude that waits. */
  menu: ClaudeMenu | null;
  reading: boolean;
  /** The note says that a message waits in Claude's queue. */
  queued: boolean;
  /** A read that waits for the current one. */
  next: ReadKind | null;
  /** The place of the match that Find waits for. The page around another place comes too late. */
  page: number | null;
}

/** The code of a failed send. The message stays in the box or in the queue. */
const SEND_ERRORS = new Map(Object.entries({
  prompt_has_draft: "Not sent. The terminal prompt has unsent text. Send or clear it there first.",
  prompt_not_sent: "Claude's prompt still has text. Check the terminal before you send again.",
  send_unknown: "Cowbell can't tell if Claude got the message. Check the terminal before you send again.",
  agent_blocked: "Not sent. Claude waits for your answer in the terminal.",
  agent_not_ready: "Not sent. Claude is not at its prompt. Check the terminal.",
  invalid_argument: "Not sent. The message is empty or longer than 15,000 characters. A quote counts too.",
}));

const SET_ERRORS = new Map(Object.entries({
  prompt_has_draft: "Not changed. The terminal prompt has unsent text. Send or clear it there first.",
  agent_busy: "Not changed. Claude works now. Try again when it finishes.",
  agent_blocked: "Not changed. Claude waits for your answer in the terminal.",
  agent_not_ready: "Not changed. Claude is not at its prompt. Check the terminal.",
  setting_refused: "Claude did not take the change. Check the terminal.",
}));

const chats = new Map<string, Chat>();
/** The unsent text of closed Chats, by pane. */
const drafts = new Map<string, string>();
/** The panes where the user chose the terminal. It holds until the pane or Cowbell closes. */
const terminals = new Set<string>();
/** The panes with a send that has no answer yet. */
const sending = new Set<string>();
/** The session of a pane at a `/resume` from Chat. The picker drops the Chat, so this is not in `Chat`. */
const resuming = new Map<string, string | null>();
/** The panes where Enter waits for the answer if Claude is ready. */
const asking = new Set<string>();
/** The panes with a stop that has no answer yet. */
const stopping = new Set<string>();
/** The panes where Claude changes its model or effort now. No message goes in this time. */
const changing = new Set<string>();
/** The last skills and own commands of each pane, for the "/" menu. */
const skills = new Map<string, Skill[]>();
/** The panes with a read of that list that has no answer yet. */
const scans = new Map<string, Promise<void>>();
const screens = createScreenWatch({
  ask: async (paneId) => {
    const result = await invoke<unknown>("herdr_cli", { op: { op: "claude_screen", pane_id: paneId } }).catch(() => null);
    return (["prompt", "turn", "screen"] as const).find((w: ScreenWord) => w === result) ?? null;
  },
  alive: (paneId) => !!claudeIn(paneId) && !suspendedIn(paneId),
  show: showScreen,
  back: (paneId) => {
    openChat(paneId, false);
    syncFocus();
  },
  // The screen stays, so the Chat must not open by itself over it.
  stay: (paneId) => terminals.add(paneId),
});
/** The panes with an answer to Claude on its way. */
const answering = new Set<string>();
const queue = createChatQueue(() => Date.now());
let queueTimer: number | undefined;
/** The panes whose session is checked now, before a send. */
const checking = new Set<string>();
/** The view switch over each Claude terminal that shows no Chat, by pane. */
const switches = new Map<string, ReturnType<typeof createTerminalSwitch>>();
let boxes: readonly PaneBox[] = [];
let timer: number | undefined;
let liveTimer: number | undefined;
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
  if (!chat.answered) return chat.cleared ? "cleared" : "loading";
  return chat.failed ? "unreadable" : "empty";
}

function draw(chat: Chat): void {
  const { status, footer, newer, fresh } = chat;
  const live = isLive(status);
  let items = parseTranscript(chat.lines, live, status === "blocked");
  // A new session after `/clear` starts with that command. It never shows as a message.
  const afterClear = items[0]?.kind === "user" && items[0].text === "/clear";
  if (afterClear) items = items.slice(1);
  const cleared = afterClear && items.length === 0;
  chat.items = items;
  drawLive(chat);
  chat.view.setItems(items, { older: chat.older, newer, live });
  chat.view.setStatus(cleared ? "cleared" : statusOf(chat, items));
  if (items.length > 0 && resuming.has(chat.paneId) && chat.sessionId !== resuming.get(chat.paneId)) {
    resuming.delete(chat.paneId);
    chat.view.reveal();
  }
  const read = newer ? null : modelUse(chat.lines);
  // An `/effort` line with no reply names no model: the label keeps the one that it has.
  if (read) chat.use = { model: read.model || chat.use?.model || "", effort: read.effort };
  drawModel(chat);
  // Old lines and old messages (`newer`) must not name a request or a fact.
  let request: PendingRequest | undefined;
  if (footer === "blocked" && (newer || chat.late)) request = { title: CANT_SEE, calls: [] };
  let answer: Answer | null = null;
  if (footer === "blocked" && fresh && !newer) {
    answer = answerOf(items, chat.menu);
    request = answer?.request ?? pendingRequests(items);
  }
  chat.view.setFooter(footer ?? "normal", request, answer, answering.has(chat.paneId));
  const ended = footer === "normal" && (status === "idle" || status === "done");
  chat.view.setFacts(ended && fresh && !newer ? turnFacts(items) : null);
}

function drawLive(chat: Chat): void {
  const { paneId, status, items, lines } = chat;
  const next = liveState({
    connected: appState.lastConnectionStatus === "connected",
    footer: chat.footer ?? "normal",
    status,
    items,
    lines,
    current: chat.fresh && !chat.newer && !chat.failed,
    reading: !chat.fresh && !chat.newer && !chat.failed,
    previous: chat.live,
    busy: queue.busy(paneId),
    ready: queue.isReady(paneId),
    background: queue.background(paneId),
    workingSince: chat.workingSince,
    now: Date.now(),
  });
  chat.live = next;
  chat.view.setLive(next, document.hidden);
  drawGit(chat);
  chat.ticking = next !== null && ["tool", "working", "quiet", "background"].includes(next.kind);
  syncLiveTimer();
}

function drawGit(chat: Chat): void {
  // During a read, the card on the screen stays: the lines in memory can be old.
  const connected = appState.lastConnectionStatus === "connected";
  if (chat.fresh || chat.newer || chat.failed || !connected) {
    const { items, gitKept: kept, gitClosed: closed } = chat;
    chat.git = chat.newer || chat.failed ? null : gitCard({ items, connected, now: Date.now(), kept, closed });
    if (chat.git?.kind === "bad") chat.gitKept = chat.git.key;
  }
  chat.view.setGit(chat.git, chat.footer === "normal");
}

function closeGit(chat: Chat, key: string): void {
  chat.gitClosed = key;
  chat.git = null;
  drawGit(chat);
}

/** It runs only while a Chat on the screen has a time that counts. */
function syncLiveTimer(): void {
  const runs = !document.hidden && Array.from(chats.values()).some((chat) => chat.visible && chat.ticking);
  if (runs) {
    liveTimer ??= window.setInterval(() => {
      for (const chat of chats.values()) if (chat.visible) drawLive(chat);
    }, LIVE_MS);
  } else {
    window.clearInterval(liveTimer);
    liveTimer = undefined;
  }
}

/** Why Claude can't change its model or effort now. Typed text is a message while Claude works. */
function changeBlock(paneId: string): string | null {
  const status = statusIn(paneId);
  if (status === null) return "Claude does not run here.";
  if (status === "blocked") return "Answer Claude first.";
  if (status === "unknown" || (status === "working" && !queue.isReady(paneId))) return "Wait until Claude finishes.";
  if (sending.has(paneId) || asking.has(paneId) || stopping.has(paneId)) return "Wait until the message is sent.";
  return null;
}

function drawModel(chat: Chat): void {
  const { paneId, sessionId } = chat;
  // Before the first reply, only the status line of Claude knows it.
  const tap = appState.usagePayload?.sessions?.find((s) => sessionId !== null && s.session_id === sessionId);
  const name = tap?.model.display_name?.trim();
  // Without a name, the label still opens the menu.
  const use = { model: chat.use?.model || name || "", effort: chat.use ? chat.use.effort : toEffort(tap?.effort_level) };
  chat.view.setModel({ use, blocked: changeBlock(paneId), changing: changing.has(paneId) });
}

/** The lines in memory are too old now for a request or a fact. */
function expectRead(chat: Chat): void {
  chat.changes++;
  chat.menu = null;
  chat.fresh = false;
  chat.late = false;
  window.clearTimeout(chat.lateTimer);
  if (chat.footer !== "blocked") return;
  chat.lateTimer = window.setTimeout(() => {
    chat.late = true;
    draw(chat);
  }, REQUEST_MS);
}

/** A Chat that was not on the screen did not read, so its lines can be old. */
function readAgain(chat: Chat): void {
  if (chat.newer) return drawLive(chat);
  expectRead(chat);
  drawLive(chat);
  void read(chat, "follow");
}

/** The name that the user gave the tab, when the tab has only this pane. The window title and the tab show it too. */
function tabName(paneId: string): string | undefined {
  const panes = appState.snapshot?.panes ?? [];
  const tabId = panes.find((p) => p.pane_id === paneId)?.tab_id;
  if (tabId === undefined || panes.filter((p) => p.tab_id === tabId).length !== 1) return undefined;
  const tab = appState.snapshot?.tabs.find((t) => t.tab_id === tabId);
  return tab?.custom_label && tab.label !== "" ? tab.label : undefined;
}

/** The header, the queue, and all the rest when the state of Claude changes. */
function updateFrame(chat: Chat): void {
  const { paneId } = chat;
  const agent = claudeIn(paneId);
  const record = suspendedIn(paneId);
  const status = agent ? seenDoneTabs.effectiveStatus(agent.tab_id, agent.agent_status) : "idle";
  const age = agent ? formatAge(statusAge.ageMs(paneId, Date.now())) : "";
  chat.view.setHeader(status, tabName(paneId) ?? agentTaskTitle(agent) ?? record?.title ?? "Claude", age);
  let footer: ChatFooter = "normal";
  if (record) footer = "suspended";
  else if (!agent) footer = "ended";
  // Claude can ask "Switch model?", and `set_claude` answers it.
  else if (status === "blocked" && !changing.has(paneId)) footer = "blocked";
  if (status !== chat.status || footer !== chat.footer) {
    // From done to idle, the user only saw the pane.
    const isEnd = (value: AgentStatus): boolean => value === "idle" || value === "done";
    const same = footer === chat.footer && isEnd(status) && isEnd(chat.status);
    // The first draw of a Chat does not see when the turn began.
    if (status !== "working") chat.workingSince = null;
    else if (chat.status !== "working" && chat.status !== "unknown") chat.workingSince = Date.now();
    Object.assign(chat, { status, footer });
    if (!same) expectRead(chat);
    draw(chat);
    // The last lines are new in the file, and the next poll can be more than a second away.
    if (chat.visible && !chat.newer) void read(chat, "follow");
  }
  drawQueue(paneId);
}

function drawQueue(paneId: string): void {
  const chat = chats.get(paneId);
  // Claude took the message out of its own queue.
  if (chat?.queued && (queue.isReady(paneId) || !isLive(statusIn(paneId)))) {
    chat.queued = false;
    chat.view.setNote("");
  }
  chat?.view.setQueue({
    messages: queue.messages(paneId),
    sendingId: queue.sendingId(paneId),
    error: queue.error(paneId),
    status: statusIn(paneId),
    ready: queue.isReady(paneId),
    editingId: queue.editingId(paneId),
    stopping: stopping.has(paneId),
  });
  if (chat) {
    drawModel(chat);
    drawLive(chat);
  }
}

function syncSwitches(): void {
  const shown = new Set<string>();
  for (const box of boxes) {
    const { paneId } = box;
    if (chats.has(paneId) || !canShowChat(paneId)) continue;
    shown.add(paneId);
    let item = switches.get(paneId);
    if (!item) {
      item = createTerminalSwitch(
        () => {
          closeFindBar();
          openChat(paneId);
          if (paneId !== focusedPaneId()) void api("pane.focus", { pane_id: paneId });
        },
        // During the screen of a command, this is the choice to stay here.
        () => {
          if (!screens.has(paneId)) return;
          screens.cancel(paneId);
          terminals.add(paneId);
        },
      );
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
  syncLiveTimer();
  if (changed && !box) trimHidden(chat);
  return changed;
}

/** Not during a read, and not with a window of old lines: both would leave a gap in the lines. */
function trimHidden(chat: Chat): void {
  if (chat.reading || chat.newer || chat.lines.length <= HIDDEN_LINES) return;
  chat.lines = chat.lines.slice(-HIDDEN_LINES);
  chat.older = true;
  draw(chat);
}

// --- Transcript ---

async function read(chat: Chat, kind: ReadKind): Promise<void> {
  const { sessionId, lines } = chat;
  // New lines after a window of old lines would leave a gap.
  if (sessionId === null || (kind === "follow" && chat.newer)) return;
  if (chat.reading) {
    // "older" must not drop the page that Find waits for.
    const keepsPage = kind === "older" && typeof chat.next === "number";
    if (chat.next === null || (kind !== "follow" && !keepsPage)) chat.next = kind;
    return;
  }
  const after = kind === "follow" ? chat.end : null;
  const before = kind === "older" ? (lines[0]?.offset ?? null) : null;
  const around = typeof kind === "number" ? { around: kind } : {};
  const { changes } = chat;
  chat.reading = true;
  let chunk: TranscriptChunk | null = null;
  let code: unknown;
  try {
    chunk = await invoke<TranscriptChunk>("transcript_read", { sessionId, after, before, ...around });
  } catch (err) {
    code = (err as { code?: unknown } | null)?.code;
  }
  chat.reading = false;
  if (!isOpen(chat)) return;
  const isLate = typeof kind === "number" && kind !== chat.page;
  if (chat.sessionId === sessionId && !isLate) {
    // `replace` without a jump forward: another file, so the matches are wrong. A long catch-up keeps them.
    if (kind === "follow" && chunk?.replace && !((chunk.lines[0]?.offset ?? 0) >= (chat.end ?? 0))) chat.view.closeFind();
    const first = !chat.answered;
    const wasFailed = chat.failed;
    chat.answered = true;
    chat.failed = chunk === null && code !== "not_found";
    if (chunk) store(chat, kind, chunk);
    const changed = chunk !== null && (kind !== "follow" || chunk.replace || chunk.lines.length > 0);
    // An older page does not have the end of the file.
    const fresh = chunk !== null && kind !== "older" && !chat.newer && changes === chat.changes && !chat.fresh;
    if (fresh) chat.fresh = true;
    if (first || changed || fresh || wasFailed !== chat.failed) draw(chat);
    if (chunk === null && typeof kind === "number") chat.view.pageFailed();
    void readMenu(chat);
  }
  const { next } = chat;
  chat.next = null;
  if (next !== null) void read(chat, next); // 0 is a place too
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
  const fresh = kind !== "follow" || chat.end === null || chunk.replace;
  chat.end = chunk.end;
  if (fresh) {
    chat.lines = chunk.lines;
    chat.older = chunk.more;
    chat.newer = chunk.newer ?? false;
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
  chat.cleared = chat.clearing;
  chat.clearing = false;
  if (chat.cleared) chat.view.wipe();
  Object.assign(chat, { sessionId, lines: [], live: null, git: null, gitKept: null, gitClosed: null, use: chat.cleared ? chat.use : null, end: null, older: false, newer: false, failed: false, answered: false, fresh: false });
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
async function deliver(paneId: string, id: number | null, text: string, picked = false): Promise<string | null> {
  sending.add(paneId);
  queue.setStatus(paneId, statusIn(paneId));
  queue.begin(paneId, id, text);
  let error: string | null = null;
  const name = commandName(text);
  const chat = chats.get(paneId);
  if (chat && name === "clear") chat.clearing = true; // the new session can show before the send ends
  // A later send ends a `/resume` that the user cancelled.
  if (chat && name === "resume") resuming.set(paneId, chat.sessionId);
  else resuming.delete(paneId);
  try {
    await invoke("herdr_cli", { op: { op: "send_claude", pane_id: paneId, text: fixMentions(text) } });
  } catch (err) {
    const code = String((err as { code?: unknown } | null)?.code);
    error = SEND_ERRORS.get(code) ?? "Not sent. Check the terminal, then try again.";
  }
  sending.delete(paneId);
  queue.end(paneId, error);
  // A screen with a list can look like a prompt with text, so a failed send of this kind counts too.
  if (name !== null && (error === null || error === SEND_ERRORS.get("prompt_not_sent"))) {
    if (!picked) screens.start(paneId);
    // Both change the session while the status stays `idle`.
    if (picked || name === "clear") void followSession(paneId);
  } else if (chat) chat.clearing = false;
  return error;
}

async function followSession(paneId: string): Promise<void> {
  const before = chats.get(paneId)?.sessionId;
  for (let i = 0; i <= CLEAR_CHECKS; i++) {
    if (i > 0) await new Promise((resolve) => window.setTimeout(resolve, LIVE_MS));
    if (chats.get(paneId)?.sessionId !== before || !chats.has(paneId)) return;
    await listSessions();
  }
  const chat = chats.get(paneId);
  if (chat) chat.clearing = false; // a later change of the session is not from this `/clear`
}

/** A command opened a screen of Claude. It is not a choice of the user, so `terminals` stays as it is. */
function showScreen(paneId: string): boolean {
  const chat = chats.get(paneId);
  if (!chat) return false;
  dropChat(chat);
  syncSwitches();
  syncFocus(); // it does not take the focus from another text field
  return true;
}

/** `/resume` with no argument: Chat shows the list itself, so Claude opens no screen for it. */
async function showSessions(paneId: string): Promise<void> {
  const chat = chats.get(paneId);
  if (!chat) return;
  let list: { id: string; title: string; modified: number }[];
  try {
    list = await invoke("transcript_sessions", { sessionId: chat.sessionId, cwd: chat.cwd });
  } catch {
    return chat.view.setNote("Can't list the sessions.");
  }
  if (!isOpen(chat)) return;
  const rows = list.map(({ id, title, modified }) => ({ id, title, age: formatAge(Date.now() - modified) }));
  chat.view.showSessions(rows, (id) => void sendMessage(paneId, `/resume ${id}`, true));
}

/** Enter in the message box. The message waits if Claude is busy or another message goes first.
 * `picked`: a row of the session list, so Claude switches with no screen. */
async function sendMessage(paneId: string, text: string, picked = false): Promise<void> {
  // The text of a send that did not wait is still in the box.
  if (asking.has(paneId) || (sending.has(paneId) && queue.sendingId(paneId) === null)) return;
  let ready = false;
  if (statusIn(paneId) === "working" && !queue.holds(paneId) && !stopping.has(paneId) && !changing.has(paneId)) {
    asking.add(paneId);
    chats.get(paneId)?.view.setLocked(true);
    queue.setStatus(paneId, "working");
    let timeout: number | undefined;
    const late = new Promise<false>((resolve) => (timeout = window.setTimeout(resolve, ENTER_MS, false)));
    ready = await Promise.race([askReady(paneId, "now"), late]);
    window.clearTimeout(timeout);
    asking.delete(paneId);
    chats.get(paneId)?.view.setLocked(false);
    if (statusIn(paneId) === null) return; // Claude left during the question, and the text is still in the box
  }
  const status = statusIn(paneId);
  if (status === "blocked" || (status === "working" && !ready) || queue.holds(paneId) || stopping.has(paneId) || changing.has(paneId)) {
    // A command of this kind never waits for a busy Claude. The text stays in the box.
    if (waitsForClaude(text)) return chats.get(paneId)?.view.setNote(WAIT_NOTE);
    return addToQueue(paneId, text);
  }
  if (text.trim() === "/resume") {
    chats.get(paneId)?.view.sent(text);
    return showSessions(paneId);
  }
  chats.get(paneId)?.view.setSending(true);
  const error = await deliver(paneId, null, text, picked);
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

/** The text stays in the box: a failure in the queue would stop the other messages. */
function isTooLong(paneId: string, text: string): boolean {
  if (Array.from(text.trim()).length <= MAX_MESSAGE) return false;
  chats.get(paneId)?.view.setNote(SEND_ERRORS.get("invalid_argument") ?? "");
  return true;
}

/** Ends the edit of a queued message. `text`: the new text, or `null` for no change. */
function endEdit(paneId: string, text: string | null): void {
  if (text !== null && isTooLong(paneId, text)) return;
  // In the queue, it would run later. The edit stays open.
  if (text !== null && waitsForClaude(text)) return chats.get(paneId)?.view.setNote(WAIT_NOTE);
  queue.endEdit(paneId, text);
  chats.get(paneId)?.view.endEdit();
  runQueues();
  drawQueue(paneId);
}

function addToQueue(paneId: string, text: string): void {
  if (isTooLong(paneId, text)) return;
  const view = chats.get(paneId)?.view;
  queue.add(paneId, text, chats.get(paneId)?.sessionId ?? null);
  if (view) view.setDraft(withoutSent(view.draft(), text));
  else drafts.set(paneId, withoutSent(drafts.get(paneId) ?? "", text)); // the Chat closed during the question
  runQueues();
  drawQueue(paneId);
}

/** Sends a message of the queue. While Claude works, Claude reads it during the turn. */
async function sendQueued(paneId: string, id: number): Promise<void> {
  const message = queue.messages(paneId).find((m) => m.id === id);
  const status = statusIn(paneId);
  if (!message || sending.has(paneId) || stopping.has(paneId) || changing.has(paneId) || queue.editingId(paneId) !== null || status === null || status === "blocked") return;
  const ready = queue.isReady(paneId);
  if (status === "working" && !ready && waitsForClaude(message.text)) return chats.get(paneId)?.view.setNote(WAIT_NOTE);
  const answer = deliver(paneId, id, message.text);
  drawQueue(paneId);
  const error = await answer;
  const chat = chats.get(paneId);
  if (error === null && chat) {
    if (status === "working" && !ready && isLive(chat.status)) {
      chat.queued = true;
      chat.view.setNote("Queued. Claude reads it next.", "info");
    }
    if (!chat.newer) void read(chat, "follow");
  }
  if (error !== null) queueStopped(paneId);
  runQueues();
  drawQueue(paneId);
}

/** Types `/model` or `/effort` into Claude. The label changes when the answer is in the transcript. */
async function changeClaude(paneId: string, setting: "model" | "effort", value: string): Promise<void> {
  if (changing.has(paneId)) return;
  const setNote = (text: string, kind?: "info"): void => chats.get(paneId)?.view.setNote(text, kind);
  const reason = changeBlock(paneId); // it can be new since the menu opened
  if (reason !== null) return setNote(`Not changed. ${reason}`);
  const release = claimPane(paneId);
  if (!release) return setNote("Claude is busy with another action in this pane.", "info");
  changing.add(paneId);
  drawQueue(paneId);
  let note = "";
  try {
    await invoke("herdr_cli", { op: { op: "set_claude", pane_id: paneId, setting, value } });
    const now = chats.get(paneId);
    // With old lines on the screen, no read brings the answer.
    if (now && setting === "model") now.use = { model: modelLabel(value), effort: null };
    else if (now) now.use = { model: now.use?.model ?? "", effort: toEffort(value) };
    // The status can still be `blocked` from "Switch model?", and the permission card must not show for it.
    for (let i = 0; i < 20 && statusIn(paneId) === "blocked"; i++) await new Promise((resolve) => window.setTimeout(resolve, 100));
  } catch (err) {
    note = SET_ERRORS.get(String((err as { code?: unknown } | null)?.code)) ?? "Cowbell can't tell if Claude changed. Check the terminal.";
  }
  changing.delete(paneId);
  release();
  const chat = chats.get(paneId);
  if (chat) {
    chat.view.setNote(note);
    updateFrame(chat);
    if (!chat.newer) void read(chat, "follow");
  } else if (note) showInfoNotice(note);
  runQueues();
}

/** Reads the options that Claude shows in the terminal. Each read of the transcript asks for them. */
async function readMenu(chat: Chat): Promise<void> {
  const { paneId, changes } = chat;
  if (!chat.visible || chat.footer !== "blocked" || !chat.fresh || chat.newer || answering.has(paneId)) return;
  const menu = await invoke<ClaudeMenu | null>("herdr_cli", { op: { op: "claude_menu", pane_id: paneId } }).catch(() => null);
  if (isOpen(chat) && changes === chat.changes && !answering.has(paneId)) useMenu(chat, menu);
}

function useMenu(chat: Chat, menu: ClaudeMenu | null): void {
  const next = Array.isArray(menu?.options) ? menu : null;
  if (JSON.stringify(next) === JSON.stringify(chat.menu)) return;
  chat.menu = next;
  draw(chat);
}

const ANSWER_ERRORS = new Map(Object.entries({
  menu_changed: "Not sent. Claude shows another question now.",
  answer_unknown: "Cowbell can't tell if Claude got the answer. Check the terminal.",
}));

function toTerminal(chat: Chat): void {
  closeChat(chat);
  if (chat.paneId !== focusedPaneId()) void api("pane.focus", { pane_id: chat.paneId });
}

/** The × of Chat: exits Claude and shows the terminal. A Claude that cannot exit now keeps its Chat. */
function closeClaude(chat: Chat): void {
  if (!claudeIn(chat.paneId)) return toTerminal(chat);
  // At once: `/exit` can open a question, and only the terminal shows it.
  void requestExitClaude(chat.paneId, () => toTerminal(chat));
}

/** Chooses an option. `herdr_cli` sends the key only if the terminal still shows the same question. */
async function answerClaude(chat: Chat, { dialog }: Answer, number: number | null, text?: string): Promise<void> {
  const { paneId, changes } = chat;
  if (answering.has(paneId) || statusIn(paneId) !== "blocked") return;
  const release = claimPane(paneId);
  if (!release) return chat.view.setNote("Claude is busy with another action in this pane.", "info");
  answering.add(paneId);
  draw(chat);
  // Esc ends the turn, as a stop does, so the waiting messages need the user.
  const paused = number === DISMISS && queue.pause(paneId);
  let menu: ClaudeMenu | null = null;
  let note = "";
  try {
    menu = await invoke<ClaudeMenu | null>("herdr_cli", { op: { op: "answer_claude", pane_id: paneId, dialog, number, text } });
  } catch (err) {
    const code = String((err as { code?: unknown } | null)?.code);
    note = ANSWER_ERRORS.get(code) ?? "Not sent. Answer Claude in the terminal.";
    if (paused && code !== "answer_unknown") queue.unpause(paneId); // no key went
  }
  answering.delete(paneId);
  release();
  if (number === DISMISS) {
    runQueues();
    drawQueue(paneId);
  }
  if (!isOpen(chat)) return;
  chat.view.setNote(note);
  if (changes === chat.changes) chat.menu = Array.isArray(menu?.options) ? menu : null;
  draw(chat);
  void read(chat, "follow"); // the next request can be in the file
}

/** Stops the turn of Claude. `herdr_cli` checks that a turn runs before it sends the key. */
async function stopClaude(paneId: string): Promise<void> {
  const status = statusIn(paneId);
  const text = queue.turnText(paneId);
  // With a text, the status can be too old: Claude just got the message.
  if (stopping.has(paneId) || changing.has(paneId) || (status !== "working" && (text === null || status === null || status === "blocked"))) return;
  if (sending.has(paneId)) return chats.get(paneId)?.view.setNote("Cowbell sends a message now. Then you can stop Claude.", "info");
  const release = claimPane(paneId);
  if (!release) return chats.get(paneId)?.view.setNote("Claude is busy with another action in this pane.", "info");
  stopping.add(paneId);
  // Before the key: Claude is idle before the answer comes.
  const paused = queue.pause(paneId);
  drawQueue(paneId);
  // Rust clears the terminal prompt only if it has this text, and then the text needs a place in the box.
  const known = text !== null && chats.get(paneId)?.view.draft() === "" ? text : null;
  let note = "";
  try {
    const answer = await invoke<{ returned?: unknown } | null>("herdr_cli", {
      op: { op: "stop_claude", pane_id: paneId, text: known === null ? null : fixMentions(known) },
    });
    queue.endTurn(paneId);
    if (known !== null && answer?.returned === true) giveBack(paneId, known);
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "stop_unknown") note = "Claude did not stop. Check the terminal.";
    else {
      if (paused) queue.unpause(paneId); // no key went
      if (code !== "not_working") note = "Cowbell can't check what Claude does now, so it did not stop it. Check the terminal.";
    }
  }
  stopping.delete(paneId);
  release();
  if (note !== "") chats.get(paneId)?.view.setNote(note);
  runQueues();
  drawQueue(paneId);
}

/** Claude did not answer the message. It goes to the box, or to the queue if the box has a new text. */
function giveBack(paneId: string, text: string): void {
  const view = chats.get(paneId)?.view;
  if ((view?.draft() ?? drafts.get(paneId) ?? "") !== "") {
    queue.add(paneId, text, chats.get(paneId)?.sessionId ?? null);
    queue.pause(paneId);
  } else if (view) view.setDraft(text);
  else drafts.set(paneId, text);
}

/** Shows why the queue stopped, also without a Chat. It has no error when the pane closed during a send. */
function queueStopped(paneId: string): void {
  const error = queue.error(paneId);
  if (error !== null && !chats.get(paneId)?.visible) showInfoNotice(`The queue of a Chat stopped. ${error}`);
  drawQueue(paneId);
}

function sessionOf(agents: readonly CliAgent[], paneId: string): string | null {
  const session = agents.find((a) => a.pane_id === paneId)?.agent_session;
  return session?.agent === "claude" && session.kind === "id" ? session.value : null;
}

/** Reads the file, because the queue also runs without a Chat. Not known counts as no error. */
async function lastTurnFailed(sessionId: string | null): Promise<boolean> {
  if (sessionId === null) return false;
  const chunk = await invoke<TranscriptChunk>("transcript_read", { sessionId, after: null, before: null }).catch(() => null);
  return failedLast(chunk?.lines ?? []);
}

/** Another session in a pane stops its queue. */
function noteSessions(agents: readonly CliAgent[]): void {
  for (const paneId of queue.panes()) {
    if (queue.setSession(paneId, sessionOf(agents, paneId))) queueStopped(paneId);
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
  if (agents) {
    noteSessions(agents);
    if (queue.stopIfAway(paneId)) queueStopped(paneId);
    // The next message would get the same answer. The second check: the user can send during the read.
    if (queue.due(paneId)?.id === id && (await lastTurnFailed(sessionOf(agents, paneId))) && queue.due(paneId)?.id === id) {
      queue.pause(paneId, CLAUDE_FAILED);
      queueStopped(paneId);
    }
    // Claude can start a turn during the session check. Another answer than "ready" makes the message wait.
    if (queue.due(paneId)?.id === id) await askReady(paneId, "now");
  }
  checking.delete(paneId);
  if (agents && queue.due(paneId)?.id === id) await sendQueued(paneId, id);
}

/** herdr says `working` also while only a background agent runs. This asks if Claude can take a message. */
async function askReady(paneId: string, reason: "queue" | "shown" | "now"): Promise<boolean> {
  const ask = queue.ask(paneId, reason);
  if (!ask) return false;
  const result = await invoke<unknown>("herdr_cli", { op: { op: "claude_ready", pane_id: paneId } }).catch(() => null);
  const word = (["ready", "free", "busy"] as const).find((w: ReadyWord) => w === result) ?? null;
  const ready = queue.answer(paneId, ask, word);
  drawQueue(paneId);
  return ready;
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
    if (!checking.has(paneId)) void askReady(paneId, "queue");
    const message = stopping.has(paneId) || changing.has(paneId) || screens.has(paneId) ? null : queue.due(paneId);
    if (message) void sendDue(paneId, message.id);
  }
  if (queue.active()) queueTimer ??= window.setInterval(runQueues, QUEUE_MS);
  else {
    window.clearInterval(queueTimer);
    queueTimer = undefined;
  }
}

/** A curly quote around a mention, from macOS or a paste, hides the file from Claude. */
function fixMentions(text: string): string {
  return text.replace(/@["“”]([^"“”\n]+)["“”]/g, '@"$1"');
}

/** Adds dropped files to the message box of a visible Chat. False: the Chat has no box now. */
export function addFilesToChat(paneId: string, paths: readonly string[]): boolean {
  return chats.get(paneId)?.view.addFiles(paths) ?? false;
}

/** The Chat under the pointer shows that it takes the files. `under`: the element at the pointer. */
export function showChatDrop(files: number, under: Element | null): void {
  for (const { view } of chats.values()) view.setDrop(view.el.contains(under) ? files : 0);
}

async function pickFiles(paneId: string): Promise<void> {
  const paths = (await invokeSafe<string[]>("pick_files")) ?? [];
  // The Chat can be closed by now.
  if (paths.length > 0 && !addFilesToChat(paneId, paths)) showInfoNotice("Claude can't take files now. Open Terminal to check.");
}

// --- Open and close ---

function tick(): void {
  if (document.hidden) return;
  for (const chat of chats.values()) {
    if (!chat.visible) continue;
    updateFrame(chat); // the age
    const { paneId } = chat;
    queue.setStatus(paneId, statusIn(paneId));
    if (!checking.has(paneId) && !asking.has(paneId)) void askReady(paneId, "shown");
    if (!chat.newer && !chat.reading) void read(chat, "follow"); // a slow read must not queue another one
  }
}

/** Shows a file in Finder or Explorer. It never opens the file. */
async function revealFile(root: string, path: string): Promise<void> {
  try {
    await invoke("chat_reveal_file", { root, path: path.replace(LINE_SUFFIX, "") });
  } catch (err) {
    const missing = (err as { code?: unknown } | null)?.code === "not_found";
    showInfoNotice(missing ? `Can't find ${fileName(path)}. It may have moved.` : `Can't show ${fileName(path)} in its folder.`);
  }
}

/** Chat is the first view of a Claude. It opens when the pane shows, unless the user chose the terminal there. */
function openByDefault(): void {
  let opened = false;
  for (const { paneId } of boxes) {
    if (chats.has(paneId) || terminals.has(paneId) || screens.isOpen(paneId) || !canShowChat(paneId)) continue;
    // A question of Claude, such as the trust question at the start, needs the terminal. Chat opens after the answer.
    const status = statusIn(paneId);
    if (status === "unknown" || status === "blocked") continue;
    openChat(paneId, false);
    opened = true;
  }
  if (opened) syncFocus();
}

function openChat(paneId: string, focus = true): void {
  terminals.delete(paneId);
  screens.cancel(paneId); // the user or the watch chose Chat
  const view = createChatView({
    onTerminal: () => toTerminal(chat),
    onClose: () => closeClaude(chat),
    onAnswer: (answer, number, text) => void answerClaude(chat, answer, number, text),
    onResume: () => void requestResume(paneId),
    onOlder: () => void read(chat, "older"),
    onNewest: () => void read(chat, "newest"),
    onFind: async (query) => {
      const { lines, more } = await invoke<TranscriptChunk>("transcript_search", { sessionId: chat.sessionId, query });
      await read(chat, "follow"); // the newest match can be in a line that Chat did not read yet
      // Another read can run now, so some lines still wait. Find would take them for lines that Chat does not show.
      const known = chat.newer ? lines : lines.filter((line) => line.offset < (chat.end ?? 0));
      return { items: parseTranscript(known, false), more };
    },
    onFindPage: (offset) => {
      chat.page = offset;
      if (offset !== null) void read(chat, offset);
      else if (typeof chat.next === "number") chat.next = null; // the place is free for the read after a send
    },
    onSend: (text) => void sendMessage(paneId, text),
    onCloseGit: (key) => closeGit(chat, key),
    onFixGit: (key, text) => {
      addToQueue(paneId, text);
      closeGit(chat, key);
    },
    onSendNow: (id) => void sendQueued(paneId, id),
    onStop: () => void stopClaude(paneId),
    onEdit: (id) => {
      const text = queue.startEdit(paneId, id);
      if (text === null) return;
      view.startEdit(text);
      drawQueue(paneId);
    },
    onEndEdit: (text) => endEdit(paneId, text),
    onUnqueue: (id) => {
      if (queue.editingId(paneId) === id) view.endEdit();
      queue.remove(paneId, id);
      runQueues(); // the X of a failed message starts a stopped queue
      drawQueue(paneId);
    },
    loadImage: ({ offset, index }) => invoke<string>("transcript_image", { sessionId: chat.sessionId, offset, index }),
    loadImageFile: async (path) => toDataUrl(await invoke<ArrayBuffer>("chat_image_file", { root: chat.cwd ?? "", path })),
    savePastedImage: async (image) => {
      if (image.size > MAX_IMAGE) throw { code: "too_large" };
      const path = await invoke<string>("chat_save_pasted_image", await image.arrayBuffer());
      // The Chat closed during the save. The image goes to the new one, or to the draft.
      if (chats.get(paneId) !== chat && !chats.get(paneId)?.view.addFiles([path])) {
        drafts.set(paneId, `${drafts.get(paneId) ?? ""} ${fileMention(path)}`.trimStart());
      }
      return path;
    },
    onReveal: (path) => void revealFile(chat.cwd ?? "", path),
    onPickFiles: () => pickFiles(paneId),
    onModel: (id) => void changeClaude(paneId, "model", id),
    onEffort: (effort) => void changeClaude(paneId, "effort", effort),
    recentCommands: () => appState.settings.recentCommands,
    skills: () => skills.get(paneId) ?? [],
    loadSkills: () => {
      let scan = scans.get(paneId);
      if (!scan) {
        scan = invoke<Skill[]>("chat_slash_commands", { cwd: chat.cwd })
          .then((list) => {
            if (list) skills.set(paneId, list);
          })
          .catch(() => {})
          .finally(() => scans.delete(paneId));
        scans.set(paneId, scan);
      }
      return scan;
    },
    onCommandUsed: (name) => {
      appState.settings.recentCommands = withRecent(appState.settings.recentCommands, name);
      persistSettings();
    },
  });
  const chat: Chat = {
    paneId,
    view,
    visible: false,
    sessionId: null,
    clearing: false,
    cleared: false,
    cwd: null,
    listedSeq: undefined,
    listed: "waiting",
    lines: [],
    items: [],
    workingSince: null,
    live: null,
    git: null,
    gitKept: null,
    gitClosed: null,
    ticking: false,
    use: null,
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
    menu: null,
    reading: false,
    queued: false,
    next: null,
    page: null,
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
  view.setLocked(asking.has(paneId));
  place(chat);
  if (focus && chat.visible) view.focus();
  syncSwitches();
  timer ??= window.setInterval(tick, POLL_MS);
  if (suspendedIn(paneId)) checkSession(chat);
  else void listSessions();
}

function dropChat(chat: Chat): void {
  chats.delete(chat.paneId);
  appState.chatPanes.delete(chat.paneId);
  drafts.set(chat.paneId, chat.view.draft());
  queue.endEdit(chat.paneId, null);
  window.clearTimeout(chat.lateTimer);
  chat.view.dispose();
  syncLiveTimer();
  if (chats.size > 0) return;
  window.clearInterval(timer);
  timer = undefined;
}

/** The user chose the terminal. To answer a question there is not a choice: Chat comes back after the answer. */
function closeChat(chat: Chat): void {
  screens.cancel(chat.paneId); // the user chose, so no watch brings Chat back
  if (changing.has(chat.paneId) || statusIn(chat.paneId) !== "blocked") terminals.add(chat.paneId);
  dropChat(chat);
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

/** `pane.find` while the focused pane shows its Chat. */
export function findInChat(): void {
  const chat = chats.get(focusedPaneId() ?? "");
  if (!chat || isCovered() || document.querySelector(DIALOGS)) return;
  closeFindBar(); // an open terminal find bar would cover the bar of the Chat
  chat.view.openFind();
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
  for (const paneId of Array.from(terminals)) {
    if (hasPanes && !isOpenPane(paneId)) terminals.delete(paneId);
  }
  for (const paneId of Array.from(skills.keys())) {
    if (hasPanes && !isOpenPane(paneId)) skills.delete(paneId);
  }
  if (list) void listSessions();
  syncSwitches();
  openByDefault();
  if (dropped || (moved && chats.size > 0)) syncFocus();
}

function onBoxes(next: readonly PaneBox[]): void {
  boxes = next;
  let changed = false;
  for (const chat of chats.values()) {
    if (!place(chat)) continue;
    changed = true;
    if (chat.visible) readAgain(chat);
  }
  syncSwitches();
  if (changed) syncFocus();
  openByDefault();
}

/** Call it after `initSourceControl`, `initFiles` and `initKanban`: their capture-focus listeners must run first. */
export function initChat(): void {
  // Popovers, menus and modals give the terminal the focus when they close.
  keyboardCapture.addEventListener("focus", syncFocus);
  window.addEventListener("focus", () => {
    if (chats.size > 0) void listSessions();
  });
  // A hidden window stops the mark and the timer.
  document.addEventListener("visibilitychange", () => {
    for (const chat of chats.values()) {
      if (!document.hidden && chat.visible) readAgain(chat);
      else drawLive(chat);
    }
  });
  onPaneBoxes(onBoxes);
  subscribeSnapshot(onSnapshot);
}
