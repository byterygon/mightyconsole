// What is hard to read, now and after the engine's fix (`fixAll`, the edit `by-tokens fix` makes).
import { fixAll } from "@byterygon/design-tokens";
import { Button } from "@/components/button/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog/dialog";
import { Icon } from "@/components/icon/icon";
import { ChevronRight } from "@/lib/icons";
import { useMemo } from "react";
import type { Check } from "../check.ts";
import { type Derived, derive } from "../engine.ts";
import { Dot, useLook } from "../parts.tsx";
import { looksSame, mainOf } from "../state/controls.ts";
import type { ThemeDoc } from "../state/theme-edit.ts";
import { PairSample } from "./pair-sample.tsx";

export interface ChecksDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly theme: ThemeDoc;
  readonly derived: Derived;
  readonly check: Check;
  readonly onReadable: () => void;
}

export function ChecksDialog({ open, onOpenChange, ...rest }: ChecksDialogProps) {
  return (
    <Dialog size="lg" open={open} onOpenChange={onOpenChange}>
      <DialogContent>{open ? <Checks {...rest} /> : null}</DialogContent>
    </Dialog>
  );
}

function Checks({ theme, derived, check, onReadable }: Omit<ChecksDialogProps, "open" | "onOpenChange">) {
  const fixed = useMemo(() => fixAll(theme).theme, [theme]);
  const after = derive(fixed);
  useLook("fixed", fixed);
  const [before, now] = [mainOf(derived.set), mainOf(after.set)];
  return (
    <>
      <DialogHeader>
        <DialogTitle>{check.title}</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-stack-lg overflow-y-auto">
        {check.parts.length === 0 ? <p className="text-body-1 text-fg">{check.ok ? "Every text and outline is easy to see in light and dark." : `${check.where}.`}</p> : null}
        <ul className="flex flex-col gap-stack-md">
          {check.parts.map((part) => (
            <li key={part.name} className="flex items-end gap-inline-md">
              <span className="flex min-w-0 flex-1 flex-col self-center">
                <span className="text-body-1 text-fg">{part.name}</span>
                <span className="text-caption-1 text-fg-muted">
                  {part.themes.size > 1 ? "Light and dark" : part.themes.has("dark") ? "Dark" : "Light"}
                  {part.state ? `, ${part.state}` : ""}
                </span>
              </span>
              {(
                [
                  ["now", "Now", derived],
                  ["fixed", "After the fix", after],
                ] as const
              ).map(([look, title, of]) => (
                <span key={look} className="contents">
                  {look === "fixed" ? <Icon icon={ChevronRight} tone="muted" className="mb-inset-sm" /> : null}
                  <span className="flex flex-col gap-stack-xs">
                    <span className="text-caption-1 text-fg-muted">{title}</span>
                    <PairSample m={part.worst} look={look} derived={of} size="large" text={part.name === "Text on buttons" ? "Save" : "Late orders"} />
                  </span>
                </span>
              ))}
            </li>
          ))}
        </ul>
        {looksSame(before, now) ? null : (
          <p className="flex flex-wrap items-center gap-inline-sm text-body-1 text-fg">
            The main colour changes from <Dot colour={before} />
            <span className="font-mono">{before}</span> to <Dot colour={now} />
            <span className="font-mono">{now}</span>
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button appearance="secondary" />}>{check.ok ? "Close" : "Cancel"}</DialogClose>
        {check.ok ? null : (
          <Button appearance="primary" onClick={onReadable}>
            Make readable
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
