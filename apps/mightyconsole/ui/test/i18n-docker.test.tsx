// The Docker tool in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-181). The tests have
// no English fallback, so a missing message throws in the Vietnamese render. The pseudo-language
// render has every message in ⟦ ⟧: letters left outside that are not fixture data or Docker's own
// words are a hard-coded string.
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { ProfileRecord } from "@/profiles/record";
import { dockerTool } from "@/tools/docker";
import { ConnectionForm } from "@/tools/docker/ConnectionForm";
import { ContainerTab } from "@/tools/docker/ContainerTab";
import { ContainersTab } from "@/tools/docker/ContainersTab";
import { formatBytes, spanWords, stateLabel } from "@/tools/docker/format";
import { HostTab } from "@/tools/docker/HostTab";
import { ImageTab } from "@/tools/docker/ImageTab";
import { ImagesTab } from "@/tools/docker/ImagesTab";
import { NetworkTab } from "@/tools/docker/NetworkTab";
import { NetworksTab } from "@/tools/docker/NetworksTab";
import { profile as schema } from "@/tools/docker/profile";
import { ProjectTab } from "@/tools/docker/ProjectTab";
import { VolumeTab } from "@/tools/docker/VolumeTab";
import { VolumesTab } from "@/tools/docker/VolumesTab";
import type { TabProps } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

const record = (): ProfileRecord => ({ id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() });

async function connected() {
  const fake = createFakeServices();
  const profileId = await fake.storeProfile("docker", "build-host", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
  const out = await fake.services.client.docker.connect({ profileId });
  fake.server.dockerInspect["shop_pgdata"] = { Options: { device: "tmpfs" } };
  const props = (kind: string, params: Record<string, unknown> = {}): TabProps => ({
    tab: { id: "t", tool: "docker", profileId: "01D", title: "t", pinned: false, kind, params },
    profile: record(),
    connId: out.connId,
    client: fake.services.client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    go: vi.fn(),
    navigate: vi.fn(),
  });
  return props;
}

type Props = Awaited<ReturnType<typeof connected>>;
const noop = () => {};
const form = (fields: Record<string, unknown>) => <ConnectionForm fields={fields} secrets={{}} storedSecrets={new Set()} errors={{}} onFields={noop} onSecrets={noop} />;
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const container = (view: string) => (p: Props) => <ContainerTab {...p("docker.container", { id: "shop-web-1", view })} />;

/** Opens a dialog from a loaded list, by structure: the buttons' names are translated. */
const remove = {
  containers: async () => {
    await click($("tbody [role=checkbox][aria-label*='shop-web-1']"));
    await click(all("button").find((b) => b.textContent?.includes("…"))!);
  },
  /** The row whose Remove… is on: named, as most rows of the fixtures have it off. */
  row: (name: string) => async () => {
    await click($(`tbody button[aria-haspopup=menu][aria-label*='${name}']`));
    await waitFor(() => all("[role=menuitem]").length > 0, "the row's menu");
    await click(all("[role=menuitem]").at(-1)!);
  },
};

/** Each screen, what shows once its data is in, and what to do then. */
const SCREENS: [string, (p: Props) => ReactNode, string, (() => Promise<unknown>)?][] = [
  ["Containers", (p) => <ContainersTab {...p("docker.containers")} />, "tbody tr"],
  ["the remove containers dialog", (p) => <ContainersTab {...p("docker.containers")} />, "tbody tr", remove.containers],
  ["a container's Overview", container("overview"), "[role=tablist]"],
  ["a container's Logs", container("logs"), '[data-slot="log-viewer"]'],
  ["a container's Stats", container("stats"), "[role=tablist]"],
  ["a container's Terminal", container("terminal"), '[data-slot="terminal"]'],
  ["a container's Files", container("files"), "table tbody tr"],
  ["a container's Inspect", container("inspect"), '[data-slot="json-viewer-tree"]'],
  ["a project's logs", (p) => <ProjectTab {...p("docker.project", { project: "shop", view: "logs" })} />, '[data-slot="log-viewer"]'],
  ["Images", (p) => <ImagesTab {...p("docker.images")} />, "tbody tr"],
  ["the remove image dialog", (p) => <ImagesTab {...p("docker.images")} />, "tbody tr", remove.row("alpine")],
  ["Volumes", (p) => <VolumesTab {...p("docker.volumes")} />, "tbody tr"],
  ["the remove volume dialog", (p) => <VolumesTab {...p("docker.volumes")} />, "tbody tr", remove.row("old-cache")],
  ["Networks", (p) => <NetworksTab {...p("docker.networks")} />, "tbody tr"],
  ["the remove network dialog", (p) => <NetworksTab {...p("docker.networks")} />, "tbody tr", remove.row("batch")],
  ["an image", (p) => <ImageTab {...p("docker.image", { id: "alpine:3.21" })} />, "dl"],
  ["an image without a tag", (p) => <ImageTab {...p("docker.image", { id: `sha256:${"d4".padEnd(64, "0")}` })} />, "dl"],
  ["an image that is gone", (p) => <ImageTab {...p("docker.image", { id: "gone" })} />, "[data-slot=button]"],
  ["a volume", (p) => <VolumeTab {...p("docker.volume", { id: "shop_pgdata" })} />, "dl"],
  ["a volume that is gone", (p) => <VolumeTab {...p("docker.volume", { id: "gone" })} />, "[data-slot=button]"],
  ["a network", (p) => <NetworkTab {...p("docker.network", { id: "shop_default" })} />, "dl"],
  ["a network that is gone", (p) => <NetworkTab {...p("docker.network", { id: "gone" })} tab={{ ...p("docker.network", { id: "gone" }).tab, title: "gone" }} />, "[data-slot=button]"],
  ["Host", (p) => <HostTab {...p("docker.host")} />, "dl"],
  ["Host, disk usage", (p) => <HostTab {...p("docker.host", { view: "disk-usage" })} />, "table tbody tr"],
  ["Host, events", (p) => <HostTab {...p("docker.host", { view: "events" })} />, "[data-slot=empty-state]"],
  ["the socket form", () => form(schema.defaults().fields), "input"],
  ["the TLS form", () => form({ transport: "tcp", host: "docker.lan", tls: { enabled: true } }), "textarea"],
  ["the unencrypted form", () => form({ transport: "tcp", host: "docker.lan", tls: { enabled: false } }), "[role=checkbox]"],
];

async function show([, screen, ready, then]: (typeof SCREENS)[number]) {
  const p = await connected();
  render(screen(p));
  await waitFor(() => $(ready) !== null, ready);
  await settle();
  if (then) {
    await then();
    await waitFor(() => $("[role=alertdialog]") !== null, "the dialog");
  }
}

/** The fixtures' names and values, Docker's own words, units and examples in empty fields. */
const DOCKER_DATA: string[] = [
  // The fixtures' names, ids, images, paths, environment, commands and processes.
  "build-host", "shop", "shop-web-1", "shop-worker-1", "shop-api", "shop-api-1", "shop-db-1", "shop_default", "shop_media", "shop_pgdata", "shopweb10000", "web", "worker", "tty", "stopped", "busybox", "alpine", "acme", "ghcr.io", "registry.lan", "tools", "latest", "migrate-7f3a", "nightly-backup", "backup-cache", "old-cache", "batch", "batch-id", "a7db", "device", "gone", "bridge-id", "host-id", "none-id", "shop_default-id", "srv", "app", "bin", "usr", "etc", "var", "lib", "run", "data", "media", "big", "local", "localhost", "LOG_LEVEL", "STRIPE_API_KEY", "sh", "bash", "c", "hi", "ok", "sleep", "wget", "qO-", "gunicorn", "python", "shop.wsgi", "volumes", "docker", "docker.sock",
  "a10000000000", "b20000000000", "c30000000000", "d40000000000", "a100000000000000000000000000000000000000000000000000000000000000", "b200000000000000000000000000000000000000000000000000000000000000", "c300000000000000000000000000000000000000000000000000000000000000", "d400000000000000000000000000000000000000000000000000000000000000", "sha256", "SHA256", "q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E",
  // The host's facts.
  "Docker", "Debian", "GNU", "Linux", "bookworm", "amd64", "x86_64", "apparmor", "seccomp", "systemd", "containerd", "json-file", "v2", "ED25519",
  // Docker's own words: status lines, states, health, drivers, restart policy, mount kinds, streams.
  "Up", "Exited", "Restarting", "running", "exited", "healthy", "ago", "hours", "seconds", "unless-stopped", "volume", "rw", "tcp", "bridge", "host", "none", "null", "stdout", "stderr", "drwxr-xr-x",
  // Units, Intl's English words and zone in a pseudo (en) date, TCP, the default command and examples in empty fields.
  "B", "MB", "GB", "GiB", "Nov", "last", "mo", "yr", "GMT", "UTC", "TCP", "command", "exec", "dev", "v", "BEGIN", "CERTIFICATE-----", "docker.example.internal",
];

describe("Docker in Vietnamese", () => {
  test.each(SCREENS)("%s renders with every message, and passes axe", async (...screen) => {
    await useLanguage("vi");
    await show(screen);
    expect(document.documentElement.lang).toBe("vi");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("the tree, the tab titles and the formats follow the language", async () => {
    await useLanguage("vi");
    expect(dockerTool.tabKinds["docker.volumes"]!.title({})).toBe("Volume");
    expect(dockerTool.sidebarTree({ profile: record(), connId: "none" }).map((n) => n.label)).toEqual(["Số liệu", "Container", "Image", "Volume", "Network", "Host"]);
    expect(stateLabel("running")).toBe("Đang chạy");
    expect(spanWords(7_200_000)).toBe("2 giờ");
    expect(formatBytes(1500)).toBe("1,5 kB");
    expect(schema.validate({ ...record(), fields: { transport: "tcp", host: "" } })["host"]).toBe("Nhập tên host hoặc địa chỉ của Engine.");
  });
});

describe("Docker in the pseudo-language", () => {
  test.each(SCREENS)("%s has no text outside a message", async (...screen) => {
    await useLanguage("pseudo");
    await show(screen);
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...DOCKER_DATA])).toEqual([]);
  });
});
