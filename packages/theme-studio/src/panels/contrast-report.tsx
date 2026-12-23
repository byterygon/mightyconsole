// Checks (Advanced): every role pair the engine measured, in light or in dark, failing pairs first,
// each with the engine's fix applied in one press; then the rules that are not about contrast.
// Nothing here measures or solves anything: the pairs, ratios and fixes are `validate`'s (a failing
// ContrastMeasurement carries the fix its diagnostic has), and applying one is the engine's
// `applyFix`, the edit `by-tokens fix` makes. Spacing never changes a colour, so it is not a choice.
import { type ContrastMeasurement, type Diagnostic, type Fix, type ModeContext, applyFix, fixAll, isApplicable } from "@byterygon/design-tokens";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { Switch } from "@/components/switch/switch";
import { CheckmarkCircle } from "@/lib/icons";
import { useState } from "react";
import type { Derived } from "../engine.ts";
import { Choice } from "../parts.tsx";
import type { EditProps } from "./edit-props.ts";
import { PairSample } from "./pair-sample.tsx";

type Scheme = "light" | "dark";
/** True when a measurement holds in light or dark: one without a scheme holds in both. */
const inScheme = (m: ContrastMeasurement, scheme: Scheme) => (m.mode["theme"] ?? scheme) === scheme;

function FixActions({ fix, onApply }: { fix: Fix; onApply: (fix: Pick<Fix, "overrides" | "seeds">) => void }) {
  return (
    <div className="flex flex-col gap-stack-xs">
      <div className="flex flex-wrap items-start gap-inline-sm">
        <span className="min-w-0 flex-1 text-caption-1 text-fg">{fix.summary}</span>
        {isApplicable(fix) && (
          <Button size="small" appearance="secondary" onClick={() => onApply(fix)}>
            Apply fix
          </Button>
        )}
      </div>
      {(fix.alternatives ?? []).map((alternative) => (
        <div key={alternative.summary} className="flex flex-wrap items-start gap-inline-sm">
          <span className="min-w-0 flex-1 text-caption-1 text-fg-muted">Or: {alternative.summary}</span>
          {alternative.overrides && (
            <Button size="small" appearance="subtle" onClick={() => onApply(alternative)}>
              Apply
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

interface Group {
  readonly fg: string;
  readonly mode: ModeContext;
  /** Worst first. */
  readonly pairs: readonly ContrastMeasurement[];
  readonly failing: number;
  /** The engine solves a fix per role and mode, against every background: one per group. */
  readonly fix?: Fix;
}

/** Measurements grouped by foreground role and mode; failing groups first, worst first. */
function groupByRole(measurements: readonly ContrastMeasurement[]): Group[] {
  const score = (m: ContrastMeasurement) => (m.pass ? 1 : 0) * 100 + m.ratio / m.required;
  const map = new Map<string, ContrastMeasurement[]>();
  for (const m of measurements) {
    const key = `${m.fg} ${JSON.stringify(m.mode)}`;
    map.set(key, [...(map.get(key) ?? []), m]);
  }
  return [...map.values()]
    .map((pairs) => {
      const sorted = [...pairs].sort((a, b) => score(a) - score(b));
      const fix = sorted.find((m) => m.fix)?.fix;
      return { fg: sorted[0]!.fg, mode: sorted[0]!.mode, pairs: sorted, failing: sorted.filter((m) => !m.pass).length, ...(fix ? { fix } : {}) };
    })
    .sort((a, b) => score(a.pairs[0]!) - score(b.pairs[0]!));
}

const SHOWN = 2;

function RoleGroup({ group, derived, onSelect, onApply }: { group: Group; derived: Derived; onSelect: (path: string) => void; onApply: (fix: Pick<Fix, "overrides" | "seeds">) => void }) {
  const [all, setAll] = useState(false);
  const worst = group.pairs[0]!;
  const shown = all ? group.pairs : group.pairs.slice(0, SHOWN);
  return (
    <li aria-label={group.fg} className="flex flex-col gap-stack-sm rounded-md border border-border-subtle p-inset-sm">
      <span className="flex flex-wrap items-center gap-inline-xs">
        <Button appearance="subtle" size="small" className="h-auto min-w-0 font-mono whitespace-normal wrap-anywhere" onClick={() => onSelect(group.fg)}>
          {group.fg}
        </Button>
        <Badge appearance="outline">{worst.kind === "text" ? "text" : "UI"}</Badge>
        <span className="text-caption-1 text-fg-muted">
          {group.failing > 0 ? `fails on ${group.failing} of ${group.pairs.length} ${group.pairs.length === 1 ? "background" : "backgrounds"}` : `passes on ${group.pairs.length} ${group.pairs.length === 1 ? "background" : "backgrounds"}`}
          {Object.keys(group.mode).length > 0 ? ` (${Object.values(group.mode).join(", ")})` : " (every mode)"}
        </span>
      </span>
      {group.fix && <FixActions fix={group.fix} onApply={onApply} />}
      <ul aria-label={`${group.fg} pairs`} className="flex flex-col gap-stack-xs">
        {shown.map((m, index) => (
          <li key={`${m.bg} ${JSON.stringify(m.over)} ${index}`} className="flex items-center gap-inline-sm">
            <PairSample m={m} look="now" derived={derived} />
            <Badge variant={m.pass ? "success" : "danger"}>
              {m.ratio.toFixed(2)} / {m.required}
            </Badge>
            <span className="flex min-w-0 flex-1 flex-col items-start">
              <Button appearance="subtle" size="small" className="h-auto min-w-0 px-0 font-mono text-start whitespace-normal wrap-anywhere" aria-label={`on ${m.bg}`} onClick={() => onSelect(m.bg)}>
                {m.bg}
              </Button>
              <span className="text-caption-1 wrap-anywhere text-fg-muted">
                {m.over === undefined ? "" : `over ${(typeof m.over === "string" ? [m.over] : [...m.over].reverse()).join(" over ")}, `}APCA Lc {Math.abs(m.apca).toFixed(1)}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {group.pairs.length > SHOWN && (
        <Button size="small" appearance="transparent" className="self-start" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${group.pairs.length}`}
        </Button>
      )}
    </li>
  );
}

export function ContrastReport({ session, derived, onEdit, onToken }: EditProps & { onToken: (path: string) => void }) {
  const { theme } = session.now;
  const failing = (scheme: Scheme) => derived.contrast.filter((m) => !m.pass && inScheme(m, scheme)).length;
  const [chosen, setChosen] = useState<Scheme>();
  // The preview's own, unless nothing fails there and something does in the other.
  const { mode } = session.view;
  const other = mode === "light" ? "dark" : "light";
  const scheme = chosen ?? (failing(mode) === 0 && failing(other) > 0 ? other : mode);
  const [showPassing, setShowPassing] = useState(false);
  // A group holds all of the role's pairs (the fix holds on every one); groups that pass are hidden unless asked.
  const groups = groupByRole(derived.contrast.filter((m) => inScheme(m, scheme))).filter((group) => showPassing || group.failing > 0);
  const others = derived.diagnostics.filter((d) => d.rule !== "contrast");
  const apply = (fix: Pick<Fix, "overrides" | "seeds">) => onEdit(applyFix(theme, fix, derived.set), "Fix");
  const count = (value: Scheme, name: string) => `${name}, ${failing(value)} fail`;

  return (
    <>
      <div className="flex items-center gap-inline-sm">
        <span className="min-w-0 flex-1 text-body-1 text-fg">
          {derived.contrast.length} pairs measured, WCAG 2.2 {derived.set.contrast.level}
        </span>
        {derived.errors > 0 && (
          <Button size="small" appearance="secondary" onClick={() => onEdit(fixAll(theme).theme, "Fix all")}>
            Fix all
          </Button>
        )}
      </div>
      <Choice
        full
        label="Colour scheme"
        value={scheme}
        options={[
          ["light", count("light", "Light")],
          ["dark", count("dark", "Dark")],
        ]}
        onChange={setChosen}
      />
      <label className="flex items-center gap-inline-sm text-body-1 text-fg">
        <Switch checked={showPassing} onCheckedChange={setShowPassing} />
        Show passing pairs
      </label>
      {groups.length === 0 ? (
        <p className="flex items-center gap-inline-sm text-body-1 text-fg-muted">
          <Icon icon={CheckmarkCircle} filled tone="success" />
          No pair fails in {scheme}
        </p>
      ) : (
        <ul aria-label={`Contrast pairs, ${scheme}`} className="flex flex-col gap-stack-sm">
          {groups.map((group) => (
            <RoleGroup key={`${group.fg} ${JSON.stringify(group.mode)}`} group={group} derived={derived} onSelect={onToken} onApply={apply} />
          ))}
        </ul>
      )}
      <section aria-label="Other rules" className="flex flex-col gap-stack-sm">
        <h3 className="text-body-1-strong text-fg">Other rules</h3>
        {others.length === 0 ? <p className="text-body-1 text-fg-muted">Every token resolves</p> : null}
        <ul className="flex flex-col gap-stack-sm">
          {others.map((d: Diagnostic, index) => (
            <li key={index} className="flex flex-col items-start gap-stack-xs rounded-md border border-border-subtle p-inset-sm">
              <span className="flex max-w-full flex-wrap items-center gap-inline-sm">
                <Badge variant={d.severity === "error" ? "danger" : "warning"}>{d.rule}</Badge>
                {d.token && derived.set.tokens.has(d.token) ? (
                  <Button appearance="subtle" size="small" className="h-auto min-w-0 font-mono whitespace-normal wrap-anywhere" onClick={() => onToken(d.token!)}>
                    {d.token}
                  </Button>
                ) : (
                  d.token && <code className="font-mono text-caption-1 wrap-anywhere">{d.token}</code>
                )}
              </span>
              <span className="text-caption-1 wrap-anywhere text-fg">{d.message}</span>
              {d.fix && <FixActions fix={d.fix} onApply={apply} />}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
