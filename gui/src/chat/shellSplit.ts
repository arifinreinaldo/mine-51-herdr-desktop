// Chat view: splits a shell command into its simple commands. Pure. It knows only the parts of the
// shell that say which program runs. What it cannot read gives `null`, and the caller then says nothing.

export type Joint = "&&" | "||" | "|" | ";" | "&" | "";

export interface Segment {
  words: string[];
  /** What comes after it. "": the end. */
  next: Joint;
  /** In a loop, a condition or a function, so nobody knows if it ran. */
  nested: boolean;
}

class Unreadable extends Error {}

const OPENS = new Set(["if", "for", "while", "until", "case", "select", "{"]);
const CLOSES = new Set(["fi", "done", "esac", "}"]);

/** Gives `null` for an open quote, bracket or heredoc: also the case for a command that Rust cut. */
export function splitShell(script: string): Segment[] | null {
  let i = 0;
  /** The end words of the heredocs that start after this line. */
  let heredocs: { end: string; tabs: boolean }[] = [];

  const until = (end: string): string => {
    const at = script.indexOf(end, i);
    if (at < 0) throw new Unreadable();
    const text = script.slice(i, at);
    i = at + end.length;
    return text;
  };
  const heredoc = (): boolean => {
    const found = /^<<(-?)[ \t]*(['"]?)([\w.-]+)\2/.exec(script.slice(i, i + 100));
    if (!found) return false;
    heredocs.push({ end: found[3], tabs: found[1] === "-" });
    i += found[0].length;
    return true;
  };
  /** `i` is after a line break. */
  const skipHeredocs = (): void => {
    for (const { end, tabs } of heredocs) {
      for (;;) {
        if (i >= script.length) throw new Unreadable();
        const at = script.indexOf("\n", i);
        const line = script.slice(i, at < 0 ? script.length : at);
        i = at < 0 ? script.length : at + 1;
        if ((tabs ? line.replace(/^\t+/, "") : line) === end) break;
      }
    }
    heredocs = [];
  };
  /** The text up to the closing `"`. */
  const double = (): string => {
    let text = "";
    for (;;) {
      if (i >= script.length) throw new Unreadable();
      const c = script[i++];
      if (c === '"') return text;
      if (c === "\\") text += script[i++] ?? "";
      else if (c === "$" && script[i] === "(") {
        i++;
        brackets();
      } else if (c === "`") until("`");
      else text += c;
    }
  };
  /** Skips to the `)` of an open `(`. */
  const brackets = (): void => {
    const outer = heredocs;
    heredocs = [];
    for (let depth = 1; depth > 0; ) {
      if (i >= script.length) throw new Unreadable();
      if (script.startsWith("<<", i) && heredoc()) continue;
      const c = script[i++];
      if (c === "'") until("'");
      else if (c === '"') double();
      else if (c === "\\") i++;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (c === "\n") skipHeredocs();
    }
    heredocs = outer;
  };

  const segments: Segment[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let depth = 0;
  const endWord = (): void => {
    if (word !== null) words.push(word);
    word = null;
  };
  const end = (next: Joint): void => {
    endWord();
    if (words.length === 0) return; // a line break after `&&`, or an empty line
    // `do git push`, `then git push`
    const first = ["do", "then", "else"].includes(words[0]) ? (words[1] ?? "") : words[0];
    if (CLOSES.has(first)) depth = Math.max(0, depth - 1);
    const opens = OPENS.has(first) || /\($/.test(words[0]) && words[1] === "{" || /\(\{$/.test(words[0]);
    segments.push({ words, next, nested: depth > 0 || opens });
    if (opens) depth++;
    words = [];
  };

  try {
    while (i < script.length) {
      if (script.startsWith("<<", i) && heredoc()) continue;
      const c = script[i++];
      const after = script[i];
      if (c === "\n") {
        end(";");
        skipHeredocs();
      } else if (c === " " || c === "\t" || c === "\r") endWord();
      else if (c === "#" && word === null) {
        const at = script.indexOf("\n", i);
        i = at < 0 ? script.length : at;
      } else if (c === "\\") {
        if (after !== "\n") word = (word ?? "") + (after ?? "");
        i++;
      } else if (c === "'") word = (word ?? "") + until("'");
      else if (c === '"') word = (word ?? "") + double();
      else if (c === "`") {
        until("`");
        word = `${word ?? ""}\``;
      } else if (c === "(") {
        brackets();
        word = `${word ?? ""}(`;
      } else if (c === ";") end(";");
      else if (c === "&" && after === "&") {
        i++;
        end("&&");
      } else if (c === "|" && after === "|") {
        i++;
        end("||");
      } else if (c === "|") {
        if (after === "&") i++;
        end("|");
      } else if (c === "&" && after !== ">" && !/[<>]$/.test(word ?? "")) end("&");
      else word = (word ?? "") + c;
    }
    if (heredocs.length > 0) return null;
    end("");
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
  const last = segments[segments.length - 1];
  if (last?.next === ";") last.next = "";
  return segments;
}
