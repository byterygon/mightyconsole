// Variables, questions, vaults and imports of the API client (DOC-40 §4, §5; mockup api-auth, groups
// V, K and I): the order the server uses, the made values it knows, what looks like a secret, the
// questions and the references asked before a send, each refusal with its way out, a login, a value
// picked from a vault, Settings → Vaults, a `.env` and a netrc file, and "Builds on".
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { VaultsSettings } from "@/app/vaults-settings";
import type { ProfileRecord } from "@/profiles/record";
import { ConnectionForm } from "@/tools/api/ConnectionForm";
import { DYNAMIC_VALUES } from "@/tools/api/dynamic";
import { profile } from "@/tools/api/profile";
import { NotSent, type Said, useSendStops } from "@/tools/api/SendStops";
import { apiTreeData, release } from "@/tools/api/state";
import { hoverText } from "@/tools/api/variable-hover";
import { methodOfHost } from "@/tools/api/VariableImport";
import { VariablesPanel } from "@/tools/api/VariablesPanel";
import { VaultPickDialog, isVaultPath, referenceOf, referencesIn } from "@/tools/api/VaultDialogs";
import { fromRows, isSecretName, typeOf, valueFrom, variableAt, variableNamed, variablesOf } from "@/tools/api/variables";
import { leftovers } from "./support/pseudo";
import { act, axeViolations, cleanup, click, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const DEV = { id: "dev", name: "dev", baseUrl: "https://dev.example", variables: { region: "eu", retries: 3, only: "dev" } };
const STAGING = { id: "staging", name: "staging", baseUrl: "https://s.example", base: "dev", variables: { currency: "EUR", region: "us" } };
const record = (fields: Record<string, unknown> = {}): ProfileRecord => ({ id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://x/docs" }, environments: [STAGING, DEV], ...fields }, secrets: {}, extras: {} });
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const button = (text: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=option]")].find((b) => b.textContent?.trim() === text) ?? null;
const field = (label: string) => all("input").find((i) => i.getAttribute("aria-label") === label || (i as HTMLInputElement).labels?.[0]?.textContent === label) as HTMLInputElement;
/** A refusal as the server sends it. */
const refusal = (at: string, names: string[], message = "refused") => new RpcError("InvalidArgument", message, { details: { kind: "Invalid", field: at, names } });

describe("values", () => {
  test("the order of the places is the server's, and each hides the next", () => {
    const got = variablesOf({ envs: [STAGING, DEV], env: "staging", mine: { staging: { a: "mine" }, dev: { a: "base" }, "*": { a: "every" } }, request: { a: "request" }, folder: { a: "folder" }, folderOf: { a: "Checkout" }, api: { a: "api" }, allApis: { a: "all" }, mineSecrets: [{ field: "environments.staging.variables.a" }], storedSecrets: [] });
    expect(got.find((g) => g.name === "a")!.places.map((p) => [p.from, p.of])).toEqual([["secret", undefined], ["mine", undefined], ["mineBase", "dev"], ["every", undefined], ["request", undefined], ["folder", "Checkout"], ["api", undefined], ["allApis", undefined]]);
    expect(got.find((g) => g.name === "region")).toMatchObject({ value: "us", from: "shared", places: [{ from: "shared" }, { from: "base", of: "dev", value: "eu" }] });
    expect(got.find((g) => g.name === "retries")).toMatchObject({ value: "3", from: "base", of: "dev" });
  });

  test("the made values are the server's, by name", () => {
    const rust = readFileSync(join(import.meta.dirname, "../../server/src/tools/api/dynamic.rs"), "utf8");
    const names = [...rust.matchAll(/"(\$[A-Za-z0-9]+)"/g)].map((m) => m[1]!);
    expect(Object.keys(DYNAMIC_VALUES).filter((n) => !names.includes(n))).toEqual([]);
    expect(Object.keys(DYNAMIC_VALUES)).toHaveLength(121);
  });

  test("types, names and references", () => {
    expect([valueFrom("3", "number"), valueFrom("x", "number"), valueFrom("true", "boolean"), valueFrom("{", "json"), valueFrom("[1]", "json")]).toEqual([3, undefined, true, undefined, [1]]);
    expect([typeOf("3"), typeOf(3), typeOf(false), typeOf({}), typeOf(null)]).toEqual(["text", "number", "boolean", "json", "json"]);
    expect(["partnerKey", "api_key", "Mật khẩu", "pin", "spinner", "currency"].map(isSecretName)).toEqual([false, true, true, true, false, false]);
    expect(referenceOf("vault:corp/secret/data/pay#pw")).toEqual({ vault: "corp", path: "secret/data/pay", key: "pw" });
    expect(referencesIn("a {{vault:corp/s/x#k}} {{b}}")).toEqual(["vault:corp/s/x#k"]);
    expect(["secret/data/x", "secret", "sys/seal", "a/../b", "a/b?c"].map(isVaultPath)).toEqual([true, false, false, false, false]);
    expect(fromRows({ n: 3 }, [{ key: "m", value: "3" }])).toEqual({ m: 3 });
    expect(methodOfHost("api.Example.org")).toBe("api-example-org");
    const given = variablesOf({ envs: [STAGING, DEV], env: "staging", mine: { staging: { limits: { max: 1 } } }, mineSecrets: [], storedSecrets: [] });
    expect(variableAt("x {{ region }} y", 5)).toMatchObject({ name: "region" });
    expect(variableAt("x {{region}} y", 0)).toBeNull();
    expect(variableNamed(given, "limits.max")?.name).toBe("limits");
  });

  test("the hover says the value, its place and what it hides; a secret shows none", () => {
    const given = variablesOf({ envs: [STAGING, DEV], env: "staging", mine: { staging: { currency: "a`b" } }, mineSecrets: [{ field: "environments.staging.variables.region" }], storedSecrets: [] });
    const say = (n: string) => hoverText(given.find((g) => g.name === n)!, (p) => p.from);
    expect(say("currency")).toBe("**currency**\n\nmine `` a`b ``\n\n~~shared ` EUR `~~");
    expect(say("region").split("\n\n")[1]).toBe("secret •••");
  });
});

function Stops({ call, onDone }: { call(said: Said): Promise<string>; onDone(out: unknown): void }) {
  const { through, dialog } = useSendStops({ variables: variablesOf({ envs: [{ ...STAGING, variables: { dbPassword: "{{vault:corp/secret/data/pay#pw}}" } }], env: "staging", mine: {}, mineSecrets: [], storedSecrets: [] }), host: "s.example" });
  return (
    <>
      <button type="button" onClick={() => void through(call).then(onDone, (e: Error) => onDone(e.message))}>
        go
      </button>
      {dialog}
    </>
  );
}

describe("before a send", () => {
  test("the questions, then the references, then the call goes with both", async () => {
    const said: Said[] = [];
    const done = vi.fn();
    const call = async (s: Said) => {
      said.push(structuredClone(s));
      if (!s.answers) throw refusal("answers", ["Order number", "Password"]);
      if (!s.acceptedReferences) throw refusal("acceptedReferences", ["vault:corp/secret/data/pay#pw"]);
      return "sent";
    };
    render(<Stops call={call} onDone={done} />);
    await click(button("go"));
    await settle(5);
    expect(document.body.textContent).toContain("Before this is sent");
    expect(field("Order number").type).toBe("text");
    expect(field("Password").type).toBe("password");
    expect(await axeViolations(document.body)).toEqual([]);
    await type(field("Order number"), "42");
    await type(field("Password"), "p");
    await click(button("Send"));
    await settle(5);
    expect(document.body.textContent).toContain("The shared variable dbPassword reads this with my login and sends it to s.example.");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("Read and send"));
    await settle(5);
    expect(done).toHaveBeenCalledWith("sent");
    expect(said.at(-1)).toEqual({ answers: { "Order number": { value: "42", hide: false }, Password: { value: "p", hide: true } }, acceptedReferences: ["vault:corp/secret/data/pay#pw"] });
  });

  test("Cancel sends nothing; an answer refused again is not asked again", async () => {
    const done = vi.fn();
    const call = vi.fn(async () => Promise.reject(refusal("answers", ["Q"], "still refused")));
    render(<Stops call={call} onDone={done} />);
    await click(button("go"));
    await settle(5);
    await click(button("Cancel"));
    await settle(5);
    expect(done).toHaveBeenLastCalledWith(null);
    expect(call).toHaveBeenCalledTimes(1);
    await click(button("go"));
    await settle(5);
    await click(button("Send"));
    await settle(5);
    expect(done).toHaveBeenLastCalledWith("still refused");
  });
});

describe("a refusal", () => {
  const show = (at: string, names: string[], more: Partial<Parameters<typeof NotSent>[0]> = {}) => render(<NotSent error={{ title: "refused", field: at, names }} client={{} as never} variables={[]} {...more} />);
  test("a circle and a shared value that asks for my secret, each with its way out", async () => {
    const onShow = vi.fn();
    const onMakeMine = vi.fn();
    show("variables.circle", ["a", "b", "a"], { onShow });
    expect(document.body.textContent).toContain("Not sent: 2 variables name each other");
    expect(document.body.textContent).toContain("a → b → a");
    await click(button("Show a"));
    expect(onShow).toHaveBeenCalledWith("a");
    cleanup();
    show("variables.shared", ["greeting", "cardToken"], { onMakeMine });
    await click(button("Make greeting mine"));
    expect(onMakeMine).toHaveBeenCalledWith("greeting");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a vault: mine is set here, the API's is not", async () => {
    show("vaults.noLogin", ["corp"]);
    expect(button("Set my login…")).not.toBeNull();
    cleanup();
    show("vaults.noApiLogin", ["corp"], { onAgain: () => undefined });
    expect(document.body.textContent).toContain("Not sent: the API has no login for the vault corp");
    expect(button("Set my login…")).toBeNull();
    expect(button("Send again")).not.toBeNull();
  });
});

function vaultClient(over: Record<string, unknown> = {}) {
  const set = vi.fn(async (i: Record<string, string>) => (i["token"] === "bad" ? Promise.reject(refusal("vaults.login", ["corp"], "the vault corp refused the login")) : { vault: i["vault"], kind: i["token"] ? "token" : "appRole", setAt: Date.UTC(2026, 11, 20) }));
  const remove = vi.fn(async () => ({ removed: true }));
  return { set, remove, client: { vaults: { list: async () => ({ names: ["corp", "edge"] }), check: async () => ({ exists: false, why: "noKey" }), login: { status: async () => ({ logins: [{ vault: "corp", kind: "appRole", setAt: Date.UTC(2026, 11, 20) }] }), set, remove }, ...over } } as never };
}

describe("vaults", () => {
  test("Settings: my logins, one refused, one set, one removed", async () => {
    const { client, set, remove } = vaultClient();
    render(<VaultsSettings client={client} />);
    await settle(6);
    const row = (name: string) => document.querySelector(`[data-vault=${name}]`)!;
    expect(row("corp").textContent).toContain("AppRole, set 20 Dec 2026");
    expect(row("edge").textContent).toContain("Not set");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("Set my login…", row("edge")));
    await settle(4);
    await click(button("Token"));
    await click(button("Check and save"));
    await settle(3);
    expect(document.body.textContent).toContain("Enter the token.");
    expect(set).not.toHaveBeenCalled();
    await type(field("Token"), "bad");
    await click(button("Check and save"));
    await settle(5);
    expect(document.querySelector("[data-testid=login-refused]")?.textContent).toContain("The vault edge refuses my login");
    expect(await axeViolations(document.body)).toEqual([]);
    await type(field("Token"), "good");
    await click(button("Check and save"));
    await settle(6);
    expect(set).toHaveBeenLastCalledWith({ vault: "edge", token: "good" });
    expect(row("edge").textContent).toContain("Token, set");
    await click(document.querySelector("[aria-label='Actions for corp']"));
    await settle(3);
    await click(button("Remove my login"));
    await settle(4);
    await click(button("Remove"));
    await settle(6);
    expect(remove).toHaveBeenCalledWith({ vault: "corp" });
    expect(row("corp").textContent).toContain("Not set");
  });

  test("Settings: none and a failure", async () => {
    render(<VaultsSettings client={vaultClient({ list: async () => ({ names: [] }) }).client} />);
    await settle(5);
    expect(document.body.textContent).toContain("No vaults are set up on this server");
    cleanup();
    render(<VaultsSettings client={vaultClient({ list: async () => Promise.reject(new Error("no answer")) }).client} />);
    await settle(5);
    expect(document.querySelector("[role=alert]")).not.toBeNull();
  });

  test("a value is looked for and used, never shown", async () => {
    const onPick = vi.fn();
    render(<VaultPickDialog client={vaultClient().client} connId="c1" onClose={() => undefined} onPick={onPick} />);
    await settle(5);
    await click(button("Use it"));
    expect(document.body.textContent).toContain("Enter the path.");
    await type(field("Path"), "/secret/data/pay");
    await type(field("Key"), "pw");
    await click(button("Check"));
    await settle(5);
    expect(document.querySelector("[data-testid=vault-looked]")?.textContent).toContain("No key named pw");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("Use it"));
    expect(onPick).toHaveBeenCalledWith("vault:corp/secret/data/pay#pw");
  });

  for (const lng of ["vi", "pseudo"] as const)
    test(`Settings and the login in ${lng}`, async () => {
      await useLanguage(lng);
      const { container } = render(<VaultsSettings client={vaultClient().client} />);
      await settle(6);
      if (lng === "vi") expect(container.textContent).toContain("Đăng nhập của tôi");
      else expect(leftovers(container, ["corp", "edge", "AppRole", "20", "Dec", "2026"])).toEqual([]);
    });
});

async function openPanel(over: { importEnv?: unknown; importNetrc?: unknown } = {}, fields: Record<string, unknown> = {}) {
  const calls = { vars: [] as unknown[], secrets: [] as { field: string; value: string }[], schemes: [] as unknown[] };
  let variables: Record<string, Record<string, unknown>> = {};
  const prefs = () => ({ activeEnvironment: "staging", environmentChosen: true, variables, favourites: [], recent: [], historyBodies: false, seenVersion: 1 });
  const client = {
    api: {
      spec: { versions: async () => ({ current: null, versions: [] }) },
      prefs: { get: async () => prefs(), set: async (i: { variables?: typeof variables }) => ((variables = i.variables ?? variables), calls.vars.push(i.variables), prefs()) },
      requests: { list: async () => ({ items: [] }) },
      samples: { list: async () => ({ samples: [] }) },
      mine: { secrets: { status: async () => ({ secrets: [] }), set: async (i: { field: string; value: string }) => (calls.secrets.push({ field: i.field, value: i.value }), { field: i.field, version: 1, setAt: 1, size: 1 }), remove: async () => ({ removed: true }) } },
      variables: { importEnv: async () => over.importEnv },
      schemes: { mine: { importNetrc: async () => over.importNetrc, save: async (i: { scheme: unknown }) => (calls.schemes.push(i.scheme), {}) } },
    },
    vaults: { list: async () => ({ names: ["corp"] }), forget: async () => ({}) },
  };
  const p = record(fields);
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(10);
  const view = render(<VariablesPanel client={client as never} connId="c1" env={STAGING} profile={p} />);
  await settle(8);
  return { calls, ...view };
}
const drop = async (name: string, text: string) => {
  await click(button("Import…"));
  await settle(4);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File([text], name)], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle(8);
};

describe("the table", () => {
  test("a value that looks like a secret can move to my secrets; a number stays one", async () => {
    const { calls } = await openPanel({}, { variables: { token: "x", limit: 5 } });
    const value = (n: string) => document.querySelector(`[data-variable=${n}] input`) as HTMLInputElement;
    await type(value("limit"), "abc");
    expect(document.querySelector("[data-variable=limit]")?.textContent).toContain("Enter a number.");
    await type(value("limit"), "7");
    await settle(6);
    expect(calls.vars.at(-1)).toEqual({ staging: { limit: 7 } });
    expect(document.querySelector("[data-testid=looks-secret]")).toBeNull();
    await type(value("token"), "tok_1");
    await settle(6);
    expect(document.querySelector("[data-testid=looks-secret]")?.textContent).toContain("token looks like a secret");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("Make it my secret in staging"));
    await settle(8);
    expect(calls.secrets).toEqual([{ field: "environments.staging.variables.token", value: "tok_1" }]);
    expect(calls.vars.at(-1)).toEqual({ staging: { limit: 7 } });
  });

  test("the filters, and none that matches", async () => {
    await openPanel();
    await type(field("Search names and values"), "eur");
    expect(all("[data-variable]").map((r) => r.dataset["variable"])).toEqual(["currency"]);
    await type(field("Search names and values"), "zzz");
    expect(document.body.textContent).toContain("No variable matches these filters");
  });
});

describe("a file", () => {
  test(".env: secrets apart, one that hides another is not ticked, unread lines are said", async () => {
    const { calls } = await openPanel({ importEnv: { variables: [{ name: "tenant", value: "acme", secret: false, refers: false }, { name: "apiKey", value: "k1", secret: true, refers: false }, { name: "currency", value: "USD", secret: false, refers: false }], unread: [4] } });
    await drop("payments.env", "tenant=acme");
    expect(document.body.textContent).toContain("payments.env, into staging");
    expect(document.querySelector("[data-row=currency]")?.textContent).toContain("Hides Shared: EUR");
    expect(document.querySelector("[data-row=apiKey]")?.textContent).not.toContain("k1");
    expect(document.querySelector("[data-testid=import-unread]")?.textContent).toContain("Line 4 has no =.");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("Import 2"));
    await settle(10);
    expect(calls.vars.at(-1)).toEqual({ staging: { tenant: "acme" } });
    expect(calls.secrets).toEqual([{ field: "environments.staging.variables.apiKey", value: "k1" }]);
  });

  test("netrc: a Basic method of mine for each host of the API, the others are off", async () => {
    const { calls } = await openPanel({ importNetrc: { logins: [{ machine: "s.example", login: "ann", password: "p1", environments: ["staging"] }, { machine: "else.example", login: "b", password: "p2", environments: [] }, { login: "c", password: "p3", environments: [] }] } });
    await drop(".netrc", "machine s.example login ann password p1");
    expect(document.body.textContent).toContain("Not an address of this API");
    expect(document.body.textContent).toContain("Has no host, so it is not used");
    expect(document.body.textContent).not.toContain("p1");
    await click(button("Import 1"));
    await settle(10);
    expect(calls.schemes).toEqual([{ type: "basic", name: "s-example" }]);
    expect(calls.secrets.map((s) => s.value)).toEqual(["ann", "p1"]);
  });

  test("a file that is neither", async () => {
    await openPanel({ importEnv: { variables: [], unread: [1] } });
    await drop("photo.png", "\u0089PNG");
    expect(document.querySelector("[data-testid=import-bad]")?.textContent).toContain("photo.png is neither a .env nor a netrc file.");
  });
});

describe("Builds on", () => {
  const errorsOf = (environments: unknown[]) => profile.validate(record({ environments }));
  test("a circle, more than four, and one that is gone", () => {
    const env = (id: string, base?: string) => ({ id, name: id, baseUrl: "https://x", ...(base ? { base } : {}) });
    expect(errorsOf([env("a", "b"), env("b", "a")])).toMatchObject({ "environments.0.base": "This makes a circle: a, b, a." });
    expect(errorsOf([env("a", "b"), env("b", "c"), env("c", "d"), env("d")])).toEqual({});
    expect(errorsOf([env("a", "b"), env("b", "c"), env("c", "d"), env("d", "e"), env("e")])).toMatchObject({ "environments.0.base": "At most four environments in a row: a, b, c, d, e." });
    expect(errorsOf([env("a", "x")])).toMatchObject({ "environments.0.base": "The environment it builds on is gone. Choose another." });
  });

  test("what an environment takes is shown, typed over and taken back", async () => {
    let now: Record<string, unknown> = {};
    function Harness() {
      const [fields, setFields] = useState<Record<string, unknown>>(record().fields);
      now = fields;
      return <ConnectionForm {...({ fields, errors: {}, onFields: (patch: Record<string, unknown>) => setFields((f) => ({ ...f, ...patch })), secrets: {}, onSecrets: () => undefined, storedSecrets: new Set() } as unknown as Parameters<typeof ConnectionForm>[0])} />;
    }
    render(<Harness />);
    await settle(5);
    for (const b of all("button[aria-expanded=false]").filter((x) => x.textContent?.includes("Shared variables"))) await click(b);
    await settle(3);
    const env = () => (now["environments"] as { variables: Record<string, unknown> }[])[0]!.variables;
    const taken = () => document.querySelector("[data-taken=retries]")!;
    expect(taken().querySelector("td:last-child")?.textContent?.trim()).toBe("dev");
    expect(document.querySelector("[data-taken=region]")).not.toBeNull();
    await type(taken().querySelector("input")!, "5");
    expect(env()["retries"]).toBe(5);
    await type(taken().querySelector("input")!, "");
    expect("retries" in env()).toBe(false);
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
