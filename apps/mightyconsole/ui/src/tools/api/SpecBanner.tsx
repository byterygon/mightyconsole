// "Spec updated" (DOC-30 §3.4, mockup c-banner): shown on the API's page and on a request until
// I open the change log or dismiss it; says what the new version changed and how it touches my
// own requests. It is per person: it goes when the version I have seen is today's.
import { useTranslation } from "react-i18next";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RelativeTime } from "@/components/ui/relative-time";
import type { TabProps } from "../types";
import { impactOf } from "./changes";
import { markSeen, useApiState } from "./state";

export function SpecBanner({ connId, client, openTab, note, className }: Pick<TabProps, "connId" | "client" | "openTab" | "note"> & { className?: string }) {
  const { t } = useTranslation("api");
  const { changes, versions, items } = useApiState(connId);
  if (connId === null || !changes || !versions) return null;
  const current = versions.versions.find((v) => v.version === versions.current);
  const counts: string[] = [];
  if (changes.added.length > 0) counts.push(t(($) => $.banner.added, { count: changes.added.length }));
  if (changes.removed.length > 0) counts.push(t(($) => $.banner.removed, { count: changes.removed.length }));
  if (changes.moved.length > 0) counts.push(t(($) => $.banner.moved, { count: changes.moved.length }));
  if (changes.changed.length > 0) counts.push(t(($) => $.banner.changed, { count: changes.changed.length }));
  const impact = impactOf(items);
  const open = () => {
    openTab({ kind: "api.changes", params: {}, title: t(($) => $.changes.tab) });
    void markSeen(client, connId).catch((e: unknown) => note(e));
  };
  return (
    <Alert intent="info" data-testid="spec-banner" {...(className ? { className } : {})}>
      <AlertTitle>{t(($) => $.banner.title)}</AlertTitle>
      <AlertDescription>
        <span className="flex flex-wrap gap-x-inline-md">
          {counts.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </span>
        {current ? (
          <span className="block">
            {t(($) => $.spec.version, { version: current.version })} · <RelativeTime date={current.fetchedAt} />
          </span>
        ) : null}
        {impact.missing.length > 0 ? <span className="block">{t(($) => $.banner.missing, { count: impact.missing.length })}</span> : null}
        {impact.notInSpec.length > 0 ? <span className="block">{t(($) => $.banner.notIn, { count: impact.notInSpec.length })}</span> : null}
      </AlertDescription>
      <AlertActions>
        <Button size="small" appearance="secondary" onClick={open}>
          {t(($) => $.banner.see)}
        </Button>
        <Button size="small" appearance="subtle" onClick={() => void markSeen(client, connId).catch((e: unknown) => note(e))}>
          {t(($) => $.banner.dismiss)}
        </Button>
      </AlertActions>
    </Alert>
  );
}
