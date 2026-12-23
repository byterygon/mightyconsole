// `kafka.group { groupId }` (DOC-21 §7.3 "Group"): the members (member id, client id, host, the
// partitions assigned) and the offsets per topic and partition (committed, high watermark, lag,
// metadata), refreshed every 5 s while the tab shows; Reset offsets opens its dialog.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaGroupDetail } from "@/gen/api";
import { ArrowClockwise, ArrowCounterclockwise, Person, Stream } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { stateVariant } from "./GroupsTab";
import { ResetDialog } from "./ResetDialog";

/** How often the lag refreshes while the tab shows (§7.3). */
export const LAG_REFRESH_MS = 5_000;

export const groupTitle = (params: Record<string, unknown>) => (typeof params["groupId"] === "string" ? params["groupId"] : "");

export function GroupTab({ tab, profile, connId, client, useTabActions, note, active }: TabProps) {
  const { t } = useTranslation("kafka");
  const notify = useContext(NoticeContext);
  const groupId = groupTitle(tab.params);
  const [detail, setDetail] = useState<KafkaGroupDetail | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const generation = useRef(0);
  const load = useCallback(
    async (quiet = false) => {
      if (connId === null || groupId === "") return;
      const mine = ++generation.current;
      if (!quiet) setLoading(true);
      try {
        const out = await client.kafka.groups.describe({ connId, groupId });
        if (mine === generation.current) {
          setDetail(out);
          setError(null);
        }
      } catch (e) {
        if (mine === generation.current) setError(note(e));
      } finally {
        if (mine === generation.current) setLoading(false);
      }
    },
    [client, connId, groupId, note],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // Only while shown, and not while the dialog is open: a refresh would not change its preview.
  useEffect(() => {
    if (!active || resetting) return;
    const timer = window.setInterval(() => void load(true), LAG_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, resetting, load]);
  useTabActions({ refresh: () => void load() });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const topics = [...new Set((detail?.offsets ?? []).map((o) => o.topic))];
  const none = <span className="text-fg-muted">{t(($) => $.value.none)}</span>;
  return (
    <Page>
      <PageHeader
        title={<span className="font-mono">{groupId}</span>}
        adornment={
          detail ? (
            <Badge appearance="tint" variant={stateVariant(detail.state)}>
              {detail.state}
            </Badge>
          ) : null
        }
        subtitle={[profile.name, detail ? t(($) => $.group.summary, { type: detail.groupType, protocol: detail.protocol || "—", coordinator: detail.coordinator }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Button appearance="subtle" onClick={() => setResetting(true)} disabled={detail === null}>
              <Icon icon={ArrowCounterclockwise} /> {t(($) => $.reset.title)}
            </Button>
          </>
        }
      />
      <PageRegion className="mt-stack-md flex flex-col gap-stack-lg overflow-auto">
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {detail === null && loading ? <LoadingRows label={t(($) => $.group.loading)} /> : null}
        {detail ? (
          <>
            <section aria-label={t(($) => $.group.members)}>
              <h3 className="px-inset-lg pb-stack-xs text-subtitle-2 text-fg">{t(($) => $.group.membersCount, { count: detail.members.length })}</h3>
              {detail.members.length === 0 ? (
                <EmptyPart icon={Person} title={t(($) => $.group.noMembers)} className="px-inset-lg" />
              ) : (
                <Table aria-label={t(($) => $.group.members)} className={gutterTable}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.group.memberId)}</TableHead>
                      <TableHead>{t(($) => $.group.clientId)}</TableHead>
                      <TableHead>{t(($) => $.group.host)}</TableHead>
                      <TableHead>{t(($) => $.group.assigned)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {detail.members.map((m) => (
                      <TableRow key={m.memberId}>
                        <TableCell className="font-mono">{m.memberId}</TableCell>
                        <TableCell className="font-mono">{m.clientId}</TableCell>
                        <TableCell className="font-mono">{m.host}</TableCell>
                        <TableCell className="font-mono">{m.assignment.length > 0 ? m.assignment.map((a) => `${a.topic} [${a.partitions.join(", ")}]`).join("; ") : none}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
            <section aria-label={t(($) => $.group.offsets)}>
              <h3 className="px-inset-lg pb-stack-xs text-subtitle-2 text-fg">{t(($) => $.group.offsets)}</h3>
              {detail.offsets.length === 0 ? (
                <EmptyPart icon={Stream} title={t(($) => $.group.noOffsets)} className="px-inset-lg" />
              ) : (
                <Table aria-label={t(($) => $.group.offsets)} className={gutterTable}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.reset.topic)}</TableHead>
                      <TableHead align="end">{t(($) => $.partitions.partition)}</TableHead>
                      <TableHead align="end">{t(($) => $.group.committed)}</TableHead>
                      <TableHead align="end">{t(($) => $.partitions.high)}</TableHead>
                      <TableHead align="end">{t(($) => $.groups.lag)}</TableHead>
                      <TableHead>{t(($) => $.group.metadata)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {detail.offsets.map((o) => (
                      <TableRow key={`${o.topic}/${o.partition}`}>
                        <TableCell className="font-mono">{o.topic}</TableCell>
                        <TableCell align="end" className="tabular-nums">
                          {o.partition}
                        </TableCell>
                        <TableCell align="end" className="tabular-nums">
                          {o.committed ?? none}
                        </TableCell>
                        <TableCell align="end" className="tabular-nums">
                          {o.high ?? none}
                        </TableCell>
                        <TableCell align="end" className="tabular-nums">
                          {o.lag ?? none}
                        </TableCell>
                        <TableCell className="font-mono text-fg-muted">{o.metadata ?? ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          </>
        ) : null}
      </PageRegion>
      {resetting ? (
        <ResetDialog
          open
          onOpenChange={setResetting}
          groupId={groupId}
          topics={topics}
          connId={connId}
          client={client}
          profile={profile}
          note={note}
          onApplied={(rows) => {
            notify({ title: t(($) => $.reset.applied, { count: rows.filter((r) => r.next !== undefined && r.error === undefined).length, group: groupId }), type: "success" });
            void load();
          }}
        />
      ) : null}
    </Page>
  );
}
