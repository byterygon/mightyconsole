import { useLabelableContext } from "@base-ui/react/internals/labelable-provider";
import { useId, useLayoutEffect, type ReactNode } from "react";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/popover/popover";
import { cn } from "@/lib/cn";
import { Info } from "@/lib/icons";

// The rest of a hint behind an info icon, as Fluent 2's InfoButton: a form or a dialog keeps one
// short line of sub-text and puts the longer explanation here. The icon is a Popover trigger that
// also opens on hover, so a mouse shows it on hover, a tap or a click shows it on touch, and Enter
// or Space shows it from the keyboard (Escape closes it and focus returns to the icon). The popup is
// mounted only while open, so the text is also kept in the DOM, visually hidden: the icon names it
// in aria-describedby, and inside a Field it joins the field's descriptions as Field.Description
// does (Base UI's labelable context; Field.Description itself throws outside a Field), so the
// field's control names it too and a screen reader hears it there as it heard the old sub-text.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const infoHintVariants = {} as const;

const classes = {
  // Beside a label or a line of text: the trigger sits on the line without growing it.
  // Open, it takes the accent, as Fluent's InfoButton does.
  trigger: "-my-inset-xs shrink-0 align-middle text-fg-muted data-popup-open:text-accent-subtle-fg",
  popup: "max-w-panel-xs text-body-1 text-fg",
  hidden: "sr-only",
} as const;

export interface InfoHintProps {
  /** The hint: one or a few sentences (inline content; links and code are fine). */
  children: ReactNode;
  /**
   * The icon's accessible name, required and whole ("About Host key", "More on routes"): screen
   * readers announce it, and a translated app passes its own words.
   */
  label: string;
  /** The side of the icon the hint opens on; it flips when there is no room. */
  side?: "top" | "right" | "bottom" | "left" | "inline-start" | "inline-end" | undefined;
  /** How the hint lines up with the icon along that side. */
  align?: "start" | "center" | "end" | undefined;
  /** Milliseconds of hover before it opens. */
  delay?: number | undefined;
  /** Milliseconds before a hint opened by hover closes once the pointer leaves (time to move into it). */
  closeDelay?: number | undefined;
  /** Controlled open state; leave it out to let the icon open and close it. */
  open?: boolean | undefined;
  /** Open when it first renders (uncontrolled). */
  defaultOpen?: boolean | undefined;
  /** Called when hover, a press, Escape or a press outside opens or closes it. */
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Extra classes for the icon button, merged after the component's own so they win. */
  className?: string;
}

/**
 * An info icon that shows a longer hint on hover, press or Enter, on Base UI's Popover. Put it after
 * a FieldLabel (beside it, never inside the `<label>`), or after the short line of a dialog. The
 * ref-less root renders the icon button and the hidden copy of the text.
 */
export function InfoHint({ children, label, side = "top", align = "start", delay = 250, closeDelay = 200, open, defaultOpen, onOpenChange, className }: InfoHintProps) {
  const id = `${useId()}-hint`;
  // Outside a Field the context's setter does nothing.
  const { setMessageIds } = useLabelableContext();
  useLayoutEffect(() => {
    setMessageIds((ids) => [...ids, id]);
    return () => setMessageIds((ids) => ids.filter((other) => other !== id));
  }, [id, setMessageIds]);
  return (
    <>
      <Popover {...(open === undefined ? {} : { open })} {...(defaultOpen === undefined ? {} : { defaultOpen })} {...(onOpenChange ? { onOpenChange: (next: boolean) => onOpenChange(next) } : {})}>
        <PopoverTrigger
          openOnHover
          delay={delay}
          closeDelay={closeDelay}
          data-slot="info-hint"
          aria-describedby={id}
          render={
            <IconButton aria-label={label} appearance="subtle" size="small" className={cn(classes.trigger, className)}>
              <Icon icon={Info} />
            </IconButton>
          }
        />
        <PopoverContent side={side} align={align} data-slot="info-hint-content" className={classes.popup}>
          {children}
        </PopoverContent>
      </Popover>
      <span id={id} data-slot="info-hint-text" className={classes.hidden}>
        {children}
      </span>
    </>
  );
}
