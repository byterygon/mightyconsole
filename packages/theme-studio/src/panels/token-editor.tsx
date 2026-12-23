// The advanced editor (spec section 5, "Edit"): any semantic, component or primitive token. A
// colour shows its OKLCH values and its contrast against every role it is paired with, as the
// engine measured them; a primitive colour takes an OKLCH literal, a role takes an alias (a role
// never holds a raw colour: the engine rejects it). Reset per token and per group goes back to what
// the theme started from.
import { type Token, type TokenSet, overText } from "@byterygon/design-tokens";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/collapsible/collapsible";
import { Combobox, ComboboxItem } from "@/components/combobox/combobox";
import { Field, FieldDescription, FieldLabel } from "@/components/field/field";
import { Input } from "@/components/input/input";
import { SearchInput } from "@/components/search-input/search-input";
import { Slider } from "@/components/slider/slider";
import { Switch } from "@/components/switch/switch";
import { Icon } from "@/components/icon/icon";
import { EmptyState, EmptyStateActions, EmptyStateTitle } from "@/components/empty-state/empty-state";
import { ChevronLeft } from "@/lib/icons";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { contextsOf, contrastOf, diagnosticsOf, modeLabel, resolvedView } from "../engine.ts";
import { Choice, Look } from "../parts.tsx";
import { groupOf, overriddenTokens, overrideOf, overrideText, parseOverrideText, resetGroup, sameValue, setOverride } from "../state/theme-edit.ts";
import type { EditProps } from "./edit-props.ts";
import { PairSample, cssVar } from "./pair-sample.tsx";

type TierFilter = "semantic" | "component" | "primitive" | "all";
export interface TokenFilter {
  readonly query: string;
  readonly tier: TierFilter;
  readonly edited: boolean;
}

export interface TokenListProps extends EditProps {
  readonly filter: TokenFilter;
  readonly onFilter: (filter: TokenFilter) => void;
  readonly onToken: (path: string | undefined) => void;
}

/** A colour token of the theme under edit, in light or in dark. */
function Swatch({ path, mode }: { path: string; mode: "light" | "dark" }) {
  return <Look look="now" mode={mode} aria-hidden="true" title={mode} className="size-icon-md shrink-0 rounded-sm border border-border" style={{ background: cssVar(path) }} />;
}

function TokenRow({ token, edited, onSelect }: { token: Token; edited: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full min-w-0 items-center gap-inline-sm rounded-sm px-inline-sm py-inline-xs cursor-pointer text-start text-label text-fg outline-none hover:bg-hover focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:outline-offset-[var(--by-ring-offset)] focus-visible:outline-ring"
    >
      {token.type === "color" && (
        <span className="flex shrink-0 gap-inline-xs">
          <Swatch path={token.path} mode="light" />
          <Swatch path={token.path} mode="dark" />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate font-mono">{token.path}</span>
      {edited && <Badge variant="accent">edited</Badge>}
    </button>
  );
}

export function TokenList({ session, derived, onEdit, filter, onFilter, onToken }: TokenListProps) {
  const { theme } = session.now;
  const base = session.start.theme;
  const { query, tier, edited: editedOnly } = filter;
  // Changed since the start: a look has values of its own, and Reset goes back to those.
  const edited = useMemo(() => new Set([...overriddenTokens(theme), ...overriddenTokens(base)].filter((path) => !sameValue(overrideOf(theme, path) ?? null, overrideOf(base, path) ?? null))), [theme, base]);
  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out = new Map<string, Token[]>();
    for (const token of derived.set.tokens.values()) {
      if (tier !== "all" && token.tier !== tier) continue;
      if (editedOnly && !edited.has(token.path)) continue;
      const haystack = `${token.path} ${token.description}`.toLowerCase();
      if (!words.every((word) => haystack.includes(word))) continue;
      const group = groupOf(token.path);
      out.set(group, [...(out.get(group) ?? []), token]);
    }
    return [...out];
  }, [derived.set, query, tier, editedOnly, edited]);
  const count = groups.reduce((sum, [, tokens]) => sum + tokens.length, 0);
  const open = query !== "" || editedOnly || groups.length <= 3;

  return (
    <div className="flex flex-col gap-stack-md">
      <SearchInput aria-label="Search tokens" placeholder="Search tokens (path or description)" value={query} onValueChange={(next) => onFilter({ ...filter, query: next })} />
      <Choice
        full
        label="Tier"
        value={tier}
        options={[
          ["semantic", "Semantic"],
          ["component", "Component"],
          ["primitive", "Primitive"],
          ["all", "All"],
        ]}
        onChange={(next) => onFilter({ ...filter, tier: next })}
      />
      <Field>
        <FieldLabel>
          <Switch checked={editedOnly} onCheckedChange={(next) => onFilter({ ...filter, edited: next })} />
          Edited only
        </FieldLabel>
      </Field>
      <p className="text-caption text-fg-muted" aria-live="polite">
        {count} {count === 1 ? "token" : "tokens"} in {groups.length} {groups.length === 1 ? "group" : "groups"}
      </p>
      {count === 0 ? (
        <EmptyState>
          <EmptyStateTitle>No tokens match{query ? ` ${query}` : ""}</EmptyStateTitle>
          <EmptyStateActions>
            <Button appearance="secondary" size="small" onClick={() => onFilter({ query: "", tier: "all", edited: false })}>
              Clear filters
            </Button>
          </EmptyStateActions>
        </EmptyState>
      ) : null}
      <div className="flex flex-col gap-stack-xs">
        {groups.map(([group, tokens]) => {
          const groupEdited = tokens.some((token) => edited.has(token.path));
          return (
            <Collapsible key={`${group}-${open}`} defaultOpen={open}>
              <div className="flex items-center gap-inline-xs">
                <CollapsibleTrigger className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-inline-sm">
                    <span className="truncate font-mono">{group}</span>
                    <span className="text-caption-1 text-fg-muted">{tokens.length}</span>
                  </span>
                </CollapsibleTrigger>
                {groupEdited && (
                  <Button appearance="subtle" size="small" onClick={() => onEdit(resetGroup(theme, group, base), `Reset ${group}`)} aria-label={`Reset group ${group}`}>
                    Reset group
                  </Button>
                )}
              </div>
              <CollapsiblePanel>
                <div className="flex flex-col">
                  {tokens.map((token) => (
                    <TokenRow key={token.path} token={token} edited={edited.has(token.path)} onSelect={() => onToken(token.path)} />
                  ))}
                </div>
              </CollapsiblePanel>
            </Collapsible>
          );
        })}
      </div>
    </div>
  );
}

/** The colour primitives a role may alias in one colour mode, ramp by ramp. */
function colourTargets(set: TokenSet, mode: string | undefined): string[] {
  const out: string[] = [];
  for (const token of set.tokens.values()) {
    if (token.tier !== "primitive" || token.type !== "color") continue;
    const scheme = token.ramp?.scheme;
    if (scheme && mode && scheme !== mode) continue;
    out.push(token.path);
  }
  return out;
}

const round = (n: number, digits: number) => Number(n.toFixed(digits));

/** OKLCH sliders for a primitive colour: writes `oklch(L C H)` (with `/ alpha` when translucent). */
function OklchEditor({ value, onChange, label }: { value: { l: number; c: number; h: number; alpha: number }; onChange: (text: string) => void; label: string }) {
  const write = (next: Partial<typeof value>) => {
    const v = { ...value, ...next };
    onChange(`oklch(${round(v.l, 4)} ${round(v.c, 4)} ${round(v.h, 2)}${v.alpha < 1 ? ` / ${round(v.alpha, 3)}` : ""})`);
  };
  return (
    <div className="flex flex-col gap-stack-sm">
      <Slider aria-label={`${label} lightness`} min={0} max={1} step={0.0025} value={value.l} onValueChange={(l) => write({ l: Number(l) })} />
      <Slider aria-label={`${label} chroma`} min={0} max={0.4} step={0.001} value={value.c} onValueChange={(c) => write({ c: Number(c) })} />
      <Slider aria-label={`${label} hue`} min={0} max={360} step={0.5} value={value.h} onValueChange={(h) => write({ h: Number(h) })} />
    </div>
  );
}

const Heading = ({ children }: { children: ReactNode }) => <h3 className="text-body-1-strong text-fg">{children}</h3>;

/** A value as the theme file has it, taken when a person leaves the field or presses Enter. */
function WrittenValue({ type, written, placeholder, canHoldLiteral, onTake }: { type: string; written: unknown; placeholder: string; canHoldLiteral: boolean; onTake: (value: unknown) => void }) {
  const text = overrideText(written);
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [text]);
  const take = () => {
    if (draft === undefined || draft.trim() === text) return setDraft(undefined);
    onTake(draft.trim() === "" ? undefined : parseOverrideText(type, draft));
  };
  return (
    <Field className="w-full">
      <FieldLabel>Value in the theme file</FieldLabel>
      <Input size="small" className="font-mono" spellCheck={false} placeholder={placeholder} value={draft ?? text} onValueChange={setDraft} onBlur={take} onKeyDown={(event) => event.key === "Enter" && take()} />
      <FieldDescription>{canHoldLiteral ? "An alias in braces ({color.brand.9}) or a value of the token's type." : "An alias in braces: a role never holds a raw colour."} Empty removes the change.</FieldDescription>
    </Field>
  );
}

export function TokenDetail({ session, derived, onEdit, token: path, onToken }: EditProps & { token: string; onToken: (path: string | undefined) => void }) {
  const { theme } = session.now;
  const token = derived.set.tokens.get(path)!;
  const own = overrideOf(theme, path);
  const started = overrideOf(session.start.theme, path);
  const axis = token.axis ? derived.set.axes.find((a) => a.name === token.axis) : undefined;
  const editModes: readonly (string | undefined)[] = axis ? axis.modes : [undefined];
  const contrast = contrastOf(derived.contrast, path);
  const problems = diagnosticsOf(derived.diagnostics, path);
  const canHoldLiteral = token.tier === "primitive" || token.type !== "color";
  const scheme = (theme: string | undefined) => (theme === "dark" ? "dark" : "light");

  return (
    <article className="flex flex-col gap-stack-lg" aria-label={`Token ${path}`}>
      <header className="flex flex-col items-start gap-stack-xs">
        <Button appearance="subtle" size="small" onClick={() => onToken(undefined)}>
          <Icon icon={ChevronLeft} />
          Tokens
        </Button>
        <h2 className="font-mono text-body-1-strong wrap-anywhere text-fg">{path}</h2>
        <div className="flex flex-wrap items-center gap-inline-sm">
          <Badge>{token.tier}</Badge>
          <Badge appearance="outline">{token.type}</Badge>
          {!sameValue(own ?? null, started ?? null) && <Badge variant="accent">edited</Badge>}
        </div>
        <p className="text-body-1 text-fg-muted">{token.description}</p>
        <p className="font-mono text-caption-1 wrap-anywhere text-fg-muted">--by-{path.replace(/\./g, "-")}</p>
      </header>

      <section className="flex flex-col gap-stack-sm" aria-label="Resolved values">
        <Heading>Resolved values</Heading>
        <ul className="flex flex-col gap-stack-sm">
          {contextsOf(derived.set, path).map(({ label, context }) => {
            const view = resolvedView(derived.set, token, context);
            return (
              <li key={label} className="flex items-start gap-inline-sm">
                {token.type === "color" && <Swatch path={path} mode={scheme(context["theme"])} />}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-body-1 text-fg">{label}</span>
                  <span className="font-mono text-caption-1 wrap-anywhere text-fg">{view.error ?? view.css}</span>
                  {view.oklch && (
                    <span className="font-mono text-caption-1 text-fg-muted">
                      L {round(view.oklch.l, 4)} C {round(view.oklch.c, 4)} H {round(view.oklch.h, 2)}
                      {view.oklch.alpha < 1 ? ` α ${round(view.oklch.alpha, 3)}` : ""} · {view.oklch.hex}
                    </span>
                  )}
                  <span className="font-mono text-caption-1 wrap-anywhere text-fg-muted">{view.chain.slice(1).join(" → ") || "literal"}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="flex flex-col gap-stack-md" aria-label="Change">
        <Heading>Change</Heading>
        {editModes.map((mode) => {
          const written = mode === undefined ? own : own !== null && typeof own === "object" && !Array.isArray(own) ? (own as Record<string, unknown>)[mode] : own;
          const context = { ...Object.fromEntries(derived.set.axes.map((a) => [a.name, a.default])), ...(axis && mode ? { [axis.name]: mode } : {}) };
          const view = resolvedView(derived.set, token, context);
          const label = mode ?? "Every mode";
          const set = (value: unknown, key?: string) => onEdit(setOverride(theme, path, value, mode, axis?.modes ?? []), path, { key });
          return (
            <div key={label} className="flex flex-col gap-stack-sm rounded-md border border-border-subtle p-inset-sm">
              <p className="text-body-1-strong text-fg">{label}</p>
              {token.type === "color" && !canHoldLiteral && (
                <Field className="w-full">
                  <FieldLabel>Points at the colour</FieldLabel>
                  <Combobox<string>
                    items={colourTargets(derived.set, axis?.name === "theme" ? mode : undefined)}
                    value={typeof written === "string" && written.startsWith("{") ? written.slice(1, -1) : null}
                    onValueChange={(target) => target && set(`{${target}}`)}
                    placeholder="color.brand.9"
                  >
                    {(target: string) => (
                      <ComboboxItem key={target} value={target}>
                        <span className="flex items-center gap-inline-sm">
                          <Swatch path={target} mode={scheme(axis?.name === "theme" ? mode : undefined)} />
                          <span className="font-mono">{target}</span>
                        </span>
                      </ComboboxItem>
                    )}
                  </Combobox>
                </Field>
              )}
              {token.type === "color" && canHoldLiteral && view.oklch && <OklchEditor label={label} value={view.oklch} onChange={(text) => set(text, `${path}-${label}`)} />}
              <WrittenValue type={token.type} written={written} canHoldLiteral={canHoldLiteral} placeholder={view.chain.length > 1 ? `{${view.chain[1]}}` : view.css} onTake={(value) => set(value)} />
            </div>
          );
        })}
        <Button appearance="secondary" size="small" className="self-start" disabled={sameValue(own ?? null, started ?? null)} onClick={() => onEdit(setOverride(theme, path, structuredClone(started)), `Reset ${path}`)}>
          Reset token
        </Button>
      </section>

      {problems.length > 0 && (
        <section className="flex flex-col gap-stack-sm" aria-label="Problems">
          <Heading>Problems</Heading>
          <ul className="flex flex-col gap-stack-xs">
            {problems.map((problem, index) => (
              <li key={index} className="text-body-1 wrap-anywhere text-fg">
                <Badge variant={problem.severity === "error" ? "danger" : "warning"}>{problem.rule}</Badge> {problem.message}
                {problem.fix && <span className="block text-caption-1 text-fg-muted">Fix: {problem.fix.summary}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {contrast.length > 0 && (
        <section className="flex flex-col gap-stack-sm" aria-label="Contrast pairs">
          <Heading>Contrast pairs</Heading>
          <ul className="flex flex-col gap-stack-sm">
            {contrast.map((m, index) => (
              <li key={index} className="flex items-start gap-inline-sm">
                <PairSample m={m} look="now" derived={derived} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-mono text-caption-1 wrap-anywhere text-fg">
                    {m.fg} on {m.bg}
                    {overText(m.over)}
                  </span>
                  <span className="text-caption-1 text-fg-muted">
                    {modeLabel(m.mode) || "every mode"}, APCA Lc {Math.abs(m.apca).toFixed(1)}
                  </span>
                </span>
                <Badge variant={m.pass ? "success" : "danger"}>
                  {m.ratio.toFixed(2)} of {m.required}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
