// The Settings dialog (Cowbell ▸ Settings…). It reads `MenuBarContext` and calls the same handlers as the menus, so
// `appMenuBar.ts` stays the one owner of each option. Esc closes it (`openModal`).

import type { MenuBarContext } from "./menus";
import { openModal } from "./modal";

export function openSettingsModal(ctx: MenuBarContext): () => void {
  const close = openModal("Settings", (body) => {
    const heading = (text: string) => {
      const el = document.createElement("h3");
      el.className = "shortcuts-modal-group";
      el.textContent = text;
      body.appendChild(el);
    };
    const row = (tag: "label" | "div", text: string, ...controls: HTMLElement[]): HTMLElement => {
      const el = document.createElement(tag);
      el.className = "modal-shortcut-row settings-row";
      const name = document.createElement("span");
      name.textContent = text;
      el.append(name, ...controls);
      // An explicit tab index: without it WebKit skips selects, checkboxes and buttons when the macOS setting "Keyboard navigation" is off.
      for (const control of controls) if (!(control instanceof HTMLOutputElement)) control.tabIndex = 0;
      body.appendChild(el);
      return el;
    };
    const select = (text: string, options: readonly (readonly [string, string])[], current: string, onPick: (value: string) => void) => {
      const el = document.createElement("select");
      el.className = "db-select";
      for (const [value, label] of options) el.add(new Option(label, value, false, value === current));
      el.addEventListener("change", () => onPick(el.value));
      row("label", text, el);
    };
    const check = (text: string, checked: boolean, onToggle: () => void) => {
      const el = document.createElement("input");
      el.type = "checkbox";
      el.checked = checked;
      el.addEventListener("change", () => onToggle());
      row("label", text, el);
    };
    const button = (text: string, onClick: () => void, name?: string): HTMLButtonElement => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "btn";
      el.textContent = text;
      if (name) el.setAttribute("aria-label", name);
      el.addEventListener("click", onClick);
      return el;
    };

    heading("Appearance");
    select("Color theme", ctx.themes.map((t) => [t.id, t.label] as const), ctx.currentThemeId, (id) => ctx.onSelectTheme(id));
    const size = document.createElement("output");
    const zoom = (step: () => void) => () => {
      step();
      size.textContent = `${ctx.fontSize} px`;
    };
    size.textContent = `${ctx.fontSize} px`;
    const sizeRow = row(
      "div",
      "Font size",
      size,
      button("−", zoom(() => ctx.onZoomOut()), "Smaller font"),
      button("+", zoom(() => ctx.onZoomIn()), "Larger font"),
      button("Reset", zoom(() => ctx.onZoomReset()), "Reset font size"),
    );
    sizeRow.setAttribute("role", "group");
    sizeRow.setAttribute("aria-label", "Font size");

    heading("Agents");
    select(
      "Agent list order",
      [
        ["priority", "Priority"],
        ["server_order", "Server order"],
      ],
      ctx.agentSort,
      (mode) => ctx.onSetAgentSort(mode as MenuBarContext["agentSort"]),
    );
    check("Desktop notifications", ctx.desktopNotifications, () => ctx.onToggleDesktopNotifications());
    check("Alert when an agent needs you", ctx.blockedAlerts, () => ctx.onToggleBlockedAlerts());
    check("Sync tab name to the Claude app (types /rename into an idle Claude)", ctx.syncTabNameToClaude, () => ctx.onToggleSyncTabNameToClaude());

    heading("General");
    check("Start at login", ctx.autostartEnabled, () => ctx.onToggleAutostart());
    const config = button("Open herdr config…", () => {
      close();
      ctx.onOpenHerdrConfig();
    });
    config.classList.add("modal-copy-btn");
    config.tabIndex = 0;
    body.appendChild(config);
  });
  return close;
}
