// `kafka.topics {}` (DOC-21 §7.3 "Topics"): name, partitions, replication factor, messages (high
// minus low watermarks; none when a partition has no reachable leader), a name filter, internal
// topics on request, and Create topic. The tree's Topics node opens it, as Streams does for NATS.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatCount } from "@/app/messages";
import { LinkButton, NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { PlaceRowButton } from "@/app/place-link";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { linkTo, useCreateRequest } from "@/app/tab-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaTopicSummary } from "@/gen/api";
import { Add, ArrowClockwise, Stream } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { TopicSheet } from "./TopicSheet";
import { reloadTopics } from "./tree-data";

export const topicPlace = (topic: string) => ({ kind: "kafka.topic", params: { topic }, title: topic });

export function TopicsTab({ tab, profile, connId, client, useTabActions, note, openTab, go: goProp, navigate }: TabProps) {
  const { t } = useTranslation("kafka");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const notify = useContext(NoticeContext);
  const [topics, setTopics] = useState<KafkaTopicSummary[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [find, setFind] = useState("");
  const [internal, setInternal] = useState(false);
  const [creating, setCreating] = useState(false);
  useCreateRequest({ tab, navigate }, () => setCreating(true));
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const list = await client.kafka.topics.list({ connId, includeInternal: true });
      if (mine === generation.current) setTopics([...list].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load(), primary: () => setCreating(true) });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const open = (name: string, event?: LinkEvent) => go(topicPlace(name), event);
  const all = topics ?? [];
  const hidden = all.filter((x) => x.internal).length;
  const shown = all.filter((x) => (internal || !x.internal) && x.name.includes(find.trim()));
  return (
    <Page>
      <PageHeader
        title={t(($) => $.topics.title)}
        subtitle={[profile.name, topics ? t(($) => $.topics.count, { count: shown.length }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Button appearance="primary" onClick={() => setCreating(true)} disabled={error !== null && topics === null}>
              <Icon icon={Add} /> {t(($) => $.topicForm.title)}
            </Button>
          </>
        }
      />
      <PageRegion className="mt-stack-md">
        <div className="flex items-center gap-inline-sm px-inset-lg pb-stack-sm">
          <SearchInput aria-label={t(($) => $.topics.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.topics.findPlaceholder)} className="max-w-panel-md font-mono" />
          <span className="flex-1" />
          {hidden > 0 ? (
            <label className="flex items-center gap-inline-sm text-body-1 text-fg-muted">
              <Switch checked={internal} onCheckedChange={setInternal} /> {t(($) => $.topics.showInternal, { count: hidden })}
            </label>
          ) : null}
        </div>
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {topics === null && loading ? <LoadingRows label={t(($) => $.topics.loading)} /> : null}
        {topics !== null && shown.length === 0 && !error ? (
          find.trim() ? (
            <NoMatch title={t(($) => $.topics.noneMatching, { text: find.trim() })} onClear={() => setFind("")} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={Stream} title={t(($) => $.topics.none)} className="px-inset-lg">
              <Button appearance="secondary" onClick={() => setCreating(true)}>
                {t(($) => $.topicForm.title)}
              </Button>
            </EmptyPart>
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.topics.title)} className={cn("min-h-0 flex-1", gutterTable)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.topics.name)}</TableHead>
                <TableHead align="end">{t(($) => $.topics.partitions)}</TableHead>
                <TableHead align="end">{t(($) => $.topics.replicationFactor)}</TableHead>
                <TableHead align="end">{t(($) => $.topics.messages)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((x) => (
                <TableRow key={x.name}>
                  <TableCell>
                    <span className="flex items-center gap-inline-sm">
                      <LinkButton className="font-mono" place={topicPlace(x.name)} onOpen={(e) => open(x.name, e)}>
                        {x.name}
                      </LinkButton>
                      <PlaceRowButton place={topicPlace(x.name)} />
                      {x.internal ? (
                        <Badge appearance="tint" variant="neutral">
                          {t(($) => $.topics.internal)}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatCount(x.partitions)}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatCount(x.replicationFactor)}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {x.messages === undefined ? <span className="text-fg-muted">{t(($) => $.value.unknown)}</span> : formatCount(x.messages)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
      <TopicSheet
        open={creating}
        onOpenChange={setCreating}
        profileName={profile.name}
        connId={connId}
        client={client}
        onCreated={(topic) => {
          notify({ title: t(($) => $.topics.created, { name: topic.name }), type: "success", action: { label: t(($) => $.topics.open), onClick: () => open(topic.name) } });
          void load();
          void reloadTopics(connId, client);
        }}
      />
    </Page>
  );
}
