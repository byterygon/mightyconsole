// The scripted LangGraph client and the tab props the tool's tests share (TSK-84, TSK-182).
import { RpcError, type StreamCall } from "@byterygon/ambidex";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type * as api from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { DEFAULT_URL } from "@/tools/langgraph/index";
import type { TabProps, TabView } from "@/tools/types";

const enc = new TextEncoder();

export const record = (fields: Record<string, unknown>, secrets: Record<string, unknown> = {}): ProfileRecord => ({
  id: "p1",
  tool: "langgraph",
  version: 1,
  name: "lab",
  createdAt: "2026-11-18T00:00:00Z",
  updatedAt: "2026-11-18T00:00:00Z",
  fields,
  secrets,
  extras: {},
});

export const THREAD = "11111111-1111-1111-1111-111111111111";
export const ASSISTANT: api.Assistant = { assistantId: "a1", graphId: "agent", name: "agent", version: 1, config: {}, context: {}, metadata: {}, createdAt: "2026-11-18T00:00:00Z", updatedAt: "2026-11-18T00:00:00Z", cuts: [] };
export const GRAPH: api.AssistantGraph = {
  nodes: [
    { id: "__start__", name: "__start__", kind: "start" },
    { id: "plan", name: "plan", kind: "node" },
    { id: "approve", name: "approve", kind: "node" },
    { id: "__end__", name: "__end__", kind: "end" },
  ],
  edges: [
    { source: "__start__", target: "plan", conditional: false },
    { source: "plan", target: "approve", conditional: true },
    { source: "approve", target: "__end__", conditional: false },
  ],
};
export const STATE = (checkpointId: string, interrupts: api.Interrupt[] = []): api.ThreadState => ({
  values: { messages: [], steps: ["plan"] },
  next: interrupts.length ? ["approve"] : [],
  tasks: [],
  checkpointId,
  parentCheckpointId: "c0",
  checkpoint: { checkpoint_id: checkpointId },
  metadata: { step: 2, source: "loop", writes: { plan: {} } },
  createdAt: "2026-11-18T00:00:00Z",
  interrupts,
  cuts: [],
});

interface Script {
  /** Chunks of the next runs.stream / runs.join, then it waits (`release` ends it). */
  chunks: Uint8Array[];
  release: (() => void) | null;
  fail: ((e: unknown) => void) | null;
}

export function fakeClient() {
  const calls: { procedure: string; input: unknown }[] = [];
  const script: Script = { chunks: [], release: null, fail: null };
  const rec = (procedure: string) => (input: unknown) => {
    calls.push({ procedure, input });
  };
  const stream = (procedure: string) => (input: unknown): StreamCall<api.RunStreamSummary, Uint8Array> => {
    rec(procedure)(input);
    const chunks = script.chunks;
    script.chunks = [];
    let resolve!: (v: api.RunStreamSummary) => void;
    let reject!: (e: unknown) => void;
    const result = new Promise<api.RunStreamSummary>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    result.catch(() => {});
    let wake: (() => void) | null = null;
    let ended: unknown = null;
    script.release = () => {
      resolve({ runId: "r1", status: "success", events: 3 });
      ended = "done";
      wake?.();
    };
    script.fail = (e) => {
      reject(e);
      ended = e;
      wake?.();
    };
    return {
      result,
      cancel() {
        const e = new RpcError("Cancelled", "cancelled", { local: true });
        reject(e);
        ended = e;
        wake?.();
      },
      async *chunks() {
        for (const c of chunks) yield c;
        while (ended === null) await new Promise<void>((r) => (wake = r));
        if (ended !== "done") throw ended;
      },
    } as unknown as StreamCall<api.RunStreamSummary, Uint8Array>;
  };
  const state = {
    interrupted: false,
    /** The pages of History by their `before` (null: the first): the default is two checkpoints, no more. */
    pages: new Map<string | null, api.ThreadHistoryPage>(),
    /** Answers `threads.state` in place of the default state. */
    stateFor: null as null | ((input: { checkpointId?: string | null; full?: boolean | null }) => api.ThreadState),
    /** What `threads.readValue` sends, as JSON text. */
    readValue: "",
    threads: [{ threadId: THREAD, status: "idle", createdAt: "2026-11-18T00:00:00Z", updatedAt: "2026-11-18T00:00:00Z", metadata: { lab: "x" } }] as api.Thread[],
    /** The thread's runs (TSK-96), and what `runs.get` adds to each. */
    runs: [] as api.Run[],
    /** An assistant's versions and node statistics (TSK-96). */
    versions: [ASSISTANT] as api.Assistant[],
    nodeStats: { runs: 0, threads: 0, nodes: [], partial: false } as api.NodeStats,
    request: null as api.RunRequest | null,
  };
  const client = {
    langgraph: {
      assistants: {
        search: async (i: unknown) => (rec("assistants.search")(i), [ASSISTANT]),
        get: async (i: unknown) => (rec("assistants.get")(i), ASSISTANT),
        graph: async (i: unknown) => (rec("assistants.graph")(i), GRAPH),
        schemas: async (i: unknown) => (rec("assistants.schemas")(i), { graphId: "agent", inputSchema: { properties: { messages: {} } }, outputSchema: {}, stateSchema: {}, configSchema: {} }),
        versions: async (i: unknown) => (rec("assistants.versions")(i), { items: state.versions }),
        nodeStats: async (i: unknown) => (rec("assistants.nodeStats")(i), state.nodeStats),
      },
      threads: {
        search: async (i: unknown) => (rec("threads.search")(i), state.threads),
        get: async (i: unknown) => (rec("threads.get")(i), state.threads[0]!),
        create: async (i: unknown) => {
          rec("threads.create")(i);
          const t = { threadId: "22222222-2222-2222-2222-222222222222", status: "idle", createdAt: "c", updatedAt: "u", metadata: {} };
          state.threads = [t, ...state.threads];
          return t;
        },
        delete: async (i: { threadId: string }) => {
          rec("threads.delete")(i);
          state.threads = state.threads.filter((t) => t.threadId !== i.threadId);
          return {};
        },
        state: async (i: { checkpointId?: string | null; full?: boolean | null }) => (rec("threads.state")(i), state.stateFor ? state.stateFor(i) : STATE("c2", state.interrupted ? [{ id: "i1", value: { question: "Send?" } }] : [])),
        history: async (i: { before?: string | null; metadata?: unknown }) => (rec("threads.history")(i), i.metadata ? { items: [] } : (state.pages.get(i.before ?? null) ?? { items: [STATE("c2"), STATE("c1")] })),
        readValue: (i: unknown) => {
          rec("threads.readValue")(i);
          const bytes = enc.encode(state.readValue);
          return {
            result: Promise.resolve({ bytes: bytes.length }),
            async *chunks() {
              yield bytes.slice(0, 7);
              yield bytes.slice(7);
            },
          } as unknown as StreamCall<api.ReadValueSummary, Uint8Array>;
        },
        updateState: async (i: unknown) => (rec("threads.updateState")(i), { checkpointId: "c3", checkpoint: { checkpoint_id: "c3" } }),
      },
      runs: {
        stream: stream("runs.stream"),
        join: stream("runs.join"),
        cancel: async (i: unknown) => (rec("runs.cancel")(i), {}),
        rollback: async (i: unknown) => (rec("runs.rollback")(i), {}),
        list: async (i: unknown) => (rec("runs.list")(i), { items: state.runs }),
        get: async (i: { runId: string }) => {
          rec("runs.get")(i);
          const run = state.runs.find((r) => r.runId === i.runId)!;
          return { ...run, ...(state.request ? { request: state.request } : {}) };
        },
      },
      values: {
        open: async (i: unknown) => (rec("values.open")(i), { id: "v1", bytes: 34, decodedBytes: 34, encoding: "json/plain", preview: '{"messages": [], "steps": ["plan"]}' }),
        node: async (i: { path?: string | null }) => {
          rec("values.node")(i);
          const children = [
            { key: "messages", path: "/messages", kind: "array", length: 0, bytes: 2, preview: "[]" },
            { key: "steps", path: "/steps", kind: "array", length: 1, bytes: 8, preview: '["plan"]' },
          ];
          return { path: i.path ?? "", kind: "object", length: 2, bytes: 34, cut: false, children: i.path ? [] : children, offset: 0, total: i.path ? 0 : 2, ...(i.path ? {} : { info: { bytes: 34, decodedBytes: 34, encoding: "json/plain", largestArrays: [] } }) };
        },
        query: async (i: unknown) => (rec("values.query")(i), { results: ["plan"], bytes: 6, truncated: false, ms: 1 }),
        download: () => ({ result: Promise.resolve({ bytes: 0 }), async *chunks() {} }),
      },
      store: {
        namespaces: async (i: unknown) => (rec("store.namespaces")(i), [["lab", "answers"]]),
        search: async (i: unknown) => (rec("store.search")(i), [{ namespace: ["lab", "answers"], key: "answer-5", value: { text: "42" }, updatedAt: "2026-11-18T00:00:00Z" }]),
        get: async () => ({}),
        put: async (i: unknown) => (rec("store.put")(i), {}),
        delete: async (i: unknown) => (rec("store.delete")(i), {}),
      },
    },
  } as unknown as MightyClient;
  return { client, calls, script, state, last: (p: string) => calls.filter((c) => c.procedure === p).at(-1)?.input as Record<string, unknown> | undefined };
}

export const PROFILE = record({ url: DEFAULT_URL });

export function tabProps(client: MightyClient, kind: string, params: Record<string, unknown>, extra: Partial<TabProps> = {}): TabProps {
  const tab: TabView = { id: "t1", tool: "langgraph", profileId: "p1", kind, params, title: kind, pinned: false };
  return {
    tab,
    profile: PROFILE,
    connId: "conn-1",
    client,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: () => {},
    ...extra,
  };
}
