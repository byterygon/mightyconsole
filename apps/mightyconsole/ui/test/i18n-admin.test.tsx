// Users and roles and the audit log in Vietnamese and in the pseudo-language (DOC-26 §3.12,
// TSK-178): the four tabs, a person's detail, every sub-dialog and the audit log with an entry and
// the chain's verdicts. Each is rendered filled, passes axe in vi, and has no text outside a message.
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { AdminDialog } from "@/app/admin/AdminDialog";
import { AuditDialog } from "@/app/audit/AuditDialog";
import { Toast } from "@/components/ui/toast";
import { i18n } from "@/i18n/i18n";
import { createFakeServices } from "./support/fake-services";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, byRole, cleanup, click, key, render, settle, type as typeText, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);
// "now" is fixed, so the dates and the relative times shown read the same whatever the day the tests
// run (an English month outside a message is a leftover). Only Date is faked; timers stay real.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

/** Words that are data: people, groups, roles' ids, tools, permissions and the fixtures' values. */
const FIXTURE = [
  // People, their initials, mail and groups; the new account of the test; a workspace and its text.
  "Uy", "Son", "Bao", "Tran", "Lan", "Pham", "US", "BT", "LP", "C", "uy.son", "bao.tran", "lan.pham", "corp.example", "ci-bot", "platform-oncall", "platform-admins", "eng", "eng-sre", "payments-dev", "release", "developers.", "Payments", "PNATS", "PBUILD", "alpha", "nats",
  // A custom role as typed, the ids of built-in roles in badges, permissions and tools.
  "Release", "manager", "Ships.", "release-manager", "release-manager-copy", "member", "viewer", "operator", "admin", "tool", "read", "write", "destroy", "exec",
  "NATS", "Docker", "Echo", "Kubernetes", "Kafka", "LangGraph", "Temporal", "API", "Databases", "RabbitMQ", "api.read", "db.read", "rabbitmq.admin", "rabbitmq.read", "admin.roles.write", "admin.secrets.manage", "admin.sessions.revoke", "admin.users.read", "admin.users.write", "app.read", "audit.read", "docker.compose.up", "docker.files.read", "k8s.exec", "k8s.read", "k8s.secrets.read", "messaging.read", "profiles.manage", "profiles.personal", "term.write", "workspaces.manage",
  // The audit fixtures: procedures, principals, server words, and a month in a formatted date.
  "ADMIN", "account", "admin.users.list", "auth.login", "bao", "docker.containers.remove", "human", "lan", "nats.js.streams.delete", "nats.js.streams.list", "nats.kv.get", "oidc", "server.start", "system", "Unavailable", "Nov", "Dec",
  // A setup link, and the machine words of the chain.
  "https", "mc.test", "auth", "setup", "new456", "PDOCKER", "c-7", "docker.destroy", "missing", "profile", "sha256", "target", "payments", "cdcd", "ab".repeat(28), "cd".repeat(28), "ef".repeat(28),
];

const find = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const exists = (selector: string) => () => find(selector) !== null;
const text = () => document.body.textContent ?? "";
const admin = (key: (t: ReturnType<typeof i18n.getFixedT<"admin">>) => string) => key(i18n.getFixedT(null, "admin"));
const audit = (key: (t: ReturnType<typeof i18n.getFixedT<"audit">>) => string) => key(i18n.getFixedT(null, "audit"));
/** A button by its message, in whatever language is on. */
const press = async (name: string, root: ParentNode = document.body) => click(byRole("button", name, root));
const tab = async (index: number, ready: string) => {
  await click(document.querySelectorAll('[role="tab"]')[index]!);
  await waitFor(exists(ready), ready);
};

/** Passes axe in vi, or has no word outside a message in the pseudo-language. */
const check = async (lang: "vi" | "pseudo") => {
  await settle(3);
  if (lang === "vi") {
    expect(document.documentElement.lang).toBe("vi");
    expect(await axeViolations()).toEqual([]);
  } else {
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...FIXTURE])).toEqual([]);
  }
};

const close = async () => {
  const open = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1)!;
  await key("Escape", {}, open);
  await settle(3);
};

async function openAdmin(lang: "vi" | "pseudo") {
  await useLanguage(lang);
  const fake = createFakeServices();
  render(
    <Toast>
      <AdminDialog open onOpenChange={() => undefined} client={fake.services.client} selfId="human:account:01ADMIN" users />
    </Toast>,
  );
  await waitFor(exists("[data-person]"), "the people");
  return fake;
}

describe.each(["vi", "pseudo"] as const)("users and roles (%s)", (lang) => {
  test("the people, a person's detail and their dialogs", async () => {
    const fake = await openAdmin(lang);
    await check(lang);
    await click(find('[data-person="human:oidc:lan"]'));
    await waitFor(exists('[data-testid="user-workspaces"] [data-user-workspace]'), "the detail");
    await check(lang);
    if (lang === "vi") expect(text()).toContain("Vai trò và nơi áp dụng");

    await press(admin((t) => t(($) => $.users.addRole)));
    await waitFor(exists('[data-testid="add-role"]'), "add a role");
    await check(lang);
    await close();

    await press(admin((t) => t(($) => $.users.turnOff)));
    await waitFor(exists('[role="alertdialog"]'), "turn off");
    await check(lang);
    await close();

    await press(admin((t) => t(($) => $.users.new)));
    await waitFor(exists('[data-testid="new-account"]'), "a new account");
    await check(lang);
    await typeText(find<HTMLInputElement>('[data-testid="new-account"] input')!, "ci-bot");
    await press(admin((t) => t(($) => $.newAccount.submit)));
    await waitFor(exists('[data-testid="setup-link"]'), "the setup link");
    await check(lang);
    await close();

    await waitFor(() => [...document.querySelectorAll("[data-person]")].some((p) => p.textContent?.includes("ci-bot")), "the new account");
    await click([...document.querySelectorAll("[data-person]")].find((p) => p.textContent?.includes("ci-bot"))!);
    await settle(3);
    await press(admin((t) => t(($) => $.users.delete)));
    await waitFor(exists('[role="alertdialog"]'), "delete");
    await check(lang);
    expect(text()).toContain(admin((t) => t(($) => $.users.deleteNoProfiles)));
    await close();

    // An account that keeps personal connections: the confirmation says how many go with it.
    fake.server.admin.users.find((u) => u.username === "ci-bot")!.personalProfiles = 2;
    await press(admin((t) => t(($) => $.users.delete)));
    await waitFor(exists('[role="alertdialog"]'), "delete with connections");
    await check(lang);
    expect(text()).toContain(admin((t) => t(($) => $.users.deleteProfiles, { count: 2 })));
    // Its Give step.
    fake.server.admin.personal[fake.server.admin.users.find((u) => u.username === "ci-bot")!.id] = [{ id: "P1", tool: "nats", name: "alpha" }];
    await press(admin((t) => t(($) => $.users.give)));
    await waitFor(exists('[data-testid="give-connections"] li'), "the give step");
    await check(lang);
    expect(text()).toContain(admin((t) => t(($) => $.give.lead)));
  });

  test("a built-in role, a custom role and the role dialogs", async () => {
    await openAdmin(lang);
    await tab(1, '[data-testid="admin-roles"] tr[data-tool]');
    await check(lang);
    if (lang === "vi") expect(text()).toContain("Đọc và ghi ở mọi công cụ");

    await click(find('[data-role="release-manager"]'));
    await settle(3);
    await check(lang);
    await press(admin((t) => t(($) => $.roles.new)));
    await waitFor(exists('[data-testid="role-name"]'), "a new role");
    await typeText(find<HTMLInputElement>('[data-testid="role-name"] input')!, "Release manager");
    await check(lang);
    if (lang === "vi") expect(text()).toContain("Đã có vai trò với id release-manager.");
    await close();

    await press(admin((t) => t(($) => $.roles.copy)));
    await waitFor(exists('[data-testid="role-name"]'), "a copy");
    await check(lang);
    // The id shown is the one the copy gets, whatever the language made of the name.
    if (lang === "vi") expect(text()).toContain("Id của vai trò là release-manager-copy.");
    await close();

    await press(admin((t) => t(($) => $.roles.delete)));
    await waitFor(() => document.querySelectorAll('[role="dialog"]').length > 1, "delete the role");
    await check(lang);
  });

  test("the groups, a group and a mapping", async () => {
    await openAdmin(lang);
    await tab(2, "[data-group]");
    await check(lang);
    await press(admin((t) => t(($) => $.groups.mapRole)));
    await waitFor(exists('[data-testid="mapping-dialog"]'), "a mapping");
    await check(lang);
    await click(byRole("combobox", admin((t) => t(($) => $.mapping.role)), find('[data-testid="mapping-dialog"]')!));
    await settle(3);
    if (lang === "vi") expect(text()).toContain("Người vận hành");
  });
});

describe.each(["vi", "pseudo"] as const)("the audit log (%s)", (lang) => {
  test("the entries, an entry and the chain's verdicts", async () => {
    await useLanguage(lang);
    const fake = createFakeServices();
    render(
      <Toast>
        <AuditDialog open onOpenChange={() => undefined} client={fake.services.client} save={() => undefined} />
      </Toast>,
    );
    await waitFor(exists("[data-seq]"), "the entries");
    await check(lang);
    await click(find("[data-seq] button"));
    await waitFor(exists('[data-testid="audit-detail"] dl'), "the entry");
    await check(lang);

    const verify = () => press(audit((t) => t(($) => $.verify)));
    await verify();
    await waitFor(exists('[data-testid="audit-verdict"]'), "the verdict");
    await check(lang);
    for (const answer of [
      { ...fake.server.audit.verify, unfinished: ["c1"], checkpoint: "not checked" },
      { ...fake.server.audit.verify, broken: { file: "audit-1.jsonl", line: 4, seq: 9, kind: "edited", message: "hash differs" } },
    ]) {
      fake.server.audit.verify = answer;
      await verify();
      await settle(4);
      await check(lang);
    }
    if (lang === "vi") expect(text()).toContain("Chuỗi băm đứt ở bản ghi 9");

    await press(audit((t) => t(($) => $.exportLabel)));
    await settle(4);
    await check(lang);
  });
});
