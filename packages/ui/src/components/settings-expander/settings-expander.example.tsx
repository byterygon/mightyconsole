import { Field, FieldDescription, FieldLabel } from "@/components/field/field";
import { Input } from "@/components/input/input";
import { SettingsExpander } from "@/components/settings-expander/settings-expander";
import { Textarea } from "@/components/textarea/textarea";
import { Globe, LockClosed, Server } from "@/lib/icons";

/** The smallest useful SettingsExpander: a name, its value, and one field inside. */
export function SettingsExpanderMinimal() {
  return (
    <SettingsExpander label="Proxy" value="None">
      <Field>
        <FieldLabel>Proxy URL</FieldLabel>
        <Input placeholder="None" />
      </Field>
    </SettingsExpander>
  );
}

/** A proxy setting open on its fields, beside a closed one, then the stress content. */
export function SettingsExpanderRealistic() {
  return (
    <div className="flex w-full max-w-reading flex-col gap-stack-xl">
      <div className="flex flex-col gap-stack-xs">
        <SettingsExpander icon={Globe} label="Proxy" description="For connections that leave this network" value="proxy.internal:3128" defaultOpen>
          <Field>
            <FieldLabel>Proxy URL</FieldLabel>
            <Input defaultValue="http://proxy.internal:3128" className="w-panel-sm" />
          </Field>
          <Field>
            <FieldLabel>Hosts reached directly</FieldLabel>
            <Textarea rows={3} defaultValue={"localhost\n*.internal"} />
            <FieldDescription>One per line</FieldDescription>
          </Field>
        </SettingsExpander>
        <SettingsExpander icon={Server} label="Trusted hosts" value="3 hosts">
          <Field>
            <FieldLabel>Hosts</FieldLabel>
            <Textarea rows={3} defaultValue={"db-1.internal\ndb-2.internal\nnats.internal"} />
          </Field>
        </SettingsExpander>
      </div>
      <SettingsExpanderStress />
    </div>
  );
}

/** Stress content (guidelines §6): nothing set, an 80-character value with no spaces, Vietnamese, a disabled setting with its reason. */
export function SettingsExpanderStress() {
  return (
    <div className="flex flex-col gap-stack-xs">
      <SettingsExpander icon={Server} label="Trusted hosts" value="None">
        <Field>
          <FieldLabel>Hosts</FieldLabel>
          <Textarea rows={3} />
        </Field>
      </SettingsExpander>
      <SettingsExpander icon={Globe} label="orders-eu-west-1-production-replica-reader-pool-primary-connection-proxy-setting" value="orders-eu-west-1-production-replica-reader-pool-primary-connection-proxy-host-name">
        <Field>
          <FieldLabel>Proxy URL</FieldLabel>
          <Input defaultValue="orders-eu-west-1-production-replica-reader-pool-primary-connection-proxy-host-name" />
        </Field>
      </SettingsExpander>
      <SettingsExpander icon={Globe} label="Máy chủ trung gian cho các kết nối ra ngoài" value="Không có">
        <Field>
          <FieldLabel>Địa chỉ máy chủ trung gian</FieldLabel>
          <Input />
        </Field>
      </SettingsExpander>
      <SettingsExpander icon={LockClosed} label="Certificate authorities" description="Used to check every TLS connection" value="2 certificates" disabled disabledReason="Managed by your administrator">
        <Field>
          <FieldLabel>Certificates</FieldLabel>
          <Textarea rows={3} />
        </Field>
      </SettingsExpander>
    </div>
  );
}
