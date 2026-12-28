// Runs of my requests (DOC-39 §5): what a run sends and in which order, how it is started again, and
// how one is followed. The server runs it, so it goes on when its page closes.
import { useEffect, useState } from "react";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { useActiveGate } from "@/app/while-active";
import type { ApiContractEndpoint, ApiExportFile, ApiItemSummary, ApiRun, ApiRunFile, ApiRunInput, ApiRunRow } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import type { DescribedError, ResourceNode } from "../types";
import type { Environment } from "./profile";
import { running } from "./scripts";
import { procedureOf, readBody } from "./send";

/** What a run is called: `name` is its folder's or the API's. */
export const titleOfRun = (name: string, contract: boolean) => (contract ? i18n.t(($) => $.contract.of, { ns: "api", name }) : i18n.t(($) => $.run.of, { ns: "api", name }));

/** The tab of a run. */
export function openRun(id: string, name: string, contract = false): NonNullable<ResourceNode["open"]> {
  return { kind: "api.run", params: { run: id, name, ...(contract ? { contract } : {}) }, title: titleOfRun(name, contract) };
}

/** My requests in the tree's order, folders first: all of them, or those among `ids` and in the folders among them. */
export function runOrder(items: readonly ApiItemSummary[], ids: readonly string[] | null): ApiItemSummary[] {
  const known = new Set(items.map((i) => i.id));
  const out: ApiItemSummary[] = [];
  const walk = (parent: string | undefined, taken: boolean) => {
    const here = items.filter((i) => (i.parent !== undefined && known.has(i.parent) ? i.parent : undefined) === parent);
    for (const f of here.filter((i) => i.kind === "folder")) walk(f.id, taken || ids!.includes(f.id));
    out.push(...here.filter((i) => i.kind === "request" && (taken || ids!.includes(i.id))));
  };
  walk(undefined, ids === null);
  return out;
}

export const writes = (item: Pick<ApiItemSummary, "method">) => procedureOf(item.method ?? "GET") === "write";
const scripted = (item: ApiItemSummary, items: readonly ApiItemSummary[], fields: Record<string, unknown>) => item.scripts === true || running({ ...(item.parent ? { parent: item.parent } : {}), scripts: null }, items, fields).above;

/** Why a run cannot send `item` there (DOC-39 §1, question 5); null when it can. */
export function heldBack(item: ApiItemSummary, env: Environment | undefined, items: readonly ApiItemSummary[], fields: Record<string, unknown>, mayWrite: boolean): "writes" | "scripts" | null {
  if (writes(item) && (env?.protected || !mayWrite)) return "writes";
  return env?.protected && scripted(item, items, fields) ? "scripts" : null;
}

/** What the setup starts with, when it is not a new run. */
export type RunPreset = Partial<Omit<ApiRunInput, "connId" | "name" | "folder">> & {
  /** A data file to choose again: the server does not keep it. */
  fileAgain?: string;
};

/** The last data file sent, so the run can be repeated from this page without choosing it again. In memory only. */
let last: { runId: string; data: ApiRunFile } | null = null;
export const forgetFile = () => void (last = null);

/** Starts a run; `api.runs.startWrite` only when it sends a write or a script of someone who may. */
export async function startRun(client: MightyClient, connId: string, input: Omit<ApiRunInput, "connId">, { items, fields, mayWrite }: { items: readonly ApiItemSummary[]; fields: Record<string, unknown>; mayWrite: boolean }): Promise<string> {
  const sent = items.filter((i) => input.requests.includes(i.id));
  const write = mayWrite && sent.some((i) => writes(i) || scripted(i, items, fields));
  const { runId } = await (write ? client.api.runs.startWrite : client.api.runs.startRead)({ connId, ...input });
  if (input.data) last = { runId, data: input.data };
  return runId;
}

export const reads = (e: Pick<ApiContractEndpoint, "method">) => procedureOf(e.method) === "read";

/** Why an endpoint cannot be in a contract run. */
export const needsOf = (needs: readonly string[]) => i18n.t(($) => $.contract.needs, { ns: "api", names: needs.join(", ") });

/** Starts a contract run (DOC-39 §6): each endpoint once, with no script and no rule. */
export async function startContract(client: MightyClient, connId: string, { endpoints, ...input }: { environment: string; name: string; endpoints: readonly ApiContractEndpoint[]; keepBodies: boolean } & Pick<ApiRunInput, "answers" | "acceptedReferences">): Promise<string> {
  const start = endpoints.every(reads) ? client.api.runs.startRead : client.api.runs.startWrite;
  const { runId } = await start({ connId, ...input, contract: true, requests: endpoints.map((e) => e.key), stopOnFailure: false, keepVariables: false });
  return runId;
}

/** What a contract run found out about an endpoint. One with no answer, or one that was not compared, says nothing about the spec. */
export type Found = "differs" | "asSpec" | "unknown" | "notSent";
export const foundOf = (r: ApiRunRow): Found => (r.outcome === "skipped" ? "notSent" : r.mismatches.length > 0 ? "differs" : r.outcome === "failed" || r.unchecked !== undefined ? "unknown" : "asSpec");

const presetOf = ({ settings: s }: ApiRun): RunPreset & { requests: string[] } => ({ environment: s.environment, requests: s.requests, delayMs: s.delayMs, stopOnFailure: s.stopOnFailure, keepBodies: s.keepBodies, keepVariables: s.keepVariables });

/** A run to start again; `ask` when the person has to look at it first. */
export interface Again {
  preset: RunPreset & { requests: string[] };
  ask: boolean;
}

/** The whole run again, with its settings. */
export function again(run: ApiRun, items: readonly ApiItemSummary[]): Again {
  const file = run.settings.data;
  const data = last?.runId === run.id ? last.data : undefined;
  // One repeat per row is the default, so another file then sets its own number.
  const repeats = file && run.settings.iterations === file.rows ? {} : { iterations: run.settings.iterations };
  const gone = run.settings.requests.some((id) => !items.some((i) => i.id === id));
  return { preset: { ...presetOf(run), ...repeats, ...(data ? { data } : file ? { fileAgain: file.name } : {}) }, ask: gone || (file !== undefined && !data) };
}

const MASK = "•••";
/**
 * The failed requests again, each repeat with its row of data. `ask` when that would send more than
 * failed (not every repeat failed at the same requests) or a row is not known in full (a secret in it is masked).
 */
export async function failedAgain(client: MightyClient, connId: string, run: ApiRun, rows: readonly ApiRunRow[], items: readonly ApiItemSummary[]): Promise<Again> {
  const repeats = new Map<number, ApiRunRow[]>();
  for (const r of rows) if (r.outcome === "failed") repeats.set(r.iteration, [...(repeats.get(r.iteration) ?? []), r]);
  const failed = [...repeats.values()];
  const requests = run.settings.requests.filter((id) => failed.some((f) => f.some((r) => r.request === id)));
  const even = failed.every((f) => new Set(f.map((r) => r.request)).size === requests.length) && requests.every((id) => items.some((i) => i.id === id));
  const base = { ...presetOf(run), requests };
  const file = run.settings.data;
  if (!file) return { preset: { ...base, iterations: failed.length }, ask: !even };
  const data: unknown[] = [];
  for (const f of failed) {
    const detail = await client.api.runs.detail({ connId, runId: run.id, n: f[0]!.n }).catch(() => null);
    if (!detail?.data || JSON.stringify(detail.data).includes(MASK)) return { preset: { ...base, fileAgain: file.name }, ask: true };
    data.push(detail.data);
  }
  return { preset: { ...base, data: { name: `${file.name.replace(/\.(csv|json)$/i, "")}.json`, text: JSON.stringify(data) } }, ask: !even };
}

/** An export of a run, whole. */
export const readExport = (client: MightyClient, connId: string, f: ApiExportFile) => readBody(client, connId, { base64: f.base64, bytes: f.total, cut: false, ...(f.responseId ? { responseId: f.responseId } : {}) });

const RETRY_MS = 2000;
/** A run as it goes: `rows` by their place in it, `whole` once those there are have come. */
export function useRun(client: MightyClient, connId: string | null, runId: string, active: boolean): { run: ApiRun | null; rows: ApiRunRow[]; whole: boolean; error: DescribedError | null } {
  const [state, setState] = useState<{ run: ApiRun | null; rows: ApiRunRow[]; whole: boolean; error: DescribedError | null }>({ run: null, rows: [], whole: false, error: null });
  const gate = useActiveGate(active);
  useEffect(() => {
    setState({ run: null, rows: [], whole: false, error: null });
    if (connId === null) return undefined;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let events: { unsubscribe(): void } | null = null;
    let failures = 0;
    // A watch starts from the first row, so one that broke off can start again.
    const watch = async () => {
      const rows: ApiRunRow[] = [];
      let goes = true;
      try {
        const pages = client.api.runs.watch({ connId, runId });
        events = pages;
        for await (const page of pages) {
          await gate.idle();
          if (over) return;
          failures = 0;
          for (const r of page.rows) rows[r.n] = r;
          goes = page.run.state === "running";
          setState({ run: page.run, rows: [...rows], whole: !page.more, error: null });
        }
      } catch (e) {
        if (over) return;
        const error = describeError(e);
        if (error.code === "Cancelled") return;
        const gone = error.code === "NotFound";
        // One break is mended by the next watch; the person hears of the second.
        if (gone || failures++ > 0) setState((s) => ({ ...s, error }));
        if (gone) return;
      }
      if (!over && goes) timer = setTimeout(() => void watch(), RETRY_MS);
    };
    void watch();
    return () => {
      over = true;
      clearTimeout(timer);
      events?.unsubscribe();
    };
  }, [client, connId, runId, gate]);
  return state;
}

/** How a run reads in one word, with its badge's tone; `rows` say more of a contract run. */
export function wordOf(run: ApiRun, rows: readonly ApiRunRow[] = []): { word: string; tone: "info" | "success" | "warning" | "danger" | "neutral" } {
  const t = i18n.t;
  if (run.state === "running") return { word: t(($) => $.run.running, { ns: "api" }), tone: "info" };
  if (run.state !== "done" && run.state !== "stoppedAtFailure") return { word: t(($) => $.run.endedEarly, { ns: "api" }), tone: "warning" };
  if (run.contract && rows.length > 0) {
    const found = new Set(rows.map(foundOf));
    if (found.has("differs")) return { word: t(($) => $.contract.differs, { ns: "api" }), tone: "danger" };
    if (found.has("unknown")) return { word: t(($) => (found.has("asSpec") ? $.contract.partly : $.contract.unknown), { ns: "api" }), tone: "warning" };
    if (found.has("asSpec")) return { word: t(($) => $.contract.asSpec, { ns: "api" }), tone: "success" };
  }
  if (run.failed > 0) return { word: t(($) => $.tests.failed, { ns: "api" }), tone: "danger" };
  return run.passed > 0 ? { word: t(($) => $.tests.passed, { ns: "api" }), tone: "success" } : { word: t(($) => $.tests.skipped, { ns: "api" }), tone: "neutral" };
}

/** 1:04, 1:02:03. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
