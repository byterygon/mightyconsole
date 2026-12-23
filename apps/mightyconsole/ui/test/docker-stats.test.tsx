// Stats of every container, TSK-244 (DOC-21 Open question 114, mockup docker-compose frames s-host,
// s-flat, s-project, st-loading, st-empty, st-error, r-none, u-none): the totals, the host's table
// grouped by project with each group's sums and the total, the flat table with the Project column
// sorted by memory, the filter here and, over the cap, on the server, the rows known before the
// numbers, no running container, a stream that stops keeping its numbers greyed until it starts
// again, the project's own Stats view with the Service column, no role, the tree's node and the route.
// Axe on the host's page and the project's view.
import { afterEach, describe, expect, test, vi } from "vitest";
import { RpcError } from "@byterygon/ambidex";
import { AccessProvider } from "@/app/access-ui";
import { Toast } from "@/components/ui/toast";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { Me, PermissionGrant } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { dockerTool } from "@/tools/docker";
import type { StatsFrame, StatsRow } from "@/tools/docker/format";
import { profile as schema } from "@/tools/docker/profile";
import { ProjectTab } from "@/tools/docker/ProjectTab";
import { StatsTab, totals } from "@/tools/docker/StatsWatch";
import type { TabProps, TabView } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { axeViolations, byRole, byText, cleanup, click, render, type, waitFor } from "./support/render";

afterEach(cleanup);

type Fake = ReturnType<typeof createFakeServices>;

async function connected(): Promise<{ fake: Fake; connId: string }> {
  const fake = createFakeServices();
  const profileId = await fake.storeProfile("docker", "build-host", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
  const out = await fake.services.client.docker.connect({ profileId });
  return { fake, connId: out.connId };
}

function props(fake: Fake, connId: string, tab: Partial<TabView> & { kind: string; params: Record<string, unknown> }): TabProps {
  const profile: ProfileRecord = { id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() };
  return { tab: { id: "t", tool: "docker", profileId: "01D", title: "t", pinned: false, ...tab }, profile, connId, client: fake.services.client as MightyClient, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab: vi.fn(), go: vi.fn(), navigate: vi.fn() };
}

const calls = (fake: Fake, procedure: string) => fake.server.calls.filter((c) => c.procedure === procedure).map((c) => c.input as Record<string, unknown>);
const MiB = 1024 * 1024;

/** A container with a sample: CPU %, memory MiB, its limit MiB (0: none), network in kB/s, PIDs. */
function busy(name: string, project: string | undefined, service: string | undefined, cpu: number, mem: number, limit: number, rx: number, pids: number): StatsRow {
  return { id: `id-${name}`, name, ...(project ? { project } : {}), ...(service ? { service } : {}), state: "running", sample: { cpuPercent: cpu, memoryUsed: mem * MiB, ...(limit ? { memoryLimit: limit * MiB } : {}), rxRate: rx * 1000, txRate: 0, readRate: 0, writeRate: 0, pids } };
}

const ROWS: StatsRow[] = [
  busy("shop-api-1", "shop", "api", 24.3, 412, 512, 120, 31),
  busy("shop-web-1", "shop", "web", 1.8, 24.6, 0, 38, 9),
  busy("monitoring-grafana-1", "monitoring", "grafana", 0.7, 96, 0, 2, 17),
  busy("registry-cache", undefined, undefined, 0.4, 41, 0, 0, 8),
  { id: "id-shop-worker-1", name: "shop-worker-1", project: "shop", service: "worker", state: "restarting" },
];

function frame(over: Partial<StatsFrame> = {}): StatsFrame {
  return { timeMs: Date.parse("2026-12-09T10:52:14Z"), cpus: 8, memoryTotal: 32 * 1024 * MiB, running: 4, matched: 4, notRunning: 2, notRunningNames: ["migrate-7f3a", "nightly-backup"], containers: ROWS, ...over };
}

/** The table's rows as text, cell by cell. */
const tableRows = () => Array.from(document.querySelectorAll("table[aria-label=Stats] tr")).map((tr) => Array.from(tr.querySelectorAll("th, td")).map((c) => c.textContent!.trim()));
const rowOf = (name: string) => tableRows().find((r) => r[0]!.startsWith(name));
const sortButton = (label: string) => Array.from(document.querySelectorAll("th")).find((th) => th.textContent!.trim() === label)!.querySelector("button");
const filterBox = () => document.querySelector<HTMLInputElement>("input[aria-label='Filter by name']")!;

describe("totals", () => {
  test("sum the rows that have a sample", () => {
    const sums = totals(ROWS);
    expect(sums.sampled).toBe(4);
    expect(sums.cpu).toBeCloseTo(27.2);
    expect(sums.memory).toBeCloseTo((412 + 24.6 + 96 + 41) * MiB);
    expect(sums.pids).toBe(65);
  });
});

describe("the host's Stats", () => {
  test("tiles, groups by project with their sums, the total; a name opens the container", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [frame()];
    const p = props(fake, connId, { kind: "docker.stats", params: {} });
    render(<StatsTab {...p} />);
    await waitFor(() => rowOf("Total") !== undefined, "the total row");
    expect(calls(fake, "docker.stats.watch")[0]).toMatchObject({ connId, project: null, name: null });
    // Tiles: CPU and its share of 8 CPUs; the containers.
    expect(byText("27.2 %")).not.toBeNull();
    expect(byText("3.4 % of 8 CPUs")).not.toBeNull();
    expect(byText("4 running")).not.toBeNull();
    expect(byText("1 restarting · 2 not running")).not.toBeNull();
    // Groups: shop first (busiest), its sums; No project last; the restarting row says why.
    const names = tableRows().map((r) => r[0]);
    expect(names.indexOf("shop3 containers")).toBeLessThan(names.indexOf("monitoring1 container"));
    expect(names.indexOf("No project1 container")).toBe(names.length - 3);
    expect(rowOf("shop3 containers")!.slice(1, 3)).toEqual(["26.1 %", "437 MiB"]);
    expect(rowOf("shop-worker-1")![1]).toBe("No sample while the container restarts");
    expect(rowOf("shop-api-1")!.slice(1, 3)).toEqual(["24.3 %", "412 MiB"]);
    expect(rowOf("shop-api-1")![3]).toMatch(/^80%/);
    expect(rowOf("shop-web-1")![3]).toBe("no limit");
    expect(rowOf("Total")!.slice(0, 2)).toEqual(["Total 4 sampled", "27.2 %"]);
    expect(byText(/2 not running: migrate-7f3a, nightly-backup/)).not.toBeNull();
    await click(byRole("button", "shop-api-1"));
    expect(p.go).toHaveBeenCalledWith({ kind: "docker.container", params: { id: "shop-api-1", view: "overview" }, title: "shop-api-1" }, expect.anything());
    expect(await axeViolations()).toEqual([]);
  });

  test("without groups, a Project column; Memory sorts; the filter works here under the cap", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [frame()];
    render(<StatsTab {...props(fake, connId, { kind: "docker.stats", params: {} })} />);
    await waitFor(() => rowOf("Total") !== undefined, "the table");
    await click(byRole("checkbox", "Group by project"));
    expect(tableRows()[0]).toContain("Project");
    expect(rowOf("registry-cache")![1]).toBe("—");
    // Memory: ascending, then descending.
    await click(sortButton("Memory"));
    await click(sortButton("Memory"));
    expect(tableRows().slice(1, 3).map((r) => r[0])).toEqual(["shop-api-1", "monitoring-grafana-1"]);
    await type(filterBox(), "SHOP");
    await waitFor(() => rowOf("registry-cache") === undefined, "the filtered rows");
    expect(rowOf("shop-web-1")).toBeDefined();
    // Under the cap the filter stays here: the stream is not asked again.
    expect(calls(fake, "docker.stats.watch")).toHaveLength(1);
  });

  test("before the first frame: the table's head and skeleton rows; numbers end-aligned", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [];
    render(<StatsTab {...props(fake, connId, { kind: "docker.stats", params: {} })} />);
    await waitFor(() => byText("Waiting for the first sample…") !== null, "the waiting line");
    expect(document.querySelector("table[aria-label=Stats]")!.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelectorAll("table[aria-label=Stats] tbody tr")).toHaveLength(3);
    expect(document.querySelectorAll("table[aria-label=Stats] tbody [data-slot=skeleton]")).toHaveLength(21);
    expect(await axeViolations()).toEqual([]);
    fake.pushWatch([frame()]);
    await waitFor(() => rowOf("shop-api-1") !== undefined, "the rows");
    expect(document.querySelectorAll("table[aria-label=Stats] [data-slot=skeleton]")).toHaveLength(0);
    // CPU, memory, network, block and PIDs, heads and cells; the limit is a bar.
    const aligned = (cells: NodeListOf<Element>) => Array.from(cells).map((c) => c.getAttribute("data-align") === "end");
    const row = Array.from(document.querySelectorAll("table[aria-label=Stats] tbody tr")).find((r) => r.textContent!.startsWith("shop-api-1"))!;
    for (const cells of [document.querySelectorAll("table[aria-label=Stats] th"), row.querySelectorAll("td")]) expect(aligned(cells)).toEqual([false, true, true, false, true, true, true]);
  });

  test("the rows come before the numbers", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [frame({ containers: ROWS.map(({ sample: _, ...r }) => r) })];
    render(<StatsTab {...props(fake, connId, { kind: "docker.stats", params: {} })} />);
    await waitFor(() => byText("Waiting for the first sample of 5 containers…") !== null, "the waiting line");
    expect(rowOf("shop-api-1")).toBeDefined();
    expect(rowOf("Total")).toBeUndefined();
    expect(document.querySelectorAll("table [data-slot=skeleton]").length).toBeGreaterThan(0);
    fake.pushWatch([frame()]);
    await waitFor(() => rowOf("Total") !== undefined, "the numbers");
  });

  test("with no running container: the empty state opens Containers", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [frame({ running: 0, matched: 0, notRunning: 11, containers: [] })];
    const p = props(fake, connId, { kind: "docker.stats", params: {} });
    render(<StatsTab {...p} />);
    await waitFor(() => byText("No container is running on build-host") !== null, "the empty state");
    expect(byText("Stats sample running containers only. All 11 containers on build-host are stopped.")).not.toBeNull();
    await click(byRole("button", /Open Containers/));
    expect(p.go).toHaveBeenCalledWith(expect.objectContaining({ kind: "docker.containers" }), expect.anything());
  });

  test("a stream that stops keeps the last numbers greyed and starts again", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [frame()];
    render(<StatsTab {...props(fake, connId, { kind: "docker.stats", params: {} })} />);
    await waitFor(() => rowOf("Total") !== undefined, "the table");
    fake.server.dockerWatchFail = new RpcError("FailedPrecondition", "the SSH connection to build-host dropped", { details: { kind: "Connect", system: "docker", message: "Connection reset by peer", retryable: true } });
    fake.pushWatch([frame()]);
    await waitFor(() => byText(/Stats stopped: the SSH connection to build-host dropped/) !== null, "the alert");
    expect(byText(/Trying again in 5 s\. The numbers below are from the last sample/)).not.toBeNull();
    expect(byText(/Last sample at/)).not.toBeNull();
    expect(document.querySelector("table[aria-label=Stats] tbody tr.opacity-55")).not.toBeNull();
    await click(byRole("button", "Retry now"));
    await waitFor(() => byText(/Stats stopped/) === null, "the stream again");
    expect(calls(fake, "docker.stats.watch")).toHaveLength(2);
  });

  test("over the cap: the banner, the footer's total, and the filter goes to the server", async () => {
    const { fake, connId } = await connected();
    const jobs = Array.from({ length: 50 }, (_, i) => busy(`runner-job-${i}`, undefined, undefined, 100 - i, 100, 4096, 1, 4));
    fake.server.dockerWatch = [frame({ running: 73, matched: 73, notRunning: 0, notRunningNames: [], containers: jobs })];
    render(<StatsTab {...props(fake, connId, { kind: "docker.stats", params: {} })} />);
    await waitFor(() => byText("Showing 50 of 73 running containers") !== null, "the banner");
    expect(byText(/Total of the 50 sampled: CPU/)).not.toBeNull();
    expect(byRole("group", "Totals")).toBeNull();
    expect(byRole("checkbox", "Group by project")).toBeNull();
    await type(filterBox(), "job-7");
    await waitFor(() => calls(fake, "docker.stats.watch").length === 2, "the filtered stream", 2000);
    expect(calls(fake, "docker.stats.watch")[1]).toMatchObject({ name: "job-7" });
  });

  test("without docker.read the tab says so", async () => {
    const { fake, connId } = await connected();
    const grant = (perm: string): PermissionGrant => ({ perm, everywhere: false, scope: ["profile:01D"] });
    const me = { user: "human:local:finn", displayName: "Finn", tenant: "default", groups: [], workspaces: [], roles: [], permissions: [grant("app.read")] } as unknown as Me;
    render(
      <Toast>
        <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>
          <StatsTab {...props(fake, connId, { kind: "docker.stats", params: {} })} />
        </AccessProvider>
      </Toast>,
    );
    await waitFor(() => byText("No permission to read build-host") !== null, "the refusal");
    expect(calls(fake, "docker.stats.watch")).toHaveLength(0);
  });
});

describe("a project's Stats", () => {
  test("the project tab's third view: its containers with the Service column", async () => {
    const { fake, connId } = await connected();
    fake.server.dockerWatch = [frame({ running: 2, matched: 2, notRunning: 0, notRunningNames: [], containers: ROWS.filter((r) => r.project === "shop") })];
    render(<ProjectTab {...props(fake, connId, { kind: "docker.project", params: { project: "shop", view: "stats" } })} />);
    await waitFor(() => rowOf("Total") !== undefined, "the project's stats");
    expect(calls(fake, "docker.stats.watch")[0]).toMatchObject({ connId, project: "shop" });
    expect(tableRows()[0]).toContain("Service");
    expect(rowOf("shop-api-1")![1]).toBe("api");
    expect(byText("1 restarting")).not.toBeNull();
    expect(byRole("checkbox", "Group by project")).toBeNull();
    expect(byText("2 running containers sampled")).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });
});

describe("the tree and the route", () => {
  test("Stats is the host's first node and its tab's place", async () => {
    const { connId } = await connected();
    const tree = dockerTool.sidebarTree({ profile: { id: "p", name: "build-host" } as ProfileRecord, connId });
    expect(tree[0]).toMatchObject({ id: "p/stats", label: "Stats", open: { kind: "docker.stats", params: {}, title: "Stats · build-host" } });
    expect(dockerTool.nodeOfTab!({ kind: "docker.stats", params: {} } as never, { id: "p" } as ProfileRecord)).toEqual(["p/stats"]);
    expect(dockerTool.tabKinds["docker.stats"]!.href!({})).toEqual({ path: "stats" });
    expect(dockerTool.tabKinds["docker.project"]!.href!({ project: "shop", view: "stats" })).toEqual({ path: "projects/shop/stats" });
  });
});
