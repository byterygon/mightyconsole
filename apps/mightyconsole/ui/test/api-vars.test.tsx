// My variables and the set-up list (DOC-30 §3.7, §3.17.8, OQ 81; mockup r-vars, e-setup, t-first): each
// name with where its value comes from, Reset to shared, a variable or a secret added, the list of what
// each person must set with its progress and a field for each item, the editors' side of the list.
import { afterEach, describe, expect, test } from "vitest";
import type { ProfileRecord } from "@/profiles/record";
import { setupOf } from "@/tools/api/profile";
import { SetupFold } from "@/tools/api/SetupFold";
import { progressOf } from "@/tools/api/SetupList";
import { VariablesPanel } from "@/tools/api/VariablesPanel";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const ENV = { id: "staging", name: "staging", baseUrl: "https://s", variables: { currency: "EUR", tenant: "acme-test" } };
const SETUP = [
  { kind: "variable", name: "accountId", note: "your test account" },
  { kind: "secret", name: "cardToken", note: "from the sandbox card list" },
  { kind: "credential", name: "bearerAuth" },
];
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://x/docs" }, environments: [ENV], setup: SETUP }, secrets: {}, extras: {} };

function fakeClient(over: { variables?: Record<string, Record<string, string>>; secrets?: string[] } = {}) {
  const calls: Record<string, unknown[]> = { vars: [], secrets: [], removed: [] };
  let variables = over.variables ?? { staging: { accountId: "acc_1", tenant: "mine-tenant" }, "*": { paymentId: "pay_1" } };
  let secrets = (over.secrets ?? ["environments.staging.variables.cardToken"]).map((field) => ({ field, version: 1, setAt: 1, size: 3 }));
  return {
    calls,
    client: {
      api: {
        spec: { versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "x", title: "T", infoVersion: "1", endpoints: 0 }] }), index: async () => ({ version: 1, title: "T", infoVersion: "1", openapi: "3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }), changes: async () => ({}) },
        prefs: {
          get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables, favourites: [], recent: [], historyBodies: false, seenVersion: 1 }),
          set: async (i: { variables?: typeof variables }) => (i.variables && (calls["vars"]!.push(i.variables), (variables = i.variables)), { activeEnvironment: "staging", environmentChosen: true, variables, favourites: [], recent: [], historyBodies: false }),
        },
        requests: { list: async () => ({ items: [] }) },
        samples: { list: async () => ({ samples: [] }) },
        mine: {
          secrets: {
            status: async () => ({ secrets }),
            set: async (i: { field: string }) => (calls["secrets"]!.push(i), (secrets = [...secrets, { field: i.field, version: 1, setAt: 1, size: 3 }]), { field: i.field, version: 1, setAt: 1, size: 3 }),
            remove: async (i: { field: string }) => (calls["removed"]!.push(i), (secrets = secrets.filter((s) => s.field !== i.field)), { removed: true }),
          },
        },
      },
    },
  };
}
async function open(over?: Parameters<typeof fakeClient>[0], profile: ProfileRecord = p) {
  const fake = fakeClient(over);
  apiTreeData.load({ profile, connId: "c1", client: fake.client as never });
  await settle(10);
  render(<VariablesPanel client={fake.client as never} connId="c1" env={ENV} profile={profile} />);
  await settle(8);
  return fake;
}
const row = (name: string) => document.querySelector(`[data-variable='${name}']`)!;
const button = (name: string | RegExp, root: ParentNode = document) => [...root.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent?.trim() ?? ""))) ?? null;

/** Takes `item` of a row's ⋯ menu. */
const choose = async (name: string, item: string) => {
  await click(document.querySelector(`[aria-label='Actions for ${name}']`));
  await settle(3);
  await click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent?.trim() === item) ?? null);
  await settle(6);
};

describe("what is done", () => {
  test("a variable by any of its places, a secret by mine, a credential by mine or the API's", () => {
    const items = setupOf(p.fields);
    expect(progressOf(items, ENV, {}, [], []).map((x) => x.done)).toEqual([false, false, false]);
    expect(progressOf(items, ENV, { staging: { accountId: "a" } }, [{ field: "environments.staging.variables.cardToken", version: 1, setAt: 1, size: 1 }], ["environments.staging.schemes.bearerAuth"]).map((x) => x.done)).toEqual([true, true, true]);
    expect(progressOf(items, ENV, { "*": { accountId: "a" } }, [], []).map((x) => x.done)).toEqual([true, false, false]);
    expect(progressOf([{ kind: "variable", name: "tenant" }], ENV, {}, [], [])[0]!.done).toBe(true);
    expect(progressOf(items, ENV, {}, [{ field: "environments.dev.schemes.bearerAuth", version: 1, setAt: 1, size: 1 }], []).map((x) => x.done)).toEqual([false, false, false]);
    expect(setupOf({ setup: [{ kind: "nope", name: "a" }, { kind: "secret", name: "" }, { kind: "secret", name: "a", note: "n" }] })).toEqual([{ kind: "secret", name: "a", note: "n" }]);
  });
});

describe("the variables of an environment", () => {
  test("each name with where its value comes from", async () => {
    await open();
    expect(row("currency").getAttribute("data-source")).toBe("shared");
    expect(row("tenant").getAttribute("data-source")).toBe("over");
    expect(row("accountId").getAttribute("data-source")).toBe("mine");
    expect(row("paymentId").getAttribute("data-source")).toBe("every");
    expect(row("cardToken").getAttribute("data-source")).toBe("secret");
    expect(row("cardToken").textContent).toContain("•••");
    expect(row("tenant").textContent).toContain("Mine, over shared");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a folder's value is before the shared one and after mine, as at send", async () => {
    const fake = fakeClient();
    apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
    await settle(10);
    render(<VariablesPanel client={fake.client as never} connId="c1" env={ENV} profile={p} folder={{ currency: "CHF", tenant: "folder-tenant", flow: "checkout" }} />);
    await settle(8);
    const value = (name: string) => (row(name).querySelector("input") as HTMLInputElement).value;
    expect([row("currency").getAttribute("data-source"), value("currency")]).toEqual(["folder", "CHF"]);
    expect([row("flow").getAttribute("data-source"), value("flow")]).toEqual(["folder", "checkout"]);
    expect([row("tenant").getAttribute("data-source"), value("tenant")]).toEqual(["over", "mine-tenant"]);
  });

  test("editing a shared value makes it mine, over shared; Reset to shared takes mine away", async () => {
    const { calls } = await open();
    await type(document.querySelector("input[aria-label='Value of currency']") as HTMLInputElement, "USD");
    expect(calls["vars"]!.at(-1)).toMatchObject({ staging: { currency: "USD" } });
    await choose("tenant", "Reset to Shared");
    expect((calls["vars"]!.at(-1) as Record<string, Record<string, string>>)["staging"]!["tenant"]).toBeUndefined();
  });

  test("a variable and a secret variable are added; a secret is write-only and can be removed", async () => {
    const { calls } = await open();
    await click(button("Add"));
    await type(document.querySelector("input[aria-label='Name of the new variable']") as HTMLInputElement, "region");
    await type(document.querySelector("input[aria-label='Value of the new variable']") as HTMLInputElement, "eu");
    await click(button("Add", document.querySelector("[data-testid=adding-buttons]")!));
    await settle(6);
    expect(calls["vars"]!.at(-1)).toMatchObject({ staging: { region: "eu" } });
    await click(button("Add"));
    // A name that looks like a secret is kept with my secrets unless I say otherwise.
    await type(document.querySelector("input[aria-label='Name of the new variable']") as HTMLInputElement, "apiKey");
    await type(document.querySelector("input[aria-label='Value of the new variable']") as HTMLInputElement, "s3cret");
    await click(button("Add", document.querySelector("[data-testid=adding-buttons]")!));
    await settle(6);
    expect(calls["secrets"]!).toEqual([{ connId: "c1", field: "environments.staging.variables.apiKey", value: "s3cret" }]);
    await choose("cardToken", "Remove");
    expect(calls["removed"]!).toEqual([{ connId: "c1", field: "environments.staging.variables.cardToken" }]);
  });
});

describe("the set-up list", () => {
  test("what is done and what is missing, with a field for each", async () => {
    const { calls } = await open({ variables: {}, secrets: [] });
    const list = document.querySelector("[data-testid=setup-list]")!;
    expect(list.textContent).toContain("Set up staging");
    expect(list.textContent).toContain("0 of 3 done");
    expect(list.textContent).toContain("your test account");
    expect(list.querySelector("[data-setup=accountId]")?.getAttribute("data-done")).toBe("false");
    await type(list.querySelector("input[aria-label='Value of accountId']") as HTMLInputElement, "acc_31F9");
    expect(calls["vars"]!.at(-1)).toEqual({ staging: { accountId: "acc_31F9" } });
    await click(button("Set secret…", list));
    await type(list.querySelector("input[aria-label='Secret value of cardToken']") as HTMLInputElement, "tok");
    await click(button("Set", list));
    await settle(6);
    expect(calls["secrets"]!).toEqual([{ connId: "c1", field: "environments.staging.variables.cardToken", value: "tok" }]);
    await click(button("Set my own…", list));
    await type(list.querySelector("input[aria-label='Secret value of bearerAuth']") as HTMLInputElement, "tk");
    await click(button("Set", list));
    await settle(6);
    expect(calls["secrets"]!.at(-1)).toMatchObject({ field: "environments.staging.schemes.bearerAuth" });
  });

  test("no list, no box", async () => {
    await open(undefined, { ...p, fields: { ...p.fields, setup: undefined } });
    expect(document.querySelector("[data-testid=setup-list]")).toBeNull();
  });

  test("Vietnamese and pseudo-language", async () => {
    await useLanguage("vi");
    await open({ variables: {}, secrets: [] });
    expect(byText(/Thiết lập staging/)).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const fake = fakeClient({ variables: {}, secrets: [] });
    apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
    await settle(10);
    const { container } = render(<VariablesPanel client={fake.client as never} connId="c1" env={ENV} profile={p} />);
    await settle(8);
    expect(leftovers(container, [...DATA, "accountId", "cardToken", "bearerAuth", "currency", "tenant", "EUR", "acme-test", "your", "test", "account", "from", "the", "sandbox", "card", "list"])).toEqual([]);
  });
});

describe("the editors' list", () => {
  test("add, edit and remove an item; only names and notes", async () => {
    const changes: Record<string, unknown>[] = [];
    function Harness() {
      return <SetupFold fields={{ setup: [{ kind: "variable", name: "a", note: "n" }] }} errors={{ "setup.0.name": "a letter or _" }} onFields={(patch) => changes.push(patch)} />;
    }
    render(<Harness />);
    await settle();
    expect(document.body.textContent).toContain("a letter or _");
    await click(button("Add an item"));
    expect(changes.at(-1)).toEqual({ setup: [{ kind: "variable", name: "a", note: "n" }, { kind: "variable", name: "" }] });
    await click(document.querySelector("[aria-label='Remove item 1']"));
    expect(changes.at(-1)).toEqual({ setup: null });
  });
});

describe("typing while my values save (TSK-299)", () => {
  test("what is typed before the answer stays, and the last save holds all of it", async () => {
    const fake = await open();
    const api = fake.client.api as { prefs: { set: (i: unknown) => Promise<unknown> } };
    const set = api.prefs.set;
    let open_ = (): void => undefined;
    const shut = new Promise<void>((r) => (open_ = r));
    api.prefs.set = async (i) => (await shut, set(i));
    const value = (name: string) => row(name).querySelector("input")!;
    await type(value("accountId"), "acc_2");
    await type(value("accountId"), "acc_23");
    await type(value("tenant"), "mine-tenant-2");
    expect(value("accountId").value).toBe("acc_23");
    expect(value("tenant").value).toBe("mine-tenant-2");
    open_();
    await settle(10);
    expect(value("accountId").value).toBe("acc_23");
    expect(value("tenant").value).toBe("mine-tenant-2");
    expect(fake.calls["vars"]!.at(-1)).toEqual({ staging: { accountId: "acc_23", tenant: "mine-tenant-2" }, "*": { paymentId: "pay_1" } });
  });
});
