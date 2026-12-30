// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invokeSafe: vi.fn(), writeToClipboard: vi.fn() }));
vi.mock("../../../src/appApi", () => ({ invokeSafe: mocks.invokeSafe }));
vi.mock("../../../src/paneActions", () => ({ writeToClipboard: mocks.writeToClipboard }));

import { codeCard, imagePaths, renderMarkdown, shortened } from "../../../src/chat/markdown";

const draw = (source: string): HTMLElement => {
  const box = document.createElement("div");
  box.appendChild(renderMarkdown(source));
  return box;
};
/** The HTML that a trusted source would give, for a short comparison. */
const html = (source: string): string => draw(source).innerHTML;
const code = (lines: number): string => Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join("\n");

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe("blocks", () => {
  it("draws headings, paragraphs and rules", () => {
    expect(html("# One #\ntext\nmore\n\n---\n### Three")).toBe("<h1>One</h1><p>text\nmore</p><hr><h3>Three</h3>");
    expect(html("#hashtag")).toBe("<p>#hashtag</p>");
  });

  it("draws nested lists", () => {
    expect(html("Do:\n- a\n  - b\n  - c\n- d\n\nEnd")).toBe(
      "<p>Do:</p><ul><li><p>a</p><ul><li><p>b</p></li><li><p>c</p></li></ul></li><li><p>d</p></li></ul><p>End</p>",
    );
    expect(html("3. a\n   - b\n4. c")).toBe(
      '<ol start="3"><li><p>a</p><ul><li><p>b</p></li></ul></li><li><p>c</p></li></ol>',
    );
  });

  it("keeps loose items, wrapped text and code in one list", () => {
    const box = draw("1. a\n\n   more\n\n2. b\nwrapped\n\n   ```sh\n   ls\n     -l\n   ```\n3. c");
    expect(box.querySelectorAll("ol")).toHaveLength(1);
    expect(box.querySelectorAll("li")).toHaveLength(3);
    expect(Array.from(box.querySelectorAll("li:first-child p")).map((p) => p.textContent)).toEqual(["a", "more"]);
    expect(box.querySelector("li:nth-child(2) p")?.textContent).toBe("b\nwrapped");
    expect(box.querySelector("pre")?.textContent).toBe("ls\n  -l");
  });

  it("does not make a list from a number inside a sentence", () => {
    expect(html("It was in\n2024. That year")).toBe("<p>It was in\n2024. That year</p>");
  });

  it("draws a table", () => {
    expect(html("| a | b |\n|---|:-:|\n| 1 \\| 2 | **x** |\n| 3 |\nafter")).toBe(
      '<div class="chat-table"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody>' +
        "<tr><td>1 | 2</td><td><strong>x</strong></td></tr><tr><td>3</td></tr></tbody></table></div><p>after</p>",
    );
    expect(html("a | b\nc")).toBe("<p>a | b\nc</p>");
  });

  it("draws fenced code, also without an end", () => {
    const box = draw("````md\n```\ninner\n```\n````\nafter");
    expect(box.querySelector("pre")?.textContent).toBe("```\ninner\n```");
    expect(box.querySelector("p")?.textContent).toBe("after");
    expect(draw("```ts\nconst a = 1;\n# no").querySelector("pre")?.textContent).toBe("const a = 1;\n# no");
  });

  it("draws quotes", () => {
    expect(html("> a\n> - b\n\nc")).toBe("<blockquote><p>a</p><ul><li><p>b</p></li></ul></blockquote><p>c</p>");
  });
});

describe("inline", () => {
  const line = (source: string): string => html(source).replace(/^<p>|<\/p>$/g, "");

  it("draws emphasis and code", () => {
    expect(line("**a** *b* __c__ _d_ ***e***")).toBe(
      "<strong>a</strong> <em>b</em> <strong>c</strong> <em>d</em> <strong><em>e</em></strong>",
    );
    expect(line("**a *b* c**")).toBe("<strong>a <em>b</em> c</strong>");
    expect(line("`a*b*` ``c`d``")).toBe("<code>a*b*</code> <code>c`d</code>");
  });

  it("leaves other marks as text", () => {
    for (const text of ["snake_case_name", "2 * 3 * 4", "a ** b", "**open", "`open", "* "]) {
      expect(draw(`x ${text}`).textContent).toBe(`x ${text}`.trim());
      expect(draw(`x ${text}`).querySelector("em, strong, code")).toBeNull();
    }
    expect(line("\\*a\\* C:\\dir")).toBe("*a* C:\\dir");
  });

  it("opens web links with Rust", () => {
    const box = draw("[docs](https://a.dev/x_(y)) and https://b.dev/p?q=1. (see https://c.dev/)");
    const links = Array.from(box.querySelectorAll<HTMLElement>("[role=link].chat-link"));
    expect(links.map((l) => [l.textContent, l.title])).toEqual([
      ["docs", "https://a.dev/x_(y)"],
      ["https://b.dev/p?q=1", "https://b.dev/p?q=1"],
      ["https://c.dev/", "https://c.dev/"],
    ]);
    links[0].click();
    expect(mocks.invokeSafe).toHaveBeenCalledWith("open_external_url", { url: "https://a.dev/x_(y)" });
    links[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(mocks.invokeSafe).toHaveBeenLastCalledWith("open_external_url", { url: "https://b.dev/p?q=1" });
    expect(box.textContent).toBe("docs and https://b.dev/p?q=1. (see https://c.dev/)");
  });

  it("makes no node from HTML and no link from another scheme", () => {
    const bad = [
      "<img src=x onerror=alert(1)>",
      "<script>alert(1)</script>",
      "[x](javascript:alert(1))",
      "[x](data:text/html,1)",
      "[x](file:///etc/hosts)",
      "[x](HTTPS://a.dev)",
      "![x](https:evil)",
    ];
    for (const source of bad) {
      const box = draw(`${source}\n\n- ${source}\n\n| ${source} |\n|---|\n`);
      expect(box.querySelector("img, script, a, button, [href], [src]"), source).toBeNull();
      expect(box.querySelector("p")?.textContent).toBe(source);
    }
  });

  it("stays fast and safe on hostile text", () => {
    const n = 60_000;
    const start = performance.now();
    for (const part of ["*", "_a ", "*_", "`", "[", "[a](", "> ", "- ", "https://", "#", " ", "|", "**a ", "(", "."]) {
      const text = part.repeat(n / part.length);
      renderMarkdown(text);
      renderMarkdown(`x ${text}`);
      imagePaths(text);
    }
    renderMarkdown(Array.from({ length: 300 }, (_, i) => `${"  ".repeat(i)}- a`).join("\n"));
    const table = renderMarkdown(`${"|a".repeat(2000)}|\n${"|-".repeat(2000)}|\n${"|\n".repeat(20_000)}`);
    expect(table.querySelectorAll("th, td").length).toBeLessThanOrEqual(22_000);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe("codeCard", () => {
  it("shows the label and colours known languages", () => {
    const card = codeCard("const a = 1;", "typescript");
    expect(card.querySelector(".chat-code__label")?.textContent).toBe("typescript");
    expect(card.querySelector(".tok-keyword")?.textContent).toBe("const");
    for (const label of ["rust", "", "constructor", "__proto__", "a.constructor", "x.__proto__"]) {
      const plain = codeCard("const <b>", label);
      expect(plain.querySelector("pre")?.textContent).toBe("const <b>");
      expect(plain.querySelector("pre span, b")).toBeNull();
    }
  });

  it("copies the full code and tells the result", async () => {
    vi.useFakeTimers();
    const card = codeCard(code(30), "");
    const button = card.querySelector<HTMLButtonElement>(".chat-copy")!;
    mocks.writeToClipboard.mockResolvedValueOnce(true);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.writeToClipboard).toHaveBeenCalledWith(code(30));
    expect(button.textContent).toBe("Copied");
    await vi.advanceTimersByTimeAsync(1600);
    expect(button.textContent).toBe("Copy");
    mocks.writeToClipboard.mockResolvedValueOnce(false);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.textContent).toBe("Couldn't copy");
    expect(button.classList.contains("is-error")).toBe(true);
  });

  it("shortens code over 24 lines", () => {
    expect(codeCard(code(24), "").querySelector(".chat-short")).toBeNull();
    const card = codeCard(code(25), "");
    expect(card.querySelector("pre")?.textContent).toBe(code(16));
    expect(card.querySelector(".chat-short__more span")?.textContent).toBe("Showing 16 of 25 lines");
    card.querySelector<HTMLButtonElement>(".chat-short__more button")!.click();
    expect(card.querySelector("pre")?.textContent).toBe(code(25));
    expect(card.querySelector(".chat-short__more")).toBeNull();
  });

  it("shortens any list of lines", () => {
    const render = (lines: readonly string[]): HTMLElement => {
      const node = document.createElement("div");
      node.textContent = String(lines.length);
      return node;
    };
    expect(shortened(Array(24).fill("x"), render).textContent).toBe("24");
    expect(shortened(Array(25).fill("x"), render).firstChild?.textContent).toBe("16");
  });
});

describe("imagePaths", () => {
  it("finds paths once, without URLs", () => {
    expect(imagePaths("See `build/a.png`, (b.JPG) and /tmp/c.webp. Again build/a.png: C:\\x\\d.gif!")).toEqual([
      "build/a.png",
      "b.JPG",
      "/tmp/c.webp",
      "C:\\x\\d.gif",
    ]);
    expect(imagePaths("https://a.dev/x.png //cdn/x.png *.png .png a.pngx a.svg {a,b}.png")).toEqual([]);
    expect(imagePaths("1.png 2.png 3.png 4.png 5.png 6.png")).toHaveLength(5);
  });
});

describe("a diff block", () => {
  it("marks the added and the removed lines", () => {
    const card = codeCard("--- a/x\n@@ -1 +1 @@\n-old\n+new\n\nsame", "diff");
    const rows = Array.from(card.querySelectorAll("code > span")).map((row) => row.className);
    expect(rows).toEqual(["diff-row--meta", "diff-row--hunk", "diff-row--del", "diff-row--add", "", ""]);
  });
});
