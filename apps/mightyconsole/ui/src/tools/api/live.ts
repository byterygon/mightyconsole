// An answer that goes on (DOC-41 §4): the page takes its messages with `api.live.*` and keeps the
// last ones. A feed lives outside React, so a stream of thousands of messages a second costs one
// render each `EVERY_MS` of the parts that show it, and none of the request's editors. Unlike the
// other live views (while-active.ts) it goes on reading while its tab is hidden: an API that is not
// read may give up on the connection. Only the drawing stops then.
import { useSyncExternalStore } from "react";
import type { MightyClient } from "@/app/client";
import { liveTimeout } from "@/app/client";
import { type ApiGrpcAnswer, type ApiHeaderValue, type ApiLiveOffer, type ApiMessageFormat, type LiveClosed, procedures } from "@/gen/api";
import type { DescribedError } from "../types";
import { header } from "./send";
import type { BodySource } from "./BodyView";
import { textAs } from "./formats";

/** What the list keeps (DOC-41 §3.2). */
export const MAX_MESSAGES = 2000;
export const MAX_BYTES = 32 << 20;
/** The most types offered in the filter, and the longest: they stay when their messages have left. */
const MAX_KINDS = 200;
const MAX_KIND = 200;
const EVERY_MS = 100;

/** A message as the list shows it; `n` counts all rows of the connection. */
export interface LiveMessage {
  n: number;
  at: number;
  dir: "in" | "out";
  /** An event's name. */
  kind?: string | undefined;
  /** An event's id. */
  id?: string | undefined;
  text: string;
  bytes: number;
  /** `text` is Base64. */
  binary?: true | undefined;
  /** Sent from this file, whose bytes are not kept here. */
  file?: string | undefined;
  /** Sent with variables, filled in on the server: `text` is as it was written, in this format, and its size when it left is not known. */
  asWritten?: ApiMessageFormat | undefined;
}

/** What happened to the connection, at its place among the messages. */
export interface LiveNote {
  n: number;
  at: number;
  dir: "note";
  what: { kind: "opened"; url: string; subprotocol?: string | undefined } | { kind: "reconnecting"; attempt: number; after: string | undefined } | { kind: "broke"; why: string } | { kind: "closed"; closed: LiveClosed; answer?: LiveAnswer | undefined } | { kind: "failed"; error: DescribedError };
}

/** What the API said after it opened: how it closed a WebSocket, or a gRPC call's headers and then its status. */
export interface LiveAnswer {
  closeCode?: number;
  closeReason?: string;
  status?: number;
  headers?: ApiHeaderValue[];
  grpc?: ApiGrpcAnswer;
}

export type LiveRow = LiveMessage | LiveNote;
export type LiveState = "connecting" | "open" | "reconnecting" | "over";

export interface LiveView {
  state: LiveState;
  /** Oldest first. */
  rows: readonly LiveRow[];
  /** How many messages are in `rows`. */
  kept: number;
  /** How many came and went, in all. */
  count: number;
  /** How many left the list because it was full. */
  left: number;
  /** The types seen. */
  kinds: readonly string[];
  since: number;
  /** When it was over, and how. */
  until: number | undefined;
  closed: LiveClosed | undefined;
  failed: DescribedError | undefined;
  answer: LiveAnswer | undefined;
}

/** A line of the page's stream (server/src/core/live.rs, `Line`). */
type Line =
  | { event: "opened" }
  | { event: "message"; number: number; at: number; kind?: string; id?: string; text: string; binary?: true; bytes: number }
  | { event: "answered"; answer: LiveAnswer }
  | { event: "reconnecting"; attempt: number; waitMs: number; why: string };

type NoN<T> = T extends unknown ? Omit<T, "n"> : never;

/** What a message takes: a stream may give each one an id or a type as long as a message. */
const sizeOf = (m: LiveMessage) => m.bytes + (m.id?.length ?? 0) + (m.kind?.length ?? 0);

/** The messages of one connection, whatever its protocol. */
export class LiveFeed {
  private rows: LiveRow[] = [];
  private next = 1;
  private bytes = 0;
  private kept = 0;
  private count = 0;
  private left = 0;
  private kinds: string[] = [];
  private view: LiveView;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private published = 0;

  constructor() {
    this.view = { state: "connecting", rows: [], kept: 0, count: 0, left: 0, kinds: [], since: Date.now(), until: undefined, closed: undefined, failed: undefined, answer: undefined };
  }

  readonly get = (): LiveView => this.view;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Adds rows; what does not fit any more leaves at the other end. */
  add(rows: readonly NoN<LiveRow>[]): void {
    for (const r of rows) {
      const row = { ...r, n: this.next++ } as LiveRow;
      this.rows.push(row);
      if (row.dir === "note") continue;
      this.count++;
      this.kept++;
      this.bytes += sizeOf(row);
      if (row.kind !== undefined && row.kind.length <= MAX_KIND && this.kinds.length < MAX_KINDS && !this.kinds.includes(row.kind)) this.kinds = [...this.kinds, row.kind];
    }
    let cut = 0;
    // The newest message stays, whatever its size.
    while (this.kept > 1 && (this.kept > MAX_MESSAGES || this.bytes > MAX_BYTES)) {
      const row = this.rows[cut++]!;
      if (row.dir === "note") continue;
      this.kept--;
      this.left++;
      this.bytes -= sizeOf(row);
    }
    if (cut > 0) this.rows.splice(0, cut);
    this.later();
  }

  /** Keeps a place for a message on its way out: an answer to it may be here before the server says that it left. */
  place(): (row: NoN<LiveMessage>) => void {
    const n = this.next++;
    return (row) => {
      this.add([row]);
      const [last] = this.rows.splice(-1);
      const at = this.rows.findLastIndex((r) => r.n < n) + 1;
      this.rows.splice(at, 0, { ...last!, n });
    };
  }

  clear(): void {
    this.rows = [];
    this.kept = this.bytes = this.left = 0;
    this.publish({});
  }

  /** Shows a new state at once, with the rows that wait. */
  publish(patch: Partial<Pick<LiveView, "state" | "until" | "closed" | "failed" | "answer">>): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.published = Date.now();
    this.view = { ...this.view, rows: this.rows.slice(), kept: this.kept, count: this.count, left: this.left, kinds: this.kinds, ...patch };
    for (const l of [...this.listeners]) l();
  }

  private later(): void {
    this.timer ??= setTimeout(() => this.publish({}), Math.max(0, this.published + EVERY_MS - Date.now()));
  }
}

/** The feed as it is now; while not `active` nothing is drawn again. */
export function useLiveView(feed: LiveFeed, active = true): LiveView {
  return useSyncExternalStore(active ? feed.subscribe : idle, feed.get);
}
const idle = () => () => undefined;

const never = { subscribe: idle, state: () => null };
/** Only how the connection stands: the request's page draws again when that changes, not for each message. */
export const useLiveState = (feed: LiveFeed | null | undefined): LiveState | null => useSyncExternalStore(feed ? feed.subscribe : never.subscribe, feed ? () => feed.get().state : never.state);

/** The answer as the document it was before it was a list: the lines as they came. */
class Whole {
  private parts: string[] = [];
  private bytes = 0;
  constructor(private most: number) {}
  add(text: string, bytes: number): void {
    if (this.bytes > this.most) return;
    this.bytes += bytes + 1;
    if (this.bytes > this.most) this.parts = [];
    else this.parts.push(text);
  }
  /** Null when there was more than it may hold. */
  text(): string | null {
    return this.bytes > this.most ? null : this.parts.map((p) => `${p}\n`).join("");
  }
}

export interface Followed {
  liveId: string;
  feed: LiveFeed;
  /** The request's name and the environment's, for the list of what is open. */
  name: string;
  environment: string;
  protocol: ApiLiveOffer["protocol"];
  /** Ends it, as the person asked. */
  disconnect(): void;
  /** Lists a message the person sends at the place it has now; call what it gives once it left. */
  sends(): (row: Pick<LiveMessage, "text" | "bytes" | "binary" | "file" | "asWritten">) => void;
  /** The page goes: nobody reads what the server would answer. */
  leave(): void;
  /** Everything that came, null when it was too much to keep. */
  whole(): string | null;
}

/** A WebSocket that was lost has the code that stands for it, here as in history, which keeps only the library's words. */
export const lostAnswer = ({ ended }: LiveClosed, socket: boolean): LiveAnswer | undefined => (socket && ended === "lost" ? { closeCode: 1006 } : undefined);

const EMPTY: readonly Followed[] = [];
let open: readonly Followed[] = EMPTY;
const openListeners = new Set<() => void>();
function setOpen(next: readonly Followed[]): void {
  open = next;
  for (const l of [...openListeners]) l();
}
const subscribeOpen = (l: () => void) => {
  openListeners.add(l);
  return () => openListeners.delete(l);
};
/** The connections open in this browser window, of every tab and API, oldest first. */
export const useOpenConnections = (): readonly Followed[] => useSyncExternalStore(subscribeOpen, () => open);

/** How many are open in this window now. */
export const openCount = () => open.length;

/** Takes the connection `offer` at once: the server gives it up after 30 seconds. */
export function follow({ client, connId, liveId, offer, name, environment, url, note, toFile, onOver }: {
  client: MightyClient;
  connId: string;
  liveId: string;
  offer: Pick<ApiLiveOffer, "protocol" | "write" | "subprotocol">;
  name: string;
  environment: string;
  /** Named once it is open, for a connection that goes elsewhere than the request's own address. */
  url?: string | undefined;
  note(e: unknown): DescribedError;
  /** Everything is wanted as a file: nothing is too much. */
  toFile: boolean;
  onOver?(it: Followed): void;
}): Followed {
  const feed = new LiveFeed();
  // shortcut: with `toFile` the messages wait in memory until the end; write as they come when streams of gigabytes are wanted.
  const whole = new Whole(toFile ? Number.POSITIVE_INFINITY : offer.protocol === "ndjson" ? MAX_BYTES : 0);
  const input = { connId, liveId };
  const [procedure, start] = offer.write ? ([procedures.api.live.openWrite, client.api.live.openWrite] as const) : ([procedures.api.live.openRead, client.api.live.openRead] as const);
  const call = start(input, liveTimeout(procedure));
  let gone = false;
  let last: string | undefined;

  const take = (line: Line): NoN<LiveRow>[] => {
    if (line.event === "message") {
      if (line.id) last = line.id;
      whole.add(line.text, line.bytes);
      return [{ dir: "in", at: line.at, kind: line.kind, id: line.id, text: line.text, bytes: line.bytes, ...(line.binary ? { binary: true } : {}) }];
    }
    if (line.event === "opened") {
      feed.publish({ state: "open" });
      return url === undefined ? [] : [{ dir: "note", at: Date.now(), what: { kind: "opened", url, subprotocol: offer.subprotocol } }];
    }
    if (line.event === "answered") {
      feed.publish({ answer: { ...feed.get().answer, ...line.answer } });
      return [];
    }
    // A later server's line says nothing here.
    if (line.event !== "reconnecting") return [];
    feed.publish({ state: "reconnecting" });
    const at = Date.now();
    return [
      { dir: "note", at, what: { kind: "broke", why: line.why } },
      { dir: "note", at, what: { kind: "reconnecting", attempt: line.attempt, after: last } },
    ];
  };

  const it: Followed = {
    liveId,
    feed,
    name,
    environment,
    protocol: offer.protocol,
    disconnect: () => void client.api.live.close(input).catch(() => call.cancel()),
    sends() {
      const at = Date.now();
      const put = feed.place();
      return (row) => put({ dir: "out", at, ...row });
    },
    leave() {
      gone = true;
      call.cancel();
    },
    whole: () => whole.text(),
  };

  const read = async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of call.chunks()) {
      if (gone) return;
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      const rows = lines.flatMap((l) => take(JSON.parse(l) as Line));
      if (rows.length > 0) feed.add(rows);
    }
    const closed = await call.result;
    const answer = lostAnswer(closed, offer.protocol === "websocket" || offer.protocol === "graphqlTransportWs") ?? feed.get().answer;
    feed.add([{ dir: "note", at: Date.now(), what: { kind: "closed", closed, answer } }]);
    feed.publish({ state: "over", until: Date.now(), closed, answer });
  };
  setOpen([...open, it]);
  void read()
    .catch((e: unknown) => {
      if (gone) return;
      const error = note(e);
      feed.add([{ dir: "note", at: Date.now(), what: { kind: "failed", error } }]);
      feed.publish({ state: "over", until: Date.now(), failed: error });
    })
    .finally(() => {
      setOpen(open.filter((o) => o !== it));
      if (!gone) onOver?.(it);
    });
  return it;
}

const source = (text: string, headers: BodySource["headers"], from: Pick<BodySource, "url" | "environment">): BodySource => {
  const bytes = new TextEncoder().encode(text);
  return { headers, body: { base64: textAs("base64", bytes), bytes: bytes.length, cut: false }, url: from.url, environment: from.environment };
};
/** A message for the viewer of bodies: bytes as they are, text as JSON when it reads as JSON. */
export const messageSource = (m: LiveMessage, from: Pick<BodySource, "url" | "environment">): BodySource =>
  m.binary ? { headers: [{ name: "content-type", value: "application/octet-stream" }], body: { base64: m.text, bytes: m.bytes, cut: false }, url: from.url, environment: from.environment } : source(m.text, [{ name: "content-type", value: "application/json" }], from);
/** The whole answer for the viewer of bodies, with its own content type. */
export const wholeSource = (text: string, out: Pick<BodySource, "url" | "environment" | "headers">): BodySource => source(text, [{ name: "content-type", value: header(out.headers, "content-type") }], out);
