// A consumer's priority groups under its position bar (§6.3, Open questions 149 and 155; TSK-258):
// the policy and each group, with the client the server reports as pinned and Unpin. NATS 2.12
// keeps one pin per consumer and reports it on the first group only, so the others say so.
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import type { Refusal } from "@/app/access";
import { Gated } from "@/app/access-ui";
import type { NatsConsumerInfo } from "@/gen/api";
import { Dismiss } from "@/lib/icons";
import { formatDuration, formatUs } from "./format";
import { useTranslation } from "react-i18next";

export interface PriorityGroupsProps {
  info: NatsConsumerInfo;
  /** Why Unpin is refused to this person, or null. */
  gate: Refusal | null;
  disabled: boolean;
  onUnpin(pin: { group: string; client: string }): void;
}

export function PriorityGroups({ info, gate, disabled, onUnpin }: PriorityGroupsProps) {
  const { t } = useTranslation("nats");
  const c = info.config;
  const pinned = c.priorityPolicy === "pinnedClient";
  const policy = pinned
    ? t(($) => $.priority.summaryPinned, { time: formatDuration(c.priorityTimeoutMs ?? 0) })
    : c.priorityPolicy === "overflow"
      ? t(($) => $.priority.overflow)
      : t(($) => $.priority.prioritized);
  return (
    <section aria-label={t(($) => $.priority.title)} className="flex flex-col gap-stack-sm">
      <div className="flex flex-wrap items-center gap-inline-sm">
        <h3 className="text-body-1-strong text-fg">{t(($) => $.priority.title)}</h3>
        <span className="text-caption-1 text-fg-muted">{policy}</span>
        {pinned ? <InfoHint label={t(($) => $.priority.title)}>{t(($) => $.priority.pinnedHint)}</InfoHint> : null}
      </div>
      <ul className="flex flex-col gap-stack-xs">
        {(c.priorityGroups ?? []).map((group) => {
          const state = info.priorityGroups?.find((g) => g.group === group);
          const client = state?.pinnedClientId;
          return (
            <li key={group} className="flex min-h-control-md flex-wrap items-center gap-inline-md text-body-1 text-fg">
              <span className="font-mono text-body-1-strong">{group}</span>
              {!pinned ? null : client ? (
                <>
                  <span>{t(($) => $.priority.pinnedTo, { id: client })}</span>
                  <span className="text-fg-muted">{t(($) => $.priority.since, { time: formatUs(state.pinnedSinceUs) })}</span>
                  <span className="flex-1" />
                  <Gated refusal={gate}>
                    <Button appearance="secondary" onClick={() => onUnpin({ group, client })} disabled={disabled}>
                      <Icon icon={Dismiss} /> {t(($) => $.priority.unpin)}
                    </Button>
                  </Gated>
                </>
              ) : (
                <span className="text-fg-muted">{state ? t(($) => $.priority.nobody) : t(($) => $.priority.noOwnPin)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
