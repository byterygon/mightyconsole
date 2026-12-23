// One measured pair painted as a person sees it: the layers under it, its background, then its text
// or its outline, in a theme's own look.
import { type ContrastMeasurement, overStack } from "@byterygon/design-tokens";
import type { CSSProperties, ReactNode } from "react";
import type { Derived } from "../engine.ts";
import { Look } from "../parts.tsx";

export const cssVar = (path: string) => `var(--by-${path.replace(/\./g, "-")})`;

export function PairSample({ m, look, derived, text = "Aa", size = "small" }: { m: ContrastMeasurement; look: string; derived: Derived; text?: string; size?: "small" | "large" }) {
  const gradient = (path: string) => derived.set.tokens.get(path)?.type === "gradient";
  const paint = (path: string): CSSProperties => (gradient(path) ? { backgroundImage: cssVar(path), backgroundColor: cssVar("color.bg.canvas") } : { background: cssVar(path) });
  const inner =
    m.kind === "text" ? (
      <span className="px-inline-sm font-sans text-body-1-strong" style={{ color: cssVar(m.fg) }}>
        {text}
      </span>
    ) : (
      <span className={`block rounded-sm border-2 ${size === "large" ? "h-icon-lg w-2/3" : "size-icon-md"}`} style={{ borderColor: cssVar(m.fg) }} />
    );
  const nested = ["color.bg.canvas", ...overStack(m), m.bg].reduceRight<ReactNode>(
    (child, path) => (
      <span className="flex size-full items-center justify-center" style={paint(path)}>
        {child}
      </span>
    ),
    inner,
  );
  return (
    <Look look={look} mode={m.mode["theme"] === "dark" ? "dark" : "light"} aria-hidden="true" className="flex h-control-lg shrink-0 overflow-hidden rounded-md border border-border-subtle" style={{ width: size === "large" ? 132 : 56 }}>
      {nested}
    </Look>
  );
}
