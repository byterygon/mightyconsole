// The Settings sections TSK-177 converted (DOC-26 §3.12): SSH hosts with its editor and in-use
// dialog, the proxy form and Settings → Profiles, in Vietnamese and in the pseudo-language.
import { afterEach, describe, expect, test } from "vitest";
import { ServicesContext } from "@/app/client";
import { SettingsPage } from "@/app/settings-page";
import { ProxyForm } from "@/app/network/ProxyForm";
import { HostsSection } from "@/app/ssh-hosts/HostsSection";
import { resetSshHosts } from "@/profiles/ssh-hosts";
import { createFakeServices } from "./support/fake-services";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byRole, cleanup, click, render, useLanguage, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  resetSshHosts();
});

const view = {
  id: "H1",
  name: "bastion",
  fields: { host: "bastion.lan", port: 22, username: "deploy", auth: "privateKey", keepaliveSec: null, hostKey: null },
  owner: { kind: "personal" },
  etag: "1",
  createdAt: "",
  updatedAt: "",
  createdBy: "",
  updatedBy: "",
  access: "owner",
  secrets: [{ field: "privateKey", set: true }],
  usedBy: [{ id: "H2", tool: "sshHost", name: "inner" }],
  usedByHidden: 1,
};

/** Fixture data and the terms the glossary keeps in English. */
const ALLOWED = [...DATA, /* Intl.ListFormat joins the users */ "and", "bastion", "bastion.lan", "deploy", "inner", "privateKey", "proxy.corp", "proxy-corp", "http", "https", "host", "bastion-prod", "BEGIN", "OPENSSH", "PRIVATE", "KEY-----", "-----BEGIN", "CERTIFICATE-----", "FORGET", "Mightyconsole"];

const texts = () => document.body.textContent ?? "";
const dialog = () => [...document.querySelectorAll<HTMLElement>("[role=dialog], [role=alertdialog]")].at(-1)!;

async function hosts() {
  const fake = createFakeServices();
  resetSshHosts([view] as never);
  render(
    <ServicesContext.Provider value={fake.services}>
      <HostsSection client={fake.services.client} />
    </ServicesContext.Provider>,
  );
  await waitFor(() => document.querySelector("table") !== null, "the table");
}

const rowButton = (index: number) => [...document.querySelectorAll<HTMLElement>("tbody button")].at(index)!;

describe("SSH hosts", () => {
  test("the table, the in-use dialog and the editor speak Vietnamese", async () => {
    await useLanguage("vi");
    await hosts();
    expect(texts()).toContain("Chưa tin cậy");
    expect(texts()).toContain("SSH host inner");
    expect(texts()).toContain("1 mục bạn không thấy");
    await click(rowButton(-1));
    await waitFor(() => texts().includes("bastion đang được dùng"), "the in-use dialog");
    expect(await axeViolations()).toEqual([]);
    cleanup();
    await useLanguage("vi");
    await hosts();
    await click(rowButton(0));
    await waitFor(() => texts().includes("Sửa bastion"), "the editor");
    expect(texts()).toContain("Secret đã lưu");
    expect(await axeViolations()).toEqual([]);
  });

  test("no text outside a message: the table, the dialog, a new host with its field errors", async () => {
    await useLanguage("pseudo");
    await hosts();
    await click(rowButton(-1));
    await waitFor(() => document.querySelector("[role=alertdialog]") !== null, "the in-use dialog");
    expect(leftovers(document.body, ALLOWED)).toEqual([]);
    cleanup();
    await useLanguage("pseudo");
    await hosts();
    await click(byRole("button", /New SSH host/));
    await waitFor(() => document.querySelector("#ssh-host-form") !== null, "the editor");
    await click([...dialog().querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes("Save host"))!);
    await waitFor(() => texts().includes("A name is required."), "the field errors");
    expect(leftovers(dialog(), ALLOWED)).toEqual([]);
  });
});

describe("the proxy form", () => {
  const form = () => {
    const fake = createFakeServices();
    return render(
      <ServicesContext.Provider value={fake.services}>
        <ProxyForm client={fake.services.client} kind="httpConnect" owner="personal" onSaved={() => undefined} onCancel={() => undefined} />
      </ServicesContext.Provider>,
    );
  };

  test("Vietnamese, with TLS on and its field errors", async () => {
    await useLanguage("vi");
    const { container } = form();
    await click(container.querySelector('[role="checkbox"]'));
    expect(texts()).toContain("CA được ghim");
    await click([...container.querySelectorAll<HTMLElement>("button")].at(-1)!);
    expect(texts()).toContain("Cần có tên.");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("no text outside a message", async () => {
    await useLanguage("pseudo");
    const { container } = form();
    await click(container.querySelector('[role="checkbox"]'));
    await click([...container.querySelectorAll<HTMLElement>("button")].at(-1)!);
    expect(leftovers(container, ALLOWED)).toEqual([]);
  });
});

describe("Settings → Profiles", () => {
  const open = async () => {
    render(
      <SettingsPage
        tab={{ id: "settings", tool: "", profileId: "", kind: "shell.settings", params: { view: "profiles" }, title: "Settings", pinned: false }}
        settings={{ scheme: "system", preset: "default", density: "compact", editorFontSize: 13, buffer: 1000, consumeLimit: 100, logBuffer: 1000, jqTimeoutMs: 5000, jqFilterTimeoutMs: 1000 } as never}
        onChange={() => undefined}
        serverAddress="localhost"
        storageKind="indexeddb"
        profileCount={2}
        storageUsed={async () => 2048}
        onExportAll={() => undefined}
        onImport={() => undefined}
        onForgetEverything={async () => undefined}
      />,
    );
  };

  test("Vietnamese, the count and the size formatted", async () => {
    await useLanguage("vi");
    await open();
    await waitFor(() => texts().includes("2 hồ sơ trong trình duyệt này, đang lưu 2,0 KiB"), "the stored size");
  });

  test("no text outside a message", async () => {
    await useLanguage("pseudo");
    await open();
    await waitFor(() => texts().includes("2.0 KiB"), "the stored size");
    expect(leftovers(document.querySelector('[data-testid="settings-profiles"]')!, ALLOWED)).toEqual([]);
  });
});
