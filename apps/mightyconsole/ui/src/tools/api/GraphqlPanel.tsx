// A GraphQL request's document and its variables (DOC-41 §5.2; mockup api-protocols g-query, g-complete,
// g-docs, g-noschema, g-viewer): completion, hover and problems come from the stored schema, nothing is
// asked of the API while typing. The docs stand in the place of the variables while they are open.
import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CodeEditor, type CodeCompletion, type CodeDiagnostic, type CodeEditorProps } from "@/components/ui/code-editor";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { RelativeTime } from "@/components/ui/relative-time";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ToggleButton } from "@/components/ui/toggle-button";
import type { ApiGraphql } from "@/gen/api";
import { ArrowClockwise, ArrowUpload, BookOpen, LockClosed, Warning } from "@/lib/icons";
import { registerCodeLanguage } from "@/lib/monaco";
import { variableCompletion } from "./BodyPanel";
import { chosen, kept, type NeedsWrite } from "./graphql-operation";
import { readSchema, syncSchema, useGraphql } from "./graphql-schema";
import { GraphqlUpload } from "./GraphqlUpload";
import { useFromWord } from "./from-word";
import { useApiState } from "./state";
import { useVariableHover } from "./variable-hover";
import { type Given, typedVariable } from "./variables";

registerCodeLanguage("graphql", async () => void (await import("monaco-editor/languages/definitions/graphql/register")));
const GraphqlDocs = lazy(() => import("./GraphqlDocs"));
const GraphqlBuilder = lazy(() => import("./GraphqlBuilder"));

/** A place of the document to show: an error of the answer, or a line that no longer fits. */
export interface GraphqlSpot {
  path?: readonly (string | number)[];
  line?: number;
  column?: number;
}

export interface GraphqlPanelProps {
  client: MightyClient;
  connId: string;
  given: ApiGraphql;
  onChange(given: ApiGraphql): void;
  /** An environment has a GraphQL address, so the API can be asked for its schema. */
  asked: boolean;
  /** The API's editors may upload a schema. */
  mayUpload: boolean;
  /** Why this person cannot send it: the reason stands under the editor. */
  refused: NeedsWrite | null;
  /** The operation opens a WebSocket: it may take parameters when it does. */
  socket: boolean;
  variables: readonly Given[];
  vaults: readonly string[];
  spot: GraphqlSpot | null;
  onSpot(): void;
}

type Editor = Parameters<NonNullable<CodeEditorProps["onEditorReady"]>>[0];

/** Inside a Suspense: calls `then` once what stands beside it is loaded and drawn. */
function Loaded({ then }: { then(): void }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  useEffect(then, []);
  return null;
}

export function GraphqlPanel({ client, connId, given, onChange, asked, mayUpload, refused, socket, variables, vaults, spot, onSpot }: GraphqlPanelProps) {
  const { t } = useTranslation("api");
  const { module } = useGraphql();
  const { versions, schema, syncing, error } = useApiState(connId).graphql;
  // What stands beside the document.
  const [side, setSide] = useState<"variables" | "builder">("variables");
  const [docs, setDocs] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  /** Where the two stand one below the other, what was opened comes into view. */
  const intoView = () => {
    if (pane.current && sheet.current && pane.current.offsetTop > sheet.current.offsetTop) pane.current.scrollIntoView?.({ block: "start" });
  };
  const [uploading, setUploading] = useState(false);
  const [wrong, setWrong] = useState<CodeDiagnostic[]>([]);
  const editor = useRef<Editor | null>(null);
  const [ready, setReady] = useState(false);
  const current = versions?.current;
  useEffect(() => {
    void readSchema(client, connId);
  }, [client, connId, current]);

  const built = schema?.built ?? null;
  const text = useDeferredValue(given.query);
  const read = useMemo(() => module?.read(text) ?? null, [module, text]);
  const problems = useMemo(() => module?.problems(text, built) ?? [], [module, text, built]);
  const first = problems.find((p) => p.severity === "error");
  // Large with a large schema, so made only when a definition changes; one that cannot be read is as it was.
  const written = useMemo(() => module?.variableDefinitions(text) ?? null, [module, text]);
  const definitions = useRef("");
  if (written !== null) definitions.current = written;
  const defined = definitions.current;
  const variablesSchema = useMemo(() => {
    try {
      return (built && module?.variablesSchema(defined ? `query (${defined}) { __typename }` : "{ __typename }", built)) || undefined;
    } catch {
      return undefined;
    }
  }, [module, defined, built]);
  // The operations while the text cannot be read are those from before: the picker stays.
  const last = useRef(read?.operations ?? null);
  if (read?.operations) last.current = read.operations;
  const names = (last.current ?? []).flatMap((o) => (o.name === null ? [] : [o.name]));
  // The chosen operation, when the document has it: an import may name another.
  const named = given.operationName && (last.current === null || names.includes(given.operationName)) ? given.operationName : null;
  const setQuery = (query: string) => {
    const next = module?.read(query).operations ?? null;
    onChange({ ...given, query, operationName: kept(last.current, next, given.operationName) });
  };

  const from = useFromWord();
  const latest = useRef({ from, module, built });
  latest.current = { from, module, built };
  const ours = useMemo(() => variableCompletion(variables, (g) => [g.value, latest.current.from(g)].filter(Boolean).join(" · "), vaults), [variables, vaults]);
  const completion = useMemo<CodeCompletion>(
    () => ({
      triggerCharacters: ["{", "$", "@", "(", ":"],
      provide: (at) => {
        const { module, built } = latest.current;
        if (typedVariable(at.text, at.offset)) return ours.provide(at);
        return module && built ? module.complete(at.text, at.line, at.column, built) : [];
      },
    }),
    [ours],
  );
  const hoverName = useVariableHover(variables);
  const hoverValue = useVariableHover(variables);
  const hoverPayload = useVariableHover(variables);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const onReady = useCallback<NonNullable<CodeEditorProps["onEditorReady"]>>(
    (of, monaco) => {
      hoverName(of, monaco);
      stop.current?.();
      editor.current = of;
      // Beside the docs or the builder it is narrow: a long line goes on below, not out of sight.
      of.updateOptions({ wordWrap: "on" });
      setReady(true);
      const model = of.getModel();
      const provider = monaco.languages.registerHoverProvider("graphql", {
        provideHover(target, position) {
          const { module, built } = latest.current;
          if (!module || !built || !model || target.uri.toString() !== model.uri.toString()) return null;
          const found = module.hoverAt(target.getValue(), position.lineNumber, position.column, built);
          if (found === "") return null;
          // The API's words as text: a fence longer than any in them.
          const fence = "`".repeat(Math.max(2, ...[...found.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
          return { contents: [{ value: `${fence}text\n${found}\n${fence}`, isTrusted: false, supportHtml: false }] };
        },
      });
      stop.current = () => provider.dispose();
    },
    [hoverName],
  );
  useEffect(() => {
    if (!spot || !ready || !module) return;
    const at = (spot.path?.length ? module.placeOfPath(given.query, chosen(module.read(given.query), given.operationName)?.name ?? null, spot.path) : null) ?? (spot.line ? { line: spot.line, column: spot.column ?? 1 } : null);
    const position = { lineNumber: at?.line ?? 1, column: at?.column ?? 1 };
    sheet.current?.scrollIntoView?.({ block: "start" });
    editor.current?.setPosition(position);
    editor.current?.revealPositionInCenter(position);
    editor.current?.focus();
    onSpot();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each place asked for
  }, [spot, ready, module]);

  // An uploaded copy stays until an editor takes it from an environment again (the schema's page).
  const mayAsk = asked && !(current !== undefined && versions?.environment === undefined);
  const failed = versions?.lastAttempt?.outcome === "failed" ? (versions.lastAttempt.error ?? "") : null;
  const why = error?.title ?? failed;
  const now = versions?.versions.find((v) => v.version === current);
  const shows = !built ? "variables" : docs ? "docs" : side;
  const line = (at: number, message: string) => t(($) => $.graphql.line, { line: at, message });

  return (
    <div className="flex flex-col gap-stack-sm">
      <div className="flex flex-wrap items-center gap-inline-md">
        {built ? (
          <ToggleGroup aria-label={t(($) => $.graphql.view)} size="small" value={[side === "builder" ? "builder" : "text"]} onValueChange={(v) => (setDocs(false), v[0] && setSide(v[0] === "builder" ? "builder" : "variables"))}>
            <ToggleGroupItem value="text">{t(($) => $.graphql.text)}</ToggleGroupItem>
            <ToggleGroupItem value="builder">{t(($) => $.graphql.builder)}</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        {names.length > 0 ? (
          <Select size="small" className="w-auto max-w-panel-sm" aria-label={t(($) => $.graphql.operation)} placeholder={t(($) => $.graphql.choose)} items={names.map((n) => ({ value: n, label: n }))} value={(named ?? (names.length === 1 && last.current?.length === 1 && !given.operationName ? names[0] : null)) ?? null} onValueChange={(name) => onChange({ ...given, operationName: last.current?.length === 1 ? null : String(name) })}>
            {names.map((n) => (
              <SelectItem key={n} value={n}>
                {n}
              </SelectItem>
            ))}
          </Select>
        ) : null}
        <span className="flex-1" />
        <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted" data-testid="schema-state">
          {why ? (
            <span title={`${t(($) => $.graphql.syncFailed)} ${why}`}>
              <Icon icon={Warning} size="sm" tone="warning" label={`${t(($) => $.graphql.syncFailed)} ${why}`} />
            </span>
          ) : null}
          {syncing ? t(($) => $.graphql.syncing) : now ? <span>{t(($) => $.graphql.version, { version: now.version })} · <RelativeTime date={now.fetchedAt} /></span> : versions ? t(($) => $.graphql.noSchema) : null}
          {mayAsk && (now || !why) ? (
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.graphql.sync)} disabled={syncing} onClick={() => void syncSchema(client, connId)}>
              <Icon icon={ArrowClockwise} />
            </IconButton>
          ) : null}
        </span>
        {built ? (
          <ToggleButton size="small" appearance="subtle" pressed={docs} onPressedChange={setDocs}>
            <Icon icon={BookOpen} /> {t(($) => $.graphql.docs)}
          </ToggleButton>
        ) : null}
      </div>
      {refused ? (
        <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted" data-testid="needs-write">
          <Icon icon={LockClosed} size="sm" /> {t(($) => $.graphql.needs[refused])}
        </p>
      ) : null}
      <div className="flex flex-wrap items-stretch gap-inline-lg gap-y-stack-md">
        <div ref={sheet} className={`flex min-w-0 basis-panel-sm flex-col gap-stack-xs ${shows === "variables" ? "grow-3" : "grow"}`}>
          {/* Above the editor: below it the pane would have to be scrolled to read it. */}
          {first ? (
            <p className="text-caption-1 wrap-anywhere text-danger-fg" data-testid="document-problem">
              {line(first.line, first.message)}
            </p>
          ) : (
            <span className="text-caption-1 text-fg-muted">
              {t(($) => $.graphql.document)}
            </span>
          )}
          <CodeEditor aria-label={t(($) => $.graphql.document)} language="graphql" value={given.query} onValueChange={setQuery} className="min-h-panel-xs flex-1" completion={completion} markers={problems} onEditorReady={onReady} />
        </div>
        <div ref={pane} className="flex min-w-0 grow basis-panel-xs flex-col gap-stack-xs">
          {built && shows !== "variables" ? (
            <Suspense fallback={<span className="text-caption-1 text-fg-muted">{t(($) => $.spec.loading)}</span>}>
              {docs ? <GraphqlDocs schema={built} /> : null}
              <Loaded key={shows} then={intoView} />
              {/* Behind the docs it keeps what was opened in it. */}
              {side === "builder" ? (
                <div className={docs ? "hidden" : "contents"}>
                  <GraphqlBuilder schema={built} text={given.query} operation={named} several={(last.current?.length ?? 0) > 1 && named === null} onText={setQuery} />
                </div>
              ) : null}
            </Suspense>
          ) : (
            <>
              <span className="text-caption-1 text-fg-muted">
                {t(($) => $.graphql.variables)}
              </span>
              <CodeEditor aria-label={t(($) => $.graphql.variables)} language="json" value={given.variables} onValueChange={(values) => onChange({ ...given, variables: values })} className="min-h-panel-xs flex-1" completion={ours} onEditorReady={hoverValue} jsonSchema={variablesSchema} onDiagnosticsChange={setWrong} />
              {given.variables.trim() !== "" && wrong[0] ? (
                <p className="text-caption-1 wrap-anywhere text-warning-fg" data-testid="variables-problem">
                  {line(wrong[0].line, wrong[0].message)}
                </p>
              ) : null}
              {socket ? (
                <>
                  <span className="text-caption-1 text-fg-muted">
                    {t(($) => $.graphql.initPayload)}
                  </span>
                  <CodeEditor aria-label={t(($) => $.graphql.initPayload)} language="json" value={given.initPayload ?? ""} onValueChange={(payload) => onChange({ ...given, initPayload: payload || null })} completion={ours} onEditorReady={hoverPayload} />
                  <span className="text-caption-1 text-fg-muted">{t(($) => $.graphql.initPayloadLine)}</span>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
      {/* Below the editor, which it would push out of sight; the line above says that there is none. */}
      {versions && current === undefined && !syncing ? (
        <Alert intent={why ? "warning" : "info"} data-testid="no-schema">
          <AlertTitle>{why ? t(($) => $.graphql.noSchemaTitle) : t(($) => $.graphql.noSchema)}</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            {why ? <span className="block">{why}</span> : null}
            <span className="block">{t(($) => $.graphql.noSchemaLine)}</span>
            {why && !mayUpload ? <span className="block">{t(($) => $.graphql.editorsUpload)}</span> : null}
          </AlertDescription>
          {(asked && why) || mayUpload ? (
            <AlertActions>
              {asked && why ? (
                <Button size="small" appearance="secondary" onClick={() => void syncSchema(client, connId)}>
                  <Icon icon={ArrowClockwise} /> {t(($) => $.graphql.sync)}
                </Button>
              ) : null}
              {mayUpload ? (
                <Button size="small" appearance="secondary" onClick={() => setUploading(true)}>
                  <Icon icon={ArrowUpload} /> {t(($) => $.graphql.upload)}
                </Button>
              ) : null}
            </AlertActions>
          ) : null}
        </Alert>
      ) : null}
      {uploading ? <GraphqlUpload client={client} connId={connId} onClose={() => setUploading(false)} /> : null}
    </div>
  );
}
