// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { showInfoNotice } from "../../src/appApi";
import { errorNoticesEl } from "../../src/appDom";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../src/appDom", () => ({ errorNoticesEl: document.createElement("div") }));

beforeEach(() => vi.useFakeTimers());

it("puts a notice above the message box of a visible Chat", () => {
  document.body.innerHTML = `<div class="chat">
    <div class="chat__queue" hidden data-top="300"></div>
    <div class="chat__footer" data-top="500"></div>
    <div class="chat__composer" data-top="600"></div>
  </div>`;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-top]"))) {
    el.getBoundingClientRect = () => ({ top: Number(el.dataset.top), bottom: 700 }) as DOMRect;
  }
  showInfoNotice("one");
  expect(errorNoticesEl.style.bottom).toBe(`${window.innerHeight - 500 + 8}px`);
  document.querySelector<HTMLElement>(".chat")!.hidden = true;
  showInfoNotice("two");
  expect(errorNoticesEl.style.bottom).toBe("");
});
