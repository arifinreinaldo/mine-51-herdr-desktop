// Sidebar: workspace rows (spec phase1.5 §5 "Sidebar", §6a "Workspace
// colours"). No nested tabs, no agents section, no collapsible groups --
// one flat row per workspace.

import { focusKeyboardCapture, keyboardCaptureReturnTarget } from "../keyboard/focusCapture";
import { DIRECT_FOCUS_SLOT_COUNT, shortcutDisplay } from "../shortcuts";
import { DEFAULT_WORKSPACE_PALETTE, resolveWorkspacePaletteColor, type ThemeColors } from "../themes/tokens";
import { workspaceCodes } from "../workspace/codes";
import { LAST_FOCUS_SHORTCUT_DIGIT } from "../workspace/focusByIndex";
import { openConfirmPopover, type ConfirmPopoverAgentList } from "./confirmPopover";
import type { MenuItemSpec } from "./menu";
import { openMenu } from "./menu";
import { createSidebarDrag } from "./sidebarDrag";
import { createStatusDotOrSlot, statusWord } from "./statusDot";
import { startInlineRename } from "./tabs";

/** Finding #5/#14: the render-guard region a workspace inline rename
 * claims, reusing `tabs.ts`'s `startInlineRename` component but under its
 * own region -- a sidebar rename must not block the tab strip's
 * re-render, and vice versa. `main.ts` imports `isRenderGuarded` directly
 * from `./renderGuard` and uses this region name with it. */
export const SIDEBAR_RENDER_GUARD_REGION = "sidebar";

export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown";

/** UX pass 1 spec §3 "Sidebar line 2 for attention states only": a blocked
 * agent anywhere in the workspace outranks a done one, which outranks the
 * ordinary branch line. `ageLabel` is `""` when the age isn't known yet
 * (spec §2 "unknown age shows nothing, not '0m'") -- rendered as the bare
 * status word with no trailing age. */
export type SidebarAttention =
  | { kind: "blocked"; ageLabel: string }
  | { kind: "done"; ageLabel: string }
  | { kind: "branch" };

/** Finding #7: "done · age" shows *only* when the workspace has done agents
 * and no blocked and no working agents (spec's literal "only done
 * agents") -- a workspace with a done agent alongside a still-working one
 * shows the branch instead, not "done". A blocked agent still always wins
 * regardless of `hasWorking`. */
export function sidebarAttention(
  hasBlocked: boolean,
  blockedAgeLabel: string,
  hasDone: boolean,
  doneAgeLabel: string,
  hasWorking: boolean = false,
): SidebarAttention {
  if (hasBlocked) return { kind: "blocked", ageLabel: blockedAgeLabel };
  if (hasDone && !hasWorking) return { kind: "done", ageLabel: doneAgeLabel };
  return { kind: "branch" };
}

export interface SidebarWorkspace {
  workspace_id: string;
  label: string;
  focused: boolean;
  agent_status: AgentStatus;
  branch: string | null;
  git_ahead_behind: [number, number] | null;
  /** Present only for a workspace that is part of a linked-worktree group
   * (spec §5 "close_group"). */
  worktree_key: string | null;
  /** Optional so existing callers/fixtures that don't compute it keep
   * today's plain branch line (spec §3's default: "Otherwise it shows the
   * branch as today"). */
  attention?: SidebarAttention;
  /** The workspace's file tree is open under its row. */
  filesExpanded?: boolean;
  /** A tab of this workspace has a running Claude CLI, in any status. */
  hasClaude?: boolean;
  /** One of those Claudes works now. The mark is orange then, and gray if not. */
  claudeWorking?: boolean;
}

export interface WorkspaceAgentCounts {
  working: number;
  blocked: number;
}

/** One agent in a workspace, for the close-confirm's "Name what stops"
 * list (UX pass 1 spec §1) and for `closeDetailText`'s counts. Only
 * "working" or "blocked" agents belong in this list. */
export interface WorkspaceAgentLine {
  status: AgentStatus;
  tabLabel: string;
  agentName: string;
}

const CLOSE_CONFIRM_AGENT_LINE_LIMIT = 5;

/** Truncates the close-confirm's "Name what stops" list to at most 5 lines
 * (spec §1), reporting how many more agents exist beyond that. */
export function closeConfirmAgentLines(agents: readonly WorkspaceAgentLine[]): ConfirmPopoverAgentList {
  return {
    lines: agents.slice(0, CLOSE_CONFIRM_AGENT_LINE_LIMIT),
    overflow: Math.max(0, agents.length - CLOSE_CONFIRM_AGENT_LINE_LIMIT),
  };
}

export interface SidebarCallbacks {
  onFocusWorkspace(workspaceId: string): void;
  /** `closeGroup` is `true` only on the retry after a
   * `workspace_group_close_required` error (spec §5). */
  onCloseWorkspace(workspaceId: string, closeGroup: boolean): Promise<{ groupCloseRequired: boolean }>;
  /** Finding #14: `label` is the already-committed new name (the inline
   * rename UI, not a `window.prompt`, lives in this module now). */
  onRenameWorkspace(workspaceId: string, label: string): void;
  onChangeColor(workspaceId: string, index: number): void;
  /** Right-click "Open Folder": show the workspace's folder in the file manager. */
  onOpenFolder(workspaceId: string): void;
  /** A mouse drag dropped the row at caret slot `insertIndex` (0..=count,
   * "insert before the row now at that index"; the same meaning as
   * `workspace.move`'s `insert_index`). */
  onMoveWorkspace(workspaceId: string, insertIndex: number): void;
  /** The row chevron: show or hide the workspace's file tree. */
  onToggleFiles(workspaceId: string): void;
  /** The persistent element that holds the workspace's file tree. Created once per
   * workspace by the caller; each render re-appends it, so its DOM survives. */
  filesElement(workspaceId: string): HTMLElement;
}

function agentLinesFor(
  workspaceId: string,
  lines: ReadonlyMap<string, readonly WorkspaceAgentLine[]>,
): readonly WorkspaceAgentLine[] {
  return lines.get(workspaceId) ?? [];
}

function countsFromAgentLines(agents: readonly WorkspaceAgentLine[]): WorkspaceAgentCounts {
  return {
    working: agents.filter((a) => a.status === "working").length,
    blocked: agents.filter((a) => a.status === "blocked").length,
  };
}

function linkedWorktreeCount(workspace: SidebarWorkspace, all: readonly SidebarWorkspace[]): number {
  if (!workspace.worktree_key) return 0;
  return all.filter((w) => w.worktree_key === workspace.worktree_key && w.workspace_id !== workspace.workspace_id)
    .length;
}

async function handleCloseConfirmed(
  workspace: SidebarWorkspace,
  callbacks: SidebarCallbacks,
  overlayRoot: HTMLElement,
  rowEl: HTMLElement,
  all: readonly SidebarWorkspace[],
): Promise<void> {
  const result = await callbacks.onCloseWorkspace(workspace.workspace_id, false);
  if (!result.groupCloseRequired) return;
  const count = linkedWorktreeCount(workspace, all);
  const suffix = count > 0 ? `Also close ${count} linked worktree workspaces?` : "Also close the linked worktree workspaces?";
  openConfirmPopover(overlayRoot, rowEl, {
    titlePrefix: suffix,
    titleName: "",
    detail: "",
    confirmLabel: "Close",
    onConfirm: () => {
      void callbacks.onCloseWorkspace(workspace.workspace_id, true);
    },
  });
}

const isolated = new WeakSet<HTMLElement>();

/** Row handlers (focus, Enter/Esc/arrows, context menu, drag) must not see events from inside the tree. */
function isolateFilesElement(el: HTMLElement): HTMLElement {
  if (isolated.has(el)) return el;
  isolated.add(el);
  el.title = ""; // an empty title stops the row tooltip showing over the tree
  for (const type of ["click", "dblclick", "contextmenu", "keydown", "pointerdown"]) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }
  return el;
}

/** A starburst: codicons has no Claude glyph. */
function createClaudeMark(working: boolean): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", working ? "ws-claude is-working" : "ws-claude");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", working ? "Claude working" : "Claude");
  const rays = document.createElementNS(ns, "path");
  rays.setAttribute("d", "M8 1v14M1 8h14M3 3l10 10M13 3L3 13");
  svg.appendChild(rays);
  return svg;
}

function renderRow(
  workspace: SidebarWorkspace,
  codeText: string,
  all: readonly SidebarWorkspace[],
  overlayRoot: HTMLElement,
  colorIndex: number | undefined,
  theme: ThemeColors,
  callbacks: SidebarCallbacks,
  agentLines: readonly WorkspaceAgentLine[],
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ws";
  row.setAttribute("role", "option");
  row.tabIndex = 0;
  row.dataset.workspaceId = workspace.workspace_id;
  if (workspace.focused) row.classList.add("is-selected");
  if (workspace.agent_status === "blocked") row.classList.add("is-blocked");
  row.setAttribute("aria-selected", String(workspace.focused));

  const expanded = workspace.filesExpanded === true;
  const chevron = document.createElement("span");
  chevron.className = "ws-chevron";
  chevron.setAttribute("role", "button");
  chevron.setAttribute("aria-expanded", String(expanded));
  chevron.setAttribute("aria-label", expanded ? "Hide files" : "Show files");
  chevron.tabIndex = -1;
  const chevronIcon = document.createElement("i");
  chevronIcon.className = `codicon codicon-chevron-${expanded ? "down" : "right"}`;
  chevron.appendChild(chevronIcon);
  row.appendChild(chevron);
  // The press must not start a drag-reorder (sidebarDrag listens on the row).
  chevron.addEventListener("pointerdown", (event) => event.stopPropagation());
  chevron.addEventListener("click", (event) => {
    event.stopPropagation();
    callbacks.onToggleFiles(workspace.workspace_id);
  });

  // The strip shows only this icon (`.sidebar-strip` in `style.css`).
  const icon = document.createElement("span");
  icon.className = "ws-icon";
  if (colorIndex !== undefined) icon.style.setProperty("--ws-color", resolveWorkspacePaletteColor(colorIndex, theme));
  const code = document.createElement("span");
  code.setAttribute("aria-hidden", "true");
  code.textContent = codeText;
  icon.append(code, createStatusDotOrSlot(workspace.agent_status));
  row.appendChild(icon);

  const nameRow = document.createElement("div");
  nameRow.className = "ws-name-row";
  const name = document.createElement("span");
  name.className = "ws-name";
  name.textContent = workspace.label;
  nameRow.appendChild(name);
  if (workspace.hasClaude) nameRow.appendChild(createClaudeMark(workspace.claudeWorking === true));
  row.appendChild(nameRow);

  const meta = document.createElement("div");
  meta.className = "ws-meta";
  const attention = workspace.attention ?? { kind: "branch" as const };
  if (attention.kind !== "branch") {
    // UX pass 1 spec §3: line 2 shows the attention state instead of the
    // branch while any agent needs it; the branch stays available as the
    // row's tooltip (below) regardless.
    meta.classList.add(`ws-meta--${attention.kind}`);
    const text = document.createElement("span");
    text.textContent = attention.ageLabel ? `${attention.kind} · ${attention.ageLabel}` : attention.kind;
    meta.appendChild(text);
  } else if (workspace.branch) {
    const branchIcon = document.createElement("i");
    branchIcon.className = "codicon codicon-git-branch";
    meta.appendChild(branchIcon);
    const branchLabel = document.createElement("span");
    branchLabel.textContent = workspace.branch;
    meta.appendChild(branchLabel);
    const [ahead, behind] = workspace.git_ahead_behind ?? [0, 0];
    if (ahead > 0 || behind > 0) {
      const ab = document.createElement("span");
      ab.className = "ws-ahead-behind";
      ab.textContent = `${ahead > 0 ? `↑${ahead} ` : ""}${behind > 0 ? `↓${behind}` : ""}`.trim();
      meta.appendChild(ab);
    }
  } else {
    const folderIcon = document.createElement("i");
    folderIcon.className = "codicon codicon-folder";
    meta.appendChild(folderIcon);
    const noGit = document.createElement("span");
    noGit.textContent = "no git";
    meta.appendChild(noGit);
  }
  // The label beside the strip (`sidebarTip.ts`).
  const quiet = workspace.agent_status === "idle" || workspace.agent_status === "unknown";
  const state = attention.kind !== "branch" ? (meta.textContent ?? "") : quiet ? "" : statusWord(workspace.agent_status);
  row.dataset.tip = [state, workspace.branch ?? "no git"].filter(Boolean).join(" · ");
  row.setAttribute("aria-description", row.dataset.tip);
  row.appendChild(meta);

  const closeBtn = document.createElement("span");
  closeBtn.className = "ws-close";
  closeBtn.setAttribute("role", "button");
  closeBtn.setAttribute("aria-label", `Close ${workspace.label}`);
  closeBtn.tabIndex = -1;
  const closeIcon = document.createElement("i");
  closeIcon.className = "codicon codicon-close";
  closeBtn.appendChild(closeIcon);
  row.appendChild(closeBtn);
  if (expanded) row.appendChild(isolateFilesElement(callbacks.filesElement(workspace.workspace_id)));

  row.addEventListener("click", (event) => {
    if (closeBtn.contains(event.target as Node)) return;
    callbacks.onFocusWorkspace(workspace.workspace_id);
    // Finding #3: a sidebar row click, like a tab click, returns keyboard
    // focus to the terminal capture instead of leaving it on the row.
    focusKeyboardCapture();
  });

  closeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openWorkspaceCloseConfirm(workspace, all, overlayRoot, row, callbacks, agentLines);
  });

  const openContextMenu = (x: number, y: number) => {
    const rootRect = overlayRoot.getBoundingClientRect();
    const items: MenuItemSpec[] = [
      {
        id: "rename",
        label: "Rename…",
        // Finding #14: inline editing in the row, reusing the tab
        // inline-rename component -- never `window.prompt`.
        onSelect: () =>
          startInlineRename(
            name,
            { id: workspace.workspace_id, label: workspace.label },
            { onRename: callbacks.onRenameWorkspace },
            SIDEBAR_RENDER_GUARD_REGION,
          ),
      },
      {
        id: "change-color",
        label: "Change Color",
        swatchSubmenu: {
          colors: Array.from({ length: DEFAULT_WORKSPACE_PALETTE.length }, (_, i) => resolveWorkspacePaletteColor(i, theme)),
          currentIndex: colorIndex ?? -1,
          onPick: (index) => callbacks.onChangeColor(workspace.workspace_id, index),
        },
      },
      {
        id: "open-folder",
        label: "Open Folder",
        separatorBefore: true,
        onSelect: () => callbacks.onOpenFolder(workspace.workspace_id),
      },
      {
        id: "close",
        label: "Close Workspace…",
        separatorBefore: true,
        onSelect: () => openWorkspaceCloseConfirm(workspace, all, overlayRoot, row, callbacks, agentLines),
      },
    ];
    openMenu(overlayRoot, { left: x - rootRect.left, top: y - rootRect.top }, items, {
      returnFocusTo: keyboardCaptureReturnTarget(),
    });
  };

  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openContextMenu(event.clientX, event.clientY);
  });
  row.addEventListener("keydown", (event) => {
    if (event.key === "F10" && event.shiftKey) {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      openContextMenu(rect.left, rect.bottom);
    } else if (event.key === "Enter") {
      event.preventDefault(); // the focus moves to the terminal now, and the Enter must not go there
      // Keyboard shortcuts feature (Ctrl+Shift+E "focus sidebar"): Enter
      // on a row focuses that workspace, then returns keyboard focus to
      // the terminal capture -- the row keeps only a roving `tabindex`,
      // not lasting keyboard focus, once its job is done.
      callbacks.onFocusWorkspace(workspace.workspace_id);
      focusKeyboardCapture();
    } else if (event.key === "Delete") {
      // Keyboard path to the same confirm the close button opens.
      event.preventDefault();
      openWorkspaceCloseConfirm(workspace, all, overlayRoot, row, callbacks, agentLines);
    } else if (event.key === "Escape") {
      // Esc backs out of sidebar keyboard navigation with no change.
      event.preventDefault();
      focusKeyboardCapture();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveSidebarRovingFocus(row, event.key === "ArrowDown" ? 1 : -1);
    }
  });

  return row;
}

/** Roving `tabindex` between sidebar rows (Ctrl+Shift+E's ArrowUp/Down):
 * only one row is ever `tabindex="0"` at a time. Reads siblings from the
 * DOM at the moment of the keypress rather than a captured array, since
 * `row` is the one durable reference each row's own keydown closure has. */
function moveSidebarRovingFocus(row: HTMLElement, direction: 1 | -1): void {
  const rows = Array.from(row.parentElement?.children ?? []) as HTMLElement[];
  const currentIndex = rows.indexOf(row);
  if (currentIndex === -1 || rows.length === 0) return;
  const nextIndex = ((currentIndex + direction) % rows.length + rows.length) % rows.length;
  const next = rows[nextIndex];
  row.tabIndex = -1;
  next.tabIndex = 0;
  next.focus();
}

/** Ctrl+Shift+E ("focus sidebar", keyboard shortcuts feature): moves
 * keyboard focus onto the selected workspace's row, or the first row when
 * none is selected. A no-op with an empty sidebar. Sets up the roving
 * `tabindex` (only the focused row keeps `0`) that
 * `moveSidebarRovingFocus` then maintains on ArrowUp/Down. */
export function focusSidebarRow(listEl: HTMLElement): void {
  const rows = Array.from(listEl.querySelectorAll<HTMLElement>(".ws"));
  if (rows.length === 0) return;
  const target = rows.find((row) => row.classList.contains("is-selected")) ?? rows[0];
  for (const row of rows) row.tabIndex = row === target ? 0 : -1;
  target.focus();
}

function openWorkspaceCloseConfirm(
  workspace: SidebarWorkspace,
  all: readonly SidebarWorkspace[],
  overlayRoot: HTMLElement,
  rowEl: HTMLElement,
  callbacks: SidebarCallbacks,
  agentLines: readonly WorkspaceAgentLine[],
): void {
  openConfirmPopover(overlayRoot, rowEl, {
    titlePrefix: "Close ",
    titleName: workspace.label,
    titleSuffix: "?",
    detail: closeDetailText(countsFromAgentLines(agentLines)),
    // UX pass 1 spec §1 "Name what stops".
    agentLines: closeConfirmAgentLines(agentLines),
    confirmLabel: "Close",
    onConfirm: () => {
      void handleCloseConfirmed(workspace, callbacks, overlayRoot, rowEl, all);
    },
  });
}

function pluralAgents(n: number): string {
  return n === 1 ? "agent" : "agents";
}

/** UX pass 1 spec §1 "[P0]": handles the plural correctly and says what
 * the destructive action actually does, e.g. "Stops 2 working and 1
 * blocked agent." (both categories share one trailing noun, pluralised by
 * whichever count is named last) or "Stops 3 blocked agents." (a single
 * category). "No agents running." with neither. */
export function closeDetailText(counts: WorkspaceAgentCounts): string {
  const { working, blocked } = counts;
  if (working === 0 && blocked === 0) return "No agents running.";
  if (working > 0 && blocked > 0) {
    return `Stops ${working} working and ${blocked} blocked ${pluralAgents(blocked)}.`;
  }
  if (working > 0) return `Stops ${working} working ${pluralAgents(working)}.`;
  return `Stops ${blocked} blocked ${pluralAgents(blocked)}.`;
}

/** Keyboard shortcuts feature, item 6: `"<label> (Ctrl+Shift+N)"` for a row
 * at `index` (0-based, sidebar order) among `total` rows -- N for index <
 * `DIRECT_FOCUS_SLOT_COUNT` (1-8), and the last row (whatever its index)
 * also always mentions Ctrl+Shift+9. Plain `label` when neither applies.
 * `branch`, when given, is always appended (UX pass 1 spec §3: "The branch
 * is always available as the row tooltip"), even when line 2 is currently
 * showing an attention state instead of the branch. */
export function sidebarRowTooltip(label: string, index: number, total: number, branch: string | null = null): string {
  const hints: string[] = [];
  if (index < DIRECT_FOCUS_SLOT_COUNT) hints.push(shortcutDisplay(`workspace.focusByIndex.${index + 1}`) ?? "");
  if (index === total - 1) hints.push(shortcutDisplay(`workspace.focusByIndex.${LAST_FOCUS_SHORTCUT_DIGIT}`) ?? "");
  const base = hints.length > 0 ? `${label} (${hints.join(" / ")})` : label;
  return branch ? `${base} — ${branch}` : base;
}

export function renderSidebar(
  listEl: HTMLElement,
  overlayRoot: HTMLElement,
  workspaces: readonly SidebarWorkspace[],
  agentLines: ReadonlyMap<string, readonly WorkspaceAgentLine[]>,
  colorAssignment: Readonly<Record<string, number>>,
  theme: ThemeColors,
  callbacks: SidebarCallbacks,
): void {
  // Detaching blurs: put focus back on a node that survives (the files tree) after the rebuild.
  const focused = document.activeElement;
  const focusedRowId = focused instanceof HTMLElement && focused.parentElement === listEl ? focused.dataset.workspaceId : undefined;
  listEl.textContent = "";
  const attachDrag = createSidebarDrag(listEl, SIDEBAR_RENDER_GUARD_REGION, callbacks.onMoveWorkspace);
  const codes = workspaceCodes(workspaces.map((w) => w.label));
  workspaces.forEach((workspace, index) => {
    const lines = agentLinesFor(workspace.workspace_id, agentLines);
    const row = renderRow(workspace, codes[index], workspaces, overlayRoot, colorAssignment[workspace.workspace_id], theme, callbacks, lines);
    row.title = sidebarRowTooltip(workspace.label, index, workspaces.length, workspace.branch);
    attachDrag(row, index, workspace.workspace_id);
    listEl.appendChild(row);
  });
  if (focused instanceof HTMLElement && focused.isConnected && listEl.contains(focused) && document.activeElement !== focused) {
    focused.focus();
  }
  if (focusedRowId === undefined) return;
  const again = Array.from(listEl.children).find((row) => (row as HTMLElement).dataset.workspaceId === focusedRowId);
  if (again) (again as HTMLElement).focus({ preventScroll: true }); // the user can have scrolled away from it
  else focusKeyboardCapture(); // its workspace closed
}
