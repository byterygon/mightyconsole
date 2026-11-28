import { Field, FieldDescription, FieldLabel } from "@/components/field/field";
import { InfoHint } from "@/components/info-hint/info-hint";
import { Input } from "@/components/input/input";

/** The smallest useful InfoHint: a field's label with the longer explanation behind the icon. */
export function InfoHintMinimal() {
  return (
    <Field className="w-panel-xs">
      <div className="flex items-center gap-inline-xs">
        <FieldLabel>Endpoint</FieldLabel>
        <InfoHint label="About Endpoint">The frontend's host:port. Temporal Cloud: your-namespace.a1b2c.tmprl.cloud:7233.</InfoHint>
      </div>
      <Input placeholder="localhost:7233" />
    </Field>
  );
}

/** A field keeps one short line under the control and the rest behind the icon (open from the start, so the gallery shows it). */
export function InfoHintRealistic() {
  return (
    <Field className="w-panel-xs pt-stack-xl">
      <div className="flex items-center gap-inline-xs">
        <FieldLabel>Host key</FieldLabel>
        <InfoHint label="About Host key" defaultOpen>
          Checked every time anything connects to this host. A different key stops the connection; there is no option to skip the check.
        </InfoHint>
      </div>
      <Input readOnly value="SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8" className="font-mono" />
      <FieldDescription>Trusted. A different key stops the connection.</FieldDescription>
    </Field>
  );
}
