// The owner of something new (DOC-27 §3.7; mockup add-conn, set-host-new): Personal, each
// workspace the person administers, Shared with `profiles.manage`. One radio per owner, its name
// and one short line; the rules sit behind the label's info icon (TSK-163). Nothing is drawn when
// there is only one owner to choose.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InfoHint } from "@/components/ui/info-hint";
import { Icon } from "@/components/ui/icon";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Cube, Globe, Person } from "@/lib/icons";
import { useAccess } from "../access-ui";
import { type OwnerKey, PERSONAL, SHARED, ownerLabel, workspaceNames, workspaceOf } from "./owners";

/** An owner's icon: a person, a workspace (a stand-in, mockup decision 18) or the tenant. */
export function OwnerIcon({ owner }: { owner: OwnerKey }) {
  return <Icon icon={workspaceOf(owner) ? Cube : owner === SHARED ? Globe : Person} tone="muted" />;
}

export interface OwnerChoiceProps {
  /** The owners offered, in order. */
  owners: readonly OwnerKey[];
  value: OwnerKey;
  onChange: (owner: OwnerKey) => void;
  /** What is being made: a connection, an SSH host or a route (the lines differ). */
  what: "connection" | "sshHost" | "route";
  /** A line of the owner's own instead of the default (the shared profile's audience). */
  describe?: (owner: OwnerKey) => ReactNode;
  disabled?: boolean;
}

export function OwnerChoice({ owners, value, onChange, what, describe, disabled }: OwnerChoiceProps) {
  const { t } = useTranslation("workspaces");
  const names = workspaceNames(useAccess().me);
  if (owners.length < 2) return null;
  const line = (owner: OwnerKey): ReactNode => {
    const own = describe?.(owner);
    if (own !== undefined) return own;
    if (workspaceOf(owner)) return what === "connection" ? t(($) => $.owner.workspaceLine) : t(($) => $.owner.workspaceHostLine, { workspace: ownerLabel(owner, names) });
    if (owner === SHARED) return what === "connection" ? t(($) => $.owner.sharedLine) : t(($) => $.owner.sharedHostLine);
    return what === "connection" ? t(($) => $.owner.personalLine) : t(($) => $.owner.personalHostLine);
  };
  return (
    <fieldset className="flex flex-col gap-stack-sm" data-testid="owner-choice">
      <legend className="flex items-center gap-inline-xs text-body-1-strong">
        {t(($) => $.owner.label)}
        <InfoHint label={t(($) => $.owner.about)}>{what === "connection" ? t(($) => $.owner.hint) : t(($) => $.owner.hostHint)}</InfoHint>
      </legend>
      <RadioGroup aria-label={t(($) => $.owner.label)} value={value} onValueChange={(v) => onChange(String(v))} disabled={disabled}>
        {owners.map((owner) => (
          <label key={owner} className="flex items-start gap-inline-sm" data-owner-option={owner}>
            <RadioGroupItem value={owner} />
            <span className="flex flex-col">
              <span className="flex items-center gap-inline-xs text-body-1">
                <OwnerIcon owner={owner} />
                {ownerLabel(owner, names)}
              </span>
              <span className="text-caption-1 text-fg-muted" {...(owner === SHARED ? { "data-testid": "audience" } : {})}>
                {line(owner)}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

/** An owner in a table cell: its icon and name (mockup set-hosts). */
export function OwnerCell({ owner }: { owner: OwnerKey }) {
  const names = workspaceNames(useAccess().me);
  return (
    <span className="inline-flex items-center gap-inline-xs" data-owner-cell={owner}>
      <OwnerIcon owner={owner} />
      {ownerLabel(owner, names)}
    </span>
  );
}

/** Every owner. */
export const ALL_OWNERS = "all";

/**
 * Settings → SSH hosts and Routes (mockup set-hosts, set-routes, decision 8): which owner's to
 * list. All, Personal, each workspace the person sees (and any a listed item names), Shared.
 */
export function OwnerFilter({ value, onChange, present }: { value: string; onChange: (value: string) => void; present: readonly OwnerKey[] }) {
  const { t } = useTranslation("workspaces");
  const names = workspaceNames(useAccess().me);
  const workspaces = [...new Set([...[...names.keys()].map((id) => `workspace:${id}`), ...present.filter((o) => workspaceOf(o) !== null)])].sort((a, b) => ownerLabel(a, names).localeCompare(ownerLabel(b, names)));
  const options = [ALL_OWNERS, PERSONAL, ...workspaces, SHARED];
  const label = (o: string) => (o === ALL_OWNERS ? t(($) => $.owner.all) : ownerLabel(o, names));
  const items = options.map((o) => ({ value: o, label: t(($) => $.owner.filter, { owner: label(o) }) }));
  return (
    <Select aria-label={t(($) => $.owner.filterLabel)} items={items} value={value} onValueChange={(v) => v && onChange(String(v))} className="w-panel-xs">
      {options.map((o) => (
        <SelectItem key={o} value={o}>
          <span className="flex items-center gap-inline-xs">
            {o === ALL_OWNERS ? null : <OwnerIcon owner={o} />}
            {label(o)}
          </span>
        </SelectItem>
      ))}
    </Select>
  );
}

/** What an owner filter keeps. */
export function ownerMatches(filter: string, owner: OwnerKey): boolean {
  return filter === ALL_OWNERS || filter === owner;
}
