// `kafka.topic { topic, view }` (DOC-21 §7.3): Partitions (leader, replicas, ISR with the
// under-replicated ones in the danger tone, offline replicas, low and high watermarks, messages)
// Messages (the consume bar on the MessageViewer, TopicMessages) and Configs. Consumers come with
// the groups. Delete topic is Destructive: the
// server asks for the topic's name (the shell's typed confirmation), then the tab says it is gone.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatCount } from "@/app/messages";
import { NoticeContext, Page, PageHeader, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { useTabView } from "@/app/tab-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { KafkaPartition, KafkaTopicDetail } from "@/gen/api";
import { ArrowClockwise, ArrowUp, Delete, Person } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, TabProps } from "../types";
import { ConfigsTable } from "./ConfigsTable";
import { GroupsTable, UnreachableNote, groupPlace, useGroups } from "./GroupsTab";
import { linkTo } from "@/app/tab-view";
import { useViewDecoding } from "./SchemasTab";
import { TopicMessages } from "./TopicMessages";
import { reloadTopics } from "./tree-data";

export const TOPIC_VIEWS = ["partitions", "messages", "configs", "consumers"] as const;
type View = (typeof TOPIC_VIEWS)[number];

export const topicTitle = (params: Record<string, unknown>) => (typeof params["topic"] === "string" ? params["topic"] : "");

/** A partition whose in-sync replicas are fewer than its replicas. */
export const underReplicated = (p: Pick<KafkaPartition, "isr" | "replicas">) => p.isr.length < p.replicas.length;

export function TopicTab({ tab, profile, connId, client, useTabActions, note, openTab, navigate, onLive, updateProfile, active, go }: TabProps) {
  const { t } = useTranslation("kafka");
  const notify = useContext(NoticeContext);
  const topic = topicTitle(tab.params);
  const [view, setView] = useTabView({ tab, navigate }, TOPIC_VIEWS, "partitions");
  const [detail, setDetail] = useState<KafkaTopicDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [deleting, setDeleting] = useState(false);
  const generation = useRef(0);
  const live = useRef<{ primary?: () => void; stop?: () => void; pause?: () => void }>({});
  const decoding = useViewDecoding({ client, connId, profile, updateProfile, openTab });

  const load = useCallback(async () => {
    if (connId === null || topic === "") return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const out = await client.kafka.topics.describe({ connId, topic });
      if (mine === generation.current) setDetail(out);
    } catch (e) {
      if (mine === generation.current) {
        setDetail(null);
        setError(note(e));
      }
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note, topic]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({
    refresh: () => void load(),
    primary: () => live.current.primary?.(),
    stop: () => live.current.stop?.(),
    pause: () => live.current.pause?.(),
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const remove = async () => {
    setDeleting(true);
    try {
      await client.kafka.topics.delete({ connId, topic });
      notify({ title: t(($) => $.topic.deleted, { name: topic }), type: "success" });
      setDetail(null);
      setError({ title: t(($) => $.topic.wasDeleted, { name: topic }), kind: "NotFound" });
      void reloadTopics(connId, client);
      openTab({ kind: "kafka.topics", params: {}, title: t(($) => $.topics.title) });
    } catch (e) {
      // Cancel in the typed confirmation ends here too, with nothing deleted.
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
    } finally {
      setDeleting(false);
    }
  };

  const partitions = detail?.partitions ?? [];
  const under = partitions.filter(underReplicated).length;
  const messages = partitions.every((p) => p.low !== undefined && p.high !== undefined) ? partitions.reduce((n, p) => n + (p.high! - p.low!), 0) : null;
  return (
    <Page>
      <PageHeader
        title={<span className="font-mono">{topic}</span>}
        adornment={
          under > 0 ? (
            <Badge appearance="tint" variant="danger">
              {t(($) => $.topic.underReplicated, { count: under })}
            </Badge>
          ) : null
        }
        subtitle={[profile.name, detail ? t(($) => $.topics.partitionCount, { count: partitions.length }) : null, messages !== null && detail ? t(($) => $.topics.messageCount, { count: messages }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Button appearance="subtle" onClick={() => openTab({ kind: "kafka.produce", params: { topic }, title: t(($) => $.produce.title) })}>
              <Icon icon={ArrowUp} /> {t(($) => $.topic.produce)}
            </Button>
            <Button appearance="subtle" onClick={() => void remove()} loading={deleting} disabled={detail === null}>
              <Icon icon={Delete} /> {t(($) => $.topic.delete)}
            </Button>
          </>
        }
      />
      {error ? (
        <div className="px-inset-lg pt-stack-md">
          <ErrorState error={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {!detail && loading ? <LoadingRows label={t(($) => $.topic.loading)} /> : null}
      {detail ? (
        <Tabs value={view} onValueChange={(v) => setView(v as View)} className="mt-stack-md flex min-h-0 flex-1 flex-col">
          <TabsList aria-label={t(($) => $.topic.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="partitions">{t(($) => $.topics.partitions)}</TabsTrigger>
            <TabsTrigger value="messages">{t(($) => $.topic.messages)}</TabsTrigger>
            <TabsTrigger value="configs">{t(($) => $.topic.configs)}</TabsTrigger>
            <TabsTrigger value="consumers">{t(($) => $.topic.consumers)}</TabsTrigger>
          </TabsList>
          <TabsContent value="partitions" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
            <div className="flex min-h-0 flex-1 flex-col overflow-auto">
              <PartitionsTable partitions={partitions} label={t(($) => $.topics.partitions)} />
            </div>
          </TabsContent>
          <TabsContent value="messages" keepMounted className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
            <TopicMessages
              topic={topic}
              profile={profile}
              connId={connId}
              client={client}
              note={note}
              onLive={onLive}
              active={active && view === "messages"}
              decoding={decoding}
              registerActions={(a) => {
                live.current = a;
              }}
            />
          </TabsContent>
          <TabsContent value="configs" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle pt-stack-sm">
            <div className="flex min-h-0 flex-1 flex-col overflow-auto">
              <ConfigsTable entries={detail.configs} label={t(($) => $.topic.configs)} />
            </div>
          </TabsContent>
          <TabsContent value="consumers" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle pt-stack-sm">
            {view === "consumers" ? <TopicConsumers topic={topic} connId={connId} client={client} note={note} open={(id, e) => linkTo({ openTab, ...(go ? { go } : {}) })(groupPlace(id), e)} /> : null}
          </TabsContent>
        </Tabs>
      ) : null}
    </Page>
  );
}

function PartitionsTable({ partitions, label }: { partitions: readonly KafkaPartition[]; label: string }) {
  const { t } = useTranslation("kafka");
  const ids = (list: readonly number[]) => (list.length > 0 ? list.join(", ") : t(($) => $.value.none));
  const offset = (n: number | undefined) => (n === undefined ? <span className="text-fg-muted">{t(($) => $.value.unknown)}</span> : formatCount(n));
  return (
    <Table aria-label={label} className={gutterTable}>
      <TableHeader>
        <TableRow>
          <TableHead align="end">{t(($) => $.partitions.partition)}</TableHead>
          <TableHead align="end">{t(($) => $.partitions.leader)}</TableHead>
          <TableHead>{t(($) => $.partitions.replicas)}</TableHead>
          <TableHead>{t(($) => $.partitions.isr)}</TableHead>
          <TableHead>{t(($) => $.partitions.offline)}</TableHead>
          <TableHead align="end">{t(($) => $.partitions.low)}</TableHead>
          <TableHead align="end">{t(($) => $.partitions.high)}</TableHead>
          <TableHead align="end">{t(($) => $.topics.messages)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {partitions.map((p) => (
          <TableRow key={p.partition}>
            <TableCell align="end" className="tabular-nums">
              {p.partition}
            </TableCell>
            <TableCell align="end" className="tabular-nums">
              {p.leader < 0 ? <span className="text-danger-fg">{t(($) => $.partitions.noLeader)}</span> : p.leader}
            </TableCell>
            <TableCell className="tabular-nums">{ids(p.replicas)}</TableCell>
            <TableCell className={cn("tabular-nums", underReplicated(p) && "text-danger-fg")}>{ids(p.isr)}</TableCell>
            <TableCell className={cn("tabular-nums", p.offline.length > 0 && "text-danger-fg")}>{ids(p.offline)}</TableCell>
            <TableCell align="end" className="tabular-nums">
              {offset(p.low)}
            </TableCell>
            <TableCell align="end" className="tabular-nums">
              {offset(p.high)}
            </TableCell>
            <TableCell align="end" className="tabular-nums">
              {p.low !== undefined && p.high !== undefined ? formatCount(p.high - p.low) : offset(undefined)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The groups with an offset committed on the topic, and their lag on it (§7.3 "Topic: Consumers"). */
function TopicConsumers({ topic, connId, client, note, open }: { topic: string; connId: string; client: TabProps["client"]; note: TabProps["note"]; open(groupId: string, event?: Parameters<NonNullable<TabProps["go"]>>[1]): void }) {
  const { t } = useTranslation("kafka");
  const { list, error, loading, load } = useGroups(client, connId, note, topic);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <UnreachableNote brokers={list?.unreachableBrokers ?? []} />
      {error ? (
        <div className="px-inset-lg">
          <ErrorState error={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {list === null && loading ? <LoadingRows label={t(($) => $.groups.loading)} /> : null}
      {list !== null && list.groups.length === 0 && !error ? <EmptyPart icon={Person} title={t(($) => $.topic.noConsumers, { topic })} className="px-inset-lg" /> : null}
      {list !== null && list.groups.length > 0 ? <GroupsTable groups={list.groups} label={t(($) => $.topic.consumers)} open={open} /> : null}
    </div>
  );
}
