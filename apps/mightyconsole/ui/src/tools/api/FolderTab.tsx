// A folder (DOC-30 §3.16; mockup f-folder): what it holds, and the auth, headers and variables its
// requests inherit (request → folder → API; at most 4 levels). Folder auth names a scheme, never
// holds a value. Its scripts and rules run around every request in it (DOC-39).
import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLeaveGuard } from "@/app/leave-guard";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { displayBinding } from "@/app/shortcuts";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiAuthChoice, ApiItem } from "@/gen/api";
import { Add, Folder, Play, Save } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AuthPanel } from "./AuthPanel";
import { HEADER_NAMES, Rows } from "./Rows";
import { afterOf, environmentsOf } from "./profile";
import { ScriptsPanel, countParts } from "./ScriptsPanel";
import { withScripts } from "./scripts";
import { RunSheet } from "./RunSheet";
import { openRun } from "./runs";
import { reloadItems, useApiState, useReread } from "./state";
import { badgeOf } from "./method";
import { Method, openRequest } from "./tree";
import { fromRows, valueRows } from "./variables";

type Draft = Omit<ApiItem, "basis" | "createdAt" | "updatedAt">;

export function FolderTab({ profile, connId, client, tab, note, openTab }: TabProps) {
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  const id = (tab.params as { folder?: string }).folder ?? "";
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<Draft | null>(null);
  const [inherited, setInherited] = useState<ApiAuthChoice | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<DescribedError | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  useLeaveGuard(dirty);
  const [starting, setStarting] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const showing = useReread(connId, id, dirty || saving, () => setReloadKey((k) => k + 1));
  useEffect(() => {
    if (connId === null || !id) return;
    let gone = false;
    client.api.requests
      .get({ connId, id })
      .then(({ request: { basis: _b, createdAt: _c, updatedAt, ...item }, inherited: up }) => {
        if (gone) return;
        setDraft(item);
        setSaved(item);
        setInherited(up.auth);
        showing(updatedAt);
      })
      .catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [client, connId, id, reloadKey, showing]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (error) return <ErrorState error={note(error)} />;
  if (!draft) return <LoadingRows label={t(($) => $.request.loading)} />;
  const env = environmentsOf(profile.fields).find((e) => e.id === state.prefs?.activeEnvironment);
  const held = state.items.filter((i) => i.parent === id && i.kind === "request");

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const out = await client.api.requests.save({ connId, request: draft, etag: draft.etag });
      const { findings: _f, basis: _b, createdAt: _c, updatedAt, ...next } = out;
      // What was typed while it saved stays, unsaved, on the new etag: the next save does not conflict.
      setDraft((now) => (now === null || JSON.stringify(now) === JSON.stringify(draft) ? next : { ...now, etag: next.etag }));
      setSaved(next);
      showing(updatedAt);
      void reloadItems(client, connId);
    } catch (e) {
      setSaveError(note(e));
    } finally {
      setSaving(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    }
  };

  return (
    <Page>
      <div onKeyDown={onKeyDown} className="contents">
        <PageHeader
          title={
            <span className="flex items-center gap-inline-sm">
              <Icon icon={Folder} /> {draft.name}
            </span>
          }
          subtitle={t(($) => $.folder.subtitle, { count: held.length })}
          actions={
            <>
              <Button appearance="subtle" onClick={() => openTab({ kind: "api.request", params: { new: id, name: t(($) => $.folder.newRequest) }, title: t(($) => $.folder.newRequest) })}>
                <Icon icon={Add} /> {t(($) => $.folder.addRequest)}
              </Button>
              <Button appearance="subtle" loading={saving} disabled={!dirty} title={t(($) => $.request.saveKeys, { keys: displayBinding("Mod+S") })} onClick={() => void save()}>
                <Icon icon={Save} /> {t(($) => $.request.save)}
              </Button>
              <Button appearance="primary" onClick={() => setStarting(true)}>
                <Icon icon={Play} /> {t(($) => $.run.menu)}
              </Button>
            </>
          }
        />
        <PageRegion className="flex flex-col gap-stack-md overflow-auto p-inset-lg">
          {saveError ? (
            <Alert intent="danger" data-testid="save-error">
              <AlertTitle>{t(($) => $.request.notSavedTitle)}</AlertTitle>
              <AlertDescription>{saveError.title}</AlertDescription>
            </Alert>
          ) : null}
          <Tabs defaultValue="auth">
            <TabsList aria-label={t(($) => $.folder.parts)}>
              <TabsTrigger value="requests">{t(($) => $.folder.requests)}</TabsTrigger>
              <TabsTrigger value="auth">{t(($) => $.request.auth)}</TabsTrigger>
              <TabsTrigger value="headers">{t(($) => $.request.headers)}</TabsTrigger>
              <TabsTrigger value="variables">{t(($) => $.request.variables)}</TabsTrigger>
              <TabsTrigger value="scripts">
                {t(($) => $.scripts.title)}
                {countParts(draft.scripts, draft.after) > 0 ? <span className="ps-inline-xs text-caption-1 text-fg-muted">{countParts(draft.scripts, draft.after)}</span> : null}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="requests" className="pt-stack-md">
              {held.length === 0 ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.folder.empty)}</p>
              ) : (
                <ul className="flex flex-col gap-stack-xs">
                  {held.map((r) => (
                    <li key={r.id}>
                      <Button appearance="subtle" onClick={() => openTab(openRequest(r))}>
                        {badgeOf(r) ? <Method method={badgeOf(r)!} /> : null} {r.name}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>
            <TabsContent value="auth" className="pt-stack-md">
              <AuthPanel client={client} connId={connId} profile={profile} env={env} auth={draft.auth} inherited={inherited} onChange={(auth) => setDraft({ ...draft, auth })} />
              <p className="pt-stack-sm text-caption-1 text-fg-muted">{t(($) => $.folder.authLine)}</p>
            </TabsContent>
            <TabsContent value="headers" className="pt-stack-md">
              <Rows label={t(($) => $.request.headers)} rows={draft.headers} onChange={(headers) => setDraft({ ...draft, headers })} addLabel={t(($) => $.request.addHeader)} suggestions={HEADER_NAMES} />
            </TabsContent>
            <TabsContent value="scripts" className="pt-stack-md">
              <ScriptsPanel of="folder" name={draft.name} api={profile.name} scripts={draft.scripts} rules={draft.after} onScripts={(scripts) => setDraft(withScripts(draft, scripts))} onRules={(after) => setDraft({ ...draft, after })} inherited={afterOf(profile.fields).length} />
            </TabsContent>
            <TabsContent value="variables" className="pt-stack-md">
              <KeyValueEditor aria-label={t(($) => $.folder.variables)} keyLabel={t(($) => $.request.colName)} value={valueRows(draft.variables)} onChange={(rows) => setDraft({ ...draft, variables: fromRows(draft.variables, rows) })} addLabel={t(($) => $.vars.add)} size="small" />
              <p className="pt-stack-sm text-caption-1 text-fg-muted">{t(($) => $.folder.variablesLine)}</p>
            </TabsContent>
          </Tabs>
        </PageRegion>
      </div>
      {starting ? <RunSheet client={client} connId={connId} profile={profile} name={draft.name} folder={id} among={[id]} onClose={() => setStarting(false)} onStarted={(run) => openTab(openRun(run, draft.name))} /> : null}
    </Page>
  );
}
