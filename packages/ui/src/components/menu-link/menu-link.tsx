import type { ReactNode, Ref } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, type DropdownMenuProps } from "@/components/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/icon/icon";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ChevronDown } from "@/lib/icons";

// A link that opens a menu of secondary actions in a tight place (docs/design/guidelines.md §4.12):
// "Import or export ▾" under a list, "More" in a card's footer. It looks like a link (color.fg.link,
// underlined on hover) but is a button that opens a DropdownMenu, so it carries aria-haspopup and
// aria-expanded and the menu's keyboard (Enter, Space or ArrowDown open it, Escape closes it and
// focus returns). The menu's items are DropdownMenu's own parts.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const menuLinkVariants = {} as const;

const classes = {
  trigger: [
    "inline-flex max-w-full min-w-0 cursor-default items-center gap-inline-xs rounded-sm font-sans text-body-1 text-fg-link underline-offset-4",
    "hover:underline data-popup-open:underline",
    focusRing,
    "data-disabled:cursor-not-allowed data-disabled:text-fg-disabled data-disabled:no-underline",
  ],
  label: "min-w-0 truncate",
  chevron: "flex shrink-0",
} as const;

export interface MenuLinkProps extends Omit<DropdownMenuProps, "children"> {
  /** The link's text: what the actions are about ("Import or export", "More actions"). */
  label: ReactNode;
  /** The menu's items: DropdownMenuItem, DropdownMenuSeparator, DropdownMenuGroup. */
  children?: ReactNode | undefined;
  /** The side of the link the menu opens on. */
  side?: "top" | "right" | "bottom" | "left" | "inline-start" | "inline-end" | undefined;
  /** How the menu lines up with the link. */
  align?: "start" | "center" | "end" | undefined;
  /** Extra classes for the link, merged after the component's own so they win. */
  className?: string | undefined;
  /** Reaches the link's <button>. */
  ref?: Ref<HTMLButtonElement> | undefined;
}

/** A link-styled button that opens a DropdownMenu of secondary actions. */
export function MenuLink({ label, children, side = "bottom", align = "start", className, ref, ...props }: MenuLinkProps) {
  return (
    <DropdownMenu {...props}>
      <DropdownMenuTrigger ref={ref ?? null} data-slot="menu-link" disabled={props.disabled} className={cn(classes.trigger, className)}>
        <span className={classes.label}>{label}</span>
        <span className={classes.chevron}>
          <Icon icon={ChevronDown} size="sm" />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
