// `nats.streams {}`: the account's streams as a table (`nats.js.streams.list`: name, subjects,
// storage, messages, bytes, consumers; when it was created is in its Configuration), a subject to find the streams that take it, and
// New stream. The streams behind KV buckets and object stores show only when asked. The tree's Streams group opens it (DOC-21 Open question 47: §6.2 lists no tab for
// the list itself). JetStream off says so.
import type { LinkEvent } from "../types";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { linkTo, useCreateRequest } from "@/app/tab-view";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LinkButton, NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import type { NatsStreamSummary } from "@/gen/api";
import { Add, ArrowClockwise, Database } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, TabProps } from "../types";
import { StreamSheet } from "./StreamSheet";
import { formatCount, formatSize } from "./format";
import { FirstUse, NothingFound } from "./parts";
import { useTranslation } from "react-i18next";
import { validatePattern } from "./profile";
import { isBackingStream, reloadStreams } from "./tree-data";
import { PlaceRowButton } from "@/app/place-link";

export function StreamsTab({ tab, profile, connId, client, active, useTabActions, note, openTab, go: goProp, navigate }: TabProps) {
  const { t } = useTranslation("nats");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const notify = useContext(NoticeContext);
  const [streams, setStreams] = useState<NatsStreamSummary[] | null>(null);
  // The subject `streams` was asked for: the field may already hold another.
  const [listed, setListed] = useState("");
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [subject, setSubject] = useState("");
  const [creating, setCreating] = useState(false);
  useCreateRequest({ tab, navigate }, () => setCreating(true));
  const [backing, setBacking] = useState(false);
  const generation = useRef(0);
  const sort = useTableSort<NatsStreamSummary>({ tab, navigate }, "streams", {
    name: (s) => s.name,
    subjects: (s) => s.subjects.join(", "),
    storage: (s) => `${s.storage} ${s.retention}`,
    messages: (s) => s.messages,
    bytes: (s) => s.bytes,
    consumers: (s) => s.consumers,
  });
  const subjectProblem = subject.trim() === "" ? null : validatePattern(subject.trim());

  // `quiet`: the auto refresh (no skeleton, the rows stay on failure, which is thrown), and it never
  // makes a newer manual load stale.
  const load = useCallback(async (quiet = false) => {
    if (connId === null || subjectProblem) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const list = await client.nats.js.streams.list({ connId, subject: subject.trim() || null });
      if (mine !== generation.current) return;
      setStreams(list);
      setListed(subject.trim());
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, note, subject, subjectProblem]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);
  useTabActions({ refresh: () => void load(), primary: () => setCreating(true) });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading && streams !== null, data: streams, run: () => load(true), note });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const streamPlace = (name: string) => ({ kind: "nats.stream", params: { stream: name }, title: name });
  const open = (name: string, event?: LinkEvent) => go(streamPlace(name), event);
  const all = streams ?? [];
  const hidden = all.filter(isBackingStream).length;
  const shown = sort.rows(backing ? all : all.filter((s) => !isBackingStream(s)));
  // Nothing to filter and one way forward: the empty state's own New stream.
  const firstUse = streams !== null && shown.length === 0 && listed === "" && !error;
  const unread = error !== null && streams === null;
  const create = (
    <Button appearance="primary" onClick={() => setCreating(true)}>
      <Icon icon={Add} /> {t(($) => $.streamForm.newTitle)}
    </Button>
  );
  return (
    <Page>
      <PageHeader
        title={t(($) => $.term.streamsTitle)}
        subtitle={[profile.name, streams ? (subject.trim() ? t(($) => $.streams.taking, { streams: t(($) => $.count.streams, { count: shown.length }), subject: subject.trim() }) : t(($) => $.count.streams, { count: shown.length })) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            {/* On first use the empty state has it; after a read that failed nothing says what is there. */}
            {firstUse || unread ? null : create}
          </>
        }
      />
      <PageRegion className="mt-stack-md">
        {unread || (firstUse && all.length === 0) ? null : (
          <div className="flex items-center gap-inline-sm px-inset-lg py-stack-sm">
            <SearchInput aria-label={t(($) => $.streams.search)} value={subject} onValueChange={setSubject} placeholder={t(($) => $.streams.searchPlaceholder)} className="max-w-panel-md font-mono" />
            {subjectProblem ? <span className="text-caption-1 text-danger-fg">{subjectProblem}</span> : null}
            <span className="flex-1" />
            {hidden > 0 || backing ? (
              <label className="flex items-center gap-inline-sm text-body-1 text-fg-muted">
                <Switch checked={backing} onCheckedChange={setBacking} /> {t(($) => $.streams.showBacking, { count: hidden })}
              </label>
            ) : null}
          </div>
        )}
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {streams === null && loading ? <LoadingRows label={t(($) => $.streams.loading)} /> : null}
        {streams !== null && shown.length === 0 && !error ? (
          listed ? (
            <NothingFound title={t(($) => $.streams.noMatch, { subject: listed })} onClear={() => setSubject("")} />
          ) : (
            <FirstUse icon={Database} title={t(($) => $.streams.none, { profile: profile.name })}>
              {create}
            </FirstUse>
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.term.streamsTitle)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("nats.streams.6")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("name")}>{t(($) => $.field.name)}</TableHead>
                <TableHead {...sort.head("subjects")}>{t(($) => $.term.subjectsTitle)}</TableHead>
                <TableHead {...sort.head("storage")}>{t(($) => $.field.storage)}</TableHead>
                <TableHead align="end" {...sort.head("messages")}>{t(($) => $.term.messagesTitle)}</TableHead>
                <TableHead align="end" {...sort.head("bytes")}>{t(($) => $.term.bytesTitle)}</TableHead>
                <TableHead align="end" {...sort.head("consumers")}>{t(($) => $.term.consumersTitle)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((s) => (
                <TableRow key={s.name}>
                  {/* These two share what the others leave, and are cut first: all six columns stay in view. */}
                  <TableCell className="w-3/5 max-w-0">
                    <span className="flex items-center gap-inline-sm">
                      <LinkButton className="font-mono" title={s.name} place={streamPlace(s.name)} onOpen={(e) => open(s.name, e)}>
                        {s.name}
                      </LinkButton>
                      <PlaceRowButton place={streamPlace(s.name)} />
                      {s.sealed ? (
                        <Badge appearance="tint" variant="warning" className="shrink-0">
                          {t(($) => $.value.sealed)}
                        </Badge>
                      ) : null}
                      {s.mirror ? (
                        <Badge appearance="tint" variant="info" className="shrink-0" title={t(($) => $.value.mirrorOf, { name: s.mirror })}>
                          {t(($) => $.monitor.badge.mirror)}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="w-2/5 max-w-0 font-mono" title={s.subjects.join(", ") || undefined}>{s.subjects.join(", ") || t(($) => $.value.none)}</TableCell>
                  <TableCell>
                    {s.storage} · {s.retention === "workQueue" ? t(($) => $.term.workQueue) : s.retention}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatCount(s.messages)}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatSize(s.bytes)}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatCount(s.consumers)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
      <StreamSheet
        open={creating}
        onOpenChange={setCreating}
        profileName={profile.name}
        connId={connId}
        client={client}
        onSaved={(info) => {
          notify({ title: t(($) => $.streams.created, { name: info.config.name }), type: "success", action: { label: t(($) => $.streams.open), onClick: () => open(info.config.name) } });
          void load();
          void reloadStreams(connId, client);
        }}
      />
    </Page>
  );
}
