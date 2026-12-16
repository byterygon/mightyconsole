// New theme (DOC-17 question 108): a full copy, seeds and overrides, of a preset the person picks,
// under a new name. The copy is the engine's `duplicateTheme`, so it is the file
// `by-tokens preset create <name> --from <preset>` writes.
import { THEME_NAME_PATTERN } from "@byterygon/design-tokens";
import { Button } from "@/components/button/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/dialog/dialog";
import { Field, FieldError, FieldItem, FieldLabel, FieldLegend } from "@/components/field/field";
import { Input } from "@/components/input/input";
import { RadioGroup, RadioGroupItem } from "@/components/radio-group/radio-group";
import { useState } from "react";
import { NEW_THEME_NAME, type View } from "../state/persist.ts";
import { PRESETS, newTheme, presetTheme } from "../state/presets.ts";
import type { ThemeDoc } from "../state/theme-edit.ts";
import { ThemeThumb } from "./themes-panel.tsx";

export function NewThemePanel({ view, onOpen }: { readonly view: View; readonly onOpen: (theme: ThemeDoc) => void }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(PRESETS[0]!.name);
  const [name, setName] = useState(NEW_THEME_NAME);
  const validName = THEME_NAME_PATTERN.test(name);
  return (
    <Dialog
      size="xl"
      open={open}
      onOpenChange={(next: boolean) => {
        if (next) {
          setFrom(PRESETS[0]!.name);
          setName(NEW_THEME_NAME);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger render={<Button appearance="subtle" size="small" />}>New theme</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New theme</DialogTitle>
          <DialogDescription>Start from a copy of a preset. It replaces the theme you are editing: save that in Themes, or export it, to keep it.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg overflow-y-auto">
          <Field invalid={!validName} className="w-panel-sm">
            <FieldLabel>Name</FieldLabel>
            <Input size="small" className="font-mono" value={name} onValueChange={(text: string) => setName(text)} />
            <FieldError>Use lower-case letters, digits and dashes.</FieldError>
          </Field>
          <Field>
            <RadioGroup value={from} onValueChange={(next: string) => setFrom(next)}>
              <FieldLegend>Start from</FieldLegend>
              <div className="grid grid-cols-1 gap-gap-md sm:grid-cols-2 md:grid-cols-3">
                {PRESETS.map((preset) => (
                  <FieldItem key={preset.name} className="min-w-0 overflow-hidden rounded-lg border border-border bg-surface">
                    <FieldLabel className="flex w-full flex-col items-stretch">
                      <ThemeThumb id={`new-${preset.name}`} theme={presetTheme(preset)} mode={view.mode} label={preset.label} />
                      <span className="flex items-center gap-inline-sm p-inset-md">
                        <RadioGroupItem value={preset.name} />
                        {preset.label}
                      </span>
                    </FieldLabel>
                  </FieldItem>
                ))}
              </div>
            </RadioGroup>
          </Field>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button appearance="secondary" />}>Cancel</DialogClose>
          <Button
            appearance="primary"
            disabled={!validName}
            onClick={() => {
              onOpen(newTheme(PRESETS.find((preset) => preset.name === from)!, name));
              setOpen(false);
            }}
          >
            Create theme
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
