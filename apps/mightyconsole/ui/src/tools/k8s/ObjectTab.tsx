// `k8s.object { context, group, version, resource, kind, namespace?, name, view?, container? }`
// (DOC-21 §8.3, mockups o-pod, o-events, g-logs, g-term, s-hidden, s-revealed): one object.
// Overview: its metadata (labels and annotations as tags, owners), a pod's containers, its status
// conditions, its spec and status as JSON. Events: `k8s.events.forObject`, newest first. A pod
// also has Logs and Terminal, on the container `container` names (kubectl's default container,
// else the first). A Secret shows its keys only until Reveal (`k8s.secrets.reveal`, a sensitive
// read in the audit log), and Hide forgets the values (Open question 76). YAML: the live object,
// Edit, a dry run's diff, then Apply (YamlPanel). The header has Scale and Restart for the
// workloads that take them, and Delete (actions.tsx); each is off, with the reason, without its
// permission.
import { useCallback, useEffect, useState } from "react";
import { columnWidths } from "@/app/table-prefs";
import { useGateFor } from "@/app/access-ui";
import { useTranslation } from "react-i18next";
import { JsonView } from "@/app/json-view";
import { linkTo, useTabView } from "@/app/tab-view";
import { CopyButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { EventRow, SecretValue } from "@/gen/api";
import { ArrowClockwise, ColumnTriple, Eye, EyeOff, Key, List, WindowConsole } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { ReactNode } from "react";
import type { DescribedError, TabProps } from "../types";
import { useContextConn } from "./contexts";
import { kindOf } from "./ListTab";
import { DeleteButton, DeleteDialog, RestartButton, ScaleButton, canRestart, canScale } from "./actions";
import { LogsPanel } from "./LogsPanel";
import { type PodContainer, defaultContainer, podContainers } from "./model";
import { TerminalPanel } from "./TerminalPanel";
import { YamlPanel } from "./YamlPanel";

/** The object's views, the last word of its URL (DOC-21 §3.7); Logs and Terminal for pods. */
export const OBJECT_VIEWS = ["overview", "yaml", "events"] as const;
export const POD_VIEWS = ["overview", "yaml", "events", "logs", "terminal"] as const;
type View = (typeof POD_VIEWS)[number];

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

export function ObjectTab({ tab, profile, connId: profileConn, client, useTabActions, note, navigate, onLive, active, openTab, go: goProp }: TabProps) {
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
  const isPod = kind.group === "" && kind.resource === "pods";
  const [view, setView] = useTabView({ tab, navigate }, isPod ? POD_VIEWS : OBJECT_VIEWS, "overview");
  const gvr = { group: kind.group, version: kind.version, resource: kind.resource };
  const below = { namespace: namespace || undefined, context };
  const scaleRefusal = useGateFor("k8s.workloads.scale", t(($) => $.actions.scaleWhat), profile, below);
  const restartRefusal = useGateFor("k8s.workloads.restart", t(($) => $.actions.restartWhat), profile, below);
  const deleteRefusal = useGateFor("k8s.resources.delete", t(($) => $.actions.deleteWhat), profile, below);
  const editRefusal = useGateFor("k8s.resources.apply", t(($) => $.yaml.editWhat), profile, { context });
  const [deleting, setDeleting] = useState(false);
  // The Terminal stays mounted once opened, so switching views does not end the exec.
  const [terminalSeen, setTerminalSeen] = useState(view === "terminal");
  useEffect(() => {
    if (view === "terminal") setTerminalSeen(true);
  }, [view]);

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
  useTabActions(view === "logs" ? {} : { refresh: () => void load() });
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
  const containers = isPod && object ? podContainers(object) : [];
  const named = text(tab.params["container"]);
  const container = containers.some((c) => c.name === named) ? named : object ? defaultContainer(object, containers) : "";
  const setContainer = (next: string) => navigate?.({ kind: tab.kind, params: { ...tab.params, container: next }, title: tab.title }, { replace: true });
  const open = (next: View, name: string) => {
    if (name !== container) setContainer(name);
    setView(next);
  };
  const replicas = typeof record(object?.["spec"])["replicas"] === "number" ? (record(object?.["spec"])["replicas"] as number) : 1;
  const acting = { client, connId, note, gvr, namespace, name, kind: kind.kind, context, onDone: () => void load() };
  // A Service or an Ingress: its path lit on the namespace map (DOC-21 OQ 84).
  const onMap = kind.kind === "Service" || kind.kind === "Ingress" ? `${kind.kind === "Service" ? "svc" : "ing"}/${name}` : null;
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  // Once deleted, the tab shows the kind's list instead.
  const toList = () => navigate?.({ kind: "k8s.list", params: { context, ...kind, ...(namespace ? { namespace } : {}) }, title: `${kind.kind} · ${context}` }, { replace: true });

  return (
    <Page>
      <PageHeader
        title={name}
        subtitle={[kind.kind, profile.name, context, namespace || null].filter(Boolean).join(" · ")}
        actions={
          <>
            {onMap && namespace ? (
              <Button appearance="subtle" onClick={(e) => go({ kind: "k8s.map", params: { context, namespace, select: onMap }, title: t(($) => $.map.tabTitle, { namespace, context }) }, e)}>
                <Icon icon={ColumnTriple} /> {t(($) => $.map.showOnMap)}
              </Button>
            ) : null}
            {object !== null && canScale(gvr) ? <ScaleButton {...acting} current={replicas} refusal={scaleRefusal} /> : null}
            {object !== null && canRestart(gvr) ? <RestartButton {...acting} refusal={restartRefusal} /> : null}
            {object !== null ? (
              <DeleteButton refusal={deleteRefusal} disabled={connId === null} onClick={() => setDeleting(true)}>
                {t(($) => $.actions.delete)}
              </DeleteButton>
            ) : null}
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
          </>
        }
      />
      <DeleteDialog
        client={client}
        connId={connId}
        note={note}
        gvr={gvr}
        kind={kind.kind}
        context={context}
        targets={[{ namespace: namespace || undefined, name }]}
        open={deleting}
        onOpenChange={setDeleting}
        onDone={(failed) => {
          if (failed.length === 0) toList();
        }}
      />
      {error ? (
        <div className="px-inset-lg pt-stack-md">
          <ErrorState error={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {object === null && loading ? <LoadingRows label={t(($) => $.object.loading, { name })} /> : null}
      {object !== null ? (
        <Tabs value={view} onValueChange={(v) => setView(v as View)} className="mt-stack-md flex min-h-0 flex-1 flex-col gap-0">
          <TabsList aria-label={t(($) => $.object.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="overview">{t(($) => $.object.overview)}</TabsTrigger>
            <TabsTrigger value="yaml">YAML</TabsTrigger>
            <TabsTrigger value="events" {...(events && events.length > 0 ? { count: events.length } : {})}>
              {t(($) => $.events.title)}
            </TabsTrigger>
            {isPod ? <TabsTrigger value="logs">{t(($) => $.logs.title)}</TabsTrigger> : null}
            {isPod ? <TabsTrigger value="terminal">{t(($) => $.terminal.title)}</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="overview" className="flex min-h-0 flex-1 flex-col gap-stack-lg overflow-auto border-t border-border-subtle px-inset-lg py-stack-md">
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

                {isPod && containers.length > 0 ? <Containers containers={containers} onOpen={open} /> : null}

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
                    {values !== null && values.length === 0 ? <EmptyPart icon={Key} title={t(($) => $.secret.none)} /> : null}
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
                    <Table aria-label={t(($) => $.object.conditions)} className={cn(gutterTable)} {...columnWidths("k8s.object.conditions")}>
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
          </TabsContent>
          <TabsContent value="yaml" className="flex min-h-0 flex-1 flex-col pt-stack-sm">
            {view === "yaml" && object !== null ? <YamlPanel client={client} connId={connId} note={note} gvr={gvr} namespace={namespace} name={name} object={object} refusal={editRefusal} onReload={() => void load()} /> : null}
          </TabsContent>
          <TabsContent value="events" className="flex min-h-0 flex-1 flex-col overflow-auto border-t border-border-subtle px-inset-lg py-stack-md">
                <section aria-label={t(($) => $.events.title)} className="flex flex-col gap-stack-sm">
                  {eventsError ? <ErrorState error={eventsError} /> : null}
                  {events !== null && events.length === 0 ? <EmptyPart icon={List} title={t(($) => $.events.none)} /> : null}
                  {events !== null && events.length > 0 ? (
                    <Table aria-label={t(($) => $.events.title)} className={cn(gutterTable)} {...columnWidths("k8s.object.events")}>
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
          </TabsContent>
          {isPod ? (
            <TabsContent value="logs" className="flex min-h-0 flex-1 flex-col">
              {view === "logs" && container !== "" ? (
                <LogsPanel
                  client={client}
                  connId={connId}
                  note={note}
                  onLive={onLive}
                  useTabActions={useTabActions}
                  active={active}
                  namespace={namespace}
                  pod={name}
                  containers={containers}
                  container={container}
                  onContainer={setContainer}
                />
              ) : null}
            </TabsContent>
          ) : null}
          {isPod ? (
            <TabsContent value="terminal" keepMounted={terminalSeen} className="flex min-h-0 flex-1 flex-col">
              {terminalSeen && container !== "" ? (
                <TerminalPanel
                  client={client}
                  connId={connId}
                  note={note}
                  active={active && view === "terminal"}
                  profile={profile}
                  context={context}
                  namespace={namespace}
                  pod={name}
                  containers={containers}
                  container={container}
                  onContainer={setContainer}
                />
              ) : null}
            </TabsContent>
          ) : null}
        </Tabs>
      ) : null}
    </Page>
  );
}

/** A pod's containers, each with its Logs and Terminal. */
function Containers({ containers, onOpen }: { containers: readonly PodContainer[]; onOpen: (view: View, container: string) => void }) {
  const { t } = useTranslation("k8s");
  return (
    <section aria-label={t(($) => $.pod.containers)} className="flex flex-col gap-stack-sm">
      <h3 className="text-subtitle-2">{t(($) => $.pod.containers)}</h3>
      <Table aria-label={t(($) => $.pod.containers)} className={cn(gutterTable)} {...columnWidths("k8s.object.containers")}>
        <TableHeader>
          <TableRow>
            <TableHead>{t(($) => $.object.name)}</TableHead>
            <TableHead>{t(($) => $.pod.image)}</TableHead>
            <TableHead>{t(($) => $.object.status)}</TableHead>
            <TableHead align="end">{t(($) => $.pod.restarts)}</TableHead>
            <TableHead resizable={false} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {containers.map((c) => (
            <TableRow key={`${c.init ? "init:" : ""}${c.name}`}>
              <TableCell className="font-mono">
                {c.name}
                {c.init ? <span className="text-fg-muted"> · {t(($) => $.pod.init)}</span> : null}
              </TableCell>
              <TableCell className="font-mono text-fg-muted">{c.image}</TableCell>
              <TableCell>
                <Badge appearance="tint" variant={c.state === "running" ? (c.ready ? "success" : "warning") : c.state === "waiting" ? "warning" : "neutral"}>
                  {c.reason || c.state || "—"}
                </Badge>
              </TableCell>
              <TableCell align="end" className="tabular-nums">
                {c.restarts}
              </TableCell>
              <TableCell align="end">
                <span className="inline-flex gap-inline-xs">
                  <Button appearance="subtle" size="small" onClick={() => onOpen("logs", c.name)}>
                    <Icon icon={List} /> {t(($) => $.logs.title)}
                  </Button>
                  {c.init ? null : (
                    <Button appearance="subtle" size="small" disabled={c.state !== "running"} onClick={() => onOpen("terminal", c.name)}>
                      <Icon icon={WindowConsole} /> {t(($) => $.terminal.title)}
                    </Button>
                  )}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
