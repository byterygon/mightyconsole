// The pane beside the Timeline (Mightyconsole spec §9.3, TSK-100; the mockup frame
// `temporal-timeline`): a click or Enter on a bar, diamond or pin shows here what it stands for,
// with no trip to History. Its kind and state, the times with the waits, the worker, the retry
// policy, the failure with Copy, and its own events, each unfolding to its attributes with the
// payloads decoded. The facts come from `itemDetail` (timeline-detail.ts).
import type { LinkEvent } from "../types";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { JsonView } from "@/app/json-view";
import { LargeStubCard, largeStubs, withoutPreviews, type LargeStub } from "./LargePayload";
import { CopyButton, NoticeContext } from "@/app/page";
import { EmptyLine } from "@/app/states";
import { cn } from "@/lib/cn";
import type { HistoryEvent } from "@/gen/api";
import { ArrowImport, CheckmarkCircle, ChevronDown, ChevronRight, Clock, Copy, ErrorCircle, Flash, Link, List, Pin, Play, SplitVertical, Window, type IconDefinition } from "@/lib/icons";
import { focusRing } from "@/lib/control";
import { clockText, eventMs, stateText, type ItemInfo, type ItemStatus, type LaneKind } from "./history";
import { EventIcon, payloadLabel } from "./HistoryPanel";
import { itemDetail } from "./timeline-detail";

/** The Timeline's lane icons, by kind. */
export const KIND_ICON: Record<LaneKind, IconDefinition> = { workflow: Link, workflowTask: List, activity: Flash, timer: Clock, child: SplitVertical, signal: Play, update: ArrowImport, marker: Pin };
const ITEM_BADGE: Record<ItemStatus, "accent" | "success" | "danger" | "warning" | "info" | "neutral"> = { running: "info", success: "success", danger: "danger", warning: "warning", info: "info", neutral: "neutral" };

/** The icon before the title: the outcome when there is one, else the kind's. */
function ItemIcon({ info }: { info: ItemInfo }) {
  if (info.status === "danger") return <Icon icon={ErrorCircle} className="shrink-0 text-danger-fg" />;
  if (info.status === "success" && info.kind !== "workflowTask") return <Icon icon={CheckmarkCircle} className="shrink-0 text-success-fg" />;
  return <Icon icon={KIND_ICON[info.kind]} className="shrink-0 text-fg-muted" />;
}

export interface TimelinePaneProps {
  /** The selected item, or undefined when nothing is selected. */
  info: ItemInfo | undefined;
  /** The failure to open (a mark picked on the chart, "next failure"); the item's last one when absent. */
  failureId?: string | null | undefined;
  /** The loaded events by id (the HistoryStore, TSK-109). */
  events: { get(id: number): HistoryEvent | undefined };
  pending: readonly Record<string, unknown>[];
  now: number;
  /** Opens a child workflow in its own tab. */
  onOpenWorkflow?: ((workflowId: string, runId?: string, event?: LinkEvent) => void) | undefined;
  /** Opens a payload kept on the server in its own tab. */
  onOpenPayload?: ((stub: LargeStub, label: string) => void) | undefined;
}

/** An event's input or result, so it is read without unfolding events (TSK-202). */
function Data({ title, eventId, value, onOpenPayload }: { title: "Input" | "Result"; eventId: number; value: unknown; onOpenPayload?: ((stub: LargeStub, label: string) => void) | undefined }) {
  const { t } = useTranslation("temporal");
  const stubs = largeStubs(value);
  const heading = t(($) => $.data[title]);
  return (
    <section aria-label={heading} className="flex flex-col gap-stack-xs">
      <h4 className="text-body-1-strong text-fg">{heading}</h4>
      {stubs.map(({ path, stub }) => (
        <LargeStubCard key={stub.id + path} stub={stub} label={`${title.toLowerCase()}${path}`} onOpen={() => onOpenPayload?.(stub, t(($) => $.data.eventLabel, { id: eventId, path: `${title.toLowerCase()}${path}` }))} />
      ))}
      {/* With stubs, the JSON only says what else there is. */}
      {stubs.length > 0 && Array.isArray(value) && stubs.length === value.length ? null : <JsonView resizable modeKey={`temporal.timeline.${title.toLowerCase()}`} value={withoutPreviews(value)} defaultExpandDepth={3} aria-label={t(($) => $.data.ofEvent, { what: heading, id: eventId })} className="max-h-panel-md" />}
    </section>
  );
}

/** The pane's content; the Timeline puts it in its `aside`. Keyed by the item, so its folds reset. */
export function TimelinePane({ info, failureId, events, pending, now, onOpenWorkflow, onOpenPayload }: TimelinePaneProps) {
  const { t } = useTranslation("temporal");
  if (!info) {
    return (
      <div className="px-inset-md py-inset-sm">
        <EmptyLine>{t(($) => $.timeline.hint)}</EmptyLine>
      </div>
    );
  }
  return <ItemPane key={`${info.firstEventId}:${failureId ?? ""}`} failureId={failureId} info={info} byId={events} pending={pending} now={now} onOpenWorkflow={onOpenWorkflow} onOpenPayload={onOpenPayload} />;
}

function ItemPane({ info, failureId, byId, pending, now, onOpenWorkflow, onOpenPayload }: { failureId?: string | null | undefined; onOpenPayload?: ((stub: LargeStub, label: string) => void) | undefined; info: ItemInfo; byId: { get(id: number): HistoryEvent | undefined }; pending: readonly Record<string, unknown>[]; now: number; onOpenWorkflow?: ((workflowId: string, runId?: string, event?: LinkEvent) => void) | undefined }) {
  const notify = useContext(NoticeContext);
  const { t } = useTranslation("temporal");
  const detail = itemDetail(info, byId, pending, now);
  // The first event starts open, as the mockup draws it; the others unfold on a click.
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set(detail.events.slice(0, 1).map((e) => e.eventId)));
  const toggle = (id: number) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const failures = detail.failures;
  const [opened, setOpened] = useState<string | null>(() => (failureId && failures.some((f) => f.id === failureId) ? failureId : (failures[failures.length - 1]?.id ?? null)));
  const copyFailure = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify({ title: i18n.t(($) => $.copy.copied, { ns: "shell", what: t(($) => $.noun.failure) }), description: value.length > 64 ? `${value.slice(0, 61)}…` : value, type: "success" });
    } catch {
      notify({ title: i18n.t(($) => $.copy.failed, { ns: "shell", what: t(($) => $.noun.failure) }), description: i18n.t(($) => $.copy.failedDetail, { ns: "shell" }), type: "warning" });
    }
  };
  const workflow = detail.workflow;
  // "Failed before it completed" for an activity that went on to succeed, "Last failure" while it retries.
  const heading = info.kind === "activity" && info.state === "Completed" ? t(($) => $.failure.beforeCompleted) : info.kind === "activity" && info.state === "Retrying" ? t(($) => $.failure.last) : t(($) => $.failure.heading);

  return (
    <div className="flex flex-col gap-stack-md px-inset-lg py-inset-md">
      <div className="flex flex-col gap-stack-xs">
        <h3 className="flex min-w-0 flex-wrap items-center gap-inline-sm text-body-1-strong text-fg">
          <ItemIcon info={info} />
          <span className="min-w-0 break-all">{detail.title}</span>
          {detail.copy ? <CopyButton value={detail.copy.value} what={detail.copy.what} /> : null}
          <Badge appearance="tint" variant={ITEM_BADGE[info.status]}>
            {stateText(info.state)}
          </Badge>
        </h3>
        {detail.context.length > 0 ? <p className="text-body-1 text-fg-muted">{detail.context.join(" · ")}</p> : null}
      </div>
      {workflow && onOpenWorkflow ? (
        <Button size="small" appearance="secondary" className="self-start" onClick={(e) => onOpenWorkflow(workflow.workflowId, workflow.runId, e)} onAuxClick={(e) => e.button === 1 && onOpenWorkflow(workflow.workflowId, workflow.runId, e)}>
          <Icon icon={Window} /> {t(($) => $.timeline.open, { workflow: workflow.workflowId })}
        </Button>
      ) : null}
      <DescriptionList layout="aligned" aria-label={t(($) => $.timeline.facts)}>
        {detail.facts.map((f) => (
          <DescriptionListItem key={f.label}>
            <DescriptionListTerm>{f.label}</DescriptionListTerm>
            <DescriptionListDetails className="flex min-w-0 items-center gap-inline-xs">
              <span className={cn("min-w-0 break-all", f.mono && "font-mono text-code")}>{f.value}</span>
              {f.copy ? <CopyButton value={f.copy.value} what={f.copy.what} /> : null}
            </DescriptionListDetails>
          </DescriptionListItem>
        ))}
      </DescriptionList>
      {failures.length > 0 ? (
        <section aria-label={heading} className="flex flex-col gap-stack-sm">
          <div className="flex items-center justify-between gap-inline-md">
            <h4 className="text-body-1-strong text-fg">{heading}</h4>
            {failures.length > 1 ? (
              <Button size="small" appearance="subtle" onClick={() => void copyFailure(failures.map((f) => `${f.attempt ? `${f.attempt}: ` : ""}${f.text}`).join("\n\n"))}>
                <Icon icon={Copy} /> {t(($) => $.failure.copyAll)}
              </Button>
            ) : null}
          </div>
          <ul className="flex flex-col rounded-md border border-border-subtle">
            {failures.map((f) => {
              const isOpen = opened === f.id;
              return (
                <li key={f.id} data-failure={f.id} className="flex flex-col border-b border-border-subtle last:border-b-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpened(isOpen ? null : f.id)}
                    className={cn("flex min-h-control-md w-full min-w-0 cursor-default items-center gap-inline-sm rounded-md px-inline-sm py-stack-xs text-start text-body-1 text-fg hover:bg-hover", focusRing)}
                  >
                    <Icon icon={isOpen ? ChevronDown : ChevronRight} className="size-icon-md shrink-0 text-fg-muted" />
                    <Icon icon={ErrorCircle} className={cn("shrink-0", f.tone === "danger" ? "text-danger-fg" : "text-warning-fg")} />
                    {f.attempt ? <span className="shrink-0 text-fg-muted">{f.attempt}</span> : null}
                    <span className="min-w-0 flex-1 break-words">{f.summary}</span>
                    <span className="shrink-0 font-mono text-code text-fg-muted">{f.time}</span>
                  </button>
                  {isOpen ? (
                    <div className="flex flex-col gap-stack-xs ps-inline-xl pe-inline-sm pb-stack-sm">
                      <Button size="small" appearance="subtle" className="self-end" onClick={() => void copyFailure(f.text)}>
                        <Icon icon={Copy} /> {t(($) => $.timeline.copy)}
                      </Button>
                      <CodeBlock code={f.text} language="text" wrap appearance="inset" aria-label={t(($) => $.timeline.failureChain)} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {detail.notKept ? <p className="text-caption-1 text-fg-muted">{detail.notKept}</p> : null}
        </section>
      ) : null}
      {(["input", "result"] as const).flatMap((key) =>
        detail.events.flatMap((e) => {
          const value = e.attributes[key];
          return value === undefined || value === null || (Array.isArray(value) && value.length === 0) ? [] : [<Data key={`${key}-${e.eventId}`} title={key === "input" ? "Input" : "Result"} eventId={e.eventId} value={value} onOpenPayload={onOpenPayload} />];
        }),
      )}
      <section aria-label={t(($) => $.timeline.events)} className="flex flex-col gap-stack-sm">
        <h4 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
          {t(($) => $.timeline.events)} <span className="text-body-1 text-fg-muted">{detail.events.length}</span>
        </h4>
        <ul className="flex flex-col rounded-md border border-border-subtle">
          {detail.events.map((e) => {
            const isOpen = open.has(e.eventId);
            return (
              <li key={e.eventId} className="flex flex-col border-b border-border-subtle last:border-b-0">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggle(e.eventId)}
                  className={cn("flex h-control-md w-full min-w-0 cursor-default items-center gap-inline-sm rounded-md px-inline-sm text-start text-body-1 text-fg hover:bg-hover", focusRing)}
                >
                  <Icon icon={isOpen ? ChevronDown : ChevronRight} className="size-icon-md shrink-0 text-fg-muted" />
                  <span className="font-mono text-code text-fg-muted">{e.eventId}</span>
                  <EventIcon event={e} />
                  <span className="min-w-0 flex-1 truncate">{e.eventType}</span>
                  <span className="shrink-0 font-mono text-code text-fg-muted">{clockText(eventMs(e), true)}</span>
                </button>
                {isOpen ? (
                  <div className="flex flex-col gap-stack-xs ps-inline-xl pe-inline-sm pb-stack-sm">
                    <span className="text-caption-1 text-fg-muted">{payloadLabel(e.encodings)}</span>
                    <JsonView modeKey="temporal.event.attributes" value={withoutPreviews(e.attributes)} defaultExpandDepth={2} aria-label={t(($) => $.data.attributes, { id: e.eventId })} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
