// @vitest-environment jsdom
//
// Finding #1 (BLOCKER): the parent menu's outside-mousedown check closed
// itself when the pointer landed inside its own open submenu/swatch grid
// (a sibling element under `root`, not a child of `menuEl`), and its
// capture-phase keydown handler (via `highlight()` -> `closeSubmenu()`)
// swallowed keys meant for that submenu. These tests exercise the fixed
// `openMenu` against a real (jsdom) DOM, since the bug is specifically
// about DOM containment and `document`-level listener ordering that a
// plain-object fake can't reproduce.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openMenu, type MenuItemSpec } from "../../../src/ui/menu";

let root: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  vi.useRealTimers();
  root.remove();
});

function dispatchKeydown(key: string): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

function dispatchMousedown(target: Element): void {
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
}

function dispatchClick(target: Element): void {
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function itemMenus(): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(".menu"));
}

describe("openMenu: submenu outside-click containment (finding #1)", () => {
  it("a mousedown inside the open submenu does not close the parent or the submenu", () => {
    const onSelect = vi.fn();
    const items: MenuItemSpec[] = [
      { id: "parent", label: "Parent", submenu: [{ id: "child", label: "Child", onSelect }] },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers(); // let the deferred outside-mousedown listener attach

    // Open the submenu via ArrowRight on the highlighted (first) item.
    dispatchKeydown("ArrowRight");
    expect(itemMenus()).toHaveLength(2);

    const childItemEl = itemMenus()[1].querySelector<HTMLElement>('[data-item-id="child"]')!;
    dispatchMousedown(childItemEl);

    // A mousedown alone must not have disposed anything.
    expect(itemMenus()).toHaveLength(2);
    expect(onSelect).not.toHaveBeenCalled();

    // The follow-up click selects the item and closes the submenu it lives
    // in, as normal (the parent's own close-on-select is a separate,
    // untouched concern, not part of this finding) -- proving the
    // mousedown didn't leave anything in a broken half-disposed state.
    dispatchClick(childItemEl);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(itemMenus()).toHaveLength(1);
  });

  it("a mousedown inside the open swatch grid does not close the parent menu", () => {
    const onPick = vi.fn();
    const items: MenuItemSpec[] = [
      {
        id: "change-color",
        label: "Change Color",
        swatchSubmenu: { colors: ["#111", "#222", "#333"], currentIndex: 0, onPick },
      },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();

    dispatchKeydown("Enter"); // activate the highlighted item -> opens the swatch grid
    const grid = root.querySelector<HTMLElement>(".color-swatch-grid");
    expect(grid).not.toBeNull();

    const swatch = grid!.querySelectorAll<HTMLElement>(".color-swatch")[1];
    dispatchMousedown(swatch);
    // Still open: the parent menu and the grid both survive a mousedown
    // inside the grid.
    expect(root.querySelector(".menu")).not.toBeNull();
    expect(root.querySelector(".color-swatch-grid")).not.toBeNull();

    dispatchClick(swatch);
    expect(onPick).toHaveBeenCalledWith(1);
    expect(root.querySelector(".menu")).toBeNull();
  });

  it("a genuine outside mousedown still closes the whole chain", () => {
    const items: MenuItemSpec[] = [{ id: "parent", label: "Parent", submenu: [{ id: "child", label: "Child" }] }];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("ArrowRight");
    expect(itemMenus()).toHaveLength(2);

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    dispatchMousedown(outside);
    expect(itemMenus()).toHaveLength(0);
    outside.remove();
  });
});

describe("openMenu: keyboard routing while a submenu is open (finding #1)", () => {
  it("ArrowDown navigates within the open submenu instead of being swallowed by the parent", () => {
    const items: MenuItemSpec[] = [
      {
        id: "parent",
        label: "Parent",
        submenu: [
          { id: "child-a", label: "A" },
          { id: "child-b", label: "B" },
        ],
      },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("ArrowRight");
    expect(itemMenus()).toHaveLength(2); // still open, submenu appeared

    const submenuEl = itemMenus()[1];
    const highlightedBefore = submenuEl.querySelector(".is-highlighted")?.getAttribute("data-item-id");
    expect(highlightedBefore).toBe("child-a");

    dispatchKeydown("ArrowDown");
    // The submenu must still be open (the bug: the parent's own ArrowDown
    // handler called `highlight()`, which called `closeSubmenu()`).
    expect(itemMenus()).toHaveLength(2);
    const highlightedAfter = itemMenus()[1].querySelector(".is-highlighted")?.getAttribute("data-item-id");
    expect(highlightedAfter).toBe("child-b");
  });

  it("Enter activates the highlighted item inside the open submenu", () => {
    const onSelect = vi.fn();
    const items: MenuItemSpec[] = [
      { id: "parent", label: "Parent", submenu: [{ id: "child", label: "Child", onSelect }] },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("ArrowRight");
    dispatchKeydown("Enter");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(itemMenus()).toHaveLength(1); // the submenu closed; the parent is untouched by this finding
  });

  it("Escape closes just the submenu, leaving the parent menu open", () => {
    const items: MenuItemSpec[] = [
      { id: "parent", label: "Parent", submenu: [{ id: "child", label: "Child" }] },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("ArrowRight");
    expect(itemMenus()).toHaveLength(2);

    dispatchKeydown("Escape");
    expect(itemMenus()).toHaveLength(1); // submenu gone, parent still open

    dispatchKeydown("Escape");
    expect(itemMenus()).toHaveLength(0); // now the parent closes too
  });

  it("ArrowLeft closes just a plain item submenu back to the parent", () => {
    const items: MenuItemSpec[] = [
      { id: "parent", label: "Parent", submenu: [{ id: "child", label: "Child" }] },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("ArrowRight");
    expect(itemMenus()).toHaveLength(2);
    dispatchKeydown("ArrowLeft");
    expect(itemMenus()).toHaveLength(1);
  });

  it("the swatch grid claims arrow keys for its own navigation instead of closing on ArrowLeft", () => {
    const onPick = vi.fn();
    const items: MenuItemSpec[] = [
      {
        id: "change-color",
        label: "Change Color",
        swatchSubmenu: { colors: ["#111", "#222", "#333", "#444", "#555", "#666"], currentIndex: 0, onPick },
      },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("Enter");
    const grid = root.querySelector<HTMLElement>(".color-swatch-grid")!;
    expect(grid).not.toBeNull();

    // Move right twice, then left once: net +1 from index 0 -> index 1.
    dispatchKeydown("ArrowRight");
    dispatchKeydown("ArrowRight");
    dispatchKeydown("ArrowLeft");
    // The grid must still be open (ArrowLeft navigated, it did not close).
    expect(root.querySelector(".color-swatch-grid")).not.toBeNull();

    dispatchKeydown("Enter");
    expect(onPick).toHaveBeenCalledWith(1);
  });

  it("Escape still closes just the swatch grid, back to the parent menu", () => {
    const items: MenuItemSpec[] = [
      {
        id: "change-color",
        label: "Change Color",
        swatchSubmenu: { colors: ["#111", "#222"], currentIndex: 0, onPick: vi.fn() },
      },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    vi.runAllTimers();
    dispatchKeydown("Enter");
    expect(root.querySelector(".color-swatch-grid")).not.toBeNull();

    dispatchKeydown("Escape");
    expect(root.querySelector(".color-swatch-grid")).toBeNull();
    expect(root.querySelector(".menu")).not.toBeNull(); // parent still open
  });
});

describe("openMenu: icon slot reservation (phase 1.5 gap #1)", () => {
  it("reserves the icon slot on every item when at least one item has an icon", () => {
    const items: MenuItemSpec[] = [
      { id: "with-icon", label: "Split Right", icon: "split-horizontal" },
      { id: "no-icon", label: "Rename…" },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    const itemEls = root.querySelectorAll<HTMLElement>(".menu-item");
    expect(itemEls).toHaveLength(2);
    for (const el of Array.from(itemEls)) {
      expect(el.classList.contains("menu-item--icon-slot")).toBe(true);
    }
  });

  it("reserves the icon slot on every item when at least one item has a checkmark", () => {
    // A checkmark shares the same left slot as an icon (Agents ▸ Sort:
    // Priority/Server order, View ▸ Toggle Sidebar), so it must reserve the
    // slot too, even with no `icon` field anywhere in the menu.
    const items: MenuItemSpec[] = [
      { id: "checked", label: "Sort: Priority", checked: true },
      { id: "unchecked", label: "Sort: Server order", checked: false },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    const itemEls = root.querySelectorAll<HTMLElement>(".menu-item");
    for (const el of Array.from(itemEls)) {
      expect(el.classList.contains("menu-item--icon-slot")).toBe(true);
    }
  });

  it("keeps the current (unreserved) alignment when no item in the menu has an icon or checkmark", () => {
    const items: MenuItemSpec[] = [
      { id: "a", label: "New Tab" },
      { id: "b", label: "Close Tab" },
    ];
    openMenu(root, { left: 0, top: 0 }, items);
    const itemEls = root.querySelectorAll<HTMLElement>(".menu-item");
    for (const el of Array.from(itemEls)) {
      expect(el.classList.contains("menu-item--icon-slot")).toBe(false);
    }
  });
});

describe("openMenu: arrow-key top-level menu switching (phase 1.5 gap #3)", () => {
  it("ArrowRight on an item with no submenu calls onSwitchTopLevel(1) instead of doing nothing", () => {
    const onSwitchTopLevel = vi.fn();
    const items: MenuItemSpec[] = [{ id: "a", label: "New Tab" }];
    openMenu(root, { left: 0, top: 0 }, items, { onSwitchTopLevel });
    dispatchKeydown("ArrowRight");
    expect(onSwitchTopLevel).toHaveBeenCalledWith(1);
  });

  it("ArrowLeft with no open submenu calls onSwitchTopLevel(-1)", () => {
    const onSwitchTopLevel = vi.fn();
    const items: MenuItemSpec[] = [{ id: "a", label: "New Tab" }];
    openMenu(root, { left: 0, top: 0 }, items, { onSwitchTopLevel });
    dispatchKeydown("ArrowLeft");
    expect(onSwitchTopLevel).toHaveBeenCalledWith(-1);
  });

  it("ArrowRight on an item with a submenu opens the submenu instead of calling onSwitchTopLevel (precedence)", () => {
    const onSwitchTopLevel = vi.fn();
    const items: MenuItemSpec[] = [
      { id: "parent", label: "Color Theme", submenu: [{ id: "child", label: "Dark Modern" }] },
    ];
    openMenu(root, { left: 0, top: 0 }, items, { onSwitchTopLevel });
    dispatchKeydown("ArrowRight");
    expect(onSwitchTopLevel).not.toHaveBeenCalled();
    expect(itemMenus()).toHaveLength(2); // the submenu opened
  });

  it("ArrowLeft while a submenu is open still just closes the submenu, not onSwitchTopLevel (existing behavior)", () => {
    const onSwitchTopLevel = vi.fn();
    const items: MenuItemSpec[] = [
      { id: "parent", label: "Color Theme", submenu: [{ id: "child", label: "Dark Modern" }] },
    ];
    openMenu(root, { left: 0, top: 0 }, items, { onSwitchTopLevel });
    dispatchKeydown("ArrowRight"); // open the submenu
    expect(itemMenus()).toHaveLength(2);

    dispatchKeydown("ArrowLeft");
    expect(onSwitchTopLevel).not.toHaveBeenCalled();
    expect(itemMenus()).toHaveLength(1); // submenu closed, parent still open
  });

  it("a menu without onSwitchTopLevel (a tab/sidebar context menu) does nothing on a plain Left/Right", () => {
    const items: MenuItemSpec[] = [{ id: "a", label: "Rename…" }];
    openMenu(root, { left: 0, top: 0 }, items);
    dispatchKeydown("ArrowRight");
    dispatchKeydown("ArrowLeft");
    expect(itemMenus()).toHaveLength(1); // still just the one menu, untouched
  });
});

describe("openMenu: ARIA roles and states", () => {
  it("marks checkable, disabled and submenu items for assistive tech", () => {
    const dispose = openMenu(root, { left: 0, top: 0 }, [
      { id: "on", label: "On", checked: true },
      { id: "off", label: "Off", checked: false },
      { id: "plain", label: "Plain" },
      { id: "nope", label: "Unavailable", disabled: true },
      { id: "more", label: "More", submenu: [{ id: "child", label: "Child" }] },
      { id: "color", label: "Color", swatchSubmenu: { colors: ["#111111"], currentIndex: 0, onPick: () => {} } },
    ]);
    const item = (id: string) => root.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
    expect(item("on").getAttribute("role")).toBe("menuitemcheckbox");
    expect(item("on").getAttribute("aria-checked")).toBe("true");
    expect(item("off").getAttribute("role")).toBe("menuitemcheckbox");
    expect(item("off").getAttribute("aria-checked")).toBe("false");
    expect(item("plain").getAttribute("role")).toBe("menuitem");
    expect(item("plain").hasAttribute("aria-checked")).toBe(false);
    expect(item("plain").hasAttribute("aria-disabled")).toBe(false);
    expect(item("nope").getAttribute("aria-disabled")).toBe("true");
    expect(item("more").getAttribute("aria-haspopup")).toBe("menu");
    expect(item("color").hasAttribute("aria-haspopup")).toBe(false);
    dispose();
  });
});

describe("openMenu: narrow window", () => {
  const items: MenuItemSpec[] = [{ id: "a", label: "A", onSelect: () => {} }];
  const leftOf = (left: number): string => {
    const close = openMenu(root, { left, top: 0 }, items);
    const { left: got } = itemMenus()[0].style;
    close();
    return got;
  };

  it("moves a menu left until it fits, and never past the left edge", () => {
    expect(leftOf(900)).toBe("900px"); // no layout: no change
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    Object.defineProperty(root, "clientWidth", { configurable: true, value: 480 });
    expect(leftOf(100)).toBe("100px");
    expect(leftOf(400)).toBe("272px");
    width.mockReturnValue(600);
    expect(leftOf(400)).toBe("8px");
    width.mockRestore();
  });
});
