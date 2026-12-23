// Picking a colour by eye: a palette of ready colours, a field of every colour, and a text field
// that takes a pasted #hex, rgb() or oklch(). The colour maths (OKLCH to sRGB, gamut, parsing) is the
// engine's. The main colour is written as picked (state/controls.ts); every other colour of a theme is
// a ramp that keeps its own lightness, so of a picked colour only hue and chroma are used.
//
// Studio-only for now: Base UI has no colour picker, and no other Byterygon app needs one yet.
import { type Oklch, maxChroma, oklchToDisplayRgb, oklchToHex, parseColorInput } from "@byterygon/design-tokens";
import { Field, FieldLabel } from "@/components/field/field";
import { Icon } from "@/components/icon/icon";
import { Input } from "@/components/input/input";
import { ErrorCircle } from "@/lib/icons";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

/** The largest chroma the field of colours offers (the engine accepts 0.4; sRGB rarely shows more than 0.32). */
export const PICKER_MAX_CHROMA = 0.32;
const PLANE_WIDTH = 344;
const PLANE_HEIGHT = 108;
const focus = "outline-none focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:outline-offset-[var(--by-ring-offset)] focus-visible:outline-ring";

const HUES = ["pink red", "orange", "amber", "olive", "green", "emerald", "teal", "sky blue", "blue", "violet", "purple", "pink"];
const STRENGTHS = [
  ["Soft", 0.07],
  ["Medium", 0.12],
  ["Strong", 0.17],
] as const;
const TINTS = [
  ["Grey", 0],
  ["Faint", 0.012],
  ["Light", 0.025],
  ["Clear", 0.04],
] as const;

export type PaletteKind = "accent" | "neutral";
export interface Swatch extends Oklch {
  readonly name: string;
}

/** Ready colours at one lightness: 12 hues, in three strengths for an accent and four faint ones for a neutral. */
export function paletteOf(kind: PaletteKind, lightness: number): Swatch[] {
  return (kind === "neutral" ? TINTS : STRENGTHS).flatMap(([strength, chroma]) =>
    HUES.map((hue, i) => {
      const h = i * 30 + 15;
      return { name: `${strength} ${hue}`, l: lightness, c: Math.min(chroma, maxChroma(lightness, h)), h };
    }),
  );
}

/** Hue to one decimal (Aurora's 282.5 stays 282.5), chroma to three: a seed as shown and written. */
export const tidy = (hue: number, chroma: number) => ({ hue: Math.round((((hue % 360) + 360) % 360) * 10) / 10, chroma: Number(Math.min(PICKER_MAX_CHROMA, Math.max(0, chroma)).toFixed(3)) });

export function Palette({ swatches, chosen, onPick }: { swatches: readonly Swatch[]; chosen: string; onPick: (swatch: Swatch) => void }) {
  return (
    <div role="group" aria-label="Ready colours" className="grid gap-inline-xs" style={{ gridTemplateColumns: "repeat(12, minmax(0, 1fr))" }}>
      {swatches.map((swatch) => {
        const hex = oklchToHex(swatch);
        return (
          <button
            key={swatch.name}
            type="button"
            aria-label={swatch.name}
            title={swatch.name}
            aria-pressed={hex === chosen}
            onClick={() => onPick(swatch)}
            className={`h-icon-lg cursor-pointer rounded-sm border border-border-subtle p-0 aria-pressed:border-2 aria-pressed:border-fg ${focus}`}
            style={{ background: hex }}
          />
        );
      })}
    </div>
  );
}

/** Every colour at one lightness: hues from left to right, stronger towards the top. */
export function ColourPlane({ value, lightness, onPick }: { value: Oklch; lightness: number; onPick: (colour: Oklch) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return; // jsdom
    const image = context.createImageData(PLANE_WIDTH, PLANE_HEIGHT);
    for (let x = 0; x < PLANE_WIDTH; x += 1) {
      const h = (x / PLANE_WIDTH) * 360;
      const most = maxChroma(lightness, h);
      for (let y = 0; y < PLANE_HEIGHT; y += 1) {
        const rgb = oklchToDisplayRgb({ l: lightness, c: (1 - y / (PLANE_HEIGHT - 1)) * most, h });
        image.data.set([rgb.r * 255, rgb.g * 255, rgb.b * 255, 255], (y * PLANE_WIDTH + x) * 4);
      }
    }
    context.putImageData(image, 0, 0);
  }, [lightness]);

  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = Math.min(0.999, Math.max(0, (event.clientX - box.left) / box.width));
    const y = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
    onPick({ l: lightness, c: (1 - y) * maxChroma(lightness, x * 360), h: x * 360 });
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.shiftKey ? 10 : 2;
    const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by / 400], ArrowDown: [0, -by / 400] }[event.key];
    if (!move) return;
    event.preventDefault();
    const h = (value.h + move[0]! + 360) % 360;
    onPick({ l: lightness, c: Math.min(maxChroma(lightness, h), Math.max(0.005, value.c + move[1]!)), h });
  };
  const most = maxChroma(lightness, value.h) || 1;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Any colour, stronger towards the top"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(value.h)}
      aria-valuetext={oklchToHex(value)}
      className={`relative w-full cursor-crosshair touch-none overflow-hidden rounded-md border border-border ${focus}`}
      style={{ height: PLANE_HEIGHT }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        pick(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) pick(event);
      }}
      onKeyDown={keys}
    >
      <canvas ref={canvas} width={PLANE_WIDTH} height={PLANE_HEIGHT} aria-hidden="true" className="block size-full" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute size-icon-sm -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-fg-on-accent shadow-raised"
        style={{ left: `clamp(9px, ${(value.h / 360) * 100}%, calc(100% - 9px))`, top: `clamp(9px, ${(1 - Math.min(1, value.c / most)) * 100}%, calc(100% - 9px))`, background: oklchToHex(value) }}
      />
    </div>
  );
}

export interface ColourFieldProps {
  /** What the field shows while nobody types in it. */
  readonly value: string;
  readonly label: string;
  readonly labelledBy?: string;
  /** Beside the field: a swatch, a button. */
  readonly before?: ReactNode;
  readonly after?: ReactNode;
  readonly width?: number;
  /** Clears itself after a colour was taken (a field to paste into, not one that shows a value). */
  readonly paste?: boolean;
  readonly onColour: (colour: Oklch, text: string) => void;
}

/** A colour as text. It is taken when a person leaves the field or presses Enter; a text that is no colour stays, with the reason. */
export function ColourField({ value, label, labelledBy, before, after, width, paste = false, onColour }: ColourFieldProps) {
  const [draft, setDraft] = useState<string>();
  const [bad, setBad] = useState(false);
  const error = `${useId()}-error`;
  // Another colour from elsewhere (a swatch, undo) replaces a text that was refused.
  useEffect(() => {
    setDraft(undefined);
    setBad(false);
  }, [value]);
  const take = () => {
    if (draft === undefined) return;
    const text = draft.trim();
    if (text === "" || text === value) {
      setDraft(undefined);
      setBad(false);
      return;
    }
    const colour = parseColorInput(text);
    setBad(!colour);
    if (!colour) return;
    setDraft(undefined);
    onColour(colour, text);
  };
  return (
    <Field invalid={bad} className="w-full">
      {paste ? <FieldLabel>{label}</FieldLabel> : null}
      <div className="flex items-center gap-inline-sm">
        {before}
        <Input
          {...(paste ? {} : labelledBy ? { "aria-labelledby": labelledBy } : { "aria-label": label })}
          className="min-w-0 font-mono"
          style={width === undefined ? undefined : { width }}
          spellCheck={false}
          autoComplete="off"
          placeholder={paste ? "#0e7490, rgb() or oklch()" : undefined}
          value={draft ?? (paste ? "" : value)}
          {...(bad ? { "aria-describedby": error } : {})}
          onValueChange={(text: string) => {
            setDraft(text);
            if (bad) setBad(false);
          }}
          onBlur={take}
          onKeyDown={(event) => {
            if (event.key === "Enter") take();
          }}
        />
        {after}
      </div>
      {bad ? (
        <span id={error} role="alert" className="flex items-center gap-inline-xs text-caption-1 text-danger-fg">
          <Icon icon={ErrorCircle} filled />
          Should be a colour code such as #2b69e4
        </span>
      ) : null}
    </Field>
  );
}
