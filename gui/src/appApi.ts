// Every Tauri `invoke` call goes through `invokeSafe`/`api` (finding #16
// extraction): a transient error notice on failure, never a thrown
// rejection the caller has to remember to catch.

import { invoke } from "@tauri-apps/api/core";
import { errorNoticesEl } from "./appDom";

const ERROR_NOTICE_DURATION_MS = 4000;

export function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return String(err);
}

/** Above the message box of the lowest Chat, with its queue and its request. */
function placeNotices(): void {
  const boxes = Array.from(document.querySelectorAll(".chat:not([hidden]) > .chat__composer:not([hidden])"));
  const lowest = boxes.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
  const parts = Array.from(lowest?.parentElement?.children ?? []).filter((el) =>
    el.matches(".chat__queue:not([hidden]), .chat__footer:not([hidden]), .chat__composer"),
  );
  const top = Math.min(...parts.map((el) => el.getBoundingClientRect().top));
  errorNoticesEl.style.bottom = lowest ? `${window.innerHeight - top + 8}px` : "";
}

function showNotice(message: string, className: string): void {
  placeNotices();
  const notice = document.createElement("div");
  notice.className = className;
  notice.textContent = message;
  errorNoticesEl.appendChild(notice);
  window.setTimeout(() => notice.remove(), ERROR_NOTICE_DURATION_MS);
}

export function showErrorNotice(message: string): void {
  showNotice(message, "error-notice");
}

/** Same stack and timing as the error notices, neutral colours. */
export function showInfoNotice(message: string): void {
  showNotice(message, "error-notice info-notice");
}

export function invokeSafe<T>(cmd: string, args?: Record<string, unknown>): Promise<T | undefined> {
  return invoke<T>(cmd, args).catch((err: unknown) => {
    showErrorNotice(errorMessage(err));
    return undefined;
  });
}

/** For a `Result<(), ApiError>` command, where the resolved success value
 * is `()` -- serialized as JSON `null`, which is *not* reliably
 * distinguishable from `invokeSafe`'s own `undefined` failure sentinel
 * across every IPC layer version. Resolves `true`/`false` from whether the
 * call actually rejected, never from its resolved value's shape. */
export async function invokeOk(cmd: string, args?: Record<string, unknown>): Promise<boolean> {
  try {
    await invoke(cmd, args);
    return true;
  } catch (err: unknown) {
    showErrorNotice(errorMessage(err));
    return false;
  }
}

export async function api<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T | undefined> {
  const result = await invokeSafe<unknown>("api", { method, params });
  return result as T | undefined;
}
