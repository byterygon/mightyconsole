// The Docker tool's containers, TSK-81 batch 2b (Mightyconsole spec §10.4 to §10.6, mockup frames
// docker-containers, docker-remove, docker-overview, docker-logs): the helpers (state tones, ports,
// filters, grouping by Compose project, the events that change rows, resuming logs), the
// Containers tab against the fake host (groups, chips, selection, a refused start that stays
// selected, Remove's options, a project's restart asked once, an event that reloads the list), and
// a container's Overview (environment hidden until shown), Logs (stderr apart, followed lines) and
// Inspect. Axe on each screen.
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { describeError } from "@/app/messages";
import type { MightyClient } from "@/app/client";
import { NoticeContext, type Notice } from "@/app/page";
import type { ContainerOverview, ContainerRow } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { ContainerTab, limitsText, runningFor } from "@/tools/docker/ContainerTab";
import { ContainersTab } from "@/tools/docker/ContainersTab";
import { hideSecrets, type DockerLogLine, changesRows, commandLine, formatBytes, formatMiB, formatPort, formatPorts, formatRate, toBase64, withRates, groupByProject, imageLabel, isProblem, matchesFilter, matchesSearch, parseLines, stateTone } from "@/tools/docker/format";
import { containersTree, dockerTool } from "@/tools/docker";
import { newerThan, pickStream } from "@/tools/docker/LogsPanel";
import { cpuBase, formatPercent } from "@/tools/docker/StatsPanel";
import { splitCommand } from "@/tools/docker/TerminalPanel";
// The stand-in every `@xterm/*` import resolves to in tests (vite.config.ts): the same module, so
// it records each Terminal the component makes.
import * as xterm from "../../../../packages/ui/test/fakes/xterm";
import { profile as schema } from "@/tools/docker/profile";
import { treeContainersOf } from "@/tools/docker/tree-data";
import type { TabProps, TabView } from "@/tools/types";
import { createFakeServices, fakeContainer, fakeContainers, fakeInspect } from "./support/fake-services";
import { act, axeViolations, byRole, byText, cleanup, click, key, render, settle, type, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

type Fake = ReturnType<typeof createFakeServices>;

async function connected(): Promise<{ fake: Fake; connId: string }> {
  const fake = createFakeServices();
  const profileId = await fake.storeProfile("docker", "build-host", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
  const out = await fake.services.client.docker.connect({ profileId });
  return { fake, connId: out.connId };
}

function props(fake: Fake, connId: string, tab: Partial<TabView> & { kind: string; params: Record<string, unknown> }) {
  const profile: ProfileRecord = { id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() };
  const openTab = vi.fn();
  const go = vi.fn();
  const navigate = vi.fn();
  const p: TabProps = { tab: { id: "t", tool: "docker", profileId: "01D", title: "t", pinned: false, ...tab }, profile, connId, client: fake.services.client as MightyClient, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab, go, navigate };
  return { p, openTab, go, navigate };
}

function withNotices(ui: React.ReactNode, notices: Notice[]) {
  return <NoticeContext.Provider value={(n) => notices.push(n)}>{ui}</NoticeContext.Provider>;
}

const calls = (fake: Fake, procedure: string) => fake.server.calls.filter((c) => c.procedure === procedure).map((c) => c.input as Record<string, unknown>);
const rowOf = (name: string) => Array.from(document.querySelectorAll<HTMLElement>("table[aria-label='Containers'] tbody tr")).find((r) => r.querySelector("button")?.textContent === name) ?? null;
const checkboxOf = (label: string) => document.querySelector<HTMLElement>(`[role=checkbox][aria-label="${label}"]`);

describe("helpers", () => {
  test("hideSecrets hides environment values and driver options, wherever Docker puts them, and keeps the rest", () => {
    const at = "••••••••••••";
    const own = { Name: "x", Labels: { Options: "kept", Env: "kept" }, Options: null, Env: null };
    expect(hideSecrets(own)).toBe(own);
    expect(
      hideSecrets({
        Config: { Env: ["A=1=2", "EMPTY=", "BARE"], Cmd: ["run"] },
        Options: { o: "password=x" },
        IPAM: { Options: {}, Config: [{ Subnet: "172.18.0.0/16" }] },
        HostConfig: { LogConfig: { Type: "splunk", Config: { "splunk-token": "x" } }, Mounts: [{ Type: "volume", VolumeOptions: { DriverConfig: { Name: "local", Options: { o: "x" } } } }] },
        NetworkSettings: { Networks: { n: { DriverOpts: { k: "x" }, Gateway: "172.18.0.1" }, Options: { Gateway: "172.19.0.1" } } },
        ContainerConfig: { Cmd: ["|1", "TOKEN=x"], User: "node" },
        OnBuild: ["ENV T=x U=y", "ENV T x", "ARG T=x", "ARG T", "RUN a=b"],
        ClusterVolume: { Info: { VolumeContext: { k: "x" } }, PublishStatus: [{ PublishContext: { k: "x" } }] },
      }),
    ).toEqual({
      Config: { Env: [`A=${at}`, `EMPTY=${at}`, "BARE"], Cmd: ["run"] },
      Options: { o: at },
      IPAM: { Options: {}, Config: [{ Subnet: "172.18.0.0/16" }] },
      HostConfig: { LogConfig: { Type: "splunk", Config: { "splunk-token": at } }, Mounts: [{ Type: "volume", VolumeOptions: { DriverConfig: { Name: "local", Options: { o: at } } } }] },
      NetworkSettings: { Networks: { n: { DriverOpts: { k: at }, Gateway: "172.18.0.1" }, Options: { Gateway: "172.19.0.1" } } },
      ContainerConfig: { Cmd: [at, at], User: "node" },
      OnBuild: [`ENV T=${at}`, `ENV T ${at}`, `ARG T=${at}`, "ARG T", "RUN a=b"],
      ClusterVolume: { Info: { VolumeContext: { k: at } }, PublishStatus: [{ PublishContext: { k: at } }] },
    });
  });

  test("states, ports and filters read as the mockup's", () => {
    expect(stateTone({ state: "running" })).toBe("success");
    expect(stateTone({ state: "running", health: "unhealthy" })).toBe("danger");
    expect(stateTone({ state: "exited", exitCode: 0 })).toBe("neutral");
    expect(stateTone({ state: "exited", exitCode: 137 })).toBe("danger");
    expect(stateTone({ state: "restarting" })).toBe("warning");
    expect(formatPort({ privatePort: 80, protocol: "tcp", ip: "127.0.0.1", publicPort: 8080 })).toBe("127.0.0.1:8080→80/tcp");
    expect(formatPort({ privatePort: 8000, protocol: "tcp" })).toBe("8000/tcp");
    expect(formatPort({ privatePort: 53, protocol: "udp", ip: "::1", publicPort: 53 })).toBe("[::1]:53→53/udp");
    expect(
      formatPorts([
        { privatePort: 80, protocol: "tcp", ip: "0.0.0.0", publicPort: 8080 },
        { privatePort: 80, protocol: "tcp", ip: "::", publicPort: 8080 },
      ]),
    ).toBe("8080→80/tcp");
    const rows = fakeContainers();
    expect(rows.filter(isProblem).map((r) => r.name)).toEqual(["shop-worker-1", "stopped"]);
    expect(rows.filter((r) => matchesFilter(r, "stopped")).map((r) => r.name)).toEqual(["stopped"]);
    expect(rows.filter((r) => matchesSearch(r, "service=web")).map((r) => r.name)).toEqual(["shop-web-1"]);
    expect(rows.filter((r) => matchesSearch(r, "BUSYBOX")).length).toBe(4);
    expect(commandLine(["sh", "-c", "echo hi; sleep 1"])).toBe("sh -c 'echo hi; sleep 1'");
    expect(imageLabel("busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec")).toBe("busybox:1.37");
    expect(imageLabel("ghcr.io/acme/shop-api:2.4.1")).toBe("ghcr.io/acme/shop-api:2.4.1");
  });

  test("projects first by name with their working dir, running first, the others last", () => {
    const rows = [fakeContainer("z-loose"), ...fakeContainers(), fakeContainer("a-proj", { project: "alpha", service: "a" })];
    const groups = groupByProject(rows);
    expect(groups.map((g) => g.project)).toEqual(["alpha", "shop", null]);
    expect(groups[1]!.workingDir).toBe("/srv/shop");
    expect(groups[1]!.rows.map((r) => r.name)).toEqual(["shop-web-1", "shop-worker-1"]);
    expect(groups[2]!.rows.map((r) => r.name)).toEqual(["tty", "z-loose", "stopped"]);
    const tree = containersTree("p", fakeContainers());
    expect(tree.map((n) => n.label)).toEqual(["shop", "tty", "stopped"]);
    expect(tree[0]!.children!.map((n) => n.label)).toEqual(["web", "worker"]);
    expect(tree[0]!.children![0]!.open).toEqual({ kind: "docker.container", params: { id: "shop-web-1", view: "overview" }, title: "shop-web-1" });
  });

  test("events that change a row; jsonl chunks; resuming logs skips what was shown", () => {
    const event = (action: string, kind = "container") => ({ kind, action, id: "x", attributes: {}, timeMs: 0 });
    expect(changesRows(event("health_status: unhealthy"))).toBe(true);
    expect(changesRows(event("die"))).toBe(true);
    expect(changesRows(event("exec_start: sh"))).toBe(false);
    expect(changesRows(event("create", "volume"))).toBe(false);
    const bytes = new TextEncoder().encode('{"ts":"a","stream":"stdout","text":"1"}\n{"ts":"b","stream":"stderr","text":"2"}\n');
    const lines = parseLines<DockerLogLine>(bytes);
    expect(lines.map((l) => l.text)).toEqual(["1", "2"]);
    expect(pickStream(lines, "stderr").map((l) => l.text)).toEqual(["2"]);
    const again: DockerLogLine[] = [
      { ts: "2026-11-20T08:00:01Z", stream: "stdout", text: "seen 1" },
      { ts: "2026-11-20T08:00:02Z", stream: "stdout", text: "seen 2" },
      { ts: "2026-11-20T08:00:02Z", stream: "stdout", text: "new at the same time" },
      { ts: "2026-11-20T08:00:03Z", stream: "stdout", text: "new" },
    ];
    expect(newerThan(again, "2026-11-20T08:00:02Z", 1).map((l) => l.text)).toEqual(["new at the same time", "new"]);
  });

  test("the subtitle's run time and the limits", () => {
    const o = fakeInspect(fakeContainers()[0]!).overview;
    expect(runningFor(o, Date.parse("2026-11-20T10:00:01Z"))).toBe("up 3 hours");
    const stopped = fakeInspect(fakeContainers()[2]!).overview;
    expect(runningFor(stopped, Date.parse("2026-11-20T07:01:02Z"))).toBe("exited (3) 1 minute ago");
    expect(limitsText({ ...o, cpus: 2, memoryLimit: 1024 ** 3 })).toBe("2 CPUs · 1 GiB");
    expect(limitsText({ ...o, memoryLimit: 256 * 1024 ** 2 })).toBe("256 MiB");
    expect(limitsText(o)).toBe("none");
  });

  test("routes and tab titles: /containers/<name>/<view>", () => {
    const kind = dockerTool.tabKinds["docker.container"]!;
    expect(kind.href!({ id: "shop-web-1", view: "logs" })).toEqual({ path: "containers/shop-web-1/logs" });
    expect(kind.href!({ id: "shop-web-1" })).toEqual({ path: "containers/shop-web-1/overview" });
    expect(kind.title({ id: "shop-web-1" })).toBe("shop-web-1");
    expect(dockerTool.tabKinds["docker.containers"]!.href!({})).toEqual({ path: "containers" });
  });
});

describe("Containers", () => {
  test("sorting stays inside each Compose group and is kept in the tab (TSK-218)", async () => {
    const { fake, connId } = await connected();
    const { p, navigate } = props(fake, connId, { kind: "docker.containers", params: {} });
    await render(<ContainersTab {...p} />);
    await waitFor(() => rowOf("shop-web-1") !== null, "rows");
    /** The container names under each group's row, as shown. */
    const groups = () => {
      const out: string[][] = [];
      for (const tr of document.querySelectorAll("table[aria-label='Containers'] tbody tr")) {
        if (tr.querySelector("[aria-label^=Hide]")) out.push([]);
        else out.at(-1)!.push(tr.querySelector("td:nth-child(2) button")!.textContent!);
      }
      return out;
    };
    const before = groups();
    await click(byRole("button", "Name"));
    await click(byRole("button", "Name"));
    expect(groups()).toEqual(before.map((g) => [...g].sort((a, b) => b.localeCompare(a, "en", { numeric: true }))));
    expect(groups()).not.toEqual(before);
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({ params: { sort: { containers: { column: "name", direction: "descending" } } } }), { replace: true });
    expect(await axeViolations()).toEqual([]);
  });

  test("grouped by project, filtered by chips and text; the tree gets the list; no axe violations", async () => {
    const { fake, connId } = await connected();
    const { p } = props(fake, connId, { kind: "docker.containers", params: {} });
    const { container } = render(<ContainersTab {...p} />);
    await waitFor(() => rowOf("shop-web-1") !== null, "the containers");
    expect(byText("shop")).not.toBeNull();
    expect(byText(/2 containers · 1 running · 1 restarting/)).not.toBeNull();
    expect(byText("/srv/shop")).not.toBeNull();
    expect(byText("No project")).not.toBeNull();
    expect(rowOf("shop-web-1")!.textContent).toContain("127.0.0.1:18080→8080/tcp");
    expect(treeContainersOf(connId)?.length).toBe(4);
    await waitFor(() => calls(fake, "docker.events").length === 1, "the events stream");
    expect(calls(fake, "docker.events")[0]).toMatchObject({ connId, types: ["container"] });
    expect(await axeViolations(container)).toEqual([]);

    await click(byRole("button", /^Problems/));
    expect(rowOf("shop-web-1")).toBeNull();
    expect(rowOf("stopped")).not.toBeNull();
    expect(rowOf("shop-worker-1")).not.toBeNull();
    await click(byRole("button", /^All/));
    const search = container.querySelector<HTMLInputElement>("input[aria-label='Filter containers']")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "tty");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(rowOf("tty")).not.toBeNull();
    expect(rowOf("shop-web-1")).toBeNull();
  });

  test("Start on the selection; a refused one stays selected with its reason; an event reloads", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerRefuse.set(fakeContainers()[3]!.id, "cannot start: the image is gone");
    const notices: Notice[] = [];
    const { p } = props(fake, connId, { kind: "docker.containers", params: {} });
    render(withNotices(<ContainersTab {...p} />, notices));
    await waitFor(() => rowOf("stopped") !== null, "the containers");
    await click(checkboxOf("Select stopped"));
    await click(checkboxOf("Select tty"));
    expect(byText("2 selected")).not.toBeNull();
    // tty runs: Start acts on the stopped one only; Stop is on for tty.
    await click(byRole("button", "Start"));
    await waitFor(() => calls(fake, "docker.containers.start").length === 1, "the start");
    expect(calls(fake, "docker.containers.start")[0]).toMatchObject({ ids: [fakeContainers()[2]!.id] });
    await waitFor(() => notices.length === 1, "the notice");
    expect(notices[0]!.title).toBe("Started 1 container");

    await click(checkboxOf("Select tty"));
    await click(byRole("button", "Restart"));
    await waitFor(() => byText("Unable to restart tty") !== null, "the refusal on the page");
    expect(document.querySelector("[role=alert]")!.textContent).toContain("cannot start: the image is gone");
    expect(notices).toHaveLength(1);
    expect(checkboxOf("Select tty")!.getAttribute("aria-checked")).toBe("true");

    const lists = calls(fake, "docker.containers.list").length;
    await act(async () => {
      for (const push of fake.server.dockerPush.events) push([{ kind: "container", action: "die", id: "x", name: "tty", attributes: {}, timeMs: Date.now() }]);
    });
    await waitFor(() => calls(fake, "docker.containers.list").length > lists, "the reload after the event");
    await waitFor(() => byText(/^Last event/) !== null && byText(/\(tty die\)$/) !== null, "the footer's last event");
  });

  test("Remove asks with the options; a project's restart asks once", async () => {
    const { fake, connId } = await connected();
    const notices: Notice[] = [];
    const { p } = props(fake, connId, { kind: "docker.containers", params: {} });
    render(withNotices(<ContainersTab {...p} />, notices));
    await waitFor(() => rowOf("stopped") !== null, "the containers");
    await click(checkboxOf("Select stopped"));
    await click(byRole("button", "Remove…"));
    await waitFor(() => byRole("alertdialog") !== null, "the remove dialog");
    expect(byText(/Named volumes stay/)).not.toBeNull();
    expect(byText(/none are running/)).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
    await click(byRole("button", "Remove 1 container"));
    await waitFor(() => calls(fake, "docker.containers.remove").length === 1, "the remove");
    expect(calls(fake, "docker.containers.remove")[0]).toMatchObject({ force: false, volumes: true });
    await waitFor(() => rowOf("stopped") === null, "the row gone");
    expect(notices.at(-1)!.title).toBe("Removed 1 container");

    await click(byRole("button", "Actions for project shop"));
    await click(byRole("menuitem", /Restart all/));
    await waitFor(() => byText("Restart the project shop?") !== null, "the project confirmation");
    expect(calls(fake, "docker.containers.restart")).toHaveLength(0);
    await click(byRole("button", "Restart 2 containers"));
    await waitFor(() => calls(fake, "docker.containers.restart").length === 1, "one restart call");
    expect((calls(fake, "docker.containers.restart")[0]!["ids"] as string[]).length).toBe(2);
  });
});

const off = (el: HTMLElement | null) => el!.hasAttribute("disabled") || el!.getAttribute("aria-disabled") === "true";

describe("the project row, failures and Remove (TSK-370)", () => {
  async function open() {
    const { fake, connId } = await connected();
    const notices: Notice[] = [];
    const { p } = props(fake, connId, { kind: "docker.containers", params: {} });
    render(withNotices(<ContainersTab {...p} />, notices));
    await waitFor(() => rowOf("stopped") !== null, "the containers");
    return { fake, notices };
  }
  const id = (name: string) => fakeContainers().find((c) => c.name === name)!.id;

  test("the tick box is in the first cell and the menu stays at the window's end; Down and Clean up are apart, in danger", async () => {
    await open();
    const box = checkboxOf("Select the containers of shop")!;
    const row = box.closest("tr")!;
    expect(box.closest("td")).toBe(row.cells[0]);
    const last = row.cells[row.cells.length - 1]!;
    expect(last.classList.contains("sticky")).toBe(true);
    expect(Array.from(row.cells).reduce((n, c) => n + c.colSpan, 0)).toBe(6);
    await click(byRole("button", "Actions for project shop", last));
    const items = Array.from(document.querySelectorAll("[role=menu] [role=menuitem], [role=menu] [role=separator]"));
    expect(items.map((i) => (i.getAttribute("role") === "separator" ? "-" : i.textContent!.trim()))).toEqual(["Start all", "Stop all…", "Restart all…", "Up…", "-", "Down…", "Clean up…"]);
    expect(items.filter((i) => i.hasAttribute("data-danger")).map((i) => i.textContent!.trim())).toEqual(["Down…", "Clean up…"]);
  });

  test("a partly failed action names each container and its reason; Dismiss and the next try clear it", async () => {
    const { fake, notices } = await open();
    fake.server.dockerRefuse.set(id("tty"), "cannot stop tty: denied");
    fake.server.dockerRefuse.set(id("shop-web-1"), "cannot stop web: timeout");
    await click(checkboxOf("Select every container shown"));
    await click(byRole("button", "Restart"));
    await waitFor(() => byText("Restarted 2 containers, 2 failed") !== null, "the result");
    expect(Array.from(document.querySelectorAll("[role=alert] li")).map((li) => li.textContent).sort()).toEqual(["shop-web-1: cannot stop web: timeout", "tty: cannot stop tty: denied"]);
    expect(notices).toHaveLength(0);
    expect(byText("2 selected")).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
    await click(byRole("button", "Dismiss", document.querySelector("[role=alert]")!));
    expect(document.querySelector("[role=alert]")).toBeNull();

    await click(byRole("button", "Restart"));
    await waitFor(() => byText("Unable to restart 2 containers") !== null, "both failed");
    fake.server.dockerRefuse.clear();
    await click(byRole("button", "Restart"));
    await waitFor(() => notices.length === 1, "the success toast");
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  test("a call that fails says so on the page, not in a toast", async () => {
    const { fake, notices } = await open();
    fake.server.dockerProfiles.clear();
    await click(checkboxOf("Select tty"));
    await click(byRole("button", "Restart"));
    await waitFor(() => byText("Unable to restart tty") !== null, "the failure");
    expect(byText(/this connection is closed/)).not.toBeNull();
    expect(notices).toHaveLength(0);
  });

  test("Remove: Cancel has the focus, a running one needs Force, a failure stays in the dialog with what is left", async () => {
    const { fake, notices } = await open();
    await click(checkboxOf("Select tty"));
    await click(byRole("button", "Remove…"));
    await waitFor(() => document.activeElement === byRole("button", "Cancel"), "the focus on Cancel");
    expect(off(byRole("button", "Remove 1 container"))).toBe(true);
    expect(byText("Docker refuses to remove a running container without Force.")).not.toBeNull();
    await click(byRole("button", "Cancel"));
    await waitFor(() => byRole("alertdialog") === null, "the dialog closed");

    // With a stopped one too, the running one is refused and the other goes.
    await click(checkboxOf("Select stopped"));
    await click(byRole("button", "Remove…"));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    expect(byText(/The others are removed\./)).not.toBeNull();
    fake.server.dockerRefuse.set(id("tty"), "container is running");
    await click(byRole("button", "Remove 2 containers"));
    await waitFor(() => byText("Removed 1 container, 1 failed", byRole("alertdialog")!) !== null, "the result in the dialog");
    expect(byText("Remove tty?")).not.toBeNull();
    expect(off(byRole("button", "Remove 1 container"))).toBe(true);
    expect(notices).toHaveLength(0);
    fake.server.dockerRefuse.clear();
    await click(byRole("checkbox", /Force/));
    await click(byRole("button", "Remove 1 container"));
    await waitFor(() => byRole("alertdialog") === null, "the dialog closed");
    expect(calls(fake, "docker.containers.remove").at(-1)).toMatchObject({ ids: [id("tty")], force: true });
    expect(notices.map((n) => n.title)).toEqual(["Removed 1 container"]);
  });

  test("Created is relative, with the year and the zone in its text; a cut name has the whole one in a tooltip", async () => {
    const wide = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(100);
    try {
      await open();
      const time = rowOf("tty")!.querySelector("time")!;
      expect(time.getAttribute("datetime")).toBe(new Date(fakeContainers().find((c) => c.name === "tty")!.created * 1000).toISOString());
      expect(time.textContent).toMatch(/20\d\d.*(UTC|GMT|[A-Z]{3,4})/);
      expect(time.tabIndex).toBe(0);
      await act(async () => rowOf("tty")!.querySelector<HTMLElement>("button")!.focus());
      await waitFor(() => document.querySelector("[data-slot=tooltip-content]")?.textContent === "tty", "the whole name on focus", 3000);
      const image = Array.from(rowOf("tty")!.querySelectorAll<HTMLElement>("span[tabindex='0']")).find((e) => e.textContent!.includes("busybox"));
      await act(async () => image!.focus());
      await waitFor(() => document.querySelector("[data-slot=tooltip-content]")?.textContent?.includes("busybox") === true, "the whole image on focus", 3000);
    } finally {
      wide.mockRestore();
    }
  });
});

describe("a container's Overview (mockup docker-guidelines o-list to o-stale)", () => {
  async function open(name: string, change: (o: ContainerOverview) => ContainerOverview = (o) => o) {
    const { fake, connId } = await connected();
    const containers = fake.services.client.docker.containers;
    const read = containers.inspect.bind(containers);
    const inspect = vi.spyOn(containers, "inspect").mockImplementation(async (input) => {
      const out = await read(input);
      return { ...out, overview: change(out.overview) };
    });
    const { p } = props(fake, connId, { kind: "docker.container", params: { id: name, view: "overview" }, title: name });
    let actions: { refresh?: () => void } = {};
    const { container } = render(<ContainerTab {...p} useTabActions={(a) => void (actions = a)} />);
    return { fake, inspect, read, container, refresh: () => act(async () => actions.refresh!()) };
  }
  const shown = () => waitFor(() => byRole("tablist") !== null, "the container");
  const failure = () => new RpcError("Unavailable", "Docker did not answer within 30 s", { details: { kind: "Connect", system: "docker", message: "Docker did not answer within 30 s", retryable: true } });

  test("the health is in the header only, the run time first in the subtitle, Terminal only a tab", async () => {
    const { container } = await open("shop-web-1");
    await shown();
    const header = document.querySelector("header")!;
    expect(byText("healthy", header)).not.toBeNull();
    expect(Array.from(document.querySelectorAll("dt")).map((d) => d.textContent)).not.toContain("Health");
    expect(document.querySelector("aside")!.textContent).toContain("Health checkevery 10 s");
    expect(header.textContent).toMatch(/up \d+ [a-z]+ · build-host/);
    expect(byText("Terminal", header)).toBeNull();
    expect(byRole("tab", "Terminal")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  test("an image's digest, which the header leaves out, is in the subtitle's tooltip", async () => {
    const image = `busybox:1.37@sha256:${"ab".padEnd(64, "0")}`;
    await open("stopped", (o) => ({ ...o, image }));
    await shown();
    expect(document.querySelector("header")!.textContent).not.toContain("sha256");
    await act(async () => byText("busybox:1.37", document.querySelector("header")!)!.focus());
    await waitFor(() => document.querySelector("[data-slot=tooltip-content]")?.textContent?.includes(image) === true, "the whole name");
  });

  test("the health is in the person's language", async () => {
    await useLanguage("vi");
    try {
      await open("shop-web-1");
      await shown();
      expect(byText("khoẻ", document.querySelector("header")!)).not.toBeNull();
      expect(byText("healthy", document.querySelector("header")!)).toBeNull();
    } finally {
      await useLanguage("en");
    }
  });

  test("out of memory and Docker's error are both said; no environment has no count", async () => {
    await open("stopped", (o) => ({ ...o, oomKilled: true, error: "OCI runtime create failed", env: [] }));
    await shown();
    expect(document.body.textContent).toContain("Killed for running out of memory. OCI runtime create failed");
    expect(byText("No environment variables.")).not.toBeNull();
    expect(document.body.textContent).not.toContain("0 variables");
  });

  test("a failed first read says so, and Retry reads it", async () => {
    const { inspect, read } = await open("shop-web-1", () => {
      throw failure();
    });
    await waitFor(() => byText("Unable to read the container shop-web-1") !== null, "the failure");
    expect(byRole("tablist")).toBeNull();
    inspect.mockImplementation(read);
    await click(byRole("button", "Retry"));
    await shown();
    expect(byRole("alert")).toBeNull();
  });

  test("a failed refresh keeps what was read", async () => {
    const { inspect, refresh } = await open("shop-web-1");
    await shown();
    inspect.mockRejectedValue(failure());
    await refresh();
    await waitFor(() => byText(/Unable to update/) !== null, "the failed refresh");
    expect(byText("Environment")).not.toBeNull();
  });

  test("one read at a time: what is asked during a read is one more read after it", async () => {
    const { inspect, read, refresh } = await open("shop-web-1");
    await shown();
    const answers: (() => void)[] = [];
    inspect.mockClear().mockImplementation(async (input) => {
      const out = await read(input);
      await new Promise<void>((r) => answers.push(r));
      return out;
    });
    await refresh();
    await refresh();
    await refresh();
    expect(inspect).toHaveBeenCalledTimes(1);
    await waitFor(() => answers.length === 1, "the read");
    await act(async () => answers[0]!());
    await waitFor(() => answers.length === 2, "the one after");
    await act(async () => answers[1]!());
    await settle();
    expect(inspect).toHaveBeenCalledTimes(2);
  });
});

describe("a container that goes (TSK-370)", () => {
  async function open(name: string) {
    const { fake, connId } = await connected();
    const notices: Notice[] = [];
    const { p, go } = props(fake, connId, { kind: "docker.container", params: { id: name, view: "overview" }, title: name });
    render(withNotices(<ContainerTab {...p} />, notices));
    await waitFor(() => byRole("tablist") !== null, "the container");
    return { fake, notices, go, connId };
  }
  const expectGone = async (name: string) => {
    await waitFor(() => byText(`${name} no longer exists`) !== null, "the gone state");
    for (const label of ["Start", "Stop", "Restart", "More actions"]) expect(byRole("button", label)).toBeNull();
    expect(byRole("tablist")).toBeNull();
    expect(byRole("button", "Refresh")).toBeNull();
    expect(await axeViolations()).toEqual([]);
  };
  const push = (fake: Fake, action: string, name: string) =>
    act(async () => {
      for (const p of fake.server.dockerPush.events) p([{ kind: "container", action, id: "x", name, attributes: {}, timeMs: Date.now() }]);
    });

  test("removed from this page: the way back to Containers", async () => {
    const { notices, go } = await open("stopped");
    await click(byRole("button", "More actions"));
    expect(byRole("menuitem", /^Remove/)!.hasAttribute("data-danger")).toBe(true);
    // The menu takes focus a moment after it shows; before that it would take it from the dialog.
    await waitFor(() => document.activeElement?.closest("[role=menu]") !== null, "the focus in the menu");
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => document.activeElement === byRole("button", "Cancel"), "the focus on Cancel");
    await click(byRole("button", "Remove container"));
    await expectGone("stopped");
    expect(notices.map((n) => n.title)).toEqual(["Removed stopped"]);
    await waitFor(() => document.activeElement === byRole("button", "Back to Containers"), "the focus on the way back");
    await click(byRole("button", "Back to Containers"));
    expect(go).toHaveBeenCalledWith(expect.objectContaining({ kind: "docker.containers" }), expect.anything());
  });

  test("removed elsewhere while open, and back when it is made again", async () => {
    const { fake } = await open("tty");
    const rows = fake.server.dockerContainers;
    fake.server.dockerContainers = rows.filter((r) => r.name !== "tty");
    await push(fake, "destroy", "tty");
    await expectGone("tty");
    fake.server.dockerContainers = rows;
    await push(fake, "start", "tty");
    await waitFor(() => byRole("tablist") !== null, "the container again");
  });

  test("another container in the same tab keeps nothing of the last one", async () => {
    const { fake, connId } = await connected();
    const at = (name: string) => props(fake, connId, { kind: "docker.container", params: { id: name, view: "overview" }, title: name }).p;
    let show = (_: string) => {};
    function Tab() {
      const [name, setName] = useState("tty");
      show = setName;
      return <ContainerTab {...at(name)} />;
    }
    render(<Tab />);
    await waitFor(() => byRole("tablist") !== null, "the container");
    fake.server.dockerRefuse.set(fakeContainers().find((c) => c.name === "tty")!.id, "permission denied");
    await click(byRole("button", "Stop"));
    await waitFor(() => byText("Unable to stop tty") !== null, "the failure");
    await act(async () => show("removed-one"));
    expect(byText("Unable to stop tty")).toBeNull();
    await waitFor(() => byText("removed-one no longer exists") !== null, "the gone state");
    act(() => show("stopped"));
    expect(byText(/no longer exists/)).toBeNull();
    await waitFor(() => byRole("tablist") !== null, "the other container");
  });

  test("reading a gone container again shows no loading rows beside the gone state", async () => {
    const { fake } = await open("tty");
    fake.server.dockerContainers = fake.server.dockerContainers.filter((r) => r.name !== "tty");
    await push(fake, "destroy", "tty");
    await expectGone("tty");
    const containers = fake.services.client.docker.containers;
    const held = vi.spyOn(containers, "inspect").mockReturnValue(new Promise(() => {}) as never);
    await push(fake, "destroy", "tty");
    await waitFor(() => held.mock.calls.length > 0, "the container read again");
    expect(byText("tty no longer exists")).not.toBeNull();
    expect(document.querySelector("[data-slot=skeleton]")).toBeNull();
  });

  test("closing the server's typed confirmation is not a failure", async () => {
    const { fake, notices } = await open("stopped");
    const refused = new RpcError("ApprovalRequired", "approval required", { details: { approval_id: "apr_1" } });
    const remove = vi.spyOn(fake.services.client.docker.containers, "remove").mockRejectedValue(refused);
    await click(byRole("button", "More actions"));
    await waitFor(() => document.activeElement?.closest("[role=menu]") !== null, "the focus in the menu");
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    await click(byRole("button", "Remove container"));
    await waitFor(() => remove.mock.calls.length === 1 && !off(byRole("button", "Remove container")), "the dialog ready again");
    expect(byRole("alertdialog")!.querySelector("[role=alert]")).toBeNull();
    expect(notices).toHaveLength(0);
  });

  test("the Remove dialog closes when another container has taken the name", async () => {
    const { fake } = await open("stopped");
    await click(byRole("button", "More actions"));
    await waitFor(() => document.activeElement?.closest("[role=menu]") !== null, "the focus in the menu");
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    fake.server.dockerContainers = fake.server.dockerContainers.map((r) => (r.name === "stopped" ? { ...r, id: "ee".padEnd(64, "0") } : r));
    await push(fake, "start", "stopped");
    await waitFor(() => byRole("alertdialog") === null, "the dialog closed");
    expect(byText(/no longer exists/)).toBeNull();
    expect(calls(fake, "docker.containers.remove")).toHaveLength(0);
  });

  test("a Remove… for the new container does not show the failure of the old one", async () => {
    const { fake } = await open("stopped");
    fake.server.dockerRefuse.set(fake.server.dockerContainers.find((r) => r.name === "stopped")!.id, "device or resource busy");
    const ask = async () => {
      await click(byRole("button", "More actions"));
      await waitFor(() => document.activeElement?.closest("[role=menu]") !== null, "the focus in the menu");
      await click(byRole("menuitem", /^Remove/));
      await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    };
    await ask();
    await click(byRole("button", "Remove container"));
    await waitFor(() => byText("Unable to remove stopped", byRole("alertdialog")!) !== null, "the failure");
    fake.server.dockerContainers = fake.server.dockerContainers.map((r) => (r.name === "stopped" ? { ...r, id: "ee".padEnd(64, "0") } : r));
    await push(fake, "start", "stopped");
    await waitFor(() => byRole("alertdialog") === null, "the dialog closed");
    await ask();
    expect(byText("Unable to remove stopped")).toBeNull();
  });

  test("recreated while the read that misses it is under way: the read after it shows it", async () => {
    const { fake } = await open("stopped");
    const containers = fake.services.client.docker.containers;
    const inspect = containers.inspect.bind(containers);
    const answers: (() => void)[] = [];
    vi.spyOn(containers, "inspect").mockImplementation(async (input) => {
      const id = answers.length === 0 ? "none" : input.id;
      await new Promise<void>((r) => answers.push(r));
      return inspect({ ...input, id });
    });
    await push(fake, "destroy", "stopped");
    await waitFor(() => answers.length === 1, "the read");
    await push(fake, "start", "stopped");
    await act(async () => void (await new Promise((r) => setTimeout(r, 350))));
    await act(async () => answers[0]!());
    await waitFor(() => answers.length === 2 && byText("stopped no longer exists") !== null, "gone, and the next read");
    await act(async () => answers[1]!());
    await waitFor(() => byRole("tablist") !== null, "the container again");
  });

  test("a closed connection is an error, not a gone container", async () => {
    const { fake } = await open("tty");
    fake.server.dockerProfiles.clear();
    await push(fake, "die", "tty");
    await waitFor(() => byText(/this connection is closed/) !== null, "the error");
    expect(byText(/no longer exists/)).toBeNull();
  });

  test("a refused Stop shows on the page; a refused Remove in its dialog", async () => {
    const { fake, notices } = await open("tty");
    fake.server.dockerRefuse.set(fakeContainers().find((c) => c.name === "tty")!.id, "permission denied");
    await click(byRole("button", "Stop"));
    await waitFor(() => byText("Unable to stop tty") !== null, "the failure");
    await click(byRole("button", "More actions"));
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    await click(byRole("checkbox", /Force/));
    await click(byRole("button", "Remove container"));
    await waitFor(() => byText("Unable to remove tty", byRole("alertdialog")!) !== null, "the failure in the dialog");
    expect(byText("Unable to stop tty")).toBeNull();
    // Force stays ticked for the next try.
    expect(byRole("checkbox", /Force/)!.getAttribute("aria-checked")).toBe("true");
    expect(byRole("button", "Remove container")!.hasAttribute("disabled")).toBe(false);
    expect(notices).toHaveLength(0);
  });
});

describe("a container", () => {
  test("Overview: facts, networks, the environment hidden until shown; Inspect; no axe violations", async () => {
    const { fake, connId } = await connected();
    const { p, navigate } = props(fake, connId, { kind: "docker.container", params: { id: "shop-web-1", view: "overview" }, title: "shop-web-1" });
    const { container } = render(<ContainerTab {...p} />);
    await waitFor(() => byText("unless-stopped") !== null, "the overview");
    expect(byText("healthy")).not.toBeNull();
    expect(byText("shop_default")).not.toBeNull();
    expect(byText("127.0.0.1:18080 → 8080/tcp")).not.toBeNull();
    expect(byText("sk_test_hidden")).toBeNull();
    expect(byText(/wget -qO- localhost:8080/)).not.toBeNull();
    await click(byRole("button", "Show STRIPE_API_KEY"));
    expect(byText("sk_test_hidden")).not.toBeNull();
    expect(byText("info")).toBeNull();
    await click(byRole("button", /Show all/));
    expect(byText("info")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    expect(calls(fake, "docker.events")[0]).toMatchObject({ container: "shop-web-1" });

    await click(byRole("tab", "Inspect"));
    expect(navigate).toHaveBeenCalledWith({ kind: "docker.container", params: { id: "shop-web-1", view: "inspect" }, title: "shop-web-1" }, { replace: true });
    await waitFor(() => byRole("tree", "docker inspect shop-web-1") !== null, "the inspect JSON");
    expect(await axeViolations(container)).toEqual([]);
  });

  // The checks are booleans, so a failure prints no value.
  test("Inspect: environment values are not in the page, Find or Copy until shown; hidden again on another container", async () => {
    const written = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: written } });
    const { fake, connId } = await connected();
    const at = (id: string) => props(fake, connId, { kind: "docker.container", params: { id, view: "inspect" }, title: id }).p;
    let show!: (id: string) => void;
    const Host = () => {
      const [id, setId] = useState("shop-web-1");
      show = setId;
      return <ContainerTab {...at(id)} />;
    };
    render(<Host />);
    await waitFor(() => byRole("tree", "docker inspect shop-web-1") !== null, "the inspect JSON");
    const inPage = () => document.documentElement.outerHTML.includes("sk_test_hidden");
    const copied = async () => {
      written.mockClear();
      await click(byRole("button", "Copy the value"));
      // The menu takes focus a moment after it shows; a press before that does not close it.
      await waitFor(() => document.activeElement?.closest("[role=menu]") != null, "the focus in the menu");
      await click(byRole("menuitem", "Copy formatted"));
      await waitFor(() => byRole("menuitem") === null, "the menu closed");
      return written.mock.calls[0]![0];
    };
    await click(byRole("button", "Expand all"));
    expect(inPage()).toBe(false);
    expect(byText(/STRIPE_API_KEY=•+/)).not.toBeNull();
    const hidden = await copied();
    expect(hidden.includes("STRIPE_API_KEY=")).toBe(true);
    expect(hidden.includes("sk_test_hidden")).toBe(false);
    await key("f", { ctrlKey: true }, byRole("tree"));
    const find = document.querySelector<HTMLInputElement>("[data-slot=json-viewer] input")!;
    await type(find, "sk_test_hidden");
    await waitFor(() => byText("No matches") !== null, "no match while hidden");
    await type(find, "");

    await click(byRole("button", "Show values"));
    expect(inPage()).toBe(true);
    expect((await copied()).includes("sk_test_hidden")).toBe(true);
    await click(byRole("button", "Hide values"));
    expect(inPage()).toBe(false);

    await click(byRole("button", "Show values"));
    await act(async () => show("tty"));
    await waitFor(() => byRole("tree", "docker inspect tty") !== null, "the other container");
    expect(byRole("button", "Show values")).not.toBeNull();

    // Another container made under the same name.
    await click(byRole("button", "Show values"));
    fake.server.dockerContainers = fake.server.dockerContainers.map((r) => (r.name === "tty" ? { ...r, id: "ee".padEnd(64, "0") } : r));
    await act(async () => {
      for (const push of fake.server.dockerPush.events) push([{ kind: "container", action: "start", id: "x", name: "tty", attributes: {}, timeMs: Date.now() }]);
    });
    await waitFor(() => byRole("button", "Show values") !== null, "the new container");
    await click(byRole("button", "Expand all"));
    expect(byText(/STRIPE_API_KEY=•+/)).not.toBeNull();
    expect(inPage()).toBe(false);
  });

  test("Logs: Docker's lines with stderr apart, followed lines appended, a stopped container read once", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerLogs.set("shop-web-1", [
      { ts: "2026-11-20T08:00:01.1Z", stream: "stdout", text: "listening on :8080" },
      { ts: "2026-11-20T08:00:02.2Z", stream: "stderr", text: "warning: slow disk" },
    ]);
    fake.server.dockerFollow.add("shop-web-1");
    const { p } = props(fake, connId, { kind: "docker.container", params: { id: "shop-web-1", view: "logs" }, title: "shop-web-1" });
    const { container } = render(<ContainerTab {...p} />);
    await waitFor(() => byText("listening on :8080") !== null, "the log");
    expect(calls(fake, "docker.containers.logs")[0]).toMatchObject({ id: "shop-web-1", follow: true, tail: 1000, since: null });
    expect(byText("warning: slow disk")).not.toBeNull();
    await act(async () => {
      for (const push of fake.server.dockerPush.logs.get("shop-web-1") ?? []) push([{ ts: "2026-11-20T08:00:03Z", stream: "stdout", text: "GET /health 200" }]);
    });
    await waitFor(() => byText("GET /health 200") !== null, "the followed line");
    await click(byRole("button", "stderr"));
    await waitFor(() => byText("listening on :8080") === null, "stdout hidden");
    expect(byText("warning: slow disk")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);

    cleanup();
    const stopped = props(fake, connId, { kind: "docker.container", params: { id: "stopped", view: "logs" }, title: "stopped" });
    render(<ContainerTab {...stopped.p} />);
    await waitFor(() => calls(fake, "docker.containers.logs").length === 2, "the stopped container's log");
    expect(calls(fake, "docker.containers.logs")[1]).toMatchObject({ id: "stopped", follow: false });
  });
});

describe("stats and the terminal", () => {
  const sample = (t: number, patch: Record<string, unknown> = {}) => ({
    timeMs: Date.parse("2026-11-20T08:00:00Z") + t * 1000,
    cpuPercent: 38.24,
    onlineCpus: 4,
    memoryUsed: 418 * 1024 ** 2,
    memoryLimit: 1024 ** 3,
    rxBytes: 1_000_000 + t * 1_200_000,
    txBytes: 10_000 + t * 340_000,
    blockRead: 12_000_000,
    blockWrite: 3_000_000,
    pids: 23,
    ...patch,
  });

  test("helpers: rates from totals, units, the command line, base64", () => {
    const a = sample(0);
    const b = withRates(a, sample(2));
    expect(b.rxRate).toBe(1_200_000);
    expect(withRates(sample(2), sample(3, { rxBytes: 5 })).rxRate).toBe(0);
    expect(withRates(undefined, a).txRate).toBe(0);
    expect(formatRate(1_200_000)).toBe("1.2 MB/s");
    expect(formatBytes(340_000)).toBe("340 kB");
    expect(formatBytes(12)).toBe("12 B");
    expect(formatMiB(418 * 1024 ** 2)).toBe("418 MiB");
    expect(formatMiB(1.5 * 1024 ** 3)).toBe("1.5 GiB");
    expect(cpuBase({ cpus: 2 }, { onlineCpus: 8 })).toEqual({ cpus: 2, limit: true });
    expect(cpuBase({}, { onlineCpus: 8 })).toEqual({ cpus: 8, limit: false });
    expect(splitCommand("sh -c 'echo hi; ls'")).toEqual(["sh", "-c", "echo hi; ls"]);
    expect(splitCommand(' python  "my script.py" ')).toEqual(["python", "my script.py"]);
    expect(splitCommand("sh -c ''")).toEqual(["sh", "-c", ""]);
    expect(splitCommand("   ")).toBeNull();
    expect(atob(toBase64(new TextEncoder().encode("ls\r")))).toBe("ls\r");
  });

  test("Stats: tiles, a pushed sample, the table; a stopped container is not running; no axe violations", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerStats = [sample(0), sample(1)];
    const { p } = props(fake, connId, { kind: "docker.container", params: { id: "shop-web-1", view: "stats" }, title: "shop-web-1" });
    const { container } = render(<ContainerTab {...p} />);
    await waitFor(() => byText("38.2 %") !== null, "the CPU tile");
    expect(calls(fake, "docker.containers.stats")[0]).toMatchObject({ connId, id: "shop-web-1" });
    expect(byText("of 4 CPUs")).not.toBeNull();
    expect(byText("418 MiB")).not.toBeNull();
    expect(byText("no limit · host 1.0 GiB")).not.toBeNull();
    expect(formatPercent(38.24)).toBe("38.2 %");
    expect(formatPercent(0.042)).toBe("0.042 %");
    expect(formatPercent(0.5)).toBe("0.50 %");
    expect(formatPercent(0)).toBe("0 %");
    expect(byText("1.2 MB/s")).not.toBeNull();
    expect(byText("out 340 kB/s")).not.toBeNull();
    expect(byText("limit none")).not.toBeNull();
    expect(byRole("img", "CPU, last 5 minutes") ?? container.querySelector("[aria-label='CPU, last 5 minutes']")).not.toBeNull();
    await act(async () => fake.pushStats([sample(2, { cpuPercent: 71.4, pids: 30 })]));
    await waitFor(() => byText("71.4 %") !== null, "the pushed sample");
    await click(byRole("button", "Table"));
    await waitFor(() => container.querySelector("table[aria-label='Samples, newest first']") !== null, "the table view");
    expect(container.querySelectorAll("table[aria-label='Samples, newest first'] tbody tr").length).toBe(3);
    expect(await axeViolations(container)).toEqual([]);

    cleanup();
    const stopped = props(fake, connId, { kind: "docker.container", params: { id: "stopped", view: "stats" }, title: "stopped" });
    render(<ContainerTab {...stopped.p} />);
    await waitFor(() => byText(/stopped is exited\. Start it to see its stats/) !== null, "not running");
    expect(calls(fake, "docker.containers.stats")).toHaveLength(1);
  });

  test("Terminal: Connect runs the exec; keys go out batched; the exit code shows; Disconnect ends it", async () => {
    const { fake, connId } = await connected();
    const { p } = props(fake, connId, { kind: "docker.container", params: { id: "shop-web-1", view: "terminal" }, title: "shop-web-1" });
    const { container } = render(<ContainerTab {...p} />);
    await waitFor(() => byRole("button", "Connect") !== null, "the terminal's bar");
    expect(await axeViolations(container)).toEqual([]);
    await click(byRole("button", "Connect"));
    await waitFor(() => fake.server.dockerExec !== null, "the exec");
    expect(calls(fake, "docker.containers.exec")[0]).toMatchObject({ id: "shop-web-1", cmd: null, user: null, workdir: null });
    await waitFor(() => xterm.terminals.at(-1)?.output().includes("$ ") === true, "the prompt");
    await waitFor(() => byRole("button", "Disconnect") !== null, "connected");
    const term = xterm.terminals.at(-1)!;
    await act(async () => {
      term.type("l");
      term.type("s\r");
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() => fake.server.dockerExec?.input === "ls\r", "the keys on the server");
    expect(calls(fake, "term.write")).toHaveLength(1);
    await act(async () => fake.server.dockerExec!.output("bin  etc\r\n$ "));
    await waitFor(() => term.output().includes("bin  etc"), "the output");
    await act(async () => fake.server.dockerExec!.exit(3));
    await waitFor(() => term.output().includes("[exited with code 3]"), "the exit code in the scrollback");
    await waitFor(() => byText("Exited with code 3") !== null, "the exit code in the footer");

    await click(byRole("button", "New session"));
    await waitFor(() => byRole("button", "Disconnect") !== null, "the second session");
    await click(byRole("button", "Disconnect"));
    await waitFor(() => byText("Disconnected") !== null, "disconnected");
    expect(fake.server.dockerExec).toBeNull();
    expect(calls(fake, "docker.containers.exec")).toHaveLength(2);
  });

  test("Terminal: a stopped container has none", async () => {
    const { fake, connId } = await connected();
    const { p } = props(fake, connId, { kind: "docker.container", params: { id: "stopped", view: "terminal" }, title: "stopped" });
    render(<ContainerTab {...p} />);
    await waitFor(() => byText(/stopped is not running\. Start it to open a terminal/) !== null, "not running");
  });
});

// Keeps the type import used when a test above changes.
export type { ContainerRow };
