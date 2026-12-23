// A stream's Configuration view (TSK-345, mockup nats-info-tables c-*): every setting, read only, in
// the groups of the stream form. A setting that is not set keeps its row and says "—", so a person
// learns where it is. A long value stays on one line with a copy button.
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/app/page";
import { EmptyPart } from "@/app/states";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { ReadingFrame } from "@/components/ui/reading-frame";
import type { NatsStreamInfo } from "@/gen/api";
import { cn } from "@/lib/cn";
import { List } from "@/lib/icons";
import { formatCount, formatDuration, formatSize, formatUs } from "./format";
import { Section } from "./parts";
import { SERVER_LABEL, publishingLine, retentionName } from "./stream-form";

/** Past this many characters a value is likely cut: it gets a copy button. */
const LONG = 32;

interface Setting {
  term: string;
  /** Null: not set. */
  value: string | null;
  mono?: boolean;
}

function Settings({ label, items, monoTerms = false }: { label: string; items: Setting[]; monoTerms?: boolean }) {
  const { t } = useTranslation("nats");
  return (
    // Half for the term, so no setting's name is cut; a row is as high as a small control, as every list of this screen.
    <DescriptionList aria-label={label} divided className="data-divided:[&_[data-slot=description-list-item]]:py-0 [&_[data-slot=description-list-term]]:w-1/2">
      {items.map(({ term, value, mono }) => (
        <DescriptionListItem key={term} className="min-h-control-sm items-center">
          <DescriptionListTerm className={cn("truncate", monoTerms && "font-mono")} title={term}>
            {term}
          </DescriptionListTerm>
          <DescriptionListDetails className="flex items-center gap-inline-xs">
            <span className={cn("min-w-0 truncate", value === null ? "text-fg-muted" : mono && "font-mono")} title={value ?? undefined}>
              {value ?? "—"}
            </span>
            {value !== null && value.length > LONG ? <CopyButton className="shrink-0" value={value} what={t(($) => $.copy.setting, { term })} /> : null}
          </DescriptionListDetails>
        </DescriptionListItem>
      ))}
    </DescriptionList>
  );
}

export function ConfigView({ info }: { info: NatsStreamInfo }) {
  const { t } = useTranslation("nats");
  const c = info.config;
  // The server writes `_nats.*` on every stream: only a person's labels are settings.
  const labels = Object.entries(c.metadata ?? {}).filter(([key]) => !SERVER_LABEL.test(key));
  const count = (n: number | undefined) => (n === undefined ? null : formatCount(n));
  const size = (n: number | undefined) => (n === undefined ? null : formatSize(n));
  const duration = (ms: number | undefined) => (ms === undefined ? null : formatDuration(ms));
  const yes = (b: boolean) => (b ? t(($) => $.value.yes) : t(($) => $.value.no));
  const allowed = (b: boolean) => (b ? t(($) => $.value.allowed) : t(($) => $.value.off));
  const placement = c.placement ? [c.placement.cluster ? t(($) => $.value.cluster, { name: c.placement.cluster }) : "", c.placement.tags.join(", ")].filter(Boolean).join(" · ") : "";
  const limits = t(($) => $.field.limits);
  const storage = t(($) => $.field.storage);
  const publishing = t(($) => $.streamForm.publishing);
  const reading = t(($) => $.streamForm.readingDeleting);
  const metadata = t(($) => $.streamForm.metadata);
  return (
    <div className="min-h-0 flex-1 overflow-auto px-inset-lg py-inset-md">
      <ReadingFrame className="@container">
        <div className="grid grid-cols-1 items-start gap-x-inline-xl gap-y-stack-lg @3xl:grid-cols-2">
          <Section title={limits}>
            <Settings
              label={limits}
              items={[
                { term: t(($) => $.streamForm.maxMessages), value: count(c.maxMessages) },
                { term: t(($) => $.field.maxBytes), value: size(c.maxBytes) },
                { term: t(($) => $.streamForm.maxAge), value: duration(c.maxAgeMs) },
                { term: t(($) => $.streamForm.perSubject), value: count(c.maxMessagesPerSubject) },
                { term: t(($) => $.streamForm.maxMessageSize), value: size(c.maxMessageSize) },
                { term: t(($) => $.streamForm.maxConsumers), value: count(c.maxConsumers) },
                { term: t(($) => $.streamForm.maxAckPending), value: c.consumerMaxAckPending === -1 ? t(($) => $.value.noLimit) : count(c.consumerMaxAckPending) },
                { term: t(($) => $.streamForm.inactiveThreshold), value: duration(c.consumerInactiveThresholdMs) },
              ]}
            />
          </Section>
          <Section title={storage}>
            <Settings
              label={storage}
              items={[
                { term: storage, value: c.compression === "s2" ? `${c.storage}, ${t(($) => $.value.s2Compression)}` : c.storage },
                { term: t(($) => $.term.retention), value: retentionName(c.retention) },
                { term: t(($) => $.term.discardTitle), value: c.discardNewPerSubject ? t(($) => $.stream.discardPerSubject, { discard: c.discard }) : c.discard },
                { term: t(($) => $.field.replicas), value: String(c.replicas) },
                { term: t(($) => $.streamForm.placement), value: placement || null },
                { term: t(($) => $.streamForm.firstSequence), value: (c.firstSequence ?? 0) > 1 ? String(c.firstSequence) : null },
                { term: t(($) => $.field.created), value: formatUs(info.createdUs) || null },
              ]}
            />
          </Section>
          <Section title={publishing}>
            <Settings
              label={publishing}
              items={[
                { term: t(($) => $.term.subjectsTitle), value: c.subjects.join(", ") || null, mono: true },
                { term: publishing, value: publishingLine(c) },
                { term: t(($) => $.stream.duplicates), value: c.duplicateWindowMs !== undefined ? t(($) => $.stream.window, { duration: formatDuration(c.duplicateWindowMs) }) : t(($) => $.value.serverDefault) },
                {
                  term: t(($) => $.streamForm.messageTtl),
                  value: c.allowMessageTtl ? (c.subjectDeleteMarkerTtlMs !== undefined ? t(($) => $.streamForm.line.ttlMarker, { marker: formatDuration(c.subjectDeleteMarkerTtlMs) }) : t(($) => $.streamForm.line.ttlOn)) : t(($) => $.streamForm.line.ttlOff),
                },
                { term: t(($) => $.term.rollup), value: allowed(c.allowRollup) },
                { term: t(($) => $.streamForm.subjectTransform), value: c.subjectTransform ? `${c.subjectTransform.source || ">"} → ${c.subjectTransform.destination}` : null, mono: true },
                { term: t(($) => $.streamForm.republish), value: c.republish ? `${c.republish.source || ">"} → ${c.republish.destination}${c.republish.headersOnly ? ` · ${t(($) => $.stream.headersOnly)}` : ""}` : null, mono: true },
              ]}
            />
          </Section>
          <div className="flex min-w-0 flex-col gap-stack-lg">
            <Section title={reading}>
              <Settings
                label={reading}
                items={[
                  { term: t(($) => $.term.directGet), value: allowed(c.allowDirect) },
                  { term: t(($) => $.term.denyDelete), value: yes(c.denyDelete) },
                  { term: t(($) => $.term.denyPurge), value: yes(c.denyPurge) },
                ]}
              />
            </Section>
            <Section title={metadata}>{labels.length > 0 ? <Settings label={metadata} monoTerms items={labels.map(([term, value]) => ({ term, value, mono: true }))} /> : <EmptyPart icon={List} title={t(($) => $.stream.noMetadata)} />}</Section>
          </div>
        </div>
      </ReadingFrame>
    </div>
  );
}
