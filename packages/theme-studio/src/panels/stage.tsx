// The preview: the theme under edit on whole sample screens. They are the real blocks of Byterygon UI
// with their sample data, drawn at the width of a small window and scaled down when there is less
// room, as one screen, in light and dark, or before and after.
import { type Block, blocks } from "@/blocks";
import { Switch } from "@/components/switch/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/tabs/tabs";
import { ToggleButton } from "@/components/toggle-button/toggle-button";
import { type MouseEvent, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Derived } from "../engine.ts";
import { Choice, Look, useLook } from "../parts.tsx";
import type { Session } from "../state/session.ts";
import { type View, schemeOf, spacingOf } from "../state/view.ts";
import { GalleryPane, SwatchBoard } from "./preview.tsx";
import { RuleMarks } from "./rule-marks.tsx";

/** Narrower than this a block takes its narrow layout, so it is scaled down instead; the table needs more to show its names. */
export const sampleWidth = (id: string) => (id === "block-table" ? 920 : 768);
const FIRST = blocks[0]!;
const THUMBNAIL_WIDTH = sampleWidth(FIRST.id);
export type Compare = "one" | "schemes" | "changes";
const COMPONENTS = "components";
const SWATCHES = "swatches";

/** A link in a sample leads nowhere: it would leave the page. */
const holdLinks = (event: MouseEvent) => {
  if (event.target instanceof Element && event.target.closest("a[href]")) event.preventDefault();
};

/** Memoised: a theme reaches a sample only through CSS, so an edit draws nothing again. */
const Sample = memo(function Sample({ block: { component: Shown, preview }, long }: { block: Block; long: boolean }) {
  return <Shown {...preview} contained long={long} />;
});

/** The width and height of an element, kept current. */
function useSize() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!element) return undefined;
    const read = () => setSize((now) => (now.width === element.clientWidth && now.height === element.clientHeight ? now : { width: element.clientWidth, height: element.clientHeight }));
    read();
    if (typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, [element]);
  return { ...size, element, ref: setElement };
}

export interface ScreenProps {
  readonly block: Block;
  readonly look: string;
  readonly view: View;
  readonly long?: boolean;
  readonly label?: string;
  /** Numbers for the design rules, worked out again when `version` changes. */
  readonly rules?: { readonly version: unknown; readonly quiet?: boolean } | undefined;
  readonly onScale?: (scale: number) => void;
}

/** One sample screen in a box, at least as wide as a small window and scaled to fit. */
export function Screen({ block, look, view, long = false, label, rules, onScale }: ScreenProps) {
  const { width, height, element, ref } = useSize();
  const scale = width === 0 ? 1 : Math.min(1, width / sampleWidth(block.id));
  useEffect(() => onScale?.(scale), [scale, onScale]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-stack-xs">
      {label ? (
        <span className="truncate text-caption-1-strong text-fg" title={label}>
          {label}
        </span>
      ) : null}
      <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-border">
        <Look
          look={look}
          mode={view.mode}
          density={view.density}
          data-studio-sample={block.id}
          onClick={holdLinks}
          className="absolute top-0 left-0 origin-top-left"
          style={width === 0 ? { width: "100%", height: "100%" } : { width: width / scale, height: height / scale, transform: scale === 1 ? undefined : `scale(${scale})` }}
        >
          <Sample block={block} long={long} />
        </Look>
        {rules && element ? <RuleMarks key={block.id} block={block} frame={element} scale={scale} version={`${String(rules.version)} ${width}x${height} ${long}`} quiet={rules.quiet ?? false} /> : null}
      </div>
    </div>
  );
}

/** A look on its table screen, small: a picture that takes no focus and no click. Drawn once it is near the view. */
export function Thumbnail({ look, theme }: { look: string; theme: Session["now"]["theme"] }) {
  const { width, element, ref } = useSize();
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !element) return undefined;
    const watch = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    watch.observe(element);
    return () => watch.disconnect();
  }, [seen, element]);
  useLook(look, seen ? theme : undefined);
  const scale = width === 0 ? 0.3 : width / THUMBNAIL_WIDTH;
  return (
    <div ref={ref} aria-hidden="true" inert className="relative overflow-hidden border-b border-border-subtle" style={{ aspectRatio: "2 / 1" }}>
      {seen ? (
        <Look look={look} mode={schemeOf(theme)} density={spacingOf(theme)} className="absolute top-0 left-0 origin-top-left" style={{ width: THUMBNAIL_WIDTH, height: THUMBNAIL_WIDTH / 2, transform: `scale(${scale})` }}>
          <Sample block={FIRST} long={false} />
        </Look>
      ) : null}
    </div>
  );
}

export interface StageProps {
  readonly session: Session;
  readonly derived: Derived;
  readonly advanced: boolean;
  readonly onMode: (mode: View["mode"]) => void;
}

export function Stage({ session, derived, advanced, onMode }: StageProps) {
  const [chosen, setShown] = useState<string>(FIRST.id);
  const [compare, setCompare] = useState<Compare>("one");
  const [rules, setRules] = useState(false);
  const [longNames, setLong] = useState(false);
  const [scale, setScale] = useState(1);
  const { now, start, view } = session;
  // Swatches and long names belong to Advanced.
  const shown = chosen === SWATCHES && !advanced ? FIRST.id : chosen;
  const long = longNames && advanced;
  const block = blocks.find(({ id }) => id === shown);
  useLook("now", now.theme, true);
  useLook("before", compare === "changes" ? start.theme : undefined);
  const lastBlock = useRef(FIRST.id as string);
  if (block) lastBlock.current = block.id;
  const onScale = useCallback((next: number) => setScale(next), []);

  const version = now.theme;
  const count = useRef({ version, n: 0 });
  if (count.current.version !== version) count.current = { version, n: count.current.n + 1 };
  const marks = (quiet = false) => (rules ? { version: `${count.current.n} ${view.mode} ${view.density}`, quiet } : undefined);
  const common = { long, onScale };

  return (
    <section aria-label="Preview" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Tabs value={block ? shown : null} onValueChange={(next: unknown) => typeof next === "string" && setShown(next)} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList aria-label="Sample screens" className="bg-surface px-inset-xs">
          {blocks.map(({ id, title }) => (
            <TabsTrigger key={id} value={id}>
              {title}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="flex shrink-0 flex-wrap items-center gap-inline-md px-inset-md pt-inset-xs">
          <Choice
            label="Preview"
            value={block ? compare : undefined}
            options={[
              ["one", "One screen"],
              ["schemes", "Light and dark"],
              ["changes", "Before and after"],
            ]}
            onChange={(next) => {
              setCompare(next);
              if (!block) setShown(lastBlock.current);
            }}
          />
          {(compare === "schemes" && block) || shown === SWATCHES ? null : (
            <Choice
              label="Light and dark"
              value={view.mode}
              options={[
                ["light", "Light"],
                ["dark", "Dark"],
              ]}
              onChange={onMode}
            />
          )}
          {block ? (
            <label className="flex items-center gap-inline-sm text-caption-1 text-fg">
              <Switch checked={rules} onCheckedChange={setRules} />
              Show rules
            </label>
          ) : null}
          {/* Close to full size it says nothing and only pushes the row onto a second line. */}
          {block && scale < 0.85 ? <span className="text-caption-1 text-fg-muted">Shown at {Math.round(scale * 100)} %</span> : null}
          <span className="ms-auto flex items-center gap-inline-xs">
            {advanced && block ? (
              <ToggleButton appearance="subtle" size="small" pressed={longNames} onPressedChange={setLong}>
                Long names
              </ToggleButton>
            ) : null}
            {advanced ? (
              <ToggleButton appearance="subtle" size="small" pressed={shown === SWATCHES} onPressedChange={(on) => setShown(on ? SWATCHES : lastBlock.current)}>
                Swatches
              </ToggleButton>
            ) : null}
            <ToggleButton appearance="subtle" size="small" pressed={shown === COMPONENTS} onPressedChange={(on) => setShown(on ? COMPONENTS : lastBlock.current)}>
              All components
            </ToggleButton>
          </span>
        </div>
        {rules && block ? <p className="px-inset-md pt-inline-sm text-caption-1 text-fg-muted">Point at a number or press it to read its rule</p> : null}
        {block ? (
          <TabsContent value={shown} className="flex min-h-0 flex-1 gap-gap-md px-inset-md pt-inset-xs pb-inset-md">
            {compare === "one" ? <Screen key="now" block={block} look="now" view={view} rules={marks()} {...common} /> : null}
            {compare === "schemes" ? (
              <>
                <Screen key="light" block={block} look="now" view={{ ...view, mode: "light" }} label="Light" rules={marks()} {...common} />
                <Screen key="dark" block={block} look="now" view={{ ...view, mode: "dark" }} label="Dark" rules={marks(true)} {...common} />
              </>
            ) : null}
            {compare === "changes" ? (
              <>
                <Screen key="before" block={block} look="before" view={{ mode: view.mode, density: spacingOf(start.theme) }} label={`Before, ${start.label}`} rules={marks(true)} {...common} />
                <Screen key="after" block={block} look="now" view={view} label="After" rules={marks()} {...common} />
              </>
            ) : null}
          </TabsContent>
        ) : (
          <div className="min-h-0 flex-1 px-inset-md pt-inset-xs pb-inset-md">
            {shown === SWATCHES ? (
              <div role="region" aria-label="Swatches" tabIndex={0} className="h-full overflow-y-auto">
                <SwatchBoard set={derived.set} />
              </div>
            ) : (
              <GalleryPane mode={view.mode} density={view.density} />
            )}
          </div>
        )}
      </Tabs>
    </section>
  );
}
