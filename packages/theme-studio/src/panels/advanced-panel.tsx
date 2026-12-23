// Advanced: every value of the theme file, in the engine's own words. Four parts: the ten colours, the
// sizes and fonts, every token, and every check.
import { type Diagnostic, type Oklch, mainNearDanger } from "@byterygon/design-tokens";
import { Accordion, AccordionItem, AccordionPanel, AccordionTrigger } from "@/components/accordion/accordion";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { Field, FieldDescription, FieldLabel } from "@/components/field/field";
import { Input } from "@/components/input/input";
import { NumberInput } from "@/components/number-input/number-input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/popover/popover";
import { ScrollArea } from "@/components/scroll-area/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/tabs/tabs";
import { useEffect, useState } from "react";
import { derive } from "../engine.ts";
import { Choice, Dot, RuleHint, type RuleId, StartedFrom } from "../parts.tsx";
import { hexOf, mainOf, resetRamp, setCorners, setMain, setRamp, setScheme, setSpacing, setTextSize } from "../state/controls.ts";
import { isChanged } from "../state/session.ts";
import { overrideOf, overrideText, parseOverrideText, sameValue, seedOf, setOverride, setSeed } from "../state/theme-edit.ts";
import { ColourField, ColourPlane, Palette, paletteOf, tidy } from "./color-picker.tsx";
import { ContrastReport } from "./contrast-report.tsx";
import type { EditProps } from "./edit-props.ts";
import { RedAdvice } from "./main-colour.tsx";
import { TokenDetail, TokenList, type TokenFilter } from "./token-editor.tsx";

export type AdvancedTab = "colours" | "sizes" | "tokens" | "checks";

const RAMPS: Readonly<Record<string, string>> = {
  brand: "Brand",
  neutral: "Neutral",
  red: "Red (danger)",
  amber: "Amber (warning)",
  green: "Green (success)",
  blue: "Blue (info)",
  violet: "Violet",
  orange: "Orange",
  teal: "Teal",
  pink: "Pink",
};
const STATUS: readonly [string, RuleId] = ["Only for a status with this meaning", "status-colour"];
const ADVICE: Readonly<Record<string, readonly [string, RuleId]>> = {
  brand: ["For the main button, the selected item, links and focus", "main-colour"],
  neutral: ["For backgrounds, lines and text", "background"],
  red: STATUS,
  amber: STATUS,
  green: STATUS,
  blue: STATUS,
};

export interface AdvancedPanelProps extends EditProps {
  readonly tab: AdvancedTab;
  readonly onTab: (tab: AdvancedTab) => void;
  readonly token: string | undefined;
  readonly onToken: (path: string | undefined) => void;
}

export function AdvancedPanel(props: AdvancedPanelProps) {
  const { derived, tab, onTab, onToken, token } = props;
  const [filter, setFilter] = useState<TokenFilter>({ query: "", tier: "semantic", edited: false });
  const failing = derived.contrast.filter((m) => !m.pass).length + derived.diagnostics.filter((d) => d.severity === "error" && d.rule !== "contrast").length;
  const part = (value: AdvancedTab, label: string, content: React.ReactNode) => (
    <TabsContent value={value} className="min-h-0 flex-1">
      {/* Another token starts at its top; the list keeps its place while its filters change. */}
      <ScrollArea key={value === "tokens" ? (token ?? "") : value} className="h-full" aria-label={label}>
        {/* Never wider than the panel, whatever a field would like. */}
        <div className="flex w-0 min-w-full flex-col gap-stack-md px-inset-md py-inset-sm">{content}</div>
      </ScrollArea>
    </TabsContent>
  );
  return (
    <Tabs value={tab} onValueChange={(next: unknown) => onTab(next as AdvancedTab)} className="flex min-h-0 flex-1 flex-col gap-0">
      <TabsList aria-label="Advanced" className="px-inset-xs">
        <TabsTrigger value="colours">Colours</TabsTrigger>
        <TabsTrigger value="sizes">Sizes and fonts</TabsTrigger>
        <TabsTrigger value="tokens">Tokens</TabsTrigger>
        <TabsTrigger value="checks" {...(failing > 0 ? { count: failing, countLabel: ["problem", "problems"] as const, countTone: "danger" as const } : {})}>
          Checks
        </TabsTrigger>
      </TabsList>
      {part("colours", "Colours", <Colours {...props} />)}
      {part("sizes", "Sizes and fonts", <Sizes {...props} />)}
      {part("tokens", "Tokens", token && derived.set.tokens.has(token) ? <TokenDetail {...props} token={token} onToken={onToken} /> : <TokenList {...props} filter={filter} onFilter={setFilter} onToken={onToken} />)}
      {part("checks", "Checks", <ContrastReport {...props} onToken={onToken} />)}
    </Tabs>
  );
}

const Started = ({ session, onReset }: EditProps) => <StartedFrom name={session.start.label} colour={mainOf(derive(session.start.theme).set)} changed={isChanged(session)} onReset={onReset} />;

function Colours(props: EditProps) {
  const { derived, session } = props;
  return (
    <>
      <Started {...props} />
      <Accordion defaultValue={["brand"]}>
        {Object.keys(derived.seeds.colors).map((ramp) => (
          <AccordionItem key={ramp} value={ramp}>
            <AccordionTrigger>
              <span className="flex min-w-0 items-center gap-inline-sm">
                <Dot colour={hexOf(derived.set, `color.${ramp}.9`)} />
                <span className="min-w-0 flex-1 truncate text-start">{RAMPS[ramp] ?? ramp}</span>
                {rampEdited(session, ramp) ? <Badge variant="accent">edited</Badge> : null}
                <span className="font-mono text-caption-1 text-fg-muted">{hexOf(derived.set, `color.${ramp}.9`)}</span>
              </span>
            </AccordionTrigger>
            <AccordionPanel>
              <Ramp {...props} ramp={ramp} label={RAMPS[ramp] ?? ramp} />
            </AccordionPanel>
          </AccordionItem>
        ))}
      </Accordion>
    </>
  );
}

const rampEdited = ({ now, start }: EditProps["session"], ramp: string) => !sameValue(seedOf(now.theme, ["colors", ramp]) ?? null, seedOf(start.theme, ["colors", ramp]) ?? null);

function Ramp({ session, derived, onEdit, ramp, label }: EditProps & { ramp: string; label: string }) {
  const { theme, typed } = session.now;
  const base = session.start.theme;
  const seed = derived.seeds.colors[ramp];
  if (!seed) return null;
  const hue = seed.hue ?? derived.seeds.colors["brand"]?.hue ?? 0;
  const solid = derived.set.tokens.get(`color.${ramp}.9`)?.value as { components?: readonly number[] } | undefined;
  const lightness = solid?.components?.[0] ?? 0.55;
  const hex = hexOf(derived.set, `color.${ramp}.9`);
  const write = (change: { hue?: number; chroma?: number; tint?: number }, key: string) => onEdit(setRamp(theme, ramp, change), label, { key: `${ramp}-${key}`, ...(ramp === "brand" ? { typed: null } : {}) });
  const pick = (colour: Oklch, key?: string) => {
    if (ramp !== "brand") return onEdit(setRamp(theme, ramp, tidy(colour.h, colour.c)), label, { key });
    const next = setMain(theme, base, colour);
    if (next) onEdit(next.theme, label, { typed: next.typed, key });
  };
  const advice = ADVICE[ramp];
  const gamut = derived.diagnostics.filter((d: Diagnostic) => d.rule === "gamut" && (d.token === `seeds.colors.${ramp}` || (d.token !== undefined && derived.set.tokens.get(d.token)?.ramp?.name === ramp)));
  const number = (name: string, value: number, max: number, step: number, key: "hue" | "chroma" | "tint") => (
    <Field className="min-w-0 flex-1">
      <FieldLabel>{name}</FieldLabel>
      <NumberInput size="small" min={0} max={max} step={step} format={{ maximumFractionDigits: key === "hue" ? 1 : 3, useGrouping: false }} value={value} onValueChange={(next) => next !== null && Number.isFinite(next) && write({ [key]: Math.min(max, Math.max(0, next)) }, key)} />
    </Field>
  );
  return (
    <div className="flex flex-col gap-stack-md">
      {advice ? (
        <div className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
          {ramp === "brand" && mainNearDanger(derived.set) ? <RedAdvice /> : <span>{advice[0]}</span>}
          <RuleHint id={advice[1]} about={label} />
        </div>
      ) : null}
      {ramp === "neutral" && seedOf(theme, ["colors", "neutral", "hue"]) === undefined ? <span className="text-caption-1 text-fg-muted">Follows the hue of Brand until it has its own</span> : null}
      <div className="flex gap-inline-sm">
        {number("Hue", Math.round(hue * 10) / 10, 360, 1, "hue")}
        {number("Chroma", Number(seed.chroma.toFixed(3)), 0.4, 0.005, "chroma")}
        {ramp === "neutral" ? number("Tint", Number((seed.tint ?? seed.chroma).toFixed(3)), 0.1, 0.001, "tint") : null}
      </div>
      <ColourField paste label="Paste a colour" value={hex} onColour={(colour) => pick(colour)} />
      <span className="text-caption-1 text-fg-muted">{ramp === "brand" ? `Kept as entered where text on it is readable${typed && typed !== hex ? `. Entered ${typed}` : ""}` : "Its hue and chroma are used; this colour keeps its own lightness"}</span>
      {gamut.map((d, index) => (
        <span key={index} className="text-caption-1 text-warning-fg">
          {d.message}
        </span>
      ))}
      <div className="flex flex-wrap gap-inline-sm">
        <Popover>
          <PopoverTrigger render={<Button appearance="secondary" size="small" />} aria-label={`More colours for ${label}`}>
            More colours…
          </PopoverTrigger>
          <PopoverContent side="right" align="start" style={{ width: 376 }}>
            <PopoverTitle>{label}</PopoverTitle>
            <div className="flex flex-col gap-stack-md pt-inset-xs">
              <Palette swatches={paletteOf(ramp === "neutral" ? "neutral" : "accent", ramp === "brand" ? 0.55 : lightness)} chosen={ramp === "brand" ? (typed ?? hex) : hex} onPick={(swatch) => pick(swatch)} />
              <ColourPlane value={{ l: lightness, c: seed.chroma, h: hue }} lightness={lightness} onPick={(colour) => pick(colour, `${ramp}-plane`)} />
            </div>
          </PopoverContent>
        </Popover>
        <Button appearance="secondary" size="small" disabled={!rampEdited(session, ramp)} onClick={() => onEdit(resetRamp(theme, base, ramp), `Reset ${label}`, ramp === "brand" ? { typed: null } : {})}>
          Reset {label}
        </Button>
      </div>
    </div>
  );
}

function FontField({ session, derived, onEdit, token, label }: EditProps & { token: string; label: string }) {
  const { theme } = session.now;
  const definition = derived.set.tokens.get(token);
  // The theme's font lists are the same in every mode.
  const standard = overrideText(definition?.value);
  const own = overrideOf(theme, token);
  const value = own === undefined ? standard : overrideText(own);
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [value]);
  const take = () => {
    if (draft === undefined) return;
    setDraft(undefined);
    const text = draft.trim();
    if (text !== value) onEdit(setOverride(theme, token, text === "" ? undefined : parseOverrideText("fontFamily", text)), label);
  };
  return (
    <Field className="w-full">
      <FieldLabel>{label}</FieldLabel>
      <Input className="font-mono" spellCheck={false} value={draft ?? value} onValueChange={setDraft} onBlur={take} onKeyDown={(event) => event.key === "Enter" && take()} />
    </Field>
  );
}

function Sizes(props: EditProps) {
  const { session, derived, onEdit } = props;
  const { theme } = session.now;
  const { seeds } = derived;
  const number = (label: string, value: number, min: number, max: number, write: (value: number) => void) => (
    <Field className="w-full">
      <div className="flex items-center justify-between gap-inline-sm">
        <FieldLabel>{label}</FieldLabel>
        <NumberInput className="shrink-0" style={{ width: 144 }} min={min} max={max} step={1} value={value} onValueChange={(next) => next !== null && Number.isFinite(next) && write(Math.min(max, Math.max(min, next)))} />
      </div>
    </Field>
  );
  const choice = <T extends string>(label: string, value: T, options: readonly (readonly [T, string])[], write: (value: T) => void, rule?: RuleId) => (
    <div className="flex flex-col gap-stack-xs">
      <div className="flex items-center gap-inline-xs text-body-1 text-fg">
        {label}
        {rule ? <RuleHint id={rule} about={label} /> : null}
      </div>
      <Choice full label={label} value={value} options={options} onChange={write} />
    </div>
  );
  return (
    <>
      <Started {...props} />
      {number("Radius in px", seeds.radius, 0, 32, (px) => onEdit(setCorners(theme, px), "Radius", { key: "corners" }))}
      {number("Body font size in px", seeds.fontSize, 11, 18, (px) => onEdit(setTextSize(theme, px), "Body font size", { key: "size" }))}
      <FontField {...props} token="font.sans" label="Interface font" />
      <FontField {...props} token="font.mono" label="Code font" />
      <Field className="w-full">
        <FieldDescription>Families in order, separated by commas. Inter and JetBrains Mono come with Byterygon UI; any other must be installed where the theme is used. Empty goes back to the standard list.</FieldDescription>
      </Field>
      {choice("Default colour scheme", seeds.colorScheme, [["light", "Light"], ["dark", "Dark"]], (value) => onEdit(setScheme(theme, value), "Default colour scheme"))}
      {choice("Default density", seeds.density, [["comfortable", "Comfortable"], ["compact", "Compact"]], (value) => onEdit(setSpacing(theme, value), "Default density"), "dense")}
      {choice("Contrast level", seeds.contrast.level, [["AA", "AA (4.5:1, 3:1)"], ["AAA", "AAA (7:1, 4.5:1)"]], (value) => onEdit(setSeed(theme, ["contrast", "level"], value), "Contrast level"))}
    </>
  );
}
