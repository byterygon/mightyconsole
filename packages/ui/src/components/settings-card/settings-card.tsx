import { useRender } from "@base-ui/react/use-render";
import { cloneElement, Fragment, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import { Icon } from "@/components/icon/icon";
import { cn } from "@/lib/cn";
import type { IconDefinition } from "@/lib/icons";

// One setting on a settings page (docs/design/guidelines.md §4.1): an icon on the left in
// color.fg.muted, the name, at most one caption line, and the control at the card's end. The icon,
// the name's first line and the control share one row of size.control.md (the name's own line is
// min-h-control-md, the caption sits under it), so a name that wraps or a caption grows the card
// downwards while the control stays level with the name's first line. On Base UI's useRender
// (no Base UI part exists). SettingsGroup stacks cards; SettingsExpander is the card that opens.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const settingsCardVariants = {} as const;

/** The classes SettingsCard shares with SettingsExpander. */
export const settingsCardClasses = {
  surface: "flex w-full min-w-0 flex-col rounded-md border border-border-subtle bg-layer font-sans text-body-1 text-fg",
  row: "flex min-w-0 items-start gap-inline-md px-inset-md py-inset-sm",
  icon: "flex h-control-md shrink-0 items-center text-fg-muted",
  text: "flex min-w-0 flex-1 flex-col",
  nameRow: "flex min-h-control-md items-center",
  name: "text-body-1 wrap-break-word in-data-disabled:text-fg-disabled",
  caption: "text-caption-1 text-fg-muted wrap-break-word",
  control: "ms-auto flex min-h-control-md shrink-0 items-center",
} as const;

interface SettingsCardBaseProps extends Omit<useRender.ComponentProps<"div">, "className" | "children"> {
  /** The setting's name, in text.body-1. A long one wraps; the control stays on its first line. */
  label: ReactNode;
  /** One short line under the name, only when the name is not enough. */
  description?: ReactNode | undefined;
  /** A 20 px icon on the left, in color.fg.muted. */
  icon?: IconDefinition | undefined;
  /**
   * The control at the end: a Switch, a Select, a NumberInput. It is named by the card: unless it
   * has its own, it gets `aria-labelledby` (the name) and `aria-describedby` (the caption line).
   */
  control?: ReactNode | undefined;
  /** Extra classes, merged after the component's own so they win. */
  className?: string | undefined;
}

/** A disabled setting says why: `disabled` needs a `disabledReason`, so the reason cannot be skipped. */
export type SettingsCardProps = SettingsCardBaseProps &
  (
    | {
        /** The setting is enabled (the default). */
        disabled?: false | undefined;
        disabledReason?: ReactNode | undefined;
      }
    | {
        /** The setting cannot be changed: the name dims, the control it holds is disabled and the caption line says why. */
        disabled: true;
        /** Why it is disabled ("Managed by your administrator"); it replaces the description while disabled. */
        disabledReason: ReactNode;
      }
  );

// A DOM element other than a form control has no `disabled`; a component is trusted to accept it.
const takesDisabled = (element: ReactElement) => typeof element.type !== "string" || ["button", "input", "select", "textarea", "fieldset"].includes(element.type);

/** Gives the control the card's name and caption, unless it brings its own; a disabled card disables it. A Fragment takes no props, so it is left alone. */
export function nameControl(control: ReactNode, labelId: string, descriptionId: string | undefined, disabled = false): ReactNode {
  if (!isValidElement<Record<string, unknown>>(control) || control.type === Fragment) return control;
  const props = control.props;
  return cloneElement(control as ReactElement<Record<string, unknown>>, {
    "aria-labelledby": props["aria-labelledby"] ?? (props["aria-label"] === undefined ? labelId : undefined),
    "aria-describedby": props["aria-describedby"] ?? descriptionId,
    ...(disabled && takesDisabled(control) ? { disabled: props.disabled ?? true } : {}),
  });
}

/** One setting: icon, name, caption and control. `render` swaps the element, the ref reaches it. */
export function SettingsCard({ label, description, icon, control, disabled = false, disabledReason, className, render, ...props }: SettingsCardProps) {
  const id = useId();
  const caption = disabled && disabledReason !== undefined ? disabledReason : description;
  const captionId = caption === undefined || caption === null ? undefined : `${id}-caption`;
  return useRender({
    defaultTagName: "div",
    render,
    props: {
      "data-slot": "settings-card",
      "data-disabled": disabled ? "" : undefined,
      ...props,
      className: cn(settingsCardClasses.surface, className),
      children: (
        <div className={settingsCardClasses.row}>
          {icon ? (
            <span className={settingsCardClasses.icon}>
              <Icon icon={icon} size="lg" />
            </span>
          ) : null}
          <div className={settingsCardClasses.text}>
            <div className={settingsCardClasses.nameRow}>
              <span id={`${id}-label`} data-slot="settings-card-label" className={settingsCardClasses.name}>
                {label}
              </span>
            </div>
            {captionId ? (
              <span id={captionId} data-slot="settings-card-description" className={settingsCardClasses.caption}>
                {caption}
              </span>
            ) : null}
          </div>
          {control === undefined ? null : (
            <div data-slot="settings-card-control" className={settingsCardClasses.control}>
              {nameControl(control, `${id}-label`, captionId, disabled)}
            </div>
          )}
        </div>
      ),
    },
  });
}
