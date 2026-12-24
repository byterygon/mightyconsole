// `docker.project { project, view }` (TSK-81 batch 4b, mockup frame docker-project-logs, DOC-21
// Open question 45 q): a Compose project's tab. The header names the project, its containers and
// its working dir; Logs merges its containers' logs by time (ProjectLogs), Containers is the
// Containers list kept to the project, with its menu that starts, stops or restarts them all; Stats
// is the host's Stats kept to the project (TSK-244). The project is read from the containers'
// labels and follows the host's container events. The head's Compose menu holds Up…, Down… and
// Clean up… (TSK-245, TSK-246, mockup frame c-menu); a project the server remembers without a
// container left shows as Down, with Up…, Clean up… and Forget (frame c-down-done). While Up runs,
// the tab shows Compose's output (frames c-up-run, st-up-fail).
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { deniedItem, Gated, useGateFor } from "@/app/access-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NoticeContext, Page, PageHeader } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { useTabView } from "@/app/tab-view";
import { str } from "@/app/router";
import type { ComposeProject, ContainerRow } from "@/gen/api";
import { ArrowDownload, ArrowUpload, ChevronDown, Delete, Dismiss, Stack } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { CleanupDialog, ComposeResultLines, DownDialog, cleanupToast, downToast, type ComposeResult } from "./compose-actions";
import { UpDialog, UpRun, notSshReason, upSpan, useTransport, useUpRequest, type UpStart } from "./compose-up";
import { ContainersTab } from "./ContainersTab";
import { changesRows, countWords } from "./format";
import { useDockerEvents } from "./live";
import { When } from "./parts";
import { ProjectLogs } from "./ProjectLogs";
import { RELOAD_DEBOUNCE_MS } from "./resources";
import { StatsView } from "./StatsWatch";
import { refreshTreeDown } from "./tree-data";

/** The project's views, the last word of its URL (DOC-21 §3.7). */
export const PROJECT_VIEWS = ["logs", "containers", "stats"] as const;
type ProjectView = (typeof PROJECT_VIEWS)[number];

const WORKING_DIR_LABEL = "com.docker.compose.project.working_dir";

export function ProjectTab(props: TabProps) {
  const { tab, profile, connId, client, note, onLive, useTabActions, navigate, active } = props;
  const project = str(tab.params["project"]);
  const { t } = useTranslation("docker");
  const [view, setView] = useTabView({ tab, navigate }, PROJECT_VIEWS, "logs");
  const [rows, setRows] = useState<ContainerRow[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  // The server's entry for a project without containers (`docker.compose.projects`, `down`).
  const [remembered, setRemembered] = useState<ComposeProject | null>(null);
  const [result, setResult] = useState<ComposeResult | null>(null);
  const [dialog, setDialog] = useState<"up" | "down" | "cleanup" | null>(null);
  const [run, setRun] = useState<UpStart | null>(null);
  /** Where the Containers view puts the actions on its selected rows. */
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const notify = useContext(NoticeContext);
  const downGate = useGateFor("docker.compose.down", t(($) => $.refusal.composeDown), profile);
  const cleanupGate = useGateFor("docker.compose.cleanup", t(($) => $.refusal.composeCleanup), profile);
  const forgetGate = useGateFor("docker.compose.forget", t(($) => $.refusal.composeForget), profile);
  const upGate = useGateFor("docker.compose.up", t(($) => $.refusal.composeUp), profile);
  // Up runs a command over the SSH login: off, with the reason, on a socket or TCP connection (frame u-socket).
  const notSsh = notSshReason(useTransport(client, connId), profile.name);
  useUpRequest(connId, project, () => setDialog("up"));
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Logs stay mounted once opened, so its streams (and the lines a restart leaves) go on while
  // Containers is shown.
  const [logsSeen, setLogsSeen] = useState(view === "logs");
  useEffect(() => {
    if (view === "logs") setLogsSeen(true);
  }, [view]);

  const load = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    try {
      const list = await client.docker.containers.list({ connId, all: true });
      if (mine !== generation.current) return;
      const mineRows = list.filter((r) => r.project === project).sort((a, b) => a.name.localeCompare(b.name));
      // Without containers, the project may be remembered (Down); a refused list says "gone".
      const known = mineRows.length > 0 ? null : await client.docker.compose.projects({ connId }).then((ps) => ps.find((p) => p.project === project && p.down) ?? null, () => null);
      if (mine !== generation.current) return;
      setRows(mineRows);
      setRemembered(known);
      setError(null);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note, project]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useDockerEvents({
    client,
    connId,
    active,
    types: ["container"],
    onEvent: (event) => {
      if (event.attributes["com.docker.compose.project"] !== project || !changesRows(event)) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), RELOAD_DEBOUNCE_MS);
    },
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const workingDir = rows?.map((r) => r.labels[WORKING_DIR_LABEL]).find(Boolean);
  const isDown = rows !== null && rows.length === 0 && remembered !== null;
  const changed = () => {
    refreshTreeDown(client, connId);
    void load();
  };
  const forget = async () => {
    setForgetting(true);
    try {
      await client.docker.compose.forget({ connId, project });
      setResult(null);
      changed();
    } catch (e) {
      setError(note(e));
    } finally {
      setForgetting(false);
    }
  };
  const upItem = upGate !== null ? deniedItem(upGate) : notSsh !== null ? { disabled: true, title: notSsh } : {};
  const composeMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button appearance="secondary" />}>
        <Icon icon={Stack} /> {t(($) => $.compose.menu)} <Icon icon={ChevronDown} size="sm" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={t(($) => $.compose.menuFor, { project })}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Compose</DropdownMenuLabel>
          <DropdownMenuItem {...upItem} onClick={() => setDialog("up")}>
            <Icon icon={ArrowUpload} /> {t(($) => $.compose.up.item)}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem danger {...deniedItem(downGate)} onClick={() => setDialog("down")}>
            <Icon icon={ArrowDownload} /> {t(($) => $.compose.downItem)}
          </DropdownMenuItem>
          <DropdownMenuItem danger {...deniedItem(cleanupGate)} onClick={() => setDialog("cleanup")}>
            <Icon icon={Delete} /> {t(($) => $.compose.cleanupItem)}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const upButton = (
    <Button appearance="primary" disabled={notSsh !== null} title={notSsh ?? undefined} onClick={() => setDialog("up")}>
      <Icon icon={ArrowUpload} /> {t(($) => $.compose.up.item)}
    </Button>
  );
  const downActions = (
    <>
      <Gated refusal={upGate}>{upButton}</Gated>
      <Gated refusal={cleanupGate}>
        <Button appearance="secondary" onClick={() => setDialog("cleanup")}>
          <Icon icon={Delete} /> {t(($) => $.compose.cleanupItem)}
        </Button>
      </Gated>
      <Gated refusal={forgetGate}>
        <Button appearance="subtle" loading={forgetting} onClick={() => void forget()}>
          <Icon icon={Dismiss} /> {t(($) => $.compose.forget)}
        </Button>
      </Gated>
    </>
  );
  const upDialog = (
    <UpDialog
      open={dialog === "up"}
      onOpenChange={(o) => setDialog(o ? "up" : null)}
      project={project}
      connId={connId}
      client={client}
      profile={profile}
      note={note}
      onStart={(start) => {
        setDialog(null);
        setResult(null);
        setRun({ ...start, id: Date.now(), at: Date.now() });
      }}
    />
  );
  if (run !== null) {
    return (
      <>
        <UpRun
          key={run.id}
          start={run}
          project={project}
          connId={connId}
          client={client}
          profile={profile}
          note={note}
          onDone={(summary) => {
            notify({ title: t(($) => $.compose.up.done, { project, duration: upSpan(summary.durationMs) }), type: "success" });
            setRun(null);
            setView("containers");
            changed();
          }}
          onStopWaiting={() => {
            notify({ title: t(($) => $.compose.up.stoppedWaiting, { project }), type: "warning" });
            setRun(null);
            changed();
          }}
          onAgain={() => setDialog("up")}
        />
        {upDialog}
      </>
    );
  }
  const subtitle = isDown ? [profile.name, t(($) => $.compose.noContainerLeft), remembered.configFiles ?? remembered.workingDir ?? null] : [profile.name, rows ? countWords(rows) : null, workingDir ?? null];
  return (
    <Page>
      <PageHeader
        title={project}
        adornment={
          <>
            <Badge appearance="tint" variant="neutral">
              {t(($) => $.project.badge)}
            </Badge>
            {isDown ? (
              <Badge appearance="tint" variant="neutral">
                {t(($) => $.compose.down)}
              </Badge>
            ) : null}
          </>
        }
        subtitle={subtitle.filter(Boolean).join(" · ")}
        actions={isDown ? downActions : rows !== null && rows.length > 0 ? (
          <>
            <span ref={setActionsSlot} className="contents" />
            {composeMenu}
          </>
        ) : null}
      />
      {error ? (
        <div className="px-inset-lg pt-stack-md">
          <ErrorState error={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {rows === null && loading ? <LoadingRows label={t(($) => $.project.loading)} /> : null}
      {rows !== null && rows.length === 0 && remembered === null ? <EmptyPart icon={Stack} title={t(($) => $.project.gone, { project, host: profile.name })} className="px-inset-lg" /> : null}
      {isDown ? (
        <DescriptionList layout="inline" className="px-inset-lg pt-stack-md">
          {remembered.workingDir ? (
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.compose.workingDir)}</DescriptionListTerm>
              <DescriptionListDetails className="font-mono">{remembered.workingDir}</DescriptionListDetails>
            </DescriptionListItem>
          ) : null}
          {remembered.configFiles ? (
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.compose.files)}</DescriptionListTerm>
              <DescriptionListDetails className="font-mono">{remembered.configFiles}</DescriptionListDetails>
            </DescriptionListItem>
          ) : null}
          {remembered.lastSeenMs !== undefined ? (
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.compose.lastSeen)}</DescriptionListTerm>
              <DescriptionListDetails>
                <Trans
                  t={t}
                  i18nKey={($) => $.compose.lastSeenWith}
                  values={{ containers: t(($) => $.count.container, { count: remembered.lastContainers ?? 0 }), services: t(($) => $.count.service, { count: remembered.lastServices ?? 0 }) }}
                  components={{ ago: <When ms={remembered.lastSeenMs} /> }}
                />
              </DescriptionListDetails>
            </DescriptionListItem>
          ) : null}
        </DescriptionList>
      ) : null}
      {result ? (
        <div className="mt-stack-md">
          <ComposeResultLines result={result} project={project} />
        </div>
      ) : null}
      {rows !== null && rows.length > 0 ? (
        <Tabs value={view} onValueChange={(v) => setView(v as ProjectView)} className="mt-stack-md flex min-h-0 flex-1 flex-col gap-0">
          <TabsList aria-label={t(($) => $.project.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="containers" count={rows.length} countLabel={[t(($) => $.noun.container, { count: 1 }), t(($) => $.noun.container, { count: 2 })]} showZero>
              {t(($) => $.view.containers)}
            </TabsTrigger>
            <TabsTrigger value="logs">{t(($) => $.view.logs)}</TabsTrigger>
            <TabsTrigger value="stats">{t(($) => $.view.stats)}</TabsTrigger>
          </TabsList>
          <TabsContent value="logs" keepMounted={logsSeen} className="flex min-h-0 flex-1 flex-col">
            {logsSeen ? <ProjectLogs client={client} connId={connId} note={note} onLive={onLive} useTabActions={useTabActions} active={active && view === "logs"} project={project} rows={rows} /> : null}
          </TabsContent>
          <TabsContent value="containers" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
            {view === "containers" ? <ContainersTab {...props} project={project} actionsSlot={actionsSlot} /> : null}
          </TabsContent>
          <TabsContent value="stats" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
            {view === "stats" ? <StatsView {...props} project={project} /> : null}
          </TabsContent>
        </Tabs>
      ) : null}
      {rows !== null ? (
        <>
          {upDialog}
          <DownDialog
            open={dialog === "down"}
            onOpenChange={(o) => setDialog(o ? "down" : null)}
            project={project}
            connId={connId}
            client={client}
            profile={profile}
            note={note}
            rows={rows}
            onDone={(out) => {
              setResult({ kind: "down", at: Date.now(), out });
              notify(downToast(project, out));
              changed();
            }}
          />
          <CleanupDialog
            open={dialog === "cleanup"}
            onOpenChange={(o) => setDialog(o ? "cleanup" : null)}
            project={project}
            connId={connId}
            client={client}
            profile={profile}
            note={note}
            onDone={(out) => {
              setResult({ kind: "cleanup", at: Date.now(), out });
              notify(cleanupToast(project, out));
              changed();
            }}
          />
        </>
      ) : null}
    </Page>
  );
}
