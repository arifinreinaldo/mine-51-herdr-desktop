// @vitest-environment jsdom
//
// The sidebar polish (docs/sidebar-polish-spec.md). jsdom does no layout, so
// these tests hold the markup and the style rules that the layout needs.

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DARK_MODERN_COLORS } from "../../../src/themes/dark-modern";
import { renderSidebar, type SidebarCallbacks, type SidebarWorkspace } from "../../../src/ui/sidebar";

const css = readFileSync("src/style.css", "utf8");
/** The body of the first rule with exactly this selector. */
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

describe("sidebar polish", () => {
  it("the header says Workspaces in sentence case, with no chevron", () => {
    const page = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
    const header = page.querySelector("#sidebar > .sidebar-header")!;
    expect(header.querySelector(".sidebar-header__label")!.textContent).toBe("Workspaces");
    expect(header.querySelector(".sidebar-header__chevron")).toBeNull();
  });

  it("the branch and the counts are separate parts of one line", () => {
    const list = document.createElement("div");
    const workspace: SidebarWorkspace = {
      workspace_id: "w1",
      label: "one",
      focused: false,
      agent_status: "idle",
      branch: "feat/long",
      git_ahead_behind: [2, 1],
      worktree_key: null,
    };
    const callbacks = { onMoveWorkspace: vi.fn() } as unknown as SidebarCallbacks;
    renderSidebar(list, document.createElement("div"), [workspace], new Map(), {}, DARK_MODERN_COLORS, callbacks);
    const parts = Array.from(list.querySelector(".ws-meta")!.children).map((part) => [part.tagName, part.textContent]);
    expect(parts).toEqual([["I", ""], ["SPAN", "feat/long"], ["SPAN", "↑2 ↓1"]]);
    expect(rule(".ws .ws-meta > span")).toContain("text-overflow: ellipsis");
    expect(rule(".ws .ws-ahead-behind")).toContain("flex-shrink: 0");
  });

  it("selected is a neutral fill, not the blue selection", () => {
    expect(rule(".ws.is-selected")).toContain("var(--foreground) 12%");
    expect(css).not.toMatch(/\.ws[^{}]*\{[^}]*--list-activeSelection/);
    expect(css).not.toContain(".ws.is-blocked::before");
  });

  it("the fill is a 44px layer, without isolation", () => {
    expect(rule(".ws::before")).toContain("height: 44px");
    expect(rule(".ws")).not.toContain("isolation");
    expect(rule(".ws > *")).toContain("position: relative");
  });

  it("the strip keeps a 44px square: 55px less the margins, and no scrollbar", () => {
    expect(rule(".sidebar-strip .ws")).toContain("margin-inline: 6px 5px");
    expect(rule(".sidebar-strip #sidebar-list")).toContain("scrollbar-width: none");
    expect(rule(".sidebar-strip #sidebar-list::-webkit-scrollbar")).toContain("display: none");
  });

  it("reduced motion removes the fades", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.ws::before,\s*\.ws \.ws-close,[^}]*transition: none/);
  });
});
