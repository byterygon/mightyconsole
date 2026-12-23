// Small parts the Studio's panels share: the theme a piece of the screen is drawn in, a row of
// choices, a heading over a control with its rule and its reset, and one place to say "done".
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { Icon } from "@/components/icon/icon";
import { InfoHint } from "@/components/info-hint/info-hint";
import { ToggleGroup, ToggleGroupItem } from "@/components/toggle-group/toggle-group";
import { ArrowCounterclockwise } from "@/lib/icons";
import { type ComponentProps, type ReactNode, createContext, useContext, useLayoutEffect, useMemo } from "react";
import { LOOK_ATTRIBUTE, lookCss } from "./engine.ts";
import { RULES } from "./rules.generated.ts";
import type { ThemeDoc } from "./state/theme-edit.ts";

/** The `<style>` of the theme under edit, for tests and tools that look for it. */
export const THEME_STYLE_ATTRIBUTE = "data-studio-theme";

/**
 * Declares a theme's tokens for the elements that carry its look (engine.ts), in the document's head
 * and before the browser paints. In the head, because the editor and the terminal read their colours
 * again when a style there changes; gone again when the part that needs it is.
 */
export function useLook(look: string, theme: ThemeDoc | undefined, live = false): void {
  const css = useMemo(() => (theme ? lookCss(theme, look) : ""), [theme, look]);
  useLayoutEffect(() => {
    if (css === "") return undefined;
    const style = document.createElement("style");
    style.dataset["studioStyle"] = look;
    if (live) style.setAttribute(THEME_STYLE_ATTRIBUTE, "");
    document.head.append(style);
    return () => style.remove();
    // The element stays while its text changes, so nothing is unstyled for a moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, live, css === ""]);
  useLayoutEffect(() => {
    const style = document.head.querySelector<HTMLStyleElement>(`style[data-studio-style="${look}"]`);
    if (style && style.textContent !== css) style.textContent = css;
  }, [look, css]);
}

/** An element drawn in one theme, one of light and dark, and one spacing. */
export function Look({ look, mode, density = "comfortable", ...props }: { look: string; mode: "light" | "dark"; density?: "comfortable" | "compact" } & ComponentProps<"div">) {
  return <div {...{ [LOOK_ATTRIBUTE]: look }} data-theme={mode} data-density={density} {...props} />;
}

export interface ChoiceProps<T extends string> {
  readonly label: string;
  readonly value: T | undefined;
  readonly options: readonly (readonly [T, ReactNode])[];
  readonly onChange: (value: T) => void;
  /** Fills the width in equal parts. */
  readonly full?: boolean;
  readonly size?: "small" | "medium";
}

/** One of a few choices, all in view. */
export function Choice<T extends string>({ label, value, options, onChange, full = false, size = "small" }: ChoiceProps<T>) {
  return (
    <ToggleGroup aria-label={label} size={size} className={full ? "w-full" : ""} value={value === undefined ? [] : [value]} onValueChange={(next: unknown[]) => next[0] !== undefined && onChange(next[0] as T)}>
      {options.map(([option, text]) => (
        <ToggleGroupItem key={option} value={option} className={full ? "min-w-0 flex-1" : ""}>
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export type RuleId = keyof typeof RULES;
export const ruleOf = (id: string) => (id in RULES ? { ...RULES[id as RuleId].en, section: RULES[id as RuleId].section } : undefined);

export function RuleText({ id }: { id: RuleId }) {
  const { title, text, section } = ruleOf(id)!;
  return (
    <span className="flex flex-col gap-stack-xs">
      <span className="text-body-1-strong">{title}</span>
      <span>{text}</span>
      <span className="text-caption-1 text-fg-muted">Advice from the UI guidelines, §{section}</span>
    </span>
  );
}

/** The design rule of a control, behind an info icon. */
export const RuleHint = ({ id, about }: { id: RuleId; about: string }) => (
  <InfoHint label={`Design rule: ${about}`} side="right">
    <RuleText id={id} />
  </InfoHint>
);

export interface ControlHeadProps {
  readonly id: string;
  readonly label: string;
  readonly value?: string | undefined;
  readonly rule?: RuleId | undefined;
  /** Set when the control differs from what the theme started from. */
  readonly onReset?: (() => void) | undefined;
}

export function ControlHead({ id, label, value, rule, onReset }: ControlHeadProps) {
  return (
    <div className="flex h-control-sm min-w-0 flex-1 items-center gap-inline-sm">
      <span id={id} className="text-body-1 text-fg">
        {label}
      </span>
      {value === undefined ? null : <span className="text-body-1 tabular-nums text-fg-muted">{value}</span>}
      {rule ? <RuleHint id={rule} about={label} /> : null}
      {onReset ? (
        <IconButton aria-label={`Reset: ${label}`} title={`Reset: ${label}`} size="small" className="ms-auto" onClick={onReset}>
          <Icon icon={ArrowCounterclockwise} />
        </IconButton>
      ) : null}
    </div>
  );
}

/** A small square of one colour. */
export const Dot = ({ colour }: { colour: string }) => <span aria-hidden="true" className="inline-block size-icon-md shrink-0 rounded-sm border border-border" style={{ background: colour }} />;

/** The look or the file a theme started from, with Reset. */
export function StartedFrom({ name, colour, changed, onReset }: { name: string; colour: string; changed: boolean; onReset: () => void }) {
  return (
    <div className="flex items-center gap-inline-md border-b border-border-subtle pb-inset-xs">
      <Dot colour={colour} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-caption-1 text-fg-muted">Started from</span>
        <span className="truncate text-body-1-strong text-fg" title={name}>
          {name}
        </span>
      </div>
      <Button size="small" appearance="secondary" disabled={!changed} onClick={onReset}>
        Reset
      </Button>
    </div>
  );
}

/** Says that something is done, with a way back when there is one. */
export type Notify = (title: string, options?: { undo?: () => void; type?: "success" | "warning" | "danger" | "info" }) => void;
export const NotifyContext = createContext<Notify>(() => {});
export const useNotify = () => useContext(NotifyContext);

/** Copies text; falls back to a selected textarea where the Clipboard API is missing or refused. */
export async function copyText(text: string, doc: Document = document): Promise<boolean> {
  try {
    await doc.defaultView?.navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = doc.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    // Inside an open dialog, which keeps the focus to itself.
    const parent = doc.activeElement?.closest("[role=dialog]") ?? doc.body;
    parent.append(area);
    area.select();
    let ok = false;
    try {
      ok = doc.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** Saves text as a file, from a blob URL: it works from file:// and sends nothing. */
export function downloadText(content: string, name: string, type: string, doc: Document = document): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  doc.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
