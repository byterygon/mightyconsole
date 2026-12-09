// Compose Down, Clean up and remembered projects, TSK-245 (DOC-21 Open questions 115, 116, 118,
// 119; mockup frames c-menu, c-down, c-down-done, c-clean, c-clean-done, r-operator): the head's
// Compose menu, Down's dialog naming what goes and what stays, the result lines and the Down page
// with Clean up… and Forget; Clean up's preview with a tick per item and kept items that cannot be
// ticked; an operator without docker.destroy sees both items off with the reason; the tree's Down
// node. Axe on the dialogs and the Down page.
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
    await waitFor(() => byText("No container of shop on build-host: the project is down or gone.") !== null, "forgotten");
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
    await key("Escape");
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
