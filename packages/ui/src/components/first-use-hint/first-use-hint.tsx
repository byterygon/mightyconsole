import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useId, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/button/button";
import { popoverClasses, popoverOffset, popoverStyle } from "@/components/popover/popover";
import { cn } from "@/lib/cn";
import { usePopupContainer, useThemeScope } from "@/lib/theme-scope";
import { useUiStrings } from "@/lib/ui-strings";

// Points once at a new or changed behaviour (docs/design/guidelines.md §4.12): a popover with an
// arrow, anchored to the element the app passes, open as soon as it renders. Closing it in any way
// (its one button, Escape, a press outside) dismisses it for good: the dismissal is kept in this
// browser's localStorage under the app's id, and in memory where storage is refused (private
// mode). It has no trigger, so focus or hover on the target never opens it, and it does not take
// focus when it appears. On Base UI's Popover parts, with Popover's look.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const firstUseHintVariants = {} as const;

const classes = {
  // A tip, not a panel: the arrow sits half outside the popup, its two outer edges drawn as the popup's hairline.
  arrow: [
    "size-inset-sm rotate-45 border-border-subtle bg-overlay",
    "data-[side=bottom]:-top-inline-xs data-[side=bottom]:border-t data-[side=bottom]:border-l",
    "data-[side=top]:-bottom-inline-xs data-[side=top]:border-r data-[side=top]:border-b",
    "data-[side=right]:-left-inline-xs data-[side=right]:border-b data-[side=right]:border-l",
    "data-[side=left]:-right-inline-xs data-[side=left]:border-t data-[side=left]:border-r",
  ],
  title: "text-body-1-strong text-fg",
  body: "line-clamp-5 text-body-1 text-fg",
  actions: "flex justify-end",
} as const;

/** Where a dismissal is kept: one localStorage key per hint id. */
export const firstUseHintKey = (id: string) => `byterygon.first-use-hint.${id}`;

// shortcut: dismissals made while storage is refused last until the page reloads; storage is the only place that outlives it.
const dismissedInMemory = new Set<string>();

/** Whether the hint with this id was closed before in this browser. */
export function firstUseHintDismissed(id: string): boolean {
  if (dismissedInMemory.has(id)) return true;
  try {
    return (globalThis.localStorage?.getItem(firstUseHintKey(id)) ?? null) !== null;
  } catch {
    return false;
  }
}

function rememberDismissed(id: string) {
  dismissedInMemory.add(id);
  try {
    globalThis.localStorage?.setItem(firstUseHintKey(id), "dismissed");
  } catch {
    // Private mode or a full store: the in-memory set keeps it closed for this page.
  }
}

export interface FirstUseHintProps {
  /** A stable id for this hint ("nats.consumer-reset-moved"); once closed, a hint with this id never shows again in this browser. */
  id: string;
  /** The element the hint points at. The hint never opens from it: it shows when it renders. */
  anchor: RefObject<Element | null>;
  /** An optional short title, in text.body-1-strong. */
  title?: ReactNode | undefined;
  /** What is new or changed, at most 5 lines (longer text is cut). Never marketing. */
  children: ReactNode;
  /** The side of the target the hint opens on; it flips when there is no room. */
  side?: "top" | "right" | "bottom" | "left" | "inline-start" | "inline-end" | undefined;
  /** How the hint lines up with the target along that side. */
  align?: "start" | "center" | "end" | undefined;
  /** The dismiss button's text; "Dismiss" (UiStrings) when left out. */
  dismissLabel?: string | undefined;
  /** Called once when the hint is closed (and remembered). */
  onDismiss?: (() => void) | undefined;
  /** Extra classes for the popup, merged after the component's own so they win. */
  className?: string | undefined;
}

/** A one-time hint anchored to a target, with an arrow, a title, a short body and one dismiss button. */
export function FirstUseHint({ id, anchor, title, children, side = "bottom", align = "start", dismissLabel, onDismiss, className }: FirstUseHintProps) {
  const { s } = useUiStrings();
  const bodyId = `${useId()}-body`;
  const [open, setOpen] = useState(() => !firstUseHintDismissed(id));
  const { ref: scopeRef, anchor: scopeAnchor, scope } = useThemeScope<Element>();
  useLayoutEffect(() => {
    if (open) scopeRef(anchor?.current ?? null); // `?.`: the generic component suite renders it without props.
  }, [anchor, open, scopeRef]);
  if (!open) return null;
  return (
    <PopoverPrimitive.Root
      open
      onOpenChange={(next) => {
        if (next) return;
        rememberDismissed(id);
        setOpen(false);
        onDismiss?.();
      }}
    >
      <PopoverPrimitive.Portal container={usePopupContainer()}>
        <PopoverPrimitive.Positioner {...scope} data-slot="first-use-hint-positioner" anchor={anchor} side={side} align={align} sideOffset={() => popoverOffset(scopeAnchor.current) * 2} className={cn(popoverClasses.positioner)}>
          <PopoverPrimitive.Popup data-slot="first-use-hint" initialFocus={false} finalFocus={false} aria-labelledby={title === undefined ? bodyId : undefined} style={popoverStyle} className={cn(popoverClasses.popup, className)}>
            <PopoverPrimitive.Arrow data-slot="first-use-hint-arrow" className={cn(classes.arrow)} />
            {title === undefined ? null : (
              <PopoverPrimitive.Title data-slot="first-use-hint-title" className={classes.title}>
                {title}
              </PopoverPrimitive.Title>
            )}
            <PopoverPrimitive.Description id={bodyId} data-slot="first-use-hint-body" className={classes.body}>
              {children}
            </PopoverPrimitive.Description>
            <div className={classes.actions}>
              <PopoverPrimitive.Close data-slot="first-use-hint-dismiss" render={<Button appearance="secondary" size="small" />}>
                {dismissLabel ?? s.dismiss}
              </PopoverPrimitive.Close>
            </div>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
