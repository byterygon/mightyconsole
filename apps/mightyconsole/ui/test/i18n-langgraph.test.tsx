// The LangGraph tool in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-182). The tests
// have no English fallback, so a missing message throws in the Vietnamese render. The
// pseudo-language render has every message in ⟦ ⟧: letters left outside that are not fixture data
// or LangGraph's own words are a hard-coded string.
import { act, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { Toast } from "@/components/ui/toast";
import type * as api from "@/gen/api";
import { langgraphTool, profile as schema } from "@/tools/langgraph";
import { AssistantTab, AssistantsTab } from "@/tools/langgraph/assistants";
import { typeText } from "@/tools/langgraph/schema-view";
import { statusLabel } from "@/tools/langgraph/shared";
import { formatDuration } from "@/tools/langgraph/state-diff";
import { StoreTab } from "@/tools/langgraph/store";
import { ThreadTab, advancedSummary } from "@/tools/langgraph/thread";
import { ThreadsTab, orderSummary } from "@/tools/langgraph/threads";
import { ASSISTANT, PROFILE, STATE, THREAD, fakeClient, tabProps } from "./support/fake-langgraph";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);
// The fixtures are dated 2026-11-18: "now" stays two weeks later, so the relative times read the same
// ("2 wk. ago") whatever the day the tests run. Only Date is faked; timers stay real.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

type Fake = ReturnType<typeof fakeClient>;
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const enc = new TextEncoder();
const noop = () => {};
const Form = langgraphTool.ConnectionForm;

const RUN = (runId: string, status: string): api.Run => ({ runId, threadId: THREAD, assistantId: "a1", status, createdAt: "2026-11-18T10:21:40Z", updatedAt: "2026-11-18T10:21:54.800Z", metadata: {}, multitaskStrategy: "reject", cuts: [] });

const interrupted = (f: Fake) => {
  f.state.interrupted = true;
  f.state.stateFor = () => STATE("c2", [{ id: "i1", value: { question: "Refund?", options: ["approve"] } }]);
};
const withRuns = (f: Fake) => {
  f.state.runs = [RUN("r2", "interrupted"), RUN("r1", "error")];
  f.state.pages.set(null, { items: [{ ...STATE("c3"), metadata: { step: 3, source: "loop", run_id: "r1" }, tasks: [{ id: "t", name: "plan", error: "boom", interrupts: [], state: null, result: null }] }] });
  f.state.request = { input: { messages: [] }, streamMode: ["values"] };
};

const tab = {
  assistants: (f: Fake) => <AssistantsTab {...tabProps(f.client, "langgraph.assistants", {})} />,
  assistant: (view: string) => (f: Fake) => <AssistantTab {...tabProps(f.client, "langgraph.assistant", { assistantId: "a1", name: "agent", view })} />,
  threads: (f: Fake) => <ThreadsTab {...tabProps(f.client, "langgraph.threads", {})} />,
  thread: (view: string) => (f: Fake) => <ThreadTab {...tabProps(f.client, "langgraph.thread", { threadId: THREAD, view })} />,
  store: (f: Fake) => <StoreTab {...tabProps(f.client, "langgraph.store", {})} />,
};

const dialog = (role: "dialog" | "alertdialog") => waitFor(() => $(`[role=${role}]`) !== null, role);
/** By structure and by the "…" of the label: the names themselves are translated. */
const ellipsis = () => all("button").filter((b) => b.textContent?.includes("…"));

async function runToEnd(f: Fake) {
  f.script.chunks = [
    enc.encode(
      [
        { event: "metadata", data: { run_id: "r9" }, id: "1" },
        { event: "messages", data: [{ type: "AIMessageChunk", id: "m1", content: "Hello", usage_metadata: { input_tokens: 1204, output_tokens: 8 }, response_metadata: { model_name: "small" } }, { langgraph_node: "plan" }], id: "2" },
        { event: "updates", data: { plan: { steps: ["plan"] } }, id: "3" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    ),
  ];
  await click(all("header button").at(-1)!);
  await act(async () => f.script.release!());
  await settle();
  // Events is the last of the run's output tabs; then the message's row.
  await click(all("[role=tab]").at(-1)!);
  await click(all("tbody tr button")[1]!);
}

/** Each screen, how its fake differs, what shows once its data is in, and what to do then. */
const SCREENS: [string, (f: Fake) => ReactNode, string, (((f: Fake) => void) | undefined)?, ((f: Fake) => Promise<unknown>)?][] = [
  ["Assistants", tab.assistants, "tbody tr"],
  ["an assistant's graph, with a node's pane", tab.assistant("graph"), '[data-slot="graph-view-node"]', (f) => (f.state.nodeStats = { runs: 12, threads: 3, nodes: [{ node: "plan", visits: 14, runs: 12, medianMs: 1800, p95Ms: 4200, errors: 2, threadIds: [THREAD] }], partial: false }), () => click(all('[data-slot="graph-view-node"]')[1]!)],
  ["an assistant's schemas", tab.assistant("schemas"), "nav button"],
  ["an assistant's config", tab.assistant("config"), "[role=tablist]"],
  ["an assistant's versions", tab.assistant("versions"), "tbody tr", (f) => (f.state.versions = [{ ...ASSISTANT, version: 2, config: { configurable: { model: "small" } } }, ASSISTANT])],
  ["Threads", tab.threads, "tbody tr"],
  ["the delete thread dialog", tab.threads, "tbody tr", undefined, async () => (await click(all("tbody tr td:last-child button").at(-1)!), await dialog("alertdialog"))],
  ["a thread's Run, waiting, with Advanced open", tab.thread("run"), "header button", interrupted, () => click(all("button[aria-expanded=false]:not([aria-haspopup])")[0]!)],
  ["the resume sheet", tab.thread("run"), "header button", interrupted, async () => (await click(ellipsis().at(-1)!), await dialog("dialog"))],
  ["a run's events and one event", tab.thread("run"), "header button", undefined, runToEnd],
  ["a thread's State", tab.thread("state"), "section", interrupted],
  ["a thread's History", tab.thread("history"), "tbody tr"],
  ["the fork sheet", tab.thread("history"), "tbody tr", undefined, async () => (await click(all("[role=group] button").filter((b) => !b.hasAttribute("aria-pressed")).at(-2)!), await dialog("dialog"))],
  ["a thread's Runs, with a failed run", tab.thread("runs"), "tbody tr", withRuns, () => click(all("tbody tr button").find((b) => b.textContent === "r1")!)],
  [
    "the delete dialog of a thread's menu",
    tab.thread("run"),
    "header button",
    undefined,
    async () => {
      await click(all("header [aria-haspopup=menu]").at(-1)!);
      await waitFor(() => all("[role=menuitem]").length > 0, "the menu");
      await click(all("[role=menuitem]").at(-1)!);
      await dialog("alertdialog");
    },
  ],
  ["the Store with an item", tab.store, "tbody tr", undefined, () => click($("tbody tr button")!)],
  ["the delete item dialog", tab.store, "tbody tr", undefined, async () => (await click($("tbody tr button")!), await click(ellipsis().at(-1)!), await dialog("alertdialog"))],
  ["the put item sheet", tab.store, "tbody tr", undefined, async () => (await click(all("header button").at(-1)!), await dialog("dialog"))],
  ["the connection form", () => <Form fields={{ ...schema.defaults().fields, tls: { enabled: true } }} secrets={{}} storedSecrets={new Set()} errors={{}} onFields={noop} onSecrets={noop} />, "textarea"],
];

async function show([, screen, ready, prepare, then]: (typeof SCREENS)[number]) {
  const fake = fakeClient();
  prepare?.(fake);
  render(<Toast>{screen(fake)}</Toast>);
  await waitFor(() => $(ready) !== null, ready);
  await settle();
  if (then) {
    await then(fake);
    await settle();
  }
}

/**
 * Regions that show records, not messages: a diff's lines, code, mono cells (values, ids, keys).
 */
const DATA_REGIONS = '[data-kind], pre, td.font-mono';

/** The fixtures' names and ids and LangGraph's own words. */
const LANGGRAPH_DATA: string[] = [
  // The fixtures' names, ids, keys and values.
  "a1", "agent", "answer-5", "answers", "approve", "boom", "c0", "c2", "Hello", "model", "small", "plan", "r9", "steps", "users.ana.memories", "langgraph.assistants",
  // LangGraph's own words: stream modes, graph ends, a checkpoint's source.
  "values", "updates", "messages", "custom", "debug", "metadata", "start", "start__", "end", "loop",
  // A version's "v", a size's unit, a pseudo (en) date, and the HTTP words in examples.
  "v", "v1", "v2", "B", "Nov", "ago", "wk", "Authorization", "Bearer", "http",
  // The State tab's payload viewer: its jq example, size unit, encoding and the server's value kinds.
  "items", "map", "select", "qty", "length", "MiB", "plain", "array", "x",
];

describe("LangGraph in Vietnamese", () => {
  test.each(SCREENS)("%s renders with every message, and passes axe", async (...screen) => {
    await useLanguage("vi");
    await show(screen);
    expect(document.documentElement.lang).toBe("vi");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("the tree, the titles, the summaries and the formats follow the language", async () => {
    await useLanguage("vi");
    expect(langgraphTool.sidebarTree({ profile: PROFILE, connId: "none" }).map((n) => n.label)).toMatchInlineSnapshot(`
      [
        "Assistant",
        "Thread",
        "Store",
      ]
    `);
    expect(statusLabel("running")).toMatchInlineSnapshot(`"đang chạy"`);
    expect(statusLabel("somethingNew")).toBe("somethingNew");
    expect(typeText({ type: "array", items: { type: "string" } }, {})).toBe("mảng string");
    expect(formatDuration(14_800)).toMatchInlineSnapshot(`"14,8 giây"`);
    expect(orderSummary({ sortBy: "created_at", sortOrder: "asc", limit: 100 })).toMatchInlineSnapshot(`"Nâng cao: Tạo lúc, cũ nhất trước · 100 dòng"`);
    expect(advancedSummary({ modes: [], subgraphs: true, before: "review", after: "*", config: "{", context: "[" })).toMatchInlineSnapshot(`
      {
        "problem": "Cấu hình và Ngữ cảnh không phải JSON hợp lệ",
        "text": "không có stream mode · bật subgraph · interrupt trước review, sau * · đã đặt cấu hình và ngữ cảnh",
      }
    `);
    expect(schema.validate({ ...PROFILE, fields: { url: "ftp://x" } })["url"]).toMatchInlineSnapshot(`"URL bắt đầu bằng http:// hoặc https://."`);
  });
});

describe("LangGraph in the pseudo-language", () => {
  test.each(SCREENS)("%s has no text outside a message", async (...screen) => {
    await useLanguage("pseudo");
    await show(screen);
    for (const el of all(DATA_REGIONS)) el.remove();
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...LANGGRAPH_DATA])).toEqual([]);
  });
});
