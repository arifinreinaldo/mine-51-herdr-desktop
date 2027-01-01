// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createModelLabel, type ModelLabelState } from "../../src/ui/modelMenu";

const onModel = vi.fn();
const onEffort = vi.fn();
const onClose = vi.fn();
let label: ReturnType<typeof createModelLabel>;
const base: ModelLabelState = { use: { model: "Opus 5.6", effort: "medium" }, blocked: null, changing: false };
const menu = (): HTMLElement | null => document.querySelector(".chat-models");
const item = (text: string): HTMLButtonElement =>
  Array.from(menu()!.querySelectorAll("button")).find((b) => b.textContent === text) as HTMLButtonElement;
const press = (key: string): void => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

beforeEach(() => {
  vi.clearAllMocks();
  label = createModelLabel({ onModel, onEffort, onClose });
  document.body.append(label.el);
  label.set(base);
});
afterEach(() => {
  label.close();
  document.body.replaceChildren();
});

describe("label", () => {
  it("shows the model, the bars and the word", () => {
    expect(label.el.textContent).toBe("Opus 5.6Medium");
    expect(label.el.querySelectorAll(".is-on")).toHaveLength(2);
    expect(label.el.title).toBe("Model Opus 5.6, effort Medium");
  });

  it("hides without a model, and shows no effort that it does not know", () => {
    label.set({ ...base, use: { model: "Opus 5.6", effort: null } });
    expect(label.el.textContent).toBe("Opus 5.6");
    label.set({ ...base, use: { model: "Haiku 4.5", effort: "high" } });
    expect(label.el.textContent).toBe("Haiku 4.5");
    label.set({ ...base, use: null });
    expect(label.el.hidden).toBe(true);
  });

  it("keeps a label and its menu when the model is not known", () => {
    label.set({ ...base, use: { model: "", effort: null } });
    expect(label.el.hidden).toBe(false);
    expect(label.el.textContent).toBe("Model");
    expect(label.el.title).toBe("Model");
    label.el.click();
    expect(menu()!.querySelectorAll('[aria-checked="true"]')).toHaveLength(0);
    item("Sonnet 5.6").click();
    expect(onModel).toHaveBeenCalledExactlyOnceWith("claude-sonnet-5-6");
  });

  it("is off during a change", () => {
    label.set({ ...base, changing: true });
    expect(label.el.disabled).toBe(true);
    expect(label.el.textContent).toContain("Changing");
  });
});

describe("menu", () => {
  it("marks what Claude uses, and gives the choice", () => {
    label.el.click();
    expect(Array.from(menu()!.querySelectorAll('[aria-checked="true"]')).map((b) => b.textContent)).toEqual(["Opus 5.6", "Medium"]);
    item("Sonnet 5.6").click();
    expect(onModel).toHaveBeenCalledExactlyOnceWith("claude-sonnet-5-6");
    expect(menu()).toBeNull();
    expect(onClose).toHaveBeenCalled();
    label.el.click();
    item("XHigh").click();
    expect(onEffort).toHaveBeenCalledExactlyOnceWith("xhigh");
  });

  it("does nothing for the present choice", () => {
    label.el.click();
    item("Opus 5.6").click();
    expect(onModel).not.toHaveBeenCalled();
  });

  it("opens the older models in place", () => {
    label.el.click();
    const older = menu()!.querySelector<HTMLElement>(".chat-models__older")!;
    expect(older.hidden).toBe(true);
    item("Older models").click();
    expect(older.hidden).toBe(false);
    item("Opus 5.5").click();
    expect(onModel).toHaveBeenCalledWith("claude-opus-5-5");
  });

  it("offers nothing while Claude can't change, and says why", () => {
    label.set({ ...base, blocked: "Wait until Claude finishes." });
    label.el.click();
    expect(item("Sonnet 5.6").disabled && item("High").disabled).toBe(true);
    expect(menu()!.textContent).toContain("Wait until Claude finishes.");
    label.set(base); // Claude finishes, and the menu stays
    expect(item("Sonnet 5.6").disabled).toBe(false);
  });

  it("offers no effort for a model without levels", () => {
    label.set({ ...base, use: { model: "Haiku 4.5", effort: null } });
    label.el.click();
    expect(item("High").disabled).toBe(true);
    expect(item("Sonnet 5.6").disabled).toBe(false);
    expect(menu()!.textContent).toContain("Haiku 4.5 has no effort levels.");
  });

  it("works with the keyboard, and no key leaves it", () => {
    const leaked = vi.fn();
    document.body.addEventListener("keydown", leaked);
    label.el.click();
    expect(document.activeElement!.textContent).toBe("Opus 5.6");
    press("ArrowDown");
    expect(document.activeElement!.textContent).toBe("Sonnet 5.6");
    press("ArrowUp");
    press("ArrowUp");
    expect(document.activeElement!.textContent).toBe("Max");
    press("Escape");
    expect(menu()).toBeNull();
    expect(leaked).not.toHaveBeenCalled();
    document.body.removeEventListener("keydown", leaked);
  });

  it("closes on a click outside, a second click, and with the label", () => {
    label.el.click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu()).toBeNull();
    label.el.click();
    label.el.click();
    expect(menu()).toBeNull();
    label.el.click();
    label.close();
    expect(menu()).toBeNull();
  });
});
