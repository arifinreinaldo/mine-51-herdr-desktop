---
name: build-mac
description: Build the Cowbell macOS app from gui/, check that the build is fresh, launch it, and report what was and was not verified. Use when asked to build, rebuild or install Cowbell on macOS.
---

Scope: `gui/` only (Tauri app `Cowbell`, id `dev.cowbell.app`). Run every command from `gui/`.

1. Freshness: `git fetch && git status -sb && git log -1 --format='%h %ci %s'`. Report new commits. Pull only if the user asks.
2. Build: `npx tauri build --bundles app` (about 2-5 min). Output: `target/release/bundle/macos/Cowbell.app`.
3. Check the build is new: `stat -f '%Sm' target/release/bundle/macos/Cowbell.app/Contents/MacOS/herdr-gui` must be later than the start of step 2. A zero exit code with an old timestamp is NOT a pass.
4. Compare with the installed app: `stat -f '%Sm' /Applications/Cowbell.app/Contents/MacOS/herdr-gui`. Say if it is older than HEAD.
5. Install only on the user's OK, because it overwrites `/Applications/Cowbell.app`: quit the app, `cp -R` the bundle over it, then `touch /Applications/Cowbell.app && killall Finder` if the icon changed.
6. Launch: `open <app>`, wait 3 s, then `osascript -e 'tell application "System Events" to count windows of process "herdr-gui"'` must print 1 or more. If System Events access is denied, use `screencapture -x <scratchpad>/cowbell.png` and read the image.

Final report, one line each: commit built, build time, window check result, and a list of what you did NOT verify. Candidates from the GUI test plan: Cmd+Q, double-Shift opens Find File, dock badge, native menu bar, ANSI colors on the active theme. Never write "done" without step 6.

Do not run the Windows build or edit files outside `gui/` from this skill.
