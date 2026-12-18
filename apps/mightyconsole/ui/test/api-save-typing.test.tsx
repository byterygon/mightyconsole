// What is typed while a request or a folder is being saved stays (TSK-299): the server's answer
// gives the tab its id and etag, never the text, and the first save of a new request does not load
// it again when its tab moves to the saved request.
import { useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { LeaveGuardContext } from "@/app/leave-guard";
import type { ProfileRecord } from "@/profiles/record";
import { FolderTab } from "@/tools/api/FolderTab";
import { RequestTab } from "@/tools/api/RequestTab";
import { apiTreeData, release } from "@/tools/api/state";
import { byText, click, cleanup, editorArea, render, settle, type } from "./support/render";

afterEach(() => {
  cleanup();
  release("c1");
});

const PROFILE: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" }] }, secrets: {}, extras: {} };
const DETAIL = {
  version: 1,
  key: "POST /payments",
  method: "POST",
  path: "/payments",
  pathParameters: [],
  operation: { parameters: [{ name: "limit", in: "query", schema: { type: "string" } }], requestBody: { content: { "text/plain": {} } } },
  refs: {},
  leftOut: [],
  external: [],
};
const FOLDER = { id: "f1", kind: "folder", name: "Cards", params: [], headers: [], auth: { kind: "inherit" }, variables: {}, after: [], etag: "e0", createdAt: 1, updatedAt: 1 };

/** A gate the test opens: the call waits behind it while it is shut. */
function gate() {
  let open = (): void => undefined;
  let shut: Promise<void> | null = null;
  return {
    shut: () => void (shut = new Promise<void>((r) => (open = r))),
    open: () => (open(), (shut = null)),
    wait: () => shut ?? Promise.resolve(),
  };
}

function fakeClient() {
  const stored = new Map<string, Record<string, unknown>>([["f1", FOLDER]]);
  const saves: { request: Record<string, unknown>; etag: string | null }[] = [];
  const gets: string[] = [];
  const saving = gate();
  const getting = gate();
  const secretsSet: string[] = [];
  let made = 0;
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 1, versions: [] }),
        index: async () => ({ version: 1, title: "Payments", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        endpoint: async () => DETAIL,
        schema: async () => ({ value: {} }),
        sync: async () => ({ outcome: "unchanged", at: 1 }),
      },
      prefs: { get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false }), touch: async () => ({}) },
      mine: { secrets: { status: async () => ({ secrets: [] }), set: async (i: { field: string }) => (secretsSet.push(i.field), { field: i.field, version: 1, setAt: 1, size: 3 }) } },
      requests: {
        list: async () => ({ items: [] }),
        get: async ({ id }: { id: string }) => {
          gets.push(id);
          await getting.wait();
          return { request: stored.get(id), inherited: { auth: { kind: "inherit" }, headers: [], variables: {} }, fit: { match: { state: "attached", key: "POST /payments" }, marks: [] } };
        },
        // Like the server: an etag that is not the kept one is a conflict; no id makes a new one.
        save: async (input: { request: Record<string, unknown>; etag: string | null }) => {
          saves.push(structuredClone(input));
          await saving.wait();
          const id = (input.request.id as string | null | undefined) ?? `r${++made}`;
          const was = stored.get(id);
          if (was && was.etag !== input.etag) throw new Error("conflict: another tab saved first");
          const item = { ...input.request, id, etag: `e${saves.length}`, createdAt: 1, updatedAt: 1 };
          stored.set(id, item);
          // A value like a token is a finding the person may move to a secret.
          const limit = (input.request.params as { value: string }[])[0]?.value ?? "";
          return { ...item, findings: limit.startsWith("ghp-") ? [{ place: "params.0", why: "keyPrefix" }] : [] };
        },
      },
    },
  };
  return { client, saves, gets, saving, getting, stored, secretsSet };
}

const note = (e: unknown) => ({ title: e instanceof Error ? e.message : String(e) });

/** A request tab whose navigate moves it, as the app's tab does: the same screen, new params. */
async function openRequest(fake: ReturnType<typeof fakeClient>) {
  apiTreeData.load({ profile: PROFILE, connId: "c1", client: fake.client as never });
  await settle(8);
  function Host() {
    const [params, setParams] = useState<Record<string, unknown>>({ endpoint: "POST /payments" });
    const props = { profile: PROFILE, connId: "c1", client: fake.client, tab: { kind: "api.request", params }, note, navigate: (place: { params: Record<string, unknown> }) => setParams(place.params), openTab: () => undefined };
    return <RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />;
  }
  render(
    <LeaveGuardContext value={() => undefined}>
      <Host />
    </LeaveGuardContext>,
  );
  await settle(10);
}

const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) ?? null;
const tab = (name: string) => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent?.trim().startsWith(name)) ?? null;
const body = () => editorArea("Body text");
const saveOff = () => (button("Save") as HTMLButtonElement).disabled;

/** Types in the name, the parameter and the body. */
async function typeAll(text: string) {
  await type(input("Request name"), `Card ${text}`);
  await type(input("Value of limit"), `limit-${text}`);
  await click(tab("Body"));
  await settle(4);
  await type(body()!, `body-${text}`);
  await click(tab("Params"));
  await settle(2);
}
/** What the tab shows in the name, the parameter and the body. */
async function shown() {
  const name = input("Request name").value;
  const limit = input("Value of limit").value;
  await click(tab("Body"));
  await settle(4);
  const text = body()?.value;
  await click(tab("Params"));
  await settle(2);
  return { name, limit, body: text };
}
const typed = (text: string) => ({ name: `Card ${text}`, limit: `limit-${text}`, body: `body-${text}` });
/** What a save sent, in the same three places. */
const sent = (request: Record<string, unknown>) => ({ name: request.name, limit: (request.params as { value: string }[])[0]?.value, body: (request.body as { text: string } | null)?.text });

describe("a request: typing while it saves (TSK-299)", () => {
  test("typed during the first save: kept and unsaved; the next save updates the same request", async () => {
    const fake = fakeClient();
    await openRequest(fake);
    await typeAll("a");
    fake.saving.shut();
    await click(button("Save"));
    await settle(2);
    await typeAll("b");
    fake.saving.open();
    await settle(10);
    expect(await shown()).toEqual(typed("b"));
    expect(saveOff()).toBe(false);
    // The tab moved to the saved request without loading it again.
    expect(fake.gets.length).toBeLessThanOrEqual(1);
    expect(await shown()).toEqual(typed("b"));
    await click(button("Save"));
    await settle(10);
    expect(byText(/conflict/)).toBeNull();
    expect(fake.saves.map((s) => [s.request.id ?? null, s.etag])).toEqual([
      [null, null],
      ["r1", "e1"],
    ]);
    expect(sent(fake.saves[1]!.request)).toEqual(typed("b"));
    expect([...fake.stored.keys()]).toEqual(["f1", "r1"]);
    expect(saveOff()).toBe(true);
  });

  test("typed between the first save's answer and the tab moving to the saved request: kept", async () => {
    const fake = fakeClient();
    await openRequest(fake);
    await typeAll("a");
    fake.getting.shut();
    await click(button("Save"));
    await settle(4);
    await typeAll("c");
    fake.getting.open();
    await settle(10);
    expect(await shown()).toEqual(typed("c"));
    expect(saveOff()).toBe(false);
    await click(button("Save"));
    await settle(10);
    expect(fake.saves.map((s) => [s.request.id ?? null, s.etag])).toEqual([
      [null, null],
      ["r1", "e1"],
    ]);
    expect(sent(fake.saves[1]!.request)).toEqual(typed("c"));
  });

  test("typed during a later save: kept and unsaved; the save after it does not conflict", async () => {
    const fake = fakeClient();
    await openRequest(fake);
    await typeAll("a");
    await click(button("Save"));
    await settle(10);
    expect(saveOff()).toBe(true);
    await typeAll("d");
    fake.saving.shut();
    await click(button("Save"));
    await settle(2);
    await typeAll("e");
    fake.saving.open();
    await settle(10);
    expect(await shown()).toEqual(typed("e"));
    expect(saveOff()).toBe(false);
    await click(button("Save"));
    await settle(10);
    expect(byText(/conflict/)).toBeNull();
    expect(fake.saves.map((s) => [s.request.id ?? null, s.etag])).toEqual([
      [null, null],
      ["r1", "e1"],
      ["r1", "e2"],
    ]);
    expect(sent(fake.saves[2]!.request)).toEqual(typed("e"));
    expect(saveOff()).toBe(true);
  });

  test("a value moved to a secret while other parts are typed: the value becomes {{name}}, the typing stays", async () => {
    const fake = fakeClient();
    await openRequest(fake);
    await typeAll("a");
    await type(input("Value of limit"), "ghp-1");
    await click(button("Save"));
    await settle(10);
    fake.saving.shut();
    await click(button("Move to a secret variable"));
    await settle(4);
    await type(input("Request name"), "Card typed");
    await click(tab("Body"));
    await settle(4);
    await type(body()!, "body-typed");
    await click(tab("Params"));
    await settle(2);
    fake.saving.open();
    await settle(10);
    expect(fake.secretsSet).toEqual(["environments.staging.variables.limit"]);
    expect(sent(fake.saves[1]!.request)).toEqual({ name: "Card a", limit: "{{limit}}", body: "body-a" });
    expect(await shown()).toEqual({ name: "Card typed", limit: "{{limit}}", body: "body-typed" });
    expect(saveOff()).toBe(false);
    await click(button("Save"));
    await settle(10);
    expect(sent(fake.saves[2]!.request)).toEqual({ name: "Card typed", limit: "{{limit}}", body: "body-typed" });
    expect(fake.saves[2]!.etag).toBe("e2");
  });

  test("a save that fails keeps what was typed and says so", async () => {
    const fake = fakeClient();
    await openRequest(fake);
    await typeAll("a");
    await click(button("Save"));
    await settle(10);
    fake.stored.set("r1", { ...fake.stored.get("r1"), etag: "other" });
    await typeAll("f");
    await click(button("Save"));
    await settle(10);
    expect(document.querySelector("[data-testid=save-error]")?.textContent).toContain("conflict");
    expect(await shown()).toEqual(typed("f"));
    expect(saveOff()).toBe(false);
  });
});

describe("a folder: typing while it saves (TSK-299)", () => {
  test("typed during a save: kept and unsaved; the next save does not conflict", async () => {
    const fake = fakeClient();
    fake.stored.set("f1", { ...FOLDER, headers: [{ name: "X-Team", value: "cards" }] });
    apiTreeData.load({ profile: PROFILE, connId: "c1", client: fake.client as never });
    await settle(8);
    const props = { profile: PROFILE, connId: "c1", client: fake.client, tab: { kind: "api.folder", params: { folder: "f1" } }, note, openTab: () => undefined };
    render(
      <LeaveGuardContext value={() => undefined}>
        <FolderTab {...(props as unknown as Parameters<typeof FolderTab>[0])} />
      </LeaveGuardContext>,
    );
    await settle(10);
    await click(tab("Headers"));
    await settle(4);
    const value = () => input("Value 1");
    await type(value(), "payments");
    fake.saving.shut();
    await click(button("Save"));
    await settle(2);
    await type(value(), "payments-eu");
    fake.saving.open();
    await settle(10);
    expect(value().value).toBe("payments-eu");
    expect(saveOff()).toBe(false);
    await click(button("Save"));
    await settle(10);
    expect(byText(/conflict/)).toBeNull();
    expect(fake.saves.map((s) => [s.etag, (s.request.headers as { value: string }[])[0]?.value])).toEqual([
      ["e0", "payments"],
      ["e1", "payments-eu"],
    ]);
    expect(saveOff()).toBe(true);
  });
});
