// The card for a change of the model or of the effort in Chat. A change of just now plays once: the
// command box breaks into particles that gather into a symbol. Everything runs from one rAF loop
// that ends by itself, so there are no timers to clear.

import { EFFORTS } from "../chat/model";
import type { ChatItem } from "../chat/transcript";

type Setting = Extract<ChatItem, { note: "setting" }>;
type Shape = (t: number, i: number) => [number, number];
interface Look {
  color: string;
  tag: string;
  shape: Shape;
}

/** How old a change of a setting can be and still move. */
const SWITCH_NEW_MS = 10_000;
/** Seconds: the command box stays, then the loop ends. */
const LEAD = 0.9;
const END = 5;
/** The drawing units: the card is 112 high, and the symbol has a 152 wide box. */
const HEIGHT = 112;
const ART = 152;
const CX = 76;
const CY = 56;
const STILL_DOTS = 260;

const MODELS: Record<string, Look> = {
  Opus: {
    color: "#e8825a",
    tag: "The deep thinker",
    shape: (t, i) => {
      const k = i % 8, a = (k * Math.PI) / 4, r = (k % 2 ? 22 : 44) * ((i % 97) / 97);
      return [Math.cos(a + t * 0.3) * r, Math.sin(a + t * 0.3) * r];
    },
  },
  Sonnet: {
    color: "#4f9cf0",
    tag: "The all-rounder",
    shape: (t, i) => {
      const x = ((i % 120) / 120) * 88 - 44, s = (i % 3) - 1;
      return [x, Math.sin(x / 11 + t * 2.4 + s * 1.6) * 18 * Math.cos(x / 56)];
    },
  },
  Haiku: {
    color: "#63c995",
    tag: "Small and quick",
    shape: (t, i) => {
      const a = (i % 3) * 2.094 + t * 1.4, r = ((i % 53) / 53) * 11;
      return [Math.cos(a) * 30 + Math.cos(i) * r, Math.sin(a) * 30 + Math.sin(i) * r];
    },
  },
  Fable: {
    color: "#b08cf5",
    tag: "The storyteller",
    shape: (t, i) => {
      const u = i * 0.13 + t * 0.9, d = 1 + Math.sin(u) ** 2;
      return [(46 * Math.cos(u)) / d, (46 * Math.sin(u) * Math.cos(u)) / d];
    },
  },
};
const OTHER_MODEL: Look = {
  color: "#8fa3b8",
  tag: "Ready",
  shape: (t, i) => {
    const a = i * 0.7 + t * 0.6, r = i % 2 ? 34 : 18;
    return [Math.cos(a) * r, Math.sin(a) * r];
  },
};
const EFFORT: readonly (readonly [color: string, tag: string])[] = [
  ["#5fb0a8", "A light touch"],
  ["#4f9cf0", "Steady"],
  ["#8b7cf6", "Thinking harder"],
  ["#e8825a", "Deeper than high"],
  ["#f0506e", "Everything it has"],
];

const ease = (x: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
/** The time at which the last part of the effort ring is full. */
const fullAt = (level: number): number => 0.5 + 0.22 * level;

function el(className: string, text = ""): HTMLDivElement {
  const node = document.createElement("div");
  node.className = className;
  node.textContent = text;
  return node;
}

/** `null` where there is no canvas, as in jsdom. */
function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return typeof CanvasRenderingContext2D === "undefined" ? null : canvas.getContext("2d");
}

/** The place of dot `i` of the symbol at time `t`. */
function target(look: Look, level: number, t: number, i: number): [number, number] {
  if (level === 0) {
    const [x, y] = look.shape(t, i);
    return [CX + x, CY + y];
  }
  // A charge ring: one part for each step of the effort.
  const a = -Math.PI / 2 + (((i % level) + ((i % 89) / 89) * 0.82) * Math.PI * 2) / EFFORTS.length + Math.max(0, t - 1.4) * 0.5;
  const r = 36 + (i % 7) - 3;
  return [CX + Math.cos(a) * r, CY + Math.sin(a) * r];
}

function embers(g: CanvasRenderingContext2D, color: string, t: number): void {
  for (let i = 0; i < 26; i++) {
    const p = (t * 0.8 + i * 0.137) % 1;
    g.fillStyle = i % 2 ? "#ffb14a" : color;
    g.globalAlpha = 1 - p;
    g.fillRect(40 + ((i * 29) % 75) + Math.sin(t * 4 + i) * 4, 100 - p * 90, 2.5, 2.5);
  }
  g.globalAlpha = 1;
}

/** The last frame, in a canvas of the size of the symbol: it needs no layout and no later redraw. */
function drawStill(canvas: HTMLCanvasElement, look: Look, level: number, dots: number): void {
  const g = context(canvas);
  if (!g) return;
  const scale = (window.devicePixelRatio || 1) * 1.5;
  canvas.width = ART * scale;
  canvas.height = HEIGHT * scale;
  g.scale(scale, scale);
  g.fillStyle = look.color;
  for (let i = 0; i < dots; i++) {
    const [x, y] = target(look, level, END - LEAD, i);
    g.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin((END - LEAD) * 3 + i));
    g.fillRect(x, y, 1.8, 1.8);
  }
  g.globalAlpha = 1;
  if (level === EFFORTS.length) embers(g, look.color, END - LEAD);
}

/** The pixels of the typed command, as points. They become the particles. */
function pointsOf(body: HTMLElement, dx: number, dy: number): [number, number][] {
  const canvas = document.createElement("canvas");
  const g = context(canvas);
  if (!g) return [];
  const style = getComputedStyle(body);
  const font = `${style.fontSize} ${style.fontFamily}`;
  g.font = font;
  const width = (canvas.width = Math.ceil(g.measureText(body.textContent ?? "").width) || 1);
  const height = (canvas.height = Math.ceil(parseFloat(style.fontSize) * 1.7) || 24);
  g.font = font; // a new size resets the context
  g.fillStyle = "#fff";
  g.textBaseline = "middle";
  g.fillText(body.textContent ?? "", 0, height / 2);
  const data = g.getImageData(0, 0, width, height).data;
  const out: [number, number][] = [];
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) if (data[(y * width + x) * 4 + 3] > 120) out.push([x + dx, y + dy]);
  return out;
}

/** `head` is the "You" line of the box that the card starts as. */
export function createSwitchCard({ label, value, level, time }: Setting, head: HTMLElement): HTMLElement {
  const isModel = level === 0;
  const look: Look = isModel
    ? (MODELS[value.split(" ")[0]] ?? OTHER_MODEL)
    : { color: EFFORT[level - 1][0], tag: EFFORT[level - 1][1], shape: OTHER_MODEL.shape };
  const kicker = isModel ? "Model switched" : "Effort set";

  const node = el("switch-card");
  node.style.setProperty("--c", look.color);
  node.setAttribute("role", "img"); // one text for a screen reader, not one for each letter
  node.setAttribute("aria-label", `${kicker}: ${value}. ${look.tag}`);
  const canvas = document.createElement("canvas");
  canvas.className = "switch-card__art";
  canvas.setAttribute("aria-hidden", "true");
  const lit = el("switch-card__lit", isModel ? "" : `${level}/${EFFORTS.length}`);
  const name = el("switch-card__name", value);
  const words = el("switch-card__words");
  words.append(el("switch-card__kicker", kicker), name, el("switch-card__tag", look.tag));
  const parts = [canvas, lit, words];

  const isNew = Date.now() - Date.parse(time) < SWITCH_NEW_MS;
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const g = isNew && !still ? context(canvas) : null;
  if (!g) {
    node.append(...parts);
    drawStill(canvas, look, level, STILL_DOTS);
    return node;
  }

  const you = el("switch-card__you");
  const body = el("switch-card__command", `/${label.toLowerCase()} ${isModel ? `claude-${value.toLowerCase().replace(/[ .]/g, "-")}` : value.toLowerCase()}`);
  you.append(head, body);
  node.append(you);
  node.classList.add("is-live");

  let start = 0;
  let dots: { x: number; y: number; vx: number; vy: number }[] | null = null;
  let letters = false;
  let joined = false;
  let width = 0; // in drawing units
  let ink = "";

  /** The box becomes the card. `false`: the chat is hidden, so there is nothing to measure. */
  const morph = (): boolean => {
    if (node.clientWidth === 0) return false;
    const from = node.offsetHeight;
    const x = body.offsetLeft, y = body.offsetTop;
    const found = pointsOf(body, x, y);
    ink = getComputedStyle(node).color;
    node.classList.add("is-stage");
    node.replaceChildren(...parts);
    name.textContent = "";
    lit.textContent = "";
    const height = node.clientHeight || HEIGHT;
    const k = height / HEIGHT;
    const ratio = window.devicePixelRatio || 1;
    width = node.clientWidth / k;
    canvas.width = node.clientWidth * ratio;
    canvas.height = height * ratio;
    g.scale(k * ratio, k * ratio);
    node.animate?.([{ height: `${from}px` }, { height: `${node.offsetHeight}px` }], { duration: 500, easing: "cubic-bezier(.2,1.3,.4,1)" });
    dots = found.map(([px, py]) => ({ x: px / k, y: py / k, vx: (Math.random() - 0.5) * 130, vy: (Math.random() - 0.5) * 110 }));
    return true;
  };

  /** The letters drop in one by one. */
  const dropLetters = (): void => {
    for (const ch of value) {
      const letter = document.createElement("span");
      letter.textContent = ch === " " ? "\u00a0" : ch;
      name.append(letter);
      letter.animate?.([{ opacity: 0, transform: "translateY(-18px) rotate(-14deg) scale(1.6)" }, { opacity: 1, transform: "none" }], {
        duration: 320,
        delay: (name.childElementCount - 1) * 45,
        easing: "cubic-bezier(.2,1.5,.4,1)",
        fill: "backwards",
      });
    }
  };

  const finish = (): void => {
    node.classList.remove("is-live");
    node.classList.add("is-stage");
    name.textContent = value;
    lit.textContent = isModel ? "" : `${level}/${EFFORTS.length}`;
    node.replaceChildren(...parts);
    drawStill(canvas, look, level, dots?.length || STILL_DOTS);
  };

  const frame = (now: number): void => {
    if (!node.isConnected) return;
    start ||= now;
    const elapsed = (now - start) / 1000;
    if (elapsed >= END) return finish();
    const t = elapsed - LEAD;
    if (t < 0) return void requestAnimationFrame(frame);
    if (!dots && !morph()) return finish();

    g.clearRect(0, 0, width, HEIGHT);
    for (const [i, d] of dots!.entries()) {
      const burst = ease(t / 0.45);
      const gather = isModel ? ease((t - 0.35 - (i % 40) * 0.006) / 0.8) : ease((t - 0.4 - (i % level) * 0.22) / 0.6);
      const [tx, ty] = target(look, level, t, i);
      const bx = d.x + d.vx * burst, by = d.y + d.vy * burst * 0.7;
      g.fillStyle = gather > 0.6 ? look.color : ink;
      g.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin(t * 3 + i));
      g.fillRect(bx + (tx - bx) * gather, by + (ty - by) * gather, 1.8, 1.8);
    }
    g.globalAlpha = 1;

    if (!isModel) {
      lit.textContent = `${Math.min(level, Math.max(0, Math.floor((t - 0.5) / 0.22)))}/${EFFORTS.length}`;
      const k = (t - fullAt(level)) / 0.8;
      if (level >= 4 && k >= 0) {
        node.classList.add("is-shaking");
        if (k < 1) {
          for (const lag of [0, 0.15]) {
            if (k < lag) continue;
            g.strokeStyle = look.color;
            g.globalAlpha = 1 - k;
            g.lineWidth = 3;
            g.beginPath();
            g.arc(CX, CY, 36 + ease(k - lag) * width * 0.8, 0, Math.PI * 2);
            g.stroke();
          }
          g.globalAlpha = 1;
        }
        if (level === EFFORTS.length) embers(g, look.color, t);
      }
    }

    if (!letters && t >= 0.9) {
      letters = true;
      dropLetters();
    }
    // Gradient text needs one box, so the letters drop first and then join.
    if (letters && !joined && t >= 0.9 + value.length * 0.045 + 0.35) {
      joined = true;
      name.textContent = value;
      node.classList.add("is-joined");
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return node;
}
