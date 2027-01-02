// An answer that goes on (DOC-41 §3, §4; mockup api-protocols l-*): the stream taken at once with
// the right procedure, its messages as a list that keeps the last ones, each state and each way a
// connection ends, what a hidden or a closed tab does, and a finite answer of lines as a document.
import { RpcError, type StreamCall } from "@byterygon/ambidex";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ApiLiveOffer, LiveClosed, LiveEnd } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { forget, useConsole } from "@/tools/api/console";
import { type Followed, LiveFeed, MAX_MESSAGES, follow } from "@/tools/api/live";
import { MessageList } from "@/tools/api/MessageList";
import { RequestTab } from "@/tools/api/RequestTab";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, cleanup, click, render, settle, type, useLanguage } from "./support/render";

const saved: { name: string; text: string }[] = [];
vi.mock("@/tools/db/download", () => ({ download: (parts: string[], name: string) => saved.push({ name, text: parts.join("") }) }));

afterEach(async () => {
  cleanup();
  release("c1");
  for (const s of started.splice(0)) s.end(closed("closed"));
  await settle(2);
  saved.length = 0;
  vi.useRealTimers();
  await useLanguage("en");
});

const AT = new Date(2026, 11, 29, 9, 42, 0, 5).getTime();
const closed = (ended: LiveEnd, more: Partial<LiveClosed> = {}): LiveClosed => ({ ended, durationMs: 145_000, messagesIn: 2, bytesIn: 40, messagesOut: 0, bytesOut: 0, reconnects: 0, ...more });
const event = (number: number, more: object = {}) => ({ event: "message", number, at: AT + number, text: `{"n":${number}}`, bytes: 7, ...more });
const OPENED = { event: "opened", answer: {} };

const started: { end(c: LiveClosed): void }[] = [];
/** The page's stream of a connection, driven by the test. */
function stream() {
  const queue: Uint8Array[] = [];
  let wake: () => void = () => undefined;
  let over = false;
  let cancelled = 0;
  let resolve!: (v: LiveClosed) => void;
  let reject!: (e: unknown) => void;
  const result = new Promise<LiveClosed>((res, rej) => ((resolve = res), (reject = rej)));
  result.catch(() => undefined);
  const stop = (then: () => void) => ((over = true), then(), wake());
  const call = {
    result,
    cancel: () => (cancelled++, stop(() => reject(new RpcError("Cancelled", "cancelled", { local: true })))),
    async *chunks() {
      for (;;) {
        const next = queue.shift();
        if (next) yield next;
        else if (over) return;
        else await new Promise<void>((r) => (wake = r));
      }
    },
  } as unknown as StreamCall<LiveClosed, Uint8Array>;
  const it = {
    call,
    cancelled: () => cancelled,
    raw: (bytes: Uint8Array) => (queue.push(bytes), wake()),
    push: (...lines: object[]) => (queue.push(new TextEncoder().encode(lines.map((l) => `${JSON.stringify(l)}\n`).join(""))), wake()),
    end: (c: LiveClosed) => stop(() => resolve(c)),
    fail: (e: unknown) => stop(() => reject(e)),
  };
  started.push(it);
  return it;
}
const rest = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 130));
  });
  await settle(2);
};

const note = (e: unknown) => ({ title: e instanceof Error ? e.message : String(e) });
function following(offer: Partial<ApiLiveOffer> = {}, more: Partial<Parameters<typeof follow>[0]> = {}) {
  const s = stream();
  const calls: [string, unknown, unknown?][] = [];
  const open = (name: string) => (input: unknown, options: unknown) => (calls.push([name, input, options]), s.call);
  const client = { api: { live: { openRead: open("openRead"), openWrite: open("openWrite"), close: async (input: unknown) => (calls.push(["close", input]), {}) } } };
  const it = follow({ client: client as never, connId: "c1", liveId: "L1", offer: { protocol: "sse", write: false, ...offer }, name: "Payment events", environment: "staging", note, toFile: false, ...more });
  return { it, s, calls, client };
}

/** The search waits for a pause in typing. */
const typed = () => act(async () => void (await new Promise((r) => setTimeout(r, 300))));

describe("the stream of a connection", () => {
  test("is taken at once with the procedure the send names, for as long as a connection may last", () => {
    const read = following();
    expect(read.calls).toEqual([["openRead", { connId: "c1", liveId: "L1" }, { timeoutMs: expect.any(Number) }]]);
    expect((read.calls[0]![2] as { timeoutMs: number }).timeoutMs).toBeGreaterThanOrEqual(12 * 3_600_000);
    expect(following({ write: true }).calls[0]![0]).toBe("openWrite");
  });

  test("reads lines that are cut anywhere, inside a character too", async () => {
    const { it, s } = following();
    const bytes = new TextEncoder().encode(`${JSON.stringify(OPENED)}\n${JSON.stringify(event(1, { text: "giá: 10 €", kind: "ping", id: "e1" }))}\n`);
    for (const b of bytes) s.raw(new Uint8Array([b]));
    await rest();
    const view = it.feed.get();
    expect(view.state).toBe("open");
    expect(view.rows).toEqual([{ n: 1, dir: "in", at: AT + 1, kind: "ping", id: "e1", text: "giá: 10 €", bytes: 7 }]);
  });

  test("a connection to an address of its own is named when it opens, and is no message", async () => {
    const { it, s } = following({ protocol: "graphqlTransportWs" }, { url: "wss://live.example/graphql" });
    s.push(OPENED, event(1));
    await rest();
    expect(it.feed.get()).toMatchObject({ state: "open", count: 1, rows: [{ dir: "note", what: { kind: "opened", url: "wss://live.example/graphql" } }, { dir: "in" }] });
  });

  test("what the API said after it opened is kept together, and a line of a later server says nothing", async () => {
    const { it, s } = following({ protocol: "grpc", write: true });
    s.push(OPENED, { event: "answered", answer: { status: 200, headers: [{ name: "x-a", value: "1" }] } }, { event: "something", new: true }, { event: "answered", answer: { grpc: { code: 5 } } });
    await rest();
    expect(it.feed.get()).toMatchObject({ state: "open", count: 0, answer: { status: 200, headers: [{ name: "x-a", value: "1" }], grpc: { code: 5 } } });
  });

  test("a burst is shown a few times, not once a message", async () => {
    const { it, s } = following();
    let shown = 0;
    it.feed.subscribe(() => shown++);
    for (let n = 1; n <= 5000; n++) s.push(event(n));
    await rest();
    expect(it.feed.get().count).toBe(5000);
    expect(shown).toBeLessThan(20);
  });

  test("ends as the server says, and an error of the stream itself is told", async () => {
    const a = following();
    a.s.push(OPENED, event(1));
    a.s.end(closed("ended"));
    await rest();
    expect(a.it.feed.get()).toMatchObject({ state: "over", closed: { ended: "ended" }, count: 1 });
    const b = following();
    b.s.fail(new Error("the server went away"));
    await rest();
    expect(b.it.feed.get()).toMatchObject({ state: "over", failed: { title: "the server went away" } });
  });

  test("Disconnect asks the server; when it does not answer the stream is dropped", async () => {
    const a = following();
    a.it.disconnect();
    expect(a.calls.at(-1)).toEqual(["close", { connId: "c1", liveId: "L1" }]);
    await rest();
    expect(a.s.cancelled()).toBe(0);
    const b = following();
    b.client.api.live.close = async () => Promise.reject(new Error("gone"));
    b.it.disconnect();
    await rest();
    expect(b.s.cancelled()).toBe(1);
  });

  test("an answer of lines is kept whole up to 32 MiB, an event stream only when it goes to a file", async () => {
    const lines = following({ protocol: "ndjson" });
    for (let n = 1; n <= MAX_MESSAGES + 5; n++) lines.s.push(event(n));
    await rest();
    expect(lines.it.whole()!.split("\n")).toHaveLength(MAX_MESSAGES + 6);
    expect(lines.it.feed.get().left).toBe(5);
    lines.s.push(event(1, { bytes: 33 << 20 }));
    await rest();
    expect(lines.it.whole()).toBeNull();
    const sse = following();
    sse.s.push(event(1));
    await rest();
    expect(sse.it.whole()).toBeNull();
    const onOver = vi.fn((it: Followed) => it.whole());
    const file = following({}, { toFile: true, onOver });
    file.s.push(event(1), event(2, { bytes: 33 << 20 }));
    file.s.end(closed("ended"));
    await rest();
    expect(onOver).toHaveReturnedWith('{"n":1}\n{"n":2}\n');
  });
});

const message = (n: number, more: object = {}) => ({ dir: "in" as const, at: AT + n, text: `message ${n}`, bytes: 10, ...more });

describe("what the list keeps", () => {
  test("the last 2,000 messages, and says how many left", () => {
    const feed = new LiveFeed();
    feed.add(Array.from({ length: MAX_MESSAGES + 7 }, (_, i) => message(i + 1)));
    feed.publish({});
    const view = feed.get();
    expect([view.kept, view.left, view.count]).toEqual([MAX_MESSAGES, 7, MAX_MESSAGES + 7]);
    expect(view.rows[0]).toMatchObject({ text: "message 8" });
  });

  test("at most 32 MiB, and the newest whatever its size", () => {
    const feed = new LiveFeed();
    feed.add([message(1, { bytes: 20 << 20 }), message(2, { bytes: 10 << 20 }), message(3, { bytes: 4 << 20 })]);
    feed.publish({});
    expect(feed.get().rows.map((r) => r.n)).toEqual([2, 3]);
    feed.add([message(4, { bytes: 40 << 20 })]);
    feed.publish({});
    expect(feed.get().rows.map((r) => r.n)).toEqual([4]);
    expect(feed.get().left).toBe(3);
  });

  test("an id and a type count too: an event stream may give each message a long one", () => {
    const feed = new LiveFeed();
    const id = "i".repeat(3 << 20);
    const kind = "k".repeat(1 << 20);
    feed.add(Array.from({ length: 20 }, (_, i) => message(i + 1, { id, kind })));
    feed.publish({});
    expect(feed.get().kept).toBe(7);
    // What left is taken off as it was counted.
    feed.add(Array.from({ length: 7 }, (_, i) => message(i + 21)));
    feed.add([message(28, { id, kind })]);
    feed.publish({});
    expect(feed.get().kept).toBe(14);
  });
});

function list(feed: LiveFeed, more: Partial<Parameters<typeof MessageList>[0]> = {}) {
  const query = { client: {} } as never;
  render(<MessageList feed={feed} client={{} as never} connId="c1" query={query} from={{ url: "https://pay.example/v1/events", environment: "staging" }} active {...more} />);
}
const rows = () => [...document.querySelectorAll<HTMLElement>("[role=log] button[data-place]")];
const texts = () => rows().map((r) => r.querySelector("span.flex-1")?.textContent);
const named = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const log = () => document.querySelector<HTMLElement>("[role=log]")!;
const scrollTo = async (top: number) => {
  await act(async () => {
    log().scrollTop = top;
    log().dispatchEvent(new Event("scroll"));
  });
};
const add = async (feed: LiveFeed, ...m: Parameters<LiveFeed["add"]>[0]) => {
  await act(async () => {
    feed.add(m);
    feed.publish({});
  });
};

describe("the list", () => {
  test("a row with the focus stays while others come; closed at the top it follows again, and the arrows go on", async () => {
    const feed = new LiveFeed();
    feed.add(Array.from({ length: 5 }, (_, i) => message(i + 1)));
    feed.publish({ state: "open" });
    list(feed);
    const row = rows()[1]!;
    await act(async () => row.focus());
    await add(feed, ...Array.from({ length: 300 }, (_, i) => message(i + 6)));
    // The press that gave the focus ends on the same row.
    expect(rows()[1]).toBe(row);
    expect(document.activeElement).toBe(row);
    await click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    await click(row);
    expect(texts()[0]).toBe("message 305");
    expect(document.activeElement).toBe(log());
    await act(async () => void log().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(document.activeElement).toBe(rows()[0]);
    await add(feed, message(306));
    await click(named("1 new"));
    expect(texts()[0]).toBe("message 306");
    expect(document.activeElement).toBe(log());
  });

  test("a held list still says why the connection broke, that it connects again and how it ended", async () => {
    const feed = new LiveFeed();
    feed.add([message(1)]);
    feed.publish({ state: "open" });
    list(feed);
    const news = () => [...document.querySelectorAll("[data-testid=live-news] [data-testid=live-note]")].map((n) => n.textContent!.slice(12));
    await click(rows()[0]!);
    await act(async () => {
      feed.add([{ dir: "note", at: AT, what: { kind: "broke", why: "reset" } }, { dir: "note", at: AT, what: { kind: "reconnecting", attempt: 1, after: undefined } }]);
      feed.publish({ state: "reconnecting" });
    });
    expect(news()).toEqual(["Connecting again, attempt 1 of 10", "The connection broke: reset"]);
    await act(async () => feed.publish({ state: "open" }));
    expect(news()).toEqual([]);
    await act(async () => {
      feed.add([{ dir: "note", at: AT, what: { kind: "closed", closed: closed("idle") } }]);
      feed.publish({ state: "over", closed: closed("idle") });
    });
    expect(news()).toEqual(["Nothing was sent for 30 minutes"]);
    // Following again it is in the list, once.
    await click(rows()[0]!);
    expect(news()).toEqual([]);
    expect(document.querySelectorAll("[data-testid=live-note]")).toHaveLength(3);
  });

  test("a type as long as a message is cut in its row and is not offered in the filter", async () => {
    const feed = new LiveFeed();
    feed.add([message(1, { kind: "k".repeat(200) }), message(2, { kind: "k".repeat(4000) })]);
    feed.publish({ state: "open" });
    expect(feed.get().kinds).toEqual(["k".repeat(200)]);
    list(feed);
    const badge = rows()[0]!.querySelector<HTMLElement>("span[title^=k]")!;
    expect([badge.title.length, badge.textContent!.length]).toEqual([500, 500]);
  });

  test("newest first: direction, time, type, text and size, and only the rows in view", async () => {
    const feed = new LiveFeed();
    feed.publish({ state: "open" });
    list(feed);
    expect(document.body.textContent).toContain("Connected. No message yet");
    await add(feed, message(1, { kind: "ping" }), message(2, { text: "x".repeat(5000), bytes: 5000 }));
    expect(texts()).toEqual(["x".repeat(500), "message 1"]);
    expect(rows()[1]!.textContent).toBe("09:42:00.006pingmessage 110 B");
    expect(rows()[1]!.querySelector("[aria-label=Received]")).not.toBeNull();
    await add(feed, ...Array.from({ length: 1500 }, (_, i) => message(i + 3)));
    expect(rows().length).toBeLessThan(60);
    expect(texts()[0]).toBe("message 1502");
    await scrollTo(20_000);
    expect(rows().length).toBeLessThan(60);
    expect(texts()[0]).not.toBe("message 1502");
    expect(await axeViolations()).toEqual([]);
  });

  test("filters by text, type and direction, and says how many show", async () => {
    const feed = new LiveFeed();
    feed.add([message(1, { kind: "a" }), message(2, { kind: "b" }), message(3, { dir: "out", kind: "a" })]);
    feed.publish({ state: "open" });
    list(feed, { sends: true });
    await type(document.querySelector<HTMLInputElement>("input[aria-label='Search messages']")!, "MESSAGE 2");
    await typed();
    expect(texts()).toEqual(["message 2"]);
    expect(document.querySelector("[data-testid=list-line]")!.textContent).toBe("Showing 1 of 3.");
    await type(document.querySelector<HTMLInputElement>("input[aria-label='Search messages']")!, "nothing");
    await typed();
    expect(document.body.textContent).toContain("No message matches");
    await click(named("Clear filters"));
    await click(named("Sent"));
    expect(texts()).toEqual(["message 3"]);
    await click(named("All"));
    await click(button("Types: All types"));
    await click([...document.querySelectorAll("[role=menuitemcheckbox]")].find((e) => e.textContent === "b") ?? null);
    expect(texts()).toEqual(["message 2"]);
    expect(button("Types: b")).not.toBeNull();
  });

  test("messages that only come have no direction to choose, and lines without a type no types", () => {
    const feed = new LiveFeed();
    feed.add([message(1)]);
    feed.publish({ state: "open" });
    list(feed);
    expect(named("Received")).toBeNull();
    expect(document.querySelector("button[aria-label^=Types]")).toBeNull();
  });

  test("holds while reading below, and goes back to what is new", async () => {
    const feed = new LiveFeed();
    feed.add(Array.from({ length: 100 }, (_, i) => message(i + 1)));
    feed.publish({ state: "open" });
    list(feed);
    await scrollTo(280);
    const before = texts();
    await add(feed, message(101), message(102));
    expect(texts()).toEqual(before);
    expect(button("Follow new messages")).not.toBeNull();
    await click(named("2 new"));
    expect(log().scrollTop).toBe(0);
    expect(texts()[0]).toBe("message 102");
    // Scrolling back to the newest follows again by itself.
    await scrollTo(280);
    await scrollTo(0);
    await add(feed, message(103));
    expect(texts()[0]).toBe("message 103");
  });

  test("stopped by its button it stays stopped, at the top too", async () => {
    const feed = new LiveFeed();
    feed.add(Array.from({ length: 100 }, (_, i) => message(i + 1)));
    feed.publish({ state: "open" });
    list(feed);
    await click(button("Stop following"));
    await scrollTo(280);
    await scrollTo(0);
    await add(feed, message(101));
    expect(texts()[0]).toBe("message 100");
    await click(button("Follow new messages"));
    expect(texts()[0]).toBe("message 101");
  });

  test("in a low pane the opened message comes into view, and closing it puts the list back", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
    const feed = new LiveFeed();
    feed.add(Array.from({ length: 50 }, (_, i) => message(i + 1)));
    feed.publish({ state: "open" });
    list(feed);
    await click(rows()[3]!);
    await settle(4);
    expect(log().scrollTop).toBe(3 * 28);
    await click(rows().find((r) => r.getAttribute("aria-expanded") === "true")!);
    expect(log().scrollTop).toBe(0);
    await add(feed, message(51));
    expect(texts()[0]).toBe("message 51");
    height.mockRestore();
  });

  test("a row opens under itself with its id, and stays in place while others come", async () => {
    const feed = new LiveFeed();
    feed.add([message(1, { text: "plain <b>text</b>", id: "evt_1" }), message(2)]);
    feed.publish({ state: "open" });
    list(feed);
    await click(rows()[1]!);
    await settle(4);
    const open = document.querySelector<HTMLElement>("[data-testid=message-open]")!;
    expect(open.querySelector("[role=combobox]")!.parentElement!.textContent).toContain("Event id evt_1");
    expect(open.textContent).toContain("Raw text");
    expect(rows()[1]!.getAttribute("aria-expanded")).toBe("true");
    await add(feed, message(3));
    expect(texts()).toEqual(["message 2", "plain <b>text</b>"]);
    await click(rows()[1]!);
    expect(document.querySelector("[data-testid=message-open]")).toBeNull();
    expect(texts()[0]).toBe("message 3");
  });

  test("saves what it shows, oldest first: events with time, type and id, lines as they came", async () => {
    const events = new LiveFeed();
    events.add([message(1, { kind: "a", id: "1" }), message(2, { kind: "b" })]);
    events.publish({ state: "open" });
    list(events);
    await type(document.querySelector<HTMLInputElement>("input[aria-label='Search messages']")!, "message 1");
    await typed();
    await click(button("Save to a file"));
    expect(saved).toEqual([{ name: "events.jsonl", text: `${JSON.stringify({ at: new Date(AT + 1).toISOString(), type: "a", id: "1", text: "message 1" })}\n` }]);
    cleanup();
    const lines = new LiveFeed();
    lines.add([message(1, { text: '{"a":1}' }), message(2, { text: '{"a":2}' })]);
    lines.publish({ state: "open" });
    list(lines);
    await click(button("Save to a file"));
    expect(saved[1]!.text).toBe('{"a":1}\n{"a":2}\n');
  });

  test("Clear empties it and the connection goes on", async () => {
    const feed = new LiveFeed();
    feed.add([message(1)]);
    feed.publish({ state: "open" });
    list(feed);
    await click(button("Clear the list"));
    expect(document.body.textContent).toContain("No message in the list");
    await add(feed, message(2));
    expect(texts()).toEqual(["message 2"]);
  });

  test("a hidden tab goes on collecting without drawing, and has it all when it shows", async () => {
    const feed = new LiveFeed();
    feed.publish({ state: "open" });
    list(feed, { active: false });
    await add(feed, message(1));
    expect(rows()).toHaveLength(0);
    cleanup();
    list(feed);
    expect(texts()).toEqual(["message 1"]);
  });

  test("each way a connection ends is said in words", () => {
    const say: Record<LiveEnd, string> = {
      ended: "The API ended the connection",
      closed: "You disconnected",
      page: "The page that read it was closed",
      lost: "The connection to the API was cut: reset by peer",
      tooLarge: "The API sent a message larger than 4 MiB",
      unreadable: "The answer could not be read: reset by peer",
      idle: "Nothing was sent for 30 minutes",
      length: "It was open for 12 hours, the longest time allowed",
      access: "Your access to this API changed",
      changed: "The settings of this API changed",
      disconnected: "The API was disconnected or deleted in Mightyconsole",
      reconnect: "Reconnecting did not work: reset by peer",
      stopping: "Mightyconsole is restarting",
      unclaimed: "The page did not take the answer in time",
      limit: "Too many connections were open",
    };
    for (const [ended, words] of Object.entries(say) as [LiveEnd, string][]) {
      const feed = new LiveFeed();
      feed.add([{ dir: "note", at: AT, what: { kind: "closed", closed: closed(ended, { why: "reset by peer" }) } }]);
      feed.publish({ state: "over" });
      list(feed);
      expect(document.querySelector("[data-testid=live-note]")!.textContent).toBe(`09:42:00.005${words}`);
      cleanup();
    }
  });
});

// ---- The request's page --------------------------------------------------------------------------

const ENV = [
  { id: "staging", name: "staging", baseUrl: "https://pay.example/v1" },
  { id: "prod", name: "production", baseUrl: "https://pay.example/v1", protected: true },
];
const PROFILE = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://pay.example/docs" }, environments: ENV }, secrets: {}, extras: {} } as unknown as ProfileRecord;

function page({ offer, contentType = "text/event-stream", active = "staging", history = [], method = "GET" }: { offer?: Partial<ApiLiveOffer>; contentType?: string; active?: string; history?: object[]; method?: string } = {}) {
  const s = stream();
  const calls: [string, Record<string, unknown>][] = [];
  const out = {
    status: 200, reason: "OK", headers: [{ name: "content-type", value: contentType }], body: { base64: "", bytes: 0, cut: false }, url: "https://pay.example/v1/events", environment: active,
    credential: { whose: "none" }, unencrypted: false, replaced: [], cookiesSet: [], inHistory: true, rules: [],
    live: { liveId: "L1", protocol: contentType.includes("ndjson") ? "ndjson" : "sse", write: false, reconnects: false, notRun: false, ...offer },
    timeline: { requestLine: "GET /v1/events HTTP/1.1", requestHeaders: [], bytesOut: 0, responseLine: "HTTP/1.1 200 OK", timings: { connectMs: 1, firstByteMs: 2, totalMs: 3 }, hops: [], dynamic: [] },
  };
  const send = (name: string) => async (input: Record<string, unknown>) => (calls.push([name, input]), out);
  const open = (name: string) => (input: Record<string, unknown>) => (calls.push([name, input]), s.call);
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "human:oidc:carol", title: "Payments", infoVersion: "1", endpoints: 1 }] }),
        index: async () => ({ version: 1, title: "Payments", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        endpoint: async ({ key }: { key: string }) => ({ version: 1, key, method, path: "/events", pathParameters: [], operation: {}, refs: {}, leftOut: [], external: [] }),
      },
      prefs: { get: async () => ({ activeEnvironment: active, environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false }) },
      requests: {
        list: async () => ({ items: [] }),
        save: async (input: { request: object }) => (calls.push(["save", input]), { ...input.request, id: "r9", etag: "e9", createdAt: 1, updatedAt: 1, findings: [] }),
        get: async () => ({ inherited: { auth: { kind: "none" }, headers: [], variables: {} }, fit: { match: { state: "attached" }, marks: [] } }),
      },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      history: { list: async () => (calls.push(["history", {}]), { entries: history }) },
      send: { read: send("read"), write: send("write") },
      live: { openRead: open("openRead"), openWrite: open("openWrite"), close: async (input: Record<string, unknown>) => (calls.push(["close", input]), s.end(closed("closed")), {}) },
    },
  };
  return { s, calls, client, names: () => calls.map(([n]) => n) };
}

async function shown(p: ReturnType<typeof page>, params: Record<string, unknown> = { endpoint: "GET /events" }) {
  apiTreeData.load({ profile: PROFILE, connId: "c1", client: p.client as never });
  await settle(8);
  const live: (string | undefined)[] = [];
  const actions: { stop?: () => void } = {};
  const props = { profile: PROFILE, connId: "c1", client: p.client, active: true, note, navigate: (to: { params: Record<string, unknown> }) => step(to.params), openTab: () => undefined, useTabActions: (h: object) => void Object.assign(actions, h), onLive: (l: { status: string } | null) => live.push(l?.status) };
  let step!: (at: Record<string, unknown>) => void;
  const element = (at: Record<string, unknown>) => <RequestTab {...({ ...props, tab: { id: "t1", params: at } } as unknown as Parameters<typeof RequestTab>[0])} />;
  const { useState } = await import("react");
  function Tab() {
    const [at, setAt] = useState(params);
    step = setAt;
    return element(at);
  }
  const view = render(<Tab />);
  await settle(8);
  return { live, actions, step: (at: Record<string, unknown>) => act(async () => step(at)), unmount: view.unmount };
}
const press = async (name: string | RegExp) => {
  await click([...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent?.trim() ?? ""))) ?? null);
  await rest();
};
const part = async (name: string) => {
  await click([...document.querySelectorAll("[role=tab]")].filter((b) => b.textContent?.startsWith(name)).at(-1) ?? null);
  await settle(3);
};
const state = () => document.querySelector("[data-testid=live-state]")?.textContent;

describe("a request whose answer goes on", () => {
  test("connecting, open and ended; Disconnect stands in the place of Send, and the list stays", async () => {
    const p = page();
    const tab = await shown(p);
    await press("Send");
    expect(p.calls.slice(-2).map(([n, i]) => [n, i["liveId"]])).toEqual([["read", undefined], ["openRead", "L1"]]);
    expect(state()).toBe("Connecting");
    expect(named("Send")).toBeNull();
    p.s.push(OPENED);
    await rest();
    expect(state()).toBe("Open");
    expect(document.body.textContent).toContain("Connected. No message yet");
    p.s.push(event(1, { kind: "payment.created", id: "evt_1" }));
    await rest();
    expect(document.body.textContent).toContain("1 message");
    expect(tab.live.at(-1)).toBe("live");
    expect(await axeViolations()).toEqual([]);
    // Mod+Enter sends nothing while it is open.
    await act(async () => void document.querySelector("h2 input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })));
    expect(p.names().filter((n) => n === "read")).toHaveLength(1);
    await press("Disconnect");
    expect(p.names().at(-1)).toBe("close");
    expect(state()).toBe("Ended");
    expect(document.querySelector("[data-testid=live-note]")!.textContent).toContain("You disconnected");
    expect(texts()).toEqual(['{"n":1}']);
    expect(named("Send")).not.toBeNull();
    expect(tab.live.at(-1)).toBe("ended");
  });

  test("a write is taken with the write procedure", async () => {
    const p = page({ offer: { write: true }, method: "POST" });
    await shown(p, { endpoint: "POST /events" });
    await press("Send");
    expect(p.names()).toContain("openWrite");
    expect(p.names()).not.toContain("openRead");
  });

  test("cut and error have their own words", async () => {
    for (const [ended, word] of [["lost", "Cut"], ["reconnect", "Cut"], ["tooLarge", "Error"], ["idle", "Ended"]] as const) {
      const p = page();
      await shown(p);
      await press("Send");
      p.s.push(OPENED);
      p.s.end(closed(ended));
      await rest();
      expect(state()).toBe(word);
      cleanup();
      release("c1");
    }
  });

  test("reconnecting: why it broke, which attempt and after which event", async () => {
    const p = page({ offer: { reconnects: true } });
    await shown(p);
    await press("Send");
    p.s.push(OPENED, event(1, { id: "evt_01931" }), { event: "reconnecting", attempt: 2, waitMs: 3000, why: "connection reset" });
    await rest();
    expect(state()).toBe("Reconnecting");
    const notes = [...document.querySelectorAll("[data-testid=live-note]")].map((n) => n.textContent!.slice(12));
    expect(notes).toEqual(["Connecting again, attempt 2 of 10, after event evt_01931", "The connection broke: connection reset"]);
    p.s.push(OPENED);
    await rest();
    expect(state()).toBe("Open");
  });

  test("scripts that did not run are told once; nothing is when there were none", async () => {
    const p = page({ offer: { notRun: true } });
    await shown(p);
    await press("Send");
    expect(document.querySelector("[data-testid=not-run]")!.textContent).toContain("Scripts did not run");
    expect([...document.querySelectorAll("[role=tab]")].some((x) => x.textContent?.startsWith("Tests"))).toBe(false);
    cleanup();
    release("c1");
    await shown(page());
    await press("Send");
    expect(document.querySelector("[data-testid=not-run]")).toBeNull();
  });

  test("refused at my limit: the number and the way to my connections; at the server's: only the number", async () => {
    const mine = page({ offer: { refused: "you have 5 connections open", full: { mine: true, most: 5 } } });
    const refuse = (p: ReturnType<typeof page>) => {
      const read = p.client.api.send.read;
      p.client.api.send.read = async (input) => {
        const out = await read(input);
        const { liveId: _none, ...live } = out.live;
        return { ...out, live } as typeof out;
      };
    };
    refuse(mine);
    await shown(mine);
    const other = following();
    await press("Send");
    expect(mine.names()).not.toContain("openRead");
    expect(document.querySelector("[data-testid=live-refused]")!.textContent).toContain("5 connections are open, and that is the limit for one person. Close one first.");
    expect(named("Send")).not.toBeNull();
    await press("Show open connections");
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.textContent).toContain("Payment events");
    expect(dialog.textContent).toContain("4 more are open in other tabs or windows");
    expect(await axeViolations()).toEqual([]);
    await click(button("Disconnect Payment events"));
    expect(other.calls.at(-1)![0]).toBe("close");
    other.s.end(closed("closed"));
    await rest();
    expect(dialog.textContent).toContain("No connection is open in this window.");
    // Opened again, it does not take the one that ended here for one of another window.
    await press("Close");
    await press("Show open connections");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("4 more are open in other tabs or windows");
    cleanup();
    release("c1");
    const server = page({ offer: { refused: "x", full: { mine: false, most: 50 } } });
    refuse(server);
    await shown(server);
    await press("Send");
    expect(document.querySelector("[data-testid=live-refused]")!.textContent).toContain("50 connections are open on the server");
    expect(named("Show open connections")).toBeNull();
  });

  test("closing the tab or a step to another request leaves the connection", async () => {
    const p = page();
    const tab = await shown(p);
    await press("Send");
    p.s.push(OPENED);
    await rest();
    expect(p.s.cancelled()).toBe(0);
    tab.unmount();
    expect(p.s.cancelled()).toBe(1);
    release("c1");
    const q = page();
    const at = await shown(q);
    await press("Send");
    await at.step({ endpoint: "GET /other" });
    await settle(6);
    expect(q.s.cancelled()).toBe(1);
    expect(document.querySelector("[data-testid=message-list]")).toBeNull();
  });

  describe("a step to another request while a send waits", () => {
    /** Sends that answer when the test says so. */
    function held(p: ReturnType<typeof page>) {
      const sends: { answer(more?: object): void; fail(e: unknown): void; signal: AbortSignal; input: Record<string, unknown> }[] = [];
      const wait = (go: (input: Record<string, unknown>) => Promise<unknown>) =>
        ((input: Record<string, unknown>, { signal }: { signal: AbortSignal }) =>
          new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(new RpcError("Cancelled", "cancelled", { local: true })));
            sends.push({ answer: (more) => void go(input).then((out) => resolve({ ...(out as object), ...more })), fail: reject, signal, input });
          })) as never;
      p.client.api.send.read = wait(p.client.api.send.read);
      p.client.api.send.write = wait(p.client.api.send.write);
      return sends;
    }
    const ORDINARY = { live: undefined };
    const status = () => document.querySelector("[data-testid=response-status]")?.textContent;
    const lines = () => document.querySelector("[data-testid=lines]")!.textContent;
    function Lines() {
      return <pre data-testid="lines">{useConsole("c1").map((l) => `${l.kind} ${l.text}`).join("\n")}</pre>;
    }
    beforeEach(() => forget("c1"));

    test("a write goes on: its answer shows nowhere but in the console, and a stream it opened is closed", async () => {
      const p = page({ method: "POST", offer: { write: true } });
      const sends = held(p);
      render(<Lines />);
      const at = await shown(p, { endpoint: "POST /events" });
      await press("Send");
      await at.step({ endpoint: "POST /other" });
      await settle(8);
      expect(sends[0]!.signal.aborted).toBe(false);
      expect(named("Send")).not.toBeNull();
      sends[0]!.answer();
      await rest();
      expect(p.calls.filter(([n]) => n === "close").map(([, i]) => i)).toEqual([{ connId: "c1", liveId: "L1" }]);
      expect(p.names()).not.toContain("openWrite");
      expect(document.querySelector("[data-testid=message-list]")).toBeNull();
      expect(lines()).toContain("sent POST https://pay.example/v1/events · 200 OK");
    });

    test("an old send never writes over the newer one of the new page, whether it answers or fails", async () => {
      const p = page({ method: "POST" });
      const sends = held(p);
      render(<Lines />);
      const at = await shown(p, { endpoint: "POST /events" });
      await press("Send");
      await at.step({ endpoint: "POST /second" });
      await settle(8);
      await press("Send");
      await at.step({ endpoint: "POST /third" });
      await settle(8);
      await press("Send");
      expect(sends).toHaveLength(3);
      sends[0]!.answer({ ...ORDINARY, status: 201, reason: "Old" });
      sends[1]!.fail(new RpcError("Unavailable", "the old one failed"));
      await rest();
      // Still waiting for its own.
      expect(status()).toBeUndefined();
      expect(named("Send")!.disabled).toBe(true);
      expect(document.body.textContent).not.toContain("Not sent");
      expect(lines()).toContain("201 Old");
      expect(lines()).toContain("the old one failed");
      sends[2]!.answer({ ...ORDINARY, status: 202, reason: "New" });
      await rest();
      expect(status()).toBe("202 New");
    });

    test("until the other request has loaded, neither Send nor its keys send the old one again", async () => {
      const p = page({ method: "POST" });
      const sends = held(p);
      const at = await shown(p, { endpoint: "POST /events" });
      const endpoint = p.client.api.spec.endpoint;
      let load = () => {};
      p.client.api.spec.endpoint = async (input) => {
        await new Promise<void>((r) => (load = r));
        return endpoint(input);
      };
      await press("Send");
      await at.step({ endpoint: "POST /other" });
      await act(async () => void (document.querySelector("h2 input") ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })));
      const early = named("Send");
      if (early) await click(early);
      expect(sends).toHaveLength(1);
      load();
      await settle(8);
      await press("Send");
      expect(sends).toHaveLength(2);
      expect(sends[1]!.input["request"]).toMatchObject({ endpoint: "POST /other" });
    });

    test("back at the request, its History lists the send once the answer that is not shown has come", async () => {
      const history: object[] = [];
      const p = page({ method: "POST", history });
      const sends = held(p);
      const at = await shown(p, { endpoint: "POST /events" });
      // An earlier answer, so that the History part can be open.
      await press("Send");
      sends[0]!.answer(ORDINARY);
      await rest();
      await press("Send");
      await at.step({ endpoint: "POST /other" });
      await settle(8);
      await at.step({ endpoint: "POST /events" });
      await settle(8);
      await part("History");
      await settle(4);
      expect(document.body.textContent).not.toContain("201 Created");
      history.push({ id: "h1", at: AT, method: "POST", url: "https://pay.example/v1/events", environment: "staging", endpoint: "POST /events", status: 201, reason: "Created", totalMs: 12, bytesIn: 0, hasResponse: false });
      sends[1]!.answer({ ...ORDINARY, status: 201, reason: "Created" });
      await rest();
      expect(document.body.textContent).toContain("201 Created");
    });

    test("Send and save to a file, then a step: the next plain send saves nothing", async () => {
      const p = page();
      const sends = held(p);
      const at = await shown(p);
      await click(button("More ways to send"));
      await settle(4);
      await click([...document.querySelectorAll("[role=menuitem]")].find((e) => e.textContent?.includes("to a file")) ?? null);
      await settle(4);
      expect(sends).toHaveLength(1);
      await at.step({ endpoint: "GET /other" });
      await settle(8);
      await press("Send");
      sends[1]!.answer(ORDINARY);
      await rest();
      expect(status()).toBe("200 OK");
      sends[0]!.answer(ORDINARY);
      await rest();
      expect(saved).toEqual([]);
    });

    test("closing the tab still aborts it", async () => {
      const p = page();
      const sends = held(p);
      const tab = await shown(p);
      await press("Send");
      tab.unmount();
      expect(sends[0]!.signal.aborted).toBe(true);
    });

    test("the first save of the request is no step: the answer shows", async () => {
      const p = page({ method: "POST", offer: { write: true } });
      const sends = held(p);
      await shown(p, { endpoint: "POST /events" });
      await press("Send");
      await press("Save");
      await settle(8);
      expect(p.names()).toContain("save");
      sends[0]!.answer();
      await rest();
      expect(p.names()).toContain("openWrite");
      expect(p.names()).not.toContain("close");
      expect(state()).toBe("Connecting");
    });

    test("a question that is open goes with the step, and one that comes later is not asked", async () => {
      const asks = () => new RpcError("InvalidArgument", "refused", { details: { kind: "Invalid", field: "answers", names: ["Order number"] } });
      const p = page({ method: "POST" });
      const sends = held(p);
      const at = await shown(p, { endpoint: "POST /events" });
      await press("Send");
      sends[0]!.fail(asks());
      await settle(5);
      expect(document.querySelector("[role=dialog]")!.textContent).toContain("Order number");
      await at.step({ endpoint: "POST /other" });
      await settle(8);
      expect(document.querySelector("[role=dialog]")).toBeNull();
      await press("Send");
      await at.step({ endpoint: "POST /events" });
      await settle(8);
      sends[1]!.fail(asks());
      await settle(5);
      expect(document.querySelector("[role=dialog]")).toBeNull();
      expect(sends).toHaveLength(2);
    });

    test("the confirmation of a write to a protected environment goes with the step", async () => {
      const p = page({ method: "POST", active: "prod" });
      const sends = held(p);
      const at = await shown(p, { endpoint: "POST /events" });
      await press("Send");
      expect(document.querySelector("[role=alertdialog]")!.textContent).toContain("production");
      await at.step({ endpoint: "POST /other" });
      await settle(8);
      expect(document.querySelector("[role=alertdialog]")).toBeNull();
      expect(sends).toHaveLength(0);
    });

    test("a send that waits for its delay is not made of the other request", async () => {
      const p = page({ method: "POST" });
      const at = await shown(p, { endpoint: "POST /events" });
      await click(button("More ways to send"));
      await settle(4);
      await click([...document.querySelectorAll("[role=menuitem]")].find((e) => e.textContent?.includes("after a delay")) ?? null);
      await settle(4);
      await press("Start");
      expect(document.querySelector("[data-testid=send-plan]")).not.toBeNull();
      await at.step({ endpoint: "POST /other" });
      await settle(4);
      expect(document.querySelector("[data-testid=send-plan]")).toBeNull();
    });

    test("a body that could not be saved to its file says so in the console, not on the other page", async () => {
      const p = page();
      const sends = held(p);
      // The save reads first; then the response, which stays as it is.
      const reads: ((e: unknown) => void)[] = [];
      Object.assign(p.client.api, { response: { read: () => new Promise((_, reject) => reads.push(reject)) } });
      render(<Lines />);
      const at = await shown(p);
      await click(button("More ways to send"));
      await settle(4);
      await click([...document.querySelectorAll("[role=menuitem]")].find((e) => e.textContent?.includes("to a file")) ?? null);
      await settle(4);
      sends[0]!.answer({ ...ORDINARY, body: { base64: "", bytes: 9, cut: false, responseId: "R1" } });
      await rest();
      await at.step({ endpoint: "GET /other" });
      await settle(8);
      reads[0]!(new Error("the answer is gone"));
      await rest();
      const other = document.body.textContent!.replace(lines()!, "");
      expect(other).not.toContain("the answer is gone");
      expect(lines()).toContain("error events.txt · the answer is gone");
      expect(saved).toEqual([]);
    });
  });

  test("an answer that failed shows its status beside the connection; one that did not shows only the connection", async () => {
    const p = page({ contentType: "application/x-ndjson" });
    const read = p.client.api.send.read;
    p.client.api.send.read = async (input) => ({ ...(await read(input)), status: 500, reason: "Internal Server Error" });
    await shown(p);
    await press("Send");
    p.s.push(OPENED);
    await rest();
    const status = () => document.querySelector("[data-testid=response-status]");
    expect(status()!.textContent).toBe("500 Internal Server Error");
    expect(status()!.className).toContain("text-danger-fg");
    expect(document.querySelector("[data-testid=live-state]")!.className).not.toContain("text-success-fg");
    p.s.end(closed("ended"));
    await rest();
    expect(status()!.textContent).toBe("500 Internal Server Error");
    cleanup();
    release("c1");
    const q = page();
    await shown(q);
    await press("Send");
    expect(status()).toBeNull();
  });

  test("another part of the response and back: the filter is as it was", async () => {
    const p = page();
    await shown(p);
    await press("Send");
    p.s.push(OPENED, event(1), event(2));
    await rest();
    await type(document.querySelector<HTMLInputElement>("input[aria-label='Search messages']")!, '"n":2');
    await typed();
    await part("Timeline");
    await part("Messages");
    expect(texts()).toEqual(['{"n":2}']);
  });

  test("a finite answer of lines is a document again: whole, in its order, to read, copy and save", async () => {
    const p = page({ contentType: "application/x-ndjson" });
    await shown(p);
    await press("Send");
    p.s.push(OPENED, event(1), event(2));
    await rest();
    expect(button("Show as text")).toBeNull();
    p.s.end(closed("ended"));
    await rest();
    await click(button("Show as text"));
    await settle(4);
    await press("Save to a file");
    const text = saved.at(-1)!;
    expect(text.name).toBe("events.json");
    await press("Show as a list");
    expect(texts()).toEqual(['{"n":2}', '{"n":1}']);
  });

  test("history says how a connection went", async () => {
    const entry = { id: "h1", at: AT, method: "GET", url: "https://pay.example/v1/events", environment: "staging", endpoint: "GET /events", status: 200, reason: "OK", totalMs: 12, bytesIn: 0, hasResponse: false, live: closed("lost", { why: "reset", messagesIn: 10 }) };
    const p = page({ history: [entry] });
    await shown(p);
    await part("History");
    await settle(4);
    expect(document.querySelector("table[aria-label='My sends']")!.textContent).toContain("2 min");
    expect(document.querySelector("table[aria-label='My sends']")!.textContent).toContain("The connection to the API was cut: reset · 10 messages");
  });

  test("history says of a lost WebSocket what its list said", async () => {
    const entry = { id: "h1", at: AT, method: "GET", url: "https://pay.example/v1/events", environment: "staging", endpoint: "GET /events", status: 101, reason: "Switching Protocols", totalMs: 12, bytesIn: 0, hasResponse: false, live: closed("lost", { why: "WebSocket protocol error", messagesIn: 10 }) };
    const p = page({ history: [entry] });
    await shown(p);
    await part("History");
    await settle(4);
    const row = document.querySelector("table[aria-label='My sends']")!.textContent!;
    expect(row).toContain("The connection was lost without a close (1006) · 10 messages");
    expect(row).not.toContain("WebSocket protocol error");
  });

  test("Reconnect is a setting, off at first, and says when it cannot be", async () => {
    const p = page({ active: "prod" });
    await shown(p);
    await part("Settings");
    const reconnect = () => [...document.querySelectorAll<HTMLElement>("[role=switch]")].at(-1)!;
    expect(reconnect().getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("After an event stream breaks, up to 10 times");
    await click(reconnect());
    expect(document.body.textContent).toContain("Only for a GET without scripts, outside protected environments");
    await press(/^Send$/);
    expect((p.calls.find(([n]) => n === "read")![1]["request"] as { settings: object }).settings).toEqual({ reconnect: true });
  });

  test("in Vietnamese, and with every message from the catalogue", async () => {
    await useLanguage("vi");
    const p = page({ offer: { notRun: true } });
    await shown(p);
    await press("Gửi");
    p.s.push(OPENED, event(1, { kind: "ping" }));
    await rest();
    for (const words of ["Đang mở", "Ngắt kết nối", "Mọi loại", "1 message", "Script không chạy"]) expect(document.body.textContent).toContain(words);
    p.s.end(closed("ended"));
    await rest();
    expect(document.body.textContent).toContain("API đã kết thúc kết nối");
    cleanup();
    release("c1");
    await useLanguage("pseudo");
    const q = page();
    await shown(q);
    await press(/Send/);
    q.s.push(OPENED, event(1));
    q.s.end(closed("idle"));
    await rest();
    const bare = [...document.querySelectorAll("[data-testid=message-list] *, [data-testid=live-state]")].filter((e) => e.children.length === 0 && /[a-z]{3}/i.test(e.textContent ?? "") && !/[⟦⟧]/.test(e.textContent ?? ""));
    expect(bare.map((e) => e.textContent)).toEqual([]);
  });
});
