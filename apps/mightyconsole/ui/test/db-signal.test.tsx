// Cancel query and Terminate session (TSK-77, DOC-33 §5.4): who gets the menu's items, what the
// dialog names and sends, and what it says when nothing was signalled.
import { RpcError } from "@byterygon/ambidex";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { ConfirmationGate, ConfirmationHost, withConfirmations } from "@/app/confirmations";
import { Toast } from "@/components/ui/toast";
import type { DbPerfSession, Me } from "@/gen/api";
import { Activity } from "@/tools/db/PerfLists";
import type { TabProps } from "@/tools/types";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";

const STARTED = Date.UTC(2026, 11, 23, 10, 0, 0) * 1000 + 123;
const session = (pid: number, over: Partial<DbPerfSession> = {}): DbPerfSession => ({ pid, startedUs: STARTED, queryStartedUs: STARTED + 7, hidden: false, user: "app_rw", application: "orders-api", database: "payments", kind: "client backend", state: "active", queryAgeMs: 4000, blockedBy: [], query: "UPDATE orders", ...over });
const { startedUs: _, queryStartedUs: __, ...HIDDEN } = session(700, { hidden: true, user: "postgres", kind: undefined as never, state: undefined as never, query: undefined as never });
const SESSIONS = [session(48211), session(48212, { state: "idle" }), session(9, { kind: "walsender", application: "replica_a" }), HIDDEN];

const user = (role: string, perms: string[]) => ({ user: `human:${role}`, tenant: "default", displayName: "Alice", username: null, email: null, roles: [{ role, scope: null, via: "direct" }], permissions: perms.map((perm) => ({ perm, everywhere: true, scope: [] })), workspaces: [] }) as unknown as Me;
const ADMIN = user("admin", ["db.read", "db.write", "db.destroy"]);
const OPERATOR = user("operator", ["db.read", "db.write"]);

const remote = (code: string, message: string, details: object) => new RpcError(code as never, message, { details });

async function setup(me: Me = ADMIN, view: "sessions" | "blocking" = "sessions") {
  // The server's side: a challenge for each call until its phrase is confirmed.
  let approved = false;
  const answer = vi.fn(async (_: unknown): Promise<object> => ({}));
  const guarded = (action: string) =>
    vi.fn(async (input: { pid: number }) => {
      if (!approved) throw remote("ApprovalRequired", "needs approval", { approval_id: `${action} ${input.pid}` });
      approved = false;
      return answer(input);
    });
  const cancelBackend = guarded("db.perf.cancelBackend");
  const terminateBackend = guarded("db.perf.terminateBackend");
  const confirm = vi.fn(async (_: { approvalId: string; typed: string }) => {
    approved = true;
    return {};
  });
  const get = async ({ approvalId }: { approvalId: string }) => {
    const [action, pid] = approvalId.split(" ");
    return { action, tool: "db", profileName: "orders-prod", resourceKind: "session", resourceName: pid, phrase: pid, expiresAt: Date.now() + 60_000, reauth: false };
  };
  const raw = { app: { confirmations: { get, confirm } }, db: { perf: { cancelBackend, terminateBackend } } } as unknown as MightyClient;
  const gate = new ConfirmationGate();
  const profile = { id: "01P", tool: "db", name: "orders-prod", owner: { kind: "shared" }, fields: {} } as unknown as TabProps["profile"];
  const onSignalled = vi.fn();
  const { container } = render(
    <Toast>
      <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>
        <Activity
          params={{ view: "activity", activity: view, relations: "tables", order: "totalTime" }}
          set={() => undefined}
          place={{ tab: { params: {} } as TabProps["tab"], navigate: undefined }}
          user="app_ro"
          failed={false}
          activity={{ sessions: view === "blocking" ? [session(48211), session(48302, { blockedBy: [48211, 0] })] : SESSIONS, total: 4, active: 1 }}
          locks={undefined}
          target={{ client: withConfirmations(raw, gate), connId: "c1", profile }}
          onSignalled={onSignalled}
        />
        <ConfirmationHost gate={gate} client={raw} />
      </AccessProvider>
    </Toast>,
  );
  await settle();
  return { container, answer, cancelBackend, terminateBackend, confirm, onSignalled };
}

const named = (selector: string, name: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name) ?? null;
const item = (name: string) => named("[role=menuitem]", name)!;
const dialog = () => document.querySelector<HTMLElement>("[data-testid=db-signal]");
const field = () => dialog()!.querySelector<HTMLInputElement>("input")!;
const button = (name: string) => named("[data-testid=db-signal] button", name) as HTMLButtonElement | null;
const off = (e: HTMLElement | null) => e!.hasAttribute("data-disabled") || (e as HTMLButtonElement).disabled || e!.getAttribute("aria-disabled") === "true";
async function menu(pid: number) {
  await click(named("button", `Actions of session ${pid}`));
  // The menu closes on a choice once the focus is in it.
  await waitFor(() => (document.activeElement?.closest("[role=menu]") ?? null) !== null, "the focus in the menu");
}
async function open(pid: number, action: string) {
  await menu(pid);
  await click(item(action));
  await waitFor(() => dialog() !== null, "the dialog");
}

describe("cancel and terminate", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
  });
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await useLanguage("en");
  });

  test("cancel names the session, waits for its PID, and sends what the list showed", async () => {
    const { cancelBackend, confirm, onSignalled } = await setup();
    await open(48211, "Cancel query…");
    const words = dialog()!.textContent!;
    for (const w of ["Cancel the query of session 48211?", "orders-prod", "48211", "app_rw", "orders-api", "Query start", "UPDATE orders", "Recorded as Alice"]) expect(words).toContain(w);
    expect(await axeViolations(dialog()!)).toEqual([]);
    expect(off(button("Cancel query"))).toBe(true);
    await type(field(), "4821");
    expect(off(button("Cancel query"))).toBe(true);
    // Enter does not go round the button.
    dialog()!.querySelector("form")!.requestSubmit();
    await settle();
    expect(cancelBackend).not.toHaveBeenCalled();
    await type(field(), "48211");
    await click(button("Cancel query"));
    await waitFor(() => dialog() === null, "the end");
    const input = { connId: "c1", pid: 48211, startedUs: STARTED, queryStartedUs: STARTED + 7 };
    expect(cancelBackend.mock.calls).toEqual([[input], [input]]);
    // The server's challenge got the PID, without a second dialog.
    expect(confirm.mock.calls).toEqual([[{ approvalId: "db.perf.cancelBackend 48211", typed: "48211" }]]);
    expect(document.querySelector("[data-confirmation]")).toBeNull();
    expect(document.body.textContent).toContain("Asked PostgreSQL to cancel the query of session 48211");
    expect(onSignalled).toHaveBeenCalledTimes(1);
  });

  test("terminate from the blocking tree; closing the dialog sends nothing", async () => {
    const { terminateBackend } = await setup(ADMIN, "blocking");
    await open(48211, "Terminate session…");
    await click(button("Keep it running"));
    await waitFor(() => dialog() === null, "the close");
    expect(terminateBackend).not.toHaveBeenCalled();
    await open(48211, "Terminate session…");
    // What was typed is not kept.
    expect(field().value).toBe("");
    await type(field(), "48211");
    await click(button("Terminate session"));
    await waitFor(() => dialog() === null, "the end");
    expect(terminateBackend).toHaveBeenLastCalledWith({ connId: "c1", pid: 48211, startedUs: STARTED });
  });

  test("items are off, with the reason, for an idle, a hidden and a server's session, and without db.destroy", async () => {
    const { container } = await setup();
    expect(await axeViolations(container)).toEqual([]);
    for (const [pid, cancelWhy, terminateWhy] of [
      [48212, "The session runs no query now.", ""],
      [9, "This is a process of the server, not a client's session.", "This is a process of the server, not a client's session."],
      [700, "PostgreSQL hides this session", "PostgreSQL hides this session"],
    ] as const) {
      await menu(pid);
      expect(off(item("Cancel query…"))).toBe(true);
      expect(item("Cancel query…").title).toContain(cancelWhy);
      expect(off(item("Terminate session…"))).toBe(terminateWhy !== "");
      expect(item("Terminate session…").title).toContain(terminateWhy);
      await click(item("Show details"));
      await waitFor(() => document.querySelector("[role=menuitem]") === null, "the menu's end");
      await click(named("[role=dialog] button", "Close"));
      await waitFor(() => document.querySelector("[role=dialog]") === null, "the details' end");
    }
    cleanup();
    await setup(OPERATOR);
    await menu(48211);
    for (const name of ["Cancel query…", "Terminate session…"]) {
      expect(off(item(name))).toBe(true);
      expect(item(name).title).toContain("needs db.destroy on orders-prod");
    }
  });

  test("a refusal stays in the dialog with its words, and offers no second try on the same session", async () => {
    const cases = [
      [remote("Unknown", "permission denied to terminate process", { kind: "Remote", remote: { code: "42501" } }), ["PostgreSQL refused", "permission denied to terminate process", "app_ro"]],
      [remote("NotFound", "gone", { kind: "NotFound", resource: "session" }), ["The session has ended", "Nothing was sent."]],
      [remote("FailedPrecondition", "changed", { kind: "Conflict" }), ["The query has ended"]],
      [remote("Unavailable", "no answer; the signal to session 48211 may have been sent", { kind: "Connect", retryable: false }), ["No answer came", "the signal to session 48211 may have been sent. Refresh"]],
      [remote("Unavailable", "the connection to the server was lost", {}), ["No answer came", "the signal to session 48211 may have been sent. Refresh"]],
      [remote("DeadlineExceeded", "deadline exceeded", {}), ["No answer came", "the signal to session 48211 may have been sent. Refresh"]],
      [remote("Unavailable", "the database closed the connection", { kind: "Connect", retryable: true }), ["The signal failed", "Nothing was sent."]],
      [remote("PermissionDenied", "permission denied", { perm: "db.destroy", reason: "missing" }), ["needs db.destroy"]],
    ] as const;
    for (const [error, words] of cases) {
      const { answer, onSignalled } = await setup();
      answer.mockRejectedValue(error);
      await open(48211, "Terminate session…");
      await type(field(), "48211");
      await click(button("Terminate session"));
      await waitFor(() => dialog()!.querySelector("[role=alert]") !== null, words[0]);
      for (const w of words) expect(dialog()!.textContent).toContain(w);
      expect(button("Terminate session")).toBeNull();
      expect(button("Close")).not.toBeNull();
      expect(onSignalled).toHaveBeenCalledTimes(1);
      expect(await axeViolations(dialog()!)).toEqual([]);
      cleanup();
    }
  });

  test("speaks Vietnamese, and has no word outside the messages", async () => {
    const SHOWN = [...DATA, ..."orders-prod PID 48211 app_rw orders-api UPDATE orders Alice".split(" ")];
    for (const lng of ["pseudo", "vi"] as const) {
      await useLanguage(lng);
      await setup();
      await click(document.querySelector("tbody tr td:last-child button"));
      await waitFor(() => document.querySelector("[role=menuitem]") !== null, "the menu");
      if (lng === "pseudo") expect(leftovers(document.querySelector<HTMLElement>("[role=menu]")!, SHOWN)).toEqual([]);
      await click([...document.querySelectorAll<HTMLElement>("[role=menuitem]")].at(-1)!);
      await waitFor(() => dialog() !== null, "the dialog");
      if (lng === "pseudo") expect(leftovers(dialog()!, SHOWN)).toEqual([]);
      else expect(dialog()!.textContent).toContain("Chấm dứt phiên 48211?");
      cleanup();
    }
  });
});
