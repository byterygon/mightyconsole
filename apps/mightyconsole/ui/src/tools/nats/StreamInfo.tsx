// A stream's Info view (TSK-345, mockup nats-info-tables i-*): six summary cards (Messages and
// Consumers open their tab), the limits as meters coloured by the Monitor's Near a limit thresholds of
// this stream, the busiest subjects compared with plain bars (each opens Messages filtered by it), and
// the cluster with the mirror and sources. The settings are in the Configuration view (StreamConfig).
import { useTranslation } from "react-i18next";
import { LinkButton } from "@/app/page";
import { EmptyPart } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadingFrame } from "@/components/ui/reading-frame";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import type { NatsSourceState, NatsStreamInfo } from "@/gen/api";
import { focusRing } from "@/lib/control";
import { cn } from "@/lib/cn";
import { ChevronRight, Stream } from "@/lib/icons";
import type { ReactNode } from "react";
import { ClusterPart, type ClusterPartProps } from "./ClusterPart";
import { formatCount, formatDuration, formatLongCount, formatShortCount, formatSize } from "./format";
import type { NearLimit } from "./monitor/rules";
import { Ago, Section, SectionRow, Usage } from "./parts";
import { discardLine } from "./stream-form";

/** One number of the stream; with `open` the card is the way to the tab that lists it. */
function Card({ label, value, full, caption, captionFull, open }: { label: string; value: ReactNode; full?: string | undefined; caption?: string | undefined; captionFull?: string | undefined; open?: { title: string; run(): void } }) {
  return (
    <Stat
      size="sm"
      className={cn("rounded-lg border border-border-subtle bg-surface px-inset-sm py-inset-sm text-start", open && cn("cursor-pointer hover:bg-layer-alt", focusRing))}
      {...(open ? { render: <button type="button" onClick={open.run} title={open.title} /> } : {})}
    >
      <StatLabel render={<span />} className="flex items-center gap-inline-xs text-caption-1">
        <span className="min-w-0 truncate">{label}</span>
        {open ? <Icon icon={ChevronRight} size="xs" className="ms-auto shrink-0" /> : null}
      </StatLabel>
      <StatValue render={<span />} title={full}>
        {value}
      </StatValue>
      {caption ? (
        <StatDescription render={<span />} className="truncate" title={captionFull ?? caption}>
          {caption}
        </StatDescription>
      ) : null}
    </Stat>
  );
}

function SourceRows({ sources }: { sources: NatsSourceState[] }) {
  const { t } = useTranslation("nats");
  return (
    <ul className="flex flex-col">
      {sources.map((m) => (
        <SectionRow key={m.name}>
          <span className="min-w-0 flex-1 truncate font-mono" title={m.name}>
            {m.name}
          </span>
          {m.filterSubject ? (
            <span className="min-w-0 truncate font-mono text-fg-muted" title={m.filterSubject}>
              {m.filterSubject}
            </span>
          ) : null}
          <span className={cn("shrink-0 tabular-nums", m.lag > 0 ? "text-warning-fg" : "text-fg-muted")}>{t(($) => $.value.lag, { n: formatCount(m.lag) })}</span>
        </SectionRow>
      ))}
    </ul>
  );
}

export function InfoView({ info, near, onSubject, onView, onPublish, cluster }: { info: NatsStreamInfo; near: NearLimit | null; onSubject(subject: string): void; onView(view: "messages" | "consumers"): void; /** Absent: nothing can be published to this stream. */ onPublish: (() => void) | undefined; cluster: Omit<ClusterPartProps, "info"> }) {
  const { t } = useTranslation("nats");
  const c = info.config;
  const s = info.state;
  const has = s.messages > 0;
  const max = info.subjectCounts[0]?.messages ?? 0;
  const deleted = (n: string) => t(($) => $.stream.deletedInside, { n });
  const sources = [...(info.mirror ? [info.mirror] : []), ...info.sources];
  return (
    <div className="min-h-0 flex-1 overflow-auto px-inset-lg py-inset-md">
      <ReadingFrame className="@container gap-stack-lg">
        <div role="group" aria-label={t(($) => $.stream.summary)} className="grid grid-cols-3 gap-inline-md @3xl:grid-cols-6">
          <Card
            label={t(($) => $.term.messagesTitle)}
            value={formatLongCount(s.messages)}
            full={formatCount(s.messages)}
            {...(s.deleted > 0 ? { caption: deleted(formatLongCount(s.deleted, 1_000_000)), captionFull: deleted(formatCount(s.deleted)) } : {})}
            open={{ title: t(($) => $.stream.openView, { view: t(($) => $.term.messagesTitle) }), run: () => onView("messages") }}
          />
          <Card label={t(($) => $.term.bytesTitle)} value={formatSize(s.bytes)} full={formatSize(s.bytes)} />
          <Card label={t(($) => $.term.subjectsTitle)} value={formatLongCount(s.subjects)} full={formatCount(s.subjects)} />
          <Card label={t(($) => $.term.consumersTitle)} value={formatLongCount(s.consumers)} full={formatCount(s.consumers)} open={{ title: t(($) => $.stream.openView, { view: t(($) => $.term.consumersTitle) }), run: () => onView("consumers") }} />
          <Card label={t(($) => $.stream.firstMessage)} value={has && s.firstUs ? <Ago us={s.firstUs} /> : "—"} caption={has ? t(($) => $.value.seq, { sequence: String(s.firstSequence) }) : undefined} />
          {/* A purged stream still says where its sequence stopped. */}
          <Card label={t(($) => $.stream.lastMessage)} value={s.lastSequence > 0 && s.lastUs ? <Ago us={s.lastUs} /> : "—"} caption={s.lastSequence > 0 ? t(($) => $.value.seq, { sequence: String(s.lastSequence) }) : undefined} />
        </div>
        <Section title={t(($) => $.field.limits)} note={discardLine(info)}>
          <div className="grid grid-cols-1 gap-inline-xl @xl:grid-cols-3">
            <Usage label={t(($) => $.term.bytesTitle)} used={s.bytes} limit={c.maxBytes} format={formatSize} near={near} />
            <Usage label={t(($) => $.term.messagesTitle)} used={s.messages} limit={c.maxMessages} format={formatCount} near={near} />
            <Usage label={t(($) => $.stream.age)} used={has && s.firstUs ? Math.max(0, Date.now() - s.firstUs / 1000) : null} limit={c.maxAgeMs} format={formatDuration} near={near} aging />
          </div>
        </Section>
        <div className="grid grid-cols-1 items-start gap-x-inline-xl gap-y-stack-lg @3xl:grid-cols-2">
          <Section title={t(($) => $.stream.busiest)}>
            {info.subjectCounts.length === 0 ? (
              <EmptyPart icon={Stream} title={t(($) => $.stream.noMessages, { name: c.name })}>
                {onPublish ? (
                  <Button appearance="secondary" size="small" onClick={onPublish}>
                    {t(($) => $.stream.publishMessage)}
                  </Button>
                ) : null}
              </EmptyPart>
            ) : (
              <ul className="flex flex-col">
                {info.subjectCounts.map((sc) => (
                  <SectionRow key={sc.subject}>
                    <span className="flex min-w-0 flex-1">
                      <LinkButton className="font-mono" onClick={() => onSubject(sc.subject)} title={t(($) => $.stream.messagesOn, { subject: sc.subject })}>
                        {sc.subject}
                      </LinkButton>
                    </span>
                    {/* It compares the subjects with each other, not with a limit: neither Meter nor Progress. */}
                    <span aria-hidden="true" className="h-track w-1/4 shrink-0">
                      <span className="block h-full min-w-px rounded-e-sm bg-chart-1" style={{ width: `${max > 0 ? (sc.messages / max) * 100 : 0}%` }} />
                    </span>
                    <span className="w-control-lg shrink-0 text-end tabular-nums" title={formatCount(sc.messages)}>
                      {formatShortCount(sc.messages)}
                    </span>
                  </SectionRow>
                ))}
              </ul>
            )}
          </Section>
          <div className="flex min-w-0 flex-col gap-stack-lg">
            <ClusterPart info={info} {...cluster} />
            {sources.length > 0 ? (
              <Section title={info.mirror ? t(($) => $.stream.mirrorOfTitle) : t(($) => $.term.sourcesTitle)}>
                <SourceRows sources={sources} />
              </Section>
            ) : null}
          </div>
        </div>
      </ReadingFrame>
    </div>
  );
}
