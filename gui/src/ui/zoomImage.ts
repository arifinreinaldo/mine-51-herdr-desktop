// An enlarged image that zooms with a pinch, Ctrl and the wheel, a double click, buttons and keys.
// It scrolls in its own box, so it never covers what is around it.

export const MAX_ZOOM = 8;
const CLICK_ZOOM = 2.5;
const STEP = 1.25;
/** One turn of a mouse wheel is far more than one event of a pinch. */
const MAX_WHEEL = 25;
const CANT_SHOW = "Can't show this image";

export function clampZoom(zoom: number): number {
  return Number.isFinite(zoom) ? Math.min(MAX_ZOOM, Math.max(1, zoom)) : 1;
}

/**
 * The scroll place on one axis after the image goes from `before` to `after` px, so that the image
 * point at `point` px of the box stays there. An image that is smaller than the box is centered.
 */
export function zoomScroll(box: number, before: number, after: number, scroll: number, point: number): number {
  const inset = (size: number): number => Math.max(0, (box - size) / 2);
  const part = before > 0 ? (scroll + point - inset(before)) / before : 0.5;
  return Math.min(Math.max(0, after - box), Math.max(0, inset(after) + part * after - point));
}

export interface ZoomImage {
  /** The box with the image. */
  stage: HTMLElement;
  /** Zoom out, the percentage and Zoom in. */
  tools: HTMLElement;
  /** For the keys `+`, `-` and `0`, on the element around both parts. */
  onKeydown(event: KeyboardEvent): void;
  /** Frees the image, also while it loads. */
  drop(): void;
}

/** WebKit only, so it is not in the DOM types. */
type GestureEvent = MouseEvent & { scale: number };

export function createZoomImage(name: string, load: () => Promise<string>): ZoomImage {
  const stage = document.createElement("div");
  stage.className = "chat-zoom";
  stage.tabIndex = 0;
  stage.setAttribute("role", "group");
  stage.setAttribute("aria-label", name);
  const image = document.createElement("img");
  image.alt = name;
  image.hidden = true;
  image.draggable = false;
  const note = document.createElement("p");
  note.className = "chat-zoom__note";
  note.textContent = `Loading ${name}`;
  stage.append(note, image);

  let dropped = false;
  load().then(
    (url) => {
      if (dropped) return;
      image.src = url;
      image.hidden = false;
      note.remove();
    },
    () => (note.textContent = CANT_SHOW),
  );

  let zoom = 1;
  /** The exact scroll place. The browser can round it, and a pinch has many steps. */
  let place = { x: 0, y: 0 };

  function zoomTo(value: number, clientX?: number, clientY?: number): void {
    const { naturalWidth, naturalHeight } = image;
    if (image.hidden || naturalWidth === 0) return;
    const next = clampZoom(value);
    const rect = stage.getBoundingClientRect();
    const fit = Math.min(1, rect.width / naturalWidth, rect.height / naturalHeight);
    const width = naturalWidth * fit;
    const height = naturalHeight * fit;
    const x = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const y = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    const exact = (now: number, wanted: number): number => (Math.abs(now - wanted) <= 1 ? wanted : now);
    place = {
      x: zoomScroll(rect.width, width * zoom, width * next, exact(stage.scrollLeft, place.x), x),
      y: zoomScroll(rect.height, height * zoom, height * next, exact(stage.scrollTop, place.y), y),
    };
    zoom = next;
    stage.classList.toggle("is-zoomed", zoom > 1);
    image.style.width = zoom > 1 ? `${width * zoom}px` : ""; // "fit" follows the size of the box
    stage.scrollLeft = place.x;
    stage.scrollTop = place.y;
    level.textContent = `${Math.round(zoom * 100)}%`;
  }

  const tool = (label: string, className: string, onClick: () => void): HTMLButtonElement => {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    node.title = label;
    node.setAttribute("aria-label", label);
    node.addEventListener("click", onClick);
    return node;
  };
  const iconTool = (label: string, icon: string, onClick: () => void): HTMLButtonElement => {
    const node = tool(label, "icon-btn", onClick);
    const glyph = document.createElement("i");
    glyph.className = `codicon codicon-${icon}`;
    node.append(glyph);
    return node;
  };
  const level = tool("Fit", "chat-zoom__level", () => zoomTo(1));
  level.removeAttribute("aria-label"); // the percentage is the name
  level.textContent = "100%";
  const tools = document.createElement("div");
  tools.className = "chat-zoom__tools";
  tools.append(
    iconTool("Zoom out", "zoom-out", () => zoomTo(zoom / STEP)),
    level,
    iconTool("Zoom in", "zoom-in", () => zoomTo(zoom * STEP)),
  );

  // WKWebView: the `scale` of a pinch counts from its start.
  let pinchStart = 1;
  stage.addEventListener("gesturestart", (event) => {
    event.preventDefault();
    pinchStart = zoom;
  });
  stage.addEventListener("gesturechange", (event) => {
    event.preventDefault();
    const { scale, clientX, clientY } = event as GestureEvent;
    zoomTo(pinchStart * scale, clientX, clientY);
  });
  stage.addEventListener("gestureend", (event) => event.preventDefault());
  // Chromium: a pinch is a wheel with Ctrl.
  stage.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return; // the box scrolls
      event.preventDefault();
      const delta = Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, event.deltaY));
      zoomTo(zoom * Math.exp(-delta / 100), event.clientX, event.clientY);
    },
    { passive: false },
  );
  stage.addEventListener("dblclick", (event) => zoomTo(zoom > 1 ? 1 : CLICK_ZOOM, event.clientX, event.clientY));

  image.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || zoom === 1) return;
    image.setPointerCapture(event.pointerId);
  });
  image.addEventListener("pointermove", (event) => {
    if (!image.hasPointerCapture(event.pointerId)) return;
    stage.scrollLeft -= event.movementX;
    stage.scrollTop -= event.movementY;
  });

  return {
    stage,
    tools,
    onKeydown(event) {
      if (event.ctrlKey || event.metaKey || event.altKey) return; // app shortcuts
      if (event.key === "+" || event.key === "=") zoomTo(zoom * STEP);
      else if (event.key === "-") zoomTo(zoom / STEP);
      else if (event.key === "0") zoomTo(1);
      else return;
      event.preventDefault();
    },
    drop() {
      dropped = true;
      image.removeAttribute("src");
    },
  };
}
