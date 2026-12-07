// An object's YAML view (DOC-21 §8.3, mockups o-yaml, y-edit, y-diff, y-conflict): the live object
// in Monaco, read only, without managedFields unless the switch shows them. Edit makes a copy
// writable (without status and the server's bookkeeping; `resourceVersion` stays, so an object
// changed meanwhile is refused as a conflict, Open question 74). "Dry run and review…" sends a
// server-side apply with `dryRun`: its result against the live object in Monaco's diff editor,
// without what every apply changes (Open question 73), then Apply. A field-manager conflict names
// the managers and offers Force, which takes their fields over; Apply stays off until a choice is
// made. A Secret's values never reach the browser, so a Secret is not edited here.
import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated } from "@/app/access-ui";
import type { Refusal } from "@/app/access";
import type { MightyClient } from "@/app/client";
import { describeToolError } from "@/app/messages";
import { CopyButton, NoticeContext } from "@/app/page";
import { ErrorState } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeEditor, type CodeMarker } from "@/components/ui/code-editor";
import { Icon } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import type { ApplyResult, Gvr } from "@/gen/api";
import { Checkmark, Edit, Play } from "@/lib/icons";
import type { DescribedError } from "../types";
import { actionWord } from "./ApplyTab";
import { comparable, editable, parseDocuments, toYaml } from "./yaml";

type Obj = Record<string, unknown>;
const record = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const versionOf = (o: Obj | null) => String(record(o?.["metadata"])["resourceVersion"] ?? "");

type Mode = { at: "read" } | { at: "edit" } | { at: "review"; result: Obj; force: boolean } | { at: "conflict"; result: ApplyResult };

export interface YamlPanelProps {
  client: MightyClient;
  connId: string | null;
  note: (e: unknown) => DescribedError;
  gvr: Gvr;
  namespace: string;
  name: string;
  /** The live object, as the tab last loaded it (without managedFields). */
  object: Obj;
  /** Off without `k8s.write` (the reason on Edit). */
  refusal: Refusal | null;
  /** Loads the object again (after an apply, or Reload). */
  onReload: () => void;
}

export function YamlPanel({ client, connId, note, gvr, namespace, name, object, refusal, onReload }: YamlPanelProps) {
  const { t } = useTranslation("k8s");
  const notify = useContext(NoticeContext);
  const [mode, setMode] = useState<Mode>({ at: "read" });
  const [managed, setManaged] = useState(false);
  const [withManaged, setWithManaged] = useState<Obj | null>(null);
  const [text, setText] = useState("");
  const [startedAt, setStartedAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [markers, setMarkers] = useState<CodeMarker[]>([]);
  const isSecret = gvr.group === "" && gvr.resource === "secrets";

  const { group, version, resource } = gvr;
  // managedFields on request: the same get with them kept.
  useEffect(() => {
    if (!managed || connId === null) {
      setWithManaged(null);
      return;
    }
    let live = true;
    client.k8s.resources.get({ connId, gvr: { group, version, resource }, namespace: namespace || null, name, managedFields: true }).then(
      (out) => live && setWithManaged(out.object),
      (e: unknown) => live && setError(note(e)),
    );
    return () => {
      live = false;
    };
    // gvr by value: the tab makes a new one each render, which would cancel every get.
  }, [client, connId, group, version, resource, namespace, name, managed, note, object]);

  const startEdit = () => {
    setText(toYaml(editable(object)));
    setStartedAt(versionOf(object));
    setError(null);
    setMarkers([]);
    setMode({ at: "edit" });
  };

  /** The edited text as one document, or why not (marked in the editor). */
  const documentOf = (): Obj | null => {
    const { documents, problems } = parseDocuments(text);
    if (problems.length > 0) {
      setMarkers(problems.map((p) => ({ line: p.line, column: p.column, message: p.message, severity: "error" })));
      return null;
    }
    if (documents.length !== 1) {
      setMarkers([{ line: 1, column: 1, message: t(($) => $.yaml.oneDocument), severity: "error" }]);
      return null;
    }
    setMarkers([]);
    return documents[0]!;
  };

  const send = async (dryRun: boolean, force: boolean) => {
    const doc = documentOf();
    if (doc === null || connId === null) return;
    setBusy(true);
    setError(null);
    try {
      const out = await client.k8s.resources.apply({ connId, documents: [doc], dryRun, force });
      const r = out.results[0];
      if (!r) return;
      if (r.action === "failed") {
        if (r.conflicts.length > 0) setMode({ at: "conflict", result: r });
        else {
          setError(r.error ? describeToolError(r.error) : null);
          setMode({ at: "edit" });
        }
        return;
      }
      if (dryRun) {
        setMode({ at: "review", result: record(r.result), force });
        return;
      }
      notify({ title: t(($) => $.yaml.applied, { name, action: actionWord(t, r.action) }), type: "success" });
      setMode({ at: "read" });
      onReload();
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };

  const changed = mode.at !== "read" && startedAt !== "" && versionOf(object) !== startedAt;
  const shown = managed && withManaged ? withManaged : object;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-inline-sm px-inset-lg pb-stack-sm" role="toolbar" aria-label={t(($) => $.yaml.options)}>
        {mode.at === "read" ? (
          <>
            <label className="flex items-center gap-inline-sm text-body-1 text-fg-muted">
              <Switch checked={managed} onCheckedChange={setManaged} /> {t(($) => $.yaml.managedFields)}
            </label>
            <span className="text-body-1 text-fg-muted">{t(($) => $.yaml.readOnly)}</span>
            <span className="flex-1" />
            <CopyButton value={toYaml(shown)} what={t(($) => $.yaml.what, { name })} />
            {isSecret ? (
              <span className="text-body-1 text-fg-muted">{t(($) => $.yaml.noSecretEdit)}</span>
            ) : (
              <Gated refusal={refusal}>
                <Button appearance="primary" onClick={startEdit} disabled={connId === null}>
                  <Icon icon={Edit} /> {t(($) => $.yaml.edit)}
                </Button>
              </Gated>
            )}
          </>
        ) : mode.at === "edit" ? (
          <>
            <Badge appearance="tint" variant="info">
              {t(($) => $.yaml.editing)}
            </Badge>
            <span className="text-body-1 text-fg-muted">{t(($) => $.yaml.startedFrom, { version: startedAt })}</span>
            <span className="flex-1" />
            <Button appearance="secondary" onClick={() => setMode({ at: "read" })} disabled={busy}>
              {t(($) => $.action.cancel, { ns: "common" })}
            </Button>
            <Button appearance="primary" onClick={() => void send(true, false)} loading={busy}>
              <Icon icon={Play} /> {t(($) => $.yaml.dryRun)}
            </Button>
          </>
        ) : (
          <>
            <Badge appearance="tint" variant="info">
              {t(($) => $.yaml.review)}
            </Badge>
            <span className="text-body-1 text-fg-muted">{t(($) => $.yaml.fieldManager)}</span>
            <span className="flex-1" />
            <Button appearance="secondary" onClick={() => setMode({ at: "edit" })} disabled={busy}>
              {t(($) => $.yaml.backToEditing)}
            </Button>
            <Button appearance="primary" onClick={() => mode.at === "review" && void send(false, mode.force)} loading={busy} disabled={mode.at !== "review"}>
              <Icon icon={Checkmark} /> {t(($) => $.yaml.apply)}
            </Button>
          </>
        )}
      </div>
      {changed ? (
        <div className="px-inset-lg pb-stack-sm">
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.yaml.changedTitle)}</AlertTitle>
            <AlertDescription>{t(($) => $.yaml.changedLine, { version: versionOf(object) })}</AlertDescription>
            <AlertActions>
              <Button appearance="secondary" size="small" onClick={startEdit}>
                {t(($) => $.yaml.reload)}
              </Button>
            </AlertActions>
          </Alert>
        </div>
      ) : null}
      {mode.at === "review" ? (
        <div className="px-inset-lg pb-stack-sm">
          <Alert intent="success">
            <AlertTitle>{t(($) => $.yaml.dryRunPassed)}</AlertTitle>
            <AlertDescription>{t(($) => $.yaml.dryRunLine)}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {mode.at === "conflict" ? (
        <div className="px-inset-lg pb-stack-sm">
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.yaml.conflictTitle)}</AlertTitle>
            <AlertDescription>
              {mode.result.conflicts.map((c) => (
                <span key={`${c.manager}${c.field}`} className="block">
                  {t(($) => $.yaml.conflictLine, { manager: c.manager, field: c.field })}
                </span>
              ))}
            </AlertDescription>
            <AlertActions>
              <Button appearance="danger" size="small" onClick={() => void send(true, true)} loading={busy}>
                {t(($) => $.yaml.force, { fields: mode.result.conflicts.map((c) => c.field).join(", ") })}
              </Button>
              <Button appearance="secondary" size="small" onClick={() => setMode({ at: "edit" })}>
                {t(($) => $.yaml.backToEditing)}
              </Button>
            </AlertActions>
          </Alert>
        </div>
      ) : null}
      {error ? (
        <div className="px-inset-lg pb-stack-sm">
          <ErrorState error={error} />
        </div>
      ) : null}
      {mode.at === "review" ? (
        <div className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
          <div className="grid grid-cols-2 px-inset-lg py-stack-xs text-caption-1 text-fg-muted">
            <span>{t(($) => $.yaml.live, { version: versionOf(object) })}</span>
            <span>{t(($) => $.yaml.after)}</span>
          </div>
          <CodeEditor aria-label={t(($) => $.yaml.diffLabel, { name })} variant="ghost" language="yaml" value={toYaml(comparable(mode.result))} diff={{ original: toYaml(comparable(object)) }} readOnly lineNumbers className="min-h-0 flex-1" />
        </div>
      ) : (
        <CodeEditor
          aria-label={mode.at === "read" ? t(($) => $.yaml.label, { name }) : t(($) => $.yaml.editLabel, { name })}
          variant="ghost"
          language="yaml"
          value={mode.at === "read" ? toYaml(shown) : text}
          onValueChange={mode.at === "read" ? undefined : setText}
          readOnly={mode.at !== "edit"}
          markers={markers}
          onSubmit={mode.at === "edit" ? () => void send(true, false) : undefined}
          lineNumbers
          className="min-h-0 flex-1 border-t border-border-subtle"
        />
      )}
    </div>
  );
}
