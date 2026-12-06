// `k8s.apply { context, namespace? }` (DOC-21 §8.3, mockups a-error, a-result): Monaco (YAML) with
// any number of documents, parsed in the browser; a document that does not parse is marked and
// nothing is sent. Documents without a namespace go to the Select's namespace (the tree's, by
// default), unless discovery says their kind is cluster-wide (Open question 85). Dry run, then
// Apply, which stays off until a dry run has run on the current text and options. A result per
// document: created, configured, unchanged or its refusal; a field-manager conflict names the
// managers, and Force (then a dry run again) takes their fields over.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { AccessPage, useGateFor } from "@/app/access-ui";
import { describeToolError } from "@/app/messages";
import { Page, PageHeader } from "@/app/page";
import { DisconnectedState, ErrorState } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeEditor, type CodeMarker } from "@/components/ui/code-editor";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApplyAction, ApplyResult } from "@/gen/api";
import { Add, Checkmark, CheckmarkCircle, ErrorCircle, Play } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { chosenNamespace, discoveredOf, useContextConn } from "./contexts";
import { namespaceOf } from "./profile";
import { documentName, parseDocuments, withNamespace } from "./yaml";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The largest file Load file… reads (the server takes 100 documents a call). */
export const MAX_APPLY_FILE = 1024 * 1024;

/** An apply's action in words. */
export function actionWord(t: TFunction<"k8s">, action: ApplyAction): string {
  switch (action) {
    case "created":
      return t(($) => $.apply.created);
    case "configured":
      return t(($) => $.apply.configured);
    case "unchanged":
      return t(($) => $.apply.unchanged);
    default:
      return t(($) => $.apply.failed);
  }
}

export function ApplyTab({ tab, profile, connId: profileConn, client, note, useTabActions }: TabProps) {
  const { t } = useTranslation("k8s");
  const context = text(tab.params["context"]);
  const conn = useContextConn(client, profile.id, profileConn, context);
  const connId = conn.connId;
  const fallback = typeof tab.params["namespace"] === "string" ? (tab.params["namespace"] as string) : profileConn !== null ? (chosenNamespace(profileConn, context) ?? null) : null;
  const [namespace, setNamespace] = useState<string>(fallback || namespaceOf(profile.fields, context, conn.namespace ?? "default"));
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState<"dry" | "apply" | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  /** The last call's results, and what they were made from (Apply is on only for a dry run of exactly this). */
  const [last, setLast] = useState<{ key: string; dryRun: boolean; results: ApplyResult[]; at: Date } | null>(null);
  const refusal = useGateFor("k8s.resources.apply", t(($) => $.apply.what), profile, { context });

  useEffect(() => {
    if (connId === null) return;
    client.k8s.resources.list({ connId, gvr: { group: "", version: "v1", resource: "namespaces" }, namespace: null, labelSelector: null, fieldSelector: null, limit: null, continue: null }).then(
      (out) => setNamespaces(out.rows.map((r) => r.name)),
      () => setNamespaces([]),
    );
  }, [client, connId]);

  const parsed = parseDocuments(source);
  const markers: CodeMarker[] = parsed.problems.map((p) => ({ line: p.line, column: p.column, message: p.message, severity: "error" }));
  const key = JSON.stringify([source, namespace, force]);
  const canDryRun = connId !== null && parsed.problems.length === 0 && parsed.documents.length > 0 && busy === null;
  const canApply = canDryRun && last !== null && last.dryRun && last.key === key;

  const run = async (dryRun: boolean) => {
    if (connId === null || !canDryRun) return;
    const resources = profileConn !== null ? discoveredOf(profileConn, context) : [];
    const documents = parsed.documents.map((d) => withNamespace(d, namespace, resources));
    setBusy(dryRun ? "dry" : "apply");
    setError(null);
    try {
      const out = await client.k8s.resources.apply({ connId, documents, dryRun, force });
      setLast({ key, dryRun, results: out.results, at: new Date() });
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(null);
    }
  };
  useTabActions({ primary: () => void run(!canApply) });

  if (profileConn === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (conn.error) return <div className="p-inset-lg"><ErrorState error={note(conn.error)} /></div>;
  if (refusal) return <AccessPage refusal={refusal} title={t(($) => $.apply.mayNot)} />;

  const conflicts = last?.results.some((r) => r.conflicts.length > 0) ?? false;
  const done = last?.results.filter((r) => r.action !== "failed").length ?? 0;
  const nsOptions = [...new Set([namespace, ...namespaces])].filter(Boolean).sort();
  const firstProblem = parsed.problems[0];

  return (
    <Page>
      <PageHeader title={t(($) => $.apply.title)} subtitle={[profile.name, context, t(($) => $.apply.fieldManager), t(($) => $.apply.documents, { count: parsed.documents.length })].join(" · ")} />
      <div className="mt-stack-md flex flex-wrap items-center gap-inline-sm px-inset-lg pb-stack-sm" role="toolbar" aria-label={t(($) => $.apply.options)}>
        <span className="text-body-1 text-fg-muted">{t(($) => $.apply.namespaceFor)}</span>
        <Select<string> aria-label={t(($) => $.apply.namespaceFor)} className="w-auto min-w-panel-xs max-w-panel-sm" items={nsOptions.map((n) => ({ value: n, label: n }))} value={namespace} onValueChange={(v) => v && setNamespace(v)}>
          {nsOptions.map((n) => (
            <SelectItem key={n} value={n}>
              {n}
            </SelectItem>
          ))}
        </Select>
        <FileInput
          aria-label={t(($) => $.apply.load)}
          accept=".yaml,.yml,.json"
          chooseLabel={t(($) => $.apply.load)}
          emptyLabel={t(($) => $.apply.loadEmpty)}
          onFilesChange={(files) => {
            const file = files?.[0];
            if (!file) return;
            if (file.size > MAX_APPLY_FILE) {
              setError({ title: t(($) => $.apply.tooBig, { kib: MAX_APPLY_FILE / 1024 }) });
              return;
            }
            void file.text().then(setSource);
          }}
        />
        {conflicts || force ? (
          <label className="flex items-center gap-inline-sm text-body-1 text-fg">
            <Checkbox checked={force} onCheckedChange={(c) => setForce(c === true)} /> {t(($) => $.apply.force)}
          </label>
        ) : null}
        <span className="flex-1" />
        <Button appearance="secondary" onClick={() => void run(true)} loading={busy === "dry"} disabled={!canDryRun}>
          <Icon icon={Play} /> {t(($) => $.yaml.dryRunShort)}
        </Button>
        <Button appearance="primary" onClick={() => void run(false)} loading={busy === "apply"} disabled={!canApply}>
          <Icon icon={Checkmark} /> {t(($) => $.yaml.apply)}
        </Button>
      </div>
      {firstProblem ? (
        <div className="px-inset-lg pb-stack-sm">
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.apply.problem, { line: firstProblem.line, message: firstProblem.message })}</AlertTitle>
            <AlertDescription>{t(($) => $.apply.problemLine)}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {error ? (
        <div className="px-inset-lg pb-stack-sm">
          <ErrorState error={error} />
        </div>
      ) : null}
      <CodeEditor
        aria-label={t(($) => $.apply.editor)}
        variant="ghost"
        language="yaml"
        value={source}
        onValueChange={setSource}
        markers={markers}
        placeholder={t(($) => $.apply.placeholder)}
        lineNumbers
        className="min-h-panel-sm flex-1 border-t border-border-subtle"
      />
      {last ? (
        <section aria-label={t(($) => $.apply.results)} className="flex max-h-panel-sm flex-col overflow-auto border-t border-border-subtle">
          <p className="px-inset-lg py-stack-xs text-body-1-strong">
            {last.dryRun ? t(($) => $.apply.dryRunAt, { time: last.at.toLocaleTimeString(), done, count: last.results.length }) : t(($) => $.apply.appliedAt, { time: last.at.toLocaleTimeString(), done, count: last.results.length })}
          </p>
          <ul className="flex flex-col">
            {last.results.map((r) => {
              const failed = r.action === "failed";
              return (
                <li key={r.index} className="flex flex-wrap items-baseline gap-inline-sm border-t border-border-subtle px-inset-lg py-stack-xs">
                  <Icon icon={failed ? ErrorCircle : r.action === "created" ? Add : CheckmarkCircle} className={failed ? "text-danger-fg" : r.action === "unchanged" ? "text-fg-muted" : "text-success-fg"} />
                  <span className="font-mono">{documentName(r.gvk?.kind, r.namespace, r.name || t(($) => $.apply.unnamed, { index: r.index + 1 }))}</span>
                  <span className={failed ? "text-danger-fg" : "text-fg-muted"}>{actionWord(t, r.action)}</span>
                  {failed && r.error ? <span className="min-w-0 flex-1 text-fg">{describeToolError(r.error).title}</span> : null}
                  {r.conflicts.map((c) => (
                    <span key={`${c.manager}${c.field}`} className="w-full ps-inline-xl text-fg-muted">
                      {t(($) => $.yaml.conflictLine, { manager: c.manager, field: c.field })}
                    </span>
                  ))}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </Page>
  );
}
