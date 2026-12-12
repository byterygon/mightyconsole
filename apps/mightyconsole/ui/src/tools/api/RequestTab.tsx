// A request (DOC-30 §3.5, §3.16; mockup t-tree, r-params, r-headers): one of my saved requests, or
// a new one filled from its endpoint and kept once I save it. The URL bar shows where it goes (the
// active environment's base URL, set by the API's editors, then the path); Params come from the
// spec; Headers are mine. Ctrl+S saves. Auth, Body, Variables and Send arrive in the next steps of
// TSK-268.
import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLeaveGuard } from "@/app/leave-guard";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { KeyValueEditor, type KeyValueEntry } from "@/components/ui/key-value-editor";
import { Select, SelectItem } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiAuthChoice, ApiFinding, ApiItem, ApiItemDraft, ApiParamValue } from "@/gen/api";
import { LockClosed, Save, Warning } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { AuthPanel } from "./AuthPanel";
import { BodyPanel, bodyOfKind, kindOf } from "./BodyPanel";
import { bodyTypesOf, paramsOf, summaryOf, type SpecParam } from "./operation";
import { environmentsOf } from "./profile";
import { reloadItems, useApiState } from "./state";
import { Method } from "./tree";
import { VariablesPanel } from "./VariablesPanel";

type Draft = ApiItemDraft & { etag?: string };

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

const blank = (key: string, method: string, path: string, name: string): Draft => ({
  kind: "request",
  name,
  endpoint: key,
  method,
  path,
  params: [],
  headers: [],
  auth: { kind: "inherit" },
  variables: {},
  after: [],
});
const fromItem = ({ basis: _basis, createdAt: _c, updatedAt: _u, ...item }: ApiItem): Draft => item;

/** The value of a param in the draft, "" when none. */
const valueOf = (d: Draft, p: Pick<ApiParamValue, "in" | "name">) => d.params.find((v) => v.in === p.in && v.name === p.name)?.value ?? "";

function withValue(d: Draft, p: Pick<ApiParamValue, "in" | "name">, value: string): Draft {
  const rest = d.params.filter((v) => !(v.in === p.in && v.name === p.name));
  return { ...d, params: value === "" ? rest : [...rest, { in: p.in, name: p.name, value, sendAnyway: false }] };
}

/** The path with each `{name}` replaced by its value, kept as `{name}` when empty. */
const filled = (path: string, d: Draft) => path.replace(/\{([^}]+)\}/g, (all, name: string) => valueOf(d, { in: "path", name }) || all);

export function RequestTab({ profile, connId, client, tab, note, navigate }: TabProps) {
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  // `new`: a request outside the spec, in the folder it names ("" for none).
  const params = tab.params as { request?: string; endpoint?: string; new?: string };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<Draft | null>(null);
  // A new request as it opened: a preview until the person changes it (§3.1).
  const [start, setStart] = useState<Draft | null>(null);
  const [saveError, setSaveError] = useState<DescribedError | null>(null);
  const [spec, setSpec] = useState<SpecParam[] | null>(null);
  const [bodyTypes, setBodyTypes] = useState<string[]>([]);
  const [inherited, setInherited] = useState<ApiAuthChoice | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [findings, setFindings] = useState<ApiFinding[]>([]);
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved ?? start);
  useLeaveGuard(dirty);

  useEffect(() => {
    if (connId === null) return;
    let gone = false;
    setError(null);
    (async () => {
      const got = params.request ? await client.api.requests.get({ connId, id: params.request }) : null;
      const item = got?.request ?? null;
      const key = item?.endpoint ?? params.endpoint ?? null;
      const detail = key ? await client.api.spec.endpoint({ connId, key, version: null }).catch(() => null) : null;
      if (gone) return;
      setSpec(detail ? paramsOf(detail) : null);
      const types = detail ? bodyTypesOf(detail) : [];
      setBodyTypes(types);
      setInherited(got?.inherited.auth);
      const outside = params.new !== undefined ? { ...blank("", "GET", "/", t(($) => $.folder.newRequest)), endpoint: null, ...(params.new ? { parent: params.new } : {}) } : null;
      const d = item ? fromItem(item) : detail ? { ...blank(detail.key, detail.method, detail.path, summaryOf(detail) || `${detail.method} ${detail.path}`), body: types[0] ? bodyOfKind(kindOf({ mediaType: types[0], text: "", form: [] }), types) : null } : outside;
      setDraft(d);
      setStart(d);
      setSaved(item ? d : null);
    })().catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t only names a new request
  }, [client, connId, params.request, params.endpoint, params.new]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (error) return <ErrorState error={note(error)} />;
  if (!draft) return <LoadingRows label={t(($) => $.request.loading)} />;

  const envs = environmentsOf(profile.fields);
  const active = envs.find((e) => e.id === state.prefs?.activeEnvironment);
  const method = draft.method ?? "GET";
  const path = draft.path ?? "";
  const inSpec = spec !== null && draft.endpoint;
  const query = draft.params.filter((p) => p.in === "query" && p.value !== "");
  const gone = inSpec ? draft.params.filter((v) => !spec.some((p) => p.in === v.in && p.name === v.name)) : [];

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const { etag, ...request } = draft;
      const out = await client.api.requests.save({ connId, request, etag: etag ?? null });
      const next = fromItem({ ...out, kind: out.kind });
      setFindings(out.findings);
      setDraft(next);
      setSaved(next);
      void reloadItems(client, connId);
      if (!params.request) navigate?.({ kind: "api.request", params: { request: out.id, name: out.name }, title: out.name }, { replace: true });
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
  const row = (p: SpecParam) => (
    <tr key={`${p.in} ${p.name}`} className="border-b border-border-subtle">
      <td className="py-stack-xs pe-inline-md font-mono text-body-1">
        {p.name}
        {p.required ? (
          <span className="text-danger-fg" title={t(($) => $.request.required)}>
            *
          </span>
        ) : null}
      </td>
      <td className="py-stack-xs pe-inline-md">
        <Input size="small" aria-label={t(($) => $.request.valueOf, { name: p.name })} className="font-mono" value={valueOf(draft, p)} placeholder={t(($) => $.request.empty)} onValueChange={(v) => setDraft(withValue(draft, p, v))} />
      </td>
      <td className={`py-stack-xs font-mono text-caption-1 text-fg-muted ${p.deprecated ? "line-through" : ""}`}>{p.type}</td>
    </tr>
  );
  const groups: { in: SpecParam["in"]; label: string }[] = [
    { in: "path", label: t(($) => $.request.inPath) },
    { in: "query", label: t(($) => $.request.inQuery) },
    { in: "header", label: t(($) => $.request.inHeader) },
    { in: "cookie", label: t(($) => $.request.inCookie) },
  ];

  return (
    <Page>
      <div onKeyDown={onKeyDown} className="contents">
        <PageHeader
          title={
            <Input aria-label={t(($) => $.request.name)} className="text-subtitle-2" value={draft.name} onValueChange={(name) => setDraft({ ...draft, name })} />
          }
          subtitle={
            <span className="flex items-center gap-inline-xs">
              <Method method={method} /> <span className="font-mono">{path}</span>
              {saved ? null : <span className="text-fg-muted">· {t(($) => $.request.notSaved)}</span>}
            </span>
          }
          actions={
            <Button appearance="subtle" loading={saving} disabled={!dirty && saved !== null} title={t(($) => $.request.saveKeys)} onClick={() => void save()}>
              <Icon icon={Save} /> {t(($) => $.request.save)}
            </Button>
          }
        />
        <PageRegion className="flex flex-col gap-stack-md overflow-auto p-inset-lg">
          <div className="flex min-w-0 items-center gap-inline-sm rounded-md border border-border-subtle p-inline-sm font-mono text-body-1" aria-label={t(($) => $.request.url)} role="group">
            {draft.endpoint ? (
              <Method method={method} />
            ) : (
              <Select size="small" aria-label={t(($) => $.request.method)} className="w-control-xl" items={METHODS.map((m) => ({ value: m, label: m }))} value={method} onValueChange={(m) => setDraft({ ...draft, method: String(m) })}>
                {METHODS.map((m) => (
                  <SelectItem key={m} value={m}>
                    <Method method={m} />
                  </SelectItem>
                ))}
              </Select>
            )}
            <span className="flex min-w-0 items-center">
            {active ? (
              <span className="flex shrink-0 items-center gap-inline-xs text-fg-muted" title={t(($) => $.request.baseHint, { name: active.name })}>
                <Icon icon={active.baseUrl.startsWith("http://") ? Warning : LockClosed} size="sm" />
                {active.baseUrl}
              </span>
            ) : (
              <span className="shrink-0 pe-inline-sm text-warning-fg">{t(($) => $.request.noEnvironment)}</span>
            )}
            {draft.endpoint ? null : <Input size="small" aria-label={t(($) => $.request.path)} className="min-w-0 flex-1 font-mono" value={path} onValueChange={(p) => setDraft({ ...draft, path: p })} />}
            <span className="min-w-0 truncate">
              {draft.endpoint ? filled(path, draft) : ""}
              {query.length > 0 ? `?${query.map((q) => `${q.name}=${q.value}`).join("&")}` : ""}
            </span>
            </span>
          </div>
          {saveError ? (
            <Alert intent="danger" data-testid="save-error">
              <AlertTitle>{t(($) => $.request.notSavedTitle)}</AlertTitle>
              <AlertDescription>{saveError.title}</AlertDescription>
            </Alert>
          ) : null}
          {findings.length > 0 ? (
            <Alert intent="warning" data-testid="secret-findings">
              <AlertTitle>{t(($) => $.request.findingsTitle, { count: findings.length })}</AlertTitle>
              <AlertDescription>{t(($) => $.request.findingsLine, { places: findings.map((f) => f.place).join(", ") })}</AlertDescription>
            </Alert>
          ) : null}
          <Tabs defaultValue="params">
            <TabsList aria-label={t(($) => $.request.parts)}>
              <TabsTrigger value="params">{t(($) => $.request.params)}</TabsTrigger>
              <TabsTrigger value="headers">{t(($) => $.request.headers)}</TabsTrigger>
              <TabsTrigger value="auth">{t(($) => $.request.auth)}</TabsTrigger>
              <TabsTrigger value="body">{t(($) => $.request.body)}</TabsTrigger>
              <TabsTrigger value="variables">{t(($) => $.request.variables)}</TabsTrigger>
            </TabsList>
            <TabsContent value="params" className="pt-stack-md">
              {inSpec ? (
                spec.length === 0 && gone.length === 0 ? (
                  <p className="text-body-1 text-fg-muted">{t(($) => $.request.noParams)}</p>
                ) : (
                  <table className="w-full" aria-label={t(($) => $.request.params)}>
                    <thead>
                      <tr className="text-start text-caption-1 text-fg-muted">
                        <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colName)}</th>
                        <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colValue)}</th>
                        <th className="text-start font-normal">{t(($) => $.request.colType)}</th>
                      </tr>
                    </thead>
                    {groups.map((g) => {
                      const rows = spec.filter((p) => p.in === g.in);
                      return rows.length > 0 ? (
                        <tbody key={g.in}>
                          <tr>
                            <th colSpan={3} className="pt-stack-sm text-start text-caption-1-strong text-fg-muted">
                              {g.label}
                            </th>
                          </tr>
                          {rows.map(row)}
                        </tbody>
                      ) : null;
                    })}
                    {gone.length > 0 ? (
                      <tbody>
                        <tr>
                          <th colSpan={3} className="pt-stack-sm text-start text-caption-1-strong text-fg-muted">
                            {t(($) => $.request.gone)}
                          </th>
                        </tr>
                        {gone.map((v) => row({ in: v.in, name: v.name, required: false, type: "—", description: "", deprecated: true }))}
                      </tbody>
                    ) : null}
                  </table>
                )
              ) : (
                <KeyValueEditor
                  aria-label={t(($) => $.request.queryParams)}
                  keyLabel={t(($) => $.request.colName)}
                  value={draft.params.filter((p) => p.in === "query").map((p) => ({ key: p.name, value: p.value }))}
                  onChange={(rows: KeyValueEntry[]) => setDraft({ ...draft, params: [...draft.params.filter((p) => p.in !== "query"), ...rows.map((r) => ({ in: "query" as const, name: r.key, value: r.value, sendAnyway: false }))] })}
                  addLabel={t(($) => $.request.addParam)}
                  size="small"
                />
              )}
              {inSpec ? <p className="pt-stack-sm text-caption-1 text-fg-muted">{t(($) => $.request.paramsNote)}</p> : <p className="pt-stack-sm text-caption-1 text-fg-muted">{t(($) => $.request.outsideNote)}</p>}
            </TabsContent>
            <TabsContent value="headers" className="pt-stack-md">
              <KeyValueEditor
                aria-label={t(($) => $.request.headers)}
                keyLabel={t(($) => $.request.colName)}
                allowDuplicates
                value={draft.headers.map((h) => ({ key: h.name, value: h.value }))}
                onChange={(rows: KeyValueEntry[]) => setDraft({ ...draft, headers: rows.map((r) => ({ name: r.key, value: r.value })) })}
                addLabel={t(($) => $.request.addHeader)}
                size="small"
              />
            </TabsContent>
            <TabsContent value="auth" className="pt-stack-md">
              <AuthPanel client={client} connId={connId} profile={profile} env={active} auth={draft.auth} inherited={inherited} onChange={(auth) => setDraft({ ...draft, auth })} />
            </TabsContent>
            <TabsContent value="body" className="pt-stack-md">
              <BodyPanel client={client} connId={connId} body={draft.body} specTypes={bodyTypes} onChange={(body) => setDraft({ ...draft, body })} />
            </TabsContent>
            <TabsContent value="variables" className="pt-stack-md">
              <VariablesPanel client={client} connId={connId} env={active} />
            </TabsContent>
          </Tabs>
        </PageRegion>
      </div>
    </Page>
  );
}
