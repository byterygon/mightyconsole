// The Databases tool's screens (TSK-316, DOC-33 §2 to §5; mockup docs/mockups/mightyconsole/databases):
// the profile's checks, the query tab (Run at the cursor, the server's risk choosing the procedure,
// a snapshot result, a statement without rows), the Destructive confirmation answering the server's
// challenge with the same call, a refusal naming the missing right, read-only sessions, the export
// dialog for a statement that is not Read, and the tab in Vietnamese and the pseudo-language.
import { RpcError, type StreamCall } from "@byterygon/ambidex";
import * as A from "apache-arrow";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import { fillBiUrl, isBiUrl, resetBiTools } from "@/app/bi-tools";
import { BiToolsSettings } from "@/app/bi-tools-settings";
import { ServicesContext, type MightyClient } from "@/app/client";
import { ConfirmationGate, withConfirmations } from "@/app/confirmations";
import { describeError } from "@/app/messages";
import { Toast } from "@/components/ui/toast";
import type * as api from "@/gen/api";
import manifest from "@/gen/api.manifest.json";
import type { ProfileRecord } from "@/profiles/record";
import { testProfile } from "@/profiles/server";
import { dbTool } from "@/tools/db";
import { profile as schema } from "@/tools/db/profile";
import { analyze, type AnalysisInput } from "@/tools/db/analytics-data";
import { QueryTab } from "@/tools/db/QueryTab";
import { changesSchema, dbTreeData, refresh, released, treeOf } from "@/tools/db/state";
import { dbTree, shortType } from "@/tools/db/tree";
import type { TabActionHandlers, TabProps } from "@/tools/types";
import { fake as monaco } from "../../../../packages/ui/test/fakes/monaco.ts";
import { ipcChunks } from "../../../../packages/data-grid/test/support.ts";
import { createFakeServices, everyPermission } from "./support/fake-services";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, key, render, settle, type, useLanguage, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  released("c1");
  resetBiTools();
});
beforeEach(() => monaco.reset());

const NAME = "orders-prod";
const record = (): ProfileRecord => ({ id: "01P", tool: "db", version: 1, name: NAME, createdAt: "x", updatedAt: "x", ...schema.defaults(), fields: { ...schema.defaults().fields, host: "db.example", database: "payments", user: "app_rw" } });

const summary = (over: Partial<api.DbQuerySummary> = {}): api.DbQuerySummary => ({ rowsAffected: null, rowsReturned: 2, elapsedMs: 12, notices: [], truncated: false, statementKind: "SELECT", risk: "Read", ...over });

/** A stream call that yields `chunks` then ends with `end`, or fails with `error` before any chunk. */
function call<T>(chunks: Uint8Array[], end: T, error?: unknown): StreamCall<T, Uint8Array> {
  const result = error ? Promise.reject(error) : Promise.resolve(end);
  result.catch(() => {});
  return {
    result,
    cancel: () => {},
    async *chunks() {
      if (error) throw error;
      for (const c of chunks) yield c.slice();
    },
  } as unknown as StreamCall<T, Uint8Array>;
}

const rows = () => ipcChunks(A.tableFromArrays({ id: Int32Array.from([1, 2]), email: ["a@example.org", "b@example.org"] }));

/** A plan as `db.explain.*` streams it: the JSON in chunks. */
const PLAN = JSON.stringify([{ Plan: { "Node Type": "Sort", "Plan Rows": 100, "Actual Rows": 100, "Actual Total Time": 100, "Actual Loops": 1, Plans: [{ "Node Type": "Seq Scan", "Relation Name": "orders", "Plan Rows": 10, "Actual Rows": 9000, "Actual Total Time": 90, "Actual Loops": 1, Filter: "(status = 'x')" }] }, "Execution Time": 101 }]);
const planned = (json: string = PLAN) => {
  const bytes = new TextEncoder().encode(json);
  return call([bytes.slice(0, 7), bytes.slice(7)], summary({ rowsReturned: null }));
};

/** What classify answers, as the server's classifier would for these statements. */
function classifyOf(sql: string): api.Classification {
  const s = sql.trim().toUpperCase();
  if (s.startsWith("SELECT")) return { risk: "Read", statements: 1, kind: "SELECT" };
  if (s.startsWith("DELETE") && !s.includes("WHERE")) return { risk: "Destructive", statements: 1, kind: "DELETE" };
  if (s.startsWith("UPDATE")) return { risk: "Write", statements: 1, kind: "UPDATE" };
  return { risk: "Write", statements: 1, kind: "unparseable" };
}

interface Db {
  read: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  confirm: ReturnType<typeof vi.fn>;
  explain: { read: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
  open: ReturnType<typeof vi.fn>;
}

function setup(options: { me?: Partial<api.Me>; readOnly?: boolean; sql?: string; wrap?: boolean; params?: Record<string, unknown> } = {}) {
  const fake = createFakeServices();
  const db: Db = {
    read: vi.fn(() => call(rows(), summary())),
    write: vi.fn(() => call([], summary({ rowsReturned: null, rowsAffected: 1, statementKind: "UPDATE", risk: "Write" }))),
    destroy: vi.fn(() => call([], summary({ rowsReturned: null, rowsAffected: 3, statementKind: "DELETE", risk: "Destructive" }))),
    confirm: vi.fn(async () => ({})),
    explain: { read: vi.fn(() => planned()), write: vi.fn(() => planned()), destroy: vi.fn(() => planned()) },
    open: vi.fn(async () => ({ sessionId: "s1", readOnly: options.readOnly ?? false })),
  };
  const raw = fake.services.client as unknown as Record<string, unknown>;
  raw["db"] = {
    connect: vi.fn(async () => ({ connId: "c1", readOnly: options.readOnly ?? false, unencrypted: false, serverVersion: "16.4" })),
    disconnect: vi.fn(async () => ({})),
    query: { classify: vi.fn(async ({ sql }: { sql: string }) => classifyOf(sql)), read: db.read, write: db.write, destroy: db.destroy },
    sessions: { open: db.open, close: vi.fn(async () => ({})) },
    schema: { schemas: vi.fn(async () => ["public"]), tables: vi.fn(async () => []), columns: vi.fn(async () => []) },
    export: vi.fn(),
    explain: db.explain,
  };
  (raw["app"] as Record<string, unknown>)["confirmations"] = { confirm: db.confirm, get: vi.fn() };
  // The app's client: Destructive procedures wrapped for the shared dialog (streams are left alone).
  const client = options.wrap ? withConfirmations(fake.services.client, new ConfirmationGate()) : fake.services.client;
  const me = { ...fake.server.me, ...options.me };
  const actions: { latest: TabActionHandlers } = { latest: {} };
  const props: TabProps = {
    tab: { id: "t1", tool: "db", profileId: "01P", title: "Query 1", pinned: false, kind: "db.query", params: { n: 1, sql: options.sql ?? "SELECT id, email FROM public.orders;", ...options.params } },
    profile: record(),
    connId: "c1",
    client,
    active: true,
    useTabActions: (handlers) => {
      actions.latest = handlers;
    },
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    navigate: vi.fn(),
    openSettings: vi.fn(),
  };
  const wrapIn = (ui: ReactNode) => (
    <ServicesContext.Provider value={{ ...fake.services, client }}>
      <AccessProvider value={{ me, admins: null, openMyAccess: () => {} }}>
        <Toast>{ui}</Toast>
      </AccessProvider>
    </ServicesContext.Provider>
  );
  return { fake, db, props, client, wrapIn, actions };
}

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const editor = () => monaco.editors.find((e) => e.textarea.isConnected)!;

async function mount(options: Parameters<typeof setup>[0] = {}) {
  const s = setup(options);
  await dbTool.connect(s.client as MightyClient, record());
  const view = render(s.wrapIn(<QueryTab {...s.props} />));
  await waitFor(() => monaco.editors.some((e) => e.textarea.isConnected), "the editor");
  await settle(2);
  return { ...s, container: view.container };
}

async function badge(risk: api.SqlRisk) {
  await waitFor(() => $("[data-testid=db-risk]")?.getAttribute("data-risk") === risk, `the ${risk} badge`);
}

describe("the profile", () => {
  test("Test connection calls the tool's own test procedure, for every tool that has one", async () => {
    const tools = manifest.procedures.flatMap((p) => (/^[a-z0-9]+\.test$/.test(p.name) ? [p.name.split(".")[0]!] : []));
    expect(tools).toContain("db");
    for (const tool of tools) {
      const call = vi.fn(async () => ({}));
      const client = new Proxy({}, { get: (_, name) => (name === tool ? { test: call } : undefined) }) as MightyClient;
      await testProfile(client, { ...record(), tool });
      expect(call, tool).toHaveBeenCalledTimes(1);
    }
  });

  test("a new connection uses TLS; host, database and user are required; a client certificate needs its key", () => {
    const d = schema.defaults();
    expect(d.fields["tls"]).toEqual({ enabled: true });
    expect(d.fields["engine"]).toBe("postgresql");
    const rec = { ...record(), fields: { ...d.fields } };
    expect(Object.keys(schema.validate(rec)).sort()).toEqual(["database", "host", "user"]);
    const cert = { ...record(), fields: { ...record().fields, tls: { enabled: true, clientCertPem: "-----BEGIN CERTIFICATE-----" } } };
    expect(schema.validate(cert)["tls.clientKeyPem"]).toBeDefined();
    expect(schema.validate({ ...cert, storedSecrets: ["clientKeyPem"] })["tls.clientKeyPem"]).toBeUndefined();
    expect(schema.validate({ ...record(), fields: { ...record().fields, port: 70000 } })["port"]).toBeDefined();
    expect(dbTool.profileBadges?.({ ...record(), fields: { ...record().fields, tls: { enabled: false } } }).map((b) => b.tone)).toEqual(["warning"]);
  });

  test("the tree shows PostgreSQL's short type names", () => {
    expect(["timestamp with time zone", "timestamp(3) without time zone", "time with time zone", "character varying(64)", "character(3)", "double precision", "bigint", "character varying[]"].map(shortType)).toEqual(["timestamptz", "timestamp(3)", "timetz", "varchar(64)", "char(3)", "float8", "bigint", "varchar[]"]);
  });

  test("statements that change the schema read the tree again", () => {
    expect(changesSchema("CREATE TABLE")).toBe(true);
    expect(changesSchema("DROP INDEX")).toBe(true);
    expect(changesSchema("UPDATE")).toBe(false);
  });
});

describe("the query tab", () => {
  test("Run takes the statement at the cursor, calls the procedure classify names, and shows the rows as a snapshot", async () => {
    const { db, container } = await mount({ sql: "SELECT id, email FROM public.orders;\nUPDATE public.orders SET status = 'x' WHERE id = 1;" });
    editor().cursorAt(3);
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => db.read.mock.calls.length === 1, "db.query.read");
    expect(db.read.mock.calls[0]![0]).toMatchObject({ connId: "c1", sessionId: "s1", maxRows: null });
    expect((db.read.mock.calls[0]![0] as api.DbQueryInput).sql).toMatch(/^SELECT id, email FROM public\.orders;?$/);
    await waitFor(() => $("[data-testid=db-snapshot]") !== null, "the snapshot");
    expect($("[data-testid=db-status]")?.textContent).toContain("2 rows in");
    expect($("[data-testid=db-query] header")?.textContent).toContain("database payments as app_rw · PostgreSQL 16.4");
    // Two statements: the one that runs is marked.
    expect(monaco.decorations).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);

    // The cursor on the UPDATE: Write, and db.query.write; the result has no rows.
    editor().cursorAt(50);
    await badge("Write");
    await click($("[data-testid=db-run]"));
    await waitFor(() => db.write.mock.calls.length === 1, "db.query.write");
    await waitFor(() => $("[data-testid=db-written]") !== null, "what the statement did");
    expect($("[data-testid=db-status]")?.textContent).toContain("UPDATE · 1 row changed");
    expect(db.open).toHaveBeenCalledTimes(1);
  });

  test("the chart opens beside the result, is kept in the tab's params and comes back from them", async () => {
    vi.stubGlobal("Worker", class {
      onmessage = null;
      postMessage() {}
      terminate() {}
    });
    try {
      const first = await mount();
      await badge("Read");
      expect($("[data-testid=db-chart-toggle]")).toBeNull();
      await click($("[data-testid=db-run]"));
      await waitFor(() => $<HTMLButtonElement>("[data-testid=db-chart-toggle]")?.disabled === false, "the Chart toggle");
      await click($("[data-testid=db-chart-toggle]"));
      await waitFor(() => $("[data-testid=db-chart]") !== null, "the panel");
      expect(vi.mocked(first.props.navigate!).mock.lastCall![0].params).toMatchObject({ n: 1, sql: "SELECT id, email FROM public.orders;", chart: { open: true, type: "line" } });
      cleanup();
      released("c1");
      const again = setup();
      again.props.tab.params["chart"] = { open: true, type: "bar" };
      await dbTool.connect(again.client as MightyClient, record());
      render(again.wrapIn(<QueryTab {...again.props} />));
      await waitFor(() => $<HTMLButtonElement>("[data-testid=db-run]")?.disabled === false, "Run");
      await click($("[data-testid=db-run]"));
      await waitFor(() => $("[data-testid=db-chart]") !== null, "the panel again");
      expect($("[data-testid=db-chart] [aria-pressed=true]")?.textContent).toBe("Bar");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Pivot's Run on the server writes the GROUP BY of the statement into a new tab and runs nothing", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("Worker", class {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      postMessage(input: AnalysisInput) {
        posted.push(input);
        queueMicrotask(() => this.onmessage?.({ data: { result: analyze(input) } }));
      }
      terminate() {}
    });
    try {
      const { db, props } = await mount({ sql: "SELECT id, email FROM public.orders;" });
      await badge("Read");
      // The whole text selected, its `;` with it.
      editor().textarea.setSelectionRange(0, editor().textarea.value.length);
      editor().textarea.dispatchEvent(new Event("select"));
      await settle(2);
      await badge("Read");
      await click($("[data-testid=db-run]"));
      await waitFor(() => $<HTMLButtonElement>("[data-testid=db-pivot-toggle]")?.disabled === false, "the Pivot toggle");
      await click($("[data-testid=db-pivot-toggle]"));
      const run = () => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=db-pivot] button")].find((b) => b.textContent?.includes("Run on the server"))!;
      await waitFor(() => posted.length > 0 && !run().disabled, "the pivot");
      expect(props.openTab).not.toHaveBeenCalled();
      await click(run());
      const opened = vi.mocked(props.openTab).mock.lastCall![0];
      expect(opened.kind).toBe("db.query");
      expect(opened.params["sql"]).toBe('-- Pivot: email, sum of id\nSELECT "email",\n       sum("id") AS "sum"\nFROM (\nSELECT id, email FROM public.orders\n) AS q\nGROUP BY "email";');
      expect(db.read).toHaveBeenCalledTimes(1);
      // One panel at a time.
      await click($("[data-testid=db-profile-toggle]"));
      await waitFor(() => $("[data-testid=db-profile]") !== null, "the profile");
      expect($("[data-testid=db-pivot]")).toBeNull();
      await click($("[data-testid=db-chart-toggle]"));
      await waitFor(() => $("[data-testid=db-chart]") !== null, "the chart");
      expect($("[data-testid=db-profile]")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Explain analyze shows the plan with the slowest step and the worst estimate, as a tree, a table and JSON", async () => {
    const { db, actions, container } = await mount();
    await badge("Read");
    actions.latest.explainAnalyze!();
    await waitFor(() => $("[data-testid=db-plan]") !== null, "the plan");
    expect(db.explain.read.mock.calls[0]![0]).toMatchObject({ connId: "c1", sessionId: "s1", analyze: true });
    expect(db.read).not.toHaveBeenCalled();
    const plan = () => $("[data-testid=db-plan]")!.textContent!;
    expect(plan()).toContain("Slowest");
    expect(plan()).toContain("Estimate ×900");
    // The slowest step is selected: its facts are beside the tree.
    expect($("[data-testid=db-plan] aside")!.textContent).toContain("(status = 'x')");
    expect(await axeViolations(container)).toEqual([]);
    const view = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("[data-testid=db-plan] button")].find((b) => b.textContent === name)!;
    await click(view("Table"));
    expect(document.querySelectorAll("[data-testid=db-plan] tbody tr")).toHaveLength(2);
    expect(await axeViolations(container)).toEqual([]);
    await click(view("Sort"));
    expect($("[data-testid=db-plan] aside h3")!.textContent).toBe("Sort");
    await click(view("JSON"));
    expect($("[data-testid=db-plan] aside")).toBeNull();
    expect(plan()).toContain("Execution Time");
  });

  test("Explain calls the procedure the risk names; Explain analyze of a write calls read, and shows the server's refusal", async () => {
    const { db, actions } = await mount({ sql: "UPDATE public.orders SET status = 'x' WHERE id = 1;" });
    await badge("Write");
    actions.latest.explain!();
    await waitFor(() => $("[data-testid=db-plan]") !== null, "the plan");
    expect(db.explain.write.mock.calls[0]![0]).toMatchObject({ analyze: false });
    expect($("[data-testid=db-status]")!.textContent).toContain("estimates only, not run");
    db.explain.read.mockImplementationOnce(() => call([], summary(), new RpcError("InvalidArgument", "EXPLAIN ANALYZE runs the statement", { details: { kind: "ExplainAnalyzeNeedsRead", risk: "Write", statementKind: "UPDATE" } })));
    actions.latest.explainAnalyze!();
    await waitFor(() => $("[data-testid=db-error]")?.getAttribute("data-kind") === "ExplainAnalyzeNeedsRead", "the refusal");
    expect($("[data-testid=db-error]")!.textContent).toContain("run it in the query tab");
    expect([db.explain.write.mock.calls.length, db.write.mock.calls.length]).toEqual([1, 0]);
  });

  test("Explain of a DELETE without WHERE asks for the name in words that say nothing runs", async () => {
    const { db, actions } = await mount({ sql: "DELETE FROM billing.invoices_archive;", wrap: true });
    db.explain.destroy.mockImplementationOnce(() => call([], summary(), new RpcError("ApprovalRequired", "approval required", { details: { approval_id: "ap-2" } })));
    await badge("Destructive");
    actions.latest.explain!();
    await waitFor(() => $("[data-testid=db-confirm]") !== null, "the confirmation");
    const dialog = $("[data-testid=db-confirm]")!;
    expect(dialog.textContent).toContain(`Explain DELETE on ${NAME}?`);
    expect(dialog.textContent).toContain("nothing runs and no data changes");
    expect(dialog.textContent).not.toMatch(/Run DELETE|cannot be undone/);
    await type($<HTMLInputElement>("[data-testid=db-confirm] input")!, NAME);
    await click(dialog.querySelector<HTMLButtonElement>("button[type=submit]"));
    await waitFor(() => $("[data-testid=db-plan]") !== null, "the plan");
    expect(db.explain.destroy.mock.calls[1]![0]).toMatchObject({ connectionName: NAME, analyze: false });
    expect(db.destroy).not.toHaveBeenCalled();
  });

  test("a plan's times are milliseconds with decimals; a very long condition is cut beside the tree", async () => {
    const { db, actions } = await mount();
    const long = `(note = '${"x".repeat(2000)}end')`;
    db.explain.read.mockImplementationOnce(() => planned(JSON.stringify([{ Plan: { "Node Type": "Seq Scan", Filter: long, "Actual Rows": 1, "Actual Total Time": 1900.25, "Actual Loops": 1 }, "Execution Time": 0.042 }])));
    await badge("Read");
    actions.latest.explainAnalyze!();
    await waitFor(() => $("[data-testid=db-plan]") !== null, "the plan");
    expect($("[data-testid=db-status]")!.textContent).toContain("0.042 ms");
    const side = $("[data-testid=db-plan] aside")!.textContent!;
    expect(side).toContain("1,900.3 ms");
    expect(side).toContain("cut here");
    expect(side).not.toContain("end')");
  });

  test("a late plan does not replace a newer one", async () => {
    const { db, actions } = await mount();
    await badge("Read");
    const answers: (() => void)[] = [];
    const held = (type: string) => {
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      answers.push(open);
      const bytes = new TextEncoder().encode(JSON.stringify([{ Plan: { "Node Type": type } }]));
      return {
        result: gate.then(() => summary()),
        // Its cancel has not reached the server: the answer still comes.
        cancel: () => {},
        async *chunks() {
          await gate;
          yield bytes;
        },
      };
    };
    db.explain.read.mockImplementationOnce(() => held("Older")).mockImplementationOnce(() => held("Newer"));
    // Two presses before the first call is made.
    actions.latest.explain!();
    actions.latest.explain!();
    await waitFor(() => answers.length === 2, "both calls");
    answers[1]!();
    await waitFor(() => $("[data-testid=db-plan]") !== null, "the newer plan");
    answers[0]!();
    await settle(3);
    expect($("[data-testid=db-plan]")!.textContent).toContain("Newer");
    expect($("[data-testid=db-plan]")!.textContent).not.toContain("Older");
  });

  test("a row limit that is not a positive whole number is neither restored nor kept", async () => {
    for (const maxRows of [-5, 1.5, 0]) {
      const s = setup();
      await dbTool.connect(s.client as MightyClient, record());
      render(s.wrapIn(<QueryTab {...s.props} tab={{ ...s.props.tab, params: { ...s.props.tab.params, maxRows } }} />));
      const limit = () => $<HTMLInputElement>('input[aria-label="Row limit"]')!;
      await waitFor(() => limit() !== null, "the row limit");
      expect(limit().value).toBe("");
      await type(limit(), String(maxRows));
      limit().blur();
      await settle(2);
      const kept = (s.props.navigate as ReturnType<typeof vi.fn>).mock.calls.map(([place]) => place.params.maxRows);
      expect(kept.filter((n) => n !== undefined && n !== null && !(Number.isInteger(n) && n > 0))).toEqual([]);
      cleanup();
      released("c1");
    }
  });

  test("a Destructive statement: the server's challenge is answered with the typed name, then the same call goes again", async () => {
    const { db, container } = await mount({ sql: "DELETE FROM billing.invoices_archive;", wrap: true });
    const challenge = new RpcError("ApprovalRequired", "approval required", { details: { approval_id: "ap-1" } });
    db.destroy.mockImplementationOnce(() => call([], summary(), challenge));
    await badge("Destructive");
    expect($("[data-testid=db-run]")?.textContent).toContain("Run…");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-confirm]") !== null, "the confirmation");
    const first = db.destroy.mock.calls[0]![0] as api.DbDestroyInput;
    expect(first.connectionName).toBe(NAME);
    const submit = [...document.querySelectorAll<HTMLButtonElement>("[data-testid=db-confirm] button[type=submit]")][0]!;
    expect(submit.disabled).toBe(true);
    await type($<HTMLInputElement>("[data-testid=db-confirm] input")!, "orders-pro");
    expect(submit.disabled).toBe(true);
    await type($<HTMLInputElement>("[data-testid=db-confirm] input")!, NAME);
    expect(submit.disabled).toBe(false);
    expect(await axeViolations(container.ownerDocument.body)).toEqual([]);
    await click(submit);
    await waitFor(() => db.destroy.mock.calls.length === 2, "the call again");
    expect(db.confirm).toHaveBeenCalledWith({ approvalId: "ap-1", typed: NAME });
    expect(db.destroy.mock.calls[1]![0]).toEqual(first);
    await waitFor(() => $("[data-testid=db-written]") !== null, "the rows deleted");
    expect($("[data-testid=db-status]")?.textContent).toContain("DELETE · 3 rows deleted");
  });

  test("a refusal names the missing right and offers Copy access request; nothing runs", async () => {
    const { db } = await mount({ sql: "UPDATE public.orders SET status = 'x' WHERE id = 1;", me: { roles: [{ role: "viewer", scope: null, via: "pinned" }], permissions: everyPermission().filter((g) => g.perm === "db.read") } });
    db.write.mockImplementationOnce(() => call([], summary(), new RpcError("PermissionDenied", "permission denied", { details: { perm: "db.write", target: { kind: "profile", id: "01P" }, reason: "missing" } })));
    await badge("Write");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-refused]") !== null, "the refusal");
    expect($("[data-testid=db-refused]")?.getAttribute("data-perm")).toBe("db.write");
    expect($("[data-testid=db-refused]")?.textContent).toContain("Not allowed: UPDATE changes data");
    expect($("[data-testid=copy-access-request]")).not.toBeNull();
  });

  test("read only: the title's badge, the banner, and the status bar's words", async () => {
    await mount({ readOnly: true, me: { roles: [{ role: "viewer", scope: null, via: "pinned" }], permissions: everyPermission().filter((g) => g.perm === "db.read") } });
    expect($("[data-testid=db-read-only-badge]")).not.toBeNull();
    expect($("[data-testid=db-read-only]")?.textContent).toContain("This session cannot change data.");
    expect(dbTool.statusText?.(record(), "c1")).toBe("PostgreSQL 16.4 · payments · app_rw · read only");
  });

  test("read only is each tab's own: a newer read-write session does not clear an older read-only tab", async () => {
    const s = setup({ readOnly: true, me: { roles: [{ role: "viewer", scope: null, via: "pinned" }], permissions: everyPermission().filter((g) => g.perm === "db.read") } });
    // A role change between the two tabs: the first session opens read only, the second read-write.
    s.db.open.mockImplementationOnce(async () => ({ sessionId: "s1", readOnly: true })).mockImplementationOnce(async () => ({ sessionId: "s2", readOnly: false }));
    await dbTool.connect(s.client as MightyClient, record());
    render(
      s.wrapIn(
        <>
          <div data-testid="tab-a">
            <QueryTab {...s.props} />
          </div>
          <div data-testid="tab-b">
            <QueryTab {...s.props} tab={{ ...s.props.tab, id: "t2", title: "Query 2" }} />
          </div>
        </>,
      ),
    );
    await waitFor(() => monaco.editors.filter((e) => e.textarea.isConnected).length === 2, "both editors");
    const inTab = (tab: string, selector: string) => $(`[data-testid=${tab}] ${selector}`);
    for (const tab of ["tab-a", "tab-b"]) {
      await waitFor(() => inTab(tab, "[data-testid=db-risk]")?.getAttribute("data-risk") === "Read", `${tab} classified`);
      await click(inTab(tab, "[data-testid=db-run]"));
      await waitFor(() => inTab(tab, "[data-testid=db-snapshot]") !== null, `${tab} rows`);
    }
    expect(s.db.open).toHaveBeenCalledTimes(2);
    expect(inTab("tab-a", "[data-testid=db-read-only-badge]")).not.toBeNull();
    expect(inTab("tab-a", "[data-testid=db-read-only]")).not.toBeNull();
    expect(inTab("tab-b", "[data-testid=db-read-only-badge]")).toBeNull();
    expect(inTab("tab-b", "[data-testid=db-read-only]")).toBeNull();
    // The status bar shows the connection's own answer (db.connect), which no tab overwrites.
    expect(dbTool.statusText?.(record(), "c1")).toBe("PostgreSQL 16.4 · payments · app_rw · read only");
  });

  test("a syntax error is marked in the editor at its position", async () => {
    const { db } = await mount({ sql: "SELECT id\nFORM t;" });
    db.read.mockImplementationOnce(() => call([], summary(), new RpcError("InvalidArgument", "syntax error at or near \"FORM\"", { details: { kind: "Syntax", message: 'syntax error at or near "FORM"', position: 11, sqlstate: "42601" } })));
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-error]")?.getAttribute("data-kind") === "Syntax", "the syntax error");
    expect(monaco.markers).toEqual([expect.objectContaining({ startLineNumber: 2, startColumn: 1 })]);
    expect($("[data-testid=db-error]")?.textContent).toContain("42601");
  });

  test("a text cell opens in the viewer (a double click on it)", async () => {
    const { db } = await mount();
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => db.read.mock.calls.length === 1 && $(".bdg-body [role=gridcell]") !== null, "the cells");
    const cell = [...document.querySelectorAll(".bdg-body [role=gridcell]")].find((c) => c.textContent === "a@example.org")!;
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await waitFor(() => $("[data-testid=db-cell]")?.textContent?.includes("a@example.org") === true, "the value's sheet");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("while a statement runs the tab says Stop has something to end (Shift+Escape)", async () => {
    const { db, actions } = await mount();
    const cancel = vi.fn();
    db.read.mockImplementationOnce(() => ({ result: new Promise(() => {}), cancel, chunks: async function* () { await new Promise(() => {}); } }) as unknown as ReturnType<typeof call>);
    await badge("Read");
    expect(actions.latest.stoppable).toBe(false);
    await click($("[data-testid=db-run]"));
    await waitFor(() => actions.latest.stoppable === true, "running");
    actions.latest.stop!();
    expect(cancel).toHaveBeenCalled();
  });

  test("a database error shows its correlation id under Details", async () => {
    const { db } = await mount({ sql: "SELECT nope FROM public.orders;" });
    db.read.mockImplementationOnce(() => call([], summary(), new RpcError("InvalidArgument", "column does not exist", { correlation_id: "c-7f3a", details: { kind: "Database", message: 'column "nope" does not exist', sqlstate: "42703" } })));
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-error]") !== null, "the error");
    expect($("[data-testid=db-error] details")?.textContent).toContain("c-7f3a");
  });

  test("a database error names its table and constraint, a failed way its hop", async () => {
    const { db } = await mount();
    const facts = () => $("[data-testid=db-error] dl")?.textContent ?? "";
    db.read.mockImplementationOnce(() => call([], summary(), new RpcError("FailedPrecondition", "duplicate key", { details: { kind: "Database", message: "duplicate key", sqlstate: "23505", vendorCode: null, table: "public.refunds", constraint: "refunds_payment_id_key" } })));
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => facts() !== "", "the error");
    expect(facts()).toContain("Tablepublic.refunds");
    expect(facts()).toContain("Constraintrefunds_payment_id_key");
    const hop = { index: 0, kind: "ssh", label: "jump.example:22" };
    db.read.mockImplementationOnce(() => call([], summary(), new RpcError("Unavailable", "timed out", { details: { kind: "Connection", message: "timed out", hop } })));
    await click($("[data-testid=db-run]"));
    await waitFor(() => facts().includes("Failed at"), "the hop");
    expect(facts()).toContain("jump.example:22");
    expect(facts()).toContain("Not sent");
  });

  test("a session that cannot open names the hop too", async () => {
    const { db } = await mount();
    db.open.mockImplementationOnce(async () => {
      throw new RpcError("Unavailable", "hop 1 timed out", { details: { kind: "Connect", system: "db", message: "hop 1 timed out", retryable: true, hop: { index: 0, kind: "ssh", label: "jump.example:22" } } });
    });
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-error] dl")?.textContent?.includes("jump.example:22") === true, "the hop");
  });

  test("the row limit is kept with the tab, no limit too", async () => {
    const s = setup();
    await dbTool.connect(s.client as MightyClient, record());
    const withLimit = (maxRows: number | null): TabProps => ({ ...s.props, tab: { ...s.props.tab, params: { ...s.props.tab.params, maxRows } } });
    const limit = () => $<HTMLInputElement>('input[aria-label="Row limit"]')!;
    render(s.wrapIn(<QueryTab {...withLimit(250)} />));
    await waitFor(() => limit() !== null, "the row limit");
    expect(limit().value).toBe("250");
    await type(limit(), "40");
    limit().blur();
    await waitFor(() => (s.props.navigate as ReturnType<typeof vi.fn>).mock.calls.some(([place]) => place.params.maxRows === 40), "the limit in the params");
    cleanup();
    released("c1");
    (s.client as unknown as { db: { connect: ReturnType<typeof vi.fn> } }).db.connect.mockImplementationOnce(async () => ({ connId: "c1", readOnly: false, unencrypted: false, defaultRowLimit: 500 }));
    await dbTool.connect(s.client as MightyClient, record());
    render(s.wrapIn(<QueryTab {...withLimit(null)} />));
    await waitFor(() => limit() !== null, "the row limit");
    expect(limit().value).toBe("");
  });

  test("a column width stays in this browser for results with the same columns", async () => {
    const key = `mightyconsole:@human%3Aaccount%3A01ADMIN:columns.db.results.${JSON.stringify(["id", "email"])}`;
    localStorage.setItem(key, "[222,333]");
    await mount();
    await badge("Read");
    await click($("[data-testid=db-run]"));
    const header = () => [...document.querySelectorAll<HTMLElement>("[role=columnheader]")].slice(1);
    await waitFor(() => header()[0]?.style.width === "222px", "the kept width");
    const handle = header()[0]!.querySelector<HTMLElement>(".bdg-resize")!;
    handle.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 100 }));
    handle.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160 }));
    handle.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 160 }));
    await settle(2);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([282, 333]);
    localStorage.removeItem(key);
  });

  test("Export sends the options, shows its progress and Cancel ends it", async () => {
    const { client } = await mount();
    const cancel = vi.fn();
    const exporting = vi.fn((_input: api.DbExportInput, _options?: unknown) => ({
      result: new Promise(() => {}),
      cancel,
      chunks: async function* () {
        yield new Uint8Array(1.5 * 1024 * 1024);
        await new Promise(() => {});
      },
    }));
    (client as unknown as { db: { export: unknown } }).db.export = exporting;
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $(".bdg-body [role=gridcell]") !== null, "the result");
    const button = (within: string, text: string) => [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((b) => b.textContent?.trim().startsWith(text))!;
    const labelled = (text: string) => [...document.querySelectorAll<HTMLLabelElement>("[data-testid=db-export] label")].find((l) => l.textContent?.trim().startsWith(text))!;
    await click(button("[data-testid=db-result]", "Export"));
    await waitFor(() => $("[data-testid=db-export]") !== null, "the dialog");
    await click($("[data-testid=db-export] summary"));
    await click(labelled("Header").querySelector<HTMLElement>("[role=checkbox]"));
    await type(labelled("Delimiter").control as HTMLInputElement, ";");
    await type(labelled("Null").control as HTMLInputElement, "NULL");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("[data-testid=db-export]", "Export"));
    await waitFor(() => exporting.mock.calls.length === 1, "db.export");
    expect(exporting.mock.calls[0]![0]).toMatchObject({ format: "csv", options: { header: false, delimiter: ";", quote: '"', nullText: "NULL", lineEnding: "lf" }, maxRows: null });
    await waitFor(() => $("[data-testid=db-export]")?.textContent?.includes("1.5 MiB of at most 256 MiB") === true, "the progress");
    await click(button("[data-testid=db-export]", "Cancel"));
    expect(cancel).toHaveBeenCalled();
  });

  test("Export of a statement that is not Read explains and offers Close only", async () => {
    await mount({ sql: "UPDATE public.orders SET status = 'x' WHERE id = 1;" });
    await badge("Write");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-written]") !== null, "the result");
    const exportButton = [...document.querySelectorAll<HTMLButtonElement>("[data-testid=db-result] button")].find((b) => b.textContent?.includes("Export"))!;
    await click(exportButton);
    await waitFor(() => $("[data-testid=db-export-not-read]") !== null, "the explanation");
    expect([...document.querySelectorAll("[data-testid=db-export] button")].map((b) => b.textContent?.trim()).filter(Boolean)).toEqual(["Close"]);
  });
});

describe("exports for BI tools and Open in (TSK-72)", () => {
  const button = (within: string, text: string) => [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((b) => b.textContent?.trim().startsWith(text))!;
  const items = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  const item = (text: string) => items().find((i) => i.textContent?.includes(text))!;
  const biTools: api.BiTool[] = [
    { name: "Superset", url: "https://bi.corp.example/sqllab/?sql={sql}&db={database}" },
    { name: "Search", url: "https://meta.corp.example/search?q={schema}.{table}" },
    { name: "Old", url: "javascript:alert({sql})" },
  ];
  const run = async () => {
    await click($("[data-testid=db-run]"));
    await waitFor(() => $("[data-testid=db-result] [role=toolbar]") !== null && !button("[data-testid=db-result]", "Open in").hasAttribute("data-disabled"), "the result");
    await click(button("[data-testid=db-result]", "Open in"));
    await waitFor(() => items().length > 0, "the menu");
  };

  test("a link takes only http and https, and encodes every value", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//x.example/", "https://u:p@x.example/", "https://{database}.example/", "https://x.example{sql}", "https://x.example\\@y.example/", "https://x.example/?q={password}"]) {
      expect(isBiUrl(bad), bad).toBe(false);
      expect(fillBiUrl(bad, { sql: "1" }), bad).toBeNull();
    }
    expect(fillBiUrl("https://x.example/?q={sql}#{table}", { sql: "a&b=#'?/ \uD800", table: "t t" })).toEqual({ href: "https://x.example/?q=a%26b%3D%23'%3F%2F%20%EF%BF%BD#t%20t" });
    expect(fillBiUrl("https://x.example/{table}", { sql: "1" })).toEqual({ missing: "table" });
    for (const [template, table] of [["https://x.example/a/{table}/edit", ".."], ["https://x.example/a/{table}", "."], ["https://x.example/a/.{table}?q=1", "."]] as const) {
      expect(fillBiUrl(template, { table }), template).toEqual({ dots: "table" });
    }
    expect(fillBiUrl("https://x.example/a/{table}.csv?q={table}", { table: ".." })).toEqual({ href: "https://x.example/a/...csv?q=.." });
  });

  test("Open in: ordinary links in a new tab, the table's names only for its own statement", async () => {
    const sql = 'SELECT * FROM "public"."orders" LIMIT 1000;';
    const { client, props } = await mount({ sql, me: { biTools }, params: { table: "public.orders", fromSchema: "public" } });
    await badge("Read");
    await run();
    const superset = item("Superset");
    expect([superset.tagName, superset.getAttribute("target"), superset.getAttribute("rel")]).toEqual(["A", "_blank", "noopener noreferrer"]);
    const href = new URL(superset.getAttribute("href")!);
    expect([href.searchParams.get("sql"), href.searchParams.get("db")]).toEqual([sql.slice(0, -1), "payments"]);
    expect(item("Search").getAttribute("href")).toBe("https://meta.corp.example/search?q=public.orders");
    expect(item("Old").hasAttribute("href")).toBe(false);
    expect(await axeViolations(document.body)).toEqual([]);
    await click(item("BI tools in Settings"));
    expect(props.openSettings).toHaveBeenCalledWith("databases");
    expect((client as unknown as { db: { export: ReturnType<typeof vi.fn> } }).db.export).not.toHaveBeenCalled();
  });

  test("Open in never puts a statement that writes into a link", async () => {
    await mount({ sql: "UPDATE public.orders SET status = 'x' WHERE id = 1;", me: { biTools } });
    await badge("Write");
    await run();
    expect(item("Superset").hasAttribute("href")).toBe(false);
    expect(item("Superset").textContent).toContain("Only for a statement that reads");
  });

  test("Export offers Parquet and Arrow, without the text options", async () => {
    const { client } = await mount();
    const exporting = vi.fn((_input: api.DbExportInput) => call([new Uint8Array(4)], { rows: 2, bytes: 4 }));
    (client as unknown as { db: { export: unknown } }).db.export = exporting;
    const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    await badge("Read");
    await click($("[data-testid=db-run]"));
    await waitFor(() => $(".bdg-body [role=gridcell]") !== null, "the result");
    await click(button("[data-testid=db-result]", "Export"));
    await waitFor(() => $("[data-testid=db-export]") !== null, "the dialog");
    await click($("[data-testid=db-export] [role=combobox]"));
    await click([...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent === "Parquet")!);
    await settle(2);
    expect($("[data-testid=db-export] summary")).toBeNull();
    expect($("[data-testid=db-export]")!.textContent).toContain("zstd");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("[data-testid=db-export]", "Export"));
    await waitFor(() => created.mock.calls.length === 1, "the download");
    expect(exporting.mock.calls[0]![0]).toMatchObject({ format: "parquet" });
    expect((created.mock.calls[0]![0] as Blob).type).toBe("application/vnd.apache.parquet");
    created.mockRestore();
  });

  test("Settings: a preset is saved once its host is the person's own, a URL that is not allowed is not", async () => {
    const { client, wrapIn } = setup();
    const set = vi.fn(async (_input: api.PreferencesSetInput) => ({}));
    (client as unknown as { app: { preferences: unknown } }).app.preferences = { set };
    render(wrapIn(<BiToolsSettings client={client as MightyClient} />));
    await settle(2);
    expect(document.body.textContent).toContain("No BI tools added");
    await click(button("body", "Add BI tool"));
    await waitFor(() => items().length === 3, "the presets");
    await click(item("Superset"));
    await settle(2);
    const url = "https://superset.example.com/sqllab/?sql={sql}";
    const input = [...document.querySelectorAll<HTMLInputElement>("input")].find((i) => i.value === url)!;
    const leave = async (value: string) => {
      await type(input, value);
      input.focus();
      input.blur();
      await settle(2);
    };
    await leave(`${url}&x=1`);
    expect(set.mock.calls.length).toBe(0);
    expect(document.body.textContent).toContain("Not saved yet");
    const own = "https://bi.corp.example/sqllab/?sql={sql}";
    await leave(own);
    expect(set.mock.calls.map((c) => c[0])).toEqual([{ biTools: [{ name: "Superset · SQL Lab", url: own }] }]);
    await leave("javascript:alert(1)");
    expect(document.body.textContent).toContain("without a user or password");
    expect(set.mock.calls.length).toBe(1);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("Settings in Vietnamese", async () => {
    await useLanguage("vi");
    const { client, wrapIn } = setup();
    render(wrapIn(<BiToolsSettings client={client as MightyClient} />));
    await settle(2);
    expect(document.body.textContent).toContain("Chưa thêm công cụ BI");
  });
});

describe("the query tab in Vietnamese and in the pseudo-language", () => {
  test("Vietnamese: the bar, the risk and a result", async () => {
    await useLanguage("vi");
    const { db, container } = await mount();
    await badge("Read");
    expect($("[data-testid=db-risk]")?.textContent).toContain("Đọc");
    expect($("[data-testid=db-no-result]")?.textContent).toContain("Chưa có kết quả");
    await click($("[data-testid=db-run]"));
    await waitFor(() => db.read.mock.calls.length === 1, "the run");
    await waitFor(() => $("[data-testid=db-snapshot]") !== null, "the snapshot");
    expect($("[data-testid=db-snapshot]")?.textContent).toContain("Ảnh chụp");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("pseudo-language: no text outside a message", async () => {
    await useLanguage("pseudo");
    await mount({ readOnly: true });
    await badge("Read");
    expect(leftovers($("[data-testid=db-query]")!, [...DATA, NAME, "orders-prod", "payments", "app_rw", "PostgreSQL", "SELECT", "id", "email", "FROM", "public.orders", "Ctrl"])).toEqual([]);
  });
});

describe("the schema tree", () => {
  test("a schema whose tables cannot be listed keeps its own error; the others still show", async () => {
    const s = setup();
    const raw = s.fake.services.client as unknown as { db: { schema: Record<string, ReturnType<typeof vi.fn>> } };
    raw.db.schema["schemas"]!.mockImplementation(async () => ["big", "public"]);
    raw.db.schema["tables"]!.mockImplementation(async ({ schema: name }: { schema: string }) => {
      if (name === "big") throw new RpcError("Unavailable", "frame too large");
      return [{ schema: name, name: "orders", kind: "table" }];
    });
    await dbTool.connect(s.client as MightyClient, record());
    dbTreeData.load({ profile: record(), connId: "c1", client: s.client as MightyClient });
    await waitFor(() => treeOf("c1").schemas !== undefined, "the tree");
    expect(treeOf("c1").tables.get("public")?.items).toHaveLength(1);
    expect(treeOf("c1").tables.get("big")?.error).toBeTruthy();
    expect(treeOf("c1").error).toBeUndefined();

    // A later read fails for a schema that had its tables: they stay, and the tree says so.
    raw.db.schema["tables"]!.mockImplementation(async ({ schema: name }: { schema: string }) => {
      if (name === "public") throw new RpcError("Unavailable", "frame too large");
      return [];
    });
    await refresh("c1", true);
    const schemaNode = dbTree(record(), "c1").find((n) => n.label === "public")!;
    expect(schemaNode.children![0]!.label).toContain("Earlier tables shown");
    expect(JSON.stringify(schemaNode.children!.map((n) => n.children?.map((c) => c.label)))).toContain("orders");
  });


  test("connect reads the schemas and their tables; a table's columns load when it opens; Enter opens a SELECT of it", async () => {
    const { App } = await import("@/app/App");
    const { loadPersisted, StoreProvider } = await import("@/app/store");
    const s = setup();
    const raw = s.fake.services.client as unknown as { db: { schema: Record<string, ReturnType<typeof vi.fn>> } };
    raw.db.schema["tables"]!.mockImplementation(async () => [
      { schema: "public", name: "orders", kind: "table", rows: 1_234_567 },
      { schema: "public", name: "open_orders", kind: "view" },
    ]);
    // The first read of the columns fails: the tree says so and does not ask again until Retry.
    raw.db.schema["columns"]!.mockImplementationOnce(async () => {
      throw new RpcError("Unavailable", "connection reset");
    });
    raw.db.schema["columns"]!.mockImplementation(async () => [
      { name: "id", typeName: "bigint", nullable: false, primaryKey: true },
      { name: "customer_id", typeName: "bigint", nullable: true, primaryKey: false, references: { schema: "public", name: "customers" } },
    ]);
    raw.db.schema["schemas"]!.mockImplementation(async () => ["information_schema", "pg_catalog", "public"]);
    await s.fake.storage.putProfile(record());
    const persisted = await loadPersisted(s.fake.storage, ["db"]);
    const { container } = render(
      <ServicesContext.Provider value={s.fake.services}>
        <StoreProvider persisted={persisted} storage={s.fake.storage} saveDelayMs={0}>
          <App />
        </StoreProvider>
      </ServicesContext.Provider>,
    );
    // A row by its own label: the text before its meta.
    const item = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=treeitem]")].find((el) => [...el.childNodes].some((n) => n.nodeType === Node.ELEMENT_NODE && (n as Element).getAttribute("data-slot") === null && n.textContent === label)) ?? null;
    await waitFor(() => item(NAME) !== null, "the connection");
    await click(item(NAME));
    item(NAME)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await waitFor(() => document.querySelector("[data-testid=db-schema-refresh]") !== null, "the schema's refresh row");
    await waitFor(() => item("public") !== null, "the schema");
    expect(raw.db.schema["tables"]).toHaveBeenCalledWith({ connId: "c1", schema: "public" });
    // Auto refresh is Off for a new screen (OQ 18).
    expect(document.querySelector("[data-testid=db-schema-refresh]")?.textContent).toMatch(/Updated [\d:]+ *Off *$/);
    // PostgreSQL's own schemas are left out, and not read (OQ 62).
    expect([item("pg_catalog"), item("information_schema")]).toEqual([null, null]);
    expect(raw.db.schema["tables"]).toHaveBeenCalledTimes(1);
    const open = async (label: string) => {
      await click(item(label));
      await key("ArrowRight", {}, item(label));
    };
    await open("public");
    await waitFor(() => item("Tables") !== null, "Tables");
    await open("Tables");
    await waitFor(() => item("orders") !== null, "the table");
    expect(item("Views")).not.toBeNull();
    expect(raw.db.schema["columns"]).not.toHaveBeenCalled();
    await open("orders");
    await waitFor(() => raw.db.schema["columns"]!.mock.calls.length > 0, "the columns");
    expect(raw.db.schema["columns"]).toHaveBeenCalledWith({ connId: "c1", schema: "public", table: "orders" });
    const retry = () => [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Retry") ?? null;
    await waitFor(() => retry() !== null, "the error row");
    await settle(20);
    expect(raw.db.schema["columns"]).toHaveBeenCalledTimes(1);
    await click(retry());
    await waitFor(() => raw.db.schema["columns"]!.mock.calls.length === 2, "the columns again");
    await waitFor(() => item("id") !== null, "the column");
    expect(item("id")?.textContent).toContain("bigint Primary key");
    expect(item("customer_id")?.querySelector("[data-slot=tree-meta] [title]")?.getAttribute("title")).toBe("bigint · nullable · References public.customers");
    const rows = item("orders")!.querySelector("[data-slot=tree-meta] [title]")!;
    // The letter's case is the locale data's.
    expect(rows.textContent).toMatch(/^1\.2m$/i);
    expect(rows.getAttribute("title")).toBe("About 1,234,567 rows");
    await click(item("orders"));
    await key("Enter", {}, item("orders"));
    await waitFor(() => document.querySelector("[data-testid=db-query]") !== null, "the query tab");
    expect(monaco.editors.find((e) => e.textarea.isConnected)?.textarea.value).toBe('SELECT * FROM "public"."orders" LIMIT 1000;');
    expect(await axeViolations(container)).toEqual([]);
  });
});
