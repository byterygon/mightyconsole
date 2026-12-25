// The Scripts part of a request, a folder and the API, and a send that a script stopped (DOC-39 §3, §7;
// mockup api-scripts, group A, x-error).
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { ApiAfterRule, ApiItemSummary, ApiScripts, ApiSendOutput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { RequestTab } from "@/tools/api/RequestTab";
import { ScriptsPanel } from "@/tools/api/ScriptsPanel";
import { ScriptsTab } from "@/tools/api/ScriptsTab";
import { apiTreeData, release } from "@/tools/api/state";
import { MODULES, NOT_HERE, completionOf, running, unsupported } from "@/tools/api/scripts";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byText, cleanup, click, render, settle, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) ?? null;
const tab = (text: string) => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent?.startsWith(text)) ?? null;
const fit = { match: { state: "attached" }, marks: [] } as unknown as ApiItemSummary["fit"];

describe("what a script uses", () => {
  test("the lists are the server's", () => {
    const rust = readFileSync("../server/src/tools/api/scripts.rs", "utf8");
    const list = (name: string) => [...new RegExp(`const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`).exec(rust)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(list("NOT_HERE")).toEqual(NOT_HERE);
    expect(list("MODULES")).toEqual(MODULES);
  });

  test("a call that is not available, by line and column", () => {
    const source = 'const a = 1;\nconst x = await pm.vault.get("t");\nconst _ = require("lodash"), p = require(\'postman-collection\');\nmypm.vault; pm.vaults; pm.execution.runRequest("x");';
    expect(unsupported(source)).toEqual([
      { name: "pm.vault", line: 2, column: 17, endColumn: 25 },
      { name: 'require("postman-collection")', line: 3, column: 34, endColumn: 62 },
      { name: "pm.execution.runRequest", line: 4, column: 24, endColumn: 47 },
    ]);
  });

  test("a chain is completed as a whole; the response only after it", async () => {
    const ask = async (event: "before" | "after", text: string) => (await completionOf(event).provide({ text, offset: text.length, line: 1, column: 1, word: { text: "", start: 0, end: 0 }, reason: "invoke" })).map((i) => [i.label, i.replace?.start]);
    expect(await ask("after", "pm.expect(pm.response.js")).toEqual([["pm.response.json()", 10]]);
    expect(await ask("before", "pm.resp")).toEqual([]);
    expect(await ask("before", "body.")).toEqual([]);
    expect((await ask("before", "")).map(([l]) => l)).toContain("pm.execution.skipRequest()");
  });

  test("which scripts run around a request: its own, a folder's however deep, the API's", () => {
    const on = { before: "1", after: "", on: true };
    const items = [{ id: "a", kind: "folder", name: "a", scripts: true, updatedAt: 1, fit }, { id: "b", kind: "folder", name: "b", parent: "a", updatedAt: 1, fit }] as ApiItemSummary[];
    expect(running({ scripts: on }, [], {})).toEqual({ own: true, above: false });
    expect(running({ scripts: { ...on, on: false } }, [], {})).toEqual({ own: false, above: false });
    expect(running({ scripts: { before: " ", after: "", on: true } }, [], {})).toEqual({ own: false, above: false });
    expect(running({ parent: "b" }, items, {})).toEqual({ own: false, above: true });
    expect(running({}, items, { scripts: on })).toEqual({ own: false, above: true });
  });
});

function Panel({ start, rules = [], disabled = false, seen = [], of = "request" }: { start?: ApiScripts; rules?: ApiAfterRule[]; disabled?: boolean; seen?: (ApiScripts | undefined)[]; of?: "request" | "folder" | "api" }) {
  const [scripts, setScripts] = useState(start);
  return <ScriptsPanel of={of} name="Card payment" api="payments" scripts={scripts} rules={rules} onRules={() => undefined} disabled={disabled} onScripts={(s) => (seen.push(s), setScripts(s))} />;
}

describe("the Scripts part", () => {
  test("opens on the first part that holds something; a ready-made block goes after what is there", async () => {
    const seen: (ApiScripts | undefined)[] = [];
    render(<Panel start={{ before: "", after: "let a = 1;", on: true }} seen={seen} />);
    await settle(8);
    expect(document.querySelector("[aria-pressed=true]")?.textContent).toContain("After");
    await click(button("Snippets"));
    await settle(4);
    await click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent === "Check the status") ?? null);
    expect(seen.at(-1)?.after).toBe('let a = 1;\n\npm.test("The status is 200", () => {\n  pm.response.to.have.status(200);\n});');
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("off: says so and turns on; a call that is not available is named with its line", async () => {
    const seen: (ApiScripts | undefined)[] = [];
    render(<Panel start={{ before: "\npm.vault.get('x')", after: "", on: false }} seen={seen} />);
    await settle(8);
    expect(byText("The scripts of Card payment are off")).not.toBeNull();
    expect(document.querySelector("[data-testid=not-here]")?.textContent).toContain("Line 2: pm.vault is not available here. Use a secret variable.");
    await click(button("Turn on scripts"));
    expect(seen.at(-1)?.on).toBe(true);
    expect(document.querySelector("[data-testid=scripts-off]")).toBeNull();
  });

  test("Vietnamese and pseudo-language", async () => {
    await useLanguage("vi");
    render(<Panel start={{ before: "x", after: "", on: false }} of="folder" />);
    await settle(8);
    for (const text of ["Script của Card payment đang tắt", "Bật script", "Chạy script", "Đoạn mẫu", "Chạy cho mọi request trong thư mục này, sau script của payments"]) expect(byText(text), text).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = render(<Panel start={{ before: "", after: "", on: true }} />);
    await settle(8);
    expect(leftovers(container, [...DATA, "JavaScript", "Postman"])).toEqual([]);
  });
});

const profileOf = (more: Partial<ProfileRecord> = {}, fields = {}): ProfileRecord => ({ id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" }], ...fields }, secrets: {}, extras: {}, ...more });

test("the API's scripts: an editor saves them, anyone else reads them", async () => {
  const saved: ProfileRecord[] = [];
  const props = (profile: ProfileRecord) => ({ profile, note: (e: unknown) => ({ title: String(e) }), updateProfile: async (change: (r: ProfileRecord) => ProfileRecord) => void saved.push(change(profile)) }) as unknown as Parameters<typeof ScriptsTab>[0];
  render(<ScriptsTab {...props(profileOf())} />);
  await settle(8);
  await click(button("Snippets"));
  await settle(4);
  await click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent === "Set a header") ?? null);
  await click(button("Save"));
  expect(saved[0]!.fields["scripts"]).toMatchObject({ after: "", on: true, before: expect.stringContaining("X-Trace") });
  expect("after" in saved[0]!.fields).toBe(false);
  cleanup();
  render(<ScriptsTab {...props(profileOf({ access: "use" }, { scripts: { before: "x", after: "", on: true } }))} />);
  await settle(8);
  expect(button("Save")).toBeNull();
  expect(button("Snippets")).toBeNull();
  expect(byText("Runs for everyone. Only editors of payments can change it.")).not.toBeNull();
});

describe("a send with scripts", () => {
  const REQUEST = { id: "r1", kind: "request", name: "Last payment", method: "GET", path: "/last", params: [], headers: [], auth: { kind: "none" }, variables: {}, after: [], scripts: { before: "a;\nb;\nboom();", after: "", on: true }, etag: "e1", createdAt: 1, updatedAt: 1 };
  const stopped = { status: 0, reason: "", headers: [], body: { base64: "", bytes: 0, cut: false }, url: "", environment: "staging", rules: [], scripts: { tests: [], testsCut: false, console: [], consoleCut: false, errors: [{ script: { on: "request", event: "before" }, message: "ReferenceError: 'boom' is not defined", line: 3 }], notSent: "scriptFailed" } } as unknown as ApiSendOutput;

  const PREFS = { activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false };

  async function open(env = {}, request: object = REQUEST) {
    const sends: [string, { request: { scripts?: ApiScripts }; protectedConfirmed: boolean | null }][] = [];
    const send = (kind: string) => async (input: never) => (sends.push([kind, input]), stopped);
    const opened: unknown[] = [];
    const client = {
      api: {
        spec: { versions: async () => ({ versions: [] }) },
        prefs: { get: async () => PREFS, set: async () => PREFS },
        requests: { list: async () => ({ items: [{ id: "f1", kind: "folder", name: "Checkout flow", updatedAt: 1, scripts: true, fit }] }), get: async () => ({ request, inherited: { auth: { kind: "none" }, headers: [], variables: {} }, fit }) },
        mine: { secrets: { status: async () => ({ secrets: [] }) } },
        history: { list: async () => ({ entries: [] }) },
        send: { read: send("read"), write: send("write") },
      },
    };
    const profile = profileOf({}, { environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api", ...env }] });
    apiTreeData.load({ profile, connId: "c1", client: client as never });
    await settle(8);
    render(<RequestTab {...({ profile, connId: "c1", client, tab: { params: { request: "r1" } }, note: (e: unknown) => ({ title: String(e) }), navigate: () => undefined, openTab: (o: unknown) => opened.push(o) } as unknown as Parameters<typeof RequestTab>[0])} />);
    await settle(8);
    return { sends, opened };
  }
  const press = async () => (await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Send to staging" || b.textContent?.trim() === "Send") ?? null), await settle(8));

  test("a GET goes as a write; a stopped one says where, never a status of 0", async () => {
    const { sends } = await open();
    expect(tab("Scripts")?.textContent).toBe("Scripts1");
    await press();
    expect(sends.map(([k]) => k)).toEqual(["write"]);
    expect(byText("Not sent. The script Before stopped on line 3.")).not.toBeNull();
    expect(document.querySelector("[data-testid=response-status]")).toBeNull();
    await click(button("Go to line 3"));
    await settle(8);
    expect(tab("Scripts")?.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("[aria-pressed=true]")?.textContent).toContain("Before");
    await click(button("Send without scripts"));
    await settle(8);
    expect(sends[1]![0]).toBe("read");
    expect(sends[1]![1].request.scripts?.on).toBe(false);
  });

  test("to a protected environment it asks first, and sends what it asked about", async () => {
    const { sends } = await open({ protected: true });
    await press();
    expect(sends).toEqual([]);
    await click([...document.querySelectorAll("[role=alertdialog] button")].at(-1) ?? null);
    await settle(8);
    expect(sends[0]).toEqual(["write", expect.objectContaining({ protectedConfirmed: true })]);
  });

  test("a folder's script: no way to send without it", async () => {
    const { sends } = await open({}, { ...REQUEST, parent: "f1", scripts: undefined });
    await press();
    expect(sends.map(([k]) => k)).toEqual(["write"]);
    expect(button("Send without scripts")).toBeNull();
  });
});

test("Scripts is a place of the API's page", () => {
  expect(apiTool.tabKinds["api.scripts"]!.title({})).toBe("Scripts");
});
