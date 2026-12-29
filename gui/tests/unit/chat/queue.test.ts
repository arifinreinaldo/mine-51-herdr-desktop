import { beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_CHANGED, createChatQueue } from "../../../src/chat/queue";

let now = 0;
let queue: ReturnType<typeof createChatQueue>;
const texts = (): string[] => queue.messages("p").map((m) => m.text);
const due = (): string | undefined => queue.due("p")?.text;
/** Sends the due message with success. */
const send = (): void => {
  queue.begin("p", queue.due("p")!.id);
  queue.end("p", null);
};

beforeEach(() => {
  now = 1000;
  queue = createChatQueue(() => now);
  queue.setStatus("p", "working");
  for (const text of ["a", "b", "c"]) queue.add("p", text, "s1");
});

describe("createChatQueue", () => {
  it("stops for an unknown or another session after Claude was away", () => {
    queue.setStatus("p", null); // suspended
    expect(queue.setSession("p", "s1")).toBe(false);
    expect(queue.stopIfAway("p")).toBe(false); // the same session shows again
    queue.setStatus("p", null);
    expect(queue.setSession("p", null)).toBe(false);
    expect(queue.stopIfAway("p")).toBe(true);
    expect(queue.error("p")).toBe(CLAUDE_CHANGED);
  });

  it("does not stop the next queue after an empty one", () => {
    queue.remove("p", queue.messages("p")[2].id);
    queue.remove("p", queue.messages("p")[1].id);
    queue.begin("p", queue.messages("p")[0].id);
    queue.setSession("p", "s2"); // the message was /clear
    queue.end("p", null);
    queue.add("p", "d", "s2");
    expect(queue.error("p")).toBeNull();
  });

  it("sends in order after 1 second of idle, without a removed one", () => {
    queue.remove("p", queue.messages("p")[1].id);
    expect(texts()).toEqual(["a", "c"]);
    queue.setStatus("p", "idle");
    now += 999;
    queue.setStatus("p", "done"); // idle and done count together
    expect(due()).toBeUndefined();
    now += 1;
    expect(due()).toBe("a");
    send();
    expect(due()).toBeUndefined();
    queue.setStatus("p", "working");
    now += 9000;
    queue.setStatus("p", "idle");
    expect(due()).toBeUndefined();
    now += 1000;
    expect(due()).toBe("c");
    send();
    expect(queue.active()).toBe(false);
  });

  it("counts a turn that starts during the send", () => {
    queue.setStatus("p", "idle");
    now += 1000;
    queue.begin("p", queue.due("p")!.id);
    queue.setStatus("p", "working");
    queue.setStatus("p", "idle");
    now += 1000;
    expect(due()).toBeUndefined(); // one send at a time
    queue.end("p", null);
    expect(due()).toBe("b");
  });

  it("goes on after 5 seconds if Claude does not start", () => {
    queue.setStatus("p", "idle");
    now += 1000;
    send();
    now += 4999;
    expect(due()).toBeUndefined();
    now += 1;
    expect(due()).toBe("b");
  });

  it("sends nothing to a blocked, unknown or missing Claude", () => {
    for (const status of ["blocked", "unknown", null, "working"] as const) {
      queue.setStatus("p", "idle");
      now += 500;
      queue.setStatus("p", status);
      now += 60_000;
      expect(due()).toBeUndefined();
    }
  });

  it("stops after a failure and keeps the message at its place", () => {
    queue.setStatus("p", "idle");
    now += 1000;
    const { id } = queue.messages("p")[1];
    queue.begin("p", id);
    expect(queue.sendingId("p")).toBe(id);
    queue.remove("p", id);
    queue.end("p", "why");
    expect(texts()).toEqual(["a", "b", "c"]);
    expect([queue.error("p"), queue.sendingId("p"), queue.active()]).toEqual(["why", null, false]);
    now += 60_000;
    expect(due()).toBeUndefined();
  });

  /** A failed send of the first message, in an idle pane. */
  const fail = (at = 0): void => {
    queue.setStatus("p", "idle");
    now += 1000;
    queue.begin("p", queue.messages("p")[at].id);
    queue.end("p", "why");
    now += 60_000;
  };

  it("stays stopped after a new message, and after a success of another message", () => {
    fail();
    queue.add("p", "d", "s1");
    expect([texts(), queue.error("p"), due()]).toEqual([["a", "b", "c", "d"], "why", undefined]);
    queue.begin("p", queue.messages("p")[1].id);
    queue.end("p", null);
    now += 60_000;
    expect([texts(), queue.error("p"), due()]).toEqual([["a", "c", "d"], "why", undefined]);
  });

  it("goes on after a success of the failed message, or its X", () => {
    fail();
    const [a] = queue.messages("p");
    queue.begin("p", a.id);
    expect(queue.error("p")).toBeNull();
    queue.end("p", null);
    now += 5000;
    expect(due()).toBe("b");
    fail(1); // c
    queue.remove("p", queue.messages("p")[0].id);
    expect(queue.error("p")).toBe("why");
    queue.add("p", "d", "s1");
    queue.remove("p", queue.messages("p")[0].id);
    expect([texts(), queue.error("p"), due()]).toEqual([["d"], null, "d"]);
  });

  it("stops when Claude leaves the pane, until Send now", () => {
    expect(queue.claudeLeft("p")).toBe(true);
    queue.setStatus("p", null);
    expect(queue.claudeLeft("p")).toBe(false); // it tells one time
    queue.setStatus("p", "idle");
    now += 60_000;
    expect([texts(), queue.error("p"), due()]).toEqual([["a", "b", "c"], CLAUDE_CHANGED, undefined]);
    send1();
    now += 5000;
    expect([queue.error("p"), due()]).toEqual([null, "b"]);
  });
  const send1 = (): void => {
    queue.begin("p", queue.messages("p")[0].id);
    queue.end("p", null);
  };

  it("does not stop for a suspended Claude that comes back", () => {
    queue.setStatus("p", null); // suspended
    expect(queue.claudeLeft("p")).toBe(false); // the record is gone a moment before the agent shows
    queue.setSession("p", "s1");
    queue.setStatus("p", "idle");
    now += 1000;
    expect(due()).toBe("a");
  });

  it("stops for another session, not for an unknown or a late one", () => {
    queue.setStatus("p", "idle");
    now += 1000;
    expect(queue.setSession("p", null)).toBe(false);
    expect(queue.setSession("p", "s1")).toBe(false);
    expect(due()).toBe("a");
    expect(queue.setSession("p", "s2")).toBe(true);
    expect([queue.error("p"), due()]).toEqual([CLAUDE_CHANGED, undefined]);
    expect(queue.setSession("p", "s2")).toBe(false);

    queue.setStatus("q", "working");
    queue.add("q", "x", null);
    expect(queue.setSession("q", "s1")).toBe(false);
    queue.remove("q", queue.messages("q")[0].id);
    queue.add("q", "y", "s2"); // an empty queue has no old session
    expect(queue.setSession("q", "s2")).toBe(false);
    expect(queue.error("q")).toBeNull();
  });

  it("holds a new message until the turn of a direct send ends", () => {
    queue.setStatus("q", "idle");
    expect(queue.holds("q")).toBe(false);
    queue.begin("q", null);
    queue.end("q", "why"); // its text is still in the box
    expect([queue.holds("q"), queue.error("q")]).toEqual([false, null]);
    queue.begin("q", null);
    queue.end("q", null);
    expect(queue.holds("q")).toBe(true);
    now += 5000;
    expect(queue.holds("q")).toBe(false);
  });

  it("ends with its pane, also during a send", () => {
    queue.setStatus("q", "idle");
    queue.begin("p", queue.messages("p")[0].id);
    queue.keep((paneId) => paneId === "q");
    queue.end("p", "why");
    expect([queue.panes(), texts(), queue.error("p")]).toEqual([["q"], [], null]);
  });
});
