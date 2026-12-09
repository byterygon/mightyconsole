// A live list: list, then watch from the list's version; a broken watch lists again after a pause.
// The list tab watches one kind as a Table; the map watches several with `view: "map"`.
import { type MightyClient, liveTimeout } from "@/app/client";
import { describeError } from "@/app/messages";
import * as api from "@/gen/api";
import type { Gvr, ListView } from "@/gen/api";
import type { DescribedError } from "../types";
import { type ListState, type WatchLine, applyWatch } from "./model";

/** The pause before a broken watch lists again and watches from there. */
export const WATCH_RETRY_MS = 3000;

export interface WatchedList {
  client: MightyClient;
  connId: string;
  gvr: Gvr;
  namespace: string | null;
  labelSelector?: string | null;
  view?: ListView;
  /** Turns an error into what the tab shows (and logs it). */
  note(e: unknown): DescribedError;
  onState(update: (state: ListState | null) => ListState): void;
  onLoading?(loading: boolean): void;
  onLive?(live: boolean): void;
  onError(error: DescribedError | null): void;
}

/** Starts the list and its watch; the function returned stops both. */
export function watchList(o: WatchedList): () => void {
  let stopped = false;
  let cancel: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const scope = { namespace: o.namespace, labelSelector: o.labelSelector ?? null, fieldSelector: null, view: o.view ?? null };
  const start = async () => {
    if (stopped) return;
    o.onLoading?.(true);
    try {
      const out = await o.client.k8s.resources.list({ connId: o.connId, gvr: o.gvr, ...scope, limit: null, continue: null });
      if (stopped) return;
      o.onState(() => ({ columns: out.columns, rows: out.rows, cut: out.continue !== undefined }));
      o.onError(null);
      o.onLoading?.(false);
      const call = o.client.k8s.resources.watch({ connId: o.connId, gvr: o.gvr, ...scope, resourceVersion: out.resourceVersion, streamId: crypto.randomUUID() }, liveTimeout(api.procedures.k8s.resources.watch));
      cancel = () => call.cancel();
      o.onLive?.(true);
      const decoder = new TextDecoder();
      for await (const chunk of call.chunks()) {
        if (stopped) return;
        const lines = decoder
          .decode(chunk)
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => JSON.parse(l) as WatchLine);
        o.onState((s) => lines.reduce(applyWatch, s ?? { columns: [], rows: [] }));
      }
      await call.result;
    } catch (e) {
      if (stopped) return;
      o.onLoading?.(false);
      o.onLive?.(false);
      const described = describeError(e);
      // The handle is gone or the call was cancelled: the shell reconnects and gives a new one.
      if (described.code === "NotFound" || described.code === "Cancelled") return;
      o.onError(o.note(e));
      // Refused (RBAC) or invalid (a bad selector) stays shown; anything else lists again.
      if (described.kind !== "Forbidden" && described.kind !== "Invalid") timer = setTimeout(() => void start(), WATCH_RETRY_MS);
    }
  };
  void start();
  return () => {
    stopped = true;
    cancel?.();
    if (timer !== null) clearTimeout(timer);
    o.onLive?.(false);
  };
}
