import { SettingsCard } from "@/components/settings-card/settings-card";
import { Select, SelectItem } from "@/components/select/select";
import { Switch } from "@/components/switch/switch";
import { ArrowClockwise, Globe, LockClosed, Server } from "@/lib/icons";

/** The smallest useful SettingsCard: a name and a switch. */
export function SettingsCardMinimal() {
  return <SettingsCard label="Open links in a new tab" control={<Switch defaultChecked />} />;
}

const languages = [
  { value: "en", label: "English" },
  { value: "vi", label: "Tiếng Việt" },
];

/** Cards of a settings page as they stack in a group, then the stress cases of the guidelines (§6). */
export function SettingsCardRealistic() {
  return (
    <div className="flex w-full max-w-reading flex-col gap-stack-xl">
      <div className="flex flex-col gap-stack-xs">
        <SettingsCard
          icon={Globe}
          label="Language"
          control={
            <Select aria-label="Language" items={languages} defaultValue="en" className="w-panel-xs">
              {languages.map((language) => (
                <SelectItem key={language.value} value={language.value}>
                  {language.label}
                </SelectItem>
              ))}
            </Select>
          }
        />
        <SettingsCard icon={ArrowClockwise} label="Check for updates" description="Once a day, from the update server of this installation" control={<Switch defaultChecked />} />
        <SettingsCard icon={Server} label="Keep connections open" control={<Switch />} />
      </div>
      <SettingsCardStress />
    </div>
  );
}

/** Stress content (guidelines §6): an 80-character name with no spaces, Vietnamese, a disabled setting with its reason, no caption and no control. */
export function SettingsCardStress() {
  return (
    <div className="flex flex-col gap-stack-xs">
      <SettingsCard icon={Server} label="orders-eu-west-1-production-replica-reader-pool-primary-connection-limit-override" description="orders-eu-west-1-production-replica-reader-pool-primary-connection-limit-override-value" control={<Switch />} />
      <SettingsCard icon={Globe} label="Mở liên kết trong thẻ mới thay vì thay thế trang hiện tại" description="Áp dụng cho mọi liên kết trong bảng điều khiển" control={<Switch defaultChecked />} />
      <SettingsCard icon={LockClosed} label="Sign in with a single sign-on provider" disabled description="Uses the provider set for this workspace" disabledReason="Managed by your administrator" control={<Switch disabled defaultChecked />} />
      <SettingsCard label="Workspace" description="Personal" />
    </div>
  );
}
