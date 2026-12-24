// The Docker tool's extras on the Host page and in Stats, TSK-81 batch 4a (DOC-21 Open question
// 45 q, mockup frames docker-host and docker-stats): the helpers (an event as the list says it,
// the columns of `docker top` per host, a reclaimable share), the Host page (mockup docker-guidelines
// h-over to h-stale: its cards and views, the warning of an unencrypted connection over each view, a
// disk usage read only when asked for, events kept behind another view), a container's Processes asked
// every 5 s and kept still while the page is hidden, and the tree's counts from `docker.host.counts` and
// the tabs' lists. Axe on the Host page and the Stats view.
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import { describeError } from "@/app/messages";
import type { MightyClient } from "@/app/client";
import type { ProfileRecord } from "@/profiles/record";
import { dockerTool } from "@/tools/docker";
import { ContainerTab } from "@/tools/docker/ContainerTab";
import { eventText, processColumns } from "@/tools/docker/format";
import { HostTab, reclaimableText } from "@/tools/docker/HostTab";
import { TOP_INTERVAL_MS } from "@/tools/docker/ProcessesPanel";
import { profile as schema } from "@/tools/docker/profile";
import { VolumesTab } from "@/tools/docker/VolumesTab";
import type { TabProps, TabView } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { act, axeViolations, byRole, byText, cleanup, click, render, settle, waitFor } from "./support/render";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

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
const rowOf = (table: string, text: string) => Array.from(document.querySelectorAll<HTMLElement>(`table[aria-label='${table}'] tbody tr`)).find((r) => r.textContent?.includes(text)) ?? null;
const eventOf = (text: string) => Array.from(document.querySelectorAll<HTMLElement>("ol[aria-label='Events'] li")).find((r) => r.textContent?.includes(text)) ?? null;
const push = (fake: Fake, event: Record<string, unknown>) => {
  for (const send of fake.server.dockerPush.events) send([{ attributes: {}, timeMs: Date.parse("2026-11-21T10:44:01Z"), ...event }]);
};

describe("helpers", () => {
  test("an event: the action without its argument, the name, the exit code", () => {
    expect(eventText({ kind: "container", action: "die", id: "aaa", name: "shop-worker-1", attributes: { exitCode: "1" }, timeMs: 0 })).toEqual({ action: "die", detail: "shop-worker-1 · exit 1" });
    expect(eventText({ kind: "container", action: "exec_start: sh -c ls", id: "aaa", name: "shop-api-1", attributes: {}, timeMs: 0 })).toEqual({ action: "exec_start", detail: "shop-api-1 · sh -c ls" });
    expect(eventText({ kind: "container", action: "health_status: unhealthy", id: "0123456789abcdef", attributes: {}, timeMs: 0 })).toEqual({ action: "health_status", detail: "0123456789ab · unhealthy" });
    expect(eventText({ kind: "network", action: "connect", id: "n1", attributes: { name: "shop_default", container: "aaa" }, timeMs: 0 })).toEqual({ action: "connect", detail: "shop_default" });
    expect(eventText({ kind: "volume", action: "mount", id: "shop_pgdata", attributes: {}, timeMs: 0 }).detail).toBe("shop_pgdata");
  });

  test("docker top's columns per host: ps -ef, BusyBox, and one without a CPU column", () => {
    expect(processColumns(["UID", "PID", "PPID", "C", "STIME", "TTY", "TIME", "CMD"])).toEqual({ pid: 1, user: 0, cpu: 3, command: 7 });
    expect(processColumns(["PID", "USER", "TIME", "COMMAND"])).toEqual({ pid: 0, user: 1, cpu: -1, command: 3 });
    expect(processColumns(["PID", "%CPU", "ARGS"])).toEqual({ pid: 0, user: -1, cpu: 1, command: 2 });
  });

  test("reclaimable with its share", () => {
    expect(reclaimableText({ count: 3, active: 1, size: 3_100_000_000, reclaimable: 1_200_000_000 })).toBe("1.2 GB (39 %)");
    expect(reclaimableText({ count: 0, active: 0, size: 0, reclaimable: 0 })).toBe("0 B");
  });
});

const df = (fake: Fake) => calls(fake, "docker.host.df").length;
const infos = (fake: Fake) => calls(fake, "docker.host.info").length;
const kernel = () => byText("Kernel") !== null;
const failure = () => new RpcError("Unavailable", "Docker did not answer within 30 s", { details: { kind: "Connect", system: "docker", message: "Docker did not answer within 30 s", retryable: true } });
const inTabs = (name: string) => byRole("tab", name, byRole("tablist", "Host views")!);
const VIEWS = ["Overview", "Disk usage", "Events"] as const;

describe("the Host page", () => {
  async function open(view?: string, before: (fake: Fake) => void = () => {}) {
    const { fake, connId } = await connected();
    before(fake);
    const p = props(fake, connId, { kind: "docker.host", params: view === undefined ? {} : { view } });
    const { container } = render(<HostTab {...p} />);
    return { fake, p, container };
  }
  const unencrypted = (fake: Fake) => {
    const host = fake.services.client.docker.host;
    const info = host.info.bind(host);
    return vi.spyOn(host, "info").mockImplementation(async (input) => {
      const { ssh: _, ...facts } = await info(input);
      return { ...facts, transport: "tcp", endpoint: "10.40.3.8:2375", tls: false, unencrypted: true };
    });
  };

  test("four cards, two of them the way to a list, over the facts; no axe violations", async () => {
    const { p, container } = await open();
    await waitFor(kernel, "the facts");
    const cards = byRole("group", "Counts")!;
    expect(Array.from(cards.children).map((c) => c.textContent)).toEqual(["Containers117 running · 4 stopped", "Images14", "CPUs8", "Memory31.3 GiB"]);
    await click(byRole("button", /^Containers/, cards));
    expect(p.go).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "docker.containers" }), expect.anything());
    await click(byRole("button", /^Images/, cards));
    expect(p.go).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "docker.images" }), expect.anything());
    expect(byText("Signs in with")).not.toBeNull();
    expect(byText("3 ms")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  test("the view is in the tab's place", async () => {
    const { p } = await open();
    await waitFor(kernel, "the facts");
    await click(inTabs("Events"));
    expect(p.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "docker.host", params: { view: "events" } }), { replace: true });
  });

  test("the warning of an unencrypted connection is over every view, also after a failed refresh, with no way to dismiss it", async () => {
    let info!: ReturnType<typeof unencrypted>;
    await open(undefined, (fake) => (info = unencrypted(fake)));
    await waitFor(kernel, "the facts");
    const check = () => {
      const banner = document.querySelector<HTMLElement>("[data-testid=unencrypted-banner]")!;
      expect(banner.textContent).toContain("This connection is not encrypted.");
      expect(banner.textContent).toContain("10.40.3.8:2375");
      expect(banner.querySelector("button")).toBeNull();
      expect(banner.closest("[hidden]")).toBeNull();
      expect(banner.compareDocumentPosition(byRole("tablist", "Host views")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };
    for (const view of VIEWS) {
      await click(inTabs(view));
      expect(inTabs(view)!.getAttribute("aria-selected")).toBe("true");
      check();
    }
    info.mockRejectedValue(failure());
    await click(byRole("button", "Refresh"));
    await waitFor(() => byText(/Unable to update/) !== null, "the failed refresh");
    for (const view of VIEWS) {
      await click(inTabs(view));
      check();
    }
  });

  test("the disk usage is read when its view opens and by its Refresh, never twice at once", async () => {
    const answers: (() => void)[] = [];
    const { fake } = await open(undefined, (f) => {
      const host = f.services.client.docker.host;
      const read = host.df.bind(host);
      vi.spyOn(host, "df").mockImplementation(async (input) => {
        const out = await read(input);
        await new Promise<void>((r) => answers.push(r));
        return out;
      });
    });
    await waitFor(kernel, "the facts");
    await click(byRole("button", "Refresh"));
    await waitFor(() => infos(fake) === 2, "the facts again");
    expect(df(fake)).toBe(0);

    await click(inTabs("Disk usage"));
    await waitFor(() => df(fake) === 1, "the disk usage asked");
    expect(byText("Reading the disk usage while Docker sizes every volume")).not.toBeNull();
    await click(inTabs("Overview"));
    await click(inTabs("Disk usage"));
    await settle();
    expect(df(fake)).toBe(1);
    await act(async () => answers.shift()!());
    await waitFor(() => rowOf("Disk usage", "Volumes") !== null, "the disk usage");
    await settle();
    expect(df(fake)).toBe(1);
    expect(rowOf("Disk usage", "Images")!.textContent).toContain("3.1 GB");
    expect(rowOf("Disk usage", "Images")!.textContent).toContain("1.2 GB (39 %)");
    expect(rowOf("Disk usage", "Volumes")!.textContent).toContain("12.5 GB");
    expect(rowOf("Disk usage", "Containers")!.textContent).toMatch(/running/);
    expect(rowOf("Disk usage", "Build cache")!.textContent).toContain("0 B");
    expect(await axeViolations()).toEqual([]);

    await click(byRole("button", "Refresh"));
    await waitFor(() => df(fake) === 2, "the disk usage again");
    expect(rowOf("Disk usage", "Volumes")).not.toBeNull();
  });

  test("a disk usage Docker cannot read says why on its view only, and Retry reads it", async () => {
    let read!: { mockRestore(): void };
    await open("disk-usage", (f) => (read = vi.spyOn(f.services.client.docker.host, "df").mockRejectedValue(failure())));
    await waitFor(() => byText("Unable to read the disk usage") !== null, "the error");
    expect(document.body.textContent).toContain("Docker on build-host is slow to answer.");
    expect(document.querySelector("table[aria-label='Disk usage']")).toBeNull();
    await click(inTabs("Overview"));
    expect(kernel()).toBe(true);
    expect(byText("Unable to read the disk usage")).toBeNull();
    await click(inTabs("Disk usage"));
    await waitFor(() => byText("Unable to read the disk usage") !== null, "the error again");
    read.mockRestore();
    await click(byRole("button", "Retry"));
    await waitFor(() => rowOf("Disk usage", "Volumes") !== null, "the disk usage");
    expect(byRole("alert")).toBeNull();
  });

  test("events come while another view is shown, newest first, and a container's reads the facts again; no axe violations", async () => {
    const { fake, container } = await open("events");
    await waitFor(() => byText("No events since this tab opened") !== null && fake.server.dockerPush.events.length > 0, "the events stream");
    await click(inTabs("Overview"));
    const before = infos(fake);
    await act(async () => {
      push(fake, { kind: "network", action: "connect", id: "n1", attributes: { name: "shop_default" } });
      push(fake, { kind: "container", action: "die", id: "aaa", name: "shop-worker-1", attributes: { exitCode: "1" }, timeMs: Date.parse("2026-11-21T10:44:02Z") });
    });
    await waitFor(() => infos(fake) > before, "the facts again");
    await click(inTabs("Events"));
    await waitFor(() => eventOf("shop-worker-1 · exit 1") !== null, "the die event");
    const rows = Array.from(document.querySelectorAll("ol[aria-label='Events'] li")).map((r) => r.textContent);
    expect(rows[0]).toContain("container die");
    expect(rows[1]).toContain("network connect");
    expect(df(fake)).toBe(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a pulled image reads the counts again; a volume's event does not", async () => {
    const { fake, connId } = await connected();
    render(<HostTab {...props(fake, connId, { kind: "docker.host", params: {} })} />);
    await waitFor(() => kernel() && fake.server.dockerPush.events.length > 0, "the host");
    const before = infos(fake);
    await act(async () => push(fake, { kind: "volume", action: "create", id: "v", name: "v" }));
    await act(async () => void (await new Promise((r) => setTimeout(r, 350))));
    expect(infos(fake)).toBe(before);
    await act(async () => push(fake, { kind: "image", action: "pull", id: "alpine:3.21", name: "alpine:3.21" }));
    await waitFor(() => infos(fake) === before + 1, "read again");
  });

  test("Live is beside the tabs on Events, only while the stream runs", async () => {
    let end!: (e: unknown) => void;
    await open("events", (f) => {
      vi.spyOn(f.services.client.docker, "events").mockReturnValue({
        cancel() {},
        // eslint-disable-next-line require-yield -- it only fails
        async *chunks() {
          await new Promise((_, reject) => (end = reject));
        },
      } as never);
    });
    await waitFor(() => byText("Live") !== null, "Live");
    expect(byText("Live")!.closest("[role=tablist]")).toBeNull();
    await click(inTabs("Overview"));
    expect(byText("Live")).toBeNull();
    await click(inTabs("Events"));
    expect(byText("Live")).not.toBeNull();
    await act(async () => end(failure()));
    await waitFor(() => byText("Live") === null, "no Live");
  });

  test("a failed first read says so, and Retry reads it", async () => {
    let info!: { mockRestore(): void };
    const { container } = await open(undefined, (f) => (info = vi.spyOn(f.services.client.docker.host, "info").mockRejectedValue(failure())));
    await waitFor(() => byText("Unable to read the host") !== null, "the failure");
    expect(byText("Connected")).toBeNull();
    expect(byRole("tablist")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    info.mockRestore();
    await click(byRole("button", "Retry"));
    await waitFor(kernel, "the facts");
    expect(byText("Connected")).not.toBeNull();
    expect(byRole("alert")).toBeNull();
  });

  test("a failed refresh keeps the facts without Connected, and a Retry that works gives the focus to the tab", async () => {
    let info!: { mockRestore(): void };
    const { fake } = await open();
    await waitFor(kernel, "the facts");
    info = vi.spyOn(fake.services.client.docker.host, "info").mockRejectedValue(failure());
    await click(byRole("button", "Refresh"));
    await waitFor(() => byText(/Unable to update/) !== null, "the failure");
    expect(kernel()).toBe(true);
    expect(byText("Connected")).toBeNull();
    info.mockRestore();
    await act(async () => byRole("button", "Retry")!.focus());
    await click(byRole("button", "Retry"));
    await waitFor(() => byText("Connected") !== null, "connected again");
    await waitFor(() => document.activeElement === inTabs("Overview"), "the focus on the tab");
  });
});

describe("Processes", () => {
  test("beside the stats, asked every 5 s while visible, not while hidden; no axe violations", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fake, connId } = await connected();
    const { container } = render(<ContainerTab {...props(fake, connId, { kind: "docker.container", params: { id: "shop-web-1", view: "stats" }, title: "shop-web-1" })} />);
    await waitFor(() => rowOf("Processes", "gunicorn: worker") !== null, "the processes");
    const row = rowOf("Processes", "gunicorn: worker")!;
    expect(Array.from(row.querySelectorAll("td")).map((c) => c.textContent)).toEqual(["4188", "app", "11", "gunicorn: worker [shop.wsgi]"]);
    expect(calls(fake, "docker.containers.top")[0]).toMatchObject({ connId, id: "shop-web-1" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOP_INTERVAL_MS + 10);
    });
    expect(calls(fake, "docker.containers.top").length).toBe(2);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(TOP_INTERVAL_MS * 3);
    });
    expect(calls(fake, "docker.containers.top").length).toBe(2);
    hidden.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(calls(fake, "docker.containers.top").length).toBe(3);
    hidden.mockRestore();
    vi.useRealTimers();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("the tree's counts", () => {
  test("from docker.host.counts on connect, then from each tab's list", async () => {
    const { fake, connId } = await connected();
    const tree = () => dockerTool.sidebarTree({ profile: { id: "p", name: "build-host" } as ProfileRecord, connId });
    const meta = (label: string) => {
      const node = tree().find((n) => n.label === label)!;
      return node.meta ? render(<>{node.meta}</>).container.textContent : null;
    };
    expect(meta("Images")).toBeNull();
    dockerTool.sidebarData!.load({ profile: { id: "p" } as ProfileRecord, connId, client: fake.services.client as never });
    await waitFor(() => tree().find((n) => n.label === "Networks")!.meta !== undefined, "the counts");
    expect(meta("Images")).toBe(String(fake.server.dockerImages.length));
    expect(meta("Volumes")).toBe(String(fake.server.dockerVolumes.length));
    expect(meta("Networks")).toBe(String(fake.server.dockerNetworks.length));
    expect(calls(fake, "docker.host.counts")).toEqual([{ connId }]);
    fake.server.dockerVolumes = fake.server.dockerVolumes.slice(1);
    render(<VolumesTab {...props(fake, connId, { kind: "docker.volumes", params: {} })} />);
    await waitFor(() => meta("Volumes") === String(fake.server.dockerVolumes.length), "the Volumes tab's count");
  });
});
