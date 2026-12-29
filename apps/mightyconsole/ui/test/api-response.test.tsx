// A response's formats, Preview, History and Compare (DOC-30 §3.8.5, §3.16, OQ 23, OQ 92; mockup
// s-format, s-html, s-more, s-history, s-compare).
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ApiHistoryEntry } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { textAs } from "@/tools/api/formats";
import { previewDocument } from "@/tools/api/preview";
import { isSendOf } from "@/tools/api/RequestHistory";
import { RequestTab } from "@/tools/api/RequestTab";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, cleanup, click, render, settle, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  vi.unstubAllGlobals();
  await useLanguage("en");
});

const BASE = "https://payments.staging.example/api";
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { environments: [{ id: "staging", name: "staging", baseUrl: BASE }] }, secrets: {}, extras: {} };
const entry = (id: string, more: Partial<ApiHistoryEntry> = {}): ApiHistoryEntry => ({ id, at: Date.UTC(2026, 11, 9, 10, 42), environment: "staging", method: "GET", url: `${BASE}/receipt`, request: "r1", status: 200, reason: "OK", totalMs: 61, bytesOut: 10, bytesIn: 12, credential: { whose: "none" }, hasResponse: true, ...more });
const REQUEST = { id: "r1", kind: "request", name: "Receipt", endpoint: null, method: "GET", path: "/receipt", params: [], headers: [], auth: { kind: "inherit" }, variables: {} };
const PREFS = { activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: true };
const BODIES: Record<string, string> = { h3: '{"id":2}', h2: '{"id":1}' };

async function open(type: string, body: string, params: Record<string, unknown> = { request: "r1" }) {
  const opened: unknown[] = [];
  const got: string[] = [];
  const out = {
    status: 200, reason: "OK", headers: [{ name: "content-type", value: type }], body: { base64: btoa(body), bytes: body.length, cut: false }, url: `${BASE}/receipt`, environment: "staging", credential: { whose: "none" },
    unencrypted: false, replaced: [], cookiesSet: [], inHistory: true, rules: [], timeline: { requestLine: "", requestHeaders: [], bytesOut: 1, responseLine: "", timings: { connectMs: 1, firstByteMs: 2, totalMs: 3 }, redirects: [], hops: [], dynamic: [] },
  };
  const entries = [entry("h3"), entry("h2", { status: 201, reason: "Created" }), entry("h1", { status: 400, reason: "Bad Request", hasResponse: false }), entry("other", { request: "r2", status: 500 })];
  const client = {
    api: {
      spec: { versions: async () => ({ current: 0, versions: [] }), index: async () => null, endpoint: async () => null, sync: async () => ({ outcome: "unchanged", at: 1 }) },
      prefs: { get: async () => PREFS, set: async () => PREFS },
      requests: { list: async () => ({ items: [] }), get: async () => ({ request: { ...REQUEST, etag: "1" }, inherited: { headers: [], variables: {} }, fit: { match: { state: "notInSpec" }, marks: [] } }) },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      cookies: { list: async () => ({ cookies: [] }) },
      history: {
        list: async () => ({ entries }),
        get: async ({ id }: { id: string }) => {
          got.push(id);
          const e = entries.find((x) => x.id === id)!;
          return { entry: e, request: REQUEST, requestLine: "", requestHeaders: [], tests: [], responseHeaders: e.hasResponse ? [{ name: "content-type", value: "application/json" }] : [], ...(e.hasResponse ? { bodyBase64: btoa(BODIES[id]!) } : {}) };
        },
      },
      send: { read: async () => out },
    },
  };
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(8);
  const props = { profile: p, connId: "c1", client, tab: { kind: "api.request", params }, note: (e: unknown) => ({ title: String(e) }), navigate: () => undefined, openTab: (o: unknown) => opened.push(o) };
  render(<RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />);
  await settle(8);
  return { opened, got };
}
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name) ?? null;
const tab = (name: string) => [...document.querySelectorAll("[role=tab]")].filter((b) => b.textContent?.startsWith(name)).at(-1) ?? null;
const send = async () => (await click(button("Send")), await settle(8));
const pane = () => document.querySelector("section[aria-label=Response]")!;

test("a SOAP fault is said before the XML; an answer without one has no alert (DOC-41 §6)", async () => {
  const soap = (inner: string) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${inner}</s:Body></s:Envelope>`;
  await open("text/xml; charset=utf-8", soap("<s:Fault><faultcode>s:Client</faultcode><faultstring>Invoice 9 does not exist.</faultstring></s:Fault>"));
  await click(button("Send"));
  await settle(8);
  expect(document.querySelector("[data-testid=soap-fault]")?.textContent).toBe("SOAP fault: s:ClientInvoice 9 does not exist.");
  expect(textAs("xml", new TextEncoder().encode("<a><b>1</b></a>"))).toBe("<a>\n  <b>1</b>\n</a>");
  expect(textAs("xml", new TextEncoder().encode("<a>one <b>1</b></a>"))).toBe("<a>one <b>1</b></a>");
  cleanup();
  release("c1");
  await open("text/xml", soap("<Ok/>"));
  await click(button("Send"));
  await settle(8);
  expect(document.querySelector("[data-testid=soap-fault]")).toBeNull();
  expect(document.body.textContent).toContain("XML");
});

describe("the body", () => {
  test("HTML shows as its source; Preview is a frame with no permission and its own policy", async () => {
    await open("text/html", '<h2>Receipt</h2><script>parent.x = 1</script>');
    await send();
    expect(document.querySelector("iframe")).toBeNull();
    expect(pane().textContent).toContain("HTML");
    await click(button("Preview"));
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("src")).toBeNull();
    expect(frame.getAttribute("srcdoc")).toBe(previewDocument('<h2>Receipt</h2><script>parent.x = 1</script>'));
    expect(frame.getAttribute("srcdoc")).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">/);
    // Sent again, it starts from the source.
    await send();
    expect(document.querySelector("iframe")).toBeNull();
  });

  test("an image is a blob in an img; a type that is not an image has no Preview", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
    await open("image/svg+xml", "<svg/>");
    await send();
    await click(button("Preview"));
    expect(pane().querySelector("img")?.getAttribute("src")).toBe("blob:x");
    expect(document.querySelector("iframe")).toBeNull();
    cleanup();
    release("c1");
    await open("application/pdf", "%PDF");
    await send();
    expect(button("Preview")).toBeNull();
  });

  test("Copy takes the text of the format; Clear empties the pane", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => void copied.push(s) } });
    await open("text/plain", "hello");
    await send();
    await click(button("Copy"));
    await settle(2);
    expect(copied).toEqual(["hello"]);
    expect(pane().textContent).toContain("Copied");
    await click(button("More for the response"));
    await click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent?.includes("Clear the response")) ?? null);
    expect(pane().textContent).toContain("No response yet");
  });
});

describe("this request's history", () => {
  test("only its own sends; two kept ones compare, the older first; a row opens the send", async () => {
    const { opened, got } = await open("text/plain", "hello");
    await click(tab("History"));
    await settle(4);
    const rows = [...pane().querySelectorAll("tbody tr")];
    expect(rows.map((r) => r.querySelector("[role=checkbox]")?.getAttribute("aria-label"))).toEqual(["Compare 200 OK", "Compare 201 Created", "Compare 400 Bad Request"]);
    expect(await axeViolations(pane() as HTMLElement)).toEqual([]);
    expect((button("Compare") as HTMLButtonElement).disabled).toBe(true);
    await click(pane().querySelector("[aria-label='Compare 201 Created']"));
    await click(pane().querySelector("[aria-label='Compare 200 OK']"));
    await click(button("Compare"));
    await settle(4);
    expect(got.sort()).toEqual(["h2", "h3"]);
    const heads = pane().textContent!;
    expect(heads).toContain("1 difference");
    expect(heads.indexOf("201 Created")).toBeLessThan(heads.indexOf("200 OK"));
    await click(button("Back to history"));
    await click(button("Open 400 Bad Request"));
    expect(opened).toEqual([{ kind: "api.request", params: { history: "h1", name: "GET /receipt" }, title: "GET /receipt" }]);
  });

  test("a send opened from history shows its kept response, body and headers only", async () => {
    await open("text/plain", "hello", { history: "h2" });
    expect(document.querySelector("[data-testid=response-status]")?.textContent).toBe("201 Created");
    expect(document.querySelector("[data-testid=kept-response]")).not.toBeNull();
    expect([...pane().querySelectorAll("[role=tab]")].map((x) => /^\w+/.exec(x.textContent ?? "")?.[0])).toEqual(["Body", "Headers", "History"]);
    cleanup();
    release("c1");
    await open("text/plain", "hello", { history: "h1" });
    expect(pane().textContent).toContain("This response was not kept.");
  });

  test("which sends are a request's", () => {
    const saved = { id: "r1", endpoint: "GET /a", method: "GET", path: "/a" };
    expect(isSendOf(entry("x", { endpoint: "GET /a" }), saved)).toBe(true);
    expect(isSendOf(entry("x", { request: "r2", endpoint: "GET /a" }), saved)).toBe(false);
    const { request: _, ...unsaved } = entry("x", { endpoint: "GET /a" });
    expect(isSendOf(unsaved, saved)).toBe(true);
    expect(isSendOf(entry("x", { endpoint: "GET /b" }), { ...saved, id: null })).toBe(false);
    const { request: _r, ...typed } = entry("x", { url: `${BASE}/receipt?a=/b`, endpoint: "GET /receipt" });
    expect(isSendOf(typed, { endpoint: null, method: "GET", path: "/receipt" })).toBe(true);
    expect(isSendOf(typed, { endpoint: null, method: "POST", path: "/receipt" })).toBe(false);
  });
});
