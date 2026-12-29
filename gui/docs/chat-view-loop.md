# Loop prompt: Cowbell Chat view

Run this in a fresh Claude Code session on Opus, in the repo root, on branch `feat/kanban`.

```text
/loop Read gui/docs/chat-view-loop.md and follow it. Build Phases 2 and 3 of gui/docs/chat-view-spec.md in Cowbell (gui/). Phase 1 is already built: do not redo it.

START
- Read gui/CLAUDE.md, gui/llm_wiki/map.md, and the header plus the current step of the spec. Do not load the whole spec each pass.
- Keep progress in gui/docs/chat-view-progress.md: one line per step with its status, the verify command and the result. Read it first on every pass. It is the memory of this loop.
- If the spec still has no "Amended after review" line in its header, stop and tell me. The corrected plan is not in yet.

EACH PASS
1. Take the next open step in order. Do one step per pass.
2. Do the work yourself on Opus. Write the test first when the step has logic.
3. Run the step's verify command. Then run these at the same time: cargo fmt --check; cargo clippy --workspace -- -D warnings followed by cargo test --workspace; npx tsc --noEmit; npx vitest run.
4. Compare with the baseline: all green, 1360 page tests, 527 Rust tests plus the 2 from Phase 1. A lower count needs a reason in the progress file.
5. Record the result. If the spec is wrong, write what is wrong and the smallest correction in the progress file, apply it, and continue. If the correction changes what the user sees, stop and ask.

FINAL CHECK, after the last step is green
- Start one read-only reviewer with the Agent tool: subagent_type pipeline-reviewer, model fable. Give it the spec path, the progress file and the full git diff. Ask it to look for: typing that goes nowhere or reaches the hidden terminal, unsafe handling of transcript text or file paths, memory that is not released, layout that breaks at 480, 600, 840 and 1500 px, missing states, and tests that cannot fail.
- Verify each finding in the code. Fix the real ones, run all checks again, and send the fixes back to the same reviewer. At most 3 review rounds.

DONE when all of these are true
- every step of Phases 2 and 3 is marked done with evidence
- all checks in step 3 pass on the final code
- Fable reports no open blocking finding
- npx tauri build --bundles app succeeds and the app file is newer than the build start (do not install it)
Then stop the loop and report: what was built, the check output, the review result, and the manual checks I must do in the real app.

STOP EARLY and report if
- the same failure repeats 3 times
- 20 passes or 4 hours are used
- a step needs a new dependency, a change to ../src (the herdr core), the wire format or the CSP

DO NOT
- install, quit, restart or resize Cowbell, or stop, restart or send input to the herdr server: I have live sessions there. Do not run npm run install:mac.
- commit, push, switch branch or stash.
- touch .claude/, gui/docs/macos-polish-spec.md, or files the spec does not list.
- copy text from my real Claude transcripts into code, tests, fixtures or notes. Use made-up samples.
- raise permissions or work around a denied action.
```
