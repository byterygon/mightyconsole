import { useRender } from "@base-ui/react/use-render";
import { useId, type ReactNode } from "react";
import { cn } from "@/lib/cn";

// A group of settings (docs/design/guidelines.md §2.2, §4.1): a small header in text.body-1-strong
// above SettingsCards and SettingsExpanders that almost touch (space.stack.xs). Groups on one page
// are spaced apart by space.stack.xl, which ReadingFrame gives its children. On Base UI's useRender
// (no Base UI part exists); the root is a <section> named by its header.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const settingsGroupVariants = {} as const;

const classes = {
  root: "flex w-full min-w-0 flex-col gap-stack-sm font-sans",
  header: "text-body-1-strong text-fg wrap-break-word",
  cards: "flex min-w-0 flex-col gap-stack-xs",
} as const;

export interface SettingsGroupProps extends Omit<useRender.ComponentProps<"section">, "className"> {
  /** The group's header ("Network", "Appearance"), in text.body-1-strong. It names the section. */
  label?: ReactNode | undefined;
  /** The cards: SettingsCard and SettingsExpander. */
  children?: ReactNode | undefined;
  /** Extra classes, merged after the component's own so they win. */
  className?: string | undefined;
}

/** A header over cards that almost touch. `render` swaps the `<section>`, the ref reaches it. */
export function SettingsGroup({ label, children, className, render, ...props }: SettingsGroupProps) {
  const id = `${useId()}-header`;
  const named = label !== undefined && label !== null;
  return useRender({
    defaultTagName: "section",
    render,
    props: {
      "data-slot": "settings-group",
      "aria-labelledby": named ? id : undefined,
      ...props,
      className: cn(classes.root, className),
      children: (
        <>
          {named ? (
            <h2 id={id} data-slot="settings-group-header" className={classes.header}>
              {label}
            </h2>
          ) : null}
          <div data-slot="settings-group-cards" className={classes.cards}>
            {children}
          </div>
        </>
      ),
    },
  });
}
