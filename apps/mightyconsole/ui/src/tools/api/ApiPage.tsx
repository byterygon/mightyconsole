// The API's page (mockup a-page, a-empty; DOC-30 §3.4, §3.16, §3.17): the API's name with Sync now,
// Edit and Import/Export, four summary cards, then its parts as tabs. Each part keeps the URL it had
// as a page of its own, so a tab here is a place (`api.changes`, `api.drift`, …) of the same
// workspace tab. Clean up is the second half of Changes.
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { RelativeTime } from "@/components/ui/relative-time";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiMineSecret } from "@/gen/api";
import { Add, ArrowClockwise, ArrowExport, ArrowImport, BookOpen, CheckmarkCircle, Edit, Link, MoreHorizontal, Play, Search } from "@/lib/icons";
import type { TabProps } from "../types";
import { candidates } from "./changes";
import { ChangesTab } from "./ChangesTab";
import { CleanupTab } from "./CleanupTab";
import { ContractSheet } from "./ContractSheet";
import { DocsTab } from "./DocsTab";
import { DriftTab } from "./DriftTab";
import { HistoryTab } from "./HistoryTab";
import { ExportDialog, ImportDialog } from "./ImportExport";
import { placeOf } from "./page-parts";
import { environmentsOf, setupOf, specOf } from "./profile";
import { ReplaceDialog } from "./ReplaceDialog";
import { RunSheet } from "./RunSheet";
import { openRun } from "./runs";
import { RunsTab } from "./RunsTab";
import { SamplesTab } from "./SamplesTab";
import { ScriptsTab } from "./ScriptsTab";
import { SetupList } from "./SetupList";
import { SpecBanner } from "./SpecBanner";
import { reloadDrift, syncNow, useApiState } from "./state";
import { TrashTab } from "./TrashTab";
import { openNew } from "./tree";

/** The tab each place shows under; the API's own link opens on the docs. */
const TAB_OF: Record<string, string> = { "api.docs": "api.overview", "api.cleanup": "api.changes" };

/** What the docs show above themselves: the first sync, a new version, what is left to set up. */
function Docs(props: TabProps & { connId: string }) {
  const { profile, connId, client, note, openTab, editProfile } = props;
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  const spec = specOf(profile.fields);
  // My secrets, for the set-up list's "done" marks.
  const [mine, setMine] = useState<ApiMineSecret[]>([]);
  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => client.api.mine.secrets.status({ connId }))
      .then((s) => !gone && setMine(s.secrets))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client, connId]);
  const env = environmentsOf(profile.fields).find((e) => e.id === state.prefs?.activeEnvironment);
  const above = (
    <>
      <SpecBanner connId={connId} client={client} openTab={openTab} note={note} />
      {env ? <SetupList client={client} connId={connId} env={env} items={setupOf(profile.fields)} fields={profile.fields} mine={mine} apiHas={profile.storedSecrets ?? []} onSecret={(saved) => setMine((all) => [...all.filter((m) => m.field !== saved.field), saved])} /> : null}
    </>
  );
  if (state.index) return <DocsTab {...props} above={above} />;
  return (
    <PageRegion className="flex flex-col gap-stack-lg overflow-auto p-inset-lg">
      {above}
      {state.loading && !state.versions ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
      {spec && state.versions && state.versions.current === undefined && state.versions.lastAttempt?.outcome !== "failed" ? (
        <Alert intent="info" data-testid="first-sync">
          <AlertTitle>{t(($) => $.spec.noneTitle)}</AlertTitle>
          <AlertDescription>{state.syncing ? t(($) => $.spec.noneSyncing) : t(($) => $.spec.noneLine)}</AlertDescription>
        </Alert>
      ) : null}
      {spec ? null : (
        <EmptyPart icon={BookOpen} title={t(($) => $.page.noSpec, { name: profile.name })}>
          <Button appearance="primary" onClick={() => editProfile?.()}>
            <Icon icon={Link} /> {t(($) => $.page.linkSpec)}
          </Button>
          <Button appearance="secondary" onClick={() => openTab(openNew(null))}>
            <Icon icon={Add} /> {t(($) => $.folder.newRequest)}
          </Button>
        </EmptyPart>
      )}
    </PageRegion>
  );
}

export function ApiPage(props: TabProps) {
  const { profile, connId, client, note, tab, navigate, openTab, editProfile } = props;
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  const [starting, setStarting] = useState(false);
  const [contracting, setContracting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const spec = specOf(profile.fields);
  const { versions, index, changes, drift } = state;
  const version = versions?.current;
  useEffect(() => {
    // A refusal leaves the card without a number.
    if (connId !== null && version !== undefined) void reloadDrift(client, connId).catch(() => undefined);
  }, [client, connId, version]);
  // After every hook: the page opens before the connection is up and must keep its hooks when it is.
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  // An endpoint's samples are a page of their own, under the endpoint in the tree.
  if (tab.kind === "api.samples" && typeof tab.params["endpoint"] === "string") return <SamplesTab {...props} />;

  const current = versions?.versions.find((v) => v.version === version);
  const last = versions?.lastAttempt;
  const requests = state.items.filter((i) => i.kind === "request").length;
  const folders = state.items.length - requests;
  const cleanable = candidates(state.items, Date.now()).length;
  const changed = changes ? changes.added.length + changes.removed.length + changes.moved.length + changes.changed.length : 0;
  const shown = TAB_OF[tab.kind] ?? tab.kind;
  const card = (id: string, label: string, value: number | null, line: ReactNode) => (
    <Stat size="sm" data-testid={`card-${id}`} className="rounded-md border border-border-subtle p-inset-md">
      <StatLabel>{label}</StatLabel>
      <StatValue>{value ?? "—"}</StatValue>
      <StatDescription>{line}</StatDescription>
    </Stat>
  );
  // The API's spec is what a contract run compares with.
  const onContract = version === undefined ? undefined : () => setContracting(true);
  const part = () => {
    switch (tab.kind) {
      case "api.changes":
        return <ChangesTab {...props} />;
      case "api.cleanup":
        return <CleanupTab {...props} />;
      case "api.drift":
        return <DriftTab {...props} onContract={onContract} />;
      case "api.samples":
        return <SamplesTab {...props} />;
      case "api.history":
        return <HistoryTab {...props} />;
      case "api.scripts":
        return <ScriptsTab {...props} />;
      case "api.runs":
        return <RunsTab {...props} onStart={requests > 0 ? () => setStarting(true) : undefined} onContract={onContract} />;
      case "api.trash":
        return <TrashTab {...props} />;
      default:
        return <Docs {...props} connId={connId} />;
    }
  };

  return (
    <Page>
      <PageHeader
        title={profile.name}
        adornment={index ? <Badge variant="neutral">{`${index.title} ${index.infoVersion}`}</Badge> : null}
        subtitle={spec ? [index ? `OpenAPI ${index.openapi}` : null, versions?.resolvedUrl ?? spec.link].filter(Boolean).join(" · ") : t(($) => $.overview.plain)}
        actions={
          <>
            {spec ? (
              <Button appearance="subtle" loading={state.syncing} onClick={() => void syncNow(client, connId)}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.spec.syncNow)}
              </Button>
            ) : null}
            {requests > 0 && tab.kind !== "api.runs" ? (
              <Button appearance="secondary" onClick={() => setStarting(true)}>
                <Icon icon={Play} /> {t(($) => $.run.menu)}
              </Button>
            ) : null}
            <Button appearance="secondary" onClick={() => editProfile?.()}>
              <Icon icon={Edit} /> {t(($) => $.page.edit)}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.request.more)} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label={t(($) => $.request.more)}>
                {onContract ? (
                  <DropdownMenuItem onClick={onContract}>
                    <Icon icon={CheckmarkCircle} /> {t(($) => $.contract.menu)}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={() => setImporting(true)}>
                  <Icon icon={ArrowImport} /> {t(($) => $.import.menu)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setExporting(true)}>
                  <Icon icon={ArrowExport} /> {t(($) => $.exportDialog.button)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setReplacing(true)}>
                  <Icon icon={Search} /> {t(($) => $.replace.menu)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {state.error || (spec && last?.outcome === "failed") ? (
        <div className="flex flex-col gap-stack-md px-inset-lg pt-stack-md">
          {state.error ? <ErrorState error={note(state.error)} /> : null}
          {spec && last?.outcome === "failed" ? (
            <Alert intent="warning" data-testid="sync-failed">
              <AlertTitle>
                {t(($) => $.spec.failedTitle)} · <RelativeTime date={last.at} />
              </AlertTitle>
              <AlertDescription>{current ? t(($) => $.spec.failedKept, { error: last.error ?? "", version: current.version }) : (last.error ?? "")}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : null}
      {index && current ? (
        <div role="group" aria-label={t(($) => $.page.summary)} className="grid shrink-0 grid-cols-2 gap-inline-lg px-inset-lg pt-stack-md lg:grid-cols-4">
          {card(
            "endpoints",
            t(($) => $.page.endpoints),
            index.total,
            <span data-testid="spec-copy">
              {t(($) => $.spec.version, { version: current.version })} · <RelativeTime date={current.fetchedAt} />
            </span>,
          )}
          {card("requests", t(($) => $.page.requests), requests, t(($) => $.page.inFolders, { count: folders }))}
          {card("changes", t(($) => $.page.changes), changed + cleanable, t(($) => $.page.changesLine, { changed, cleanable }))}
          {card("drift", t(($) => $.page.drift), drift?.rows ?? null, drift ? t(($) => $.page.driftLine, { count: drift.endpoints }) : null)}
        </div>
      ) : null}
      <Tabs value={shown} onValueChange={(v) => navigate?.(placeOf(String(v)))} className="mt-stack-md flex min-h-0 flex-1 flex-col gap-0">
        <TabsList aria-label={t(($) => $.page.parts)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
          <TabsTrigger value="api.overview">{t(($) => $.docs.tab)}</TabsTrigger>
          <TabsTrigger value="api.changes">{t(($) => $.changes.tab)}</TabsTrigger>
          <TabsTrigger value="api.drift">{t(($) => $.drift.tab)}</TabsTrigger>
          <TabsTrigger value="api.samples">{t(($) => $.sample.title)}</TabsTrigger>
          <TabsTrigger value="api.runs">{t(($) => $.run.tab)}</TabsTrigger>
          <TabsTrigger value="api.history">{t(($) => $.history.tab)}</TabsTrigger>
          <TabsTrigger value="api.scripts">{t(($) => $.scripts.title)}</TabsTrigger>
          <TabsTrigger value="api.trash">{t(($) => $.trash.tab)}</TabsTrigger>
        </TabsList>
        <TabsContent value={shown} className="flex min-h-0 flex-1 flex-col">
          {part()}
        </TabsContent>
      </Tabs>
      <ImportDialog open={importing} onOpenChange={setImporting} client={client} connId={connId} envs={environmentsOf(profile.fields)} active={state.prefs?.activeEnvironment} />
      {starting ? <RunSheet client={client} connId={connId} profile={profile} name={profile.name} among={null} onClose={() => setStarting(false)} onStarted={(run) => openTab(openRun(run, profile.name))} /> : null}
      {contracting ? <ContractSheet client={client} connId={connId} profile={profile} onClose={() => setContracting(false)} onStarted={(run) => openTab(openRun(run, profile.name, true))} /> : null}
      {replacing ? <ReplaceDialog client={client} connId={connId} onClose={() => setReplacing(false)} /> : null}
      {exporting ? <ExportDialog onClose={() => setExporting(false)} client={client} connId={connId} name={profile.name} active={state.prefs?.activeEnvironment} /> : null}
    </Page>
  );
}
