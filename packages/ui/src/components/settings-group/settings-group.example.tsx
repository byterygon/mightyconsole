import { SettingsCard } from "@/components/settings-card/settings-card";
import { SettingsGroup } from "@/components/settings-group/settings-group";
import { Switch } from "@/components/switch/switch";
import { ArrowClockwise, Globe, LockClosed, Server } from "@/lib/icons";

/** The smallest useful SettingsGroup: a header over two cards. */
export function SettingsGroupMinimal() {
  return (
    <SettingsGroup label="Updates">
      <SettingsCard label="Check for updates" control={<Switch defaultChecked />} />
      <SettingsCard label="Include pre-releases" control={<Switch />} />
    </SettingsGroup>
  );
}

/** Two groups of a settings page, spaced apart as a ReadingFrame spaces them, then the stress content. */
export function SettingsGroupRealistic() {
  return (
    <div className="flex w-full max-w-reading flex-col gap-stack-xl">
      <SettingsGroup label="Network">
        <SettingsCard icon={Server} label="Keep connections open" control={<Switch defaultChecked />} />
        <SettingsCard icon={Globe} label="Use the system proxy" description="Applies to every new connection" control={<Switch />} />
      </SettingsGroup>
      <SettingsGroup label="Updates">
        <SettingsCard icon={ArrowClockwise} label="Check for updates" control={<Switch defaultChecked />} />
      </SettingsGroup>
      <SettingsGroupStress />
    </div>
  );
}

/** Stress content (guidelines §6): a group with no cards, an 80-character header with no spaces, Vietnamese, a disabled setting with its reason. */
export function SettingsGroupStress() {
  return (
    <div className="flex flex-col gap-stack-xl">
      <SettingsGroup label="Extensions" />
      <SettingsGroup label="orders-eu-west-1-production-replica-reader-pool-primary-connection-settings-group">
        <SettingsCard label="Keep connections open" control={<Switch />} />
      </SettingsGroup>
      <SettingsGroup label="Bảo mật và đăng nhập">
        <SettingsCard icon={LockClosed} label="Đăng nhập một lần" disabled disabledReason="Do quản trị viên quản lý" control={<Switch disabled />} />
        <SettingsCard icon={Globe} label="Ghi nhớ thiết bị này trong 30 ngày" control={<Switch defaultChecked />} />
      </SettingsGroup>
    </div>
  );
}
