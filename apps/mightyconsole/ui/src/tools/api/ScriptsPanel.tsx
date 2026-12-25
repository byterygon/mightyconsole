// The Scripts part of a request, a folder and the API (DOC-39 §7.1; mockup api-scripts, group A): what
// runs around a send, in its order. Before and After are JavaScript, Rules need no code (AfterPanel).
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiAfterRule, ApiScriptEvent, ApiScripts } from "@/gen/api";
import { Braces, LockClosed, Warning } from "@/lib/icons";
import type { MonacoEditor } from "@/lib/monaco";
import { AfterPanel } from "./AfterPanel";
import "./formats"; // registers the JavaScript grammar
import { NO_SCRIPTS, areOff, blocks, completionOf, unsupported } from "./scripts";

export type ScriptPart = ApiScriptEvent | "rules";
type Part = ScriptPart;
/** A script to show, at a line when it is known. */
export interface ScriptSpot {
  event: ScriptPart;
  line?: number | undefined;
}

/** How many of the three parts hold something. */
export const countParts = (scripts: ApiScripts | null | undefined, rules: readonly ApiAfterRule[] | null | undefined) => [scripts?.before.trim(), scripts?.after.trim(), rules?.length].filter(Boolean).length;

export function ScriptsPanel({ of, name, api, scripts, rules, onScripts, onRules, inherited, disabled = false, spot, onSpot }: {
  of: "request" | "folder" | "api";
  /** The request's, the folder's or the API's own name. */
  name: string;
  /** The API's name. */
  api: string;
  scripts: ApiScripts | null | undefined;
  rules: readonly ApiAfterRule[];
  /** Undefined once nothing is left of them. */
  onScripts(scripts: ApiScripts | undefined): void;
  onRules(rules: ApiAfterRule[]): void;
  /** The API's rules, which run before these. */
  inherited?: number;
  disabled?: boolean;
  spot?: ScriptSpot | null;
  /** The spot is shown: it is not gone to again. */
  onSpot?(): void;
}) {
  const { t } = useTranslation("api");
  const held = scripts ?? NO_SCRIPTS;
  const full: Record<Part, boolean> = { before: held.before.trim() !== "", rules: rules.length > 0, after: held.after.trim() !== "" };
  const labels: Record<Part, string> = { before: t(($) => $.scripts.before), rules: t(($) => $.scripts.rules), after: t(($) => $.scripts.after) };
  const order: Part[] = ["before", "rules", "after"];
  const [on, setOn] = useState<Part>(() => spot?.event ?? order.find((p) => full[p]) ?? "before");
  const editor = useRef<MonacoEditor | null>(null);
  const line = useRef<number | null>(null);
  const reveal = () => {
    if (!editor.current || line.current === null) return;
    const position = { lineNumber: line.current, column: 1 };
    line.current = null;
    editor.current.setPosition(position);
    editor.current.revealPositionInCenter(position);
    editor.current.focus();
  };
  const show = (part: Part) => {
    if (part !== on) editor.current = null;
    setOn(part);
  };
  useEffect(() => {
    if (!spot) return;
    line.current = spot.line ?? 1;
    if (spot.event !== on) show(spot.event);
    reveal();
    onSpot?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new spot moves the cursor
  }, [spot]);

  const change = (patch: Partial<ApiScripts>) => {
    const next = { ...held, ...patch };
    onScripts(next.before === "" && next.after === "" && next.on ? undefined : next);
  };
  const wrong = on === "rules" ? [] : unsupported(held[on]);
  const says = (call: string) => (call === "pm.vault" ? t(($) => $.scripts.noVault, { call }) : t(($) => $.scripts.notHere, { call }));
  const when =
    of === "api"
      ? t(($) => $.scripts.whenApi, { api })
      : of === "folder"
        ? on === "rules" ? t(($) => $.after.folderLine) : t(($) => $.scripts.whenFolder, { api })
        : on === "before" ? t(($) => $.scripts.whenBefore) : on === "after" ? t(($) => $.scripts.whenAfter) : null;

  return (
    <div className="flex flex-col gap-stack-sm" data-testid="scripts">
      <div className="flex flex-wrap items-center gap-inline-md">
        <ToggleGroup size="small" aria-label={t(($) => $.scripts.title)} value={[on]} onValueChange={(v) => v[0] && show(v[0] as Part)}>
          {order.map((p) => (
            <ToggleGroupItem key={p} value={p}>
              {labels[p]}
              {full[p] ? (
                <span role="img" aria-label={t(($) => $.scripts.held)} title={t(($) => $.scripts.held)} className="ps-inline-xs text-accent-subtle-fg">
                  ●
                </span>
              ) : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <InfoHint label={t(($) => $.scripts.about)}>{t(($) => $.scripts.hint)}</InfoHint>
        <span className="ms-auto flex items-center gap-inline-md">
          {on !== "rules" && !disabled ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="small" appearance="subtle" />}>
                <Icon icon={Braces} /> {t(($) => $.scripts.snippets)}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label={t(($) => $.scripts.snippets)}>
                {blocks(on).map((b) => (
                  <DropdownMenuItem key={b.label} onClick={() => change({ [on]: held[on].trim() === "" ? b.text : `${held[on].trimEnd()}\n\n${b.text}` })}>
                    {b.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <label className="flex items-center gap-inline-sm text-body-1">
            <Switch size="small" checked={held.on} disabled={disabled} onCheckedChange={(v) => change({ on: v })} /> {t(($) => $.scripts.run)}
          </label>
        </span>
      </div>
      {areOff(scripts) ? (
        <Alert intent="info" data-testid="scripts-off">
          <AlertTitle>{t(($) => $.scripts.offTitle, { name })}</AlertTitle>
          {of === "api" ? null : <AlertDescription>{t(($) => $.scripts.offLine)}</AlertDescription>}
          {disabled ? null : (
            <AlertActions>
              <Button size="small" appearance="secondary" onClick={() => change({ on: true })}>
                {t(($) => $.scripts.turnOn)}
              </Button>
            </AlertActions>
          )}
        </Alert>
      ) : null}
      {on === "rules" ? (
        <AfterPanel rules={rules} onChange={onRules} inherited={inherited ?? 0} disabled={disabled} />
      ) : (
        <CodeEditor
          key={on}
          aria-label={on === "before" ? t(($) => $.scripts.editorBefore) : t(($) => $.scripts.editorAfter)}
          language="javascript"
          rows={4}
          maxRows={24}
          value={held[on]}
          readOnly={disabled}
          onValueChange={(text) => change({ [on]: text })}
          completion={completionOf(on)}
          markers={wrong.map((w) => ({ line: w.line, column: w.column, endColumn: w.endColumn, message: says(w.name), severity: "error" as const }))}
          onEditorReady={(e) => {
            editor.current = e;
            reveal();
          }}
        />
      )}
      {wrong[0] ? (
        <p className="flex items-center gap-inline-xs text-caption-1 text-danger-fg" data-testid="not-here">
          <Icon icon={Warning} size="sm" /> {t(($) => $.scripts.atLine, { n: wrong[0].line, what: says(wrong[0].name) })}
        </p>
      ) : when ? (
        <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
          {disabled ? <Icon icon={LockClosed} size="sm" /> : null} {when}
        </p>
      ) : null}
    </div>
  );
}
