// The basic panel: seven settings in everyday words. Each applies at once, shows what it is set to,
// and has its own reset once it differs from what the theme started from.
import { Slider } from "@/components/slider/slider";
import type { ReactNode } from "react";
import { derive } from "../engine.ts";
import { Choice, ControlHead, type RuleId, StartedFrom } from "../parts.tsx";
import { type Control, type Tone, controlChanged, fontOf, mainOf, resetControl, setCorners, setFont, setScheme, setSpacing, setTextSize, setTone, startsGrey, toneOf, toneSwatch } from "../state/controls.ts";
import { isChanged } from "../state/session.ts";
import { schemeOf, spacingOf } from "../state/view.ts";
import type { EditProps } from "./edit-props.ts";
import { MainColour } from "./main-colour.tsx";

const TONES: readonly (readonly [Tone, string])[] = [
  ["original", "Original"],
  ["grey", "Grey"],
  ["cool", "Cool"],
  ["warm", "Warm"],
  ["tinted", "Tinted"],
];

export function BasicPanel(props: EditProps) {
  const { session, derived, onEdit, onReset } = props;
  const { theme } = session.now;
  const { start, view } = session;
  const base = start.theme;
  const tone = toneOf(theme, base);
  const plain = startsGrey(base);

  const head = (control: Control, label: string, extra: { value?: string; rule?: RuleId } = {}) => (
    <ControlHead id={`studio-${control}`} label={label} {...extra} onReset={controlChanged(theme, base, control) ? () => onEdit(resetControl(theme, base, control), `Reset ${label.toLowerCase()}`) : undefined} />
  );
  const range = (control: "corners" | "size", label: string, value: number, min: number, max: number, set: (px: number) => void) => (
    <div className="flex flex-col gap-stack-xs">
      {head(control, label, { value: `${value} px` })}
      <Slider aria-label={label} min={min} max={max} step={1} value={Math.min(max, value)} onValueChange={(next) => set(Number(next))} />
    </div>
  );
  const row = (heading: ReactNode, control: ReactNode) => (
    <div className="flex items-center gap-inline-sm">
      {heading}
      <div className="shrink-0" style={{ width: 188 }}>
        {control}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-stack-md">
      <StartedFrom name={start.label} colour={mainOf(derive(base).set)} changed={isChanged(session)} onReset={onReset} />
      <MainColour {...props} />
      <div className="flex flex-col gap-stack-xs">
        {head("tone", "Background tone", { rule: "background" })}
        <div role="group" aria-label="Background tone" className="grid grid-flow-col auto-cols-fr gap-inline-sm">
          {TONES.filter(([id]) => id !== "original" || !plain).map(([id, label]) => {
            const [canvas, inset, solid] = toneSwatch(theme, base, id, view.mode);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={id === tone || (plain && tone === "original" && id === "grey")}
                onClick={() => onEdit(setTone(theme, base, id), "Background tone")}
                className="flex min-w-0 cursor-pointer flex-col gap-stack-xs rounded-md border border-border bg-transparent p-inline-xs text-caption-1 text-fg outline-none hover:bg-hover aria-pressed:border-fg aria-pressed:text-caption-1-strong focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:outline-offset-[var(--by-ring-offset)] focus-visible:outline-ring"
              >
                <span aria-hidden="true" className="h-icon-lg rounded-sm border border-border-subtle" style={{ background: `linear-gradient(90deg, ${canvas} 0 34%, ${inset} 34% 67%, ${solid} 67%)` }} />
                <span className="text-center">{label}</span>
              </button>
            );
          })}
        </div>
      </div>
      {range("corners", "Corners", derived.seeds.radius, 0, 16, (px) => onEdit(setCorners(theme, px), "Corners", { key: "corners" }))}
      {range("size", "Text size", derived.seeds.fontSize, 11, 18, (px) => onEdit(setTextSize(theme, px), "Text size", { key: "size" }))}
      <div className="flex flex-col gap-stack-xs">
        {head("font", "Font")}
        <Choice
          full
          label="Font"
          value={fontOf(theme)}
          options={[
            ["system", "System"],
            ["inter", "Inter"],
            ["code", "Code style"],
          ]}
          onChange={(font) => onEdit(setFont(theme, font), "Font")}
        />
      </div>
      {row(
        head("spacing", "Spacing", { rule: "dense" }),
        <Choice
          full
          label="Spacing"
          value={spacingOf(theme)}
          options={[
            ["comfortable", "Comfortable"],
            ["compact", "Compact"],
          ]}
          onChange={(spacing) => onEdit(setSpacing(theme, spacing), "Spacing")}
        />,
      )}
      {row(
        head("scheme", "Opens in"),
        <Choice
          full
          label="Opens in"
          value={schemeOf(theme)}
          options={[
            ["light", "Light"],
            ["dark", "Dark"],
          ]}
          onChange={(scheme) => onEdit(setScheme(theme, scheme), "Opens in")}
        />,
      )}
    </div>
  );
}
