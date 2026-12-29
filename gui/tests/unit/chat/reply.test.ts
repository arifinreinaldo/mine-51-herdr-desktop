import { describe, expect, it } from "vitest";
import { mentionParts, withoutSent } from "../../../src/chat/mentions";
import { hasQuote, makeQuote, quoteForm, splitQuote } from "../../../src/chat/reply";

describe("reply form", () => {
  it("goes to a string and back", () => {
    for (const source of ["one", "one\n\n> two\n  three", "- a\r\n- b", "/command", "Replying to your message:\n> x\n\ny"]) {
      for (const [from, time] of [["claude", "14:31"], ["user", ""]] as const) {
        const quote = makeQuote(from, time, source);
        expect(splitQuote(`${quoteForm(quote)}/help me`)).toEqual({ quote, text: "/help me" });
      }
    }
    expect(quoteForm(makeQuote("claude", "14:31", "a\nb"))).toBe("Replying to your message from 14:31:\n> a\n> b\n\n");
    expect(quoteForm(makeQuote("user", "", "a"))).toBe("Replying to my message:\n> a\n\n");
  });

  it("leaves a similar text alone", () => {
    const texts = ["Replying to your message from 14:31:\n>a\n\nb", "Replying to your message:\n> a\nb", "x Replying to my message:\n> a\n\nb", "> a\n\nb"];
    for (const text of texts) expect(splitQuote(text)).toEqual({ quote: null, text });
  });

  it("cuts a long quote at 1,000 characters", () => {
    const { text } = makeQuote("claude", "", "😀".repeat(1001));
    expect(Array.from(text)).toHaveLength(1000);
    expect(text.endsWith("😀 [...]")).toBe(true);
    expect(makeQuote("claude", "", "x".repeat(1000)).text).toBe("x".repeat(1000));
  });

  it("has no file mention", () => {
    const { text } = makeQuote("claude", "", '@README.md and (@/a/b.txt) "@x" `@y` a@b.com\n@"/c d"');
    expect(text).toBe('(at)README.md and ((at)/a/b.txt) "(at)x" `(at)y` a@b.com\n(at)"/c d"');
    expect(mentionParts(text).every((part) => part.path === null)).toBe(true);
  });

  it("stays a card with a U+2028 in the text", () => {
    const quote = makeQuote("claude", "14:31", "one\u2028> two\nthree");
    expect(splitQuote(`${quoteForm(quote)}hi`)).toEqual({ quote, text: "hi" });
  });

  it("finds its message by the text, with or without Markdown", () => {
    const source = "See **the file** @README.md.\n\nNext";
    expect(hasQuote(makeQuote("claude", "", source), source, "")).toBe(true);
    expect(hasQuote(makeQuote("claude", "", "the file"), source, "")).toBe(true);
    expect(hasQuote(makeQuote("claude", "", "another"), source, "")).toBe(false);
    expect(hasQuote(makeQuote("claude", "", "..."), source, "")).toBe(false);
    const long = "word ".repeat(400);
    expect(hasQuote(makeQuote("claude", "", long), long, "")).toBe(true);
  });

  it("leaves only what was not sent", () => {
    const [one, two] = ["one", "two"].map((text) => quoteForm(makeQuote("claude", "14:31", text)));
    const cases = [
      [`${one}hi`, `${one}hi`, ""],
      [`${two}hi`, `${one}hi`, two],
      [`${two}hi @/a/b @/a/c`, `${one}hi @/a/b`, `${two}@/a/c`],
      [`${one}hi`, "hi", one],
      ["hi there", `${one}hi`, " there"],
    ];
    for (const [value, sent, left] of cases) expect(withoutSent(value, sent)).toBe(left);
  });
});
