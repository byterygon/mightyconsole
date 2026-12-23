// `kafka.groups {}` (DOC-21 §7.3 "Consumer groups"): every group the brokers coordinate, with its
// state, type, members, topics and total lag; a broker that did not answer is named, and a group
// that could not be described says why. The table is shared with a topic's Consumers view
// (`kafka.groups.list { topic }`: the groups that committed on it, their lag there).
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatCount } from "@/app/messages";
import { LinkButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { PlaceRowButton } from "@/app/place-link";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaGroupSummary, KafkaGroupsList } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { ArrowClockwise, Person } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { MightyClient } from "@/app/client";
import type { DescribedError, LinkEvent, TabProps } from "../types";

export const groupsTitle = () => i18n.t(($) => $.groups.title, { ns: "kafka" });
export const groupPlace = (groupId: string) => ({ kind: "kafka.group", params: { groupId }, title: groupId });

/** The tone of a group's state: Stable is busy, Empty and Dead are quiet, a rebalance warns. */
export function stateVariant(state: string): "success" | "neutral" | "warning" {
  if (state === "Stable") return "success";
  if (state === "Empty" || state === "Dead") return "neutral";
  return "warning";
}

/** `kafka.groups.list`, loaded and reloaded; `topic` narrows it to the groups that committed there. */
export function useGroups(client: MightyClient, connId: string | null, note: (e: unknown) => DescribedError, topic: string | null = null) {
  const [list, setList] = useState<KafkaGroupsList | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const out = await client.kafka.groups.list({ connId, topic });
      if (mine === generation.current) setList(out);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note, topic]);
  useEffect(() => {
    void load();
  }, [load]);
  return { list, error, loading, load };
}

export function GroupsTable({ groups, label, open }: { groups: readonly KafkaGroupSummary[]; label: string; open(groupId: string, event?: LinkEvent): void }) {
  const { t } = useTranslation("kafka");
  return (
    <Table aria-label={label} className={cn("min-h-0 flex-1", gutterTable)}>
      <TableHeader>
        <TableRow>
          <TableHead>{t(($) => $.groups.group)}</TableHead>
          <TableHead>{t(($) => $.groups.state)}</TableHead>
          <TableHead>{t(($) => $.groups.type)}</TableHead>
          <TableHead align="end">{t(($) => $.groups.members)}</TableHead>
          <TableHead>{t(($) => $.groups.topics)}</TableHead>
          <TableHead align="end">{t(($) => $.groups.lag)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {groups.map((g) => (
          <TableRow key={g.groupId}>
            <TableCell>
              <span className="flex items-center gap-inline-sm">
                <LinkButton className="font-mono" place={groupPlace(g.groupId)} onOpen={(e) => open(g.groupId, e)}>
                  {g.groupId}
                </LinkButton>
                <PlaceRowButton place={groupPlace(g.groupId)} />
              </span>
              {g.error ? <span className="block text-caption-1 text-danger-fg">{g.error}</span> : null}
            </TableCell>
            <TableCell>
              <Badge appearance="tint" variant={stateVariant(g.state)}>
                {g.state}
              </Badge>
            </TableCell>
            <TableCell className="text-fg-muted">{g.groupType}</TableCell>
            <TableCell align="end" className="tabular-nums">
              {g.members === undefined ? <span className="text-fg-muted">{t(($) => $.value.unknown)}</span> : formatCount(g.members)}
            </TableCell>
            <TableCell className="font-mono">{g.topics.join(", ") || <span className="text-fg-muted">{t(($) => $.value.none)}</span>}</TableCell>
            <TableCell align="end" className="tabular-nums">
              {g.lag === undefined ? <span className="text-fg-muted">{t(($) => $.value.unknown)}</span> : g.lag}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The brokers that did not answer: their groups are missing from the list. */
export function UnreachableNote({ brokers }: { brokers: readonly number[] }) {
  const { t } = useTranslation("kafka");
  return brokers.length > 0 ? <p className="px-inset-lg pb-stack-sm text-caption-1 text-warning-fg">{t(($) => $.groups.unreachable, { brokers: brokers.join(", ") })}</p> : null;
}

export function GroupsTab({ profile, connId, client, useTabActions, note, openTab, go: goProp }: TabProps) {
  const { t } = useTranslation("kafka");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const { list, error, loading, load } = useGroups(client, connId, note);
  const [find, setFind] = useState("");
  useTabActions({ refresh: () => void load() });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const shown = (list?.groups ?? []).filter((g) => g.groupId.includes(find.trim()));
  return (
    <Page>
      <PageHeader
        title={groupsTitle()}
        subtitle={[profile.name, list ? t(($) => $.groups.count, { count: shown.length }) : null].filter(Boolean).join(" · ")}
        actions={
          <Button appearance="subtle" onClick={() => void load()} loading={loading}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
          </Button>
        }
      />
      <PageRegion className="mt-stack-md">
        <div className="flex items-center gap-inline-sm px-inset-lg pb-stack-sm">
          <SearchInput aria-label={t(($) => $.groups.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.groups.findPlaceholder)} className="max-w-panel-md font-mono" />
        </div>
        <UnreachableNote brokers={list?.unreachableBrokers ?? []} />
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {list === null && loading ? <LoadingRows label={t(($) => $.groups.loading)} /> : null}
        {list !== null && shown.length === 0 && !error ? (
          find.trim() ? (
            <NoMatch title={t(($) => $.groups.noneMatching, { text: find.trim() })} onClear={() => setFind("")} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={Person} title={t(($) => $.groups.none)} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? <GroupsTable groups={shown} label={groupsTitle()} open={(id, e) => go(groupPlace(id), e)} /> : null}
      </PageRegion>
    </Page>
  );
}
