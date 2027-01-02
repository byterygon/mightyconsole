// A WebSocket request on the request's page (DOC-41 §7; mockup api-protocols w-*): who may connect and
// what is asked first, the message in the editor and the saved ones, what a message needs before it
// leaves and why it did not, the list both ways, and how the API closed it.
import { RpcError, type StreamCall } from "@byterygon/ambidex";
import { act, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import { LeaveGuardContext } from "@/app/leave-guard";
import { describeError } from "@/app/messages";
import { Toast } from "@/components/ui/toast";
import type { ApiItemDraft, ApiWebsocketMessage, LiveClosed, LiveEnd, Me } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { RequestTab } from "@/tools/api/RequestTab";
import { placeLabel } from "@/tools/api/secrets";
import { shapeOf, snippet } from "@/tools/api/snippets";
import { apiTreeData, release } from "@/tools/api/state";
import { bytesOfText, closeMeaning, closeOf, closeWords, closedWell, goodNames, inFormat, namesOf, typedOf, wrongWith } from "@/tools/api/websocket";
import { fake as monaco } from "../../../../packages/ui/test/fakes/monaco.ts";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byRole, cleanup, click, editorArea, key, render, settle, type, useLanguage, waitFor } from "./support/render";

const streams: Stream[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  release("c1");
  for (const s of streams.splice(0)) s.end("closed");
  await settle(2);
  monaco.reset();
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://s.example/v1" };
const PROD = { id: "prod", name: "production", baseUrl: "https://p.example/v1", protected: true };
const VIEWER = { user: "human:oidc:bob", displayName: "Bob", roles: [{ role: "viewer", scope: null, via: "direct" }], permissions: [{ perm: "api.read", everywhere: true, scope: [] }], workspaces: [], groups: [] } as unknown as Me;
const AT = new Date(2026, 11, 29, 9, 42, 0, 5).getTime();
const SAVED: ApiWebsocketMessage[] = [
  { name: "Subscribe", group: "Prices", format: "text", text: '{"op":"subscribe"}' },
  { name: "Place an order", group: "Orders", format: "text", text: '{"op":"order","n":"{{?How many}}"}' },
  { name: "Ping", format: "hex", text: "08 96 01" },
];
const refusal = (message: string, { field, names, kind = "Invalid" }: { field?: string; names?: string[]; kind?: string } = {}) => new RpcError(kind === "Forbidden" ? "PermissionDenied" : "InvalidArgument", message, { correlation_id: "c-1", details: { kind, system: "api", message, retryable: false, ...(field ? { field } : {}), ...(names ? { names } : {}) } });
const out = (more: object = {}) => ({ status: 101, reason: "Switching Protocols", headers: [], body: { base64: "", bytes: 0, cut: false }, url: "https://s.example/v1/feed", environment: "staging", credential: { whose: "none" }, unencrypted: false, replaced: [], cookiesSet: [], inHistory: true, rules: [], timeline: { requestLine: "GET /v1/feed HTTP/1.1", requestHeaders: [], bytesOut: 1, responseLine: "HTTP/1.1 101 Switching Protocols", timings: { connectMs: 1, firstByteMs: 1, totalMs: 2 }, hops: [], dynamic: [] }, ...more });

interface Stream {
  call: StreamCall<LiveClosed, Uint8Array>;
  push(...lines: object[]): void;
  end(ended: LiveEnd, more?: Partial<LiveClosed>): void;
}
function stream(): Stream {
  const queue: Uint8Array[] = [];
  let wake: () => void = () => undefined;
  let over = false;
  let resolve!: (v: LiveClosed) => void;
  const result = new Promise<LiveClosed>((r) => (resolve = r));
  const call = {
    result,
    cancel: () => ((over = true), wake()),
    async *chunks() {
      for (;;) {
        const next = queue.shift();
        if (next) yield next;
        else if (over) return;
        else await new Promise<void>((r) => (wake = r));
      }
    },
  } as unknown as StreamCall<LiveClosed, Uint8Array>;
  const it: Stream = {
    call,
    push: (...lines) => (queue.push(new TextEncoder().encode(lines.map((l) => `${JSON.stringify(l)}\n`).join(""))), wake()),
    end: (ended, more = {}) => (resolve({ ended, durationMs: 4000, messagesIn: 1, bytesIn: 4, messagesOut: 1, bytesOut: 4, reconnects: 0, ...more }), (over = true), wake()),
  };
  streams.push(it);
  return it;
}
const rest = async () => {
  await act(async () => void (await new Promise((r) => setTimeout(r, 130))));
  await settle(2);
};

interface Given {
  me?: Me;
  active?: string;
  params?: Record<string, unknown>;
  draft?: Partial<ApiItemDraft>;
  messages?: ApiWebsocketMessage[];
  send?: (input: Record<string, unknown>) => unknown;
  message?: (input: Record<string, unknown>) => unknown;
  /** What the end of an upload waits for. */
  uploaded?: () => Promise<unknown>;
}
async function open({ me, active = "staging", params = { request: "w1" }, draft = {}, messages = SAVED, send, message, uploaded }: Given = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const guards = new Map<object, boolean>();
  const request = { id: "w1", kind: "request", name: "Price feed", method: "GET", path: "/feed", protocol: "websocket", params: [], headers: [], auth: { kind: "none" }, variables: {}, after: [], websocket: { subprotocols: ["v2.feed"], messages }, etag: "e", createdAt: 1, updatedAt: 1, ...draft };
  let n = 0;
  let files = 0;
  const live = { liveId: "", protocol: "websocket", write: true, takesMessages: true, notRun: false };
  const called = (name: string, answer: (input: Record<string, unknown>) => unknown) => async (input: Record<string, unknown>) => (calls.push([name, input]), answer(input));
  const client = {
    api: {
      schema: { versions: async () => ({ versions: [] }) },
      spec: { versions: async () => ({ versions: [] }), endpoint: async () => Promise.reject(new Error("not in the spec")) },
      prefs: { get: async () => ({ activeEnvironment: active, variables: {}, favourites: [], recent: [] }), set: async () => ({ activeEnvironment: active, variables: {}, favourites: [], recent: [] }) },
      requests: {
        list: async () => ({ items: [] }),
        get: async ({ id }: { id: string }) => ({ request: { ...request, id, ...(id === "w1" ? {} : { name: "Another", websocket: { subprotocols: [], messages: [] } }) }, inherited: { headers: [], variables: {}, variablesFrom: {} }, fit: { match: { state: "notInSpec" }, marks: [], more: false } }),
        save: async (input: Record<string, unknown>) => (calls.push(["save", input]), { ...request, ...(JSON.parse(JSON.stringify(input["request"], (k, v) => (k === "uploadId" ? undefined : v))) as object), id: "w1", etag: "e2", updatedAt: 2, findings: [] }),
        parseCurl: called("parseCurl", () => ({})),
      },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      send: { read: called("read", () => out()), write: called("write", (input) => send?.(input) ?? out({ environment: input["environment"], live: { ...live, liveId: `L${++n}` } })) },
      live: { openWrite: (input: Record<string, unknown>) => (calls.push(["openWrite", input]), stream().call), close: called("close", () => (streams.at(-1)!.end("closed"), {})), message: called("message", (input) => message?.(input) ?? { number: 1 }) },
      uploads: { start: async ({ size }: { size: number }) => ({ uploadId: "u1", partBytes: Math.max(1, size) }), part: async () => ({}), finish: async () => (await uploaded?.(), { uploadId: `u${++files}`, fileName: "frame.bin", size: 3 }), abort: async () => ({}) },
    },
  };
  const profile = { id: "01API", tool: "api", version: 1, name: "prices", createdAt: "", updatedAt: "", fields: { environments: [STAGING, PROD] }, secrets: {}, extras: {} } as unknown as ProfileRecord;
  apiTreeData.load({ profile, connId: "c1", client: client as never });
  await settle(8);
  const props = { profile, connId: "c1", client, active: true, note: describeError, navigate: () => undefined, openTab: () => undefined, updateProfile: async () => undefined, useTabActions: () => undefined, onLive: () => undefined };
  let go: (params: Record<string, unknown>) => void = () => undefined;
  function Shell() {
    const [at, setAt] = useState(params);
    go = setAt;
    const tab = <RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} tab={{ id: "t1", params: at } as unknown as Parameters<typeof RequestTab>[0]["tab"]} />;
    return <LeaveGuardContext.Provider value={(k, dirty) => void guards.set(k, dirty)}>{me ? <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>{tab}</AccessProvider> : tab}</LeaveGuardContext.Provider>;
  }
  render(
    <Toast>
      <Shell />
    </Toast>,
  );
  await waitFor(() => document.querySelector("[role=tablist]") !== null, "the page");
  await settle(8);
  return { calls, guarded: () => [...guards.values()].some(Boolean), go: (to: Record<string, unknown>) => act(async () => go(to)), last: (name: string) => calls.filter(([c]) => c === name).at(-1)?.[1] };
}
const button = (name: string) => byRole("button", name) as HTMLButtonElement | null;
const off = (b: HTMLElement | null) => b!.hasAttribute("disabled") || b!.getAttribute("aria-disabled") === "true";
const connect = async () => {
  await click(button("Connect"));
  await settle(8);
  streams.at(-1)!.push({ event: "opened", answer: {} });
  await rest();
};
const sendIt = async () => {
  await click(button("Send message"));
  await rest();
};
const error = () => document.querySelector("[data-testid=message-error]")?.textContent;
const list = () => document.querySelector("[data-testid=response]")?.textContent ?? "";
const saved = (name: string) => byRole("button", name, document.querySelector("section[aria-label='Saved messages']")!);
const choose = async (file: File) => {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  input.focus();
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle(12);
};
const FRAME = new File([new Uint8Array([8, 150, 1])], "frame.bin");
const pick = async (name: string) => {
  await click(byRole("combobox", "Message type"));
  await click(byRole("option", name));
};

describe("the request", () => {
  test("a new one is a GET to a path, with messages in the place of a body and no scripts", async () => {
    const { last } = await open({ params: { new: "", websocket: true } });
    const parts = [...document.querySelectorAll("[aria-label='Parts of the request'] [role=tab]")].map((x) => x.textContent);
    expect(parts).toEqual(["Message", "Params", "Auth", "Headers", "Variables", "Docs", "Settings"]);
    expect(byRole("combobox", "Method")).toBeNull();
    expect(button("Send")).toBeNull();
    await connect();
    expect(last("write")).toMatchObject({ protectedConfirmed: null, request: { method: "GET", path: "/", endpoint: null, protocol: "websocket", websocket: { subprotocols: [], messages: [] } } });
    expect(last("write")!["request"]).not.toHaveProperty("body");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a wss:// address of the environment is its path; a curl command is only text", async () => {
    const { calls, last } = await open();
    const url = byRole("textbox", "Path and query") as HTMLInputElement;
    await type(url, "wss://s.example/v1/ticks?from=1");
    await connect();
    expect(last("write")).toMatchObject({ request: { path: "/ticks", params: [expect.objectContaining({ name: "from", value: "1" })] } });
    expect(calls.some(([c]) => c === "parseCurl")).toBe(false);
  });

  test("its settings are the subprotocols, marked on the tab, and what a handshake has; a wrong name is told at the field", async () => {
    await open();
    await click(byRole("tab", /^Settings/));
    const field = document.querySelector<HTMLInputElement>("[role=tabpanel] input")!;
    expect(document.querySelector("[role=tab] [aria-label='Not the default']")).not.toBeNull();
    expect(field.value).toBe("v2.feed");
    await type(field, "v2.feed, v1 feed");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby")!)!.textContent).toContain("At most 16, each once");
    await type(field, "v2.feed, v1.feed,");
    expect(field.value).toBe("v2.feed, v1.feed,");
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    const panel = field.closest("[role=tabpanel]")!.textContent!;
    expect(panel).not.toContain("Follow redirects");
    expect(panel).not.toContain("Reconnect");
    expect(panel).toContain("Send cookies");
  });

  test("scripts written before are shown with the word that they do not run", async () => {
    await open({ draft: { scripts: { before: "mc.log(1)", after: "", on: true } as never } });
    await click(byRole("tab", /^Scripts/));
    expect(document.querySelector("[role=tabpanel]")!.textContent).toContain("Scripts and rules do not run for a WebSocket.");
  });
});

describe("connecting", () => {
  test("one button connects, disconnects and connects again, and nothing connects by itself", async () => {
    const { calls } = await open();
    const it = button("Connect")!;
    it.focus();
    await connect();
    expect(it.isConnected && it.textContent!.trim()).toBe("Disconnect");
    expect(document.activeElement).toBe(it);
    expect(list()).toContain("Connected to wss://s.example/v1/feed");
    await click(it);
    await rest();
    expect(calls.filter(([c]) => c === "close")).toHaveLength(1);
    expect(it.textContent!.trim()).toBe("Reconnect");
    expect(document.activeElement).toBe(it);
    await rest();
    expect(calls.filter(([c]) => c === "write")).toHaveLength(1);
    await click(it);
    await settle(8);
    expect(calls.filter(([c]) => c === "write")).toHaveLength(2);
  });

  test("a viewer sees why it is off, at the button and at the message", async () => {
    const { calls } = await open({ me: VIEWER });
    expect(off(button("Connect"))).toBe(true);
    expect(document.querySelector("[data-testid=may-not-connect]")!.textContent).toContain("Opening a WebSocket needs api.write on prices");
    expect(off(button("Send message"))).toBe(true);
    await key("Enter", { ctrlKey: true }, editorArea("Message"));
    await settle(4);
    expect(calls.some(([c]) => c === "write" || c === "read")).toBe(false);
    expect(document.body.textContent).not.toContain("Connect to send messages");
  });

  test("a protected environment asks once, at opening; each message after that does not", async () => {
    const { calls, last } = await open({ active: "prod" });
    await click(button("Connect"));
    const asks = byRole("alertdialog")!;
    expect(asks.textContent).toContain("Connect to production?");
    expect(asks.textContent).toContain("wss://p.example/v1/feed");
    expect(asks.textContent).toContain("Messages sent on this connection do not ask again.");
    expect(calls.some(([c]) => c === "write")).toBe(false);
    await click(byRole("button", "Connect to production", asks));
    await settle(8);
    expect(last("write")).toMatchObject({ environment: "prod", protectedConfirmed: true });
    streams.at(-1)!.push({ event: "opened", answer: {} });
    await rest();
    expect(document.querySelector("[data-testid=sends-to]")!.textContent).toContain("Sends to production");
    await sendIt();
    expect(byRole("alertdialog")).toBeNull();
    expect(last("message")).toMatchObject({ liveId: "L1", text: SAVED[0]!.text });
    // The next connection asks again.
    await click(button("Disconnect"));
    await rest();
    await click(button("Reconnect"));
    expect(byRole("alertdialog")).not.toBeNull();
    expect(calls.filter(([c]) => c === "write")).toHaveLength(1);
  });

  test("a refused handshake is shown like any answer, with what did not run and no tests", async () => {
    await open({ send: () => out({ status: 403, reason: "Forbidden", notRun: true, body: { base64: btoa("no"), bytes: 2, cut: false } }) });
    await click(button("Connect"));
    await rest();
    expect(document.querySelector("[data-testid=handshake-refused]")!.textContent).toContain("s.example answered 403 Forbidden instead of opening a WebSocket.");
    expect(document.querySelector("[data-testid=not-run]")!.textContent).toContain("Scripts and rules do not run for a WebSocket.");
    expect(byRole("tab", /^Tests/)).toBeNull();
    expect(button("Connect")).not.toBeNull();
  });

  test("an API that cannot be reached and a refused field keep the request in view", async () => {
    const { calls } = await open({ send: () => Promise.reject(calls.length < 2 ? refusal("connection refused", { kind: "Connect" }) : refusal("Sec-WebSocket-Key is set by the handshake", { field: "request.headers.Sec-WebSocket-Key" })) });
    await click(button("Connect"));
    await rest();
    expect(document.querySelector("[data-testid=send-error]")!.textContent).toContain("connection refused");
    await click(button("Connect"));
    await rest();
    expect(document.querySelector("[data-testid=send-error]")!.textContent).toContain("Sec-WebSocket-Key is set by the handshake");
  });
});

describe("a message", () => {
  test("needs a connection, and says so", async () => {
    await open();
    expect(off(button("Send message"))).toBe(true);
    expect(document.getElementById(button("Send message")!.getAttribute("aria-describedby")!)!.textContent).toBe("Connect first");
  });

  test("is listed once it left, as it was written, before an answer that was faster", async () => {
    const { last } = await open({
      message: async () => {
        streams.at(-1)!.push({ event: "message", number: 1, at: AT, text: '{"ok":1}', bytes: 8 });
        await new Promise((r) => setTimeout(r, 20));
        return { number: 1 };
      },
    });
    await connect();
    await type(editorArea("Message")!, '{"k":"{{token}}"}');
    await sendIt();
    expect(last("message")).toEqual({ connId: "c1", liveId: "L1", text: '{"k":"{{token}}"}', format: "text" });
    const text = list();
    // The newest is on top.
    expect(text.indexOf('{"ok":1}')).toBeGreaterThan(-1);
    expect(text.indexOf("{{token}}")).toBeGreaterThan(text.indexOf('{"ok":1}'));
    expect(error()).toBeUndefined();
  });

  test("goes with Ctrl+Enter, one at a time; before the connection the same keys connect", async () => {
    let let_go: () => void = () => undefined;
    const { calls } = await open({ message: () => new Promise((r) => (let_go = () => r({ number: 1 }))) });
    await key("Enter", { ctrlKey: true }, editorArea("Message"));
    await settle(8);
    expect(calls.filter(([c]) => c === "write")).toHaveLength(1);
    streams.at(-1)!.push({ event: "opened", answer: {} });
    await rest();
    await key("Enter", { ctrlKey: true }, editorArea("Message"));
    await key("Enter", { ctrlKey: true }, editorArea("Message"));
    await settle(4);
    expect(calls.filter(([c]) => c === "message")).toHaveLength(1);
    let_go();
    await settle(4);
  });

  test("asks its questions each time, and gives the answers to nothing else", async () => {
    const { calls, last } = await open({ message: (input) => (input["answers"] ? { number: 1 } : Promise.reject(refusal("a question is open", { field: "answers", names: ["How many"] }))) });
    await connect();
    await click(saved("Place an order"));
    for (const many of ["3", "5"]) {
      await sendIt();
      await type(byRole("textbox", "How many", byRole("dialog")!) as HTMLInputElement, many);
      await click(byRole("button", "Send", byRole("dialog")!));
      await rest();
      expect(last("message")!["answers"]).toEqual({ "How many": { value: many, hide: false } });
    }
    expect(calls.filter(([c]) => c === "message")).toHaveLength(4);
    expect(calls.filter(([c, i]) => c === "write" && "answers" in i)).toHaveLength(0);
  });

  test("a question goes with its connection", async () => {
    const { calls } = await open({ message: () => Promise.reject(refusal("a question is open", { field: "answers", names: ["How many"] })) });
    await connect();
    await sendIt();
    expect(byRole("dialog")).not.toBeNull();
    await act(async () => streams.at(-1)!.end("ended"));
    await rest();
    expect(byRole("dialog")).toBeNull();
    expect(calls.filter(([c]) => c === "message")).toHaveLength(1);
  });

  test("an error of one that is still out when another request comes is not shown there", async () => {
    let fail: (e: unknown) => void = () => undefined;
    const { go } = await open({ message: () => new Promise((_, no) => (fail = no)) });
    await connect();
    await type(editorArea("Message")!, "mine");
    await sendIt();
    await go({ request: "w2" });
    await settle(8);
    await act(async () => fail(refusal("too large", { field: "text" })));
    await settle(4);
    expect(error()).toBeUndefined();
    expect(editorArea("Message")!.value).toBe("");
  });

  test.each([
    [refusal("x", { field: "vaults" }), "Save it in the request, then connect again."],
    [refusal("the variable b has no value", { field: "text" }), "the variable b has no value"],
    [refusal("120 a minute", { kind: "Limit" }), "120 a minute"],
    [refusal("needs api.write", { kind: "Forbidden" }), "needs api.write"],
  ])("that was refused stays in the editor, with the reason above it (%#)", async (e, words) => {
    const { guarded } = await open({ message: () => Promise.reject(e) });
    await connect();
    await type(editorArea("Message")!, "{{b}}");
    await sendIt();
    expect(error()).toContain(words);
    expect(document.querySelector("[data-testid=message-error]")!.getAttribute("role")).toBe("alert");
    expect(editorArea("Message")!.value).toBe("{{b}}");
    expect(guarded()).toBe(true);
    // Typing on takes the old reason away.
    await type(editorArea("Message")!, "b");
    expect(error()).toBeUndefined();
  });

  test("bytes are written as hex or Base64, and wrong ones are told before they leave", async () => {
    const { calls, last } = await open();
    await connect();
    await click(saved("Ping"));
    await click(byRole("button", "Base64"));
    expect(editorArea("Message")!.value).toBe("CJYB");
    await type(editorArea("Message")!, "CJY");
    await sendIt();
    expect(error()).toContain("Not Base64");
    await click(byRole("button", "Hex"));
    await type(editorArea("Message")!, "08 9");
    await sendIt();
    expect(error()).toContain("Not hex");
    expect(calls.some(([c]) => c === "message")).toBe(false);
    await type(editorArea("Message")!, "08 96 01");
    await sendIt();
    expect(last("message")).toMatchObject({ format: "hex", text: "08 96 01" });
    expect(list()).toContain("08 96 01");
  });

  test("a file goes by its name, one over 1 MiB is not uploaded, and one the server dropped is asked for again", async () => {
    let gone = false;
    const { last } = await open({ message: () => (gone ? Promise.reject(refusal("no such upload", { field: "uploadId" })) : { number: 1 }) });
    await connect();
    await pick("Binary");
    await click(button("From a file…"));
    await sendIt();
    expect(error()).toBe("Choose a file to send.");
    await choose(new File([new Uint8Array((1 << 20) + 1)], "big.bin"));
    expect(document.body.textContent).toContain("A message has at most 1 MiB.");
    await choose(new File([new Uint8Array([8, 150, 1])], "frame.bin"));
    expect(document.activeElement).toBe(button("Type it instead"));
    await sendIt();
    expect(last("message")).toMatchObject({ uploadId: "u1", text: "", format: "hex" });
    expect(list()).toContain("frame.bin");
    gone = true;
    await sendIt();
    expect(error()).toBe("The server no longer has frame.bin. Choose it again.");
    expect(document.querySelector("input[type=file]")).not.toBeNull();
  });
});

describe("bytes and files", () => {
  test("Base64 on several lines is listed as the bytes it is", async () => {
    await open();
    await connect();
    await pick("Binary");
    await click(byRole("button", "Base64"));
    const bytes = Array.from({ length: 900 }, (_, n) => n % 256);
    const lines = btoa(String.fromCharCode(...bytes)).replace(/.{56}/g, "$&\n");
    await type(editorArea("Message")!, lines);
    await sendIt();
    expect(list()).toContain("00 01 02 03");
    expect(list()).toContain("900 B");
  });

  test.each([["hex", "08 "], ["base64", "AAAA"]] as const)("several MiB of %s are too large, not silence", async (format, unit) => {
    const { calls } = await open({ messages: [{ name: "Big", format, text: unit.repeat(6 << 20) }] });
    await connect();
    await sendIt();
    expect(error()).toBe("A message has at most 1 MiB.");
    expect(calls.some(([c]) => c === "message")).toBe(false);
  });

  test("bytes that are no text stay bytes, with the reason", async () => {
    await open({ messages: [{ name: "Bytes", format: "hex", text: "ff fe" }] });
    await pick("Plain text");
    expect(error()).toBe("These bytes are not UTF-8 text, so they stay as they are.");
    expect(editorArea("Message")!.value).toBe("ff fe");
    expect(button("Hex")).not.toBeNull();
  });

  test("what is not JSON gets no error mark: anything may be sent", async () => {
    await open();
    monaco.markers = [{}];
    await act(async () => monaco.report([{ owner: "json", startLineNumber: 1, startColumn: 1, message: "Value expected", severity: 8 }]));
    expect(monaco.markers).toEqual([]);
  });

  test("the most a file may have is told before one is chosen", async () => {
    await open();
    await pick("Binary");
    await click(button("From a file…"));
    expect(document.querySelector("[role=tabpanel]:not([hidden])")!.textContent).toContain("A message has at most 1 MiB.");
    expect(document.getElementById(document.querySelector("input[type=file]")!.getAttribute("aria-describedby")!)!.textContent).toBe("A message has at most 1 MiB.");
  });

  test.each([
    ["message", {}, "Message"],
    ["body", { protocol: null as never, body: { mediaType: "multipart/form-data", text: "", form: [{ name: "f", value: "", file: null }] } }, /^Body/],
  ] as const)("a file that fails while another part is open says so on the way back (%s)", async (what, draft, part) => {
    let fail: (e: Error) => void = () => undefined;
    await open({ messages: [], draft: draft as never, uploaded: () => new Promise((_, no) => (fail = no)) });
    if (what === "message") {
      await pick("Binary");
      await click(button("From a file…"));
    } else await click(byRole("tab", part));
    await choose(FRAME);
    await click(byRole("tab", /^Headers/));
    await act(async () => fail(new Error("the disk is full")));
    await settle(8);
    await click(byRole("tab", part));
    expect(document.querySelector("[role=tabpanel]:not([hidden]) [role=alert]")?.textContent).toBe("the disk is full");
  });

  const slow = async (more: Given = {}) => {
    const waits: (() => void)[] = [];
    const it = await open({ messages: [], ...more, uploaded: () => new Promise<void>((r) => waits.push(r)) });
    return { ...it, arrives: async () => (await act(async () => waits.shift()!()), await settle(8)) };
  };

  test("a file still on its way comes back to the message after a look at another part", async () => {
    const { arrives } = await slow();
    await pick("Binary");
    await click(button("From a file…"));
    await choose(FRAME);
    await click(byRole("tab", /^Headers/));
    await arrives();
    await click(byRole("tab", "Message"));
    expect(document.querySelector("[role=tabpanel]:not([hidden])")!.textContent).toContain("frame.bin");
  });

  test("one that comes late goes into nothing else: another request, or what is typed instead", async () => {
    const { arrives, go } = await slow();
    await pick("Binary");
    await click(button("From a file…"));
    await choose(FRAME);
    await click(button("Type it instead"));
    await type(editorArea("Message")!, "08");
    await arrives();
    expect(editorArea("Message")!.value).toBe("08");
    await click(button("From a file…"));
    await choose(FRAME);
    await go({ request: "w2" });
    await settle(8);
    await arrives();
    expect(button("Type it instead")).toBeNull();
    expect(editorArea("Message")!.value).toBe("");
  });

  test("nor into the file of a saved message chosen in the meantime", async () => {
    const { arrives } = await slow({ messages: [{ name: "Kept", format: "hex", text: "", file: { fileName: "kept.bin", size: 9 } }] });
    await click(button("Type it instead"));
    await click(button("From a file…"));
    await choose(FRAME);
    await click(saved("Kept"));
    await arrives();
    const panel = document.querySelector("[role=tabpanel]:not([hidden])")!.textContent!;
    expect(panel).toContain("kept.bin");
    expect(panel).not.toContain("frame.bin");
  });

  test("a request's body takes its file the same way: nothing changed in the meantime is undone", async () => {
    const { arrives, last, go } = await slow({ draft: { protocol: null as never, body: { mediaType: "multipart/form-data", text: "", form: [{ name: "f", value: "", file: null }] } } });
    await click(byRole("tab", /^Body/));
    await choose(FRAME);
    const url = byRole("textbox", "Path and query") as HTMLInputElement;
    await click(byRole("tab", /^Headers/));
    await type(url, "/feed2");
    await arrives();
    await click(button("Save"));
    await settle(8);
    expect(last("save")!["request"]).toMatchObject({ path: "/feed2", body: { form: [{ name: "f", file: { fileName: "frame.bin" } }] } });
    await click(byRole("tab", /^Body/));
    await click(button("Remove frame.bin"));
    await choose(FRAME);
    await go({ request: "w2" });
    await settle(8);
    const calls = JSON.stringify(last("save"));
    await arrives();
    await click(byRole("tab", /^Body/));
    expect(document.body.textContent).not.toContain("frame.bin");
    expect(JSON.stringify(last("save"))).toBe(calls);
  });
});

describe("the list", () => {
  const search = async (text: string) => {
    await type(document.querySelector<HTMLInputElement>("input[aria-label='Search messages']")!, text);
    await rest();
    await rest();
    return document.querySelectorAll("[role=log] button[data-place]").length;
  };

  test("bytes are found from the start of a byte, once typing pauses", async () => {
    await open();
    await connect();
    streams.at(-1)!.push({ event: "message", number: 1, at: AT, text: btoa("\x12\x34"), binary: true, bytes: 2 }, { event: "message", number: 2, at: AT, text: "23", bytes: 2 });
    await rest();
    expect(await search("23")).toBe(1);
    expect(await search("12 34")).toBe(1);
    expect(await search("34")).toBe(1);
    await type(document.querySelector<HTMLInputElement>("input[aria-label='Search messages']")!, "zz");
    expect(document.querySelectorAll("[role=log] button[data-place]")).toHaveLength(1);
  });

  test("its file says which messages were kept as they were written, and in which format", async () => {
    const files: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => (files.push(b as Blob), "blob:x"));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await open({ messages: [{ name: "Hex", format: "hex", text: "08 {{n}}" }] });
    await connect();
    await sendIt();
    await click(button("Save to a file"));
    expect(JSON.parse(await files[0]!.text())).toMatchObject({ direction: "sent", asWritten: true, format: "hex", text: "08 {{n}}" });
  });

  test("a message that left is told beside the button while the list is held", async () => {
    await open();
    await connect();
    const left = () => document.querySelector("[data-testid=message-left]")!;
    expect(left().getAttribute("role")).toBe("status");
    expect(left().textContent).toBe("");
    await sendIt();
    expect(left().textContent!.trim()).toBe("Sent");
    await type(editorArea("Message")!, "next");
    expect(left().textContent).toBe("");
  });
});

describe("saved messages", () => {
  test("a file has to be chosen before it is saved, and one chosen anew is not the saved one", async () => {
    const { last } = await open({ messages: [] });
    await pick("Binary");
    await click(button("From a file…"));
    expect(off(button("Save this message…"))).toBe(true);
    await choose(FRAME);
    await click(button("Save this message…"));
    await type(byRole("dialog")!.querySelector("input")!, "Frame");
    await click(byRole("button", "Add", byRole("dialog")!));
    expect(saved("Frame")!.getAttribute("aria-current")).toBe("true");
    await click(button("Save"));
    await settle(8);
    expect(last("save")).toBeDefined();
    expect(saved("Frame")!.getAttribute("aria-current")).toBe("true");
    await click(button("Remove frame.bin"));
    await choose(FRAME);
    expect(saved("Frame")!.getAttribute("aria-current")).toBeNull();
  });

  test("stand in their groups; a click puts one in the editor and sends nothing", async () => {
    const { calls } = await open();
    const section = document.querySelector("section[aria-label='Saved messages']")!;
    expect([...section.querySelectorAll("h4")].map((h) => h.textContent)).toEqual(["Prices", "Orders"]);
    expect(editorArea("Message")!.value).toBe(SAVED[0]!.text);
    await connect();
    await click(saved("Place an order"));
    expect(editorArea("Message")!.value).toBe(SAVED[1]!.text);
    expect(saved("Place an order")!.getAttribute("aria-current")).toBe("true");
    expect(calls.some(([c]) => c === "message")).toBe(false);
  });

  test("one does not take the place of a message that was neither sent nor saved without a word", async () => {
    const { guarded } = await open();
    expect(guarded()).toBe(false);
    await type(editorArea("Message")!, "typed");
    expect(guarded()).toBe(true);
    await click(saved("Ping"));
    expect(byRole("alertdialog")!.textContent).toContain("It was not sent or saved.");
    await click(byRole("button", "Cancel", byRole("alertdialog")!));
    expect(editorArea("Message")!.value).toBe("typed");
    await connect();
    await sendIt();
    expect(guarded()).toBe(false);
    await click(saved("Ping"));
    expect(byRole("alertdialog")).toBeNull();
    expect(editorArea("Message")!.value).toBe("08 96 01");
  });

  test("nor the one behind the file picker, with a file or without", async () => {
    const { guarded } = await open();
    await connect();
    await pick("Binary");
    await type(editorArea("Message")!, "0a0b0c");
    await click(button("From a file…"));
    expect(guarded()).toBe(true);
    await click(saved("Ping"));
    expect(byRole("alertdialog")).not.toBeNull();
    await click(byRole("button", "Cancel", byRole("alertdialog")!));
    await choose(FRAME);
    await sendIt();
    expect(guarded()).toBe(true);
    await click(button("Type it instead"));
    await sendIt();
    await click(button("From a file…"));
    expect(guarded()).toBe(false);
    await choose(FRAME);
    await sendIt();
    // Both were sent by now.
    expect(guarded()).toBe(false);
  });

  test("what is typed stays while another part is open", async () => {
    await open();
    await type(editorArea("Message")!, "typed");
    await click(byRole("tab", /^Headers/));
    await click(byRole("tab", "Message"));
    expect(editorArea("Message")!.value).toBe("typed");
  });

  test("one is saved with a name and a group, renamed, replaced and deleted, with the request", async () => {
    const { last } = await open();
    await type(editorArea("Message")!, "typed");
    await click(button("Save this message…"));
    const dialog = byRole("dialog")!;
    expect(off(byRole("button", "Add", dialog))).toBe(true);
    await type(dialog.querySelector("input")!, "  Mine ");
    await type(byRole("combobox", "Group (optional)", dialog) as HTMLInputElement, "Prices");
    await click(byRole("button", "Add", dialog));
    expect(saved("Mine")!.getAttribute("aria-current")).toBe("true");
    const menu = async (name: string, item: string) => {
      await click(button(`More actions for ${name}`));
      await click(byRole("menuitem", item));
      await settle(4);
    };
    await menu("Ping", "Replace with the editor's text");
    await menu("Subscribe", "Rename…");
    await type(byRole("dialog")!.querySelector("input")!, "Start");
    await click(byRole("button", "Apply", byRole("dialog")!));
    await menu("Place an order", "Delete");
    expect(document.activeElement).not.toBe(document.body);
    await click(button("Save"));
    await settle(8);
    expect((last("save")!["request"] as ApiItemDraft).websocket!.messages).toEqual([
      { ...SAVED[0], name: "Start" },
      { name: "Ping", format: "text", text: "typed" },
      { name: "Mine", group: "Prices", format: "text", text: "typed" },
    ]);
  });

  test("no more than the server keeps", async () => {
    await open({ messages: Array.from({ length: 200 }, (_, n) => ({ name: `m${n}`, format: "text" as const, text: "x" })) });
    await click(button("Save this message…"));
    await type(byRole("dialog")!.querySelector("input")!, "one more");
    expect(byRole("dialog")!.textContent).toContain("A request keeps at most 200 messages.");
    expect(off(byRole("button", "Add", byRole("dialog")!))).toBe(true);
  });
});

describe("how it ends", () => {
  test("the API's close says its code, what it means and the API's own words", async () => {
    await open();
    await connect();
    streams.at(-1)!.push({ event: "message", number: 1, at: AT, text: "AAE=", binary: true, bytes: 2 }, { event: "answered", answer: { closeCode: 1008, closeReason: "token expired" } });
    streams.at(-1)!.end("ended", { why: "1008 token expired" });
    await rest();
    expect(list()).toContain("Closed by the API: 1008, policy violation · token expired");
    expect(list()).toContain("00 01");
    expect(button("Reconnect")).not.toBeNull();
    expect(off(button("Send message"))).toBe(true);
  });

  test("a connection that was lost says so once, without the words of the library", async () => {
    await open();
    await connect();
    streams.at(-1)!.push({ event: "answered", answer: { closeCode: 1006, closeReason: "" } });
    streams.at(-1)!.end("lost", { why: "WebSocket protocol error" });
    await rest();
    expect(list()).toContain("The connection was lost without a close (1006)");
    expect(document.querySelector("[data-testid=live-note]")!.textContent).not.toContain("WebSocket protocol error");
    // The reason is read out with the state; the server's words stand in a line of their own.
    expect(document.querySelector("[role=status]:has([data-testid=live-state])")!.textContent).toBe("Cut. The connection was lost without a close (1006)");
    expect(document.querySelector("[data-testid=lost-why]")!.textContent).toBe("WebSocket protocol error");
  });

  test("each code has its meaning, and the three that are never sent too", () => {
    for (const code of [1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014]) expect(closeWords(code, "")).toBe(`Closed by the API: ${code}, ${closeMeaning(code)}`);
    for (const code of [1005, 1006, 1015]) expect(closeWords(code, "")).toContain(`(${code})`);
    expect(closeWords(4001, "bye")).toBe("Closed by the API: 4001, a code of its own · bye");
    expect([1000, 1001, 1005, 1006, 1008, 4000].filter(closedWell)).toEqual([1000, 1001, 1005]);
    const end = (ended: LiveEnd, why?: string): LiveClosed => ({ ended, durationMs: 1, messagesIn: 0, bytesIn: 0, messagesOut: 0, bytesOut: 0, reconnects: 0, ...(why ? { why } : {}) });
    // As history keeps it.
    expect(closeOf(end("ended", "1008 token expired"))).toEqual({ code: 1008, reason: "token expired" });
    expect(closeOf(end("ended", "1000"))).toEqual({ code: 1000, reason: "" });
    expect(closeOf(end("lost", "1006"))).toBeUndefined();
    expect(closeOf(end("ended"))).toBeUndefined();
  });
});

describe("what is written", () => {
  test("bytes of each format, and the same bytes in another", () => {
    expect(bytesOfText("text", "giá")).toBe(4);
    expect(bytesOfText("hex", "08 96\n01")).toBe(3);
    expect(bytesOfText("hex", "0")).toBeNull();
    expect(bytesOfText("base64", "CJYB")).toBe(3);
    expect(bytesOfText("base64", "CJ==")).toBe(1);
    expect(bytesOfText("base64", "C=JY")).toBeNull();
    const text = { format: "text", text: "giá", as: "json" } as const;
    expect(inFormat(inFormat(inFormat(text, "hex"), "base64"), "text")).toEqual(text);
    // Nothing is lost when it cannot be: bytes that are no text, a variable, a half-typed byte.
    expect(inFormat({ format: "hex", text: "ff", as: "json" }, "text")).toBeNull();
    expect(inFormat({ format: "text", text: "{{a}}", as: "json" }, "hex").text).toBe("{{a}}");
    expect(inFormat({ format: "hex", text: "f", as: "json" }, "base64").text).toBe("f");
  });

  test("its size is known only without variables; its colour is guessed from how it starts", () => {
    expect(wrongWith({ format: "text", text: "x".repeat((1 << 20) + 1), as: "json" })).toBe("A message has at most 1 MiB.");
    expect(wrongWith({ format: "hex", text: "{{bytes}}", as: "json" })).toBeNull();
    expect(wrongWith({ format: "text", text: "", as: "json" })).toBeNull();
    expect([" {}", "[1]", "<a/>", "hi", ""].map((text) => typedOf({ name: "m", format: "text", text }).as)).toEqual(["json", "json", "xml", "plaintext", "json"]);
  });

  test("subprotocols are tokens, each once", () => {
    expect(namesOf(" a , ,b,")).toEqual(["a", "b"]);
    expect([["a", "b.c~1"], [], ["a", "a"], ["a b"], ["é"], ["x".repeat(129)], Array.from({ length: 17 }, (_, n) => `n${n}`)].map(goodNames)).toEqual([true, true, false, false, false, false, false]);
  });

  test("as a command it is websocat, with the credential as a placeholder; a finding names its message", () => {
    const draft = { kind: "request", name: "Feed", method: "GET", path: "/feed", protocol: "websocket", params: [{ in: "query", name: "from", value: "1", sendAnyway: false }], headers: [{ name: "X-It's", value: "a" }], auth: { kind: "inherit" }, variables: {}, after: [], websocket: { subprotocols: ["v2", "v1"], messages: SAVED } } as unknown as ApiItemDraft;
    expect(snippet("websocat", shapeOf(draft, "https://s.example/v1"))).toBe("websocat 'wss://s.example/v1/feed?from=1' \\\n  --protocol 'v2, v1' \\\n  -H='X-It'\\''s: a' \\\n  -H='Authorization: Bearer <token>'");
    expect(placeLabel(draft, { place: "websocket.messages.1.text" } as never)).toBe("message Place an order");
  });
});

test.each(["vi", "pseudo"] as const)("in %s every word of the page is translated", async (language) => {
  await useLanguage(language);
  await open();
  await click(document.querySelector("[aria-haspopup=menu]"));
  const text = document.body.textContent!;
  if (language === "vi") {
    expect(text).toContain("Hãy kết nối trước");
    expect(text).toContain("Gửi message");
    expect(text).toContain("Message đã lưu");
  } else expect(leftovers(document.body, [...DATA, ..."Price feed staging WS https s.example wss v1 Subscribe Prices Place an order Orders Ping op subscribe How many".split(" ")])).toEqual([]);
});
