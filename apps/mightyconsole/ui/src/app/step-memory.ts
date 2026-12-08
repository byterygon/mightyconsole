// What a screen shows beyond its tab's params (a list's page, rows per page, filters, scroll), kept
// per step of the tab's history (TSK-220): Back and Forward hand the step's params object again, and
// a place that changed has a new one. In memory only: a browser reload starts at page 1.
import { useLayoutEffect, useRef, type RefObject } from "react";

/** The step a tab shows. A duplicated tab shares its params objects, so the tab is part of the key. */
type Step = { id: string; params: object; profileId: string };

const steps = new WeakMap<object, Map<string, object>>();
const owner = (step: Step) => `${step.id}\n${step.profileId}`;

export function recall<T extends object>(step: Step): Partial<T> {
  return (steps.get(step.params)?.get(owner(step)) ?? {}) as Partial<T>;
}

export function remember(step: Step, change: object): void {
  const byOwner = steps.get(step.params) ?? new Map<string, object>();
  steps.set(step.params, byOwner.set(owner(step), { ...byOwner.get(owner(step)), ...change }));
}

/** A Table's scroll position kept with the step: put back each time `rows` are drawn. */
export function useStepScroll(step: Step, rows: unknown): RefObject<HTMLDivElement | null> {
  const table = useRef<HTMLDivElement>(null);
  const latest = useRef(step);
  latest.current = step;
  useLayoutEffect(() => {
    const element = table.current;
    if (!element) return;
    element.scrollTop = recall<{ scrollTop: number }>(latest.current).scrollTop ?? 0;
    element.onscroll = () => remember(latest.current, { scrollTop: element.scrollTop });
  }, [rows]);
  return table;
}
