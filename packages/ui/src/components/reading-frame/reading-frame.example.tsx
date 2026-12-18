import { EmptyState, EmptyStateDescription, EmptyStateTitle } from "@/components/empty-state/empty-state";
import { ReadingFrame } from "@/components/reading-frame/reading-frame";
import { SettingsCard } from "@/components/settings-card/settings-card";
import { SettingsGroup } from "@/components/settings-group/settings-group";
import { Switch } from "@/components/switch/switch";
import { ArrowClockwise, Globe, Server } from "@/lib/icons";

/** The smallest useful ReadingFrame: a paragraph that stops at the reading width. */
export function ReadingFrameMinimal() {
  return (
    <ReadingFrame>
      <p className="text-body-1 text-fg">Profiles shared with the workspace are kept on the server.</p>
    </ReadingFrame>
  );
}

/** A settings section: its title and two groups, then the stress content. */
export function ReadingFrameRealistic() {
  return (
    <div className="flex flex-col gap-stack-xl">
      <ReadingFrame>
        <h1 className="text-title-3 text-fg">Network</h1>
        <SettingsGroup label="Connections">
          <SettingsCard icon={Server} label="Keep connections open" control={<Switch defaultChecked />} />
          <SettingsCard icon={Globe} label="Use the system proxy" control={<Switch />} />
        </SettingsGroup>
        <SettingsGroup label="Updates">
          <SettingsCard icon={ArrowClockwise} label="Check for updates" control={<Switch defaultChecked />} />
        </SettingsGroup>
      </ReadingFrame>
      <ReadingFrameStress />
    </div>
  );
}

/** Stress content (guidelines §6): empty, an 80-character value with no spaces, Vietnamese. */
export function ReadingFrameStress() {
  return (
    <ReadingFrame>
      <EmptyState>
        <EmptyStateTitle>No NATS connections added</EmptyStateTitle>
      </EmptyState>
      <p className="text-body-1 text-fg wrap-break-word">orders-eu-west-1-production-replica-reader-pool-primary-connection-string-value-long</p>
      <SettingsGroup label="Kết nối">
        <SettingsCard label="Giữ kết nối mở khi chuyển sang thẻ khác" description="Áp dụng cho mọi kết nối mới" control={<Switch />} />
      </SettingsGroup>
    </ReadingFrame>
  );
}
