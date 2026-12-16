import { Meter as MeterPrimitive } from "@base-ui/react/meter";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

// A gauge for a quantity within a known range (a memory budget, disk use, a quota), on Base UI's
// Meter: role="meter" with aria-valuenow and a formatted aria-valuetext. Unlike Progress it does
// not say a task is running: it shows where a measurement stands. The caller picks the `intent`
// from the value (Base UI does not know your thresholds). `label` and `showValue` put the name and
// the formatted value on a line above the track.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const meterVariants = {
  intent: {
    accent: "[&_[data-slot=meter-indicator]]:bg-accent-compound",
    success: "[&_[data-slot=meter-indicator]]:bg-success",
    warning: "[&_[data-slot=meter-indicator]]:bg-warning",
    danger: "[&_[data-slot=meter-indicator]]:bg-danger",
  },
  size: {
    small: "[&_[data-slot=meter-track]]:h-track",
    medium: "[&_[data-slot=meter-track]]:h-inline-sm",
  },
} as const;

const base = ["flex w-full min-w-0 flex-wrap items-center justify-between gap-x-inline-md gap-y-stack-xs font-sans"];

const classes = {
  label: "min-w-0 flex-1 basis-0 truncate text-body-1 text-fg",
  value: "ms-auto shrink-0 text-caption-1 text-fg-muted tabular-nums",
  track: "relative basis-full overflow-hidden rounded-full bg-inset",
  indicator: "h-full rounded-full transition-all duration-[var(--by-motion-duration-normal)] ease-easy-ease motion-reduce:transition-none",
} as const;

export interface MeterProps extends Omit<MeterPrimitive.Root.Props, "className" | "children"> {
  /** The quantity's name, shown above the track and used as the meter's accessible name. */
  label?: ReactNode;
  /** Shows the formatted value (`format`, a percentage by default) at the end of the label line. */
  showValue?: boolean;
  /** accent while within range; success, warning or danger as the value crosses your thresholds. */
  intent?: keyof typeof meterVariants.intent;
  /** Fluent's small and medium: the track is size.track or space.inline.sm high. */
  size?: keyof typeof meterVariants.size;
  /** Extra classes, merged after the component's own so they win. */
  className?: string;
}

/**
 * A measurement from `min` (0) to `max` (100). Name it with `label` or aria-label. The ref
 * reaches the root `<div role="meter">`.
 */
export function Meter({ label, showValue = false, intent = "accent", size = "medium", className, ...props }: MeterProps) {
  return (
    <MeterPrimitive.Root
      data-slot="meter"
      data-intent={intent}
      data-size={size}
      className={cn(base, meterVariants.intent[intent], meterVariants.size[size], className)}
      {...props}
    >
      {label !== undefined ? <MeterLabel>{label}</MeterLabel> : null}
      {showValue ? <MeterValue /> : null}
      <MeterPrimitive.Track data-slot="meter-track" className={classes.track}>
        <MeterPrimitive.Indicator data-slot="meter-indicator" className={classes.indicator} />
      </MeterPrimitive.Track>
    </MeterPrimitive.Root>
  );
}

export interface MeterLabelProps extends Omit<MeterPrimitive.Label.Props, "className"> {
  className?: string;
}

/** The quantity's name above the track; Meter renders it from `label`. */
export function MeterLabel({ className, ...props }: MeterLabelProps) {
  return <MeterPrimitive.Label data-slot="meter-label" className={cn(classes.label, className)} {...props} />;
}

export interface MeterValueProps extends Omit<MeterPrimitive.Value.Props, "className"> {
  className?: string;
}

/** The formatted value at the end of the label line; Meter renders it with `showValue`. */
export function MeterValue({ className, ...props }: MeterValueProps) {
  return <MeterPrimitive.Value data-slot="meter-value" className={cn(classes.value, className)} {...props} />;
}
