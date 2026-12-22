// The "agent done" sound: one second of a moo, then one second of a cowbell,
// so Cowbell is recognizable by ear. `public/done-sound.ogg` is cut from two
// free recordings: the moo is CC0 (Big Sound Bank, "cow moos 3") and the
// cowbell is public domain (Wikimedia Commons, Cowbell.ogg by Freddythehat).

const SOUND_URL = "/done-sound.ogg";
const MIN_GAP_MS = 1500;

let clip: HTMLAudioElement | null = null;
let lastPlayedMs = -Infinity;

/** Plays the done sound. A call within `MIN_GAP_MS` of the last one is dropped, so a burst of finished agents plays it once. */
export function playCowbell(nowMs: number = Date.now()): void {
  if (nowMs - lastPlayedMs < MIN_GAP_MS) return;
  try {
    clip ??= new Audio(SOUND_URL);
    clip.currentTime = 0;
    lastPlayedMs = nowMs;
    // `play()` rejects when the webview refuses audio; the visual notification still works.
    void clip.play().catch(() => {});
  } catch {
    // No `Audio` in this environment.
  }
}

/** Test hook: forgets the rate limit and the loaded clip. */
export function resetCowbellForTest(): void {
  clip = null;
  lastPlayedMs = -Infinity;
}
