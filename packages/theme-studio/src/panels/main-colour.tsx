// The main colour: a code, eight ready colours, and More colours for the rest. It is kept as entered
// wherever the engine can (TSK-363); where it cannot, the panel says which colour is shown and why.
import { type Oklch, mainNearDanger, parseColorInput } from "@byterygon/design-tokens";
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/popover/popover";
import { ChevronRight, Dismiss, Info } from "@/lib/icons";
import { useMemo, useState } from "react";
import { ControlHead, Dot, ruleOf } from "../parts.tsx";
import { READY_COLOURS, controlChanged, looksSame, mainOf, movedToRead, resetControl, setMain, shadeOf } from "../state/controls.ts";
import { ColourField, ColourPlane, Palette, paletteOf } from "./color-picker.tsx";
import type { EditProps } from "./edit-props.ts";

/** Lightness the palette and the field of colours are drawn at. */
const PALETTE_LIGHTNESS = 0.55;

/** Grey advice, never the red or orange of a warning: it blocks nothing. */
export const RedAdvice = () => (
  <span data-advice="main-colour-red" className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
    <Icon icon={Info} />
    {ruleOf("main-colour-red")!.text}
  </span>
);

export function MainColour({ session, derived, onEdit }: EditProps) {
  const { theme, typed } = session.now;
  const base = session.start.theme;
  const main = mainOf(derived.set);
  const [open, setOpen] = useState(false);
  const moved = typed !== null && !looksSame(typed, main);
  const shade = moved ? undefined : shadeOf(derived.set);
  const near = useMemo(() => mainNearDanger(derived.set), [derived.set]);
  const shown = typed ?? main;

  const pick = (colour: Oklch | string, key?: string) => {
    const next = setMain(theme, base, colour);
    if (next) onEdit(next.theme, "Main colour", { typed: next.typed, key });
  };
  const line = moved ? (
    <span className="flex items-center gap-inline-sm text-caption-1 text-fg-muted">
      <Dot colour={main} />
      {movedToRead(theme, typed) ? `Shown as ${main} so text on it is readable` : `Shown as ${main}, the closest a theme can have`}
    </span>
  ) : shade ? (
    <span className="flex items-center gap-inline-sm text-caption-1 text-fg-muted">
      <Dot colour={shade} />
      Kept on buttons. In light, outlines use {shade}
    </span>
  ) : null;

  const current = parseColorInput(main) ?? { l: PALETTE_LIGHTNESS, c: 0, h: 0 };
  const lightness = Math.min(0.7, Math.max(0.45, current.l));
  return (
    <div className="flex flex-col gap-stack-xs">
      <ControlHead id="studio-main" label="Main colour" rule="main-colour" onReset={controlChanged(theme, base, "main") ? () => onEdit(resetControl(theme, base, "main"), "Reset main colour", { typed: null }) : undefined} />
      <Popover open={open} onOpenChange={setOpen}>
        <ColourField
          label="Main colour"
          labelledBy="studio-main"
          value={shown}
          width={112}
          onColour={(colour) => pick(colour)}
          before={<span aria-hidden="true" data-main-swatch className="size-control-md shrink-0 rounded-md border border-border" style={{ background: main }} />}
          after={<PopoverTrigger render={<Button appearance="subtle" size="small" />}>More colours…</PopoverTrigger>}
        />
        <PopoverContent side="right" align="start" aria-label="Main colour" style={{ width: 376 }}>
          <div className="flex items-center justify-between gap-inline-sm">
            <PopoverTitle>Main colour</PopoverTitle>
            <PopoverClose render={<IconButton aria-label="Close" size="small" />}>
              <Icon icon={Dismiss} />
            </PopoverClose>
          </div>
          <div className="flex flex-col gap-stack-md pt-inset-xs">
            <Palette swatches={paletteOf("accent", PALETTE_LIGHTNESS)} chosen={shown} onPick={(swatch) => pick(swatch)} />
            <ColourPlane value={current} lightness={lightness} onPick={(colour) => pick(colour, "main-plane")} />
            <ColourField label="Colour code" value={shown} onColour={(colour) => pick(colour)} before={<span aria-hidden="true" className="size-control-md shrink-0 rounded-md border border-border" style={{ background: main }} />} />
            {moved ? <Pair a={[typed, "Entered"]} b={[main, "Shown"]} arrow /> : shade ? <Pair a={[main, "Buttons"]} b={[shade, "Outlines and switches, in light"]} /> : null}
            {line}
          </div>
        </PopoverContent>
      </Popover>
      {line}
      {near ? <RedAdvice /> : line ? null : <span className="text-caption-1 text-fg-muted">For the main button, the selected item, links and focus</span>}
      <div role="group" aria-label="Ready main colours" className="flex gap-inline-sm pt-inline-xs">
        {READY_COLOURS.map(([hex, name]) => (
          <button
            key={hex}
            type="button"
            aria-label={name}
            title={name}
            aria-pressed={looksSame(shown, hex)}
            onClick={() => pick(hex)}
            className="size-control-sm cursor-pointer rounded-full border border-border-subtle p-0 outline-none aria-pressed:outline-2 aria-pressed:outline-offset-2 aria-pressed:outline-fg aria-pressed:outline-solid focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:outline-offset-[var(--by-ring-offset)] focus-visible:outline-ring"
            style={{ background: hex }}
          />
        ))}
      </div>
    </div>
  );
}

function Pair({ a, b, arrow = false }: { a: readonly [string, string]; b: readonly [string, string]; arrow?: boolean }) {
  const side = ([colour, label]: readonly [string, string]) => (
    <span className="flex min-w-0 flex-1 flex-col gap-stack-xs">
      <span aria-hidden="true" className="h-control-sm rounded-md border border-border" style={{ background: colour }} />
      <span className="text-caption-1 text-fg-muted">{label}</span>
    </span>
  );
  return (
    <div className="flex items-center gap-inline-sm">
      {side(a)}
      {arrow ? <Icon icon={ChevronRight} tone="muted" /> : null}
      {side(b)}
    </div>
  );
}
