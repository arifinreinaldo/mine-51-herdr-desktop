// The label beside a row of the collapsed sidebar: name, status and branch.
// It lives in `#overlay-root`, because the sidebar clips its content.

const GAP = 10;

export interface SidebarTip {
  /** After a rebuild of the rows: shows the label for the same workspace again, or removes it. */
  refresh(): void;
  hide(): void;
}

export function wireSidebarTip(listEl: HTMLElement, overlayRoot: HTMLElement, isStrip: () => boolean): SidebarTip {
  let tip: HTMLElement | null = null;
  let row: HTMLElement | null = null;
  let title = "";

  function hide(): void {
    tip?.remove();
    if (row) row.title = title;
    tip = row = null;
  }

  function show(next: HTMLElement | null): void {
    if (next === row) return;
    hide();
    // A rename has its own box at this place.
    if (!next || !isStrip() || next.querySelector("input")) return;
    row = next;
    title = next.title;
    next.removeAttribute("title"); // else the system tooltip shows too
    tip = document.createElement("div");
    tip.className = "sidebar-tip";
    tip.setAttribute("aria-hidden", "true"); // the row has the same text, as its name and description
    const name = document.createElement("strong");
    name.textContent = next.querySelector(".ws-name")?.textContent ?? "";
    const line = document.createElement("span");
    line.textContent = next.dataset.tip ?? "";
    tip.append(name, line);
    const box = next.getBoundingClientRect();
    const root = overlayRoot.getBoundingClientRect();
    tip.style.left = `${box.right - root.left + GAP}px`;
    tip.style.top = `${box.top + box.height / 2 - root.top}px`;
    overlayRoot.append(tip);
  }

  const rowOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(".ws") : null;
  listEl.addEventListener("mouseover", (event) => {
    if (event.buttons === 0) show(rowOf(event.target)); // not during a drag
  });
  listEl.addEventListener("mouseleave", hide);
  listEl.addEventListener("focusin", (event) => {
    // Not the focus that a mouse press gives.
    if (event.target instanceof Element && event.target.matches(":focus-visible")) show(rowOf(event.target));
  });
  listEl.addEventListener("focusout", hide);
  listEl.addEventListener("scroll", hide);
  listEl.addEventListener("pointerdown", hide); // a press can start a drag
  listEl.addEventListener("contextmenu", hide);

  return {
    hide,
    refresh() {
      if (!row) return;
      const id = row.dataset.workspaceId;
      hide();
      show(Array.from(listEl.querySelectorAll<HTMLElement>(".ws")).find((r) => r.dataset.workspaceId === id) ?? null);
    },
  };
}
