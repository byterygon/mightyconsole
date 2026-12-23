// A query tab (DOC-33 §2 to §5; mockup part 3 and 4), DBee's QueryTab moved onto the shell: the
// header (read only said in the title, a banner and the status bar, OQ 27), the bar (Run, which
// becomes Cancel while a statement runs; the server's risk of the statement that runs, OQ 15;
// Autocommit; the row limit), the editor (Monaco), a divider, the result.
//
// - Run takes the statement at the cursor; a selection wins (OQ 17). The badge is the server's
//   `db.query.classify` of that statement, and Run calls the procedure it names (OQ 12). Run stays
//   on whatever the person's rights: the server refuses and the result says which right is
//   missing (OQ 19). A Destructive statement goes to `db.query.destroy`; the server's challenge is
//   answered by the typed confirmation (ConfirmDialog) and the same call is sent again.
// - One database session per tab, opened on the first run, closed with the tab (DOC-33 §3.3). A
//   result is a snapshot: re-run, never refreshed. A statement that changes the schema reads the
//   tree again once (OQ 18).
// - The SQL lives in the tab's params (OQ 6), written a moment after typing stops.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type Refusal, CopyRequest, useAccess } from "@/app/access-ui";
import { becauseText, placeOfProfile, refusalAfter, refusalBefore } from "@/app/access";
import { useServices } from "@/app/client";
import { describeError } from "@/app/messages";
import { ariaBindingOf, bindingOf } from "@/app/shortcuts";
import { nameOf } from "@/app/session";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { NumberInput } from "@/components/ui/number-input";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Separator } from "@/components/ui/separator";
import { SqlEditor, type SqlMarker, sqlRunFor, splitSqlStatements } from "@/components/ui/sql-editor";
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "@/components/ui/tooltip";
import type { SqlRisk } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { CheckmarkCircle, ChevronDown, Eye, Play, Stop } from "@/lib/icons";
import type { Monaco, MonacoEditor } from "@/lib/monaco";
import type { TabProps } from "../types";
import { type ChartConfig, readChartConfig } from "./chart-data";
import { ConfirmDialog, type Confirming } from "./ConfirmDialog";
import { ExportDialog } from "./ExportDialog";
import { tableMapPlace } from "./map-place";
import { OpenInMenu } from "./OpenInMenu";
import { DEFAULT_PORT, rowLimitOf } from "./profile";
import { tableSelect } from "./tree";
import { ResultsPanel, type RunState } from "./ResultsPanel";
import { type ExplainInput, type Procedure, type RunInput, approvalIdOf, isCancelled, procedureOf, queryErrorOf, start, startExplain } from "./run";
import { changesSchema, columnsKey, connectOf, dbTreeData, refresh, nextQuery, serverOf, treeOf } from "./state";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The tab's title: the table it was opened from, else "Query n". */
export function queryTitle(params: Record<string, unknown>): string {
  if (typeof params["table"] === "string") return (params["table"] as string).slice((params["table"] as string).indexOf(".") + 1);
  return i18n.t(($) => $.query.title, { ns: "db", n: typeof params["n"] === "number" ? params["n"] : 1 });
}

const RISK_TONE: Record<SqlRisk, "neutral" | "warning" | "danger"> = { Read: "neutral", Write: "warning", Destructive: "danger" };

interface Classified {
  text: string;
  risk: SqlRisk;
  kind: string;
}

export function QueryTab({ tab, profile, connId, client, useTabActions, navigate, openTab, openSettings }: TabProps) {
  const { t } = useTranslation("db");
  const services = useServices();
  const { me } = useAccess();
  useSyncExternalStore(dbTreeData.subscribe, dbTreeData.version);
  const out = connId ? connectOf(connId) : undefined;
  // This tab's own session answer once it is open (a role change can make it differ, DOC-33 OQ 2), else the connection's.
  const [sessionReadOnly, setSessionReadOnly] = useState<{ connId: string; readOnly: boolean } | null>(null);
  const readOnly = (sessionReadOnly?.connId === connId ? sessionReadOnly.readOnly : out?.readOnly) ?? false;
  const fields = profile.fields;
  const database = str(fields["database"]);
  const user = str(fields["user"]);
  const where = useMemo(() => ({ place: placeOfProfile(profile), profile: profile.name }), [profile]);

  const [sql, setSql] = useState(() => str(tab.params["sql"]));
  const [sel, setSel] = useState<[number, number]>([0, 0]);
  const editor = useRef<{ editor: MonacoEditor; monaco: Monaco } | null>(null);
  const target = useMemo(() => sqlRunFor(sql, sel[0], sel[1]), [sql, sel]);
  const text = target && target.text.trim() !== "" ? target.text : "";
  const several = useMemo(() => splitSqlStatements(sql).length > 1, [sql]);

  // The server's classification of the statement that runs (the badge; Run calls the procedure it names).
  const [classified, setClassified] = useState<Classified | null>(null);
  useEffect(() => {
    if (!connId || text === "") {
      setClassified(null);
      return undefined;
    }
    let live = true;
    const id = setTimeout(() => {
      client.db.query.classify({ connId, sql: text }).then(
        (c) => live && setClassified({ text, risk: c.risk, kind: c.kind }),
        () => undefined,
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [client, connId, text]);
  const shown = classified?.text === text ? classified : null;

  // The SQL goes into the tab's params once typing stops (never into the URL: no `href` for this kind).
  const latest = useRef({ tab, navigate });
  latest.current = { tab, navigate };
  useEffect(() => {
    if (sql === str(latest.current.tab.params["sql"])) return undefined;
    const id = setTimeout(() => {
      const { tab: now, navigate: go } = latest.current;
      go?.({ kind: now.kind, params: { ...now.params, sql }, title: now.title }, { replace: true });
    }, 800);
    return () => clearTimeout(id);
  }, [sql]);

  // The chart's choice is kept with the tab, as the SQL is (DOC-19 §4.1).
  const [chart, setChart] = useState(() => readChartConfig(tab.params["chart"]));
  const keepChart = (next: ChartConfig) => {
    setChart(next);
    const { tab: now, navigate: go } = latest.current;
    go?.({ kind: now.kind, params: { ...now.params, sql, chart: next }, title: now.title }, { replace: true });
  };

  // The row limit: the profile's default until the person changes it, then kept with the tab (OQ 66); null is no limit.
  // A positive whole number or no limit, by the profile's rule; anything else is not kept.
  const [limit, setLimit] = useState<number | null | undefined>(() => (tab.params["maxRows"] === null ? null : (rowLimitOf({ defaultRowLimit: tab.params["maxRows"] }) ?? undefined)));
  const maxRows = limit === undefined ? (out?.defaultRowLimit ?? null) : limit;
  const keepLimit = (next: number | null) => {
    if (next !== null && rowLimitOf({ defaultRowLimit: next }) === null) return;
    setLimit(next);
    const { tab: now, navigate: go } = latest.current;
    go?.({ kind: now.kind, params: { ...now.params, sql, maxRows: next }, title: now.title }, { replace: true });
  };

  // One session per tab, opened on the first run (DOC-33 §3.3).
  const from = typeof tab.params["table"] === "string" && typeof tab.params["fromSchema"] === "string" ? { schema: tab.params["fromSchema"], table: tab.params["table"].slice(tab.params["fromSchema"].length + 1) } : null;
  const tableMap = from && connId && treeOf(connId).shapes?.has(columnsKey(from.schema, from.table)) ? { name: from.table, open: () => openTab(tableMapPlace(from)) } : undefined;
  const tileServer = useMemo(() => (connId ? { map: client.db.map, connId } : null), [client, connId]);
  const session = useRef<{ connId: string; id: string } | null>(null);
  const ensureSession = async (): Promise<string> => {
    if (!connId) throw new Error(t(($) => $.query.notConnected));
    if (session.current?.connId === connId) return session.current.id;
    const opened = await client.db.sessions.open({ connId });
    session.current = { connId, id: opened.sessionId };
    setSessionReadOnly({ connId, readOnly: opened.readOnly });
    return opened.sessionId;
  };
  useEffect(
    () => () => {
      const s = session.current;
      if (s) void client.db.sessions.close({ connId: s.connId, sessionId: s.id }).catch(() => undefined);
    },
    [client],
  );

  const [run, setRun] = useState<RunState | null>(null);
  const runRef = useRef(run);
  runRef.current = run;
  const handle = useRef<{ cancel(): void } | null>(null);
  const [markers, setMarkers] = useState<SqlMarker[]>([]);
  const errorAt = useRef<number | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [typed, setTyped] = useState("");
  const pending = useRef<{ input: RunInput | ExplainInput; at: number; kind: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  // What Export takes: the statement of the results shown, or the one at the cursor before any run.
  const [lastRun, setLastRun] = useState<Classified | null>(null);
  // What Open in may put into a link: the statement only when it reads; the schema and table only
  // while the statement is still the one its table opened with.
  const fromSchema = str(tab.params["fromSchema"]);
  const fromTable = str(tab.params["table"]).slice(fromSchema.length + 1);
  const ofTable = fromSchema !== "" && lastRun?.text.trim().replace(/;$/, "") === tableSelect(fromSchema, fromTable).replace(/;$/, "");
  const biValues = { database, ...(lastRun?.risk === "Read" ? { sql: lastRun.text } : {}), ...(ofTable ? { schema: fromSchema, table: fromTable } : {}) };

  const refusalOf = (e: unknown): Refusal | null => {
    const d = describeError(e).denied;
    return d && me ? refusalAfter(me, d, null, where) : null;
  };

  const launch = async (procedure: Procedure, input: RunInput | ExplainInput, at: number, kind: string, confirmed: boolean, retried = false): Promise<void> => {
    handle.current?.cancel();
    const startedAt = performance.now();
    const before = runRef.current;
    setRun({ status: "running", startedAt });
    setMarkers([]);
    errorAt.current = null;
    const explain = "analyze" in input ? input : null;
    const plan = explain ? startExplain(services, procedure, explain) : null;
    const rows = explain ? null : start(services, procedure, input);
    const h = (plan ?? rows)!;
    handle.current = h;
    let stream: Extract<RunState, { status: "running" }>["stream"];
    try {
      if (plan) {
        const answer = await plan.done;
        if (handle.current !== h) return;
        setRun({ status: "plan", analyze: explain!.analyze, ...answer, at: new Date() });
        return;
      }
      const opened = await rows!.opened;
      if (handle.current !== h) return;
      let summary;
      if (opened.kind === "none") summary = opened.summary;
      else {
        stream = opened.stream;
        setRun({ status: "running", startedAt, stream, sql: input.sql });
        summary = await opened.stream.result;
      }
      if (handle.current !== h) return;
      setRun({ status: "done", ...(stream ? { stream } : {}), sql: input.sql, summary, at: new Date(), ...(procedure === "destroy" && me ? { confirmedBy: nameOf(me) } : {}) });
      if (connId && changesSchema(summary.statementKind)) void refresh(connId, true).catch(() => undefined);
    } catch (e) {
      if (handle.current !== h) return;
      handle.current = null;
      const approval = approvalIdOf(e);
      if (approval && procedure === "destroy" && !confirmed) {
        // The server asks for the typed name (DOC-25 §3.3.6): the dialog answers, then the same call goes again.
        setRun(before);
        pending.current = { input, at, kind };
        setConfirming({ approvalId: approval, sql: input.sql, statementKind: kind, explain: explain !== null });
        return;
      }
      const q = queryErrorOf(e);
      if (q?.kind === "NotFound" && !retried && connId) {
        // The session is gone (a restart, a role change): open another once.
        session.current = null;
        try {
          const sessionId = await ensureSession();
          return await launch(procedure, { ...input, sessionId }, at, kind, false, true);
        } catch (again) {
          setRun({ status: "error", error: queryErrorOf(again), described: describeError(again) });
          return;
        }
      }
      if (isCancelled(e)) {
        setRun({ status: "cancelled", ...(stream ? { stream } : {}), sql: input.sql, elapsedMs: performance.now() - startedAt, at: new Date() });
        return;
      }
      const refusal = refusalOf(e);
      if (refusal) {
        setRun({ status: "refused", refusal, statementKind: kind, destructive: procedure === "destroy", explain: explain !== null });
        return;
      }
      if (q?.kind === "Syntax" && q.position !== null) {
        // shortcut: the position counts characters as JavaScript does (UTF-16), so it drifts after astral characters; count code points if that matters.
        errorAt.current = at + q.position - 1;
        setMarkers([{ start: errorAt.current, message: q.message, severity: "error" }]);
      }
      setRun({ status: "error", error: q, described: describeError(e) });
    } finally {
      if (handle.current === h) handle.current = null;
    }
  };

  // `analyze` is given for a plan (Explain, Explain analyze); a run has none.
  const runNow = async (analyze?: boolean) => {
    if (!connId || !target || text === "" || runRef.current?.status === "running") return;
    const at = target.start;
    try {
      const c = shown ?? { text, ...(await client.db.query.classify({ connId, sql: text })) };
      // Explain analyze runs the statement, so it takes a read only: the server refuses the rest
      // and records it, whatever the person's rights (DOC-33 OQ 42).
      const procedure = analyze ? "read" : procedureOf(c.risk);
      if (analyze === undefined) setLastRun(c);
      const sessionId = await ensureSession();
      const name = procedure === "destroy" ? { connectionName: profile.name } : {};
      const input: RunInput | ExplainInput = analyze === undefined ? { connId, sessionId, sql: text, maxRows, ...name } : { connId, sessionId, sql: text, analyze, ...name };
      setTyped("");
      await launch(procedure, input, at, c.kind, false);
    } catch (e) {
      const refusal = refusalOf(e);
      setRun(refusal ? { status: "refused", refusal, statementKind: shown?.kind ?? "", destructive: false, explain: analyze !== undefined } : { status: "error", error: queryErrorOf(e), described: describeError(e) });
    }
  };
  const cancel = () => handle.current?.cancel();
  useTabActions({ primary: () => void runNow(), explain: () => void runNow(false), explainAnalyze: () => void runNow(true), stop: cancel, stoppable: run?.status === "running" });

  // The statement that runs is marked when the editor holds several (mockup q-cursor).
  const marks = useRef<ReturnType<MonacoEditor["createDecorationsCollection"]> | null>(null);
  useEffect(() => {
    const e = editor.current;
    if (!e) return;
    const model = e.editor.getModel();
    if (!model) return;
    const collection = (marks.current ??= e.editor.createDecorationsCollection());
    if (!several || !target || target.source === "selection") {
      collection.clear();
      return;
    }
    const s = model.getPositionAt(target.start);
    const end = model.getPositionAt(target.end);
    collection.set([{ range: { startLineNumber: s.lineNumber, startColumn: 1, endLineNumber: end.lineNumber, endColumn: 1 }, options: { isWholeLine: true, className: "bg-selected" } }]);
  }, [several, target]);

  const showError = () => {
    const e = editor.current;
    const model = e?.editor.getModel();
    if (!e || !model || errorAt.current === null) return;
    const p = model.getPositionAt(errorAt.current);
    e.editor.setPosition(p);
    e.editor.revealPositionInCenter(p);
    e.editor.focus();
  };

  const [sizes, setSizes] = useState([42, 58]);
  const running = run?.status === "running";
  const host = str(fields["host"]);
  const port = typeof fields["port"] === "number" ? fields["port"] : DEFAULT_PORT;
  const riskHint = shown ? (shown.risk === "Read" ? t(($) => $.risk.readHint) : shown.risk === "Write" ? (shown.kind === "unparseable" ? t(($) => $.risk.unparseableHint) : t(($) => $.risk.writeHint)) : t(($) => $.risk.destructiveHint)) : "";
  const readOnlyRefusal = readOnly && me ? refusalBefore(me, "db.write", t(($) => $.readOnly.what), where) : null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="db-query" data-tab={tab.id}>
      <header className="flex shrink-0 flex-col gap-stack-xs px-inset-lg pt-inset-lg">
        <h2 className="flex min-w-0 items-center gap-inline-md text-subtitle-1 text-fg">
          <span className="truncate">{queryTitle(tab.params)}</span>
          {readOnly ? (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="info" appearance="tint" data-testid="db-read-only-badge" />}>
                <Icon icon={Eye} size="xs" /> {t(($) => $.readOnly.title)}
              </TooltipTrigger>
              <TooltipContent>{t(($) => $.readOnly.badgeHint)}</TooltipContent>
            </Tooltip>
          ) : null}
        </h2>
        <p className="truncate text-body-1 text-fg-muted">
          <b className="text-fg">{profile.name}</b> · {t(($) => $.query.subtitle, { database, user })}
          {serverOf(connId) ? ` · ${serverOf(connId)}` : null}
        </p>
      </header>
      {readOnly ? (
        <div className="px-inset-lg pt-stack-md">
          <Alert intent="info" icon={<Icon icon={Eye} />} data-testid="db-read-only">
            <AlertTitle>{t(($) => $.readOnly.title)}</AlertTitle>
            <AlertDescription>{readOnlyRefusal ? t(($) => $.readOnly.line, { because: becauseText(readOnlyRefusal) }) : t(($) => $.readOnly.badgeHint)}</AlertDescription>
            {readOnlyRefusal ? (
              <AlertActions>
                <CopyRequest refusal={readOnlyRefusal} />
              </AlertActions>
            ) : null}
          </Alert>
        </div>
      ) : null}
      <div role="toolbar" aria-label={t(($) => $.query.bar)} className="flex shrink-0 flex-wrap items-center gap-inline-md px-inset-lg pt-stack-md">
        {running ? (
          <>
            <Button appearance="primary" disabled>
              <Icon icon={Play} filled /> {t(($) => $.query.run)}
            </Button>
            <Button appearance="secondary" onClick={cancel} data-testid="db-cancel">
              <Icon icon={Stop} filled /> {t(($) => $.query.cancel)}
            </Button>
          </>
        ) : (
          <Tooltip>
            <TooltipTrigger render={<Button appearance="primary" disabled={!connId || text === ""} aria-keyshortcuts={ariaBindingOf("primary")} onClick={() => void runNow()} data-testid="db-run" />}>
              <Icon icon={Play} filled /> {shown?.risk === "Destructive" ? t(($) => $.query.runAsk) : t(($) => $.query.run)}
            </TooltipTrigger>
            <TooltipContent>
              {t(($) => $.query.runHint)} <TooltipShortcut>{bindingOf("primary")}</TooltipShortcut>
            </TooltipContent>
          </Tooltip>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button appearance="secondary" disabled={running || !connId || text === ""} data-testid="db-explain-menu" />}>
            {t(($) => $.query.explain)} <Icon icon={ChevronDown} size="xs" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onClick={() => void runNow(false)}>
              {t(($) => $.query.explain)} <DropdownMenuShortcut>{bindingOf("explain")}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void runNow(true)}>
              {t(($) => $.query.explainAnalyze)} <DropdownMenuShortcut>{bindingOf("explainAnalyze")}</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {shown ? (
          <span className="flex items-center gap-inline-sm" data-testid="db-risk" data-risk={shown.risk}>
            <Badge variant={RISK_TONE[shown.risk]} appearance="tint">
              {shown.risk === "Read" ? t(($) => $.risk.read) : shown.risk === "Write" ? t(($) => $.risk.write) : t(($) => $.risk.destructive)}
            </Badge>
            <span className="font-mono text-caption-1 text-fg-muted">{shown.kind === "unparseable" ? t(($) => $.risk.unparseable) : shown.kind}</span>
            <InfoHint label={t(($) => $.risk.about)}>{riskHint}</InfoHint>
          </span>
        ) : null}
        <span className="flex-1" />
        <Tooltip>
          <TooltipTrigger render={<span className="flex items-center gap-inline-xs text-body-1 text-fg-muted" />}>
            <Icon icon={CheckmarkCircle} size="xs" /> {t(($) => $.query.autocommit)}
          </TooltipTrigger>
          <TooltipContent>{t(($) => $.query.autocommitHint)}</TooltipContent>
        </Tooltip>
        <Separator orientation="vertical" className="h-control-sm" />
        <span className="flex items-center gap-inline-sm text-body-1 text-fg-muted">
          {t(($) => $.query.rowLimit)}
          <NumberInput aria-label={t(($) => $.query.rowLimit)} value={maxRows} min={1} onValueChange={keepLimit} placeholder={t(($) => $.form.none)} className="w-field" />
        </span>
      </div>
      <Resizable orientation="vertical" sizes={sizes} onSizesChange={setSizes} className="mt-stack-sm min-h-0 flex-1" aria-label={t(($) => $.query.split)}>
        <ResizablePanel minSize={15}>
          <div className="h-full min-h-0 px-inset-lg pb-stack-sm">
            <SqlEditor
              className="h-full"
              aria-label={t(($) => $.query.editor)}
              value={sql}
              onValueChange={setSql}
              markers={markers}
              placeholder={t(($) => $.query.placeholder)}
              onEditorReady={(instance, monaco) => {
                editor.current = { editor: instance, monaco };
                instance.onDidChangeCursorSelection((e) => {
                  const model = instance.getModel();
                  if (model) setSel([model.getOffsetAt(e.selection.getStartPosition()), model.getOffsetAt(e.selection.getEndPosition())]);
                });
              }}
            />
          </div>
        </ResizablePanel>
        <ResizableHandle withGrip aria-label={t(($) => $.query.resize)} />
        <ResizablePanel minSize={15}>
          <section aria-label={t(($) => $.result.label)} className="flex h-full min-h-0 flex-col border-t border-border-subtle">
            <ResultsPanel run={run} connection={profile.name} onExport={() => setExporting(true)} openIn={<OpenInMenu values={biValues} disabled={!lastRun} onSettings={openSettings && (() => openSettings("databases"))} />} onRetry={() => void runNow()} onShowError={showError} chart={chart} onChart={keepChart} onSql={(next) => {
              // A new tab with the statement written, never run.
              const n = nextQuery();
              openTab({ kind: "db.query", params: { n, sql: next }, title: queryTitle({ n }) });
            }} tileServer={tileServer} tableMap={tableMap} />
          </section>
        </ResizablePanel>
      </Resizable>
      <ConfirmDialog
        confirming={confirming}
        client={client}
        name={profile.name}
        server={`${host}:${port} · ${database}`}
        user={user}
        as={me ? nameOf(me) : null}
        typed={typed}
        onTyped={setTyped}
        onConfirmed={() => {
          const p = pending.current;
          setConfirming(null);
          if (p) void launch("destroy", p.input, p.at, p.kind, true);
        }}
        onAgain={() => {
          const p = pending.current;
          setConfirming(null);
          if (p) void launch("destroy", p.input, p.at, p.kind, false);
        }}
        onCancel={() => {
          setConfirming(null);
          pending.current = null;
        }}
      />
      <ExportDialog open={exporting} onOpenChange={setExporting} services={services} connId={connId} sql={lastRun?.text ?? (text || sql)} classified={lastRun ?? shown} ensureSession={ensureSession} />
    </div>
  );
}
