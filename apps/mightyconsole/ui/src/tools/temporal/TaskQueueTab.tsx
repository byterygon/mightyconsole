// `temporal.taskQueue { namespace, name }` (Mightyconsole spec §9.3): the workflow and activity
// pollers of a task queue (who is polling, when they last did, at what rate) and its backlog when
// the server reports it. With no name yet, it asks for one.
import { linkTo } from "@/app/tab-view";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import { CopyButton, Page, PageHeader } from "@/app/page";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import type { Poller, TaskQueueDescription } from "@/gen/api";
import { ArrowClockwise, Search, Server } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { fmt, formatCount, formatTime } from "./format";
import { useTranslation } from "react-i18next";

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export function TaskQueueTab({ tab, navigate, profile, connId, client, active, useTabActions, note, openTab, go: goProp }: TabProps) {
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const namespace = text(tab.params["namespace"]) || "default";
  const name = text(tab.params["name"]);
  const { t } = useTranslation("temporal");
  const [typed, setTyped] = useState(name);
  const [description, setDescription] = useState<TaskQueueDescription | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);

  // `quiet`: the auto refresh (no skeleton, the description stays on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null || name === "") return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const d = await client.temporal.taskQueues.describe({ connId, namespace, taskQueue: name });
      if (mine === generation.current) setDescription(d);
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setDescription(null);
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, namespace, name, note]);

  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && name !== "" && !loading, data: description, run: () => load(true), note });

  if (name === "") {
    return (
      <form
        className="flex max-w-panel-md flex-col gap-stack-md p-inset-md"
        onSubmit={(e) => {
          e.preventDefault();
          const n = typed.trim();
          if (n) go({ kind: "temporal.taskQueue", params: { namespace, name: n }, title: n });
        }}
      >
        <Field>
          <FieldLabel>{t(($) => $.taskQueue.label)}</FieldLabel>
          <Input value={typed} onValueChange={setTyped} placeholder="orders" autoComplete="off" spellCheck={false} />
        </Field>
        <div>
          <Button type="submit" appearance="primary" disabled={typed.trim() === ""}>
            <Icon icon={Search} /> {t(($) => $.taskQueue.lookUp)}
          </Button>
        </div>
        <p className="p-inset-sm text-body-1 text-fg-muted">{t(($) => $.taskQueue.hint)}</p>
      </form>
    );
  }

  return (
    <Page>
      <PageHeader
        title={name}
        adornment={<CopyButton value={name} what={t(($) => $.noun.taskQueueName)} />}
        subtitle={t(($) => $.taskQueue.subtitle, { profile: profile.name, namespace })}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.taskQueue.refresh)}
            </Button>
          </>
        }
      />
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {loading && description === null ? <LoadingRows label={t(($) => $.taskQueue.loading)} /> : null}
      {description ? (
        <div className="mt-stack-md flex min-h-0 flex-1 flex-col gap-stack-lg overflow-auto border-t border-border-subtle px-inset-lg py-inset-md">
          <PollerTable place={{ tab, navigate }} id="workflow" title={t(($) => $.taskQueue.workflowPollers)} pollers={description.workflowPollers} backlog={description.workflowBacklog} />
          <PollerTable place={{ tab, navigate }} id="activity" title={t(($) => $.taskQueue.activityPollers)} pollers={description.activityPollers} backlog={description.activityBacklog} />
        </div>
      ) : null}
    </Page>
  );
}

function PollerTable({ place, id, title, pollers, backlog }: { place: SortTab; id: "workflow" | "activity"; title: string; pollers: Poller[]; backlog: number | undefined }) {
  const { t } = useTranslation("temporal");
  const sort = useTableSort<Poller>(place, `pollers.${id}`, {
    identity: (p) => p.identity,
    lastAccess: (p) => Date.parse(p.lastAccessTime ?? ""),
    rate: (p) => (p.ratePerSecond > 0 ? p.ratePerSecond : undefined),
  });
  return (
    <section className="flex flex-col gap-stack-xs pb-inset-md">
      <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
        {title} ({pollers.length})
        {backlog !== undefined ? <Badge appearance="tint" variant={backlog > 0 ? "warning" : "neutral"}>{t(($) => $.taskQueue.waiting, { n: formatCount(backlog) })}</Badge> : null}
      </h3>
      {pollers.length === 0 ? (
        <EmptyPart icon={Server} title={t(($) => $.taskQueue.noWorker)} />
      ) : (
        <Table aria-label={title} {...columnWidths(`temporal.pollers.${id}`)}>
          <TableHeader>
            <TableRow>
              <TableHead {...sort.head("identity")}>{t(($) => $.taskQueue.identity)}</TableHead>
              <TableHead {...sort.head("lastAccess")}>{t(($) => $.taskQueue.lastAccess)}</TableHead>
              <TableHead align="end" {...sort.head("rate")}>{t(($) => $.taskQueue.rate)}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sort.rows(pollers).map((p) => (
              <TableRow key={p.identity}>
                <TableCell>{p.identity}</TableCell>
                <TableCell>{formatTime(p.lastAccessTime)}</TableCell>
                <TableCell align="end">{p.ratePerSecond > 0 ? fmt().number(p.ratePerSecond, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) : ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
