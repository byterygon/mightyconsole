// The NATS tool's first batch in the UI (Mightyconsole spec §6, TSK-85): the profile (defaults,
// validation per authentication, `toConnect` sending only the chosen secret), the module in the
// navigation, the Server screen with the JetStream account, Subscribe (subjects as tags, the queue
// group, the live tail of the messaging core) and Publish (publish, request with the reply beside
// the form, no responders, the send history), against stub clients.
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { RpcError } from "@byterygon/ambidex";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { ProgressBus } from "@/app/progress";
import { loadPersisted, StoreProvider } from "@/app/store";
import type { NatsRequestOutput, NatsServerInfoOutput, TailSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { COLUMNS } from "@/messaging/columns";
import { natsTool } from "@/tools/nats";
import { KvBucketsTab } from "@/tools/nats/KvBuckets";
import { ObjectBucketsTab } from "@/tools/nats/ObjectBuckets";
import { SchemasTab } from "@/tools/nats/SchemasTab";
import { StreamsTab } from "@/tools/nats/StreamsTab";
import { PublishTab, remember, replyText, type SendRecord } from "@/tools/nats/PublishTab";
import { ServerTab, formatSize } from "@/tools/nats/ServerTab";
import { SubscribeTab, subscribeTitle } from "@/tools/nats/SubscribeTab";
import { profile as schema, validatePattern, validateServer, validateSubject } from "@/tools/nats/profile";
import { orderedTools, TOOLS, toolCategory } from "@/tools/registry";
import type { TabProps } from "@/tools/types";
import { messageCall, messageTable } from "./support/messages";
import { stepped } from "./support/stepped";
import { axeViolations, blur, byRole, byText, cleanup, click, editorArea, render, settle, type, waitFor } from "./support/render";

afterEach(cleanup);

function record(patch: { fields?: Record<string, unknown>; secrets?: Record<string, unknown>; extras?: Record<string, unknown> } = {}): ProfileRecord {
  const d = schema.defaults();
  return { id: "01N", tool: "nats", version: 1, name: "edge-nats", createdAt: "x", updatedAt: "x", fields: { ...d.fields, ...patch.fields }, secrets: { ...d.secrets, ...patch.secrets }, extras: { ...d.extras, ...patch.extras } };
}

function props(client: unknown, kind: string, params: Record<string, unknown> = {}, profile = record()): TabProps & { updateProfile: ReturnType<typeof vi.fn> } {
  return {
    tab: { id: "t1", tool: "nats", profileId: "01N", kind, params, title: "t", pinned: false },
    profile,
    connId: "conn-1",
    client: client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    updateProfile: vi.fn(async () => {}),
  };
}

describe("the profile (spec §6.1)", () => {
  // What the server's connect profile holds is tested in server/src/profiles/connect.rs.
  test("defaults are valid and name the local server without credentials", () => {
    const r = record();
    expect(schema.validate(r)).toEqual({});
    expect(r.fields).toMatchObject({ servers: ["nats://127.0.0.1:4222"], auth: "none", inboxPrefix: "_INBOX", requestTimeoutMs: 5000 });
  });

  test("each authentication asks for its own value, typed or stored", () => {
    expect(schema.validate(record({ fields: { auth: "userPassword" } }))).toHaveProperty("user");
    expect(schema.validate(record({ fields: { auth: "token" } }))).toHaveProperty("token");
    expect(schema.validate(record({ fields: { auth: "nkey" }, secrets: { nkeySeed: "SAxyz" } }))["nkeySeed"]).toMatch(/starts with SU/);
    expect(schema.validate(record({ fields: { auth: "creds" }, secrets: { creds: "nope" } }))["creds"]).toMatch(/whole .creds/);
    // A secret stored on the server counts as given (its value is never in the browser).
    expect(schema.validate({ ...record({ fields: { auth: "token" } }), storedSecrets: ["token"] })).toEqual({});
  });

  test("servers, TLS and the timeout are checked", () => {
    expect(validateServer("tls://nats.example:4222")).toBeNull();
    expect(validateServer("127.0.0.1:4222")).toBeNull();
    expect(validateServer("http://x:1")).toMatch(/nats:\/\//);
    expect(schema.validate(record({ fields: { servers: ["nats://a:99999"] } }))["servers"]).toMatch(/port/);
    expect(schema.validate(record({ fields: { tls: { enabled: true, clientCertPem: "PEM" } } }))["tls"]).toMatch(/private key/);
    expect(schema.validate(record({ fields: { requestTimeoutMs: 0 } }))).toHaveProperty("requestTimeoutMs");
  });

  test("subjects: wildcards subscribe, publishing needs a whole subject", () => {
    expect(validatePattern("orders.*.created")).toBeNull();
    expect(validatePattern("orders.>")).toBeNull();
    expect(validatePattern("a.>.b")).toMatch(/last/);
    expect(validatePattern("a..b")).toMatch(/empty/);
    expect(validateSubject("orders.eu.created")).toBeNull();
    expect(validateSubject("orders.*")).toMatch(/Wildcards/);
  });
});

describe("the module (spec §2.2, §6.2)", () => {
  test("NATS is first under Messaging, with its mark; the tree lists the bookmarks", () => {
    expect(TOOLS).toContain(natsTool);
    expect(toolCategory(natsTool)).toBe("Messaging");
    expect(orderedTools(TOOLS)[0]).toBe(natsTool);
    expect(natsTool.mark).toBeDefined();
    const tree = natsTool.sidebarTree({ profile: record({ extras: { subjects: ["orders.>"] } }), connId: "c" });
    expect(tree.map((n) => n.label)).toEqual(["Monitor", "Server", "Subjects", "Streams", "Key-Value", "Object Store", "Services", "Schemas", "Publish"]);
    const subjects = tree[2]!.children!;
    expect(subjects.map((n) => n.label)).toEqual(["Subscribe to…", "orders.>"]);
    expect(subjects[1]!.open).toEqual({ kind: "nats.subscribe", params: { subjects: ["orders.>"] }, title: "Subscribe orders.>" });
    expect(subscribeTitle({ subjects: ["a.>", "b.*"] })).toBe("Subscribe a.> +1");
  });
});

const serverInfo = (patch: Partial<NatsServerInfoOutput> = {}): NatsServerInfoOutput => ({
  server: { serverId: "NCQ4XKZ", serverName: "nats-2", version: "2.12.1", go: "go1.24", host: "0.0.0.0", port: 4222, maxPayload: 1_048_576, proto: 1, clientId: 1182, clientIp: "127.0.0.1", connectUrls: ["nats-1:4222"], headers: true, authRequired: true, tlsRequired: false, jetstream: true, lameDuckMode: false, cluster: "eu" },
  rttMs: 0.6,
  connection: { name: "mightyconsole", servers: ["nats://127.0.0.1:4222"], tls: true, auth: "nkey", state: "connected", inMessages: 10, outMessages: 4, inBytes: 2048, outBytes: 512, connects: 1 },
  jetstream: { memory: 120 * 1024 * 1024, storage: 1900 * 1024 * 1024, streams: 3, consumers: 7, limits: { maxStorage: 10 * 1024 * 1024 * 1024, maxStreams: 50 }, apiTotal: 18204, apiErrors: 2, apiLevel: 4 },
  ...patch,
});

describe("Server (spec §6.3)", () => {
  test("ServerInfo, this connection and the JetStream account as bars", async () => {
    const info = vi.fn(async () => serverInfo());
    const { container } = render(<ServerTab {...props({ nats: { server: { info } } }, "nats.server")} />);
    await waitFor(() => byText("JetStream on") !== null, "the server");
    expect(byText("edge-nats · NATS 2.12.1 · cluster eu · TLS · RTT 0.6 ms")).not.toBeNull();
    expect(byText("1.9 GiB / 10 GiB")).not.toBeNull();
    expect(byText("120 MiB · no limit")).not.toBeNull();
    expect(byText("3 / 50")).not.toBeNull();
    expect(byRole("meter", "Storage")).not.toBeNull();
    // A meter says where a usage stands; one without a limit has no bar.
    expect(byRole("meter", "Streams")?.getAttribute("aria-valuetext")).toBe("3 / 50");
    expect(byRole("meter", "Memory")).toBeNull();
    expect(byText("19 %")).not.toBeNull();
    expect(byRole("button", "Copy server ID")).not.toBeNull();
    expect(info).toHaveBeenCalledWith({ connId: "conn-1" });
    expect(await axeViolations(container)).toEqual([]);
  });

  test("JetStream off says so", async () => {
    const info = async () => serverInfo({ jetstream: null, jetstreamError: "JetStream is not enabled on this server" });
    render(<ServerTab {...props({ nats: { server: { info } } }, "nats.server")} />);
    await waitFor(() => byText("JetStream is not enabled on this server") !== null, "the reason");
    expect(byText("JetStream off")).not.toBeNull();
    expect(formatSize(1_048_576)).toBe("1 MiB");
    expect(formatSize(980)).toBe("980 B");
  });
});

const summary = (patch: Partial<TailSummary> = {}): TailSummary => ({ scanned: 0, matched: 0, dropped: 0, decodeErrors: 0, endReason: "cancelled", lastPositions: [], ...patch });

async function mountWithStore(ui: React.ReactNode) {
  const storage = new MemoryStorage();
  const persisted = await loadPersisted(storage, ["nats"]);
  const services = { decoder: inThreadArrowDecoder(), progress: new ProgressBus() };
  return render(
    <ServicesContext.Provider value={services as never}>
      <StoreProvider persisted={persisted} storage={storage} saveDelayMs={0}>
        {ui}
      </StoreProvider>
    </ServicesContext.Provider>,
  );
}

describe("Subscribe (spec §6.3)", () => {
  test("subjects as tags and a queue group; the live tail shows subject, reply and value", async () => {
    const built = messageCall(
      messageTable([
        { subject: "orders.eu.created", value: '{"id":1}', replyTo: "_INBOX.r1" },
        { subject: "orders.us.created", value: "plain", codec: "utf8" },
      ]),
      summary({ scanned: 2, matched: 2 }),
      { endless: true },
    );
    const subscribe = vi.fn(() => built.call);
    const check = vi.fn(async () => ({ ok: true, errors: [] }));
    const p = props({ nats: { core: { subscribe } }, messaging: { filter: { check } } }, "nats.subscribe", { subjects: ["orders.>"] }, record({ extras: { subjects: ["payments.*"] } }));
    const { container } = await mountWithStore(<SubscribeTab {...p} />);
    const tags = () => Array.from(document.querySelectorAll("ul[aria-label='Subjects'] li")).map((li) => li.textContent);
    expect(tags()).toEqual(["orders.>"]);
    // A bookmark adds a tag; a typed pattern too; a bad one is refused.
    await click(byRole("button", "payments.*"));
    const add = byRole("textbox", "Subjects: add") as HTMLInputElement;
    await type(add, "a.>.b");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor(() => byText(/> comes last/) !== null, "the refused pattern");
    await type(add, "lab.*");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor(() => byRole("button", "Remove lab.*") !== null, "the new tag");
    await click(byRole("button", "Remove lab.*"));
    await type(byRole("textbox", "Queue group") as HTMLInputElement, "workers");
    await click(byRole("button", "Start"));
    await waitFor(() => byText("orders.us.created") !== null, "the rows");
    expect(subscribe).toHaveBeenCalledTimes(1);
    const [input] = subscribe.mock.calls[0]! as unknown as [Record<string, unknown>];
    expect(input).toMatchObject({ connId: "conn-1", subjects: ["orders.>", "payments.*"], queueGroup: "workers" });
    expect(COLUMNS.nats).toEqual(["timestamp", "subject", "replyTo", "payloadSize", "payloadCodec", "payloadText"]);
    // Bookmarking saves the subjects not saved yet.
    await click(byRole("button", "Bookmark subject"));
    const change = p.updateProfile.mock.calls[0]![0] as (r: ProfileRecord) => ProfileRecord;
    expect(change(p.profile).extras["subjects"]).toEqual(["payments.*", "orders.>"]);
    expect(await axeViolations(container)).toEqual([]);
    await click(byRole("button", "Stop"));
  });
});

const reply = (patch: Partial<NatsRequestOutput["reply"]> = {}): NatsRequestOutput => ({
  reply: { source: "_INBOX.x.1", subject: "_INBOX.x.1", timestampUs: 0, timestampKind: "received", headers: [{ name: "Lab-Service", value: "echo", encoding: "text" }], payloadRaw: btoa('{"ok":true}'), payloadSize: 11, payloadTruncated: false, payloadText: '{"ok":true}', payloadCodec: "json", ...patch },
  elapsedMs: 12.3,
  bytes: 11,
});

describe("Publish (spec §6.3)", () => {
  const clientWith = (core: Record<string, unknown>) => ({
    nats: { core },
    messaging: { encode: vi.fn(async () => ({ bytes: "", size: 0 })), schemas: { inspect: vi.fn() } },
  });

  test("publishes with headers and a reply subject; the send goes in the history", async () => {
    const publish = vi.fn(async () => ({ bytes: 9 }));
    const p = props(clientWith({ publish }), "nats.publish");
    const { container } = render(<PublishTab {...p} />);
    await type(byRole("textbox", "Subject") as HTMLInputElement, "orders.eu.created");
    await type(byRole("textbox", "Reply subject") as HTMLInputElement, "lab.reply");
    await click(byRole("button", "Send"));
    await waitFor(() => byText("Published 9 bytes on orders.eu.created.") !== null, "the result");
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ connId: "conn-1", subject: "orders.eu.created", replyTo: "lab.reply", headers: [], payload: { codec: "json", text: "{\n  \n}" } }));
    expect(byText(/9 B published/)).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  test("an empty or wildcard subject is refused before sending", async () => {
    const publish = vi.fn();
    render(<PublishTab {...props(clientWith({ publish }), "nats.publish")} />);
    await click(byRole("button", "Send"));
    await waitFor(() => byText("A subject is required.") !== null, "the empty subject");
    await type(byRole("textbox", "Subject") as HTMLInputElement, "orders.*");
    await click(byRole("button", "Send"));
    await waitFor(() => byText(/Wildcards/) !== null, "the refusal");
    expect(publish).not.toHaveBeenCalled();
  });

  test("request: the reply beside the form; no responders said plainly; Use again restores the send", async () => {
    let answer: () => Promise<NatsRequestOutput> = async () => reply();
    const request = vi.fn(() => answer());
    const p = props(clientWith({ request }), "nats.publish", { mode: "request", subject: "lab.echo" });
    const { container } = render(<PublishTab {...p} />);
    await click(byRole("button", "Send"));
    await waitFor(() => byText("12 ms") !== null, "the reply");
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ subject: "lab.echo", timeoutMs: 5000 }), { timeoutMs: 10_000 });
    expect(byText("Lab-Service")).not.toBeNull();
    expect(byRole("region", "Reply payload")?.textContent ?? "").toContain('"ok": true');
    expect(await axeViolations(container)).toEqual([]);

    answer = async () => {
      throw new RpcError("Unavailable", "No responders on lab.nobody", { details: { kind: "Remote", system: "nats", message: "No responders on lab.nobody", remote: { code: "no_responders" }, retryable: false } });
    };
    await type(byRole("textbox", "Subject") as HTMLInputElement, "lab.nobody");
    await click(byRole("button", "Send"));
    await waitFor(() => byRole("alert") !== null, "the failure");
    expect(byRole("alert")?.textContent).toBe("No responders on lab.nobody");
    // The form is kept, and both sends are in the history, newest first.
    expect((byRole("textbox", "Subject") as HTMLInputElement).value).toBe("lab.nobody");
    const items = Array.from(document.querySelectorAll("section[aria-label='Send history'] li")).map((li) => li.textContent ?? "");
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("No responders");
    await click(byRole("button", /^Use again: lab\.echo/));
    expect((byRole("textbox", "Subject") as HTMLInputElement).value).toBe("lab.echo");
    expect(editorArea("Payload")).not.toBeNull();
  });

  test("publish to stream: the ack beside the form, a duplicate in amber, a refusal in words", async () => {
    const ack = { stream: "ORDERS", sequence: 2326625, duplicate: false, elapsedMs: 4.2, bytes: 5 };
    let answer: () => Promise<typeof ack> = async () => ack;
    const publish = vi.fn(() => answer());
    const list = vi.fn(async () => [{ name: "ORDERS", allowMessageTtl: false }]);
    const p = props({ ...clientWith({}), nats: { core: {}, js: { publish, streams: { list } } } }, "nats.publish", { mode: "stream", subject: "orders.paid" });
    const { container } = render(<PublishTab {...p} />);
    await click(byRole("button", "Send"));
    await waitFor(() => byText(/Stored in ORDERS at sequence 2,?326,?625/) !== null, "the ack");
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ connId: "conn-1", subject: "orders.paid" }), { timeoutMs: 10_000 });
    expect(await axeViolations(container)).toEqual([]);

    answer = async () => ({ ...ack, duplicate: true });
    await click(byRole("button", "Send"));
    await waitFor(() => byText("Duplicate: nothing new was stored") !== null, "the duplicate");

    answer = async () => {
      throw new RpcError("Unavailable", "No stream takes this subject", { details: { kind: "Remote", system: "nats", message: "No stream takes this subject", remote: { code: "no_responders" }, retryable: false } });
    };
    await click(byRole("button", "Send"));
    await waitFor(() => byText("No stream takes this subject") !== null, "the refusal");
  });

  test("publish to stream: the TTL field only where the stream allows it, sent as Nats-TTL", async () => {
    const ack = { stream: "SESSIONS", sequence: 88412, duplicate: false, elapsedMs: 3, bytes: 5 };
    const publish = vi.fn(async () => ack);
    const list = vi.fn(async ({ subject }: { subject: string }) => [subject.startsWith("sessions.") ? { name: "SESSIONS", allowMessageTtl: true } : { name: "ORDERS", allowMessageTtl: false }]);
    const p = props({ ...clientWith({}), nats: { core: {}, js: { publish, streams: { list } } } }, "nats.publish", { mode: "stream", subject: "orders.paid" });
    render(<PublishTab {...p} />);
    await waitFor(() => byText("ORDERS does not allow per-message TTL, so there is no TTL field.") !== null, "the reason");
    expect(document.querySelector("input[aria-label='Delete after (TTL)']")).toBeNull();
    await type(byRole("textbox", "Subject") as HTMLInputElement, "sessions.u-1042");
    await waitFor(() => document.querySelector("input[aria-label='Delete after (TTL)']") !== null, "the TTL field");
    await type(document.querySelector("input[aria-label='Delete after (TTL)']") as HTMLInputElement, "30m");
    await click(byRole("button", "Send"));
    await waitFor(() => publish.mock.calls.length > 0, "the send");
    const sent = publish.mock.calls[0] as unknown as [{ headers: { key: string; value: string }[] }];
    expect(sent[0].headers).toContainEqual({ key: "Nats-TTL", value: "1800", encoding: "text" });
  });

  test("history keeps the last 20; reply text is pretty JSON or the bytes as text", () => {
    let h: SendRecord[] = [];
    for (let i = 0; i < 25; i += 1) h = remember(h, { id: i, at: new Date(0), mode: "publish", subject: `s.${i}`, replyTo: "", timeoutMs: 1, draft: { key: null, headers: [], value: { codec: "utf8", text: "" } }, outcome: "", ok: true });
    expect(h).toHaveLength(20);
    expect(h[0]!.subject).toBe("s.24");
    expect(replyText(reply().reply)).toEqual({ text: '{\n  "ok": true\n}', json: true });
    const { payloadText: _drop, ...noText } = reply({ payloadRaw: btoa("hi"), payloadCodec: "hex" }).reply;
    expect(replyText(noText as NatsRequestOutput["reply"])).toEqual({ text: "hi", json: false });
  });
});

// TSK-208: a click or a palette entry is a step in the mounted tab, so the screen follows its place.
describe("a step of the mounted tab (DOC-21 §3.2.1)", () => {
  const tags = () => Array.from(document.querySelectorAll("ul[aria-label='Subjects'] li")).map((li) => li.textContent);
  const queue = () => byRole("textbox", "Queue group") as HTMLInputElement;
  const addSubject = async (subject: string) => {
    const add = byRole("textbox", "Subjects: add") as HTMLInputElement;
    await type(add, subject);
    await act(async () => void add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  };
  const subscription = async () => {
    const built = messageCall(messageTable([{ subject: "orders.eu.created", value: "x", codec: "utf8" }]), summary({ scanned: 1, matched: 1 }), { endless: true });
    const subscribe = vi.fn(() => built.call);
    const screen = stepped(SubscribeTab, props({ nats: { core: { subscribe } }, messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) } } }, "nats.subscribe", { subjects: ["orders.>"] }));
    await mountWithStore(screen.element);
    return { ...screen, subscribe };
  };

  test("Subscribe shows the subject clicked, also after its own subjects were edited", async () => {
    const screen = await subscription();
    await screen.step({ subjects: ["payments.*"] });
    expect(tags()).toEqual(["payments.*"]);
    await addSubject("lab.*");
    await type(queue(), "workers");
    await blur(queue());
    expect(screen.seen.params).toEqual({ subjects: ["payments.*", "lab.*"], queueGroup: "workers" });
    // The same node again.
    await screen.step({ subjects: ["payments.*"] });
    expect(tags()).toEqual(["payments.*"]);
    expect(queue().value).toBe("");
  });

  test("a running subscription survives an equal place and stops on another one, which starts idle", async () => {
    const screen = await subscription();
    await click(byRole("button", "Start"));
    await waitFor(() => byText("orders.eu.created") !== null, "the rows");
    // A tag cannot be removed while its subscription runs.
    const running = (subject: string) => (byRole("button", `Remove ${subject}`) as HTMLButtonElement).disabled;
    await screen.step({ subjects: ["orders.>"] });
    expect(running("orders.>")).toBe(true);
    expect(byText("orders.eu.created")).not.toBeNull();
    await screen.step({ subjects: ["payments.*"] });
    await settle();
    expect(tags()).toEqual(["payments.*"]);
    expect(byText("orders.eu.created")).toBeNull();
    expect(running("payments.*")).toBe(false);
    expect(screen.subscribe).toHaveBeenCalledTimes(1);
  });

  test("Publish and Request follow the place, and the toggle writes it; the typed subject stays", async () => {
    const screen = stepped(PublishTab, props({ nats: { core: {} }, messaging: {} }, "nats.publish"));
    render(screen.element);
    const subject = () => byRole("textbox", /^Subject/) as HTMLInputElement;
    await type(subject(), "svc.echo");
    await screen.step({ mode: "request" });
    expect(byRole("textbox", /^Timeout/)).not.toBeNull();
    expect(subject().value).toBe("svc.echo");
    await screen.step({});
    expect(byRole("textbox", /^Timeout/)).toBeNull();
    await click(byRole("button", "Request"));
    expect(screen.seen.params).toEqual({ mode: "request" });
    await click(byRole("button", "Publish"));
    expect(screen.seen.params).toEqual({});
  });

  const empty = vi.fn(async () => []);
  const client = { nats: { server: { info: vi.fn(async () => ({ server: { version: "2.14.10" }, jetstream: { apiLevel: 4 } })) }, js: { streams: { list: empty } }, kv: { buckets: { list: empty } }, obj: { buckets: { list: empty } } } };
  test.each([
    ["Streams", StreamsTab, "nats.streams", true],
    ["Key-Value", KvBucketsTab, "nats.kvs", true],
    ["Object Store", ObjectBucketsTab, "nats.objects", true],
    ["Schemas", SchemasTab, "nats.schemas", "registry"],
  ] as const)("%s: a palette create opens its sheet on the open tab, and again after it closed", async (_name, Screen, kind, create) => {
    const screen = stepped(Screen, props(client, kind));
    await mountWithStore(screen.element);
    const dialog = () => document.querySelector("[role=dialog]");
    expect(dialog()).toBeNull();
    for (let round = 0; round < 2; round++) {
      await screen.step({ create });
      await waitFor(() => dialog() !== null, "the sheet");
      expect(screen.seen.params).toEqual({});
      await click(byRole("button", "Cancel"));
      await waitFor(() => dialog() === null, "the sheet closed");
    }
  });
});
