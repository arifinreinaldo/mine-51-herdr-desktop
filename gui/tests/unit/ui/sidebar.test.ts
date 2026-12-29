// @vitest-environment jsdom
//
// Finding #14 "workspace rename → inline editing in the sidebar row
// (reuse the tab inline-rename component ...) -- remove window.prompt
// entirely." These exercise the real DOM flow: open the row's context
// menu, select Rename…, and confirm an `<input>` replaces the label (no
// `window.prompt` call), Enter commits `onRenameWorkspace`, and Esc
// cancels -- plus finding #5's render guard for this same input.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerKeyboardCapture } from "../../../src/keyboard/focusCapture";
import { isRenderGuarded } from "../../../src/ui/renderGuard";
import {
  closeConfirmAgentLines,
  closeDetailText,
  focusSidebarRow,
  renderSidebar,
  sidebarAttention,
  sidebarRowTooltip,
  SIDEBAR_RENDER_GUARD_REGION,
  type SidebarCallbacks,
  type SidebarWorkspace,
  type WorkspaceAgentLine,
} from "../../../src/ui/sidebar";
import { DARK_MODERN_COLORS } from "../../../src/themes/dark-modern";

let listEl: HTMLDivElement;
let overlayRoot: HTMLDivElement;

function makeCallbacks(overrides: Partial<SidebarCallbacks> = {}): SidebarCallbacks {
  return {
    onFocusWorkspace: vi.fn(),
    onCloseWorkspace: vi.fn().mockResolvedValue({ groupCloseRequired: false }),
    onRenameWorkspace: vi.fn(),
    onChangeColor: vi.fn(),
    onOpenFolder: vi.fn(),
    onMoveWorkspace: vi.fn(),
    onToggleFiles: vi.fn(),
    filesElement: () => document.createElement("div"),
    ...overrides,
  };
}

describe("sidebar Open Folder menu item", () => {
  it("row context menu offers Open Folder and passes the workspace id", () => {
    const callbacks = makeCallbacks();
    render(callbacks);
    listEl.querySelector<HTMLElement>(".ws")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const item = Array.from(overlayRoot.querySelectorAll<HTMLElement>("[role=menuitem]")).find((el) => el.textContent?.includes("Open Folder"));
    expect(item).toBeTruthy();
    item!.click();
    expect(callbacks.onOpenFolder).toHaveBeenCalledWith("w1");
  });
});

function workspaces(): SidebarWorkspace[] {
  return [
    { workspace_id: "w1", label: "one", focused: true, agent_status: "idle", branch: null, git_ahead_behind: null, worktree_key: null },
  ];
}

function render(callbacks: SidebarCallbacks): void {
  renderSidebar(listEl, overlayRoot, workspaces(), new Map(), {}, DARK_MODERN_COLORS, callbacks);
}

beforeEach(() => {
  listEl = document.createElement("div");
  overlayRoot = document.createElement("div");
  document.body.append(listEl, overlayRoot);
});

afterEach(() => {
  document
    .querySelectorAll<HTMLElement>(".tab-rename-input")
    .forEach((input) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  document
    .querySelectorAll<HTMLElement>(".ws.is-dragging")
    .forEach((row) => row.dispatchEvent(new MouseEvent("pointercancel", { bubbles: true })));
  listEl.remove();
  overlayRoot.remove();
});

describe("focus on a row", () => {
  it("stays on its workspace after a rebuild", () => {
    render(makeCallbacks());
    listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!.focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    render(makeCallbacks());
    expect((document.activeElement as HTMLElement).dataset.workspaceId).toBe("w1");
    expect(focus).toHaveBeenCalledWith({ preventScroll: true }); // the list must not jump
    focus.mockRestore();
  });
});

describe("the icon of a row", () => {
  const rows = (...over: Partial<SidebarWorkspace>[]): HTMLElement[] => {
    const list = over.map((o, i) => ({ ...workspaces()[0], workspace_id: `w${i}`, ...o }));
    renderSidebar(listEl, overlayRoot, list, new Map(), { w0: 0 }, DARK_MODERN_COLORS, makeCallbacks());
    return Array.from(listEl.querySelectorAll<HTMLElement>(".ws"));
  };

  it("has a unique code, the workspace color and the status", () => {
    const icons = rows({ label: "Field App", agent_status: "working" }, { label: "Fast Api" }).map((r) => r.querySelector<HTMLElement>(".ws-icon")!);
    expect(icons.map((icon) => icon.textContent)).toEqual(["FA", "FS"]);
    expect(icons.map((icon) => icon.style.getPropertyValue("--ws-color") !== "")).toEqual([true, false]);
    expect(icons[0].querySelector(".status-dot--working")).not.toBeNull();
  });

  it("gives the text for the label beside the strip", () => {
    const list = rows(
      { agent_status: "working", branch: "main" },
      { agent_status: "blocked", branch: "main", attention: { kind: "blocked", ageLabel: "3m" } },
      { agent_status: "idle", branch: null },
    );
    expect(list.map((r) => r.dataset.tip)).toEqual(["working · main", "blocked · 3m · main", "no git"]);
  });
});

describe("sidebar inline workspace rename (finding #14)", () => {
  it("opening Rename… from the row's context menu replaces the label with an input, never window.prompt", () => {
    const promptSpy = vi.spyOn(window, "prompt");
    const callbacks = makeCallbacks();
    render(callbacks);
    const row = listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));

    const renameItem = overlayRoot.querySelector<HTMLElement>('[data-item-id="rename"]')!;
    renameItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(promptSpy).not.toHaveBeenCalled();
    const input = listEl.querySelector<HTMLInputElement>(".tab-rename-input");
    expect(input).not.toBeNull();
    expect(input!.value).toBe("one");
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(true);
    promptSpy.mockRestore();
  });

  it("Enter commits the new label via onRenameWorkspace(id, label) and releases the guard", () => {
    const callbacks = makeCallbacks();
    render(callbacks);
    const row = listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    overlayRoot.querySelector<HTMLElement>('[data-item-id="rename"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    const input = listEl.querySelector<HTMLInputElement>(".tab-rename-input")!;
    input.value = "renamed workspace";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(callbacks.onRenameWorkspace).toHaveBeenCalledWith("w1", "renamed workspace");
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
    expect(listEl.querySelector(".tab-rename-input")).toBeNull();
  });

  it("Esc cancels without committing", () => {
    const callbacks = makeCallbacks();
    render(callbacks);
    const row = listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    overlayRoot.querySelector<HTMLElement>('[data-item-id="rename"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    const input = listEl.querySelector<HTMLInputElement>(".tab-rename-input")!;
    input.value = "should not be committed";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

    expect(callbacks.onRenameWorkspace).not.toHaveBeenCalled();
    expect(listEl.querySelector(".ws-name")?.textContent).toBe("one");
  });
});

// Keyboard shortcuts feature: Ctrl+Shift+E ("focus sidebar") moves keyboard
// focus into the sidebar row list; ArrowUp/Down then rove `tabindex`
// between rows, Enter focuses the workspace and returns focus to the
// terminal capture, and Esc returns focus with no change.

function manyWorkspaces(focusedId: string | null = null): SidebarWorkspace[] {
  return ["w1", "w2", "w3"].map((id, i) => ({
    workspace_id: id,
    label: `ws-${i + 1}`,
    focused: id === focusedId,
    agent_status: "idle",
    branch: null,
    git_ahead_behind: null,
    worktree_key: null,
  }));
}

function renderMany(callbacks: SidebarCallbacks, focusedId: string | null = null): void {
  renderSidebar(listEl, overlayRoot, manyWorkspaces(focusedId), new Map(), {}, DARK_MODERN_COLORS, callbacks);
}

describe("sidebar keyboard navigation (Ctrl+Shift+E)", () => {
  let captureEl: HTMLTextAreaElement;

  beforeEach(() => {
    captureEl = document.createElement("textarea");
    document.body.appendChild(captureEl);
    registerKeyboardCapture(captureEl);
  });

  afterEach(() => {
    captureEl.remove();
  });

  it("focusSidebarRow focuses the selected row when one is selected", () => {
    const callbacks = makeCallbacks();
    renderMany(callbacks, "w2");
    focusSidebarRow(listEl);
    const row = listEl.querySelector<HTMLElement>('[data-workspace-id="w2"]')!;
    expect(document.activeElement).toBe(row);
    expect(row.tabIndex).toBe(0);
    expect(listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!.tabIndex).toBe(-1);
  });

  it("focusSidebarRow falls back to the first row when none is selected", () => {
    const callbacks = makeCallbacks();
    renderMany(callbacks, null);
    focusSidebarRow(listEl);
    expect(document.activeElement).toBe(listEl.querySelector('[data-workspace-id="w1"]'));
  });

  it("focusSidebarRow on an empty sidebar is a no-op", () => {
    expect(listEl.querySelectorAll(".ws")).toHaveLength(0);
    expect(() => focusSidebarRow(listEl)).not.toThrow();
  });

  it("ArrowDown/ArrowUp rove tabindex + focus between rows, wrapping at the ends", () => {
    const callbacks = makeCallbacks();
    renderMany(callbacks, "w1");
    focusSidebarRow(listEl);
    const [row1, row2, row3] = ["w1", "w2", "w3"].map(
      (id) => listEl.querySelector<HTMLElement>(`[data-workspace-id="${id}"]`)!,
    );

    row1.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(row2);
    expect(row1.tabIndex).toBe(-1);
    expect(row2.tabIndex).toBe(0);

    row2.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(row1);

    // Wraps: ArrowUp from the first row goes to the last.
    row1.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(row3);

    // Wraps: ArrowDown from the last row goes back to the first.
    row3.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(row1);
  });

  it("Enter focuses the workspace, then returns focus to the terminal capture", () => {
    const callbacks = makeCallbacks();
    renderMany(callbacks, "w1");
    focusSidebarRow(listEl);
    const row2 = listEl.querySelector<HTMLElement>('[data-workspace-id="w2"]')!;
    row2.tabIndex = 0;
    row2.focus();

    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    row2.dispatchEvent(enter);

    expect(enter.defaultPrevented).toBe(true); // else the terminal gets the Enter too
    expect(callbacks.onFocusWorkspace).toHaveBeenCalledWith("w2");
    expect(document.activeElement).toBe(captureEl);
  });

  it("Esc returns focus to the terminal capture without focusing any workspace", () => {
    const callbacks = makeCallbacks();
    renderMany(callbacks, "w1");
    focusSidebarRow(listEl);
    const row1 = listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!;

    row1.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

    expect(callbacks.onFocusWorkspace).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(captureEl);
  });
});

describe("sidebarRowTooltip (keyboard shortcuts feature, item 6)", () => {
  it("positions 1-8 get their own Ctrl+Shift+N hint", () => {
    expect(sidebarRowTooltip("one", 0, 10)).toBe("one (Ctrl+Shift+1)");
    expect(sidebarRowTooltip("eight", 7, 10)).toBe("eight (Ctrl+Shift+8)");
  });

  it("the last row always also mentions Ctrl+Shift+9, even within positions 1-8", () => {
    expect(sidebarRowTooltip("last-of-five", 4, 5)).toBe("last-of-five (Ctrl+Shift+5 / Ctrl+Shift+9)");
  });

  it("the last row beyond position 8 mentions only Ctrl+Shift+9", () => {
    expect(sidebarRowTooltip("last-of-twelve", 11, 12)).toBe("last-of-twelve (Ctrl+Shift+9)");
  });

  it("a row beyond position 8 that is not last gets the plain label", () => {
    expect(sidebarRowTooltip("ninth", 8, 12)).toBe("ninth");
  });

  it("renderSidebar wires the title attribute for every row", () => {
    const callbacks = makeCallbacks();
    renderMany(callbacks, "w1");
    expect(listEl.querySelector('[data-workspace-id="w1"]')?.getAttribute("title")).toBe(
      "ws-1 (Ctrl+Shift+1)",
    );
    expect(listEl.querySelector('[data-workspace-id="w3"]')?.getAttribute("title")).toBe(
      "ws-3 (Ctrl+Shift+3 / Ctrl+Shift+9)",
    );
  });

  it("appends the branch to the tooltip when given, even with no shortcut hint", () => {
    expect(sidebarRowTooltip("ninth", 8, 12, "main")).toBe("ninth — main");
  });

  it("omits the branch suffix when there is none", () => {
    expect(sidebarRowTooltip("one", 0, 10, null)).toBe("one (Ctrl+Shift+1)");
  });
});

// UX pass 1 spec §1 "[P0] Safe close-workspace confirm": "Fix the count
// text ... Handle the plural correctly."
describe("closeDetailText (UX pass 1 spec §1)", () => {
  it("says nothing is running with no agents", () => {
    expect(closeDetailText({ working: 0, blocked: 0 })).toBe("No agents running.");
  });

  it("singular/plural for a single category", () => {
    expect(closeDetailText({ working: 1, blocked: 0 })).toBe("Stops 1 working agent.");
    expect(closeDetailText({ working: 2, blocked: 0 })).toBe("Stops 2 working agents.");
    expect(closeDetailText({ working: 0, blocked: 1 })).toBe("Stops 1 blocked agent.");
    expect(closeDetailText({ working: 0, blocked: 3 })).toBe("Stops 3 blocked agents.");
  });

  it("both categories share one trailing noun -- the literal spec example", () => {
    expect(closeDetailText({ working: 2, blocked: 1 })).toBe("Stops 2 working and 1 blocked agent.");
  });

  it("both categories, trailing noun pluralised by the blocked count", () => {
    expect(closeDetailText({ working: 1, blocked: 2 })).toBe("Stops 1 working and 2 blocked agents.");
  });
});

// UX pass 1 spec §1 "Name what stops": "at most 5 lines, then 'and N more'."
describe("closeConfirmAgentLines (UX pass 1 spec §1)", () => {
  function agents(n: number): WorkspaceAgentLine[] {
    return Array.from({ length: n }, (_, i) => ({
      status: "working" as const,
      tabLabel: `tab-${i}`,
      agentName: "claude",
    }));
  }

  it("passes through unchanged with 5 or fewer agents, no overflow", () => {
    const result = closeConfirmAgentLines(agents(3));
    expect(result.lines).toHaveLength(3);
    expect(result.overflow).toBe(0);
  });

  it("exactly 5 agents: no overflow", () => {
    expect(closeConfirmAgentLines(agents(5)).overflow).toBe(0);
  });

  it("truncates to 5 lines and reports the overflow count", () => {
    const result = closeConfirmAgentLines(agents(8));
    expect(result.lines).toHaveLength(5);
    expect(result.overflow).toBe(3);
  });
});

// UX pass 1 spec §3 "Sidebar line 2 for attention states only".
describe("sidebarAttention (UX pass 1 spec §3)", () => {
  it("blocked outranks done and the branch", () => {
    expect(sidebarAttention(true, "12m", true, "3m")).toEqual({ kind: "blocked", ageLabel: "12m" });
  });

  it("done shows when there's no blocked agent and no working agent", () => {
    expect(sidebarAttention(false, "", true, "3m")).toEqual({ kind: "done", ageLabel: "3m" });
    expect(sidebarAttention(false, "", true, "3m", false)).toEqual({ kind: "done", ageLabel: "3m" });
  });

  it("falls back to the branch with neither", () => {
    expect(sidebarAttention(false, "", false, "")).toEqual({ kind: "branch" });
  });

  it("an unknown age renders as the bare status word (empty ageLabel), not '0m'", () => {
    expect(sidebarAttention(true, "", false, "")).toEqual({ kind: "blocked", ageLabel: "" });
  });

  // Finding #7: "done · age" shows only when the workspace has done agents
  // and NO blocked and NO working agents (spec's literal "only done
  // agents") -- a done agent alongside a still-working one falls back to
  // the branch instead, since the workspace isn't purely done yet.
  it("falls back to the branch when there's a done agent alongside a working one", () => {
    expect(sidebarAttention(false, "", true, "3m", true)).toEqual({ kind: "branch" });
  });

  it("blocked still wins even alongside both a done and a working agent", () => {
    expect(sidebarAttention(true, "12m", true, "3m", true)).toEqual({ kind: "blocked", ageLabel: "12m" });
  });
});

// UX pass 1 spec §3: the sidebar row's line 2 shows the attention state
// instead of the branch, with the branch still available as the tooltip.
describe("sidebar row line 2 (UX pass 1 spec §3)", () => {
  function workspaceWithAttention(attention: SidebarWorkspace["attention"]): SidebarWorkspace[] {
    return [
      {
        workspace_id: "w1",
        label: "one",
        focused: false,
        agent_status: "blocked",
        branch: "main",
        git_ahead_behind: null,
        worktree_key: null,
        attention,
      },
    ];
  }

  it("shows 'blocked · <age>' and the ws-meta--blocked class", () => {
    renderSidebar(listEl, overlayRoot, workspaceWithAttention({ kind: "blocked", ageLabel: "12m" }), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    const meta = listEl.querySelector(".ws-meta")!;
    expect(meta.textContent).toBe("blocked · 12m");
    expect(meta.classList.contains("ws-meta--blocked")).toBe(true);
  });

  it("shows the bare status word when the age is unknown", () => {
    renderSidebar(listEl, overlayRoot, workspaceWithAttention({ kind: "blocked", ageLabel: "" }), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    expect(listEl.querySelector(".ws-meta")?.textContent).toBe("blocked");
  });

  it("shows 'done · <age>' with the ws-meta--done class", () => {
    renderSidebar(listEl, overlayRoot, workspaceWithAttention({ kind: "done", ageLabel: "5m" }), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    const meta = listEl.querySelector(".ws-meta")!;
    expect(meta.textContent).toBe("done · 5m");
    expect(meta.classList.contains("ws-meta--done")).toBe(true);
  });

  it("falls back to the branch when attention is 'branch' (or omitted)", () => {
    renderSidebar(listEl, overlayRoot, workspaceWithAttention({ kind: "branch" }), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    expect(listEl.querySelector(".ws-meta")?.textContent).toBe("main");
    renderSidebar(listEl, overlayRoot, workspaceWithAttention(undefined), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    expect(listEl.querySelector(".ws-meta")?.textContent).toBe("main");
  });

  it("the branch is always the row tooltip, even while line 2 shows an attention state", () => {
    renderSidebar(listEl, overlayRoot, workspaceWithAttention({ kind: "blocked", ageLabel: "12m" }), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    expect(listEl.querySelector(".ws")?.getAttribute("title")).toContain("main");
  });
});

// UX pass 1 spec §1 "Name what stops": the close-workspace confirm lists
// which agents actually stop.
describe("close-workspace confirm agent list (UX pass 1 spec §1)", () => {
  function workspaceRow(): SidebarWorkspace[] {
    return [
      {
        workspace_id: "w1",
        label: "one",
        focused: false,
        agent_status: "blocked",
        branch: "main",
        git_ahead_behind: null,
        worktree_key: null,
      },
    ];
  }

  it("lists the workspace's working/blocked agents and the summary line", () => {
    const lines = new Map<string, WorkspaceAgentLine[]>([
      [
        "w1",
        [
          { status: "blocked", tabLabel: "review", agentName: "claude" },
          { status: "working", tabLabel: "build", agentName: "codex" },
        ],
      ],
    ]);
    renderSidebar(listEl, overlayRoot, workspaceRow(), lines, {}, DARK_MODERN_COLORS, makeCallbacks());
    listEl.querySelector<HTMLElement>(".ws-close")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(overlayRoot.querySelector(".confirm-popover__detail")?.textContent).toBe(
      "Stops 1 working and 1 blocked agent.",
    );
    const agentLines = overlayRoot.querySelectorAll(".confirm-popover__agent-line");
    expect(agentLines).toHaveLength(2);
    expect(agentLines[0].textContent).toContain("review · claude");
    expect(agentLines[1].textContent).toContain("build · codex");
  });

  it("says 'No agents running.' and shows no agent-list section with none", () => {
    renderSidebar(listEl, overlayRoot, workspaceRow(), new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    listEl.querySelector<HTMLElement>(".ws-close")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(overlayRoot.querySelector(".confirm-popover__detail")?.textContent).toBe("No agents running.");
    expect(overlayRoot.querySelector(".confirm-popover__agent-list")).toBeNull();
  });
});

describe("sidebar status dot (S9: no idle dots)", () => {
  it("an idle workspace row has no .status-dot and one .status-dot-slot", () => {
    render(makeCallbacks());
    const row = listEl.querySelector('[data-workspace-id="w1"]')!;
    expect(row.querySelector(".status-dot")).toBeNull();
    expect(row.querySelectorAll(".status-dot-slot")).toHaveLength(1);
  });

  it("a blocked row shows .status-dot--blocked", () => {
    const blocked: SidebarWorkspace[] = [{ ...workspaces()[0], agent_status: "blocked" }];
    renderSidebar(listEl, overlayRoot, blocked, new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    const row = listEl.querySelector('[data-workspace-id="w1"]')!;
    expect(row.querySelector(".status-dot--blocked")).not.toBeNull();
    expect(row.querySelector(".status-dot-slot")).toBeNull();
  });
});

/** Three 40px rows at y = 0, 40, 80 (midpoints 20, 60, 100). */
function renderThree(callbacks: SidebarCallbacks): void {
  const rows: SidebarWorkspace[] = ["w1", "w2", "w3"].map((id, i) => ({
    workspace_id: id,
    label: `ws ${i + 1}`,
    focused: i === 0,
    agent_status: "idle",
    branch: null,
    git_ahead_behind: null,
    worktree_key: null,
  }));
  renderSidebar(listEl, overlayRoot, rows, new Map(), {}, DARK_MODERN_COLORS, callbacks);
  listEl.querySelectorAll<HTMLElement>(".ws").forEach((el, i) => {
    el.getBoundingClientRect = () => ({ top: i * 40, height: 40 }) as DOMRect;
  });
}

function pointer(el: HTMLElement, type: string, clientY: number): void {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 }));
}

describe("sidebar drag to reorder workspaces", () => {
  it("dragging the last row above the first row drops it at the first position", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w3 = listEl.querySelector<HTMLElement>('[data-workspace-id="w3"]')!;
    pointer(w3, "pointerdown", 100);
    pointer(w3, "pointermove", 50);
    pointer(w3, "pointermove", -30); // above the list, over nothing
    expect(listEl.querySelector(".ws-drop-caret")).not.toBeNull();
    expect(listEl.firstElementChild?.classList.contains("ws-drop-caret")).toBe(true);
    pointer(w3, "pointerup", -30);
    expect(callbacks.onMoveWorkspace).toHaveBeenCalledWith("w3", 0);
    expect(listEl.querySelector(".ws-drop-caret")).toBeNull();
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
  });

  it("dragging the first row below the last row drops it at the end", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w1 = listEl.querySelector<HTMLElement>('[data-workspace-id="w1"]')!;
    pointer(w1, "pointerdown", 20);
    pointer(w1, "pointermove", 400);
    pointer(w1, "pointerup", 400);
    expect(callbacks.onMoveWorkspace).toHaveBeenCalledWith("w1", 3);
  });

  it("dropping a row back where it was moves nothing", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w2 = listEl.querySelector<HTMLElement>('[data-workspace-id="w2"]')!;
    pointer(w2, "pointerdown", 60);
    pointer(w2, "pointermove", 70);
    pointer(w2, "pointerup", 70);
    expect(callbacks.onMoveWorkspace).not.toHaveBeenCalled();
  });

  it("a plain click does not start a drag and still focuses the workspace", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w2 = listEl.querySelector<HTMLElement>('[data-workspace-id="w2"]')!;
    pointer(w2, "pointerdown", 60);
    pointer(w2, "pointermove", 61); // under the 4px threshold
    pointer(w2, "pointerup", 61);
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
    w2.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(callbacks.onFocusWorkspace).toHaveBeenCalledWith("w2");
    expect(callbacks.onMoveWorkspace).not.toHaveBeenCalled();
  });

  it("the click that follows a drag does not focus the workspace", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w3 = listEl.querySelector<HTMLElement>('[data-workspace-id="w3"]')!;
    pointer(w3, "pointerdown", 100);
    pointer(w3, "pointermove", 10);
    pointer(w3, "pointerup", 10);
    w3.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(callbacks.onFocusWorkspace).not.toHaveBeenCalled();
  });

  it("a press on the close button never starts a drag", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w2 = listEl.querySelector<HTMLElement>('[data-workspace-id="w2"]')!;
    const closeBtn = w2.querySelector<HTMLElement>(".ws-close")!;
    pointer(closeBtn, "pointerdown", 60);
    pointer(w2, "pointermove", 10);
    pointer(w2, "pointerup", 10);
    expect(callbacks.onMoveWorkspace).not.toHaveBeenCalled();
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
  });

  it("a cancelled drag (pointercancel) moves nothing and releases the guard", () => {
    const callbacks = makeCallbacks();
    renderThree(callbacks);
    const w3 = listEl.querySelector<HTMLElement>('[data-workspace-id="w3"]')!;
    pointer(w3, "pointerdown", 100);
    pointer(w3, "pointermove", 10);
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(true);
    pointer(w3, "pointercancel", 10);
    expect(callbacks.onMoveWorkspace).not.toHaveBeenCalled();
    expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
  });
});

describe("sidebar file tree under a row", () => {
  function renderExpanded(callbacks: SidebarCallbacks, expanded = true): void {
    const ws = workspaces().map((w) => ({ ...w, filesExpanded: expanded }));
    renderSidebar(listEl, overlayRoot, ws, new Map(), {}, DARK_MODERN_COLORS, callbacks);
  }

  it("the chevron toggles files and does not focus the workspace", () => {
    const callbacks = makeCallbacks();
    render(callbacks);
    listEl.querySelector<HTMLElement>(".ws-chevron")!.click();
    expect(callbacks.onToggleFiles).toHaveBeenCalledWith("w1");
    expect(callbacks.onFocusWorkspace).not.toHaveBeenCalled();
  });

  it("an expanded row ends with the files element; a collapsed row has none", () => {
    const files = document.createElement("div");
    renderExpanded(makeCallbacks({ filesElement: () => files }));
    const row = listEl.querySelector<HTMLElement>(".ws")!;
    expect(row.lastElementChild).toBe(files);
    expect(row.querySelector(".ws-chevron")!.getAttribute("aria-expanded")).toBe("true");
    expect(listEl.children[0]).toBe(row);
    renderExpanded(makeCallbacks({ filesElement: () => files }), false);
    expect(files.isConnected).toBe(false);
  });

  it("keeps the same files node across renders and restores focus inside it", () => {
    const files = document.createElement("div");
    const btn = document.createElement("button");
    files.appendChild(btn);
    const callbacks = makeCallbacks({ filesElement: () => files });
    renderExpanded(callbacks);
    btn.focus();
    expect(document.activeElement).toBe(btn);
    renderExpanded(callbacks);
    expect(btn.parentElement).toBe(files);
    expect(files.isConnected).toBe(true);
    expect(document.activeElement).toBe(btn);
  });

  it("click and keys inside the files element do not reach the row", () => {
    const files = document.createElement("div");
    const callbacks = makeCallbacks({ filesElement: () => files });
    renderExpanded(callbacks);
    files.click();
    for (const key of ["Enter", "ArrowDown"]) {
      files.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    }
    files.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(callbacks.onFocusWorkspace).not.toHaveBeenCalled();
    expect(overlayRoot.querySelector("[role=menuitem]")).toBeNull();
    expect(files.title).toBe("");
  });
});

describe("renderSidebar Claude mark", () => {
  it("shows the mark only on a workspace with a running Claude", () => {
    const listEl = document.createElement("div");
    const rows = workspaces().map((w, i) => ({ ...w, hasClaude: i === 0 }));
    renderSidebar(listEl, document.createElement("div"), rows, new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    const marked = Array.from(listEl.querySelectorAll(".ws")).map((row) => row.querySelector(".ws-name-row .ws-claude") !== null);
    expect(marked).toEqual(rows.map((w) => w.hasClaude));
  });

  it("is orange only while a Claude works", () => {
    const listEl = document.createElement("div");
    const rows = workspaces().map((w, i) => ({ ...w, hasClaude: true, claudeWorking: i === 0 }));
    renderSidebar(listEl, document.createElement("div"), rows, new Map(), {}, DARK_MODERN_COLORS, makeCallbacks());
    const marks = Array.from(listEl.querySelectorAll(".ws-claude"));
    expect(marks.map((m) => m.classList.contains("is-working"))).toEqual(rows.map((w) => w.claudeWorking));
    expect(marks.map((m) => m.getAttribute("aria-label"))).toEqual(rows.map((w) => (w.claudeWorking ? "Claude working" : "Claude")));
  });
});
