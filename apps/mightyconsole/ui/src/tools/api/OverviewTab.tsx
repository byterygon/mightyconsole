// The API's page (DOC-30 §3.4, §3.7; mockup t-overview, st-firstsync, st-syncfail; OQ 44): its
// spec link and the copy the server keeps (version, when it was taken, the last attempt), Sync
// now, and its environments, where each person picks the one their requests go to. The cards of
// the overview that lead to the change log, drift, samples, clean-up and import are TSK-269's.
import { useTranslation } from "react-i18next";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { RelativeTime } from "@/components/ui/relative-time";
import { ArrowClockwise, History, Shield } from "@/lib/icons";
import type { TabProps } from "../types";
import { ENV_TEXT, environmentsOf, envColor, specOf } from "./profile";
import { SpecBanner } from "./SpecBanner";
import { chooseEnvironment, syncNow, useApiState } from "./state";

export function OverviewTab({ profile, connId, client, note, openTab }: TabProps) {
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const spec = specOf(profile.fields);
  const envs = environmentsOf(profile.fields);
  const { versions, index, prefs } = state;
  const current = versions?.versions.find((v) => v.version === versions.current);
  const last = versions?.lastAttempt;
  const failed = last !== undefined && last.outcome === "failed";
  // The server's default until I choose: the first that is not protected (§3.17.2, mockup t-first).
  const active = prefs?.activeEnvironment;

  return (
    <Page>
      <PageHeader
        title={profile.name}
        adornment={index ? <Badge variant="neutral">{`${index.title} ${index.infoVersion}`}</Badge> : null}
        subtitle={spec ? t(($) => $.overview.subtitle, { count: index?.total ?? 0, openapi: index?.openapi ?? "" }) : t(($) => $.overview.plain)}
        actions={
          <>
            <Button appearance="subtle" onClick={() => openTab({ kind: "api.history", params: {}, title: t(($) => $.history.tab) })}>
              <Icon icon={History} /> {t(($) => $.history.tab)}
            </Button>
            {spec ? (
              <Button appearance="subtle" loading={state.syncing} onClick={() => void syncNow(client, connId)}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.spec.syncNow)}
              </Button>
            ) : null}
          </>
        }
      />
      <PageRegion className="flex flex-col gap-stack-lg overflow-auto p-inset-lg">
        <SpecBanner connId={connId} client={client} openTab={openTab} note={note} />
        {state.error ? <ErrorState error={note(state.error)} /> : null}
        {state.loading && !versions ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
        {spec && failed ? (
          <Alert intent="warning" data-testid="sync-failed">
            <AlertTitle>
              {t(($) => $.spec.failedTitle)} · <RelativeTime date={last.at} />
            </AlertTitle>
            <AlertDescription>{current ? t(($) => $.spec.failedKept, { error: last.error ?? "", version: current.version }) : (last.error ?? "")}</AlertDescription>
          </Alert>
        ) : null}
        {spec && versions && versions.current === undefined && !failed ? (
          <Alert intent="info" data-testid="first-sync">
            <AlertTitle>{t(($) => $.spec.noneTitle)}</AlertTitle>
            <AlertDescription>{state.syncing ? t(($) => $.spec.noneSyncing) : t(($) => $.spec.noneLine)}</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid gap-stack-lg md:grid-cols-2">
          {spec ? (
            <section className="flex flex-col gap-stack-sm" aria-labelledby="api-spec">
              <h3 id="api-spec" className="text-body-1-strong">{t(($) => $.overview.spec)}</h3>
              <DescriptionList layout="aligned">
                <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.overview.link)}</DescriptionListTerm>
                <DescriptionListDetails className="font-mono break-all">{spec.link}</DescriptionListDetails>
</DescriptionListItem>
                {versions?.resolvedUrl ? (
                  <>
                    <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.overview.found)}</DescriptionListTerm>
                    <DescriptionListDetails className="font-mono break-all">{versions.resolvedUrl}</DescriptionListDetails>
</DescriptionListItem>
                  </>
                ) : null}
                <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.overview.copy)}</DescriptionListTerm>
                <DescriptionListDetails data-testid="spec-copy">
                  {current ? (
                    <>
                      {t(($) => $.spec.version, { version: current.version })} · <RelativeTime date={current.fetchedAt} />
                    </>
                  ) : (
                    t(($) => $.overview.noCopy)
                  )}
                </DescriptionListDetails>
</DescriptionListItem>
                <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.overview.background)}</DescriptionListTerm>
                <DescriptionListDetails>{t(($) => $.overview.backgroundLine)}</DescriptionListDetails>
</DescriptionListItem>
              </DescriptionList>
            </section>
          ) : null}
          <section className="flex flex-col gap-stack-sm" aria-labelledby="api-envs">
            <h3 id="api-envs" className="text-body-1-strong">{t(($) => $.overview.environments)}</h3>
            <RadioGroup aria-label={t(($) => $.overview.activeEnvironment)} value={active ?? ""} onValueChange={(v) => void chooseEnvironment(client, connId, String(v)).catch((e: unknown) => note(e))} className="gap-stack-sm">
              {envs.map((e) => (
                <label key={e.id} className="flex items-center gap-inline-md" data-environment={e.id}>
                  <RadioGroupItem value={e.id} />
                  <span aria-hidden="true" className={ENV_TEXT[envColor(e)]}>●</span>
                  <span className="text-body-1-strong">{e.name}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-caption-1 text-fg-muted">{e.baseUrl}</span>
                  {e.protected ? (
                    <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
                      <Icon icon={Shield} /> {t(($) => $.env.protected)}
                    </span>
                  ) : null}
                </label>
              ))}
            </RadioGroup>
            {prefs && !prefs.environmentChosen ? <p className="text-caption-1 text-fg-muted">{t(($) => $.env.pickFirst)}</p> : null}
          </section>
        </div>
      </PageRegion>
    </Page>
  );
}
