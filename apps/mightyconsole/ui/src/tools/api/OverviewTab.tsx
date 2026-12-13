// The API's page (DOC-30 §3.4, §3.7; mockup t-overview, st-firstsync, st-syncfail; OQ 44): its
// spec link and the copy the server keeps (version, when it was taken, the last attempt), Sync
// now, and its environments, where each person picks the one their requests go to. The cards of
// the overview that lead to the change log, drift, samples, clean-up and import are TSK-269's.
import { useEffect, useState } from "react";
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
import { ArrowClockwise, ArrowExport, ArrowImport, BookOpen, BoxMultiple, Delete, Flash, History, Shield } from "@/lib/icons";
import type { IconDefinition } from "@/lib/icons";
import type { ApiMineSecret } from "@/gen/api";
import type { TabProps } from "../types";
import { candidates } from "./CleanupTab";
import { ExportDialog, ImportDialog } from "./ImportExport";
import { SetupList } from "./SetupList";
import { ENV_TEXT, environmentsOf, envColor, setupOf, specOf } from "./profile";
import { SpecBanner } from "./SpecBanner";
import { chooseEnvironment, syncNow, useApiState } from "./state";

export function OverviewTab({ profile, connId, client, note, openTab }: TabProps) {
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  const spec = specOf(profile.fields);
  const envs = environmentsOf(profile.fields);
  const { versions, index, prefs } = state;
  const current = versions?.versions.find((v) => v.version === versions.current);
  const last = versions?.lastAttempt;
  const failed = last !== undefined && last.outcome === "failed";
  // The server's default until I choose: the first that is not protected (§3.17.2, mockup t-first).
  const active = prefs?.activeEnvironment;
  // The drift report's size, for its card; a refusal leaves the card without a number.
  // My secrets, for the set-up list's "done" marks.
  const [mineSecrets, setMineSecrets] = useState<ApiMineSecret[]>([]);
  useEffect(() => {
    if (connId === null) return;
    let gone = false;
    Promise.resolve()
      .then(() => client.api.mine.secrets.status({ connId }))
      .then((s) => !gone && setMineSecrets(s.secrets))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client, connId]);
  const activeEnv = envs.find((e) => e.id === active);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [drift, setDrift] = useState<{ rows: number; endpoints: number } | null>(null);
  useEffect(() => {
    if (connId === null || !spec) return;
    let gone = false;
    Promise.resolve()
      .then(() => client.api.drift.list({ connId }))
      .then((d) => !gone && setDrift({ rows: d.rows.length, endpoints: new Set(d.rows.map((r) => r.endpoint)).size }))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stored copy's version decides when the report is read again
  }, [client, connId, versions?.current]);
  const card = (icon: IconDefinition, title: string, line: string, kind: string, id: string) => (
    <button key={id} type="button" data-testid={`card-${id}`} onClick={() => openTab({ kind, params: {}, title })} className="flex flex-col gap-stack-xs rounded-md border border-border-subtle p-inset-md text-start hover:bg-neutral-subtle">
      <span className="flex items-center gap-inline-sm text-body-1-strong">
        <Icon icon={icon} /> {title}
      </span>
      <span className="text-caption-1 text-fg-muted">{line}</span>
    </button>
  );
  const sampleEndpoints = new Set(state.samples.map((x) => x.endpoint)).size;
  const cleanable = candidates(state.items, Date.now()).length;
  // After every hook: the page opens before the connection is up and must keep its hooks when it is.
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  return (
    <Page>
      <PageHeader
        title={profile.name}
        adornment={index ? <Badge variant="neutral">{`${index.title} ${index.infoVersion}`}</Badge> : null}
        subtitle={spec ? t(($) => $.overview.subtitle, { count: index?.total ?? 0, openapi: index?.openapi ?? "" }) : t(($) => $.overview.plain)}
        actions={
          <>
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
        {activeEnv ? <SetupList client={client} connId={connId} env={activeEnv} items={setupOf(profile.fields)} fields={profile.fields} mine={mineSecrets} apiHas={profile.storedSecrets ?? []} onSecret={(saved) => setMineSecrets((all) => [...all.filter((m) => m.field !== saved.field), saved])} /> : null}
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
        <div className="grid gap-stack-md md:grid-cols-3" aria-label={t(($) => $.overview.more)}>
          {spec ? card(History, t(($) => $.overview.changeLog), t(($) => $.overview.changesLine, { count: versions?.versions.length ?? 0 }), "api.changes", "changes") : null}
          {spec ? card(BookOpen, t(($) => $.docs.tab), t(($) => $.overview.docsLine, { count: index?.total ?? 0 }), "api.docs", "docs") : null}
          {spec ? card(Flash, t(($) => $.drift.tab), drift ? t(($) => $.overview.driftLine, { count: drift.rows, endpoints: drift.endpoints }) : t(($) => $.overview.driftNone), "api.drift", "drift") : null}
          {card(BoxMultiple, t(($) => $.sample.title), t(($) => $.overview.samplesLine, { count: state.samples.length, endpoints: sampleEndpoints }), "api.samples", "samples")}
          {card(History, t(($) => $.history.tab), t(($) => $.overview.historyLine), "api.history", "history")}
          <div className="flex flex-col gap-stack-xs rounded-md border border-border-subtle p-inset-md" data-testid="card-transfer">
            <span className="text-body-1-strong">{t(($) => $.import.card)}</span>
            <span className="text-caption-1 text-fg-muted">{t(($) => $.import.cardLine)}</span>
            <span className="flex gap-inline-sm">
              <Button size="small" appearance="subtle" onClick={() => setImporting(true)}>
                <Icon icon={ArrowImport} /> {t(($) => $.import.title)}
              </Button>
              <Button size="small" appearance="subtle" onClick={() => setExporting(true)}>
                <Icon icon={ArrowExport} /> {t(($) => $.exportDialog.button)}
              </Button>
            </span>
          </div>
          {card(Delete, t(($) => $.cleanup.tab), t(($) => $.overview.cleanupLine, { count: cleanable }), "api.cleanup", "cleanup")}
        </div>
      </PageRegion>
      <ImportDialog open={importing} onOpenChange={setImporting} client={client} connId={connId} envs={envs} active={active} />
      <ExportDialog open={exporting} onOpenChange={setExporting} client={client} connId={connId} name={profile.name} active={active} />
    </Page>
  );
}
