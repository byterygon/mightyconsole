import { useState } from "react";
import { BlockFrame, BlockShell, LONG_NAME, type BlockProps } from "@/blocks/block-shell";
import { sampleServices, ServicesPage, type Service } from "@/blocks/block-table";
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
import { Form } from "@/components/form/form";
import { Input } from "@/components/input/input";

/** A long name cut in the middle, so its start and its end can still be told apart in a title. */
export const middle = (name: string, most = 24) => (name.length <= most ? name : `${name.slice(0, Math.ceil(most / 2) - 1)}…${name.slice(-(Math.floor(most / 2) - 1))}`);

export interface BlockDeleteProps extends BlockProps {
  /** The page behind the dialog. */
  services?: readonly Service[] | undefined;
  /** The service the dialog asks about when it opens with the page. */
  target?: string | undefined;
  /** How many saved versions go with it. */
  versions?: number | undefined;
  /** Opens the dialog with the page; otherwise the menu of a row opens it. */
  defaultOpen?: boolean | undefined;
  /** Starts with the name typed, for a preview of the button. Never in an app: typing it is the confirmation. */
  typed?: boolean | undefined;
  onDelete?: ((name: string) => void) | undefined;
}

/** A question before something is lost (guidelines 4.8): the title asks, the text says what goes, the name is typed, the button names the action. */
export function BlockDelete({ long = false, contained, className, services = sampleServices, target = long ? LONG_NAME : "mail-sender", versions = 3, defaultOpen = false, typed = false, onDelete }: BlockDeleteProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [chosen, setChosen] = useState<string | null>(null);
  // A preview that starts open leaves the focus where the person is.
  const [quiet, setQuiet] = useState(contained === true && defaultOpen);
  const name = chosen ?? target;
  const change = (next: boolean) => {
    setOpen(next);
    setQuiet(false);
  };
  return (
    <BlockFrame name="Delete dialog" covered={open} contained={contained} className={className}>
      <BlockShell page="services" tabs={["Services", "Orders", "payments-api"]}>
        <ServicesPage
          services={services}
          selected={name}
          onDelete={(service) => {
            setChosen(service.name);
            change(true);
          }}
        />
        <AlertDialog open={open} onOpenChange={change}>
          <AlertDialogContent initialFocus={quiet ? false : undefined}>
            <Confirmation
              key={name}
              name={name}
              versions={versions}
              typed={typed && chosen === null}
              onConfirm={() => {
                onDelete?.(name);
                change(false);
              }}
            />
          </AlertDialogContent>
        </AlertDialog>
      </BlockShell>
    </BlockFrame>
  );
}

function Confirmation({ name, versions, typed, onConfirm }: { name: string; versions: number; typed: boolean; onConfirm: () => void }) {
  const [text, setText] = useState(typed ? name : "");
  const matches = text === name;
  return (
    // Enter deletes only once the typed name matches: until then the button is off.
    <Form
      aria-label="Confirm the deletion"
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (matches) onConfirm();
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle data-part="title">Delete service {middle(name)}?</AlertDialogTitle>
      </AlertDialogHeader>
      <AlertDialogBody>
        <AlertDialogDescription data-part="what-is-lost" className="wrap-anywhere">
          {middle(name) === name ? "The service" : name} stops and its {versions} saved versions are deleted. This cannot be undone.
        </AlertDialogDescription>
        <Field>
          <FieldLabel>Type the name to confirm</FieldLabel>
          <Input data-part="confirm-name" value={text} onValueChange={setText} autoComplete="off" spellCheck={false} />
        </Field>
      </AlertDialogBody>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction type="submit" appearance="danger" data-part="main-action" disabled={!matches}>
          Delete service
        </AlertDialogAction>
      </AlertDialogFooter>
    </Form>
  );
}
