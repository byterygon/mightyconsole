// The places the Temporal screens link to, built in one spot so a link's href and the tab it
// opens are the same place (DOC-21 §3.2.1).
import { i18n } from "@/i18n/i18n";
import type { TabPlace } from "@/tools/types";

/** A workflow, at one run when `runId` is given. */
export const workflowPlace = (namespace: string, workflowId: string, runId?: string | null): TabPlace => ({
  kind: "temporal.workflow",
  params: { namespace, workflowId, ...(runId ? { runId } : {}) },
  title: workflowId,
});

/** A task queue. */
export const taskQueuePlace = (namespace: string, name: string): TabPlace => ({ kind: "temporal.taskQueue", params: { namespace, name }, title: i18n.t(($) => $.nav.taskQueue, { ns: "temporal", name }) });
