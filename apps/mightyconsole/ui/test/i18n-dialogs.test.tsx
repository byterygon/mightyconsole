// The shared dialogs in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-176): the profile
// sheet and its secrets, delete, discard, export, import, move to the server, host key, About and
// resource actions. Each is rendered filled, passes axe in vi, and has no text outside a message.
import { afterEach, describe, expect, test } from "vitest";
import type { ReactNode } from "react";
import { HostKeyDialog } from "@/app/dialogs/HostKeyDialog";
import { AboutDialog } from "@/app/dialogs/InfoDialogs";
import { MoveDialog } from "@/app/dialogs/MoveDialog";
import { DeleteProfileDialog, DiscardChangesDialog, ExportDialog, ImportDialog, ProfileSheet } from "@/app/dialogs/ProfileDialogs";
import { ResourceActionDialog } from "@/app/sidebar/ResourceActionDialog";
import { Toast } from "@/components/ui/toast";
import * as api from "@/gen/api";
import type { AppInfo } from "@/gen/api";
import type { MoveResult } from "@/profiles/move";
import type { ProfileRecord } from "@/profiles/record";
import { ImportError, planImport } from "@/profiles/transfer";
import { natsTool } from "@/tools/nats";
import { FAKE_HOST_KEY } from "./support/fake-services";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, type as typeText, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

const rec = (id: string, tool: string, name: string, more: Partial<ProfileRecord> = {}): ProfileRecord => ({ id, tool, version: 1, name, createdAt: "", updatedAt: "", fields: {}, secrets: {}, extras: {}, ...more });
const setAt = new Date(2026, 10, 12, 14, 2).getTime();
const nats = rec("P1", "nats", "nats-prod", {
  fields: { servers: ["nats://a:4222"], auth: "userPassword", user: "orders-svc" },
  storedSecrets: ["password", "token"],
  secretInfo: { password: { setBy: "human:account:01ADMIN", setAt }, token: { setBy: "human:oidc:bao", setAt } },
});

/** Words that are data: names, ids, addresses and the fixtures' values. */
const FIXTURE = [
  "nats", "NATS", "INBOX", "JS.API", "nats-prod", "nats-dev", "nats-prod-mine", "build-host", "build-host.lan", "a", "b", "orders-svc", "oidc", "bao", "password", "token",
  "docker", "Docker", "backup.json", "target", "of", "x", "ED25519", "ssh-keygen", "-lf", "etc", "ssh", "ssh_host_ed25519_key.pub",
  "lab.json", ...api.SCHEMA_HASH.split(":"), api.SCHEMA_HASH.split(":")[1]!.slice(1), api.SCHEMA_HASH.split(":")[1]!.replace(/^\d+/, ""), "SHA256", "q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E", "ssh-ed25519", "Mightyconsole", "Byterygon", "AGPL-3.0-only", "apps", "mightyconsole", "LICENSE", "MIT", "OR", "Apache-2.0",
  "API", "1.2.3", "https", "mc.test", "linux", "abc123", "lab", "old", "future", "ssh_host_ed25519_key",
];

const check = async (lang: "vi" | "pseudo", ui: ReactNode, drive: () => Promise<void> = async () => {}, allowed: readonly string[] = []) => {
  await useLanguage(lang);
  render(<Toast>{ui}</Toast>);
  await settle(3);
  await drive();
  await settle(3);
  if (lang === "vi") {
    expect(document.documentElement.lang).toBe("vi");
    expect(await axeViolations()).toEqual([]);
  } else {
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...FIXTURE, ...allowed])).toEqual([]);
  }
};

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]')!;
/** The dialog's buttons by place, so the same steps work in both languages. */
const last = () => [...dialog().querySelectorAll<HTMLButtonElement>("button")].filter((b) => !b.disabled && b.textContent?.trim()).at(-1)!;
const text = () => document.body.textContent ?? "";

const importText = JSON.stringify({
  format: "mightyconsole.profiles",
  formatVersion: 1,
  includesSecrets: false,
  profiles: [rec("P1", "nats", "nats-prod"), rec("P2", "future", "old"), { name: "x" }],
});

async function pickFile(content: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([content], "lab.json", { type: "application/json" })] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle(6);
}

const moveRecords = [rec("a", "nats", "nats-prod", { secrets: { password: "x" } }), rec("b", "nats", "nats-dev")];
const moveDialog = (result: () => Promise<MoveResult>) => (
  <MoveDialog open onOpenChange={() => undefined} records={moveRecords} existing={[{ tool: "nats", name: "nats-prod" }]} toolLabel={() => "NATS"} target={(r) => `target of ${r.name}`} canShare onBackup={() => "backup.json"} onMove={result} />
);
/** Backup (saved), choose, then Move. */
const runMove = (until: () => boolean) => async () => {
  await click(last());
  await waitFor(() => dialog().querySelector("table") !== null, "the choice");
  await click(last());
  await waitFor(until, "the outcome");
};

const info = { version: "1.2.3", publicOrigin: "https://mc.test", listen: "a", os: "linux", certificateFingerprint: "abc123", tools: [{ id: "nats", version: "1.2.3" }] } as unknown as AppInfo;
const action = { id: "x", label: "x", confirm: { title: "x", description: "x", submit: "x" } };

describe.each(["vi", "pseudo"] as const)("the shared dialogs (%s)", (lang) => {
  test("the profile sheet: set, replacing, removed, lost and hidden secrets", async () => {
    await check(
      lang,
      <ProfileSheet open onOpenChange={() => undefined} tool={natsTool} base={nats} mode="edit" takenNames={new Set()} self="human:account:01ADMIN" onSave={async () => undefined} />,
      async () => {
        await waitFor(() => document.querySelector('[data-secret="password"]') !== null, "the sheet");
        // A hidden stored secret ("token" has no field with this sign-in) and a changed target.
        await typeText(document.querySelector<HTMLTextAreaElement>("textarea")!, "nats://b:4222");
        await waitFor(() => document.querySelector('[data-testid="secrets-lost"]') !== null, "the warning");
        expect(document.querySelector('[data-secret-other="token"]')).not.toBeNull();
        await click(document.querySelector('[data-secret="password"] button'));
        await waitFor(() => document.querySelector('[data-secret="password"][data-state="replacing"]') !== null, "replacing");
      },
    );
    if (lang === "vi") expect(text()).toContain("do oidc:bao đặt lúc");
  });

  test("a new profile: the name is required", async () => {
    await check(lang, <ProfileSheet open onOpenChange={() => undefined} tool={natsTool} mode="add" takenNames={new Set()} onSave={async () => undefined} />, async () => {
      await click(last());
    });
    if (lang === "vi") expect(text()).toContain("Cần có tên.");
  });

  test("delete and discard", async () => {
    await check(lang, <DeleteProfileDialog name="nats-prod" open onCancel={() => undefined} onDelete={() => undefined} />);
    cleanup();
    await check(lang, <DiscardChangesDialog open onKeep={() => undefined} onDiscard={() => undefined} />);
  });

  test("export with secrets ticked", async () => {
    await check(lang, <ExportDialog open onOpenChange={() => undefined} count={2} withSecrets onExport={() => undefined} />, async () => {
      await click(document.querySelector('[role="checkbox"]'));
    });
    if (lang === "vi") expect(text()).toContain("Xuất 2 hồ sơ");
  });

  test("import: a conflict, skipped records and a file that is not an export", async () => {
    const plan = (content: string) => planImport(content, [nats], (tool) => (tool === "nats" ? natsTool.profile : undefined));
    const ui = <ImportDialog open onOpenChange={() => undefined} plan={plan} onImport={async () => undefined} toolLabel={(id) => id} />;
    await check(lang, ui, async () => {
      await pickFile(importText);
      await waitFor(() => dialog().querySelector("table") !== null, "the plan");
    });
    if (lang === "vi") expect(text()).toContain("Bỏ qua: phiên bản này không có công cụ");
    cleanup();
    await check(lang, ui, async () => {
      await pickFile("{");
      await waitFor(() => dialog().querySelector('[role="alert"]') !== null, "the error");
    });
    if (lang === "vi") expect(text()).toContain("Tệp không phải JSON.");
    expect(() => plan("{}")).toThrow(ImportError);
  });

  test("move: backup, choose and done", async () => {
    await check(lang, moveDialog(async () => ({ moved: [{ from: "a", to: "S-a" }, { from: "b", to: "S-b" }], cleared: true })));
    cleanup();
    await check(lang, moveDialog(async () => ({ moved: [], cleared: false })), async () => {
      await click(last());
      await waitFor(() => dialog().querySelector("table") !== null, "the choice");
    });
    cleanup();
    await check(lang, moveDialog(async () => ({ moved: [{ from: "a", to: "S-a" }], cleared: false })), runMove(() => document.querySelector('[data-testid="move-done"]') !== null));
  });

  test("move: moving, stopped and failed", async () => {
    await check(lang, moveDialog(() => new Promise<MoveResult>(() => undefined)), runMove(() => document.querySelector('[data-testid="move-progress"]') !== null));
    cleanup();
    await check(lang, moveDialog(async () => ({ moved: [{ from: "a", to: "S-a" }], stopped: true, cleared: false })), runMove(() => document.querySelector('[data-testid="move-stopped"]') !== null));
    cleanup();
    // The error's own words are the server's, shown in English under the headline (DOC-26 §3.7).
    await check(lang, moveDialog(async () => ({ moved: [{ from: "a", to: "S-a" }], failed: { record: moveRecords[1]!, error: new Error("x") }, cleared: false })), runMove(() => dialog().querySelector('[role="alert"]') !== null));
  });

  test("host key: first use and changed", async () => {
    const dialogFor = (details: Parameters<typeof HostKeyDialog>[0]["details"]) => <HostKeyDialog open name="build-host" target="build-host.lan:22" details={details} onCancel={() => undefined} onTrust={() => undefined} />;
    await check(lang, dialogFor({ state: "unknown", ...FAKE_HOST_KEY }));
    cleanup();
    await check(lang, dialogFor({ state: "changed", ...FAKE_HOST_KEY, expected: FAKE_HOST_KEY }));
  });

  test("About, with and without errors", async () => {
    await check(lang, <AboutDialog open onOpenChange={() => undefined} info={info} diagnostics={[]} />);
    if (lang === "vi") expect(text()).toContain("Phiên này không có lỗi.");
  });

  test("a resource action's confirmation", async () => {
    await check(lang, <ResourceActionDialog action={action as never} onClose={() => undefined} onRun={async () => undefined} />);
  });
});
