// Schema compare (DOC-19 §3.3, DOC-33 OQ 10, 43 and 44; mockup databases-v02, k-list and the
// frames after it): From and To, each a schema of a live connection or one of my snapshots, then
// what turns From into To as a list, on the ER diagram and as DDL to read. Nothing is applied. An
// answer is of its two sides at one time: another choice takes it away until Compare is pressed.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton, gutterTable, Page, PageBar, PageFooter, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { DiagramCanvas } from "@/components/ui/diagram-canvas";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { Select, SelectGroup, SelectGroupLabel, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DbChange, DbComparison, DbSnapshotList } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowDownload, ArrowRight, CheckmarkCircle, Stack } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { listProfiles } from "@/profiles/server";
import type { DescribedError, TabProps } from "../types";
import { compareDiagram, definitionOf } from "./compare";
import { compareDdl } from "./compare-ddl";
import { type CompareParams, comparePlace, type CompareSide, type CompareView, readCompare, sideKey, sideOf, sourceOf } from "./compare-place";
import { ErCardView, useErDrawing } from "./DiagramTab";
import { MAX_TABLES } from "./diagram-place";
import { download } from "./download";
import type { ErNode } from "./er-image";
import { SnapshotsButton } from "./SnapshotsButton";
import { dbTreeData, handleOf, treeOf } from "./state";

/** PostgreSQL's insufficient_privilege: asking again cannot help. */
const REFUSED = "42501";

const TONE = { added: "success", removed: "danger", changed: "warning" } as const;
const GLYPH = { added: "+", removed: "−", changed: "~" } as const;

function useChangeWords(): Record<DbChange, string> {
  const { t } = useTranslation("db");
  return useMemo(() => ({ added: t(($) => $.compare.added), removed: t(($) => $.compare.removed), changed: t(($) => $.compare.changed) }), [t]);
}

function ChangeBadge({ change }: { change: DbChange }) {
  return (
    <Badge variant={TONE[change]} data-change={change}>
      {GLYPH[change]} {useChangeWords()[change]}
    </Badge>
  );
}

/** The skeleton rows, after 300 ms (guidelines §4.10). */
function Loading() {
  const { t } = useTranslation("db");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(id);
  }, []);
  return (
    <div role="status" aria-busy="true" aria-label={t(($) => $.compare.loading)} className="flex flex-col gap-stack-md p-inset-lg">
      {shown ? [0, 1, 2, 3, 4].map((i) => <Skeleton key={i} variant="text" />) : null}
    </div>
  );
}

function Differences({ data }: { data: DbComparison }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const words = useChangeWords();
  const [only, setOnly] = useState<DbChange | "all">("all");
  const count = (change: DbChange) => data.differences.filter((d) => d.change === change).length;
  const shown = only === "all" ? data.differences : data.differences.filter((d) => d.change === only);
  const kinds = { table: t(($) => $.compare.table), column: t(($) => $.compare.column), constraint: t(($) => $.compare.constraint), index: t(($) => $.compare.index) };
  const cell = (text: string | null) => (
    <TableCell className="truncate font-mono" title={text ?? undefined}>
      {text ?? "—"}
    </TableCell>
  );
  return (
    <>
      <PageBar aria-label={t(($) => $.compare.show)} className="pb-stack-md">
        <ToggleGroup aria-label={t(($) => $.compare.show)} size="small" value={[only]} onValueChange={(v) => v[0] && setOnly(v[0] as DbChange | "all")}>
          <ToggleGroupItem value="all">{t(($) => $.compare.all)}</ToggleGroupItem>
          {(["added", "changed", "removed"] as const).map((c) => (
            <ToggleGroupItem key={c} value={c}>
              {words[c]} {f.count(count(c))}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PageBar>
      <Table aria-label={t(($) => $.compare.differences)} size="small" className={`min-h-0 flex-1 ${gutterTable}`}>
        <TableHeader>
          <TableRow>
            <TableHead>{t(($) => $.compare.change)}</TableHead>
            <TableHead>{t(($) => $.compare.kind)}</TableHead>
            <TableHead>{t(($) => $.compare.object)}</TableHead>
            <TableHead>{t(($) => $.compare.from)}</TableHead>
            <TableHead>{t(($) => $.compare.to)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableVirtualBody
          count={shown.length}
          renderRow={(i) => {
            const d = shown[i]!;
            return (
              <TableRow key={JSON.stringify([d.kind, d.table, d.name])}>
                <TableCell>
                  <ChangeBadge change={d.change} />
                </TableCell>
                <TableCell>{kinds[d.kind]}</TableCell>
                {cell(d.kind === "table" ? d.table : `${d.table}.${d.name}`)}
                {cell(definitionOf(data.from, d))}
                {cell(definitionOf(data.to, d))}
              </TableRow>
            );
          }}
        />
      </Table>
    </>
  );
}

function ComparedDiagram({ data, place, title }: { data: DbComparison; place: string; title: string }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const words = useChangeWords();
  const diagram = useMemo(() => compareDiagram(data), [data]);
  const own = diagram.part.tables.filter((x) => !x.outside).length;
  const marked = useMemo(() => new Map([...diagram.tables.keys()].map((id) => [id, new Set(diagram.columns.get(id)?.keys())])), [diagram]);
  const { laid, drawn } = useErDrawing(own > MAX_TABLES ? null : diagram.part, { place, schema: data.to.schema, columns: "all", direction: "LR", marked });
  const [selected, setSelected] = useState<string | null>(null);
  const nodes = useMemo(
    () =>
      drawn?.nodes.map((n) => {
        const change = diagram.tables.get(n.id);
        return change ? { ...n, tone: TONE[change], dashed: change === "removed", label: `${n.label}, ${words[change]}` } : n;
      }),
    [drawn, diagram, words],
  );
  const edges = useMemo(
    () =>
      drawn?.edges.map((e) => {
        const change = diagram.relations.get(e.id);
        return change ? { ...e, tone: TONE[change], dashed: change === "removed", label: `${e.label}, ${words[change]}` } : e;
      }),
    [drawn, diagram, words],
  );
  const renderNode = useCallback(
    (node: ErNode) => {
      const change = diagram.tables.get(node.id);
      const columns = diagram.columns.get(node.id);
      return (
        <ErCardView
          node={node}
          mark={change ? <span className="ms-auto shrink-0"><ChangeBadge change={change} /></span> : null}
          columnMark={(name) => {
            const c = columns?.get(name);
            return c ? (
              <Badge variant={TONE[c]} data-change={c} title={words[c]} className="shrink-0">
                {GLYPH[c]}
              </Badge>
            ) : null;
          }}
        />
      );
    },
    [diagram, words],
  );
  if (own === 0 || own > MAX_TABLES)
    return (
      <EmptyState className="flex-1">
        <EmptyStateTitle>{own === 0 ? t(($) => $.compare.nothingDrawn) : t(($) => $.compare.tooMany, { count: own, n: f.count(own), max: MAX_TABLES })}</EmptyStateTitle>
        <EmptyStateDescription>{t(($) => $.compare.seeList)}</EmptyStateDescription>
      </EmptyState>
    );
  if (laid && "error" in laid)
    return (
      <Alert intent="danger" className="m-inset-md">
        <AlertTitle>{t(($) => $.diagram.failed)}</AlertTitle>
        <AlertDescription className="font-mono">{laid.error}</AlertDescription>
      </Alert>
    );
  return (
    <>
      <PageBar aria-label={t(($) => $.compare.legend)} className="pb-stack-md text-body-1 text-fg-muted">
        {(["added", "changed", "removed"] as const).map((c) => (
          <ChangeBadge key={c} change={c} />
        ))}
        {diagram.onlyChanged ? <span>{t(($) => $.compare.onlyChanged)}</span> : null}
        {diagram.notDrawn > 0 ? <span>{t(($) => $.compare.notDrawn, { count: diagram.notDrawn, n: f.count(diagram.notDrawn) })}</span> : null}
      </PageBar>
      {nodes && edges ? <DiagramCanvas key={place} aria-label={title} nodes={nodes} edges={edges} renderNode={renderNode} selectedId={selected} onNodeSelect={setSelected} minimap={nodes.length > 1} className="min-h-0 flex-1 border-t border-border-subtle" /> : <Loading />}
    </>
  );
}

function DdlView({ data, names }: { data: DbComparison; names: { from: string; to: string } }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const ddl = useMemo(() => compareDdl(data, names), [data, names]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-md px-inset-lg py-stack-md">
      <div className="flex flex-wrap items-center gap-inline-md">
        <span className="flex min-w-0 flex-1 items-center gap-inline-xs text-body-1 text-fg-muted">
          <span>{ddl.destructive > 0 ? t(($) => $.compare.destructive, { count: ddl.destructive, n: f.count(ddl.destructive) }) : t(($) => $.compare.readOnly)}</span>
          <InfoHint label={t(($) => $.compare.aboutDdl)}>{t(($) => $.compare.ddlHint)}</InfoHint>
        </span>
        <CopyButton labelled value={ddl.text} what={t(($) => $.compare.theDdl)} />
        <Button appearance="outline" onClick={() => download([ddl.text], `${data.from.schema.replace(/[^\p{L}\p{N}_-]+/gu, "_")}-changes.sql`, "application/sql")}>
          <Icon icon={ArrowDownload} /> {t(($) => $.compare.download)}
        </Button>
      </div>
      {ddl.notGenerated > 0 ? (
        <Alert intent="warning">
          <AlertTitle>{t(($) => $.compare.notGenerated, { count: ddl.notGenerated, n: f.count(ddl.notGenerated) })}</AlertTitle>
          <AlertDescription>{t(($) => $.compare.notGeneratedHint)}</AlertDescription>
        </Alert>
      ) : null}
      <CodeBlock code={ddl.text} language="sql" copyable={false} highlightLines={ddl.destructiveLines} title={t(($) => $.compare.ddlTitle, names)} aria-label="DDL" className="min-h-0 flex-1" />
    </div>
  );
}

interface Result {
  /** The two sides it is of. */
  sides: string;
  data: DbComparison;
  names: { from: string; to: string };
  at: Date;
}

export function CompareTab({ tab, profile, connId, client, useTabActions, note, navigate }: TabProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  // The tab's place, and what was chosen here since (a screen without the shell keeps only that).
  const placeKey = JSON.stringify(tab.params);
  const [chosen, setChosen] = useState({ placeKey, params: readCompare(tab.params) });
  const params = chosen.placeKey === placeKey ? chosen.params : readCompare(tab.params);
  const { schema, view = "list" } = params;
  const set = (patch: Partial<CompareParams>) => {
    const next = { ...params, ...patch };
    setChosen({ placeKey, params: next });
    navigate?.(comparePlace(next), { replace: true });
  };

  // ---- What can be compared: the schemas of the open connections, and my snapshots ----
  useSyncExternalStore(dbTreeData.subscribe, dbTreeData.version);
  const [profiles, setProfiles] = useState<readonly ProfileRecord[]>([profile]);
  useEffect(() => {
    let live = true;
    // Without the list, this connection is still there to compare.
    listProfiles(client).then((all) => live && setProfiles(all.filter((p) => p.tool === "db")), () => undefined);
    return () => {
      live = false;
    };
  }, [client]);
  const open = useMemo(() => {
    const all = profiles.some((p) => p.id === profile.id) ? profiles : [profile, ...profiles];
    return all.flatMap((p) => {
      const handle = p.id === profile.id ? (connId ?? undefined) : handleOf(p.id);
      return handle === undefined ? [] : [{ profile: p, connId: handle }];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version stands for the handles
  }, [profiles, profile, connId, dbTreeData.version()]);
  useEffect(() => {
    for (const o of open) dbTreeData.load({ ...o, client });
  }, [open, client]);

  const [snapshots, setSnapshots] = useState<DbSnapshotList | null>(null);
  const [listError, setListError] = useState<DescribedError | null>(null);
  const listing = useRef(0);
  const loadSnapshots = useCallback(async () => {
    if (connId === null) return;
    const mine = (listing.current += 1);
    try {
      const list = await client.db.snapshots.list({ connId });
      if (listing.current !== mine) return;
      setSnapshots(list);
      setListError(null);
    } catch (e) {
      if (listing.current === mine) setListError(note(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `note` is new at each render
  }, [client, connId]);
  useEffect(() => {
    void loadSnapshots();
  }, [loadSnapshots]);

  const nameOf = (id: string) => profiles.find((p) => p.id === id)?.name ?? (id === profile.id ? profile.name : t(($) => $.compare.otherConnection));
  const snapshotPlace = (s: { profileId: string; schema: string }) => `${nameOf(s.profileId)} · ${s.schema}`;
  const wordsOf = (side: CompareSide): string => {
    if (side.kind === "live") return t(($) => $.compare.live, { connection: nameOf(side.profileId), schema: side.schema });
    const s = snapshots?.snapshots.find((x) => x.id === side.id);
    return s ? t(($) => $.compare.snapshot, { name: s.name, place: snapshotPlace(s), time: f.dateTime(new Date(s.takenAt)) }) : t(($) => $.compare.goneSnapshot);
  };
  /** A side that can be read: its connection is open, or the snapshot is still kept. */
  const usable = (side: CompareSide | undefined): side is CompareSide =>
    side !== undefined && (side.kind === "live" ? open.some((o) => o.profile.id === side.profileId) : snapshots?.snapshots.some((x) => x.id === side.id) === true);
  const from = params.from;
  const to = params.to;
  // A snapshot saved elsewhere (the tree, another tab) since the list was read: read it again, once for each.
  const sought = useRef(new Set<string>());
  useEffect(() => {
    if (!snapshots) return;
    const missing = [from, to].flatMap((s) => (s?.kind === "snapshot" && !sought.current.has(s.id) && !snapshots.snapshots.some((x) => x.id === s.id) ? [s.id] : []));
    if (missing.length === 0) return;
    for (const id of missing) sought.current.add(id);
    void loadSnapshots();
  }, [from, to, snapshots, loadSnapshots]);

  // ---- The comparison ----
  const sides = from && to ? JSON.stringify([sideKey(from), sideKey(to)]) : null;
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<{ sides: string; error: DescribedError } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const run = useRef(0);
  const wanted = useRef(sides);
  wanted.current = sides;
  const busy = asking !== null && asking === sides;
  const ready = usable(from) && usable(to) && sideKey(from) !== sideKey(to);
  const compare = async () => {
    if (!ready || busy || connId === null || sides === null) return;
    const [a, b] = [sourceOf(from), sourceOf(to)];
    if (!a || !b) return;
    const names = { from: wordsOf(from), to: wordsOf(to) };
    const mine = (run.current += 1);
    // An answer for other sides than the chosen ones, or an older one, is never shown.
    const current = () => run.current === mine && wanted.current === sides;
    setAsking(sides);
    try {
      const data = await client.db.compare({ connId, from: a, to: b });
      if (!current()) return;
      setResult({ sides, data, names, at: new Date() });
      setFailure(null);
    } catch (e) {
      if (current()) setFailure({ sides, error: note(e) });
    } finally {
      if (run.current === mine) setAsking(null);
    }
  };
  useTabActions({ primary: () => void compare() });
  const shown = result?.sides === sides ? result : null;
  const error = failure?.sides === sides ? failure.error : null;

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  // ---- The two Selects ----
  const live = open.flatMap((o) => (treeOf(o.connId).schemas ?? []).map((s): CompareSide => ({ kind: "live", profileId: o.profile.id, schema: s })));
  // A side the tab was opened with is there before the schemas are read.
  for (const s of [from, to]) if (s?.kind === "live" && usable(s) && !live.some((x) => sideKey(x) === sideKey(s))) live.unshift(s);
  const kept = (snapshots?.snapshots ?? []).map((s): CompareSide => ({ kind: "snapshot", id: s.id }));
  const items = [...live, ...kept].map((s) => ({ value: sideKey(s), label: wordsOf(s) }));
  const option = (s: CompareSide) => (
    <SelectItem key={sideKey(s)} value={sideKey(s)} title={wordsOf(s)}>
      {wordsOf(s)}
    </SelectItem>
  );
  const select = (label: string, side: CompareSide | undefined, change: (s: CompareSide) => void) => (
    <Field className="min-w-panel-xs flex-1">
      <FieldLabel>{label}</FieldLabel>
      <span className="block min-w-0" title={usable(side) ? wordsOf(side) : undefined}>
        <Select<string> className="w-full" items={items} value={usable(side) ? sideKey(side) : null} onValueChange={(v) => v !== null && change(sideOf(v))} placeholder={t(($) => $.compare.choose)}>
          <SelectGroup>
            <SelectGroupLabel>{t(($) => $.compare.connections)}</SelectGroupLabel>
            {live.map(option)}
          </SelectGroup>
          {kept.length > 0 ? (
            <SelectGroup>
              <SelectGroupLabel>{t(($) => $.compare.snapshots)}</SelectGroupLabel>
              {kept.map(option)}
            </SelectGroup>
          ) : null}
        </Select>
      </span>
    </Field>
  );

  const state = (icon: typeof Stack, heading: string, text: string) => (
    <EmptyState className="flex-1" data-testid="db-compare-state">
      <EmptyStateIcon>
        <Icon icon={icon} />
      </EmptyStateIcon>
      <EmptyStateTitle>{heading}</EmptyStateTitle>
      <EmptyStateDescription>{text}</EmptyStateDescription>
    </EmptyState>
  );
  let body: ReactNode;
  if (!shown) body = busy ? <Loading /> : error ? null : from && to && sideKey(from) === sideKey(to) ? state(Stack, t(($) => $.compare.sameSides), t(($) => $.compare.sameSidesHint)) : state(Stack, t(($) => $.compare.start), t(($) => $.compare.startHint));
  else if (shown.data.differences.length === 0) body = state(CheckmarkCircle, t(($) => $.compare.none), t(($) => $.compare.noneHint, { from: shown.names.from, to: shown.names.to }));
  else
    body = (
      <Tabs value={view} onValueChange={(v) => set({ view: v as CompareView })} className="flex min-h-0 flex-1 flex-col">
        <TabsList aria-label={t(($) => $.compare.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-item]:first-child]:-ms-inline-md [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md">
          <TabsTrigger value="list" count={shown.data.differences.length}>
            {t(($) => $.compare.differences)}
          </TabsTrigger>
          <TabsTrigger value="diagram">{t(($) => $.diagram.diagram)}</TabsTrigger>
          <TabsTrigger value="ddl">DDL</TabsTrigger>
        </TabsList>
        <TabsContent value="list" className="flex min-h-0 flex-1 flex-col">
          <Differences data={shown.data} />
        </TabsContent>
        <TabsContent value="diagram" className="flex min-h-0 flex-1 flex-col">
          <ComparedDiagram data={shown.data} place={shown.sides} title={t(($) => $.compare.diagramTitle, { from: shown.names.from, to: shown.names.to })} />
        </TabsContent>
        <TabsContent value="ddl" className="flex min-h-0 flex-1 flex-col">
          <DdlView data={shown.data} names={shown.names} />
        </TabsContent>
      </Tabs>
    );

  return (
    <Page>
      <PageHeader title={t(($) => $.compare.title)} subtitle={t(($) => $.compare.lead)} />
      <PageBar aria-label={t(($) => $.compare.sides)} className="items-end">
        {select(t(($) => $.compare.from), from, (s) => set({ from: s }))}
        <IconButton
          aria-label={t(($) => $.compare.swap)}
          title={t(($) => $.compare.swap)}
          disabled={!from && !to}
          onClick={() => {
            const { from: a, to: b, ...rest } = params;
            const next = { ...rest, ...(b ? { from: b } : {}), ...(a ? { to: a } : {}) };
            setChosen({ placeKey, params: next });
            navigate?.(comparePlace(next), { replace: true });
          }}
        >
          <Icon icon={ArrowRight} />
        </IconButton>
        {select(t(($) => $.compare.to), to, (s) => set({ to: s }))}
        <SnapshotsButton client={client} connId={connId} schema={schema} list={snapshots} error={listError} placeOf={snapshotPlace} onChanged={loadSnapshots} />
        <Button appearance="primary" loading={busy} disabled={!ready} onClick={() => void compare()}>
          {t(($) => $.compare.compare)}
        </Button>
      </PageBar>
      <PageRegion>
        {error ? (
          <ErrorState
            error={error}
            {...(error.remoteCode === REFUSED ? {} : { onRetry: () => void compare() })}
            onRefresh={() => {
              setFailure(null);
              void loadSnapshots();
            }}
          />
        ) : null}
        {body}
      </PageRegion>
      <PageFooter>
        <span className="min-w-0 flex-1">{t(($) => $.compare.notCompared)}</span>
        {shown ? <span>{t(($) => $.compare.readAt, { time: f.dateTime(shown.at) })}</span> : null}
      </PageFooter>
    </Page>
  );
}
