import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import { useId, type ReactNode } from "react";
import { Icon } from "@/components/icon/icon";
import { settingsCardClasses } from "@/components/settings-card/settings-card";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ChevronDown, type IconDefinition } from "@/lib/icons";

// A setting whose control does not fit on the right (docs/design/guidelines.md §4.1): a list, a text
// area, several fields. The header is a SettingsCard row that shows the name and the current value
// and is the button that opens it (Base UI's Collapsible: aria-expanded, aria-controls, Enter and
// Space); open, the fields sit inside the same card, indented under the name. The panel fades in
// and out (Base UI's panel height is a run-time variable, not a token, so it does not animate).

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const settingsExpanderVariants = {} as const;

const classes = {
  trigger: [
    settingsCardClasses.row,
    "w-full cursor-default rounded-md text-start font-sans text-body-1 text-fg",
    "hover:bg-hover data-panel-open:rounded-b-none",
    focusRing,
    "data-disabled:cursor-not-allowed data-disabled:hover:bg-transparent",
  ],
  value: "flex min-h-control-md min-w-0 max-w-panel-xs items-center text-fg-muted",
  valueText: "truncate",
  chevron: "flex h-control-md shrink-0 items-center text-fg-muted transition-transform duration-[var(--by-motion-duration-normal)] ease-easy-ease motion-reduce:transition-none in-data-panel-open:rotate-180",
  panel: [
    "min-w-0 overflow-hidden border-t border-border-subtle",
    "transition-opacity duration-[var(--by-motion-duration-normal)] ease-decelerate-mid data-starting-style:opacity-0 data-ending-style:opacity-0",
  ],
  body: "flex min-w-0 gap-inline-md px-inset-md py-inset-md",
  indent: "size-icon-lg shrink-0",
  fields: "flex min-w-0 flex-1 flex-col gap-stack-md",
} as const;

interface SettingsExpanderBaseProps extends Omit<CollapsiblePrimitive.Root.Props, "className" | "children" | "disabled"> {
  /** The setting's name, in text.body-1. A long one wraps. */
  label: ReactNode;
  /** One short caption line under the name. */
  description?: ReactNode | undefined;
  /** The current value, shown at the header's end in color.fg.muted ("3 hosts", "None"); a long one truncates. */
  value?: ReactNode | undefined;
  /** A 20 px icon on the left, in color.fg.muted; the fields are indented to line up with the name. */
  icon?: IconDefinition | undefined;
  /** The fields shown while open, a column space.stack.md apart. */
  children?: ReactNode | undefined;
  /** Extra classes on the card, merged after the component's own so they win. */
  className?: string | undefined;
}

/** A disabled setting says why: `disabled` needs a `disabledReason`, as on SettingsCard. */
export type SettingsExpanderProps = SettingsExpanderBaseProps &
  (
    | {
        /** The setting can be changed (the default). */
        disabled?: false | undefined;
        disabledReason?: ReactNode | undefined;
      }
    | {
        /** The setting cannot be changed: it does not open (not even with `defaultOpen`), the name dims and the caption says why. */
        disabled: true;
        /** Why it is disabled; shown in the caption line in place of the description while disabled. */
        disabledReason: ReactNode;
      }
  );

/** A settings card that opens to the fields of its setting. The ref reaches the card's `<div>`. */
export function SettingsExpander({ label, description, value, icon, disabled = false, disabledReason, children, className, onOpenChange, defaultOpen, ...props }: SettingsExpanderProps) {
  const id = useId();
  const caption = disabled && disabledReason !== undefined ? disabledReason : description;
  return (
    // Base UI's Trigger has no focusableWhenDisabled: a disabled expander stays a focusable button
    // (aria-disabled) so its reason is reachable, and a press is cancelled in onOpenChange instead.
    <CollapsiblePrimitive.Root data-slot="settings-expander" disabled={disabled} className={cn(settingsCardClasses.surface, className)} defaultOpen={disabled ? false : defaultOpen} {...props} onOpenChange={(open, details) => (disabled ? details.cancel() : onOpenChange?.(open, details))}>
      <CollapsiblePrimitive.Trigger data-slot="settings-expander-trigger" disabled={false} aria-disabled={disabled || undefined} className={cn(classes.trigger)}>
        {icon ? (
          <span className={settingsCardClasses.icon}>
            <Icon icon={icon} size="lg" />
          </span>
        ) : null}
        <span className={settingsCardClasses.text}>
          <span className={settingsCardClasses.nameRow}>
            <span id={`${id}-label`} className={settingsCardClasses.name}>
              {label}
            </span>
          </span>
          {caption === undefined || caption === null ? null : <span className={settingsCardClasses.caption}>{caption}</span>}
        </span>
        {value === undefined || value === null ? null : (
          <span data-slot="settings-expander-value" className={classes.value}>
            <span className={classes.valueText}>{value}</span>
          </span>
        )}
        <span data-slot="settings-expander-chevron" className={classes.chevron}>
          <Icon icon={ChevronDown} />
        </span>
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Panel data-slot="settings-expander-panel" role="group" aria-labelledby={`${id}-label`} className={cn(classes.panel)}>
        <div className={classes.body}>
          {icon ? <span aria-hidden className={classes.indent} /> : null}
          <div className={classes.fields}>{children}</div>
        </div>
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
  );
}
