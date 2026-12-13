// The Value tab's JSON view with a Query bar (Mightyconsole spec §5.6, TSK-113). The JSON view's
// toolbar has a Query button (its slot for a tool's actions) that opens a bar above the value: a
// one-line jq editor with the value's own fields and jq's builtins as suggestions, Run (Enter or
// Mod+Enter) and Cancel, Snippets for the common questions, the profile's recent programs, and
// Profile for an array of objects. The program runs on the server (`messaging.query`, §5.4.1);
// the results replace the value in the same view until Show value.
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { JsonView } from "@/app/json-view";
import { Button } from "@/components/ui/button";
import { CodeEditor, type CodeMarker } from "@/components/ui/code-editor";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToolbarButton } from "@/components/ui/toolbar";
import type { QueryOutput } from "@/gen/api";
import { ChevronDown, Code, Dismiss, History, Play, Stop, Table as TableIcon } from "@/lib/icons";
import type { MonacoEditor } from "@/lib/monaco";
import { type ProfileResult, type SnippetId, type ValueQuery, canProfile, placeholderRanges, profileProgram, recordsOf, snippetsFor, valueCompletion } from "./query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { type Format, useFormat } from "@/i18n/format";

export interface ValueExplorerProps {
  /** The value's JSON text, as shown. */
  text: string;
  /** The view's accessible name ("Value"). */
  label: string;
  query: ValueQuery;
  /** The JSON view's settings key. */
  modeKey: string;
  className?: string;
  /** A tool's own toolbar items for the value under the active row (the API client's Use as variable); the row's JSON Pointer and value, or null before one is active. */
  valueActions?: ((active: { pointer: string; value: unknown } | null) => ReactNode) | undefined;
}

type Shown = { kind: "value" } | { kind: "results"; out: QueryOutput; jq: string } | { kind: "profile"; result: ProfileResult; out: QueryOutput; path: string };

interface QueryError {
  message: string;
  line?: number;
  column?: number;
}

/** What went wrong, from an Ambidex error's ToolError details. */
function queryError(e: unknown): QueryError {
  const err = e as { message?: string; details?: { message?: string; position?: { line?: number; column?: number } } } | null;
  const message = err?.details?.message ?? err?.message ?? String(e);
  const p = err?.details?.position;
  return { message, ...(p?.line ? { line: p.line } : {}), ...(p?.column ? { column: p.column } : {}) };
}

/** "3 results · 1.2 KiB · 14 ms on the server", with why a run returned early. */
export function resultLine(t: TFunction<"messaging">, fmt: Format, out: QueryOutput): string {
  const values = { count: out.count, bytes: fmt.bytes(out.bytes), ms: String(out.ms) };
  if (out.stopped === "output") return t(($) => $.explorer.results.output, values);
  if (out.stopped === "deadline") return t(($) => $.explorer.results.deadline, values);
  return t(($) => $.explorer.results.done, values);
}

/** "Profile of .orders: 120 objects, 6 fields · 3 ms on the server". */
function profileLine(t: TFunction<"messaging">, fmt: Format, result: ProfileResult, path: string, ms: number): string {
  const values = {
    target: path === "." ? t(($) => $.explorer.profile.theArray) : path,
    objects: t(($) => $.explorer.profile.objects, { count: result.objects }),
    others: t(($) => $.explorer.profile.others, { count: result.others ?? 0 }),
    fields: t(($) => $.explorer.profile.fields, { count: result.fields.length }),
    more: fmt.count(result.more ?? 0),
    ms: String(ms),
  };
  if (result.others && result.more) return t(($) => $.explorer.profile.summaryOthersMore, values);
  if (result.others) return t(($) => $.explorer.profile.summaryOthers, values);
  if (result.more) return t(($) => $.explorer.profile.summaryMore, values);
  return t(($) => $.explorer.profile.summary, values);
}

/** A snippet's name and what it answers. */
function snippetText(t: TFunction<"messaging">, id: SnippetId): { label: string; description: string } {
  switch (id) {
    case "find":
      return { label: t(($) => $.snippet.find.label), description: t(($) => $.snippet.find.description) };
    case "paths":
      return { label: t(($) => $.snippet.paths.label), description: t(($) => $.snippet.paths.description) };
    case "key":
      return { label: t(($) => $.snippet.key.label), description: t(($) => $.snippet.key.description) };
    case "count":
      return { label: t(($) => $.snippet.count.label), description: t(($) => $.snippet.count.description) };
    case "distinct":
      return { label: t(($) => $.snippet.distinct.label), description: t(($) => $.snippet.distinct.description) };
    case "group":
      return { label: t(($) => $.snippet.group.label), description: t(($) => $.snippet.group.description) };
    case "top":
      return { label: t(($) => $.snippet.top.label), description: t(($) => $.snippet.top.description) };
    case "stats":
      return { label: t(($) => $.snippet.stats.label), description: t(($) => $.snippet.stats.description) };
  }
}

export function ValueExplorer({ text, label, query, modeKey, className, valueActions }: ValueExplorerProps) {
  const { t } = useTranslation("messaging");
  const fmt = useFormat();
  const value = useMemo(() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }, [text]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<{ pointer: string; value: unknown } | null>(null);
  const [jq, setJq] = useState("");
  const [running, setRunning] = useState<AbortController | null>(null);
  const [error, setError] = useState<QueryError | null>(null);
  const [shown, setShown] = useState<Shown>({ kind: "value" });
  const editor = useRef<MonacoEditor | null>(null);
  const pendingSelect = useRef<[number, number][] | null>(null);
  const labelId = useId();
  const completion = useMemo(() => valueCompletion(value), [value]);
  const snippets = useMemo(() => snippetsFor(value), [value]);
  const records = useMemo(() => recordsOf(value), [value]);

  // A new message: back to its value, and stop what still runs for the old one.
  useEffect(() => {
    setShown({ kind: "value" });
    setError(null);
  }, [text]);
  useEffect(() => () => running?.abort(), [running]);

  // A snippet selects its placeholder once the editor shows its text.
  useEffect(() => {
    const ranges = pendingSelect.current;
    const ed = editor.current;
    if (!ranges || !ed) return;
    pendingSelect.current = null;
    const model = ed.getModel();
    if (!model) return;
    const toRange = ([a, b]: [number, number]) => {
      const s = model.getPositionAt(a);
      const e = model.getPositionAt(b);
      return { startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: e.lineNumber, endColumn: e.column };
    };
    const selections = ranges.map((r) => {
      const range = toRange(r);
      return { selectionStartLineNumber: range.startLineNumber, selectionStartColumn: range.startColumn, positionLineNumber: range.endLineNumber, positionColumn: range.endColumn };
    });
    const multi = (ed as { setSelections?: (s: typeof selections) => void }).setSelections;
    if (multi && selections.length > 1) multi.call(ed, selections);
    else if (ranges[0]) ed.setSelection(toRange(ranges[0]));
    ed.focus();
  }, [jq]);

  const runProgram = async (program: string, then: (out: QueryOutput) => void) => {
    running?.abort();
    const controller = new AbortController();
    setRunning(controller);
    setError(null);
    try {
      const out = await query.run(text, program, controller.signal);
      if (!controller.signal.aborted) then(out);
    } catch (e) {
      if (!controller.signal.aborted) setError(queryError(e));
    } finally {
      setRunning((r) => (r === controller ? null : r));
    }
  };

  const run = () => {
    const program = jq.trim();
    if (program === "") return;
    void runProgram(program, (out) => {
      setShown({ kind: "results", out, jq: program });
      query.remember(program);
    });
  };

  const profile = () => {
    if (!records) return;
    void runProgram(profileProgram(records.path), (out) => {
      const result = out.results[0] as ProfileResult | undefined;
      if (result && Array.isArray(result.fields)) setShown({ kind: "profile", result, out, path: records.path });
      else setError({ message: t(($) => $.explorer.profile.noTable) });
    });
  };

  const cancel = () => {
    running?.abort();
    setRunning(null);
  };

  const insert = (code: string, select: string) => {
    pendingSelect.current = placeholderRanges(code, select);
    setJq(code);
    setError(null);
  };

  const markers: CodeMarker[] = error?.line && error.column ? [{ line: error.line, column: error.column, message: error.message, severity: "error" }] : [];
  const results = shown.kind === "results" ? (shown.out.results.length === 1 ? shown.out.results[0] : shown.out.results) : undefined;

  const queryButton = (
    <ToolbarButton data-testid="value-query" aria-pressed={open} aria-expanded={open} onClick={() => setOpen((o) => !o)} title={t(($) => $.explorer.queryTitle)}>
      <Icon icon={Code} /> {t(($) => $.explorer.query)}
    </ToolbarButton>
  );

  return (
    <div data-slot="value-explorer" className={`flex min-h-0 flex-col ${className ?? ""}`}>
      {open ? (
        <form
          data-slot="query-bar"
          aria-label={t(($) => $.explorer.query)}
          className="flex flex-wrap items-start gap-inline-sm border-b border-border-subtle px-inset-sm py-inset-xs"
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <Field invalid={error !== null} className="min-w-panel-sm flex-1">
            <FieldLabel id={labelId} className="sr-only">
              {t(($) => $.explorer.program)}
            </FieldLabel>
            <CodeEditor
              singleLine
              size="small"
              language="jq"
              aria-labelledby={labelId}
              value={jq}
              onValueChange={(v) => {
                setJq(v);
                if (error) setError(null);
              }}
              onSubmit={run}
              completion={completion}
              markers={markers}
              invalid={error !== null}
              placeholder={records ? `${records.path === "." ? "" : records.path}[] | select(.${records.fields[0] ?? "id"} == 1)` : ".. | numbers"}
              onEditorReady={(ed) => {
                editor.current = ed;
              }}
            />
            {error ? (
              <FieldError match>{error.line ? t(($) => $.filter.errorAt, { message: error.message, line: error.line, column: error.column ?? 1 }) : error.message}</FieldError>
            ) : null}
          </Field>
          <div className="flex items-center gap-inline-sm">
            {running ? (
              <Button type="button" size="small" appearance="secondary" onClick={cancel}>
                <Icon icon={Stop} /> {t(($) => $.action.cancel, { ns: "common" })}
              </Button>
            ) : (
              <Button type="submit" size="small" appearance="primary" disabled={jq.trim() === ""} title={t(($) => $.explorer.runTitle)}>
                <Icon icon={Play} /> {t(($) => $.action.run, { ns: "common" })}
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" size="small" appearance="subtle" />}>
                {t(($) => $.explorer.snippets)} <Icon icon={ChevronDown} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {snippets.map((s) => {
                  const words = snippetText(t, s.id);
                  return (
                    <DropdownMenuItem key={s.id} onClick={() => insert(s.code, s.select)} title={words.description}>
                      {words.label}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" size="small" appearance="subtle" disabled={query.recent.length === 0} />}>
                <Icon icon={History} /> {t(($) => $.explorer.recent)}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {query.recent.map((q) => (
                  <DropdownMenuItem key={q} onClick={() => insert(q, "")}>
                    <code className="max-w-panel-md truncate font-mono text-code">{q}</code>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {canProfile(value) ? (
              <Button type="button" size="small" appearance="subtle" onClick={profile} disabled={running !== null} title={t(($) => $.explorer.profileTitle)}>
                <Icon icon={TableIcon} /> {t(($) => $.explorer.profileButton)}
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      {shown.kind !== "value" ? (
        <div className="flex items-center gap-inline-sm px-inset-sm py-inset-xs text-caption-1 text-fg-muted">
          <p role="status" className="min-w-0 flex-1">
            {shown.kind === "profile" ? profileLine(t, fmt, shown.result, shown.path, shown.out.ms) : resultLine(t, fmt, shown.out)}
          </p>
          <Button size="small" appearance="subtle" onClick={() => setShown({ kind: "value" })}>
            <Icon icon={Dismiss} /> {t(($) => $.explorer.showValue)}
          </Button>
        </div>
      ) : null}
      {shown.kind === "profile" ? (
        <ProfileTable result={shown.result} />
      ) : shown.kind === "results" ? (
        <JsonView key={`results:${shown.jq}`} modeKey={modeKey} aria-label={t(($) => $.explorer.resultsLabel, { label })} value={results} defaultExpandDepth={2} className="min-h-0 flex-1" actions={queryButton} />
      ) : (
        <JsonView
          modeKey={modeKey}
          aria-label={label}
          text={text}
          defaultExpandDepth={2}
          className="min-h-0 flex-1"
          onActiveChange={(pointer, value) => setActive({ pointer, value })}
          actions={
            <>
              {queryButton}
              {valueActions?.(active)}
            </>
          }
        />
      )}
    </div>
  );
}

/** One row per field: types (with counts when mixed), present, nulls, distinct, and number ranges. */
function ProfileTable({ result }: { result: ProfileResult }) {
  const { t } = useTranslation("messaging");
  const format = useFormat();
  const fmt = (n: number) => (Number.isInteger(n) ? format.count(n) : format.number(n, { maximumFractionDigits: 4 }));
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <Table size="small" aria-label={t(($) => $.explorer.table.label)}>
        <TableHeader>
          <TableRow>
            <TableHead>{t(($) => $.explorer.table.field)}</TableHead>
            <TableHead>{t(($) => $.explorer.table.types)}</TableHead>
            <TableHead align="end">{t(($) => $.explorer.table.present)}</TableHead>
            <TableHead align="end">{t(($) => $.explorer.table.nulls)}</TableHead>
            <TableHead align="end">{t(($) => $.explorer.table.distinct)}</TableHead>
            <TableHead align="end">{t(($) => $.explorer.table.min)}</TableHead>
            <TableHead align="end">{t(($) => $.explorer.table.max)}</TableHead>
            <TableHead align="end">{t(($) => $.explorer.table.average)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {result.fields.map((f) => (
            <TableRow key={f.field}>
              <TableCell className="font-mono text-code">{f.field}</TableCell>
              <TableCell>{f.types.length === 1 ? f.types[0]!.type : format.list(f.types.map((x) => `${x.type} ${format.count(x.count)}`), "unit")}</TableCell>
              <TableCell align="end">{f.present < result.objects ? t(($) => $.explorer.table.presentOf, { present: format.count(f.present), objects: format.count(result.objects) }) : format.count(f.present)}</TableCell>
              <TableCell align="end">{format.count(f.nulls)}</TableCell>
              <TableCell align="end">{format.count(f.distinct)}</TableCell>
              <TableCell align="end">{f.numbers ? fmt(f.numbers.min) : ""}</TableCell>
              <TableCell align="end">{f.numbers ? fmt(f.numbers.max) : ""}</TableCell>
              <TableCell align="end">{f.numbers ? fmt(f.numbers.average) : ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
