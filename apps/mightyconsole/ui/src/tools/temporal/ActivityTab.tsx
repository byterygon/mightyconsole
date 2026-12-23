// `temporal.activity { namespace, activityId, runId? }` (Mightyconsole spec §9.3 "Activities",
// TSK-92): one standalone activity. The header names it with its status and, while it runs, Cancel
// (seen by the worker at its next heartbeat) and Terminate (reason required). Below: what it is
// (type, queue, attempt, timeouts, retry policy, heartbeat, last worker), then its input and its
// result or failure, decoded as everywhere else (External Storage, the profile's codec). Described
// again every 2 seconds while it runs and the tab is shown.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { JsonView } from "@/app/json-view";
import { CopyButton, LinkButton, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { linkTo } from "@/app/tab-view";
import type { ActivityDetail } from "@/gen/api";
import { ArrowClockwise, Dismiss, Flash, Stop } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { CancelDialog, TerminateDialog, useAction } from "./ActionDialogs";
import { activityStatusLabel } from "./ActivitiesTab";
import { STATUS_TONE, formatDuration, formatTime } from "./format";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { failureChain } from "./history";
import { PayloadValues } from "./LargePayload";
import { namespaceOf } from "./profile";
import { Gated, useGateFor } from "@/app/access-ui";
import { taskQueuePlace } from "./places";

/** How often a running activity is described again while its tab is shown. */
export const ACTIVITY_REFRESH_MS = 2_000;

const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A protobuf JSON duration ("30s", "0.250s") as people read it ("30s", "250ms"); "" for none. */
export function protoDuration(v: unknown): string {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(text(v));
  if (!m) return "";
  const ms = Math.round(Number(m[1]) * 1000);
  return ms > 0 ? formatDuration(ms) : "";
}

/** "initial 1s, ×2, up to 1m40s, 3 attempts" for a retry policy as protobuf JSON. */
export function retryPolicyText(v: unknown): string {
  const p = obj(v);
  if (Object.keys(p).length === 0) return i18n.t(($) => $.retry.serverDefault, { ns: "temporal" });
  const attempts = typeof p["maximumAttempts"] === "number" ? p["maximumAttempts"] : 0;
  const types = Array.isArray(p["nonRetryableErrorTypes"]) ? p["nonRetryableErrorTypes"].map(String) : [];
  return [
    protoDuration(p["initialInterval"]) && i18n.t(($) => $.retry.initial, { ns: "temporal", span: protoDuration(p["initialInterval"]) }),
    typeof p["backoffCoefficient"] === "number" && `×${p["backoffCoefficient"]}`,
    protoDuration(p["maximumInterval"]) && i18n.t(($) => $.retry.upTo, { ns: "temporal", span: protoDuration(p["maximumInterval"]) }),
    attempts > 0 ? i18n.t(($) => $.retry.attempts, { ns: "temporal", count: attempts }) : i18n.t(($) => $.retry.unlimited, { ns: "temporal" }),
    types.length > 0 && i18n.t(($) => $.retry.notRetried, { ns: "temporal", types: types.join(", ") }),
  ]
    .filter(Boolean)
    .join(", ");
}

const words = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2");

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-stack-xs pb-inset-md">
      <h3 className="text-body-1-strong text-fg">{title}</h3>
      {children}
    </section>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children === "" || children === null || children === undefined ? <span className="text-fg-muted">—</span> : children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

function Failure({ failure }: { failure: Record<string, unknown> | undefined }) {
  const chain = failureChain(failure);
  const { t } = useTranslation("temporal");
  return (
    <ol className="flex flex-col gap-stack-sm">
      {chain.map((f, i) => (
        <li key={i} className="flex flex-col gap-stack-xs">
          <p className="text-body-1 text-fg">
            {i > 0 ? <span className="text-fg-muted">{t(($) => $.io.causedBy)} </span> : null}
            {f.type ? <Badge appearance="tint" variant="danger">{f.type}</Badge> : null} {f.message}
          </p>
          {f.stackTrace ? <CodeBlock code={f.stackTrace} language="text" copyable aria-label={t(($) => $.io.stackOf, { n: i + 1 })} className="max-h-panel-sm" /> : null}
        </li>
      ))}
    </ol>
  );
}

export function ActivityTab(props: TabProps) {
  const { tab, profile, connId, client, active, useTabActions, note } = props;
  const go = linkTo(props);
  const namespace = typeof tab.params["namespace"] === "string" ? tab.params["namespace"] : namespaceOf(profile);
  const { t } = useTranslation("temporal");
  const terminateGate = useGateFor("temporal.activities.terminate", t(($) => $.activityTab.terminating), profile, { namespace });
  const activityId = typeof tab.params["activityId"] === "string" ? tab.params["activityId"] : "";
  const runId = typeof tab.params["runId"] === "string" && tab.params["runId"] !== "" ? tab.params["runId"] : null;
  const [detail, setDetail] = useState<ActivityDetail | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<"cancel" | "terminate" | null>(null);
  const action = useAction(note);

  // `quiet`: the auto refresh (no spinner, the detail stays on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null || activityId === "") return;
    if (!quiet) setLoading(true);
    try {
      setDetail(await client.temporal.activities.describe({ connId, namespace, activityId, runId }));
      setError(null);
    } catch (e) {
      if (quiet) throw e;
      setError(note(e));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [client, connId, namespace, activityId, runId, note]);

  useEffect(() => {
    void load();
  }, [load]);
  const runningNow = detail?.activity.status === "Running";
  // While it runs, every ACTIVITY_REFRESH_MS unless another interval is chosen; a hidden tab stops and
  // asks once at once when shown again (TSK-107, TSK-223). A finished activity does not change.
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: ACTIVITY_REFRESH_MS, active, enabled: runningNow && !loading, data: detail, run: () => load(true), note });
  useTabActions({ refresh: () => void load() });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const a = detail?.activity;
  const info = detail?.info ?? {};
  const ref = { connId, namespace, activityId, runId: a?.runId ?? runId };
  const done = () => {
    setDialog(null);
    void load();
  };
  const heartbeat = info["heartbeatDetails"];
  const lastFailure = obj(info["lastFailure"]);

  return (
    <Page>
      <PageHeader
        title={activityId}
        adornment={
          <>
            <CopyButton value={activityId} what={t(($) => $.noun.activityId)} />
            {a ? <Badge appearance="tint" variant={STATUS_TONE[a.status]}>{activityStatusLabel(a.status)}</Badge> : null}
          </>
        }
        subtitle={
          <>
            {a ? `${a.activityType} · ` : ""}
            <Trans t={t} i18nKey={($) => $.activityTab.subtitle} values={{ namespace, profile: profile.name }} components={{ ns: <span className="text-body-1-strong text-fg" /> }} />
          </>
        }
        actions={
          <>
            {runningNow ? <AutoRefreshControl auto={auto} /> : null}
            <Button appearance="subtle" onClick={() => void load()} loading={loading && detail !== null}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.activityTab.refresh)}
            </Button>
            {runningNow ? (
              <>
                <Button appearance="secondary" onClick={() => setDialog("cancel")}>
                  <Icon icon={Dismiss} /> {t(($) => $.activityTab.requestCancel)}
                </Button>
                <Gated refusal={terminateGate}>
                  <Button appearance="secondary" onClick={() => setDialog("terminate")}>
                    <Icon icon={Stop} /> {t(($) => $.activityTab.terminate)}
                  </Button>
                </Gated>
              </>
            ) : null}
          </>
        }
      />
      <CancelDialog
        open={dialog === "cancel"}
        onOpenChange={(open) => !open && setDialog(null)}
        workflowId={activityId}
        description={t(($) => $.activityTab.cancelDetail)}
        busy={action.busy}
        error={action.error}
        onCancelWorkflow={(reason) => void action.run(() => client.temporal.activities.cancel({ ...ref, reason: reason || null }).then(() => undefined), done)}
      />
      <TerminateDialog
        open={dialog === "terminate"}
        onOpenChange={(open) => !open && setDialog(null)}
        workflowId={activityId}
        description={t(($) => $.activityTab.terminateDetail)}
        reasonNote={t(($) => $.activityTab.reasonNote)}
        busy={action.busy}
        error={action.error}
        onTerminate={(reason) => void action.run(() => client.temporal.activities.terminate({ ...ref, reason }).then(() => undefined), done)}
      />
      <PageRegion className="overflow-auto px-inset-lg py-inset-md">
        {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
        {!detail && !error ? <LoadingRows label={t(($) => $.activityTab.loading)} /> : null}
        {detail && a ? (
          // Keyed by the activity shown: another one in this tab starts its views afresh (TSK-207).
          <div key={`${a.activityId}\n${a.runId}`} className="flex flex-col gap-stack-md">
            <Section title={t(($) => $.activityTab.overview)}>
              <DescriptionList layout="aligned">
                <Row term={t(($) => $.activityTab.type)}>{a.activityType}</Row>
                <Row term={t(($) => $.activityTab.taskQueue)}>
                  <LinkButton place={taskQueuePlace(namespace, a.taskQueue)} onOpen={(e) => go(taskQueuePlace(namespace, a.taskQueue), e)}>{a.taskQueue}</LinkButton>
                </Row>
                <Row term={t(($) => $.activityTab.runId)}>
                  <span className="flex items-center gap-inline-xs">
                    <span className="font-mono text-code">{a.runId}</span>
                    <CopyButton value={a.runId} what={t(($) => $.noun.runId)} />
                  </span>
                </Row>
                <Row term={t(($) => $.activityTab.status)}>
                  {activityStatusLabel(a.status)}
                  {detail.runState ? ` · ${words(detail.runState).toLowerCase()}` : ""}
                  {detail.retryState && detail.retryState !== "InProgress" ? ` · ${words(detail.retryState).toLowerCase()}` : ""}
                </Row>
                <Row term={t(($) => $.activityTab.attempt)}>{detail.attempt > 0 ? String(detail.attempt) : ""}</Row>
                <Row term={t(($) => $.activityTab.scheduled)}>{formatTime(a.startTime)}</Row>
                <Row term={t(($) => $.activityTab.closed)}>{a.closeTime ? formatTime(a.closeTime) : ""}</Row>
                <Row term={t(($) => $.activityTab.duration)}>{a.durationMs === undefined ? "" : formatDuration(a.durationMs)}</Row>
                <Row term={t(($) => $.activityTab.timeouts)}>
                  {[
                    protoDuration(info["startToCloseTimeout"]) && t(($) => $.activityTab.startToClose, { span: protoDuration(info["startToCloseTimeout"]) }),
                    protoDuration(info["scheduleToCloseTimeout"]) && t(($) => $.activityTab.scheduleToClose, { span: protoDuration(info["scheduleToCloseTimeout"]) }),
                    protoDuration(info["scheduleToStartTimeout"]) && t(($) => $.activityTab.scheduleToStart, { span: protoDuration(info["scheduleToStartTimeout"]) }),
                    protoDuration(info["heartbeatTimeout"]) && t(($) => $.activityTab.heartbeat, { span: protoDuration(info["heartbeatTimeout"]) }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Row>
                <Row term={t(($) => $.activityTab.retryPolicy)}>{retryPolicyText(info["retryPolicy"])}</Row>
                <Row term={t(($) => $.activityTab.lastHeartbeat)}>{info["lastHeartbeatTime"] ? formatTime(text(info["lastHeartbeatTime"])) : ""}</Row>
                <Row term={t(($) => $.activityTab.lastWorker)}>{text(info["lastWorkerIdentity"])}</Row>
                {text(info["canceledReason"]) ? <Row term={t(($) => $.activityTab.cancelReason)}>{text(info["canceledReason"])}</Row> : null}
                {info["nextAttemptScheduleTime"] ? <Row term={t(($) => $.activityTab.nextAttempt)}>{formatTime(text(info["nextAttemptScheduleTime"]))}</Row> : null}
              </DescriptionList>
            </Section>
            <Section title={t(($) => $.activityTab.input)}>
              <PayloadValues resizable modeKey="temporal.activity.input" values={detail.input} what="Input" aria-label={t(($) => $.activityTab.inputLabel)} client={client} connId={connId} note={note} fileName={activityId} onReload={() => void load()} />
            </Section>
            {detail.failure ? (
              <Section title={t(($) => $.activityTab.failure)}>
                <Failure failure={detail.failure} />
              </Section>
            ) : detail.result ? (
              <Section title={t(($) => $.activityTab.result)}>
                <PayloadValues resizable modeKey="temporal.activity.result" values={detail.result} what="Result" aria-label={t(($) => $.activityTab.resultLabel)} client={client} connId={connId} note={note} fileName={activityId} onReload={() => void load()} />
              </Section>
            ) : (
              <Section title={t(($) => $.activityTab.result)}>
                <EmptyPart icon={Flash} title={runningNow ? t(($) => $.activityTab.stillRunning) : t(($) => $.activityTab.noResult)} />
              </Section>
            )}
            {runningNow && Object.keys(lastFailure).length > 0 ? (
              <Section title={t(($) => $.activityTab.lastFailure)}>
                <Failure failure={lastFailure} />
              </Section>
            ) : null}
            {heartbeat !== undefined ? (
              <Section title={t(($) => $.activityTab.heartbeatDetails)}>
                <PayloadValues resizable modeKey="temporal.activity.heartbeat" values={heartbeat} what="Heartbeat" aria-label={t(($) => $.activityTab.heartbeatDetails)} defaultExpandDepth={2} client={client} connId={connId} note={note} fileName={activityId} onReload={() => void load()} />
              </Section>
            ) : null}
            <Section title={t(($) => $.activityTab.allFields)}>
              <JsonView modeKey="temporal.activity.fields" value={info} defaultExpandDepth={1} aria-label={t(($) => $.activityTab.fields)} className="max-h-panel-md" />
            </Section>
          </div>
        ) : null}
        {detail === null && error === null && activityId === "" ? <EmptyPart icon={Flash} title={t(($) => $.activityTab.unnamed)} className="px-inset-lg" /> : null}
      </PageRegion>
    </Page>
  );
}
