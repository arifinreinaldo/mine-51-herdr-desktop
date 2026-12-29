// The "/" menu over the message box of Chat. DOM only. A name or a description of a skill is
// untrusted, so it goes in with `textContent` only.

import { allCommands, menuGroups, waitsForClaude, type Command, type Skill } from "../chat/commands";

export interface SlashMenuOptions {
  input: HTMLTextAreaElement;
  /** The menu is a child of it, and does not leave it. */
  root: HTMLElement;
  /** The message box. The menu sits above it. */
  box: HTMLElement;
  /** False during an edit of a queued message. */
  allowed(): boolean;
  /** Claude works, so a command does not go now. */
  busy(): boolean;
  recent(): readonly string[];
  /** The last list of this pane. */
  skills(): readonly Skill[];
  /** Reads the list again. */
  load(): Promise<unknown>;
  run(command: Command): void;
}

const ROWS = 8;
const GAP_PX = 6;
const EDGE_PX = 8;
const TAGS: Partial<Record<Command["kind"], string>> = { menu: "Menu", terminal: "Opens Terminal" };

let lastId = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function createSlashMenu(options: SlashMenuOptions) {
  const { input, root, box } = options;
  const id = `chat-slash-${++lastId}`;
  const menu = el("div", "chat-slash");
  menu.id = id;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Commands and skills");
  menu.hidden = true;
  // The focus stays in the text box.
  menu.addEventListener("mousedown", (event) => event.preventDefault());
  root.append(menu);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", id);
  input.setAttribute("aria-expanded", "false");

  let rows: { command: Command; node: HTMLElement }[] = [];
  let marked = 0;
  /** The user moved the mark, so a new list keeps it. */
  let moved = false;
  /** The text at the last Esc. The menu stays closed until the text changes. */
  let dismissed: string | null = null;
  /** The text and the content at the last draw. */
  let query: string | null = null;
  let drawn = "";

  function wants(): boolean {
    const { value } = input;
    if (value !== dismissed) dismissed = null;
    return (
      dismissed === null &&
      /^\/\S*$/.test(value) &&
      input.selectionStart === input.selectionEnd &&
      input.selectionStart >= 1 &&
      document.activeElement === input &&
      !input.readOnly &&
      options.allowed()
    );
  }

  function close(): void {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.replaceChildren();
    rows = [];
    query = null;
    drawn = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function mark(index: number): void {
    rows[marked]?.node.setAttribute("aria-selected", "false");
    marked = index;
    const node = rows[marked]?.node;
    if (!node) return input.removeAttribute("aria-activedescendant");
    node.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", node.id);
  }

  /** Not `scrollIntoView`: it can scroll the Chat too. */
  function reveal(): void {
    const node = rows[marked]?.node;
    if (!node) return;
    if (marked === 0) menu.scrollTop = 0; // with the title of the group
    else if (node.offsetTop < menu.scrollTop) menu.scrollTop = node.offsetTop;
    else menu.scrollTop = Math.max(menu.scrollTop, node.offsetTop + node.offsetHeight - menu.clientHeight);
  }

  function nameOf(name: string, q: string): HTMLElement {
    const node = el("span", "chat-slash__name");
    const at = q === "" ? -1 : name.toLowerCase().indexOf(q.toLowerCase());
    if (at < 0) node.textContent = `/${name}`;
    else node.append(`/${name.slice(0, at)}`, el("mark", "", name.slice(at, at + q.length)), name.slice(at + q.length));
    return node;
  }

  /** At most `ROWS` rows, and inside the Chat. */
  function place(): void {
    const area = root.getBoundingClientRect();
    const at = box.getBoundingClientRect();
    const { scrollTop } = menu; // the measure of the height moves it
    Object.assign(menu.style, {
      left: `${at.left - area.left}px`,
      width: `${at.width}px`,
      bottom: `${area.bottom - at.top + GAP_PX}px`,
      maxHeight: "",
    });
    const space = at.top - area.top - GAP_PX - EDGE_PX;
    const last = rows[ROWS - 1]?.node;
    const full = rows.length > ROWS && last ? last.offsetTop + last.offsetHeight + GAP_PX : Infinity;
    menu.style.maxHeight = `${Math.max(0, Math.min(space, full))}px`;
    menu.scrollTop = scrollTop;
  }

  function draw(): void {
    const q = input.value.slice(1);
    const groups = menuGroups(q, allCommands(options.skills()), options.recent());
    const busy = options.busy();
    const sig = JSON.stringify([q, busy, groups]);
    if (sig === drawn) return place();
    drawn = sig;
    if (query !== q) moved = false;
    const kept = moved ? rows[marked]?.command.name : undefined;
    rows = [];
    const parts = groups.map((group) => {
      const node = el("div", "");
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", group.title);
      const title = el("div", "chat-slash__group", group.title);
      title.setAttribute("aria-hidden", "true");
      node.append(title);
      for (const command of group.commands) {
        const index = rows.length;
        const row = el("div", "chat-slash__row");
        row.id = `${id}-${index}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        row.append(nameOf(command.name, q), el("span", "chat-slash__text", command.description));
        row.title = command.description;
        const tag = busy && waitsForClaude(`/${command.name}`) ? "Wait until Claude finishes" : TAGS[command.kind];
        if (tag) row.append(el("span", "chat-slash__tag", tag));
        row.addEventListener("pointermove", () => {
          if (marked === index) return;
          moved = true;
          mark(index);
        });
        row.addEventListener("click", () => options.run(command));
        rows.push({ command, node: row });
        node.append(row);
      }
      return node;
    });
    menu.replaceChildren(...(parts.length > 0 ? parts : [el("div", "chat-slash__none", "No command found")]));
    query = q;
    const exact = rows.findIndex((r) => r.command.name.toLowerCase() === q.toLowerCase());
    const same = rows.findIndex((r) => r.command.name === kept);
    marked = 0;
    mark(same >= 0 ? same : Math.max(0, exact));
    place();
    reveal();
  }

  function refresh(): void {
    if (!wants()) return close();
    const opens = menu.hidden;
    menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    draw();
    if (opens) {
      void options.load().then(() => {
        if (!menu.hidden) draw();
      });
    }
  }

  for (const type of ["input", "keyup", "click", "focus"]) input.addEventListener(type, refresh);
  input.addEventListener("blur", close);

  return {
    refresh,
    /** The box or the Chat has another size. */
    resize(): void {
      if (!menu.hidden) place();
    },
    /** Marks the text of the box as closed, such as after a run. */
    dismiss(): void {
      dismissed = input.value;
      close();
    },
    /** True: the menu took the key. Call it only outside an IME input. */
    onKeydown(event: KeyboardEvent): boolean {
      if (menu.hidden || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
      const { key } = event;
      if (key === "Escape") {
        dismissed = input.value;
        close();
      } else if (rows.length === 0) {
        return false; // with no match, Enter sends the text
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        moved = true;
        mark((marked + (key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
        reveal();
      } else if (key === "Tab") {
        input.value = `/${rows[marked].command.name} `;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (key === "Enter") {
        if (!event.repeat) options.run(rows[marked].command);
      } else {
        return false;
      }
      event.preventDefault();
      event.stopPropagation(); // Esc must not reach anything that stops Claude
      return true;
    },
  };
}
