import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useEffect, useMemo, useState } from "react";
import { BlockFrame, BlockShell, LONG_NAME, type BlockProps } from "@/blocks/block-shell";
import { sampleServices, ServicesPage, type Service } from "@/blocks/block-table";
import { Button } from "@/components/button/button";
import { Checkbox } from "@/components/checkbox/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/collapsible/collapsible";
import { Field, FieldError, FieldItem, FieldLabel, FieldLegend } from "@/components/field/field";
import { Form } from "@/components/form/form";
import { Input } from "@/components/input/input";
import { RadioGroup, RadioGroupItem } from "@/components/radio-group/radio-group";
import { Select, SelectItem } from "@/components/select/select";
import { Sheet, SheetBody, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/sheet/sheet";

export interface NewService {
  name: string;
  /** host:port */
  address: string;
  region: string;
  signIn: string;
  restart: boolean;
  encrypt: boolean;
  /** Seconds, as typed. */
  timeout: string;
}

/** An empty form. */
export const emptyService: NewService = { name: "", address: "", region: "eu-west-1", signIn: "none", restart: true, encrypt: false, timeout: "10" };

/** What the preview shows: a form whose Save was pressed with a wrong port. */
export const sampleNewService: NewService = { ...emptyService, name: "invoice-api", address: "invoices.shop.example:99999" };

const regions = ["ap-south-1", "eu-west-1", "us-east-1"];
const signIns = [
  { value: "none", label: "None" },
  { value: "password", label: "Password" },
  { value: "certificate", label: "Certificate" },
];

function check(value: NewService): Partial<Record<keyof NewService, string>> {
  const errors: Partial<Record<keyof NewService, string>> = {};
  if (value.name.trim() === "") errors.name = "Enter a name";
  const port = /^[^\s:]+:(\d+)$/.exec(value.address.trim())?.[1];
  if (value.address.trim() === "") errors.address = "Enter an address";
  else if (port === undefined) errors.address = "The address should look like host:port";
  else if (Number(port) < 1 || Number(port) > 65535) errors.address = "The port should be between 1 and 65535";
  if (!/^[1-9]\d*$/.test(value.timeout)) errors.timeout = "Enter a number of seconds";
  return errors;
}

export interface BlockFormProps extends BlockProps {
  /** The page behind the sheet. */
  services?: readonly Service[] | undefined;
  /** Opens the sheet with the page; otherwise Add service opens it. */
  defaultOpen?: boolean | undefined;
  defaultValues?: NewService | undefined;
  /** Shows the errors of `defaultValues` at once, as after a first Save. */
  checked?: boolean | undefined;
  onSave?: ((service: NewService) => void) | undefined;
  onTest?: ((address: string) => void) | undefined;
}

/** Creating one thing in a sheet over its list (guidelines 4.2): the basics first, the rest in closed sections, one main button last. */
export function BlockForm({ long = false, contained, className, services = sampleServices, defaultOpen = false, defaultValues = emptyService, checked = false, onSave, onTest }: BlockFormProps) {
  const [open, setOpen] = useState(defaultOpen);
  // A preview that starts open leaves the focus where the person is.
  const [quiet, setQuiet] = useState(contained === true && defaultOpen);
  const values = useMemo(() => (long ? { ...defaultValues, name: LONG_NAME } : defaultValues), [long, defaultValues]);
  return (
    <BlockFrame name="Form" covered={open} contained={contained} className={className}>
      <BlockShell page="services" tabs={["Services", "Orders", "payments-api"]}>
        <ServicesPage services={services} selected="orders-api" onAdd={() => setOpen(true)} />
        <Sheet
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setQuiet(false);
          }}
        >
          <SheetContent className="max-w-panel-md" initialFocus={quiet ? false : undefined}>
            <ServiceForm
              key={values.name}
              defaultValues={values}
              checked={checked}
              onTest={onTest}
              onSave={(service) => {
                onSave?.(service);
                setOpen(false);
                setQuiet(false);
              }}
            />
          </SheetContent>
        </Sheet>
      </BlockShell>
    </BlockFrame>
  );
}

function ServiceForm({ defaultValues, checked, onSave, onTest }: { defaultValues: NewService; checked: boolean; onSave: (service: NewService) => void; onTest: BlockFormProps["onTest"] }) {
  const form = useForm({
    defaultValues,
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    validators: {
      onDynamic: ({ value }) => {
        const fields = check(value);
        return Object.keys(fields).length > 0 ? { fields } : undefined;
      },
    },
    onSubmit: ({ value }) => onSave(value),
  });
  // Once, when the form appears: run again after an edit, it would save what the person is still typing.
  useEffect(() => {
    if (checked && Object.keys(check(defaultValues)).length > 0) void form.handleSubmit();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the first values only
  }, []);
  return (
    <Form form={form} aria-label="Add service" className="contents">
      <SheetHeader>
        <SheetTitle>Add service</SheetTitle>
      </SheetHeader>
      <SheetBody>
        <form.Field name="name">
          {(field) => (
            <Field field={field}>
              <FieldLabel data-part="label">Name</FieldLabel>
              <Input value={field.state.value} onValueChange={field.handleChange} onBlur={field.handleBlur} autoComplete="off" spellCheck={false} />
              <FieldError data-part="field-error" />
            </Field>
          )}
        </form.Field>
        <form.Field name="address">
          {(field) => (
            <Field field={field}>
              <FieldLabel data-part="label">Address</FieldLabel>
              <Input value={field.state.value} onValueChange={field.handleChange} onBlur={field.handleBlur} placeholder="host:port" autoComplete="off" spellCheck={false} />
              <FieldError data-part="field-error" />
            </Field>
          )}
        </form.Field>
        <form.Field name="region">
          {(field) => (
            <Field field={field}>
              <FieldLabel data-part="label">Region</FieldLabel>
              <Select items={regions.map((region) => ({ value: region, label: region }))} value={field.state.value} onValueChange={(region) => region !== null && field.handleChange(region)}>
                {regions.map((region) => (
                  <SelectItem key={region} value={region}>
                    {region}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
        </form.Field>
        <form.Field name="signIn">
          {(field) => (
            <Field field={field}>
              <RadioGroup value={field.state.value} onValueChange={field.handleChange} className="flex flex-row flex-wrap gap-x-inline-lg">
                <FieldLegend data-part="label" className="w-full">
                  Sign-in
                </FieldLegend>
                {signIns.map((option) => (
                  <FieldItem key={option.value}>
                    <FieldLabel>
                      <RadioGroupItem value={option.value} />
                      {option.label}
                    </FieldLabel>
                  </FieldItem>
                ))}
              </RadioGroup>
            </Field>
          )}
        </form.Field>
        <form.Field name="restart">
          {(field) => (
            <Field field={field}>
              <FieldLabel>
                <Checkbox checked={field.state.value} onCheckedChange={field.handleChange} />
                Restart after a failure
              </FieldLabel>
            </Field>
          )}
        </form.Field>
        <Collapsible>
          <CollapsibleTrigger data-part="section">Security</CollapsibleTrigger>
          <CollapsiblePanel>
            <form.Field name="encrypt">
              {(field) => (
                <Field field={field} className="p-inset-sm">
                  <FieldLabel>
                    <Checkbox checked={field.state.value} onCheckedChange={field.handleChange} />
                    Encrypt the connection
                  </FieldLabel>
                </Field>
              )}
            </form.Field>
          </CollapsiblePanel>
        </Collapsible>
        <Collapsible>
          <CollapsibleTrigger data-part="section">Timeouts</CollapsibleTrigger>
          <CollapsiblePanel>
            <form.Field name="timeout">
              {(field) => (
                <Field field={field} className="p-inset-sm">
                  <FieldLabel data-part="label">Seconds to wait for an answer</FieldLabel>
                  <Input value={field.state.value} onValueChange={field.handleChange} onBlur={field.handleBlur} inputMode="numeric" />
                  <FieldError data-part="field-error" />
                </Field>
              )}
            </form.Field>
          </CollapsiblePanel>
        </Collapsible>
      </SheetBody>
      <SheetFooter>
        <Button appearance="subtle" className="me-auto" onClick={() => onTest?.(form.state.values.address)}>
          Test address
        </Button>
        <SheetClose render={<Button appearance="secondary" />}>Cancel</SheetClose>
        <Button type="submit" appearance="primary" data-part="main-action">
          Save
        </Button>
      </SheetFooter>
    </Form>
  );
}
