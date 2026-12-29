// A reply to a message: the quote goes as text before the message, so Claude knows what the user points at.
// Pure: no DOM, no Tauri.

export interface Quote {
  /** Who wrote the quoted message. */
  from: "claude" | "user";
  /** `14:31`, or "" when the time is not known. */
  time: string;
  /** As Claude gets it: short enough, and without file mentions. */
  text: string;
}

const MAX_QUOTE = 1000;
const CUT = " [...]";
const FORM = /^Replying to (your|my) message(?: from (\d\d:\d\d))?:\n((?:>[^\n]*\n)+)\n/;

/** A mention in a quote would attach the file again. An `@` in a word, as in an email address, is no mention. */
function withoutMentions(text: string): string {
  return text.replace(/(^|[\s([{'"“‘`])@/g, "$1(at)");
}

export function makeQuote(from: Quote["from"], time: string, source: string): Quote {
  // No space at the end of a line: a program on the way can remove it, and then the card does not show.
  const chars = Array.from(withoutMentions(source.replace(/\r\n?/g, "\n").replace(/[^\S\n]+$/gm, "").trim()));
  const text = chars.length > MAX_QUOTE ? chars.slice(0, MAX_QUOTE - CUT.length).join("").trimEnd() + CUT : chars.join("");
  return { from, time, text };
}

/** The text before the message of the user. */
export function quoteForm({ from, time, text }: Quote): string {
  const lines = text.split("\n").map((line) => (line === "" ? ">\n" : `> ${line}\n`));
  return `Replying to ${from === "claude" ? "your" : "my"} message${time && ` from ${time}`}:\n${lines.join("")}\n`;
}

/** The quote at the start of a message, and the rest. A text that only looks like the form has no quote. */
export function splitQuote(message: string): { quote: Quote | null; text: string } {
  const match = FORM.exec(message);
  if (match) {
    const [form, author, time = "", lines] = match;
    // Not the `m` flag: it takes U+2028 for a new line too.
    const text = lines
      .slice(0, -1)
      .split("\n")
      .map((line) => line.replace(/^> ?/, ""))
      .join("\n");
    const quote: Quote = { from: author === "your" ? "claude" : "user", time, text };
    if (quoteForm(quote) === form) return { quote, text: message.slice(form.length) };
  }
  return { quote: null, text: message };
}

/** True: the message holds the quoted text. `shown` is the text on the screen, without the marks of Markdown. */
export function hasQuote(quote: Quote, source: string, shown: string): boolean {
  const letters = (text: string): string => withoutMentions(text).replace(/[^\p{L}\p{N}]+/gu, "");
  const wanted = letters(quote.text.endsWith(CUT) ? quote.text.slice(0, -CUT.length) : quote.text);
  return wanted !== "" && (letters(source).includes(wanted) || letters(shown).includes(wanted));
}
