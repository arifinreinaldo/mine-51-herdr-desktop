import { describe, expect, it } from "vitest";
import { splitShell } from "../../../src/chat/shellSplit";

const split = (script: string): string[] | undefined => splitShell(script)?.map((s) => `${s.nested ? "~" : ""}${s.words.join(" ")}${s.next && ` ${s.next}`}`);

describe("splitShell", () => {
  it.each([
    ["a && b || c | d; e & f", ["a &&", "b ||", "c |", "d ;", "e &", "f"]],
    ["a 2>&1 | tail -3\nb &>log;", ["a 2>&1 |", "tail -3 ;", "b &>log"]],
    ["echo 'a && b' \"c; d\" # e; f\ng", ["echo a && b c; d ;", "g"]],
    ["a \\\n  b\\ c &&\n d", ["a b c &&", "d"]],
    ["x=$(a; b) c", ["x=$( c"]],
    ["cat <<'E' > f && b\ngit push; it's\nE\nc", ["cat > f &&", "b ;", "c"]],
    ["if a; then\n b\nfi\nc", ["~if a ;", "~then ;", "~b ;", "fi ;", "c"]],
    ["add(){\n b\n}\nc", ["~add({ ;", "~b ;", "} ;", "c"]],
  ])("splits %j", (script, wanted) => {
    expect(split(script)).toEqual(wanted);
  });

  it("reads a heredoc in a quoted part, with a quote in its text", () => {
    expect(split(`git commit -m "$(cat <<'EOF'\nfix: don't (stop\n\nCo: a <b@c>\nEOF\n)" && git push`)).toEqual(["git commit -m  &&", "git push"]);
  });

  it.each(["a 'b", 'a "b', "a $(b", "cat <<E\nb", "a `b"])("says nothing about the open part in %j", (script) => {
    expect(splitShell(script)).toBeNull();
  });
});
