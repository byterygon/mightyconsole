import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/alert-dialog/alert-dialog";
import { Field, FieldLabel } from "@/components/field/field";
import { Input } from "@/components/input/input";

/** Deleting one thing: the question names it, the button names the action, the name is typed first. */
export function DeleteService({ name, versions, open, onOpenChange, onDelete }: { name: string; versions: number; open: boolean; onOpenChange: (open: boolean) => void; onDelete: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete service {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            The service stops and its {versions} saved versions are deleted. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogBody>
          <Field>
            <FieldLabel>Type the name to confirm</FieldLabel>
            <Input value={typed} onValueChange={setTyped} />
          </Field>
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction appearance="danger" disabled={typed !== name} onClick={onDelete}>
            Delete service
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
