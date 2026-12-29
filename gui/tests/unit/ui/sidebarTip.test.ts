// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { wireSidebarTip, type SidebarTip } from "../../../src/ui/sidebarTip";

let list: HTMLElement;
let overlay: HTMLElement;
let strip: boolean;
let tip: SidebarTip;

const NAME = "<b>one</b>";
function draw(): void {
  list.textContent = "";
  for (const id of ["w1", "w2"]) {
    const row = document.createElement("div");
    row.className = "ws";
    row.tabIndex = 0;
    row.title = `${id} title`;
    row.dataset.workspaceId = id;
    row.dataset.tip = "working · main";
    const name = document.createElement("span");
    name.className = "ws-name";
    name.textContent = id === "w1" ? NAME : "two";
    row.append(name);
    list.append(row);
  }
}
const row = (index: number): HTMLElement => list.children[index] as HTMLElement;
const over = (el: Element): boolean => el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
const texts = (): (string | null)[] => Array.from(overlay.children, (el) => el.textContent);

beforeEach(() => {
  document.body.textContent = "";
  list = document.createElement("div");
  overlay = document.createElement("div");
  document.body.append(list, overlay);
  strip = true;
  draw();
  tip = wireSidebarTip(list, overlay, () => strip);
});

describe("the label beside the strip", () => {
  it("shows one label as text, in place of the system tooltip", () => {
    over(row(0).firstElementChild!);
    expect(texts()).toEqual([`${NAME}working · main`]);
    expect(row(0).hasAttribute("title")).toBe(false);
    over(row(1));
    expect(texts()).toEqual(["twoworking · main"]);
    expect(row(0).title).toBe("w1 title");
    list.dispatchEvent(new MouseEvent("mouseleave"));
    expect(texts()).toEqual([]);
    expect(row(1).title).toBe("w2 title");
  });

  it("follows the keyboard focus", () => {
    row(1).focus();
    expect(texts()).toHaveLength(1);
    row(1).blur(); // Esc on a row gives the focus to the terminal
    expect(texts()).toEqual([]);
  });

  it("goes away on a scroll, a press and a context menu", () => {
    for (const type of ["scroll", "pointerdown", "contextmenu"]) {
      over(row(0));
      expect(texts()).toHaveLength(1);
      list.dispatchEvent(new Event(type));
      expect(texts()).toEqual([]);
    }
  });

  it("stays on its workspace after a rebuild, and goes when the workspace closed", () => {
    over(row(1));
    draw();
    tip.refresh();
    expect(texts()).toEqual(["twoworking · main"]);
    draw();
    row(1).remove();
    tip.refresh();
    expect(texts()).toEqual([]);
  });

  it("does not show during a drag or over a rename", () => {
    row(0).dispatchEvent(new MouseEvent("mouseover", { bubbles: true, buttons: 1 }));
    expect(texts()).toEqual([]);
    row(0).firstElementChild!.replaceWith(document.createElement("input"));
    over(row(0).firstElementChild!);
    expect(texts()).toEqual([]);
  });

  it("does not show in the open sidebar", () => {
    strip = false;
    over(row(0));
    expect(texts()).toEqual([]);
    expect(row(0).title).toBe("w1 title");
  });
});
