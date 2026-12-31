// The Tests part of a response (DOC-39 §7.2; mockup x-tests): what the scripts tested, the rules checked
// and the spec said, in one list.
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { EmptyState, EmptyStateActions, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiAfterRule, ApiResponseCheck, ApiRuleResult, ApiScriptRef, ApiScriptTest, ApiScriptsRun, ApiSendOutput } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Add, CheckmarkCircle, Code, DismissCircle, Subtract } from "@/lib/icons";
import { opLabel } from "./AfterPanel";
import { scriptName } from "./scripts";

type Outcome = ApiScriptTest["outcome"];
export interface TestRow {
  group: "scripts" | "rules" | "spec";
  outcome: Outcome;
  name: string;
  error?: string | undefined;
  script?: ApiScriptRef;
  line?: number | undefined;
}
/** The rules a send went with, to name their results: the draft may have changed since. */
export interface SentRules {
  api: readonly ApiAfterRule[];
  request: readonly ApiAfterRule[];
}
const t = i18n.t;

function ruleRow(r: ApiRuleResult, sent: SentRules): TestRow {
  const rule = r.on === "folder" ? undefined : sent[r.on][r.index];
  const failed = r.passed === false || r.error !== undefined;
  const name =
    r.variable !== undefined
      ? t(($) => $.tests.set, { ns: "api", name: r.variable, value: r.actual })
      : rule?.kind === "assert"
        ? [rule.expression, opLabel(rule.op), rule.op === "exists" ? "" : rule.value].join(" ").trim()
        : rule?.kind === "noGraphqlErrors"
          ? t(($) => $.after.noGraphqlErrors, { ns: "api" })
          : r.actual;
  return { group: "rules", outcome: failed ? "failed" : "passed", name, error: r.error ?? (failed && (rule?.kind === "assert" || (rule?.kind === "noGraphqlErrors" && r.actual !== "")) ? t(($) => $.tests.got, { ns: "api", value: r.actual }) : undefined) };
}

export const scriptRows = (tests: readonly ApiScriptTest[]): TestRow[] => tests.map(({ script, name, outcome, error, line }) => ({ group: "scripts", outcome, name, error, script, line }));

/** Everything that was checked on an answer. */
export function testsOf(out: Pick<ApiSendOutput, "rules"> & { check?: Pick<ApiResponseCheck, "unchecked" | "mismatches"> | undefined; scripts?: Pick<ApiScriptsRun, "tests"> | undefined }, sent: SentRules): TestRow[] {
  const check = out.check && out.check.unchecked === undefined ? out.check : undefined;
  return [
    ...scriptRows(out.scripts?.tests ?? []),
    ...out.rules.map((r) => ruleRow(r, sent)),
    ...(!check ? [] : check.mismatches.length === 0 ? [{ group: "spec" as const, outcome: "passed" as const, name: t(($) => $.response.matches, { ns: "api" }) }] : check.mismatches.map((m) => ({ group: "spec" as const, outcome: "failed" as const, name: m.path || "$", error: m.message }))),
  ];
}

const ICONS = { passed: [CheckmarkCircle, "text-success-fg"], failed: [DismissCircle, "text-danger-fg"], skipped: [Subtract, "text-fg-muted"] } as const;

export function TestsPanel({ rows, notes, owner, onScript, onAdd }: {
  rows: readonly TestRow[];
  /** What was not checked, and why. */
  notes: readonly string[];
  owner(script: ApiScriptRef): string | null;
  onScript(at: { script: ApiScriptRef; line?: number | undefined }): void;
  onAdd?: ((what: "rules" | "after") => void) | undefined;
}) {
  const { t } = useTranslation("api");
  const [show, setShow] = useState<Outcome | "all">("all");
  const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
  const words: Record<Outcome, string> = { passed: t(($) => $.tests.passed), failed: t(($) => $.tests.failed), skipped: t(($) => $.tests.skipped) };
  const groups = { scripts: t(($) => $.scripts.title), rules: t(($) => $.scripts.rules), spec: t(($) => $.response.theSpec) };
  const below: ReactNode = notes.map((n) => (
    <p key={n} className="text-caption-1 text-fg-muted">
      {n}
    </p>
  ));
  if (rows.length === 0)
    return (
      <>
        <EmptyState className="flex-1">
          <EmptyStateIcon>
            <Icon icon={CheckmarkCircle} />
          </EmptyStateIcon>
          <EmptyStateTitle>{t(($) => $.tests.none)}</EmptyStateTitle>
          {onAdd ? (
            <EmptyStateActions>
              <Button appearance="secondary" onClick={() => onAdd("rules")}>
                <Icon icon={Add} /> {t(($) => $.after.add)}
              </Button>
              <Button appearance="secondary" onClick={() => onAdd("after")}>
                <Icon icon={Code} /> {t(($) => $.tests.write)}
              </Button>
            </EmptyStateActions>
          ) : null}
        </EmptyState>
        {below}
      </>
    );
  const shown = rows.filter((r) => show === "all" || r.outcome === show);
  const nothing = { all: "", passed: t(($) => $.tests.noPassed), failed: t(($) => $.tests.noFailed), skipped: t(($) => $.tests.noSkipped) };
  return (
    <div className="flex flex-col gap-stack-sm" data-testid="tests">
      <ToggleGroup size="small" className="self-start" aria-label={t(($) => $.tests.show)} value={[show]} onValueChange={(v) => v[0] && setShow(v[0] as Outcome | "all")}>
        <ToggleGroupItem value="all">{`${t(($) => $.tests.all)} ${rows.length}`}</ToggleGroupItem>
        {(["passed", "failed", "skipped"] as const).map((o) => (
          <ToggleGroupItem key={o} value={o}>{`${words[o]} ${count(o)}`}</ToggleGroupItem>
        ))}
      </ToggleGroup>
      {shown.length === 0 ? <p className="text-body-1 text-fg-muted">{nothing[show]}</p> : null}
      {(["scripts", "rules", "spec"] as const).map((g) => {
        const of = shown.filter((r) => r.group === g);
        return of.length === 0 ? null : (
          <section key={g} aria-label={groups[g]} data-group={g}>
            <h3 className="text-caption-1-strong text-fg-muted">{groups[g]}</h3>
            <ul>
              {of.map((r, i) => {
                const [icon, tone] = ICONS[r.outcome];
                return (
                  <li key={i} className="flex items-start gap-inline-sm border-b border-border-subtle py-stack-xs text-body-1" data-outcome={r.outcome}>
                    <span className="flex h-lh shrink-0 items-center">
                      <Icon icon={icon} size="sm" label={words[r.outcome]} className={tone} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate" title={r.name}>
                        {r.name}
                      </span>
                      {r.error !== undefined ? <span className="font-mono text-caption-1 break-words text-fg-muted">{r.error}</span> : null}
                    </span>
                    {r.script && r.outcome === "failed" ? (
                      <Button size="small" appearance="subtle" onClick={() => onScript({ script: r.script!, line: r.line })}>
                        {r.line === undefined ? scriptName(r.script, owner(r.script)) : t(($) => $.scripts.at, { script: scriptName(r.script, owner(r.script)), n: r.line })}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {below}
    </div>
  );
}
