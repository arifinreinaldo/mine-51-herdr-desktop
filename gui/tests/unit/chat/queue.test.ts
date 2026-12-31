import { beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_CHANGED, CLAUDE_FAILED, CLAUDE_STOPPED, createChatQueue, type ReadyWord } from "../../../src/chat/queue";

let now = 0;
let queue: ReturnType<typeof createChatQueue>;
const texts = (): string[] => queue.messages("p").map((m) => m.text);
const due = (): string | undefined => queue.due("p")?.text;
const begin = (paneId: string, id: number | null, text = "text"): void => queue.begin(paneId, id, text);
/** Sends the due message with success. */
const send = (): void => {
  begin("p", queue.due("p")!.id);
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
    begin("p", queue.messages("p")[0].id);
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
    begin("p", queue.due("p")!.id);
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
    begin("p", id);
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
    begin("p", queue.messages("p")[at].id);
    queue.end("p", "why");
    now += 60_000;
  };

  it("stays stopped after a new message, and after a success of another message", () => {
    fail();
    queue.add("p", "d", "s1");
    expect([texts(), queue.error("p"), due()]).toEqual([["a", "b", "c", "d"], "why", undefined]);
    begin("p", queue.messages("p")[1].id);
    queue.end("p", null);
    now += 60_000;
    expect([texts(), queue.error("p"), due()]).toEqual([["a", "c", "d"], "why", undefined]);
  });

  it("goes on after a success of the failed message, or its X", () => {
    fail();
    const [a] = queue.messages("p");
    begin("p", a.id);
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
    begin("p", queue.messages("p")[0].id);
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
    begin("q", null);
    queue.end("q", "why"); // its text is still in the box
    expect([queue.holds("q"), queue.error("q")]).toEqual([false, null]);
    begin("q", null);
    queue.end("q", null);
    expect(queue.holds("q")).toBe(true);
    now += 5000;
    expect(queue.holds("q")).toBe(false);
  });

  it("ends with its pane, also during a send", () => {
    queue.setStatus("q", "idle");
    begin("p", queue.messages("p")[0].id);
    queue.keep((paneId) => paneId === "q");
    queue.end("p", "why");
    expect([queue.panes(), texts(), queue.error("p")]).toEqual([["q"], [], null]);
  });
});

/** herdr says `working` all the time here, because a background agent runs. */
describe("a queue during a background agent", () => {
  const ask = (reason: "queue" | "shown" | "now" = "now") => queue.ask("p", reason);
  const answer = (word: ReadyWord | null): boolean => queue.answer("p", ask()!, word);

  it("sends one message for each turn while the status stays working", () => {
    now += 60_000;
    expect(due()).toBeUndefined();
    const got: string[] = [];
    for (const text of ["a", "b", "c"]) {
      answer("ready");
      expect(due()).toBe(text);
      send();
      got.push(text);
      queue.setStatus("p", "working"); // each snapshot
      now += 1000;
      answer("ready"); // Claude did not start yet
      expect(due()).toBeUndefined();
      now += 1000;
      queue.setStatus("p", "working");
      answer("busy"); // the turn runs
      expect(due()).toBeUndefined();
      now += 1000;
    }
    answer("ready");
    expect([got, due()]).toEqual([["a", "b", "c"], undefined]);
  });

  it("waits 5 seconds after a send if no answer shows that Claude started", () => {
    answer("ready");
    send();
    now += 1000;
    answer(null); // no answer is no start
    now += 1000;
    answer("ready");
    expect([due(), queue.holds("p")]).toEqual([undefined, true]);
    now += 2999;
    answer("ready");
    expect(due()).toBeUndefined();
    now += 1;
    expect(due()).toBe("b");
  });

  it("takes no answer to a question from before the send", () => {
    const old = ask()!;
    queue.answer("p", ask()!, "ready");
    send();
    queue.answer("p", old, "busy");
    now += 1000;
    answer("ready");
    expect(due()).toBeUndefined();
  });

  it("counts a real change of the status as a start", () => {
    answer("ready");
    send();
    queue.setStatus("p", "idle");
    now += 500;
    queue.setStatus("p", "working");
    answer("ready");
    expect(due()).toBe("b");
  });

  it("forgets an old answer and one that another status followed", () => {
    answer("ready");
    now += 6000;
    expect([queue.isReady("p"), due()]).toEqual([false, undefined]);
    answer("ready");
    queue.setStatus("p", "blocked");
    expect(ask()).toBeNull();
    queue.setStatus("p", "working");
    expect(due()).toBeUndefined();
    answer("ready");
    answer("busy");
    expect(due()).toBeUndefined();
  });

  const poll = (word: ReadyWord | null): boolean => queue.answer("p", ask("shown")!, word);

  it("trusts `free` only after two answers in a row, 2 seconds apart", () => {
    expect([poll("free"), due()]).toEqual([false, undefined]);
    now += 3000;
    expect(poll("busy")).toBe(false); // a turn drew
    now += 3000;
    expect(poll("free")).toBe(false);
    now += 3000;
    expect(poll(null)).toBe(false);
    now += 3000;
    expect(poll("free")).toBe(false);
    now += 3000;
    expect([poll("free"), due()]).toEqual([true, "a"]);
  });

  it("does not start with `free` in the question before a send", () => {
    expect(answer("free")).toBe(false);
    now += 3000;
    expect(answer("free")).toBe(false); // nothing counted before
    now += 3000;
    expect(poll("free")).toBe(true);
    now += 100;
    expect(answer("free")).toBe(true);
  });

  it("does not take two `free` answers under 2 seconds apart, or one for a start", () => {
    answer("ready");
    send();
    now += 1000;
    expect(poll("free")).toBe(false);
    now += 1000;
    expect(poll("free")).toBe(false);
    expect([due(), queue.holds("p")]).toEqual([undefined, true]);
    now += 3000;
    expect([poll("free"), due()]).toEqual([true, "b"]);
  });

  it("trusts `free` at once after a stop, until `busy` or a new send", () => {
    queue.endTurn("p");
    expect(answer("free")).toBe(true);
    expect(answer("busy")).toBe(false);
    expect(answer("free")).toBe(false);
    queue.endTurn("p");
    expect(answer("free")).toBe(true);
    send();
    now += 1000;
    expect(answer("free")).toBe(false);
  });

  it("asks every 3 seconds, and every second after a send", () => {
    const count = (ms: number): number => {
      let n = 0;
      for (const end = now + ms; now < end; now += 250) {
        const question = ask("queue");
        if (question) queue.answer("p", question, null);
        n += question ? 1 : 0;
      }
      return n;
    };
    expect(count(9000)).toBe(3);
    ask("queue");
    now += 60_000;
    expect(ask("queue")).toBeNull(); // the last one has no answer yet
    answer("ready");
    begin("p", queue.messages("p")[0].id);
    expect(ask()).toBeNull();
    queue.end("p", null);
    expect(count(4000)).toBe(4);
    for (const { id } of queue.messages("p")) queue.remove("p", id);
    now += 60_000;
    expect([ask("queue"), ask("shown")]).toEqual([null, expect.anything()]);
  });
});

describe("edit", () => {
  const ids = (): number[] => queue.messages("p").map((m) => m.id);

  it("sends nothing during the edit, and keeps the place", () => {
    const [a, b] = ids();
    expect(queue.startEdit("p", b)).toBe("b");
    queue.setStatus("p", "idle");
    now += 60_000;
    expect(due()).toBeUndefined(); // also not the one before it
    queue.endEdit("p", "B");
    expect([texts(), ids().slice(0, 2), due()]).toEqual([["a", "B", "c"], [a, b], "a"]);
    queue.startEdit("p", a);
    queue.endEdit("p", null);
    expect([texts(), due()]).toEqual([["a", "B", "c"], "a"]);
  });

  it("ends with the X, clears a failure on Save only, and takes no message that goes now", () => {
    const [a, b] = ids();
    queue.setStatus("p", "idle");
    begin("p", a);
    expect(queue.startEdit("p", a)).toBeNull();
    queue.end("p", "why");
    queue.startEdit("p", a);
    queue.endEdit("p", null);
    expect(queue.error("p")).toBe("why");
    queue.startEdit("p", a);
    queue.endEdit("p", "A");
    expect([queue.error("p"), texts()]).toEqual([null, ["A", "b", "c"]]);
    queue.startEdit("p", b);
    queue.remove("p", b);
    expect([queue.editingId("p"), texts()]).toEqual([null, ["A", "c"]]);
  });
});

describe("stop", () => {
  it("holds the queue until the user sends a message", () => {
    expect([queue.pause("p"), queue.pause("p")]).toEqual([true, false]);
    queue.setStatus("p", "idle");
    now += 60_000;
    expect([queue.error("p"), due(), queue.active()]).toEqual([CLAUDE_STOPPED, undefined, false]);
    begin("p", queue.messages("p")[0].id);
    queue.end("p", null);
    now += 5000;
    expect([queue.error("p"), due()]).toEqual([null, "b"]);
    queue.setStatus("q", "working");
    expect(queue.pause("q")).toBe(false); // nothing waits
    queue.pause("p", CLAUDE_FAILED);
    expect([queue.error("p"), due()]).toEqual([CLAUDE_FAILED, undefined]);
  });

  it("knows the text of a turn only while nothing else is in it", () => {
    const sendTo = (text: string): void => {
      begin("q", null, text);
      queue.end("q", null);
    };
    queue.setStatus("q", "idle");
    sendTo("one");
    expect(queue.turnText("q")).toBe("one");
    queue.setStatus("q", "working");
    expect(queue.turnText("q")).toBe("one");
    sendTo("two"); // in Claude's own queue
    expect(queue.turnText("q")).toBeNull();
    queue.setStatus("q", "idle");
    sendTo("three");
    queue.setStatus("q", "working");
    queue.setStatus("q", "idle");
    expect(queue.turnText("q")).toBeNull(); // the turn is over
    sendTo("/status");
    now += 5000;
    queue.setStatus("q", "idle");
    expect(queue.turnText("q")).toBeNull(); // it started no turn
    sendTo("four");
    queue.endTurn("q");
    expect(queue.holds("q")).toBe(false);
  });
});

describe("background", () => {
  const answer = (word: ReadyWord): boolean => queue.answer("p", queue.ask("p", "now")!, word);

  it("needs the rule of the agent, or two free answers", () => {
    answer("ready");
    expect(queue.background("p")).toBe(true);
    answer("busy");
    expect(queue.background("p")).toBe(false);
    answer("free");
    expect(queue.background("p")).toBe(false);
    now += 3000;
    queue.answer("p", queue.ask("p", "shown")!, "free");
    expect(queue.background("p")).toBe(true);
  });

  it("is not shown by the first free after a stop", () => {
    queue.endTurn("p");
    expect(answer("free")).toBe(true);
    expect(queue.background("p")).toBe(false);
  });
});

describe("busy", () => {
  const answer = (word: ReadyWord | null): boolean => queue.answer("p", queue.ask("p", "now")!, word);

  it("holds only for a recent answer busy", () => {
    expect(queue.busy("p")).toBe(false);
    answer("busy");
    expect(queue.busy("p")).toBe(true);
    now += 6000;
    expect(queue.busy("p")).toBe(false);
    answer("busy");
    answer("ready");
    answer(null); // one failed question during a background agent
    expect(queue.busy("p")).toBe(false);
  });
});
