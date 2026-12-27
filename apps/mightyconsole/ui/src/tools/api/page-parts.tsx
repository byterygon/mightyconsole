// What the parts of an API's page share: their places with their titles, the row of a part under
// the tabs, and the switch between the two halves of Changes.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageBar } from "@/app/page";
import { Icon } from "@/components/ui/icon";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { i18n } from "@/i18n/i18n";
import { Shield } from "@/lib/icons";
import type { TabPlace, TabProps } from "../types";
import { candidates } from "./changes";
import { ENV_TEXT, type Environment, envColor } from "./profile";
import { useApiState } from "./state";

/** The title of a part's tab; undefined for a kind that is not a part of the page. */
export function partTitle(kind: string): string | undefined {
  switch (kind) {
    case "api.overview":
      return i18n.t(($) => $.tree.overview, { ns: "api" });
    case "api.docs":
      return i18n.t(($) => $.docs.tab, { ns: "api" });
    case "api.changes":
      return i18n.t(($) => $.changes.tab, { ns: "api" });
    case "api.cleanup":
      return i18n.t(($) => $.cleanup.tab, { ns: "api" });
    case "api.drift":
      return i18n.t(($) => $.drift.tab, { ns: "api" });
    case "api.samples":
      return i18n.t(($) => $.sample.title, { ns: "api" });
    case "api.history":
      return i18n.t(($) => $.history.tab, { ns: "api" });
    case "api.scripts":
      return i18n.t(($) => $.scripts.title, { ns: "api" });
    case "api.runs":
      return i18n.t(($) => $.run.tab, { ns: "api" });
    case "api.trash":
      return i18n.t(($) => $.trash.tab, { ns: "api" });
    default:
      return undefined;
  }
}

export const placeOf = (kind: string): TabPlace => ({ kind, params: {}, title: partTitle(kind) ?? "" });

/** An environment in its colour; its id when the API has it no more. */
export function EnvName({ env, id }: { env: Environment | undefined; id: string }) {
  const { t } = useTranslation("api");
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-inline-xs">
      {env ? (
        <span aria-hidden="true" className={ENV_TEXT[envColor(env)]}>
          ●
        </span>
      ) : null}
      <span className="truncate">{env?.name ?? id}</span>
      {env?.protected ? <Icon icon={Shield} size="sm" label={t(($) => $.env.protected)} /> : null}
    </span>
  );
}

/** The row under the tabs: what the part shows, and its actions. */
export function PartBar({ line, children }: { line?: ReactNode; children?: ReactNode }) {
  return (
    <PageBar>
      <p className="min-w-panel-xs flex-1 text-body-1 text-fg-muted">{line}</p>
      {children}
    </PageBar>
  );
}

/** Change log or Clean up, the two halves of Changes. */
export function ChangesSwitch({ connId, tab, navigate }: Pick<TabProps, "connId" | "tab"> & { navigate: TabProps["navigate"] | undefined }) {
  const { t } = useTranslation("api");
  const n = candidates(useApiState(connId).items, Date.now()).length;
  return (
    <ToggleGroup aria-label={t(($) => $.page.changesParts)} size="small" value={[tab.kind]} onValueChange={(v) => v[0] && navigate?.(placeOf(String(v[0])))}>
      <ToggleGroupItem value="api.changes">{t(($) => $.overview.changeLog)}</ToggleGroupItem>
      <ToggleGroupItem value="api.cleanup">{t(($) => $.page.cleanup, { n })}</ToggleGroupItem>
    </ToggleGroup>
  );
}
