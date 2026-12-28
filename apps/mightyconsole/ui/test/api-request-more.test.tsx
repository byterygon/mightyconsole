// The rest of a request's parts (TSK-397; mockup api-request r-vars, r-send, p-form, p-headers,
// p-settings, p-docs): variables completed in the URL, settings and leaving a header out, notes and
// tags, several files in one field, and the rarer ways to send.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ApiFormField, ApiItemDraft } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { RequestTab } from "@/tools/api/RequestTab";
import { groupsOf } from "@/tools/api/BodyPanel";
import { hasSettings, withSettings, withTimeout } from "@/tools/api/settings";
import { shapeOf } from "@/tools/api/snippets";
import { apiTreeData, release } from "@/tools/api/state";
import { matching, typedVariable, variablesOf } from "@/tools/api/variables";
import { act, axeViolations, blur, cleanup, click, key, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  release("c1");
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://pay.example/api", variables: { accountId: "acc_shared", currency: "EUR" } };
const PROD = { id: "prod", name: "production", baseUrl: "https://prod.example/api", protected: true };
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://pay.example/docs" }, environments: [STAGING, PROD] }, secrets: {}, extras: {}, storedSecrets: ["environments.staging.variables.accessKey"] };
const OUT = { status: 200, reason: "OK", headers: [{ name: "content-type", value: "text/plain" }], body: { base64: btoa("ok"), bytes: 2, cut: false }, url: "https://pay.example/api/x", environment: "staging", credential: { whose: "none" }, unencrypted: false, replaced: [], cookiesSet: [], inHistory: true, check: { mismatches: [], more: false }, rules: [], timeline: { requestLine: "GET /x HTTP/1.1", requestHeaders: [], bytesOut: 0, responseLine: "HTTP/1.1 200 OK", timings: { totalMs: 1 }, hops: [] } };

function fakeClient(active = "staging") {
  const sent: Record<string, unknown>[] = [];
  const saved: ApiItemDraft[] = [];
  const answer = { fail: false };
  const send = async (input: Record<string, unknown>) => {
    sent.push(input);
    if (answer.fail) throw new Error("refused");
    return OUT;
  };
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: null, versions: [] }),
        index: async () => ({ version: 1, title: "", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        schema: async () => ({ value: null }),
        sync: async () => ({ outcome: "unchanged", at: 1 }),
      },
      prefs: { get: async () => ({ activeEnvironment: active, environmentChosen: true, variables: { staging: { accountId: "acc_31F9" } }, favourites: [], recent: [], historyBodies: false }) },
      requests: { list: async () => ({ items: [] }), save: async ({ request }: { request: ApiItemDraft }) => (saved.push(request), { ...request, id: "r1", etag: "e", findings: [] }) },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      cookies: { list: async () => ({ cookies: [] }) },
      send: { read: send, write: send, preview: async () => ({ added: [{ name: "User-Agent", value: "Mightyconsole/1", from: "server" }] }) },
    },
  };
  return { client, sent, saved, answer };
}

async function open(active?: string) {
  const fake = fakeClient(active);
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(8);
  const props = { profile: p, connId: "c1", client: fake.client, tab: { params: { new: "" } }, note: (e: unknown) => ({ title: e instanceof Error ? e.message : String(e) }), navigate: () => undefined };
  render(<RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />);
  await settle(8);
  return fake;
}
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const button = (text: string) => all("button, [role=menuitem]").find((b) => b.textContent?.trim() === text) ?? null;
const part = async (name: string) => {
  await click(all("[role=tab]").find((b) => b.textContent?.startsWith(name)) ?? null);
  await settle(3);
};
const url = () => document.querySelector("input[aria-label='Path and query']") as HTMLInputElement;
const menu = async (item: string) => {
  await click(document.querySelector("button[aria-label='More ways to send']"));
  await settle(3);
  await click(button(item));
  await settle(3);
};
const save = async () => {
  await click(button("Save"));
  await settle(6);
  // A new request's first Save asks for a name and a folder.
  await click(all("[role=dialog] button").find((b) => b.textContent?.trim() === "Save") ?? null);
  await settle(8);
};

describe("variables", () => {
  test("a secret first and never its value, then mine over the folder's over the shared", () => {
    const got = variablesOf({ envs: [STAGING], env: "staging", mine: { staging: { a: "1" }, "*": { a: "0", b: "2" }, prod: { z: "9" } }, folder: { b: "x", accountId: "f" }, mineSecrets: [{ field: "environments.staging.variables.a" }, { field: "environments.prod.variables.no" }], storedSecrets: ["environments.staging.schemes.bearer"] });
    expect(got.filter((g) => g.from !== "dynamic").map(({ places: _places, ...g }) => g)).toEqual([
      { name: "a", from: "secret" },
      { name: "accountId", value: "f", from: "folder" },
      { name: "b", value: "2", from: "every" },
      { name: "currency", value: "EUR", from: "shared" },
    ]);
    expect(got.find((g) => g.name === "a")!.places.map((p) => p.from)).toEqual(["secret", "mine", "every"]);
    expect(matching(got.filter((g) => g.from !== "dynamic"), "c").map((g) => g.name)).toEqual(["currency", "accountId"]);
  });

  test("one is open only between {{ and the caret", () => {
    expect(typedVariable("/a/{{acc", 8)).toEqual({ start: 3, typed: "acc" });
    expect(typedVariable("/a/{{acc}}", 5)).toEqual({ start: 3, typed: "" });
    expect(typedVariable("/a/{{acc}}", 10)).toBeNull();
  });

  test("the URL offers them; Enter takes one and a secret shows no value", async () => {
    await open();
    url().focus();
    await type(url(), "/accounts/{{acc");
    await settle(3);
    const options = () => all("[role=option]").map((o) => o.textContent);
    expect(options()).toEqual(["accessKeyMy secret", "accountIdacc_31F9Mine"]);
    await type(url(), "/accounts/{{acce");
    await settle(3);
    expect(options()).toEqual(["accessKeyMy secret"]);
    expect(url().getAttribute("aria-activedescendant")).toBe(all("[role=option]")[0]!.id);
    await key("Enter", {}, url());
    await settle(3);
    expect(url().value).toBe("/accounts/{{accessKey}}");
    expect(options()).toEqual([]);
  });
});

describe("settings", () => {
  test("only what is not the default is kept", () => {
    const d = { kind: "request", name: "r", params: [], headers: [], auth: { kind: "none" }, variables: {} } as ApiItemDraft;
    const on = withSettings(d, { followRedirects: true, maxRedirects: 5 });
    expect(on.settings).toEqual({ followRedirects: true });
    expect([hasSettings(d), hasSettings(on), hasSettings(withTimeout(d, 5000)), hasSettings(withSettings(d, { leaveOut: ["User-Agent"] }))]).toEqual([false, true, true, false]);
    expect(withSettings(on, { followRedirects: false })).toEqual(d);
    expect(withTimeout(withTimeout(d, 5000), 30_000)).toEqual(d);
  });

  test("a switch is saved with the request and marks the tab; a header is left out and back", async () => {
    const { saved } = await open();
    await part("Settings");
    await click(all("[role=switch]")[0]!);
    expect(all("[role=tab]").find((x) => x.textContent?.startsWith("Settings"))?.querySelector("[aria-label='Not the default']")).not.toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
    await part("Headers");
    await act(async () => new Promise((done) => setTimeout(done, 350)));
    const tick = () => document.querySelector("[role=checkbox][aria-label='Send User-Agent']");
    await click(tick());
    await save();
    expect(saved[0]!.settings).toEqual({ followRedirects: true, leaveOut: ["User-Agent"] });
  });
});

test("notes and tags: plain text, a tag once whatever its case", async () => {
  const { saved } = await open();
  await part("Docs");
  await click(button("Edit"));
  await type(document.querySelector("textarea[aria-label='Notes']") as HTMLTextAreaElement, "Run <b>first</b>");
  await click(button("Done"));
  expect(all("[aria-label=Notes] p")[0]?.textContent).toBe("Run <b>first</b>");
  for (const tag of ["smoke", "Smoke", "pay"]) {
    await click(button("Add a tag"));
    const field = document.querySelector("input[aria-label='New tag']") as HTMLInputElement;
    await type(field, tag);
    await key("Enter", {}, field);
    await settle(2);
    expect(document.activeElement).toBe(button("Add a tag"));
  }
  await click(button("Add a tag"));
  await type(document.querySelector("input[aria-label='New tag']") as HTMLInputElement, "no");
  await key("Escape", {}, document.querySelector("input[aria-label='New tag']"));
  expect(await axeViolations(document.body)).toEqual([]);
  await save();
  expect([saved[0]!.notes, saved[0]!.tags]).toEqual(["Run <b>first</b>", ["smoke", "pay"]]);
});

describe("a form", () => {
  const file = (name: string, fileName: string, more: Partial<ApiFormField> = {}): ApiFormField => ({ name, value: "", file: { fileName, size: 1 }, ...more });
  test("files of one name in a row are one field; one being named joins no other", () => {
    const form = [{ name: "a", value: "1" }, file("files", "1.pdf"), file("files", "2.pdf"), file("files", "3.pdf", { off: true }), { name: "files", value: "" }];
    expect(groupsOf(form)).toEqual([{ at: 0, count: 1 }, { at: 1, count: 2 }, { at: 3, count: 1 }, { at: 4, count: 1 }]);
    expect(groupsOf(form, [2, 3])).toHaveLength(5);
  });

  test("Code leaves out a row that is off, and a Content-Type left out", () => {
    const body = { mediaType: "application/x-www-form-urlencoded", text: "", form: [{ name: "a", value: "1" }, { name: "b", value: "2", off: true }] };
    const shape = shapeOf({ kind: "request", name: "r", method: "POST", path: "/x", params: [], headers: [], auth: { kind: "none" }, variables: {}, body, settings: { leaveOut: ["Content-Type"] } } as ApiItemDraft, "https://h");
    expect([shape.body, shape.headers]).toEqual(["a=1", []]);
  });
});

test("a method of my own is sent as typed, as a write; a known one in capitals", async () => {
  const { sent } = await open();
  const method = document.querySelector("input[aria-label='Method']") as HTMLInputElement;
  await type(method, "patch");
  expect(method.value).toBe("PATCH");
  await type(method, "PURGE");
  await blur(method);
  expect(method.value).toBe("PURGE");
  await click(button("Send"));
  await settle(6);
  expect((sent[0]!["request"] as ApiItemDraft).method).toBe("PURGE");
});

describe("more ways to send", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], shouldAdvanceTime: true }));
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const start = async (item: string) => {
    await menu(item);
    await click(button("Start"));
    await pass(50);
  };

  test("after a delay, once; Stop before it sends nothing", async () => {
    const { sent } = await open();
    await start("Send after a delay…");
    expect(document.querySelector("[data-testid=send-plan]")?.textContent).toContain("Sending in 5 seconds");
    await click(button("Stop"));
    await pass(6000);
    expect(sent).toHaveLength(0);
    await start("Send after a delay…");
    await pass(6000);
    expect(sent).toHaveLength(1);
    await pass(12_000);
    expect(sent).toHaveLength(1);
  });

  test("on an interval, with its count, until Stop, a failure or the tab closes", async () => {
    const { sent, answer } = await open();
    await start("Repeat on an interval…");
    await pass(5100);
    expect(sent).toHaveLength(2);
    expect(document.querySelector("[data-testid=send-plan]")?.textContent).toContain("Sent 2 times");
    await click(button("Stop"));
    await pass(11_000);
    expect(sent).toHaveLength(2);
    answer.fail = true;
    await start("Repeat on an interval…");
    await pass(11_000);
    expect(sent).toHaveLength(3);
    expect(button("Send")).not.toBeNull();
    answer.fail = false;
    await start("Repeat on an interval…");
    cleanup();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(sent).toHaveLength(4);
  });

  test("a write to a protected environment does not repeat", async () => {
    await open("prod");
    await type(document.querySelector("input[aria-label='Method']") as HTMLInputElement, "POST");
    await click(document.querySelector("button[aria-label='More ways to send']"));
    await settle(3);
    expect(button("Repeat on an interval…")?.hasAttribute("data-disabled")).toBe(true);
    expect(button("Send after a delay…")?.hasAttribute("data-disabled")).toBe(false);
  });

  test("the response to a file, only for the send that asked", async () => {
    await open();
    const made = vi.fn(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: made, revokeObjectURL: () => undefined }));
    await menu("Send and save the response to a file");
    await pass(50);
    expect(made).toHaveBeenCalledTimes(1);
    await click(button("Send"));
    await pass(50);
    expect(made).toHaveBeenCalledTimes(1);
  });
});
