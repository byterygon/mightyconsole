// The Docker lists to the approved mockup (TSK-372, docs/mockups/mightyconsole/docker-guidelines,
// build notes 2 to 8 and 11): the State text, the selection that never holds a hidden row, the
// actions in the header and their limit, where the focus goes, only the rows in view past 200, and
// what a failed read says.
import { RpcError } from "@byterygon/ambidex";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { NoticeContext } from "@/app/page";
import type { ContainerRow, ToolErrorKind } from "@/gen/api";
import { ContainersTab } from "@/tools/docker/ContainersTab";
import { stateParts } from "@/tools/docker/format";
import { ImagesTab } from "@/tools/docker/ImagesTab";
import { NetworksTab } from "@/tools/docker/NetworksTab";
import { FullText, ImageText } from "@/tools/docker/parts";
import { profile as schema } from "@/tools/docker/profile";
import { ProjectTab } from "@/tools/docker/ProjectTab";
import { UsedBy } from "@/tools/docker/resources";
import { VolumesTab } from "@/tools/docker/VolumesTab";
import type { TabProps } from "@/tools/types";
import { createFakeServices, fakeContainer } from "./support/fake-services";
import { act, axeViolations, byRole, byText, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";
import { stepped } from "./support/stepped";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

type Fake = ReturnType<typeof createFakeServices>;
const SCREENS = { containers: ContainersTab, images: ImagesTab, volumes: VolumesTab, networks: NetworksTab, project: ProjectTab } as const;

/** A screen on a connected fake host, its place kept as the shell keeps it. */
async function open(kind: keyof typeof SCREENS, { rows, params = {}, before }: { rows?: ContainerRow[]; params?: Record<string, unknown>; before?: (fake: Fake) => void } = {}) {
  const fake = createFakeServices();
  if (rows) fake.server.dockerContainers = rows;
  const profileId = await fake.storeProfile("docker", "build-host", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
  const { connId } = await fake.services.client.docker.connect({ profileId });
  before?.(fake);
  const base: TabProps = { tab: { id: "t", tool: "docker", profileId: "01D", title: "t", pinned: false, kind: `docker.${kind}`, params }, profile: { id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() }, connId, client: fake.services.client as MightyClient, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab: vi.fn(), go: vi.fn(), navigate: vi.fn() };
  const notices: string[] = [];
  const { element, step } = stepped(SCREENS[kind] as ComponentType<TabProps>, base);
  render(<NoticeContext.Provider value={(n) => notices.push(n.title)}>{element}</NoticeContext.Provider>);
  await settle(8);
  return { fake, notices, step };
}

const sent = (fake: Fake, verb: string) => fake.server.calls.filter((c) => c.procedure === `docker.containers.${verb}`).map((c) => (c.input as { ids: string[] }).ids);
const box = (label: string) => document.querySelector<HTMLElement>(`[role=checkbox][aria-label="${label}"]`);
const selectAll = () => box("Select every container shown");
const filter = () => document.querySelector<HTMLInputElement>("input[aria-label='Filter containers']")!;
const chip = (name: string) => Array.from(document.querySelectorAll<HTMLElement>("button[aria-pressed]")).find((b) => b.textContent!.startsWith(name))!;
const drawn = () => Array.from(document.querySelectorAll("[role=checkbox][aria-label^='Select ']"), (b) => b.getAttribute("aria-label")!.slice(7));
const off = (el: HTMLElement | null) => el!.hasAttribute("disabled") || el!.getAttribute("aria-disabled") === "true";
const event = (fake: Fake, action: string, name: string) =>
  act(async () => {
    for (const push of fake.server.dockerPush.events) push([{ kind: "container", action, id: "x", name, attributes: {}, timeMs: Date.now() }]);
  });
const many = (n: number, patch: Partial<ContainerRow> = {}) => Array.from({ length: n }, (_, i) => fakeContainer(`job-${String(i).padStart(5, "0")}`, patch));

describe("the State column", () => {
  const FORMS: [Partial<ContainerRow> & { status: string }, string, string][] = [
    [{ state: "running", status: "Up 3 hours" }, "Running · 3 hours", "Đang chạy · 3 giờ"],
    [{ state: "running", status: "Up 9 seconds (health: starting)", health: "starting" }, "Running · starting · 9 seconds", "Đang chạy · đang kiểm tra · 9 giây"],
    [{ state: "running", status: "Up 3 hours (healthy)", health: "healthy" }, "Running · healthy · 3 hours", "Đang chạy · khoẻ · 3 giờ"],
    [{ state: "running", status: "Up 3 hours (unhealthy)", health: "unhealthy" }, "Running · unhealthy · 3 hours", "Đang chạy · không khoẻ · 3 giờ"],
    [{ state: "paused", status: "Up 1 minute (Paused)" }, "Paused · 1 minute", "Tạm dừng · 1 phút"],
    // The server gives no exit code for a restarting container: it is in the sentence.
    [{ state: "restarting", status: "Restarting (137) 12 seconds ago" }, "Restarting (137) · 12 seconds ago", "Đang khởi động lại (137) · 12 giây trước"],
    [{ state: "exited", status: "Exited (137) 2 days ago", exitCode: 137 }, "Exited (137) · 2 days ago", "Đã thoát (137) · 2 ngày trước"],
    [{ state: "exited", status: "Exited (0) 8 hours ago", exitCode: 0 }, "Exited (0) · 8 hours ago", "Đã thoát (0) · 8 giờ trước"],
    [{ state: "created", status: "Created" }, "Created", "Đã tạo"],
    [{ state: "dead", status: "Dead" }, "Dead", "Hỏng"],
    [{ state: "removing", status: "Removal In Progress" }, "Removing", "Đang xoá"],
    // Not a count of a unit: Docker's own words.
    [{ state: "running", status: "Up About an hour (healthy)", health: "healthy" }, "Running · healthy · About an hour", "Đang chạy · khoẻ · About an hour"],
    [{ state: "running", status: "Up Less than a second" }, "Running · Less than a second", "Đang chạy · Less than a second"],
    [{ state: "exited", status: "Exited (1) 2 weeks ago", exitCode: 1 }, "Exited (1) · 2 weeks ago", "Đã thoát (1) · 2 weeks ago"],
    [{ state: "running", status: "Since noon" }, "Running · Since noon", "Đang chạy · Since noon"],
  ];
  const rows = FORMS.map(([patch], i) => fakeContainer(`c${String(i).padStart(2, "0")}`, patch));
  const cells = () => Object.fromEntries(Array.from(document.querySelectorAll<HTMLTableRowElement>("tbody tr")).filter((r) => r.cells.length === 6).map((r) => [r.cells[1]!.querySelector("button")!.textContent, r.cells[3]!.textContent]));

  test.each([["en", 1], ["vi", 2]] as const)("every form Docker has, in %s", async (lng, column) => {
    await useLanguage(lng);
    await open("containers", { rows });
    expect(cells()).toEqual(Object.fromEntries(FORMS.map((f, i) => [rows[i]!.name, f[column]])));
  });

  test("a state Docker adds later is shown as it came; danger for unhealthy and a non-zero exit only", async () => {
    expect(stateParts({ state: "hibernating", status: "Hibernating 3 hours" })).toEqual({ state: "hibernating" });
    await open("containers", { rows });
    const red = Array.from(document.querySelectorAll("tbody .text-danger-fg"), (e) => e.textContent!.trim());
    expect(red.sort()).toEqual(["(1)", "(137)", "unhealthy"]);
  });
});

describe("columns", () => {
  const heads = () => Array.from(document.querySelectorAll("th"), (h) => h.textContent);

  test("Containers has five beside the tick box; a kept sort by Service and old widths are dropped", async () => {
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.docker.containers", JSON.stringify([48, 100, 100, 100, 100, 100, 100, 100]));
    await open("containers", { params: { sort: { containers: { column: "service", direction: "descending" } } } });
    expect(heads()).toEqual(["", "Name", "Image", "State", "Ports", "Created"]);
    expect(document.querySelector("th[aria-sort]")).toBeNull();
    expect(document.querySelector("table")!.hasAttribute("data-pinned")).toBe(false);
    expect(await axeViolations()).toEqual([]);
  });

  test("Volumes has no Mountpoint, and a kept sort by it is dropped", async () => {
    await open("volumes", { params: { sort: { volumes: { column: "mountpoint", direction: "descending" } } } });
    expect(heads()).toEqual(["Name", "Driver", "Size", "Used by", "Actions"]);
    expect(document.querySelector("th[aria-sort]")).toBeNull();
  });

  test("an image is cut in its path, then its name; the tag and the digest's tooltip stay", async () => {
    render(<ImageText image="registry.lan:5000/team/api:2026.12@sha256:abc" />);
    const cell = document.querySelector<HTMLElement>("[data-slot=tooltip-trigger], span[tabindex='0']")!;
    const [path, name, tag] = Array.from(cell.children) as HTMLElement[];
    expect([path!.textContent, name!.textContent, tag!.textContent]).toEqual(["registry.lan:5000/team/", "api", ":2026.12"]);
    expect(tag!.classList.contains("shrink-0")).toBe(true);
    expect(path!.classList.contains("shrink-10000")).toBe(true);
    // The digest is not on the screen, so the cell takes the focus to show it.
    expect(cell.tabIndex).toBe(0);
    cleanup();
    render(<ImageText image="registry.lan:5000/team/api" />);
    expect(document.body.textContent).toBe("registry.lan:5000/team/api");
    expect(document.querySelector("[tabindex='0']")).toBeNull();
  });

  test("a State that is not cut has its sentence on hover and is no tab stop; a cut one is", async () => {
    render(<FullText text="Up 3 hours" more="hover"><b>Running</b></FullText>);
    expect(document.querySelector("[tabindex='0']")).toBeNull();
    const cell = document.querySelector("b")!.parentElement!;
    await act(async () => {
      for (const type of ["mouseenter", "mouseover", "mousemove"]) cell.dispatchEvent(new MouseEvent(type, { bubbles: type !== "mouseenter", movementX: 9 }));
    });
    await waitFor(() => document.querySelector("[data-slot=tooltip-content]")?.textContent === "Up 3 hours", "Docker's sentence on hover");
    cleanup();
    const wide = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(100);
    try {
      render(<FullText text="Up 3 hours" more="hover"><b>Running</b></FullText>);
      await settle();
      await act(async () => document.querySelector<HTMLElement>("[tabindex='0']")!.focus());
      await waitFor(() => document.querySelector("[data-slot=tooltip-content]")?.textContent === "Up 3 hours", "Docker's sentence");
    } finally {
      wide.mockRestore();
    }
  });

  test("a network's first subnet, then +n more that takes the focus and lists each with its gateway", async () => {
    await open("networks", {
      before: (fake) => {
        fake.server.dockerNetworks.find((n) => n.name === "shop_default")!.subnets = [{ subnet: "172.18.0.0/16", gateway: "172.18.0.1" }, { subnet: "172.28.0.0/16", gateway: "172.28.0.1" }, { subnet: "fd00:18::/64" }];
      },
    });
    const cell = Array.from(document.querySelectorAll<HTMLTableRowElement>("tbody tr")).find((r) => r.textContent!.includes("shop_default"))!.cells[2]!;
    expect(cell.textContent).toBe("172.18.0.0/16+2 more");
    const more = byText("+2 more", cell)!;
    expect(more.tabIndex).toBe(0);
    await act(async () => more.focus());
    await waitFor(() => document.querySelector("[data-slot=tooltip-content]")?.textContent === "172.18.0.0/16 · 172.18.0.1\n172.28.0.0/16 · 172.28.0.1\nfd00:18::/64", "every subnet");
  });

  test("Used by names one of three in a narrow list, two in a wide one, and both of two", () => {
    const list = ["a", "b", "c"].map((name) => ({ name, state: "running" }));
    const text = (n: number, narrow: boolean) => {
      render(<UsedBy list={list.slice(0, n)} onOpen={() => {}} narrow={narrow} />);
      const out = document.body.textContent;
      cleanup();
      return out;
    };
    expect([text(3, true), text(3, false), text(2, true)]).toEqual(["a+2 more", "ab+1 more", "ab"]);
  });
});

describe("the selection", () => {
  test("Select all takes only what the filter shows; a row the filter hides leaves for good", async () => {
    const { fake } = await open("containers");
    await click(box("Select tty"));
    await type(filter(), "shop");
    // tty is hidden, so nothing is selected and no action is there.
    expect(byRole("button", "Restart")).toBeNull();
    await click(selectAll());
    expect(byText("2 selected")).not.toBeNull();
    await type(filter(), "");
    expect(byText("2 selected")).not.toBeNull();
    expect(box("Select tty")!.getAttribute("aria-checked")).toBe("false");
    await click(byRole("button", "Restart"));
    await waitFor(() => sent(fake, "restart").length === 1, "the restart");
    expect(sent(fake, "restart")[0]!.length).toBe(2);
    expect(sent(fake, "restart")[0]!.some((id) => id.startsWith("tty"))).toBe(false);
  });

  test("a chip drops what it hides, and an event that moves a row out of the chip does too", async () => {
    const { fake } = await open("containers");
    await click(selectAll());
    expect(byText("4 selected")).not.toBeNull();
    await click(chip("Running"));
    // The chip keeps the two that run (the restarting one is a problem, not running).
    const n = document.querySelectorAll("tbody tr[aria-selected=true]").length;
    expect(byText(`${n} selected`)).not.toBeNull();
    expect(n).toBeLessThan(4);
    fake.server.dockerContainers = fake.server.dockerContainers.map((r) => (r.name === "tty" ? { ...r, state: "exited", status: "Exited (0) 1 second ago", exitCode: 0 } : r));
    await event(fake, "die", "tty");
    await waitFor(() => byText(`${n - 1} selected`) !== null, "tty left the selection");
    await click(chip("All"));
    expect(box("Select tty")!.getAttribute("aria-checked")).toBe("false");
    expect(byText(`${n - 1} selected`)).not.toBeNull();
  });

  test("rows of a folded group count as selected", async () => {
    const { fake } = await open("containers");
    await click(byRole("button", "Hide shop"));
    await click(selectAll());
    expect(byText("4 selected")).not.toBeNull();
    await click(byRole("button", "Restart"));
    await waitFor(() => sent(fake, "restart")[0]?.length === 4, "all four");
  });

  test("a failed row the filter hides meanwhile is named, and does not stay selected", async () => {
    const { fake } = await open("containers");
    const tty = fake.server.dockerContainers.find((r) => r.name === "tty")!.id;
    fake.server.dockerRefuse.set(tty, "cannot restart tty: denied");
    const containers = fake.services.client.docker.containers;
    const real = containers.restart.bind(containers);
    let go = () => {};
    vi.spyOn(containers, "restart").mockImplementation((async (input: Parameters<typeof real>[0]) => {
      await new Promise<void>((r) => (go = r));
      return real(input);
    }) as never);
    await click(box("Select tty"));
    await click(byRole("button", "Restart"));
    await type(filter(), "shop");
    await act(async () => go());
    await waitFor(() => byText("Unable to restart tty") !== null, "the failure");
    await type(filter(), "");
    expect(box("Select tty")!.getAttribute("aria-checked")).toBe("false");
  });
});

describe("Compose Down under a filter", () => {
  test("names every container of the project, the ones the filter hides too", async () => {
    await open("containers");
    await type(filter(), "shop-web");
    await click(byRole("button", "Actions for project shop"));
    await click(byRole("menuitem", "Down…"));
    await waitFor(() => byRole("dialog") !== null || byRole("alertdialog") !== null, "the dialog");
    const dialog = (byRole("dialog") ?? byRole("alertdialog"))!;
    expect(dialog.textContent).toContain("shop-web-1");
    expect(dialog.textContent).toContain("shop-worker-1");
  });
});

describe("the limit of 200", () => {
  const WHY = "Actions take at most 200 containers at once.";

  test("201 selected: every action is off, one line says why; 200 are sent", async () => {
    const { fake } = await open("containers", { rows: many(201) });
    await click(selectAll());
    expect(byText("201 selected")).not.toBeNull();
    for (const name of ["Start", "Stop", "Restart", "Remove…"]) {
      expect(off(byRole("button", name))).toBe(true);
      expect(byRole("button", name)!.title).toBe(WHY);
    }
    expect(byText(`${WHY} Narrow the filter or clear some rows.`)).not.toBeNull();
    await click(box("Select job-00000"));
    expect(byText(new RegExp(WHY))).toBeNull();
    await click(byRole("button", "Restart"));
    await waitFor(() => sent(fake, "restart")[0]?.length === 200, "200 sent, those out of view too");
  });

  test("a project's menu: an item that would send 201 is off with the reason under it", async () => {
    const rows = [...many(201, { project: "ci" }), fakeContainer("ci-old", { project: "ci", state: "exited", status: "Exited (0) 2 days ago", exitCode: 0 })];
    const { fake } = await open("containers", { rows });
    await click(byRole("button", "Actions for project ci"));
    await waitFor(() => document.activeElement?.closest("[role=menu]") !== null, "the focus in the menu");
    expect(off(byRole("menuitem", `Stop all…${WHY}`))).toBe(true);
    expect(off(byRole("menuitem", `Restart all…${WHY}`))).toBe(true);
    // Only the one that is stopped is started.
    await click(byRole("menuitem", "Start all"));
    await waitFor(() => sent(fake, "start").length === 1, "the start");
    expect(sent(fake, "start")[0]).toEqual([rows[201]!.id]);
  });

  test("Start all is off the same way with 201 stopped ones", async () => {
    await open("containers", { rows: many(201, { project: "ci", state: "exited", status: "Exited (0) 2 days ago", exitCode: 0 }) });
    await click(byRole("button", "Actions for project ci"));
    expect(off(byRole("menuitem", `Start all${WHY}`))).toBe(true);
  });
});

describe("the focus after an action (note 6)", () => {
  test("the actions go with the selection: the focus is on Select every container shown", async () => {
    const { notices } = await open("containers");
    await click(box("Select tty"));
    await click(byRole("button", "Restart"));
    await waitFor(() => notices.length === 1, "the toast");
    await waitFor(() => document.activeElement === selectAll(), "the focus on the tick box");
  });

  test("the Remove dialog gives it to the same place, and to the filter when no row is left", async () => {
    // As in a browser: the dialog is still there, with the focus, while it closes.
    const animations = Element.prototype.getAnimations;
    Element.prototype.getAnimations = () => [{ finished: new Promise((done) => setTimeout(done, 20)), playState: "running", pending: false } as unknown as Animation];
    onTestFinished(() => void (Element.prototype.getAnimations = animations));
    const gone = (name: string) => fakeContainer(name, { state: "exited", status: "Exited (0) 2 days ago", exitCode: 0 });
    const { notices } = await open("containers", { rows: [gone("old"), gone("older")] });
    // The place it had before: Base UI gives it back there when the button is gone.
    await act(async () => filter().focus());
    await click(box("Select older"));
    await click(byRole("button", "Remove…"));
    await waitFor(() => document.activeElement === byRole("button", "Cancel"), "the focus on Cancel");
    // Safari gives a pressed button no focus: the dialog has it.
    await act(async () => byRole("alertdialog")!.focus());
    await act(async () => void byRole("button", "Remove 1 container")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    await waitFor(() => notices.length === 1 && byRole("alertdialog") === null, "the dialog gone");
    await waitFor(() => document.activeElement === selectAll(), "the focus on Select every container shown");
    await click(selectAll());
    await click(byRole("button", "Remove…"));
    await waitFor(() => document.activeElement === byRole("button", "Cancel"), "the focus on Cancel");
    await click(byRole("button", "Remove 1 container"));
    await waitFor(() => notices.length === 2 && byText("No containers on this host.") !== null, "the empty list");
    await waitFor(() => document.activeElement === filter(), "the focus on the filter");
  });

  test("Cancel gives it back to Remove…; a failed action keeps it on its button", async () => {
    const { fake } = await open("containers");
    fake.server.dockerRefuse.set(fake.server.dockerContainers.find((r) => r.name === "tty")!.id, "denied");
    await click(box("Select tty"));
    await click(byRole("button", "Remove…"));
    await waitFor(() => document.activeElement === byRole("button", "Cancel"), "the focus on Cancel");
    await click(byRole("button", "Cancel"));
    await waitFor(() => document.activeElement === byRole("button", "Remove…"), "the focus back on Remove…");
    await click(byRole("button", "Restart"));
    await waitFor(() => byText("Unable to restart tty") !== null, "the failure");
    expect(document.activeElement).toBe(byRole("button", "Restart"));
  });

  test("Cancel after the selected container went away: Remove… is gone, so the focus is on the tick box", async () => {
    const { fake } = await open("containers");
    await click(box("Select tty"));
    await click(byRole("button", "Remove…"));
    await waitFor(() => document.activeElement === byRole("button", "Cancel"), "the focus on Cancel");
    fake.server.dockerContainers = fake.server.dockerContainers.filter((r) => r.name !== "tty");
    await event(fake, "destroy", "tty");
    await waitFor(() => box("Select tty") === null, "tty gone from the list");
    await click(byRole("button", "Cancel"));
    await waitFor(() => document.activeElement === selectAll(), "the focus on the tick box");
  });

  test("unticking the last row leaves the focus on its box", async () => {
    await open("containers");
    await click(box("Select tty"));
    await click(box("Select tty"));
    expect(document.activeElement).toBe(box("Select tty"));
  });
});

describe("a project's Containers", () => {
  test("the actions are in the project's header, left of Compose; leaving the view clears the selection", async () => {
    const { fake } = await open("project", { params: { project: "shop", view: "containers" } });
    await click(box("Select shop-web-1"));
    const header = document.querySelector("header")!;
    const labels = Array.from(header.querySelectorAll("button"), (b) => b.textContent!.trim());
    expect(labels).toEqual(["Start", "Stop", "Restart", "Remove…", "Compose"]);
    expect(document.querySelector("[role=group][aria-label='Filters and actions']")!.querySelector("button:not([aria-pressed])[type=button]:not([hidden])")).toBeNull();
    await click(byRole("button", "Restart", header));
    await waitFor(() => sent(fake, "restart").length === 1, "the restart");
    await waitFor(() => document.activeElement === selectAll(), "the focus on the tick box");
    await click(box("Select shop-web-1"));
    await click(byRole("tab", /^Logs/));
    expect(byRole("button", "Restart")).toBeNull();
    await click(byRole("tab", /^Containers/));
    await waitFor(() => box("Select shop-web-1") !== null, "the list again");
    expect(box("Select shop-web-1")!.getAttribute("aria-checked")).toBe("false");
  });
});

describe("long lists", () => {
  test("10,000 containers: only the rows in view are in the page, the count is the whole one", async () => {
    await open("containers", { rows: many(10_000) });
    expect(document.querySelectorAll("tbody tr").length).toBeLessThan(80);
    // The group row, the header and the containers.
    expect(document.querySelector("table")!.getAttribute("aria-rowcount")).toBe("10002");
    expect(byText("build-host · 10,000 containers · 10,000 running")).not.toBeNull();
    await type(filter(), "job-0000");
    expect(byText("10 of 10,000 containers")).not.toBeNull();
    expect(drawn().filter((n) => n.startsWith("job-"))).toHaveLength(10);
  });

  test("folding the group that makes the list long keeps the focus on its button", async () => {
    await open("containers", { rows: many(300, { project: "ci" }) });
    const fold = byRole("button", "Hide ci")!;
    await act(async () => fold.focus());
    await click(fold);
    expect(document.activeElement).toBe(byRole("button", "Show ci"));
  });

  test.each(["images", "volumes", "networks"] as const)("%s past 200 are drawn the same way", async (kind) => {
    const more = <T extends object>(list: T[], key: keyof T) => {
      const like = list.at(-1)!;
      list.push(...Array.from({ length: 300 }, (_, i) => ({ ...like, [key]: `x${i}` })));
    };
    await open(kind, { before: ({ server }) => (kind === "images" ? more(server.dockerImages, "id") : kind === "volumes" ? more(server.dockerVolumes, "name") : more(server.dockerNetworks, "id")) });
    if (kind === "images") await click(byRole("checkbox", /^Show dangling/));
    expect(Number(document.querySelector("table")!.getAttribute("aria-rowcount"))).toBeGreaterThan(300);
    expect(document.querySelectorAll("tbody tr").length).toBeLessThan(80);
  });
});

describe("a failed read (note 11)", () => {
  // The server's own texts (server/src/tools/docker).
  const tool = (kind: ToolErrorKind, message: string, more: object = {}) => new RpcError("Unavailable", message, { correlation_id: "corr-1", details: { kind, system: "docker", message, retryable: true, ...more } });
  const failing = (error: RpcError, kind: "containers" | "images" | "volumes" | "networks" = "containers") => (fake: Fake) => void vi.spyOn(fake.services.client.docker[kind], "list").mockRejectedValue(error);
  const FORBIDDEN = "SSH works, Docker's socket does not: /var/run/docker.sock is there, but deploy cannot read and write it. Add deploy to the docker group (`sudo usermod -aG docker deploy`) and connect again.";

  test.each([
    ["Connect", "nothing listens on /var/run/docker.sock: is Docker running?", "Check that Docker is running on build-host."],
    ["Connect", "build-host answers, but did not open /var/run/docker.sock within 10 s: is Docker's socket busy?", "Check that Docker is running on build-host."],
    ["Connect", "Docker did not answer /containers/json within 30 s", "Docker on build-host is slow to answer. Try again in a moment."],
    ["Connect", "10.0.0.7:2376 did not answer within 5 s", "Docker on build-host is slow to answer. Try again in a moment."],
    ["Forbidden", FORBIDDEN, "The account this connection signs in with is not allowed to use Docker on build-host."],
  ] as const)("%s, %s", async (kind, message, advice) => {
    const { fake } = await open("containers", { before: failing(tool(kind, message)) });
    const alert = document.querySelector<HTMLElement>("[role=alert]")!;
    expect(byText("Unable to read the containers", alert)).not.toBeNull();
    expect(byText(advice, alert)).not.toBeNull();
    const details = alert.querySelector("details")!;
    // A refusal's message has the fix, so it is open.
    expect(details.open).toBe(kind === "Forbidden");
    expect(details.querySelector("[lang=en]")!.textContent).toBe(message);
    expect(details.textContent).toContain("corr-1");
    // Nothing was read: no filters, no count, no Live badge, no footer.
    expect(filter()).toBeNull();
    expect(byText("Live")).toBeNull();
    expect(await axeViolations()).toEqual([]);
    vi.restoreAllMocks();
    await click(byRole("button", "Retry", alert));
    await waitFor(() => box("Select tty") !== null, "the list after Retry");
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(fake.server.calls.some((c) => c.procedure === "docker.containers.list")).toBe(true);
  });

  test("in Vietnamese the title and the advice are ours and the message stays Docker's", async () => {
    await useLanguage("vi");
    await open("images", { before: failing(tool("Connect", "nothing listens on it"), "images") });
    expect(byText("Không đọc được các image")).not.toBeNull();
    expect(byText("Kiểm tra xem Docker có đang chạy trên build-host không.")).not.toBeNull();
    expect(byText("nothing listens on it")!.lang).toBe("en");
  });

  test.each([
    ["another kind", tool("Tls", "the certificate is not trusted")],
    ["an SSH hop", tool("Connect", "bastion did not answer within 10 s", { hop: { index: 0, name: "bastion" } })],
    ["no answer from the server", new RpcError("Unavailable", "connection closed", { retryable: true, local: true })],
  ])("%s keeps its own message as the title", async (_, error) => {
    await open("volumes", { before: failing(error, "volumes") });
    const alert = document.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain(error.message);
    expect(alert.textContent).not.toContain("Unable to read the volumes");
  });

  test("after a good read the rows stay, with the time they are from and Retry", async () => {
    const { fake } = await open("networks");
    expect(byText("Live")).not.toBeNull();
    failing(tool("Connect", "Docker did not answer /networks within 30 s"), "networks")(fake);
    await click(byRole("button", "Refresh"));
    await waitFor(() => byText(/^Unable to update, showing /) !== null, "the failed refresh");
    expect(byText("Docker did not answer /networks within 30 s")).not.toBeNull();
    expect(document.querySelector("table")).not.toBeNull();
    expect(byText("Live")).toBeNull();
    vi.restoreAllMocks();
    await click(byRole("button", "Retry"));
    await waitFor(() => document.querySelector("[role=alert]") === null, "read again");
    expect(byText("Live")).not.toBeNull();
  });

  test("a refresh the person may not do any more says so, not that the rows are old", async () => {
    const { fake } = await open("networks");
    failing(new RpcError("PermissionDenied", "permission denied", { details: { perm: "docker.read", target: { kind: "profile", id: "01D" }, reason: "missing" } }), "networks")(fake);
    await click(byRole("button", "Refresh"));
    await waitFor(() => document.querySelector("[role=alert]") !== null, "the refusal");
    expect(document.querySelector("[role=alert]")!.textContent).toBe("permission denied");
  });
});
