import { describe, expect, it } from "vitest";
import { canMention, fileMention, fileName, joinDraft, mentionParts, shortMentions, splitDraft, withoutSent } from "../../../src/chat/mentions";

const paths = (text: string): string[] => mentionParts(text).flatMap(({ path }) => path ?? []);

describe("mentionParts", () => {
  it("finds the paths", () => {
    const cases: [string, string[]][] = [
      ["see @src/a.ts now", ["src/a.ts"]],
      ['@"/a/My (1) [x].jpg" and @"C:\\My Files\\b.md"', ["/a/My (1) [x].jpg", "C:\\My Files\\b.md"]],
      ["@“/a/b c.txt” or @\"/a/d e.txt”", ["/a/b c.txt", "/a/d e.txt"]],
      ["@C:\\x\\y.md @~/n.txt @./z @src/", ["C:\\x\\y.md", "~/n.txt", "./z", "src/"]],
      ["Read (@src/a.ts), @src/b.ts. Or @src/c.ts?!", ["src/a.ts", "src/b.ts", "src/c.ts"]],
      ["line\n@/a/x@2x.png", ["/a/x@2x.png"]],
      ["me@site.com/x a@b.com @kim @\"no path\" @ @/", ["/"]],
      ["https://site.com/@kim/x", []],
      ['@"/a/open', []],
    ];
    for (const [text, want] of cases) {
      expect(paths(text), text).toEqual(want);
      expect(mentionParts(text).map((part) => part.text).join(""), text).toBe(text);
    }
  });

  it("reads a long run of marks fast", () => {
    const start = performance.now();
    for (const text of [`@${".".repeat(200_000)}x/`, '@"'.repeat(100_000), "@/.".repeat(80_000), `@/${"!".repeat(200_000)}`]) mentionParts(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("shows names", () => {
    expect(shortMentions('fix @"/a/red box.png", @src/ and @kim')).toBe("fix red box.png, src and @kim");
    expect(["/a/b.txt", "C:\\x\\y.md", "src/", "/"].map(fileName)).toEqual(["b.txt", "y.md", "src", "/"]);
  });
});

describe("a draft", () => {
  it("becomes text and files, and the same draft again", () => {
    const cases: [string, string, string[]][] = [
      ["", "", []],
      ["  \n", "  \n", []],
      ["hello @kim", "hello @kim", []],
      ["@/a/b.txt", "", ["/a/b.txt"]],
      ["see @src/x.ts first @/a/b.txt @\"/a/c d.txt\"", "see @src/x.ts first", ["/a/b.txt", "/a/c d.txt"]],
      ["see\n@/a/b.txt", "see\n", ["/a/b.txt"]],
      ["see @/a/b.txt.", "see @/a/b.txt.", []],
      ["see (@/a/b.txt", "see (@/a/b.txt", []],
    ];
    for (const [draft, text, files] of cases) {
      expect(splitDraft(draft), draft).toEqual({ quote: null, text, files });
      expect(joinDraft({ quote: null, text, files }), draft).toBe(draft);
    }
  });

  it("keeps each path that can be a mention", () => {
    const files = ["/a/b-1.txt", "/a/red box.png", "C:\\x\\y.md", "/a/dot.", "/a/é (1),.png", "/a/x@2x.png", "/a/@/b"];
    expect(files.every(canMention)).toBe(true);
    expect(files.slice(0, 4).map(fileMention)).toEqual(["@/a/b-1.txt", '@"/a/red box.png"', "@C:\\x\\y.md", '@"/a/dot."']);
    expect(splitDraft(joinDraft({ quote: null, text: "x", files }))).toEqual({ quote: null, text: "x", files });
    expect(['/a/"q".txt', "/a/“q”.txt", "/a/x\ny"].some(canMention)).toBe(false);
  });

  it("loses only what was sent", () => {
    const cases: [string, string, string][] = [
      ["hello", "hello", ""],
      ["hello and more", "hello", " and more"],
      ["other", "hello", "other"],
      ["see @/a/b", "see @/a/b", ""],
      ["see more @/a/b", "see @/a/b", " more"],
      ["see @/a/b @/a/c", "see @/a/b", " @/a/c"],
      ["see", "see @/a/b", ""],
      ["see @/a/c", "see @/a/b @/a/c", ""],
      ["other @/a/b", "see @/a/b", "other"],
    ];
    for (const [value, sent, left] of cases) expect(withoutSent(value, sent), `${value} | ${sent}`).toBe(left);
  });
});
