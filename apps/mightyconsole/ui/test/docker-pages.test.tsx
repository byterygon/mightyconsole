// The pages of a Docker image, volume and network (TSK-372, mockup docker-guidelines i-one, v-one,
// n-one, build notes 9 to 12 and 16) against the fake host: the facts, the links there and back, an
// image followed by its tag or kept by its ID, a container whose tag has moved, driver options that
// are nowhere in the page until shown, the states (failed, stale, gone, empty), Remove from the page.
import { RpcError } from "@byterygon/ambidex";
import { useState, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { NoticeContext, type Notice } from "@/app/page";
import type { ProfileRecord } from "@/profiles/record";
import { ContainerTab } from "@/tools/docker/ContainerTab";
import { dockerTool } from "@/tools/docker";
import { ImageTab } from "@/tools/docker/ImageTab";
import { ImagesTab } from "@/tools/docker/ImagesTab";
import { NetworkTab } from "@/tools/docker/NetworkTab";
import { NetworksTab } from "@/tools/docker/NetworksTab";
import { VolumesTab } from "@/tools/docker/VolumesTab";
import { VolumeTab } from "@/tools/docker/VolumeTab";
import { profile as schema } from "@/tools/docker/profile";
import type { TabProps } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { act, axeViolations, byRole, byText, cleanup, click, key, render, settle, type, waitFor } from "./support/render";

type Fake = ReturnType<typeof createFakeServices>;

const written = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  written.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: written } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SHOP_API = `sha256:${"a1".padEnd(64, "0")}`;
const ALPINE = `sha256:${"b2".padEnd(64, "0")}`;
const JQ = `sha256:${"c3".padEnd(64, "0")}`;
const BUSYBOX = `sha256:${"d4".padEnd(64, "0")}`;
const short = (id: string) => `${id.slice(0, 19)}…`;
const OPTIONS = { type: "cifs", device: "//files.example/reports-share", o: "username=reports,password=example-only" };

async function open(Tab: ComponentType<TabProps>, kind: string, id: string | undefined, before: (fake: Fake) => void = () => {}) {
  const fake = createFakeServices();
  const profileId = await fake.storeProfile("docker", "build-host", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
  const { connId } = await fake.services.client.docker.connect({ profileId });
  before(fake);
  const profile: ProfileRecord = { id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() };
  const go = vi.fn();
  const navigate = vi.fn();
  const notices: Notice[] = [];
  const props = (more: { id?: string | undefined; connId?: string } = {}): TabProps => ({
    tab: { id: "t", tool: "docker", profileId: "01D", title: "", pinned: false, kind, params: (more.id ?? id) === undefined ? {} : { id: more.id ?? id } },
    profile,
    connId: more.connId ?? connId,
    client: fake.services.client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    go,
    navigate,
  });
  let set!: (p: TabProps) => void;
  const Host = () => {
    const [p, setP] = useState(props);
    set = setP;
    return (
      <NoticeContext.Provider value={(n) => notices.push(n)}>
        <Tab {...p} />
      </NoticeContext.Provider>
    );
  };
  const { container } = render(<Host />);
  await settle();
  return { fake, go, navigate, notices, container, show: (more: { id?: string; connId?: string }) => act(async () => set(props(more))) };
}

const calls = (fake: Fake, procedure: string) => fake.server.calls.filter((c) => c.procedure === procedure).map((c) => c.input as Record<string, unknown>);
const titled = (text: string) => byText(text, document.querySelector("header")!) !== null;
const link = (name: string | RegExp) => byRole("link", name) ?? byRole("button", name);
/** The value beside a fact's term. */
const fact = (term: string) => [...document.querySelectorAll("dt")].find((d) => d.textContent === term)?.nextElementSibling?.textContent;
const event = (fake: Fake, kind: string, action: string, name: string) =>
  act(async () => {
    for (const push of fake.server.dockerPush.events) push([{ kind, action, id: "x", name, attributes: {}, timeMs: Date.now() }]);
  });
const live = (fake: Fake) => waitFor(() => fake.server.dockerPush.events.length > 0 && byText("Live") !== null, "the page live");
const goesTo = (go: ReturnType<typeof vi.fn>, kind: string, params: object) => expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ kind, params }), expect.anything());

const PAGES = [
  { what: "image", Tab: ImageTab, id: "alpine:3.21", list: "images", back: "Back to Images", unreadable: "Unable to read the image alpine:3.21" },
  { what: "volume", Tab: VolumeTab, id: "old-cache", list: "volumes", back: "Back to Volumes", unreadable: "Unable to read the volume old-cache" },
  { what: "network", Tab: NetworkTab, id: "batch", list: "networks", back: "Back to Networks", unreadable: "Unable to read the network batch" },
] as const;
const drop = (fake: Fake) => {
  fake.server.dockerImages = fake.server.dockerImages.filter((i) => i.id !== ALPINE);
  fake.server.dockerVolumes = fake.server.dockerVolumes.filter((v) => v.name !== "old-cache");
  fake.server.dockerNetworks = fake.server.dockerNetworks.filter((n) => n.name !== "batch");
};

describe("the states of a page", () => {
  test.each(PAGES)("$what: loading, then live; an event reads it again; no axe violations", async ({ what, Tab, id, list }) => {
    let answer!: () => void;
    const { fake, container } = await open(Tab, `docker.${what}`, id, (f) => {
      const api = f.services.client.docker[list] as unknown as { inspect(input: unknown): Promise<never> };
      const inspect = api.inspect.bind(api);
      vi.spyOn(api, "inspect").mockImplementationOnce(async (input) => {
        await new Promise<void>((r) => (answer = r));
        return inspect(input);
      });
    });
    expect(byRole("status") ?? document.querySelector("[aria-busy=true]")).not.toBeNull();
    expect(byRole("button", "Inspect")).toBeNull();
    await act(async () => answer());
    await live(fake);
    expect(titled(id)).toBe(true);
    expect(await axeViolations(container)).toEqual([]);
    const before = calls(fake, `docker.${list}.inspect`).length;
    await event(fake, "container", "die", "nightly-backup");
    await waitFor(() => calls(fake, `docker.${list}.inspect`).length > before, "read again");
  });

  test.each(PAGES)("$what: a failed first read says so, and Retry reads it", async ({ what, Tab, id, list, unreadable }) => {
    const { fake, container } = await open(Tab, `docker.${what}`, id, (f) => {
      vi.spyOn(f.services.client.docker[list], "inspect").mockRejectedValue(new RpcError("Unavailable", "x", { details: { kind: "Connect", system: "docker", message: "Docker did not answer within 30 s", retryable: true } }));
    });
    await waitFor(() => byText(unreadable) !== null, "the failure");
    expect(byText("Live")).toBeNull();
    expect(byRole("button", "Inspect")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    vi.restoreAllMocks();
    await click(byRole("button", "Retry"));
    await live(fake);
    expect(byRole("alert")).toBeNull();
  });

  test.each(PAGES)("$what: a failed refresh keeps what was read, without Live", async ({ what, Tab, id, list }) => {
    const { fake } = await open(Tab, `docker.${what}`, id);
    await live(fake);
    vi.spyOn(fake.services.client.docker[list], "list").mockRejectedValue(new RpcError("Unavailable", "x", { details: { kind: "Connect", system: "docker", message: "Docker did not answer within 30 s", retryable: true } }));
    await event(fake, what, "update", id);
    await waitFor(() => byText(/^Unable to update, showing /) !== null, "the failed refresh");
    expect(byText("Live")).toBeNull();
    expect(byRole("button", "Inspect")).not.toBeNull();
    expect(byText("Used by")).not.toBeNull();
  });

  test.each(PAGES)("$what: removed elsewhere it is gone, with the way back; made again it returns", async ({ what, Tab, id, list, back }) => {
    const { fake, go, container } = await open(Tab, `docker.${what}`, id);
    await live(fake);
    const { dockerImages, dockerVolumes, dockerNetworks } = fake.server;
    drop(fake);
    await event(fake, what, "destroy", id);
    await waitFor(() => byText(/no longer exists/) !== null, "gone");
    expect(byRole("button", "Inspect")).toBeNull();
    expect(byText("Used by")).toBeNull();
    expect(byRole("alert")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await click(link(back));
    goesTo(go, `docker.${list}`, {});
    Object.assign(fake.server, { dockerImages, dockerVolumes, dockerNetworks });
    await event(fake, what, "create", id);
    await waitFor(() => byText("Used by") !== null, "the page again");
    expect(byText(/no longer exists/)).toBeNull();
  });
});

describe("what was read before it was gone does not come back when a later read fails", () => {
  const down = (fake: Fake) => vi.spyOn(fake.services.client.docker.volumes, "inspect").mockRejectedValue(new RpcError("Unavailable", "x", { details: { kind: "Connect", system: "docker", message: "Docker did not answer within 30 s", retryable: true } }));
  const failed = () => waitFor(() => byRole("alert") !== null, "the failed read");

  test("removed elsewhere", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "old-cache");
    await live(fake);
    drop(fake);
    await event(fake, "volume", "destroy", "old-cache");
    await waitFor(() => byText(/no longer exists/) !== null, "gone");
    down(fake);
    await event(fake, "volume", "create", "another");
    await failed();
    expect(byText("Used by")).toBeNull();
  });

  test("removed from the page", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "old-cache");
    await live(fake);
    await click(byRole("button", "Actions for old-cache"));
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    await type(document.querySelector<HTMLInputElement>("[role=alertdialog] input")!, "old-cache");
    down(fake);
    await click(byRole("button", "Remove volume"));
    await failed();
    expect(byText("Used by")).toBeNull();
  });
});

describe("reads", () => {
  test("made again while the read that misses it is under way: the read after it shows it", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "old-cache");
    await live(fake);
    const volumes = fake.services.client.docker.volumes;
    const inspect = volumes.inspect.bind(volumes);
    const answers: (() => void)[] = [];
    vi.spyOn(volumes, "inspect").mockImplementation((async (input: Parameters<typeof inspect>[0]) => {
      const first = answers.length === 0;
      await new Promise<void>((r) => answers.push(r));
      if (first) throw new RpcError("NotFound", "no such volume", { details: { kind: "NotFound", system: "docker", message: "no such volume", retryable: false, resource: "volume" } });
      return inspect(input);
    }) as never);
    await event(fake, "volume", "destroy", "old-cache");
    await waitFor(() => answers.length === 1, "the read");
    await event(fake, "volume", "create", "old-cache");
    await act(async () => void (await new Promise((r) => setTimeout(r, 350))));
    await act(async () => answers[0]!());
    await waitFor(() => answers.length === 2 && byText(/no longer exists/) !== null, "gone, and the next read");
    await act(async () => answers[1]!());
    await waitFor(() => byText("Used by") !== null, "the page again");
  });

  test("a read begun before Remove does not bring the thing back", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "old-cache");
    await live(fake);
    const volumes = fake.services.client.docker.volumes;
    const list = volumes.list.bind(volumes);
    const answers: (() => void)[] = [];
    vi.spyOn(volumes, "list").mockImplementation((async (input: Parameters<typeof list>[0]) => {
      const out = structuredClone(await list(input));
      await new Promise<void>((r) => answers.push(r));
      return out;
    }) as never);
    await event(fake, "volume", "create", "another");
    await waitFor(() => answers.length === 1, "the read");
    await click(byRole("button", "Actions for old-cache"));
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    await type(document.querySelector<HTMLInputElement>("[role=alertdialog] input")!, "old-cache");
    await click(byRole("button", "Remove volume"));
    await waitFor(() => byText(/no longer exists/) !== null, "gone");
    // Not even while the next read, which will say it is gone, is under way.
    vi.spyOn(volumes, "inspect").mockReturnValue(new Promise(() => {}));
    await act(async () => answers[0]!());
    await settle();
    expect(byText("Used by")).toBeNull();
    expect(byText(/no longer exists/)).not.toBeNull();
  });

  test("a slow host: events during a read are one more read after it, and the page is shown", async () => {
    const answers: (() => void)[] = [];
    const { fake } = await open(VolumeTab, "docker.volume", "old-cache", (f) => {
      const volumes = f.services.client.docker.volumes;
      const list = volumes.list.bind(volumes);
      vi.spyOn(volumes, "list").mockImplementation((async (input: Parameters<typeof list>[0]) => {
        await new Promise<void>((r) => answers.push(r));
        return list(input);
      }) as never);
    });
    const debounced = () => act(async () => void (await new Promise((r) => setTimeout(r, 350))));
    for (let i = 0; i < 2; i++) {
      await event(fake, "volume", "create", `v${i}`);
      await debounced();
    }
    expect(answers).toHaveLength(1);
    await act(async () => answers[0]!());
    await waitFor(() => byText("Used by") !== null, "the page after the first read");
    await waitFor(() => answers.length === 2, "one more read");
    await act(async () => answers[1]!());
    await debounced();
    expect(answers).toHaveLength(2);
  });

  test("another connection is read at once, and the late answer of the first is dropped", async () => {
    const answers = new Map<string, () => void>();
    const { fake, show } = await open(VolumeTab, "docker.volume", "old-cache", (f) => {
      const volumes = f.services.client.docker.volumes;
      const list = volumes.list.bind(volumes);
      vi.spyOn(volumes, "list").mockImplementation((async (input: Parameters<typeof list>[0]) => {
        await new Promise<void>((r) => answers.set(input.connId, r));
        const out = await list(input);
        return { ...out, volumes: out.volumes.map((v) => ({ ...v, driver: input.connId === "other" ? "second" : "first" })) };
      }) as never);
    });
    const [first] = [...answers.keys()];
    fake.server.dockerProfiles.set("other", [...fake.server.dockerProfiles.values()][0]!);
    await show({ connId: "other" });
    await waitFor(() => answers.has("other"), "the read of the other connection");
    await act(async () => answers.get("other")!());
    await waitFor(() => fact("Driver") === "second", "its volume");
    await act(async () => answers.get(first!)!());
    await settle();
    expect(fact("Driver")).toBe("second");
  });
});

describe("an image", () => {
  test("its facts, tags, defaults and users, each a link", async () => {
    const { fake, go } = await open(ImageTab, "docker.image", "ghcr.io/acme/shop-api:2.4.1", (f) => {
      f.server.dockerInspect[SHOP_API] = { Os: "linux", Architecture: "arm64", Variant: "v8", RootFS: { Layers: ["l1", "l2"] }, Config: { Cmd: ["node", "server.js"], ExposedPorts: { "8000/tcp": {} }, Healthcheck: { Test: ["CMD-SHELL", "curl -f localhost"] } } };
    });
    await live(fake);
    expect(fact("Platform")).toBe("linux/arm64/v8");
    expect(fact("Layers")).toBe("2");
    expect(fact("Command")).toBe("node server.js");
    expect(fact("Ports")).toBe("8000/tcp");
    expect(fact("Health check")).toBe("curl -f localhost");
    expect(byText("ghcr.io/acme/shop-api:latest")).not.toBeNull();
    expect(byText("Unused")).toBeNull();
    await click(link("shop-api-1"));
    goesTo(go, "docker.container", { id: "shop-api-1", view: "overview" });
  });

  test("by its tag it follows the tag; by its ID it stays on the image", async () => {
    const moved = (f: Fake) => {
      f.server.dockerImages[1]!.repoTags = [];
      f.server.dockerImages[2]!.repoTags = ["alpine:3.21"];
    };
    const byTag = await open(ImageTab, "docker.image", "alpine:3.21");
    await live(byTag.fake);
    moved(byTag.fake);
    await event(byTag.fake, "image", "tag", "alpine:3.21");
    await waitFor(() => fact("Image ID") === short(JQ), "the image the tag is on now");
    cleanup();
    const byId = await open(ImageTab, "docker.image", ALPINE);
    await live(byId.fake);
    moved(byId.fake);
    await event(byId.fake, "image", "tag", "alpine:3.21");
    await waitFor(() => byText("This image has no tag.") !== null, "the image without its tag");
    expect(fact("Image ID")).toBe(short(ALPINE));
  });

  test("the tag moves while Remove… is open: the dialog about the other image is closed, nothing is sent", async () => {
    const { fake } = await open(ImageTab, "docker.image", "alpine:3.21");
    await live(fake);
    await click(byRole("button", "Actions for alpine:3.21"));
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    // An event that changes nothing here leaves it open.
    const before = calls(fake, "docker.images.inspect").length;
    await event(fake, "image", "pull", "other:1");
    await waitFor(() => calls(fake, "docker.images.inspect").length > before, "read again");
    await settle();
    expect(byRole("alertdialog")).not.toBeNull();
    fake.server.dockerImages[1]!.repoTags = [];
    fake.server.dockerImages[2]!.repoTags = ["alpine:3.21"];
    await event(fake, "image", "tag", "alpine:3.21");
    await waitFor(() => fact("Image ID") === short(JQ), "the image the tag is on now");
    await waitFor(() => byRole("alertdialog") === null, "the dialog closed");
    expect(calls(fake, "docker.images.remove")).toEqual([]);
  });

  test("known only by a digest, the tab takes the page's title", async () => {
    const { fake, navigate } = await open(ImageTab, "docker.image", BUSYBOX);
    await live(fake);
    const { title } = navigate.mock.lastCall![0] as { title: string };
    expect(titled(title)).toBe(true);
    expect(title).toBe("busybox@sha256:a7db");
    expect(navigate).toHaveBeenLastCalledWith({ kind: "docker.image", params: { id: BUSYBOX }, title }, { replace: true });
  });

  test("one Docker's list leaves out still opens, with its containers", async () => {
    const { fake } = await open(ImageTab, "docker.image", BUSYBOX, (f) => {
      const list = f.services.client.docker.images.list;
      vi.spyOn(f.services.client.docker.images, "list").mockImplementation(async (input) => (await list(input)).filter((i) => i.id !== BUSYBOX));
      f.server.dockerContainers.find((c) => c.name === "tty")!.imageId = BUSYBOX;
    });
    await live(fake);
    expect(link("tty")).not.toBeNull();
    expect(link("stopped")).toBeNull();
  });

  test("Remove takes the page's tag off, and the page is gone", async () => {
    const { fake, notices } = await open(ImageTab, "docker.image", "ghcr.io/acme/shop-api:2.4.1", (f) => void (f.server.dockerImages[0]!.usedBy = []));
    await live(fake);
    await click(byRole("button", "Actions for ghcr.io/acme/shop-api:2.4.1"));
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("button", "Remove tag") !== null, "the dialog");
    await click(byRole("button", "Remove tag"));
    await waitFor(() => byText(/no longer exists/) !== null, "gone");
    expect(calls(fake, "docker.images.remove")).toEqual([expect.objectContaining({ ids: ["ghcr.io/acme/shop-api:2.4.1"], force: false })]);
    expect(notices).toHaveLength(1);
  });
});

describe("a volume", () => {
  const withOptions = (f: Fake) => {
    f.server.dockerInspect["shop_pgdata"] = { Options: OPTIONS };
    f.server.dockerInspect["backup-cache"] = { Options: { ...OPTIONS } };
  };
  const inPage = (value: string) => document.documentElement.outerHTML.includes(value);

  test("its mountpoint; used by a container it cannot be removed", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "shop_pgdata");
    await live(fake);
    expect(fact("Mountpoint")).toBe("/var/lib/docker/volumes/shop_pgdata/_data");
    expect(byText("Driver options")).toBeNull();
    await click(byRole("button", "Actions for shop_pgdata"));
    expect(byRole("menuitem", /^Remove….*In use by shop-db-1/)!.getAttribute("aria-disabled")).toBe("true");
  });

  test("removed after its name is typed", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "old-cache");
    await live(fake);
    expect(byText("Unused")).not.toBeNull();
    await click(byRole("button", "Actions for old-cache"));
    await click(byRole("menuitem", /^Remove/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    expect(byRole("button", "Remove volume")!.hasAttribute("disabled")).toBe(true);
    await type(document.querySelector<HTMLInputElement>("[role=alertdialog] input")!, "old-cache");
    await click(byRole("button", "Remove volume"));
    await waitFor(() => byText(/no longer exists/) !== null, "gone");
    expect(calls(fake, "docker.volumes.remove")).toHaveLength(1);
  });

  test("Inspect hides driver options until shown, and again when it is opened again", async () => {
    const { fake } = await open(VolumeTab, "docker.volume", "shop_pgdata", withOptions);
    await live(fake);
    const sheet = async () => {
      await click(byRole("button", "Inspect"));
      await waitFor(() => byRole("tree", "docker volume inspect shop_pgdata") !== null, "the inspect JSON");
      await click(byRole("button", "Expand all"));
    };
    await sheet();
    for (const value of Object.values(OPTIONS)) expect(inPage(value)).toBe(false);
    await click(byRole("button", "Show values"));
    for (const value of Object.values(OPTIONS)) expect(inPage(value)).toBe(true);
    await waitFor(() => document.querySelector("[role=dialog]")?.contains(document.activeElement) === true, "the focus in the sheet");
    await key("Escape");
    await waitFor(() => byRole("tree") === null, "the sheet closed");
    await sheet();
    for (const value of Object.values(OPTIONS)) expect(inPage(value)).toBe(false);
  });

  // The checks are booleans, so a failure prints no value.
  test("driver options are nowhere in the page until shown, one at a time; Copy says no value", async () => {
    const { fake, notices, container } = await open(VolumeTab, "docker.volume", "shop_pgdata", withOptions);
    await live(fake);
    for (const name of Object.keys(OPTIONS)) expect(byRole("button", `Show ${name}`)).not.toBeNull();
    for (const value of Object.values(OPTIONS)) expect(inPage(value)).toBe(false);
    expect(await axeViolations(container)).toEqual([]);

    await click(byRole("button", /^Copy .*\bo\b/));
    expect(written.mock.calls[0]?.[0] === OPTIONS.o).toBe(true);
    expect(notices).toHaveLength(1);
    expect(Object.values(OPTIONS).some((v) => JSON.stringify(notices).includes(v))).toBe(false);
    expect(inPage(OPTIONS.o)).toBe(false);

    await click(byRole("button", "Show o"));
    expect(inPage(OPTIONS.o)).toBe(true);
    expect(inPage(OPTIONS.device)).toBe(false);
    await click(byRole("button", "Hide o"));
    expect(inPage(OPTIONS.o)).toBe(false);
    await click(byRole("button", /Show all/));
    expect(Object.values(OPTIONS).every(inPage)).toBe(true);
  });

  test("another volume, or the same name on another connection, starts hidden", async () => {
    const { fake, show } = await open(VolumeTab, "docker.volume", "shop_pgdata", withOptions);
    await live(fake);
    await click(byRole("button", "Show o"));
    expect(inPage(OPTIONS.o)).toBe(true);
    await show({ id: "backup-cache" });
    await waitFor(() => titled("backup-cache") && byRole("button", "Show o") !== null, "the other volume");
    expect(inPage(OPTIONS.o)).toBe(false);
    await click(byRole("button", "Show o"));
    fake.server.dockerProfiles.set("other", [...fake.server.dockerProfiles.values()][0]!);
    await show({ id: "backup-cache", connId: "other" });
    await waitFor(() => calls(fake, "docker.volumes.inspect").some((c) => c["connId"] === "other") && byRole("button", "Show o") !== null, "the other connection");
    expect(inPage(OPTIONS.o)).toBe(false);
  });
});

describe("a network", () => {
  test("every subnet with its gateway, and the containers' addresses", async () => {
    const { fake, go } = await open(NetworkTab, "docker.network", "shop_default", (f) => {
      f.server.dockerNetworks[3]!.subnets = [{ subnet: "172.18.0.0/16", gateway: "172.18.0.1" }, { subnet: "2001:db8::/64", gateway: "2001:db8::1" }];
      f.server.dockerNetworks[3]!.usedBy.push({ name: "stopped", state: "exited" });
      f.server.dockerInspect["shop_default-id"] = { Containers: { x: { Name: "shop-api-1", IPv4Address: "172.18.0.2/16", IPv6Address: "2001:db8::2/64" } } };
    });
    await live(fake);
    for (const text of ["172.18.0.1", "2001:db8::1", "172.18.0.2", "2001:db8::2"]) expect(byText(text), text).not.toBeNull();
    const cells = [...document.querySelectorAll("table[aria-label='Used by'] tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent).slice(2));
    expect(cells).toEqual([["172.18.0.2", "2001:db8::2"], ["—", "—"]]);
    await click(link("shop"));
    goesTo(go, "docker.project", { project: "shop", view: "logs" });
  });

  test("a predefined one is not called unused, and cannot be removed", async () => {
    const { fake } = await open(NetworkTab, "docker.network", "bridge");
    await live(fake);
    expect(byText("Predefined")).not.toBeNull();
    expect(byText("Unused")).toBeNull();
    await click(byRole("button", "Actions for bridge"));
    expect(byRole("menuitem", /^Remove….*Every engine has bridge/)!.getAttribute("aria-disabled")).toBe("true");
  });

  test("a name the server takes no address for opens by its ID, from the list and from a container", async () => {
    const list = await open(NetworksTab, "docker.networks", undefined, (f) => void (f.server.dockerNetworks[4]!.name = "my net"));
    await waitFor(() => link("my net") !== null, "the networks");
    await click(link("my net"));
    goesTo(list.go, "docker.network", { id: "batch-id" });
    cleanup();
    const container = await open(ContainerTab, "docker.container", "tty", (f) => {
      const containers = f.services.client.docker.containers;
      const inspect = containers.inspect.bind(containers);
      vi.spyOn(containers, "inspect").mockImplementation((async (input: Parameters<typeof inspect>[0]) => {
        const out = await inspect(input);
        return { ...out, overview: { ...out.overview, networks: [{ ...out.overview.networks[0]!, name: "my net" }] }, inspect: { ...out.inspect, NetworkSettings: { Networks: { "my net": { NetworkID: "batch-id" } } } } };
      }) as never);
    });
    await waitFor(() => link("my net") !== null, "the overview");
    await click(link("my net"));
    goesTo(container.go, "docker.network", { id: "batch-id" });
  });

  test("two of one name open by their IDs", async () => {
    const { go } = await open(NetworksTab, "docker.networks", undefined, (f) => void f.server.dockerNetworks.push({ ...f.server.dockerNetworks[4]!, id: "batch-2" }));
    await waitFor(() => link("batch") !== null, "the networks");
    const rows = [...document.querySelectorAll("table[aria-label='Networks'] tbody tr")].filter((r) => r.textContent?.includes("batch"));
    const ids: unknown[] = [];
    for (const r of rows) {
      await click(byRole("link", "batch", r) ?? byRole("button", "batch", r));
      ids.push((go.mock.lastCall![0] as { params: { id: string } }).params.id);
    }
    expect(ids.sort()).toEqual(["batch-2", "batch-id"]);
    await click(link("shop_default"));
    goesTo(go, "docker.network", { id: "shop_default" });
  });
});

describe("the links to the pages", () => {
  test.each(["image", "volume", "network"])("the tree marks the list of an open %s", (what) => {
    const profile = { id: "01D", tool: "docker", version: 1, name: "build-host", createdAt: "x", updatedAt: "x", ...schema.defaults() } as ProfileRecord;
    expect(dockerTool.nodeOfTab!({ kind: `docker.${what}`, params: { id: "x" } }, profile)).toEqual([`01D/${what}s`]);
  });

  test("the lists open a tag by its name, an image without one by its ID, and a volume", async () => {
    const images = await open(ImagesTab, "docker.images", undefined);
    await waitFor(() => byText(/shop-api/) !== null, "the images");
    const row = (text: string) => [...document.querySelectorAll("table[aria-label='Images'] tbody tr")].find((r) => r.textContent?.includes(text))!;
    const nameIn = (r: Element) => r.querySelector("[aria-label^='alpine'], [aria-label^='busybox']");
    await click(nameIn(row("alpine")));
    goesTo(images.go, "docker.image", { id: "alpine:3.21" });
    await click(nameIn(row("busybox")));
    goesTo(images.go, "docker.image", { id: BUSYBOX });
    cleanup();
    const volumes = await open(VolumesTab, "docker.volumes", undefined);
    await waitFor(() => link("old-cache") !== null, "the volumes");
    await click(link("old-cache"));
    goesTo(volumes.go, "docker.volume", { id: "old-cache" });
  });

  const container = (before: (f: Fake) => void) =>
    open(ContainerTab, "docker.container", "tty", (f) => {
      Object.assign(f.server.dockerContainers.find((c) => c.name === "tty")!, { image: "alpine:3.21", imageId: ALPINE });
      before(f);
    });

  test("a container opens its image by the tag, its network and its volume", async () => {
    const { fake, go } = await container(() => {});
    await waitFor(() => calls(fake, "docker.images.inspect").length > 0, "the tag checked");
    await settle();
    await click(link("alpine:3.21"));
    goesTo(go, "docker.image", { id: "alpine:3.21" });
    await click(link("shop_default"));
    goesTo(go, "docker.network", { id: "shop_default" });
    await click(link("shop_media"));
    goesTo(go, "docker.volume", { id: "shop_media" });
  });

  test.each<[string, (f: Fake) => void]>([
    ["moved to another image", (f) => ((f.server.dockerImages[1]!.repoTags = []), void (f.server.dockerImages[2]!.repoTags = ["alpine:3.21"]))],
    ["is gone", (f) => void (f.server.dockerImages[1]!.repoTags = [])],
    ["could not be checked", (f) => void vi.spyOn(f.services.client.docker.images, "inspect").mockRejectedValue(new RpcError("Unavailable", "x", {}))],
  ])("a container whose tag %s opens the image it runs", async (_, before) => {
    const { go } = await container(before);
    await waitFor(() => link("alpine:3.21") !== null, "the overview");
    await settle();
    await click(link("alpine:3.21"));
    goesTo(go, "docker.image", { id: ALPINE });
  });

  test("a container's environment: Copy says no value", async () => {
    const { notices } = await container(() => {});
    await waitFor(() => byRole("button", "Show STRIPE_API_KEY") !== null, "the environment");
    await click(byRole("button", /^Copy .*STRIPE_API_KEY/));
    expect(written).toHaveBeenCalledTimes(1);
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(notices).includes("sk_test_hidden")).toBe(false);
    expect(document.documentElement.outerHTML.includes("sk_test_hidden")).toBe(false);
  });
});
