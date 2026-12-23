// Users and roles (DOC-25 §3.3, TSK-135 §5, TSK-140 batch 3a): the matrix drawn from the
// catalogue, the people with their roles and where each comes from, adding and removing a direct
// role, ending a session, turning an account off, the roles screen (built-in read-only, a role
// made here editable, Copy as a new role), the groups (members, mappings pinned read-only and
// replaced with the etag, access in workspaces, delete with its mappings), the workspaces (TSK-168:
// create, rename, admins, delete refused while they hold anything), a person's groups and workspaces,
// and the Backups tab (TSK-294: Back up now, the last backup, a failure; TSK-320: reached with
// admin.secrets.manage alone, its own auto refresh).
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PermissionGrant } from "@/gen/api";
import { COLUMNS, adminReach, badgeRole, columnText, copyId, directOf, fromText, hasNoRole, idFromName, matrixOf, scopeOf, seenText, toggled, validRoleId, whereText, withoutDirect } from "@/app/admin/admin";
import { AdminDialog } from "@/app/admin/AdminDialog";
import { openWorkspaceSettings, openedWorkspace } from "@/app/workspaces/WorkspaceSettingsDialog";
import { Toast } from "@/components/ui/toast";
import { createFakeServices, everyPermission } from "./support/fake-services";
import { act, axeViolations, byRole, byText, cleanup, click, dialogWith, key, render, settle, type as typeText, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);
beforeEach(() => vi.useRealTimers());

describe("the logic", () => {
  // `audit.read` joins the catalogue with the audit procedures (batch 3b): the server's list has it already.
  const catalogue = [...everyPermission().map((g) => g.perm), "audit.read"].map((perm) => ({ perm, targetKind: "profile" }));
  test("the matrix has a row per tool, a dash where the tool has no such permission, and the rest below", () => {
    const m = matrixOf(catalogue);
    const tools = m.rows.map((r) => r.tool);
    expect(tools).toContain("nats");
    expect(tools).toContain("docker");
    expect(tools).not.toContain("messaging");
    expect(tools).not.toContain("admin");
    const docker = m.rows.find((r) => r.tool === "docker")!;
    expect(docker.cells).toMatchObject({ read: "docker.read", write: "docker.write", destroy: "docker.destroy", exec: "docker.exec", files: "docker.files.read", secrets: null });
    const nats = m.rows.find((r) => r.tool === "nats")!;
    expect(nats.cells).toMatchObject({ exec: null, files: null, secrets: null });
    expect(m.everywhere).toContain("audit.read");
    expect(m.everywhere).toContain("profiles.personal");
    expect(m.everywhere).not.toContain("nats.read");
    expect(m.everywhere).not.toContain("app.self");
    expect(COLUMNS.map((c) => columnText(c.id))).toEqual(["Read", "Write", "Destroy", "Exec", "Container files", "Reveal Secrets"]);
  });

  test("a role with Exec also gets term.write, and loses it with the last Exec", () => {
    const a = toggled(["nats.read"], "docker.exec", true);
    expect(a).toEqual(["docker.exec", "nats.read", "term.write"]);
    expect(toggled(a, "docker.exec", false)).toEqual(["nats.read"]);
    expect(toggled(["docker.exec", "k8s.exec", "term.write"], "docker.exec", false)).toEqual(["k8s.exec", "term.write"]);
  });

  test("ids and names of roles", () => {
    expect(idFromName("Release manager")).toBe("release-manager");
    expect(idFromName("9 lives")).toBe("r-9-lives");
    expect(validRoleId("release-manager")).toBe(true);
    expect(validRoleId("Release")).toBe(false);
    expect(validRoleId("a")).toBe(false);
    expect(copyId("operator", ["operator"])).toBe("operator-copy");
    expect(copyId("operator", ["operator", "operator-copy"])).toBe("operator-copy-2");
  });

  test("where an assignment applies, in words and as scope entries", () => {
    const name = (id: string) => ({ P1: "nats-prod", P2: "orders-temporal" })[id];
    expect(whereText(null, name)).toBe("everywhere");
    expect(whereText(["profile:P1", "profile:P2/ns:orders-*"], name)).toBe("nats-prod, orders-temporal › namespaces orders-*");
    expect(whereText(["profile:P9/ctx:prod"], name)).toBe("P9 › context prod");
    expect(whereText(["personal"], name)).toBe("personal profiles");
    expect(scopeOf([], "x")).toBeNull();
    expect(scopeOf(["P1"], " orders-* ")).toEqual(["profile:P1/ns:orders-*"]);
    expect(scopeOf(["P1", "P2"], "orders-*")).toEqual(["profile:P1", "profile:P2"]);
  });

  test("who has what: the badge, where it came from, direct assignments, no role", () => {
    const roles = [
      { role: "member", scope: null, via: "default" },
      { role: "operator", scope: ["profile:A", "profile:B"], via: "group:idp:oncall" },
      { role: "operator", scope: ["profile:C"], via: "direct" },
    ];
    expect(badgeRole(roles)).toEqual({ role: "operator", limits: 3 });
    expect(fromText(roles)).toBe("everyone, oncall, direct");
    expect(directOf({ roles })).toEqual([{ role: "operator", scope: ["profile:C"] }]);
    expect(withoutDirect({ roles }, 0)).toEqual([]);
    expect(hasNoRole({ roles: [roles[0]!] })).toBe(true);
    expect(hasNoRole({ roles })).toBe(false);
    expect(seenText(null)).toBe("never");
    const now = new Date("2026-11-26T12:00:00").getTime();
    expect(seenText(new Date("2026-11-26T08:14:00").getTime(), now)).toBe("Today 08:14");
    expect(seenText(new Date("2026-11-21T08:14:00").getTime(), now)).toMatch(/21 Nov/);
  });
});

type Fake = ReturnType<typeof createFakeServices>;

async function open(fake: Fake, backups = false) {
  const view = render(
    <Toast>
      <AdminDialog open onOpenChange={() => undefined} client={fake.services.client} selfId="human:account:01ADMIN" users backups={backups} />
    </Toast>,
  );
  await waitFor(() => document.querySelector('[data-testid="admin-users"]') !== null && document.querySelectorAll("[data-person]").length > 0, "the people");
  await settle(3);
  return view;
}

const calls = (fake: Fake, procedure: string) => fake.server.calls.filter((c) => c.procedure === procedure);
const person = (id: string) => document.querySelector<HTMLElement>(`[data-person="${id}"]`);
const tab = (name: string) => byRole("tab", name);

describe("Users", () => {
  test("every person with their roles, where they come from, the last sign-in and the sessions; No role is marked", async () => {
    const fake = createFakeServices();
    await open(fake);
    const table = document.querySelector('table[aria-label="People"]')!;
    expect(table.textContent).toContain("Uy Son");
    expect(table.textContent).toContain("operator · 2 limits");
    expect(table.textContent).toContain("platform-oncall, direct");
    expect(table.textContent).toContain("No role");
    expect(document.querySelector('[data-testid="admin-users-count"]')?.textContent).toBe("3 people · 1 waiting for a role");
    // The filters show their labels before their lists have opened (the lab walk saw raw values).
    expect(byRole("combobox", "Role")!.textContent).toBe("Role: any");
    expect(byRole("combobox", "Status")!.textContent).toBe("Status: on");
    expect(await axeViolations()).toEqual([]);
  });

  test("a person's detail: each assignment with where it applies, and only direct ones can be taken away", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(person("human:oidc:bao"));
    const detail = document.querySelector('[data-testid="admin-user-detail"]')!;
    expect(detail.textContent).toContain("Bao Tran");
    expect(detail.querySelectorAll("[data-assignment]").length).toBe(2);
    expect(detail.querySelector('[data-via="direct"]')?.querySelector("button")).not.toBeNull();
    expect(detail.querySelector('[data-via="group:idp:platform-oncall"]')?.querySelector("button")).toBeNull();
    expect(detail.textContent).toContain("from group platform-oncall");
    expect(detail.textContent).toContain("10.0.4.30");
    await click(byRole("button", "Remove operator on PBUILD"));
    await waitFor(() => calls(fake, "admin.users.setRoles").length === 1, "the call");
    expect(calls(fake, "admin.users.setRoles")[0]!.input).toEqual({ userId: "human:oidc:bao", assignments: [] });
  });

  test("Add role asks for the role and where, and sends the direct assignments with the new one", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(person("human:oidc:lan"));
    await click(byRole("button", "Add role…"));
    await waitFor(() => document.querySelector('[data-testid="add-role"]') !== null, "the dialog");
    const dialog = document.querySelector<HTMLElement>('[data-testid="add-role"]')!;
    expect((byRole("button", "Add role", dialog) as HTMLButtonElement).disabled).toBe(true);
    await click(byRole("combobox", "Role", dialog));
    await click(byRole("option", "Viewer"));
    expect(byRole("combobox", "Role", dialog)!.textContent).toBe("Viewer");
    await click(byRole("button", "Add role", dialog));
    await waitFor(() => calls(fake, "admin.users.setRoles").length === 1, "the call");
    expect(calls(fake, "admin.users.setRoles")[0]!.input).toEqual({ userId: "human:oidc:lan", assignments: [{ role: "viewer", scope: null }] });
  });

  test("ending a session, and turning an account off after asking", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(person("human:oidc:bao"));
    await click(byRole("button", "Sign out"));
    await waitFor(() => calls(fake, "admin.sessions.revoke").length === 1, "the revoke");
    expect(calls(fake, "admin.sessions.revoke")[0]!.input).toEqual({ sessionId: "ls_bao" });
    await click(byRole("button", "Turn off account"));
    await waitFor(() => dialogWith("Turn off Bao Tran?") !== null, "the question");
    expect(calls(fake, "admin.users.disable").length).toBe(0);
    await click(byRole("button", "Turn off account", dialogWith("Turn off Bao Tran?")!));
    await waitFor(() => calls(fake, "admin.users.disable").length === 1, "the call");
    await waitFor(() => byRole("button", "Turn on account") !== null || document.querySelector('table[aria-label="People"]')?.textContent?.includes("Bao Tran") === false, "the account is off");
  });

  test("nobody turns their own account off, and a refusal from the server is shown", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(person("human:account:01ADMIN"));
    expect((byRole("button", "Turn off account") as HTMLButtonElement).disabled).toBe(true);
    // The last administrator cannot be taken away: the server says so and the screen shows it.
    await click(person("human:account:01ADMIN"));
    expect(document.querySelector('[aria-label="Roles and where they apply"]')?.textContent).toContain("pinned in the configuration");
  });

  test("Delete account… gives the personal connections to another account first, then deletes it (DOC-25 OQ 38)", async () => {
    const fake = createFakeServices();
    const dora = { ...fake.server.admin.users[0]!, id: "human:account:01DORA", username: "dora", displayName: "Dora", defaultAdmin: false, roles: [], sessions: 0, personalProfiles: 2 };
    fake.server.admin.users.push(dora, { ...dora, id: "human:account:01OFF", username: "off", displayName: "Gone person", disabled: true, personalProfiles: 0 });
    fake.server.admin.personal[dora.id] = [
      { id: "P1", tool: "nats", name: "alpha" },
      { id: "P2", tool: "docker", name: "Build socket on a very long host name that does not fit" },
    ];
    await open(fake);
    await click(person(dora.id));
    await click(byRole("button", "Delete account…"));
    await waitFor(() => dialogWith("Delete dora?") !== null, "the question");
    expect(dialogWith("Delete dora?")!.textContent).toContain("Its 2 personal connections and their secrets are deleted too.");
    await click(byRole("button", "Give to another account…"));
    const step = "Give the connections of dora and delete the account?";
    await waitFor(() => dialogWith(step)?.querySelector('[data-testid="give-connections"]') != null, "the give step");
    const dialog = dialogWith(step)!;
    expect([...dialog.querySelectorAll('[data-testid="give-connections"] li')].map((li) => li.textContent)).toEqual(["alphanats", "Build socket on a very long host name that does not fitdocker"]);
    expect(dialog.textContent).toContain("Their SSH hosts and proxies are still deleted.");
    const give = byRole("button", "Give and delete account", dialog) as HTMLButtonElement;
    expect(give.disabled).toBe(true);
    expect(await axeViolations()).toEqual([]);
    // Neither the person nor an account that is off can receive them.
    await click(byRole("combobox", "New owner", dialog));
    const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(options.some((o) => o?.startsWith("Dora"))).toBe(false);
    expect(options.some((o) => o?.startsWith("Gone person"))).toBe(false);
    await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith("Lan Pham"))!);
    await click(give);
    await waitFor(() => calls(fake, "admin.users.delete").length === 1, "the delete");
    const order = fake.server.calls.map((c) => c.procedure).filter((p) => p === "admin.profiles.transfer" || p === "admin.users.delete");
    expect(order).toEqual(["admin.profiles.transfer", "admin.users.delete"]);
    expect(calls(fake, "admin.profiles.transfer")[0]!.input).toEqual({ profileIds: ["P1", "P2"], toUserId: "human:oidc:lan" });
    expect(calls(fake, "admin.users.delete")[0]!.input).toEqual({ userId: dora.id, username: "dora" });
    expect(fake.server.admin.personal["human:oidc:lan"]!.map((p) => p.id)).toEqual(["P1", "P2"]);
  });

  test("a connection added after the list was read stops the delete, and says so", async () => {
    const fake = createFakeServices();
    const dora = { ...fake.server.admin.users[0]!, id: "human:account:01DORA", username: "dora", displayName: "Dora", defaultAdmin: false, roles: [], sessions: 0, personalProfiles: 1 };
    fake.server.admin.users.push(dora);
    fake.server.admin.personal[dora.id] = [{ id: "P1", tool: "nats", name: "alpha" }];
    await open(fake);
    await click(person(dora.id));
    await click(byRole("button", "Delete account…"));
    await waitFor(() => byRole("button", "Give to another account…") !== null, "the question");
    await click(byRole("button", "Give to another account…"));
    const step = "Give the connections of dora and delete the account?";
    await waitFor(() => dialogWith(step)?.querySelector('[data-testid="give-connections"]') != null, "the give step");
    expect(dialogWith(step)!.textContent).toContain("Cancelling the delete confirmation keeps the connections given.");
    // Dora adds one while the administrator picks.
    fake.server.admin.personal[dora.id]!.push({ id: "P9", tool: "kafka", name: "late" });
    await click(byRole("combobox", "New owner", dialogWith(step)!));
    await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith("Lan Pham"))!);
    await click(byRole("button", "Give and delete account", dialogWith(step)!));
    await waitFor(() => byText(/1 connection was added after the list was read/) !== null, "the refusal");
    expect(calls(fake, "admin.profiles.transfer")[0]!.input).toEqual({ profileIds: ["P1"], toUserId: "human:oidc:lan" });
    expect(calls(fake, "admin.users.delete").length).toBe(0);
  });

  test("a failed give deletes nothing", async () => {
    const fake = createFakeServices();
    const dora = { ...fake.server.admin.users[0]!, id: "human:account:01DORA", username: "dora", displayName: "Dora", defaultAdmin: false, roles: [], sessions: 0, personalProfiles: 1 };
    fake.server.admin.users.push(dora);
    fake.server.admin.personal[dora.id] = [{ id: "P1", tool: "nats", name: "alpha" }];
    vi.spyOn(fake.services.client.admin.profiles, "transfer").mockRejectedValue(new Error("another profile of this tool has this name"));
    await open(fake);
    await click(person(dora.id));
    await click(byRole("button", "Delete account…"));
    await waitFor(() => byRole("button", "Give to another account…") !== null, "the question");
    await click(byRole("button", "Give to another account…"));
    const step = "Give the connections of dora and delete the account?";
    await waitFor(() => dialogWith(step)?.querySelector('[data-testid="give-connections"]') != null, "the give step");
    await click(byRole("combobox", "New owner", dialogWith(step)!));
    await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith("Lan Pham"))!);
    await click(byRole("button", "Give and delete account", dialogWith(step)!));
    await waitFor(() => byText(/Unable to give every connection/) !== null, "the failure");
    expect(calls(fake, "admin.users.delete").length).toBe(0);
    expect(dialogWith(step)).toBeNull();
  });

  test("a new account answers with a setup link to hand over", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(byRole("button", "New account…"));
    await waitFor(() => document.querySelector('[data-testid="new-account"]') !== null, "the dialog");
    const input = document.querySelector<HTMLInputElement>('[data-testid="new-account"] input')!;
    await typeText(input, "minh.le");
    await click(byRole("button", "Create account"));
    await waitFor(() => document.querySelector('[data-testid="setup-link"]') !== null, "the link");
    expect(document.querySelector('[data-testid="setup-link"]')?.textContent).toContain("https://mc.test/auth/setup/new456");
    expect(calls(fake, "admin.users.create")[0]!.input).toMatchObject({ username: "minh.le" });
  });
});

describe("Roles", () => {
  test("a built-in role is read-only, drawn from the catalogue, axe clean", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(tab("Roles"));
    await waitFor(() => document.querySelector('[data-testid="admin-roles"] table') !== null, "the matrix");
    const grid = document.querySelector('table[aria-label="Operator: tools by risk"]')!;
    expect(grid.textContent).toContain("Docker");
    const exec = byRole("checkbox", "Operator, Docker, Exec") as HTMLElement;
    expect(exec.getAttribute("aria-checked")).toBe("true");
    expect(exec.hasAttribute("data-disabled")).toBe(true);
    expect(grid.querySelector('[aria-label="NATS, Exec: the tool has no such permission"], [aria-label="Nats, Exec: the tool has no such permission"]')).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("a role made here is edited cell by cell and saved", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(tab("Roles"));
    await waitFor(() => document.querySelector('[data-role="release-manager"]') !== null, "the list");
    await click(document.querySelector('[data-role="release-manager"]'));
    await waitFor(() => byRole("checkbox", "Release manager, Docker, Read") !== null, "the editable matrix");
    const save = byRole("button", "Save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await click(byRole("checkbox", "Release manager, Docker, Exec"));
    expect((byRole("button", "Save") as HTMLButtonElement).disabled).toBe(false);
    await click(byRole("button", "Save"));
    await waitFor(() => calls(fake, "admin.roles.update").length === 1, "the save");
    expect((calls(fake, "admin.roles.update")[0]!.input as { permissions: string[] }).permissions).toEqual(["app.read", "docker.exec", "temporal.read", "temporal.write", "term.write"]);
  });

  test("Copy as a new role makes an editable one from any role", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(tab("Roles"));
    await waitFor(() => byRole("button", "Copy as a new role") !== null, "the button");
    await click(byRole("button", "Copy as a new role"));
    await waitFor(() => document.querySelector('[data-testid="role-name"]') !== null, "the dialog");
    await click(byRole("button", "Create role"));
    await waitFor(() => calls(fake, "admin.roles.create").length === 1, "the create");
    expect(calls(fake, "admin.roles.create")[0]!.input).toMatchObject({ id: "operator-copy", name: "Operator copy" });
  });
});

const row = (attr: string, value: string) => document.querySelector<HTMLElement>(`[${attr}="${value}"]`);
const inDialog = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
/** Picks `option` in the MultiSelect inside `root`: open its list, press the option. */
async function pick(root: HTMLElement, option: string) {
  await click(root.querySelector('[data-slot="multi-select-trigger"]'));
  await waitFor(() => byRole("option", option) !== null, `the option ${option}`);
  await click(byRole("option", option));
  await key("Escape", {}, root.querySelector('[data-slot="multi-select-input"]'));
}

async function openTab(fake: Fake, name: string, ready: string) {
  await open(fake);
  await click(tab(name));
  await waitFor(() => document.querySelector(ready) !== null, name);
  await settle(2);
}

describe("Groups sort (TSK-219)", () => {
  test("a head sorts the groups of the dialog, then the other way, then back to their own order", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Groups", '[data-group="local:release"]');
    const names = () => Array.from(document.querySelectorAll("tr[data-group]"), (r) => r.querySelector("td .font-mono")!.textContent!);
    const own = names();
    const sorted = [...own].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const head = () => [...document.querySelectorAll<HTMLButtonElement>("thead [data-slot=table-sort]")].find((b) => b.textContent === "Group")!;
    await click(head());
    expect(names()).toEqual(sorted);
    await click(head());
    expect(names()).toEqual([...sorted].reverse());
    await click(head());
    expect(names()).toEqual(own);
  });
});

describe("Groups", () => {
  test("local and IdP groups with members, roles (pinned locked) and access in workspaces; delete is off while an assignment names the group", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Groups", '[data-group="local:release"]');
    const pay = row("data-group", "local:payments-dev")!;
    expect(pay.textContent).toContain("Payments developers.");
    expect(pay.textContent).toContain("Local");
    expect(pay.textContent).toContain("1 person");
    expect(pay.textContent).toContain("payments: viewer on the whole workspace");
    const del = byRole("button", "Delete payments-dev") as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(del.title).toBe("Named by an assignment in payments. Remove it first.");
    expect((byRole("button", "Delete release") as HTMLButtonElement).disabled).toBe(false);
    const oncall = row("data-group", "idp:platform-oncall")!;
    expect(oncall.textContent).toContain("1 at sign-in");
    expect(oncall.textContent).toContain("operator");
    expect(byRole("button", "Delete platform-oncall")).toBeNull();
    const admins = row("data-group", "idp:platform-admins")!;
    expect(admins.querySelector("[data-pinned]")?.textContent).toContain("admin");
    expect(document.querySelector('[data-testid="admin-groups"]')?.textContent).toContain("Set in the configuration and changed only there.");
    expect(await axeViolations()).toEqual([]);
  });

  test("a new local group with a description and members", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Groups", '[data-group="local:release"]');
    await click(byRole("button", "New group…"));
    await waitFor(() => inDialog("group-dialog") !== null, "the dialog");
    const dialog = inDialog("group-dialog")!;
    const [name, description] = [...dialog.querySelectorAll<HTMLInputElement>('input[data-slot="input"]')];
    await typeText(name!, "sre");
    await typeText(description!, "On call");
    await pick(dialog, "Bao Tran");
    expect(await axeViolations(dialog)).toEqual([]);
    await click(byRole("button", "Create group", dialog));
    await waitFor(() => calls(fake, "admin.groups.create").length === 1, "the create");
    expect(calls(fake, "admin.groups.create")[0]!.input).toEqual({ name: "sre", description: "On call", members: ["human:oidc:bao"] });
    await waitFor(() => row("data-group", "local:sre") !== null, "the new row");
  });

  test("editing renames, describes and changes the members; a refusal from the server shows in place", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Groups", '[data-group="local:release"]');
    await click(byRole("button", "Edit payments-dev"));
    await waitFor(() => inDialog("group-dialog") !== null, "the dialog");
    let dialog = inDialog("group-dialog")!;
    expect(dialog.textContent).toContain("Used in workspaces");
    expect(dialog.textContent).toContain("payments: viewer on the whole workspace. Adding someone here gives them that too.");
    await typeText(dialog.querySelector<HTMLInputElement>("input")!, "pay-dev");
    await click(byRole("button", "Remove Lan Pham", dialog));
    await click(byRole("button", "Save", dialog));
    await waitFor(() => calls(fake, "admin.groups.removeMembers").length === 1, "the members");
    expect(calls(fake, "admin.groups.update")[0]!.input).toEqual({ group: "local:payments-dev", newName: "pay-dev" });
    expect(calls(fake, "admin.groups.removeMembers")[0]!.input).toEqual({ name: "pay-dev", members: ["human:oidc:lan"] });
    await waitFor(() => inDialog("group-dialog") === null && row("data-group", "local:pay-dev") !== null, "the renamed row");
    await click(byRole("button", "Edit release"));
    await waitFor(() => inDialog("group-dialog") !== null, "the dialog again");
    dialog = inDialog("group-dialog")!;
    await typeText(dialog.querySelector<HTMLInputElement>("input")!, "pay-dev");
    await click(byRole("button", "Save", dialog));
    await waitFor(() => dialog.textContent?.includes("a group with this name exists") === true, "the refusal");
    expect(inDialog("group-dialog")).not.toBeNull();
  });

  test("roles: a mapping is added for a group, and removed, with the etag; pinned ones are locked", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Groups", '[data-group="local:release"]');
    await click(byRole("button", "Map a role"));
    await waitFor(() => inDialog("mapping-dialog") !== null, "the mapping dialog");
    let mapping = inDialog("mapping-dialog")!;
    await typeText(mapping.querySelector("input")!, "eng-sre");
    await click(byRole("combobox", "Role", mapping));
    await click(byRole("option", "Viewer"));
    await click(byRole("button", "Add mapping", mapping));
    await waitFor(() => calls(fake, "admin.groups.set").length === 1, "the set");
    expect(calls(fake, "admin.groups.set")[0]!.input).toEqual({ etag: 1, mappings: [{ group: "idp:platform-oncall", role: "operator", scope: ["profile:PNATS"] }, { group: "idp:eng-sre", role: "viewer", scope: null }] });
    await waitFor(() => row("data-group", "idp:eng-sre") !== null, "the new row");
    // In a group's dialog the group is fixed: only the role and where are asked.
    await click(byRole("button", "Edit platform-oncall"));
    await waitFor(() => inDialog("group-dialog") !== null, "the group dialog");
    const dialog = inDialog("group-dialog")!;
    await click(byRole("button", "Map a role", dialog));
    await waitFor(() => inDialog("mapping-dialog") !== null, "the mapping dialog again");
    mapping = inDialog("mapping-dialog")!;
    expect(mapping.textContent).toContain("Everyone in platform-oncall gets the role");
    expect(mapping.querySelector('input[data-slot="input"]')).toBeNull();
    await click(byRole("combobox", "Role", mapping));
    await click(byRole("option", "Admin"));
    await click(byRole("button", "Add mapping", mapping));
    await waitFor(() => calls(fake, "admin.groups.set").length === 2, "the second set");
    expect((calls(fake, "admin.groups.set")[1]!.input as { etag: number; mappings: unknown[] }).mappings.at(-1)).toEqual({ group: "idp:platform-oncall", role: "admin", scope: null });
    await click(byRole("button", "Remove the mapping to operator", dialog));
    await waitFor(() => calls(fake, "admin.groups.set").length === 3, "the remove");
    expect(calls(fake, "admin.groups.set")[2]!.input).toEqual({ etag: 3, mappings: [{ group: "idp:eng-sre", role: "viewer", scope: null }, { group: "idp:platform-oncall", role: "admin", scope: null }] });
    await key("Escape", {}, dialog);
    await click(byRole("button", "Edit platform-admins"));
    await waitFor(() => inDialog("group-dialog")?.querySelector("[data-pinned]") != null, "the pinned mapping");
    expect(inDialog("group-dialog")!.querySelector("[data-pinned]")!.querySelector("button")).toBeNull();
  });

  test("delete lists the mappings that go with the group, then asks the server", async () => {
    const fake = createFakeServices();
    fake.server.admin.mappings.push({ group: "local:release", role: "viewer", scope: null });
    await openTab(fake, "Groups", '[data-group="local:release"]');
    await click(byRole("button", "Delete release"));
    await waitFor(() => inDialog("delete-group") !== null, "the question");
    const question = inDialog("delete-group")!;
    expect(question.querySelector('[aria-label="Mappings removed with the group"]')?.textContent).toContain("viewer");
    expect(calls(fake, "admin.groups.delete").length).toBe(0);
    await click(byRole("button", "Delete group", question));
    await waitFor(() => calls(fake, "admin.groups.delete").length === 1, "the delete");
    expect(calls(fake, "admin.groups.delete")[0]!.input).toEqual({ name: "release" });
    await waitFor(() => row("data-group", "local:release") === null, "the row gone");
  });
});

describe("Workspaces", () => {
  test("each workspace with its admins, what it holds and its assignments; axe clean", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Workspaces", '[data-workspace="ws_lab"]');
    const pay = row("data-workspace", "ws_pay")!;
    expect(pay.textContent).toContain("Payment streams.");
    expect(pay.textContent).toContain("Bao Tran");
    expect(pay.textContent).toContain("2 connections · 1 SSH host · 1 route");
    const lab = row("data-workspace", "ws_lab")!;
    expect(lab.textContent).toContain("None yet");
    expect(lab.textContent).toContain("Nothing yet");
    expect(await axeViolations()).toEqual([]);
    // Its Workspace settings (batch 3b) open from the row.
    await click(byRole("button", "Workspace settings of payments"));
    expect(openedWorkspace()).toBe("ws_pay");
    openWorkspaceSettings(null);
  });

  test("a new workspace takes a name, a description and its first admins", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Workspaces", '[data-workspace="ws_lab"]');
    await click(byRole("button", "New workspace…"));
    await waitFor(() => inDialog("workspace-dialog") !== null, "the dialog");
    const dialog = inDialog("workspace-dialog")!;
    const [name, description] = [...dialog.querySelectorAll<HTMLInputElement>('input[data-slot="input"]')];
    await typeText(name!, "ops-lab");
    await typeText(description!, "The lab's Docker hosts.");
    await pick(dialog, "Lan Pham");
    expect(await axeViolations(dialog)).toEqual([]);
    await click(byRole("button", "Create workspace", dialog));
    await waitFor(() => calls(fake, "admin.workspaces.create").length === 1, "the create");
    expect(calls(fake, "admin.workspaces.create")[0]!.input).toEqual({ name: "ops-lab", description: "The lab's Docker hosts.", admins: ["human:oidc:lan"] });
  });

  test("rename and appoint admins in one call; a name taken is the server's refusal, shown in place", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Workspaces", '[data-workspace="ws_lab"]');
    await click(byRole("button", "Change payments"));
    await waitFor(() => inDialog("workspace-dialog") !== null, "the dialog");
    const dialog = inDialog("workspace-dialog")!;
    const name = dialog.querySelector<HTMLInputElement>("input")!;
    await typeText(name, "data-lab");
    await click(byRole("button", "Save", dialog));
    await waitFor(() => dialog.textContent?.includes("another workspace has this name") === true, "the refusal");
    await typeText(name, "payments-eu");
    await click(byRole("button", "Remove Bao Tran", dialog));
    await pick(dialog, "Lan Pham");
    await click(byRole("button", "Save", dialog));
    await waitFor(() => calls(fake, "admin.workspaces.update").length === 2, "the update");
    expect(calls(fake, "admin.workspaces.update")[1]!.input).toEqual({ id: "ws_pay", name: "payments-eu", admins: ["human:oidc:lan"] });
  });

  test("delete is off while the workspace holds anything, and says what; an empty one is deleted after asking", async () => {
    const fake = createFakeServices();
    await openTab(fake, "Workspaces", '[data-workspace="ws_lab"]');
    await click(byRole("button", "Delete payments"));
    await waitFor(() => inDialog("delete-workspace") !== null, "the question");
    let question = inDialog("delete-workspace")!;
    expect(question.textContent).toContain("payments still holds 2 connections · 1 SSH host · 1 route.");
    expect((byRole("button", "Delete workspace", question) as HTMLButtonElement).disabled).toBe(true);
    await click(byRole("button", "Cancel", question));
    await waitFor(() => inDialog("delete-workspace") === null, "closed");
    await click(byRole("button", "Delete data-lab"));
    await waitFor(() => inDialog("delete-workspace") !== null, "the second question");
    question = inDialog("delete-workspace")!;
    await click(byRole("button", "Delete workspace", question));
    await waitFor(() => calls(fake, "admin.workspaces.delete").length === 1, "the delete");
    expect(calls(fake, "admin.workspaces.delete")[0]!.input).toEqual({ id: "ws_lab", name: "data-lab" });
    await waitFor(() => row("data-workspace", "ws_lab") === null, "the row gone");
  });

  test("the tabs and the Workspaces tab speak Vietnamese", async () => {
    await useLanguage("vi");
    const fake = createFakeServices();
    await open(fake);
    await click(tab("Không gian làm việc"));
    await waitFor(() => document.querySelector('[data-workspace="ws_lab"]') !== null, "the list");
    expect(byRole("button", "Không gian làm việc mới…")).not.toBeNull();
    expect(row("data-workspace", "ws_pay")!.textContent).toContain("2 kết nối · 1 máy SSH · 1 route");
  });
});

describe("A person's groups and workspaces", () => {
  test("local groups are left and joined here, IdP ones are read-only; workspaces say where access comes from", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(person("human:oidc:lan"));
    await waitFor(() => document.querySelector('[data-user-workspace="payments"]') !== null, "the workspaces");
    const groups = document.querySelector('[data-testid="user-groups"]')!;
    expect(groups.querySelector('[data-user-group="local:payments-dev"]')?.textContent).toContain("Local");
    expect(groups.querySelector('[data-user-group="idp:eng"]')?.textContent).toContain("From the identity provider");
    expect(groups.querySelector('[data-user-group="idp:eng"] button')).toBeNull();
    const pay = document.querySelector('[data-user-workspace="payments"]')!.textContent!;
    expect(pay).toContain("viewer on the whole workspace · from payments-dev");
    expect(pay).toContain("operator on PNATS · given directly");
    expect(await axeViolations()).toEqual([]);
    await click(byRole("button", "Remove from payments-dev"));
    await waitFor(() => calls(fake, "admin.groups.removeMembers").length === 1, "the remove");
    expect(calls(fake, "admin.groups.removeMembers")[0]!.input).toEqual({ name: "payments-dev", members: ["human:oidc:lan"] });
    await click(byRole("button", "Add to a group"));
    await waitFor(() => inDialog("add-group") !== null, "the dialog");
    const dialog = inDialog("add-group")!;
    await click(byRole("combobox", "Group", dialog));
    await click(byRole("option", "release"));
    await click(byRole("button", "Add to a group", dialog));
    await waitFor(() => calls(fake, "admin.groups.addMembers").length === 1, "the add");
    expect(calls(fake, "admin.groups.addMembers")[0]!.input).toEqual({ name: "release", members: ["human:oidc:lan"] });
  });

  test("a direct role reads 'given directly' to the administrator, not 'assigned to you'", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(person("human:oidc:bao"));
    const direct = document.querySelector('[data-testid="admin-user-detail"] [data-via="direct"]')!;
    expect(direct.textContent).toContain("given directly");
    expect(direct.textContent).not.toContain("assigned to you");
  });

  test("the group filter asks the server for the members of one group", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(byRole("combobox", "Group"));
    await click(byRole("option", "Group: payments-dev"));
    await waitFor(() => calls(fake, "admin.users.list").some((c) => (c.input as { group: string | null }).group === "local:payments-dev"), "the filtered list");
    await waitFor(() => document.querySelectorAll("[data-person]").length === 1, "one person");
    expect(person("human:oidc:lan")).not.toBeNull();
  });

  test("a new account can join local groups", async () => {
    const fake = createFakeServices();
    await open(fake);
    await click(byRole("button", "New account…"));
    await waitFor(() => inDialog("new-account") !== null, "the dialog");
    const dialog = inDialog("new-account")!;
    await typeText(dialog.querySelector<HTMLInputElement>("input")!, "minh.le");
    await pick(dialog, "release");
    await click(byRole("button", "Create account", dialog));
    await waitFor(() => calls(fake, "admin.users.create").length === 1, "the create");
    expect(calls(fake, "admin.users.create")[0]!.input).toMatchObject({ username: "minh.le", groups: ["release"] });
  });
});

describe("Backups", () => {
  const backups = () => document.querySelector<HTMLElement>('[data-testid="admin-backups"]')!;
  async function openBackups(fake: Fake) {
    await open(fake, true);
    await click(tab("Backups"));
    await waitFor(() => document.querySelector('[data-testid="admin-backups"] h3') !== null && !backups().querySelector("[aria-busy]"), "the Backups tab");
    await settle(2);
  }

  test("Back up now writes a backup and shows its file, place, size and time; it never holds the key file; axe clean", async () => {
    const fake = createFakeServices();
    await openBackups(fake);
    expect(backups().textContent).toContain("No backup in the data directory");
    expect(backups().textContent).toContain("store.redb, the audit log, and the salt and check files of a passphrase");
    expect(backups().textContent).toContain("The server never removes a backup.");
    expect(byText("A backup never holds the key file")).not.toBeNull();
    expect(backups().querySelector('[data-testid="backups-key"]')!.textContent).toContain("Keep the key file or the passphrase somewhere else.");
    await click(byRole("button", "Back up now"));
    await waitFor(() => document.querySelector('[data-testid="backups-last"]') !== null, "the last backup");
    expect(calls(fake, "admin.backup.snapshot").length).toBe(1);
    const last = document.querySelector<HTMLElement>('[data-testid="backups-last"]')!;
    expect(last.textContent).toContain("backup-20261219T101500Z.tar");
    expect(last.textContent).toContain("backups/ in the server's data directory");
    expect(last.textContent).toContain("2.4 MiB");
    expect(last.querySelector("time")).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("a failure (a full disk) is shown as one, and the last backup stays the one before", async () => {
    const fake = createFakeServices();
    fake.server.admin.lastBackup = { file: "backups/backup-20261218T090000Z.tar", bytes: 1_048_576, takenMs: Date.now() - 86_400_000 };
    fake.server.admin.backupFails = "backups/.backup-20261219T101500Z.tar.tmp: No space left on device (os error 28)";
    await openBackups(fake);
    await click(byRole("button", "Back up now"));
    await waitFor(() => backups().querySelector('[data-slot="alert"][data-intent="danger"], [role="alert"]') !== null || backups().textContent!.includes("No space left"), "the failure");
    expect(backups().textContent).toContain("No space left on device");
    expect(document.querySelector('[data-testid="backups-last"]')!.textContent).toContain("backup-20261218T090000Z.tar");
    expect(byRole("button", "Back up now")!.hasAttribute("disabled")).toBe(false);
  });

  test("who reaches which tabs: the four with admin.users.read, Backups with admin.secrets.manage alone", () => {
    const holding = (...perms: string[]) => ({ permissions: perms.map((perm): PermissionGrant => ({ perm, everywhere: true, scope: [] })) });
    expect(adminReach(holding("admin.secrets.manage"))).toEqual({ users: false, backups: true });
    expect(adminReach(holding("admin.users.read"))).toEqual({ users: true, backups: false });
    expect(adminReach(holding("admin.users.read", "admin.secrets.manage"))).toEqual({ users: true, backups: true });
    expect(adminReach(holding("audit.read", "profiles.personal"))).toEqual({ users: false, backups: false });
  });

  test("with admin.secrets.manage alone the dialog has only Backups, and asks nothing about people, roles, groups or workspaces", async () => {
    const fake = createFakeServices();
    render(
      <Toast>
        <AdminDialog open onOpenChange={() => undefined} client={fake.services.client} selfId="human:account:01KEEPER" users={false} backups />
      </Toast>,
    );
    await waitFor(() => byRole("button", "Back up now") !== null && document.querySelector('[data-testid="admin-backups"] [aria-busy]') === null, "the Backups tab");
    await settle(3);
    expect([...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Backups"]);
    expect(document.querySelector('[data-testid="admin-users"], [data-testid="admin-roles"], [data-testid="admin-groups"], [data-testid="admin-workspaces"]')).toBeNull();
    expect(fake.server.calls.map((c) => c.procedure).filter((p) => /^admin\.(users|roles|groups|workspaces|sessions)\./.test(p))).toEqual([]);
    expect(calls(fake, "admin.secrets.status").length).toBe(1);
    expect(calls(fake, "profiles.list")).toEqual([]);
  });

  test("a grant lost while the dialog is open leaves a tab that exists selected, not an empty panel (Base UI does it)", async () => {
    const fake = createFakeServices();
    let revoke = () => undefined as void;
    function Harness() {
      const [backups, setBackups] = useState(true);
      revoke = () => setBackups(false);
      return <AdminDialog open onOpenChange={() => undefined} client={fake.services.client} selfId="human:account:01ADMIN" users backups={backups} />;
    }
    render(
      <Toast>
        <Harness />
      </Toast>,
    );
    await click(tab("Backups"));
    await waitFor(() => document.querySelector('[data-testid="admin-backups"]') !== null, "the Backups tab");
    act(() => revoke());
    await waitFor(() => document.querySelector('[data-testid="admin-users"]') !== null, "back on Users");
    expect(tab("Backups")).toBeNull();
    expect(tab("Users")!.getAttribute("aria-selected")).toBe("true");
  });

  test("the last backup refreshes on its own once an interval is chosen; a failed refresh keeps it and says so", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.admin.backups", "5000");
    try {
      const fake = createFakeServices();
      await openBackups(fake);
      expect(backups().textContent).toContain("No backup in the data directory");
      // Another administrator, or the CLI, takes one.
      fake.server.admin.lastBackup = { file: "backups/backup-20261220T080000Z.tar", bytes: 1_048_576, takenMs: Date.now() };
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => document.querySelector('[data-testid="backups-last"]')?.textContent?.includes("backup-20261220T080000Z.tar") === true, "the backup taken elsewhere");
      vi.spyOn(fake.services.client.admin.secrets, "status").mockRejectedValueOnce(new Error("the server is restarting"));
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => backups().textContent!.includes("Unable to update"), "the failed refresh");
      expect(document.querySelector('[data-testid="backups-last"]')!.textContent).toContain("backup-20261220T080000Z.tar");
      expect(backups().querySelector('[data-slot="alert"][data-intent="danger"]')).toBeNull();
    } finally {
      localStorage.clear();
    }
  });

  test("without admin.secrets.manage there is no Backups tab", async () => {
    const fake = createFakeServices();
    await open(fake);
    expect(tab("Backups")).toBeNull();
    expect(calls(fake, "admin.secrets.status")).toHaveLength(0);
  });

  test("the Backups tab speaks Vietnamese", async () => {
    await useLanguage("vi");
    const fake = createFakeServices();
    await open(fake, true);
    await click(tab("Sao lưu"));
    await waitFor(() => byRole("button", "Sao lưu ngay") !== null, "the button");
    expect(byText("Bản sao lưu không bao giờ chứa tệp khoá")).not.toBeNull();
  });
});
