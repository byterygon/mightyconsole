// Compose Down, Clean up and remembered projects, TSK-245 (DOC-21 Open questions 115, 116, 118,
// 119; mockup frames c-menu, c-down, c-down-done, c-clean, c-clean-done, r-operator): the head's
// Compose menu, Down's dialog naming what goes and what stays, the result lines and the Down page
// with Clean up… and Forget; Clean up's preview with a tick per item and kept items that cannot be
// ticked; an operator without docker.destroy sees both items off with the reason; the tree's Down
// node. Axe on the dialogs and the Down page. Compose Up (TSK-246; frames c-up, c-up-run, u-socket,
// u-label, st-up-fail, r-operator): the checks and the marked command, the output while it runs,
// Stop waiting, a refused label, a failed Up, a TCP connection and an operator.
import { afterEach, describe, expect, test, vi } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import { describeError } from "@/app/messages";
import type { MightyClient } from "@/app/client";
import type { Me, PermissionGrant } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { containersTree } from "@/tools/docker";
import { profile as schema } from "@/tools/docker/profile";
import { ProjectTab } from "@/tools/docker/ProjectTab";
import type { TabProps } from "@/tools/types";
import { createFakeServices, fakeContainers } from "./support/fake-services";
import { axeViolations, byRole, byText, cleanup, click, dialogWith, key, render, waitFor } from "./support/render";

afterEach(cleanup);

type Fake = ReturnType<typeof createFakeServices>;

async function connected(): Promise<{ fake: Fake; connId: string }> {
  const fake = createFakeServices();
  const profileId = await fake.storeProfile("docker", "build-host", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
  const out = await fake.services.client.docker.connect({ profileId });
  return { fake, connId: out.connId };
}

function props(fake: Fake, connId: string): TabProps {
  const profile: ProfileRecord = { id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() };
  return {
    tab: { id: "t", tool: "docker", profileId: "01D", title: "shop", pinned: false, kind: "docker.project", params: { project: "shop", view: "containers" } },
    profile,
    connId,
    client: fake.services.client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    go: vi.fn(),
    navigate: vi.fn(),
  };
}

const calls = (fake: Fake, procedure: string) => fake.server.calls.filter((c) => c.procedure === procedure).map((c) => c.input as Record<string, unknown>);

describe("Compose Down", () => {
  test("the menu's Down… names what goes and what stays, then the Down page offers Clean up… and Forget; no axe violations", async () => {
    const { fake, connId } = await connected();
    const { container } = render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");

    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Down…"));
    await waitFor(() => dialogWith("Down shop on build-host?") !== null, "Down's dialog");
    const dialog = dialogWith("Down shop on build-host?")!;
    await waitFor(() => dialog.textContent!.includes("shop_pgdata"), "the kept volumes");
    expect(dialog.textContent).toContain("Stops and removes the 2 containers of shop: shop-web-1, shop-worker-1.");
    expect(dialog.textContent).toContain("Removes the network Compose made for it: shop_default.");
    expect(dialog.textContent).toContain("The volumes shop_pgdata, the images, and the compose files on the host.");
    expect(await axeViolations(dialog)).toEqual([]);

    await click(byRole("button", "Down shop"));
    await waitFor(() => byText("Stopped and removed 2 containers") !== null, "Down's result");
    expect(calls(fake, "docker.compose.down")).toEqual([{ connId, project: "shop" }]);
    // The network Docker refused stays, with who uses it and Docker's reason.
    expect(byText("Kept shop_default: registry-cache uses it")).not.toBeNull();
    expect(byText("network has active endpoints")).not.toBeNull();
    expect(byText("Kept volumes shop_pgdata and the project's images")).not.toBeNull();

    // The project has no container left, but the server remembers it: the Down page.
    await waitFor(() => byText("Down") !== null && byText("/srv/shop") !== null, "the Down page");
    expect(byText("build-host · down: no container left · /srv/shop/compose.yaml")).not.toBeNull();
    expect(byRole("button", "Clean up…")).not.toBeNull();
    expect(byRole("button", /^Compose/)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);

    await click(byRole("button", "Forget"));
    await waitFor(() => byText("No container of shop on build-host. The project is down or gone.") !== null, "forgotten");
    expect(calls(fake, "docker.compose.forget")).toEqual([{ connId, project: "shop" }]);
  });

  test("an operator without docker.destroy sees Down… and Clean up… off, with the reason", async () => {
    const { fake, connId } = await connected();
    const grant = (perm: string): PermissionGrant => ({ perm, everywhere: false, scope: ["profile:01D"] });
    const me = { user: "human:local:bob", displayName: "Bob", tenant: "default", groups: [], workspaces: [], roles: [{ role: "operator", scope: ["profile:01D"], via: "direct" }], permissions: [grant("docker.read"), grant("docker.write")] } as unknown as Me;
    render(
      <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>
        <ProjectTab {...props(fake, connId)} />
      </AccessProvider>,
    );
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    for (const item of ["Down…", "Clean up…"]) {
      const el = byRole("menuitem", item)!;
      expect(el.getAttribute("aria-disabled") ?? el.getAttribute("data-disabled")).not.toBeNull();
      expect(el.getAttribute("title")).toMatch(/docker\.destroy/);
    }
    // The Containers list's project row offers them too, off the same way (frame c-menu).
    // Escape closes the menu once the focus is in it.
    await waitFor(() => document.activeElement?.closest("[role=menu]") !== null, "the focus in the menu");
    await key("Escape");
    await waitFor(() => byRole("menuitem", "Down…") === null, "the first menu closed");
    await click(document.querySelector("button[aria-label='Actions for project shop']"));
    await waitFor(() => byRole("menuitem", /Restart all/) !== null && byRole("menuitem", "Down…") !== null, "the row's menu");
    expect([...document.querySelectorAll("[role=menuitem]")].filter((m) => m.textContent?.trim() === "Down…")).toHaveLength(1);
    for (const item of ["Down…", "Clean up…"]) {
      const el = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === item)!;
      expect(el.getAttribute("aria-disabled") ?? el.getAttribute("data-disabled")).not.toBeNull();
    }
  });

  test("the tree keeps a project that is down, dimmed with Down", () => {
    const rows = fakeContainers().filter((r) => r.project !== "shop");
    const node = containersTree("p", rows, ["shop"]).find((n) => n.label === "shop")!;
    expect(node.open).toEqual({ kind: "docker.project", params: { project: "shop", view: "logs" }, title: "shop" });
    expect(node.children).toBeUndefined();
    // A project with containers again is the live folder, not a Down node.
    expect(containersTree("p", fakeContainers(), ["shop"]).filter((n) => n.label === "shop")).toHaveLength(1);
  });
});

describe("Compose Clean up", () => {
  test("the preview ticks what can go, a kept item cannot be ticked, the run sends only what is ticked; no axe violations", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerContainers = fake.server.dockerContainers.filter((r) => r.project !== "shop");
    fake.server.composeRemembered = [{ project: "shop", workingDir: "/srv/shop", configFiles: "/srv/shop/compose.yaml", services: [], down: true, lastSeenMs: Date.parse("2026-11-20T08:00:00Z"), lastContainers: 2, lastServices: 2 }];
    fake.server.cleanupPlan = {
      containers: [{ id: "c9", name: "shop-migrate-run-1", status: "Exited (0) 2 days ago", tags: [], anonymous: false, by: "label", keptBy: [] }],
      volumes: [{ id: "shop_pgdata", name: "shop_pgdata", size: 1_300_000_000, tags: [], anonymous: false, by: "label", keptBy: [] }],
      networks: [],
      images: [
        { id: `sha256:${"a".repeat(64)}`, name: "postgres:17.2", size: 400_000_000, tags: ["postgres:17.2"], anonymous: false, by: "remembered", keptBy: [] },
        { id: `sha256:${"b".repeat(64)}`, name: "ghcr.io/acme/shop-api:2.4.1", size: 200_000_000, tags: ["ghcr.io/acme/shop-api:2.4.1"], anonymous: false, by: "label", keptBy: ["migrate-7f3a"] },
      ],
      inUse: { volumes: 0, images: 0, networks: 0 },
      running: 0,
    };
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byRole("button", "Clean up…") !== null, "the Down page");
    await click(byRole("button", "Clean up…"));
    await waitFor(() => dialogWith("Clean up shop on build-host?")?.textContent?.includes("shop_pgdata") === true, "the preview");
    const dialog = dialogWith("Clean up shop on build-host?")!;
    expect(dialog.textContent).toContain("kept: migrate-7f3a uses it");
    expect(dialog.textContent).toContain("data: lost for good");
    expect(byRole("checkbox", "Remove ghcr.io/acme/shop-api:2.4.1")!.getAttribute("aria-disabled") ?? byRole("checkbox", "Remove ghcr.io/acme/shop-api:2.4.1")!.getAttribute("data-disabled")).not.toBeNull();
    expect(byRole("button", "Remove 3 items")).not.toBeNull();
    expect(await axeViolations(dialog)).toEqual([]);

    // Leave the one-off container out.
    await click(byRole("checkbox", "Remove shop-migrate-run-1"));
    await waitFor(() => byRole("button", "Remove 2 items") !== null, "two items left");
    expect(dialog.textContent).toContain("Frees 1.7 GB");
    await click(byRole("button", "Remove 2 items"));
    await waitFor(() => byText("Removed volume shop_pgdata") !== null, "Clean up's result");
    expect(calls(fake, "docker.compose.cleanupPreview")).toEqual([{ connId, project: "shop" }]);
    expect(calls(fake, "docker.compose.cleanup")).toEqual([{ connId, project: "shop", containers: [], volumes: ["shop_pgdata"], networks: [], images: [`sha256:${"a".repeat(64)}`] }]);
    expect(byText("Removed image postgres:17.2")).not.toBeNull();
    expect(byText("freed 1.7 GB")).not.toBeNull();
  });
});

describe("Compose Up", () => {
  const upDialog = () => dialogWith("Up shop on build-host?");

  test("Up… shows the checks and the exact command with the label values marked, then streams Compose's output; no axe violations", async () => {
    const { fake, connId } = await connected();
    fake.server.upLines = [
      { timeMs: Date.parse("2026-12-10T11:06:09Z"), stream: "stderr", text: " Network shop_default  Created" },
      { timeMs: Date.parse("2026-12-10T11:06:10Z"), stream: "stderr", text: " Container shop-web-1  Started" },
    ];
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Up…"));
    await waitFor(() => upDialog()?.textContent?.includes("compose --project-name") === true, "Up's checks");
    const dialog = upDialog()!;
    expect(calls(fake, "docker.compose.upCheck")).toEqual([{ connId, project: "shop" }]);
    expect(dialog.textContent).toContain("The labels give a valid project name, working dir and files");
    expect(dialog.textContent).toContain("deploy@build-host.lan:22 may run a command");
    expect(dialog.textContent).toContain("Docker Compose 2.32.1 is on build-host");
    expect(dialog.textContent).toContain("The files are on build-host");
    const marked = [...dialog.querySelectorAll("mark[data-from-label]")].map((m) => m.textContent);
    expect(marked).toEqual(["'unix:///var/run/docker.sock'", "'shop'", "'/srv/shop'", "'/srv/shop/compose.yaml'"]);
    expect(await axeViolations(dialog)).toEqual([]);

    await click(byRole("checkbox", "Pull images first"));
    const command = "docker --host 'unix:///var/run/docker.sock' compose --project-name 'shop' --project-directory '/srv/shop' --file '/srv/shop/compose.yaml' up --detach --no-build --pull always";
    await waitFor(() => dialog.querySelector("code")?.textContent === command, "the option in the command");
    await click(byRole("button", "Up shop"));
    await waitFor(() => calls(fake, "docker.compose.up").length === 1, "Up's call");
    expect(calls(fake, "docker.compose.up")).toEqual([{ connId, project: "shop", pull: true, removeOrphans: false, command, streamId: expect.any(String) }]);
    // Exit code 0: the tab shows the project again.
    await waitFor(() => byRole("button", /^Compose/) !== null, "the project again");
  });

  test("while Up runs the output streams; Stop waiting only stops showing it", async () => {
    const { fake, connId } = await connected();
    fake.server.upSummary = null;
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Up…"));
    await waitFor(() => byRole("button", "Up shop")?.hasAttribute("disabled") === false, "Up offered");
    await click(byRole("button", "Up shop"));
    await waitFor(() => fake.server.upPush.length === 1, "the stream");
    fake.server.upPush[0]!([{ timeMs: Date.now(), stream: "stderr", text: " Container shop-db-1  Starting" }]);
    await waitFor(() => byText(" Container shop-db-1  Starting") !== null || document.body.textContent!.includes("Container shop-db-1  Starting"), "the line");
    expect(byText("Up running")).not.toBeNull();
    expect(document.body.textContent).toContain("closing the tab does not stop the command · the audit log records its end");
    await click(byRole("button", "Stop waiting"));
    await waitFor(() => fake.server.upPush.length === 0, "the stream cancelled");
    await waitFor(() => byRole("button", /^Compose/) !== null, "the project again");
  });

  test("a label the server refuses: why, the later checks not checked, and Up off", async () => {
    const { fake, connId } = await connected();
    fake.server.upCheck = { project: "shop", source: "labels", login: "deploy@build-host.lan:22", workingDir: "/srv/shop", configFiles: "/srv/shop/compose.yaml\n/tmp/x.yaml", failed: { check: "values", field: "configFiles", problem: "lineBreak" }, command: [] };
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Up…"));
    await waitFor(() => upDialog()?.textContent?.includes("Up is not offered for shop") === true, "the refusal");
    const dialog = upDialog()!;
    expect(dialog.textContent).toContain("A label holds a line break: config_files of shop is refused");
    expect(dialog.textContent).toContain("/srv/shop/compose.yaml⏎/tmp/x.yaml");
    expect(dialog.textContent).toContain("Nothing was run.");
    expect(dialog.querySelectorAll("[data-state=neutral]")).toHaveLength(3);
    expect(dialog.querySelector("code")).toBeNull();
    expect(byRole("button", "Up shop")!.hasAttribute("disabled")).toBe(true);
    expect(await axeViolations(dialog)).toEqual([]);
  });

  test("the connection's socket path the server refuses: said as the connection's, not a label's", async () => {
    const { fake, connId } = await connected();
    fake.server.upCheck = { project: "shop", source: "labels", login: "deploy@build-host.lan:22", workingDir: "/srv/shop", configFiles: "/srv/shop/compose.yaml", failed: { check: "values", field: "socket", problem: "quote" }, command: [] };
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Up…"));
    await waitFor(() => upDialog()?.textContent?.includes("Up is not offered for shop") === true, "the refusal");
    const dialog = upDialog()!;
    expect(dialog.textContent).toContain("The connection's socket path is refused");
    expect(dialog.textContent).toContain("from the connection, not a label");
    expect(dialog.textContent).toContain("Edit the connection's socket path. Nothing was run.");
    expect(dialog.textContent).not.toContain("A label holds");
    expect(byRole("button", "Up shop")!.hasAttribute("disabled")).toBe(true);
  });

  test.each([
    { frame: "u-noexec", failed: { check: "exec", refused: true }, row: "may not run commands because the SSH server refused the exec request", why: "Up needs a login that may run commands", after: 2 },
    { frame: "u-nocli", failed: { check: "compose", exitCode: 1, said: "docker: 'compose' is not a docker command" }, row: "docker: 'compose' is not a docker command (exit 1)", why: "Up needs the Compose plugin on the host", after: 1 },
    { frame: "u-nofile", failed: { check: "files", file: "/srv/shop/compose.yaml" }, row: "/srv/shop/compose.yaml is not on build-host", why: "its compose files are not on build-host", after: 0 },
  ] as const)("a check that fails on the host ($frame): its row, why, the later checks not checked, and Up off", async ({ failed, row, why, after }) => {
    const { fake, connId } = await connected();
    fake.server.upCheck = { project: "shop", source: "labels", login: "deploy@build-host.lan:22", workingDir: "/srv/shop", configFiles: "/srv/shop/compose.yaml", failed, command: [] };
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Up…"));
    await waitFor(() => upDialog()?.textContent?.includes("Up is not offered for shop") === true, "the refusal");
    const dialog = upDialog()!;
    expect(dialog.textContent).toContain(row);
    expect(dialog.textContent).toContain(why);
    expect(dialog.querySelectorAll("[data-state=neutral]")).toHaveLength(after);
    expect(dialog.querySelector("code")).toBeNull();
    expect(byRole("button", "Up shop")!.hasAttribute("disabled")).toBe(true);
  });

  test("Up failed: the exit code, Compose's last line and Up again…", async () => {
    const { fake, connId } = await connected();
    fake.server.upLines = [{ timeMs: Date.now(), stream: "stderr", text: "Error response from daemon: pull access denied for postgres" }];
    fake.server.upSummary = { end: "exited", exitCode: 1, durationMs: 5200, lines: 1, dropped: 0 };
    render(<ProjectTab {...props(fake, connId)} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await click(byRole("menuitem", "Up…"));
    await waitFor(() => byRole("button", "Up shop")?.hasAttribute("disabled") === false, "Up offered");
    await click(byRole("button", "Up shop"));
    await waitFor(() => byText("Up failed: exited with code 1") !== null, "the failure");
    expect(document.body.textContent).toContain("Compose's last line: Error response from daemon: pull access denied for postgres");
    expect(document.body.textContent).toContain("Exited with code 1 after 5.2 s");
    expect(document.body.textContent).toContain("The SSH command ended. Nothing is running on the host.");
    await click(byRole("button", "Up again…"));
    await waitFor(() => upDialog() !== null, "the dialog again");
  });

  test("a TCP connection has no Up, and says why; an operator sees it off for docker.compose.up", async () => {
    const { fake, connId } = await connected();
    const { docker } = fake.services.client;
    const host = { ...docker.host, info: async (input: { connId: string }) => ({ ...(await docker.host.info(input)), transport: "tcp" as const }) };
    render(<ProjectTab {...props(fake, connId)} client={{ ...fake.services.client, docker: { ...docker, host } } as MightyClient} />);
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    await waitFor(() => byRole("menuitem", "Up…")?.getAttribute("title")?.includes("reached over TCP") === true, "Up off over TCP");
    expect(byRole("menuitem", "Up…")!.getAttribute("title")).toBe("Up runs docker compose on the host through an SSH login. build-host is reached over TCP.");
    await key("Escape");
    cleanup();

    const second = await connected();
    const grant = (perm: string): PermissionGrant => ({ perm, everywhere: false, scope: ["profile:01D"] });
    const me = { user: "human:local:bob", displayName: "Bob", tenant: "default", groups: [], workspaces: [], roles: [{ role: "operator", scope: ["profile:01D"], via: "direct" }], permissions: [grant("docker.read"), grant("docker.write")] } as unknown as Me;
    render(
      <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>
        <ProjectTab {...props(second.fake, second.connId)} />
      </AccessProvider>,
    );
    await waitFor(() => byText("shop-web-1") !== null, "the project's containers");
    await click(byRole("button", /^Compose/));
    const item = byRole("menuitem", "Up…")!;
    expect(item.getAttribute("aria-disabled") ?? item.getAttribute("data-disabled")).not.toBeNull();
    expect(item.getAttribute("title")).toMatch(/docker\.compose\.up/);
  });
});
