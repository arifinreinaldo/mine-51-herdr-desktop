// The model label of the Chat message box, and its menu. The caller types the change into Claude.

import { EFFORTS, hasEffort, modelGroups, type Effort, type ModelUse } from "../chat/model";
import { notifyOverlayClosed, openOverlay } from "./overlay";

export interface ModelLabelState {
  /** `null` hides the label. */
  use: ModelUse | null;
  /** Why Claude can't change now, or `null`. */
  blocked: string | null;
  /** A change has no answer yet. */
  changing: boolean;
}

export interface ModelLabelCallbacks {
  onModel(id: string): void;
  onEffort(effort: Effort): void;
  /** After the menu closes with the keyboard or a choice. */
  onClose(): void;
}

const EDGE_PX = 8;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function createModelLabel(callbacks: ModelLabelCallbacks) {
  let state: ModelLabelState = { use: null, blocked: null, changing: false };
  let close: ((back: boolean) => void) | null = null;
  let drawn = "";

  const button = el("button", "chat__model");
  button.type = "button";
  button.hidden = true;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => {
    if (close) close(true);
    else open();
  });

  function draw(): void {
    const { use, changing } = state;
    button.hidden = use === null;
    if (!use) return close?.(false);
    const level = EFFORTS.findIndex((e) => e.id === use.effort);
    const word = changing ? "Changing" : (EFFORTS[level]?.label ?? "");
    const parts: HTMLElement[] = [el("span", "chat__model-name", use.model || "Model")];
    if (level >= 0 && hasEffort(use.model)) {
      const bars = el("span", "chat__model-bars");
      bars.append(...EFFORTS.map((_, i) => el("i", i <= level ? "is-on" : "")));
      parts.push(bars);
    }
    if (word && (changing || hasEffort(use.model))) parts.push(el("span", "chat__model-effort", word));
    parts.push(el("i", "codicon codicon-chevron-down"));
    button.replaceChildren(...parts);
    button.disabled = changing;
    const effort = hasEffort(use.model) && level >= 0 ? `, effort ${EFFORTS[level].label}` : "";
    button.title = `Model${use.model && ` ${use.model}`}${effort}`;
    button.setAttribute("aria-label", `${button.title}. Change`);
  }

  /** `effort`: the focus goes to the effort levels. */
  function open(effort = false): void {
    const { use, blocked } = state;
    if (!use) return;
    const menu = el("div", "menu chat-models");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Model and effort");

    const choice = (className: string, label: string, checked: boolean, disabled: boolean, pick: () => void): HTMLButtonElement => {
      const item = el("button", className, label);
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(checked));
      item.disabled = disabled;
      item.addEventListener("click", () => {
        dispose(true);
        if (!checked) pick();
      });
      return item;
    };
    const model = ({ id, label }: { id: string; label: string }): HTMLButtonElement => {
      const item = choice("chat-models__item", label, label === use.model, blocked !== null, () => callbacks.onModel(id));
      if (label === use.model) item.prepend(el("i", "codicon codicon-check"));
      return item;
    };

    const { newest, older } = modelGroups();
    const olderItems = el("div", "chat-models__older");
    olderItems.append(...older.map(model));
    olderItems.hidden = !older.some((m) => m.label === use.model);
    const olderButton = el("button", "chat-models__item chat-models__more", "Older models");
    olderButton.type = "button";
    olderButton.setAttribute("role", "menuitem");
    olderButton.setAttribute("aria-expanded", String(!olderItems.hidden));
    olderButton.append(el("i", "codicon codicon-chevron-right"));
    olderButton.addEventListener("click", () => {
      olderItems.hidden = !olderItems.hidden;
      olderButton.setAttribute("aria-expanded", String(!olderItems.hidden));
      place();
    });

    const efforts = el("div", "chat-models__efforts");
    efforts.setAttribute("role", "group");
    efforts.setAttribute("aria-label", "Effort");
    const levels = hasEffort(use.model);
    efforts.append(
      ...EFFORTS.map(({ id, label }) =>
        choice("chat-models__effort", label, levels && id === use.effort, !levels || blocked !== null, () => callbacks.onEffort(id)),
      ),
    );
    const notes = blocked !== null ? [blocked] : ["Also the default for new sessions.", levels ? "Max: this session only." : `${use.model} has no effort levels.`];
    const note = el("div", "chat-models__note");
    note.append(...notes.map((text) => el("div", "", text)));
    note.classList.toggle("is-blocked", blocked !== null);

    menu.append(
      el("div", "chat-models__title", "Model"),
      ...newest.map(model),
      olderButton,
      olderItems,
      el("div", "chat-models__line"),
      el("div", "chat-models__title", "Effort"),
      efforts,
      note,
    );

    /** Above the label, and inside the window. */
    function place(): void {
      const at = button.getBoundingClientRect();
      menu.style.maxHeight = `${Math.max(120, at.top - 2 * EDGE_PX)}px`;
      const left = Math.min(at.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - EDGE_PX);
      menu.style.left = `${Math.max(EDGE_PX, left)}px`;
      menu.style.bottom = `${window.innerHeight - at.top + EDGE_PX}px`;
    }
    const outside = (event: Event): void => {
      if (!menu.contains(event.target as Node) && !button.contains(event.target as Node)) dispose(false);
    };
    const resize = (): void => dispose(false);
    const superseded = (): void => dispose(false);
    function dispose(back: boolean): void {
      if (close !== dispose) return;
      close = null;
      menu.remove();
      button.setAttribute("aria-expanded", "false");
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", resize);
      notifyOverlayClosed(superseded);
      if (back) callbacks.onClose();
    }
    menu.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (event.key === "Escape" || event.key === "Tab") dispose(true);
      else if (step) {
        const items = Array.from(menu.querySelectorAll("button")).filter((b) => !b.disabled && !b.closest("[hidden]"));
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(at + step + items.length) % items.length]?.focus();
      } else if (event.key !== "Enter" && event.key !== " ") return;
      if (event.key !== "Enter" && event.key !== " ") event.preventDefault();
      event.stopPropagation(); // no key of the menu goes to the terminal
    });

    openOverlay(superseded);
    close = dispose;
    document.body.append(menu);
    place();
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resize);
    const scope = effort ? efforts : menu;
    const first = scope.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ?? (effort ? efforts.querySelector<HTMLElement>("button:not(:disabled)") : null);
    (first ?? olderButton).focus({ preventScroll: true });
  }

  return {
    el: button,
    /** False: there is no label, or a change runs, so no menu opens. */
    open(effort: boolean): boolean {
      if (button.hidden || button.disabled) return false;
      close?.(false);
      open(effort);
      return true;
    },
    set(next: ModelLabelState): void {
      const key = JSON.stringify(next);
      if (key === drawn) return;
      drawn = key;
      state = next;
      draw();
      // The menu must not offer what is old now.
      if (close && state.use) {
        close(false);
        if (!state.changing) open();
      }
    },
    /** Closes the menu. */
    close: (): void => close?.(false),
  };
}
