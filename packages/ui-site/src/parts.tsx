// Small parts the pages share.
import { type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { ToggleGroup, ToggleGroupItem } from "@/components/toggle-group/toggle-group";
import { CheckmarkCircle, ChevronRight, Copy, ErrorCircle } from "@/lib/icons";
import { BY_TITLE } from "./data.ts";
import type { DrawnRule } from "./drawn-rules.tsx";
import { useSite } from "./site.ts";
import { Stage } from "./stage.tsx";

export function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <ToggleGroup
      aria-label={label}
      size="small"
      value={[String(value)]}
      onValueChange={(next: unknown[]) => {
        const chosen = options.find(([option]) => String(option) === next[0]);
        if (chosen) onChange(chosen[0]);
      }}
    >
      {options.map(([option, text]) => (
        <ToggleGroupItem key={option} value={String(option)}>
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Light or dark, and the spacing, of every example and block. */
export function StageChoices({ what }: { what: string }) {
  const { mode, density, set } = useSite();
  return (
    <>
      <Choice label={`${what} in light or dark`} value={mode} options={[["light", "Light"], ["dark", "Dark"]]} onChange={(next) => set({ mode: next })} />
      <Choice label={`Spacing of the ${what.toLowerCase()}`} value={density} options={[["comfortable", "Comfortable"], ["compact", "Compact"]]} onChange={(next) => set({ density: next })} />
    </>
  );
}

/** A page: an optional list on the left, the column, and an optional list of its sections. */
export function Page({ side, toc, wide = false, children }: { side?: ReactNode; toc?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <>
      {side}
      <div className="s-scroll" data-scroll="">
        <div className="s-cols">
          <div className={wide ? "s-page s-wide" : "s-page"}>{children}</div>
          {toc}
        </div>
      </div>
    </>
  );
}

export const Section = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section className="s-sec" id={`s-${id}`}>
    <h2 className="s-h2">{title}</h2>
    {children}
  </section>
);

export const Chip = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="s-chip" href={href}>
    {children}
  </a>
);

export const Details = ({ summary, open = false, children }: { summary: string; open?: boolean; children: ReactNode }) => (
  <details className="s-det" open={open}>
    <summary>
      <Icon icon={ChevronRight} />
      {summary}
    </summary>
    <div>{children}</div>
  </details>
);

export function ComponentLink({ title }: { title: string }) {
  const component = BY_TITLE.get(title);
  return component ? <a href={`#/components/${component.name}`}>{title}</a> : <>{title}</>;
}

/** One line of the guidelines: `code` and **bold**; a component's name and a § reference become links. */
export function Line({ text, links = true }: { text: string; links?: boolean }) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .split(/(`[^`]+`|§\d+(?:\.\d+)?)/)
    .map((part, i) => {
      if (part.startsWith("`")) {
        const name = part.slice(1, -1);
        if (BY_TITLE.has(name)) return links ? <ComponentLink key={i} title={name} /> : name;
        return links ? <code key={i}>{name}</code> : name;
      }
      if (links && /^§\d/.test(part)) {
        return (
          <a key={i} href={`#/rules/${part.slice(1)}`}>
            {part}
          </a>
        );
      }
      return part;
    });
}

// ---------------------------------------------------------------------------------------------
// Copying

/** Puts text on the clipboard; false when the browser refuses both ways. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Refused, or no clipboard here: the older way, which a click still allows.
  }
  const back = document.activeElement;
  const area = Object.assign(document.createElement("textarea"), { value: text });
  area.className = "sr-only";
  document.body.append(area);
  area.select();
  let done = false;
  try {
    done = document.execCommand("copy");
  } catch {
    done = false;
  }
  area.remove();
  if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  return done;
}

const selectText = (element: HTMLElement | null) => {
  if (!element) return;
  element.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(element);
  getSelection()?.removeAllRanges();
  getSelection()?.addRange(range);
};

const CopyFailed = () => (
  <span role="alert" className="flex items-center gap-inline-sm text-caption-1 text-danger-fg">
    <Icon icon={ErrorCircle} filled />
    Unable to copy. The text is selected, press Ctrl+C.
  </span>
);

const TOKENS = /(\/\*[\s\S]*?\*\/|(?:^|(?<=\s))\/\/[^\n]*)|("[^\n"]*"|`[^`]*`)|\b(import|from|export|function|return|const|let|type|interface|if|else|new|as|typeof|extends)\b/g;
/** Comments, strings and keywords of a piece of code in their colours. */
function coloured(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of code.matchAll(TOKENS)) {
    out.push(code.slice(at, match.index));
    out.push(
      <span key={match.index} className={match[1] ? "s-c" : match[2] ? "s-s" : "s-k"}>
        {match[0]}
      </span>,
    );
    at = match.index + match[0].length;
  }
  return [...out, code.slice(at)];
}

/** Code with its name and Copy. Long code starts cut. */
export function CodeBox({ name, code, cut = 12 }: { name: string; code: string; cut?: number }) {
  const { toast } = useSite();
  const text = code.trimEnd();
  const lines = text.split("\n").length;
  const [open, setOpen] = useState(lines <= cut + 2);
  const [failed, setFailed] = useState(false);
  const pre = useRef<HTMLPreElement>(null);
  const copy = async () => {
    const done = await copyText(text);
    setFailed(!done);
    if (done) return toast("Copied");
    setOpen(true);
    selectText(pre.current);
  };
  return (
    <div className={open ? "s-code" : "s-code s-cut"}>
      <header>
        <span className="min-w-0 flex-1 truncate font-mono">{name}</span>
        <Button appearance="subtle" size="small" aria-label={`Copy ${name}`} onClick={() => void copy()}>
          <Icon icon={Copy} />
          Copy
        </Button>
      </header>
      <pre ref={pre} tabIndex={0} aria-label={name}>
        <code>{coloured(text)}</code>
      </pre>
      {open ? null : (
        <button
          type="button"
          className="s-more"
          onClick={() => {
            setOpen(true);
            pre.current?.focus();
          }}
        >
          Show all {lines} lines
        </button>
      )}
      {failed ? (
        <div className="border-t border-border-muted bg-surface px-inset-sm py-inset-xs">
          <CopyFailed />
        </div>
      ) : null}
    </div>
  );
}

/** The page's main button: copies the command that installs a component or a block. */
export function CopyInstall({ command }: { command: string }) {
  const { toast } = useSite();
  const [failed, setFailed] = useState(false);
  const shown = useRef<HTMLElement>(null);
  const copy = async () => {
    const done = await copyText(command);
    setFailed(!done);
    if (done) toast("Copied");
    else requestAnimationFrame(() => selectText(shown.current));
  };
  return (
    <div className="flex shrink-0 flex-col items-end gap-stack-xs">
      <Button appearance="primary" onClick={() => void copy()}>
        <Icon icon={Copy} />
        Copy install command
      </Button>
      {failed ? (
        <>
          <code ref={shown} tabIndex={-1} className="font-mono text-caption-1">
            {command}
          </code>
          <CopyFailed />
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Drawn rules

/** One side of a drawn rule. A picture: nothing in it can be pressed. */
export function DrawnSide({ of, good }: { of: DrawnRule; good: boolean }) {
  const { picture, why } = good ? of.good : of.bad;
  return (
    <figure className={good ? undefined : "s-bad"}>
      <Stage inert>{picture}</Stage>
      <figcaption>
        <Icon icon={good ? CheckmarkCircle : ErrorCircle} filled tone={good ? "success" : "danger"} />
        <span>
          <strong className="text-body-1-strong">{good ? "Right" : "Wrong"}.</strong> {why}
        </span>
      </figcaption>
    </figure>
  );
}

export const Drawn = ({ of }: { of: DrawnRule }) => (
  <div className="flex flex-col gap-stack-sm">
    <div className="flex items-center gap-inline-md">
      <h3 className="s-h3">{of.title}</h3>
      <span className="s-link text-caption-1">
        <a href={`#/rules/${of.rule}`}>Rule {of.rule}</a>
      </span>
    </div>
    <div className="s-rw">
      <DrawnSide of={of} good />
      <DrawnSide of={of} good={false} />
    </div>
  </div>
);
