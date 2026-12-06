// `k8s.object { context, group, version, resource, kind, namespace?, name }` (DOC-21 §8.3,
// mockups o-overview, o-events, s-hidden, s-revealed): one object. Overview: its metadata
// (labels and annotations as tags, owners), its status conditions, its spec and status as JSON.
// Events: `k8s.events.forObject`, newest first. A Secret shows its keys only until Reveal
// (`k8s.secrets.reveal`, a sensitive read in the audit log), and Hide forgets the values (Open
// question 76). The YAML view, edit and apply are batch 3.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { JsonView } from "@/app/json-view";
import { CopyButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyLine, ErrorState, LoadingRows } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { EventRow, SecretValue } from "@/gen/api";
import { ArrowClockwise, Eye, EyeOff } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { ReactNode } from "react";
import type { DescribedError, TabProps } from "../types";
import { useContextConn } from "./contexts";
import { kindOf } from "./ListTab";

const text = (v: unknown) => (typeof v === "string" ? v : "");
const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

function Tags({ values }: { values: Record<string, unknown> }) {
  const entries = Object.entries(values);
  if (entries.length === 0) return <span className="text-fg-muted">—</span>;
  return (
    <span className="flex flex-wrap gap-inline-xs">
      {entries.map(([k, v]) => (
        <Badge key={k} appearance="tint" variant="neutral" className="max-w-full font-mono">
          <span className="truncate">
            {k}={text(v)}
          </span>
        </Badge>
      ))}
    </span>
  );
}

export function ObjectTab({ tab, profile, connId: profileConn, client, useTabActions, note }: TabProps) {
  const { t } = useTranslation("k8s");
  const context = text(tab.params["context"]);
  const kind = kindOf(tab.params);
  const name = text(tab.params["name"]);
  const namespace = text(tab.params["namespace"]);
  const conn = useContextConn(client, profile.id, profileConn, context);
  const connId = conn.connId;
  const [object, setObject] = useState<Record<string, unknown> | null>(null);
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [eventsError, setEventsError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [values, setValues] = useState<SecretValue[] | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [revealError, setRevealError] = useState<DescribedError | null>(null);
  const isSecret = kind.group === "" && kind.resource === "secrets";

  const load = useCallback(async () => {
    if (connId === null) return;
    setLoading(true);
    try {
      const out = await client.k8s.resources.get({ connId, gvr: { group: kind.group, version: kind.version, resource: kind.resource }, namespace: namespace || null, name, managedFields: null });
      setObject(out.object);
      setError(null);
      const uid = text(record(out.object["metadata"])["uid"]);
      if (uid) {
        client.k8s.events.forObject({ connId, namespace: namespace || null, uid }).then(
          (ev) => {
            setEvents(ev.events);
            setEventsError(null);
          },
          (e: unknown) => setEventsError(note(e)),
        );
      }
    } catch (e) {
      setError(note(e));
    } finally {
      setLoading(false);
    }
  }, [client, connId, kind.group, kind.version, kind.resource, namespace, name, note]);
  useEffect(() => void load(), [load]);
  useTabActions({ refresh: () => void load() });
  // Values are never kept past this tab, nor across a reload.
  useEffect(() => setValues(null), [connId, namespace, name]);

  if (profileConn === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (conn.error) return <div className="p-inset-lg"><ErrorState error={note(conn.error)} /></div>;

  const reveal = async () => {
    if (connId === null) return;
    setRevealing(true);
    try {
      setValues((await client.k8s.secrets.reveal({ connId, namespace, name })).data);
      setRevealError(null);
    } catch (e) {
      setRevealError(note(e));
    } finally {
      setRevealing(false);
    }
  };

  const metadata = record(object?.["metadata"]);
  const owners = Array.isArray(metadata["ownerReferences"]) ? (metadata["ownerReferences"] as unknown[]).map(record) : [];
  const conditions = Array.isArray(record(object?.["status"])["conditions"]) ? (record(object?.["status"])["conditions"] as unknown[]).map(record) : [];
  const rest = object ? Object.fromEntries(Object.entries(object).filter(([k]) => k !== "metadata" && k !== "apiVersion" && k !== "kind")) : {};

  return (
    <Page>
      <PageHeader
        title={name}
        subtitle={[kind.kind, profile.name, context, namespace || null].filter(Boolean).join(" · ")}
        actions={
          <Button appearance="subtle" onClick={() => void load()} loading={loading}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
          </Button>
        }
      />
      <PageRegion className="mt-stack-md gap-stack-lg overflow-auto px-inset-lg pb-stack-lg">
        {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
        {object === null && loading ? <LoadingRows label={t(($) => $.object.loading, { name })} /> : null}
        {object !== null ? (
          <>
            <section aria-label={t(($) => $.object.metadata)} className="flex flex-col gap-stack-sm">
              <h3 className="text-subtitle-2">{t(($) => $.object.metadata)}</h3>
              <DescriptionList aria-label={t(($) => $.object.metadata)}>
                <Fact term={t(($) => $.object.name)}>
                  <span className="font-mono">{text(metadata["name"])}</span>
                </Fact>
                {text(metadata["namespace"]) ? (
                  <Fact term={t(($) => $.list.namespace)}>
                    <span className="font-mono">{text(metadata["namespace"])}</span>
                  </Fact>
                ) : null}
                <Fact term="UID">
                  <span className="flex items-center gap-inline-xs font-mono">
                    {text(metadata["uid"])} <CopyButton value={text(metadata["uid"])} what="UID" />
                  </span>
                </Fact>
                {text(metadata["creationTimestamp"]) ? (
                  <Fact term={t(($) => $.object.created)}>
                    <RelativeTime date={text(metadata["creationTimestamp"])} />
                  </Fact>
                ) : null}
                <Fact term={t(($) => $.object.labels)}>
                  <Tags values={record(metadata["labels"])} />
                </Fact>
                <Fact term={t(($) => $.object.annotations)}>
                  <Tags values={record(metadata["annotations"])} />
                </Fact>
                {owners.length > 0 ? (
                  <Fact term={t(($) => $.object.owners)}>
                    <span className="font-mono">{owners.map((o) => `${text(o["kind"])}/${text(o["name"])}`).join(", ")}</span>
                  </Fact>
                ) : null}
              </DescriptionList>
            </section>

            {isSecret ? (
              <section aria-label={t(($) => $.secret.values)} className="flex flex-col gap-stack-sm">
                <div className="flex items-center gap-inline-md">
                  <h3 className="text-subtitle-2">{t(($) => $.secret.values)}</h3>
                  <span className="flex-1" />
                  {values === null ? (
                    <Button appearance="secondary" onClick={() => void reveal()} loading={revealing}>
                      <Icon icon={Eye} /> {t(($) => $.secret.reveal)}
                    </Button>
                  ) : (
                    <Button appearance="secondary" onClick={() => setValues(null)}>
                      <Icon icon={EyeOff} /> {t(($) => $.secret.hide)}
                    </Button>
                  )}
                </div>
                {revealError ? <ErrorState error={revealError} /> : null}
                {values === null ? <p className="text-body-1 text-fg-muted">{t(($) => $.secret.hidden)}</p> : null}
                {values !== null && values.length === 0 ? <EmptyLine>{t(($) => $.secret.none)}</EmptyLine> : null}
                {values !== null && values.length > 0 ? (
                  <Table aria-label={t(($) => $.secret.values)} className={cn(gutterTable)}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t(($) => $.secret.key)}</TableHead>
                        <TableHead>{t(($) => $.secret.value)}</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {values.map((v) => (
                        <TableRow key={v.key}>
                          <TableCell className="font-mono">{v.key}</TableCell>
                          <TableCell className="max-w-panel-md font-mono break-all whitespace-pre-wrap">{v.text ?? t(($) => $.secret.binary, { base64: v.base64 })}</TableCell>
                          <TableCell>
                            <CopyButton value={v.text ?? v.base64} what={v.key} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : null}
              </section>
            ) : null}

            {conditions.length > 0 ? (
              <section aria-label={t(($) => $.object.conditions)} className="flex flex-col gap-stack-sm">
                <h3 className="text-subtitle-2">{t(($) => $.object.conditions)}</h3>
                <Table aria-label={t(($) => $.object.conditions)} className={cn(gutterTable)}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.object.type)}</TableHead>
                      <TableHead>{t(($) => $.object.status)}</TableHead>
                      <TableHead>{t(($) => $.object.reason)}</TableHead>
                      <TableHead>{t(($) => $.object.message)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {conditions.map((c) => (
                      <TableRow key={text(c["type"])}>
                        <TableCell>{text(c["type"])}</TableCell>
                        <TableCell>
                          <Badge appearance="tint" variant={text(c["status"]) === "True" ? "success" : text(c["status"]) === "False" ? "warning" : "neutral"}>
                            {text(c["status"])}
                          </Badge>
                        </TableCell>
                        <TableCell>{text(c["reason"])}</TableCell>
                        <TableCell className="text-fg-muted">{text(c["message"])}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            ) : null}

            {Object.keys(rest).length > 0 ? (
              <section aria-label={t(($) => $.object.specStatus)} className="flex min-h-panel-sm flex-col gap-stack-sm">
                <h3 className="text-subtitle-2">{t(($) => $.object.specStatus)}</h3>
                <JsonView modeKey="k8s.object" value={rest} defaultExpandDepth={2} />
              </section>
            ) : null}

            <section aria-label={t(($) => $.events.title)} className="flex flex-col gap-stack-sm">
              <h3 className="text-subtitle-2">{t(($) => $.events.title)}</h3>
              {eventsError ? <ErrorState error={eventsError} /> : null}
              {events !== null && events.length === 0 ? <EmptyLine>{t(($) => $.events.none)}</EmptyLine> : null}
              {events !== null && events.length > 0 ? (
                <Table aria-label={t(($) => $.events.title)} className={cn(gutterTable)}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.object.type)}</TableHead>
                      <TableHead>{t(($) => $.object.reason)}</TableHead>
                      <TableHead>{t(($) => $.object.message)}</TableHead>
                      <TableHead align="end">{t(($) => $.events.count)}</TableHead>
                      <TableHead>{t(($) => $.events.lastSeen)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {events.map((e, i) => (
                      <TableRow key={`${e.reason}-${e.lastSeen ?? ""}-${i}`}>
                        <TableCell>
                          <Badge appearance="tint" variant={e.type === "Warning" ? "warning" : "neutral"}>
                            {e.type}
                          </Badge>
                        </TableCell>
                        <TableCell>{e.reason}</TableCell>
                        <TableCell className="text-fg-muted">{e.message}</TableCell>
                        <TableCell align="end" className="tabular-nums">
                          {e.count}
                        </TableCell>
                        <TableCell>{e.lastSeen ? <RelativeTime date={e.lastSeen} /> : null}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : null}
            </section>
          </>
        ) : null}
      </PageRegion>
    </Page>
  );
}
