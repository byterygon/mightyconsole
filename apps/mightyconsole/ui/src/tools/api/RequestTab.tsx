// A request (DOC-30 §3.5, §3.16; mockup t-tree, r-params, r-headers): one of my saved requests, or
// a new one filled from its endpoint and kept once I save it. Two rows stand above its parts (TSK-396,
// mockup api-request): its name, then the method, the environment, the URL and Send. Params come from the
// spec; Headers, Auth, Body and Variables are mine. Ctrl+S saves; Send (Ctrl+Enter) goes to the
// active environment through the server (§3.8), and the response shows below the request, or beside it.
import { Fragment, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Gated, deniedItem, useGateFor } from "@/app/access-ui";
import { useLeaveGuard } from "@/app/leave-guard";
import { readOwn, writeOwn } from "@/app/browser-data";
import { describeError } from "@/app/messages";
import { Page } from "@/app/page";
import { bindingOf, displayBinding } from "@/app/shortcuts";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogCancel, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Select, SelectItem } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiAuthChoice, ApiMineSecret, ApiEndpointDetail, ApiFinding, ApiFit, ApiHistoryEntry, ApiInherited, ApiItem, ApiItemDraft, ApiMark, ApiParamValue, ApiSendOutput } from "@/gen/api";
import { usePlaceLinks } from "@/app/place-link";
import { useFormat } from "@/i18n/format";
import { BoxMultiple, Code, Dismiss, Link, LockClosed, MoreHorizontal, PlugConnected, PlugDisconnected, Save, Send, Shield, Star, Warning } from "@/lib/icons";
import { useValueQuery } from "@/messaging/query";
import { download } from "../db/download";
import { mayEditProfile } from "../nats/monitor/HealthRulesSheet";
import type { DescribedError, TabProps } from "../types";
import { AttachDialog } from "./AttachDialog";
import { AuthPanel } from "./AuthPanel";
import { BodyPanel, asRaw, bodyOfKind, kindOf } from "./BodyPanel";
import { EndpointDocs } from "./EndpointDocs";
import { GraphqlMisfit } from "./GraphqlMisfit";
import { GraphqlPanel, type GraphqlSpot } from "./GraphqlPanel";
import { NEEDS_WRITE, namesEditor, useGraphqlRequest } from "./graphql-request";
import { checkQueries } from "./graphql-schema";
import { HeadersPanel } from "./HeadersPanel";
import { linesOf, record } from "./console";
import { type Followed, follow, openCount, useLiveState } from "./live";
import { Following, OpenConnections } from "./LiveParts";
import { bodyTypesOf, paramsOf, summaryOf, type SpecParam } from "./operation";
import { ENV_TEXT, type Environment, afterOf, envColor, environmentsOf, setupOf, sharedOf } from "./profile";
import { progressOf } from "./SetupList";
import { SpecBanner } from "./SpecBanner";
import { NotesPanel } from "./NotesPanel";
import { RequestHistory } from "./RequestHistory";
import { ResponsePane, type Shown } from "./ResponsePane";
import { PublishDialog } from "./PublishDialog";
import { Rows, RowsText, TextSwitch } from "./Rows";
import { isSent, paramsOfRows, urlOf, withUrl, withoutBlank } from "./row-text";
import { folderIdOf } from "./FolderField";
import { SaveAsDialog, findTwin } from "./SaveAsDialog";
import { ScriptsPanel, type ScriptSpot, countParts } from "./ScriptsPanel";
import { running, withScripts } from "./scripts";
import { SendButton, usePlan } from "./SendButton";
import { SettingsPanel } from "./SettingsPanel";
import { hasSettings } from "./settings";
import { SnippetsDialog } from "./SnippetsDialog";
import { shapeOf } from "./snippets";
import { moveToSecret, placeLabel, whereOf } from "./secrets";
import { fileNameOf, header, procedureOf, readBody, redirectOf } from "./send";
import { placeOf } from "./page-parts";
import { chooseEnvironment, reloadItems, reloadSamples, setVariables, toggleFavourite, touchRecent, useApiState, useReread } from "./state";
import { Method, openFolder } from "./tree";
import { WebsocketPanel, useMessages } from "./WebsocketPanel";
import { isWebsocket, websocketOf } from "./websocket";
import { NotSent, type Said, hostsOf, useSendStops } from "./SendStops";
import { VariableSuggest } from "./VariableSuggest";
import { variablesOf } from "./variables";
import { VaultPickDialog } from "./VaultDialogs";
import { VariablesPanel } from "./VariablesPanel";

type Draft = ApiItemDraft & { etag?: string };

/** The kinds of error of an API that did not open a connection. */
const UNOPENED = ["Connect", "Tls", "Auth", "Forbidden", "NotFound", "Remote"];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
/** A method as typed: one of the known ones in capitals, any other as written. */
const methodOf = (typed: string) => {
  const name = typed.trim();
  return METHODS.includes(name.toUpperCase()) ? name.toUpperCase() : name;
};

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
/** A new request of a kind with a page of its own, as the New menus name it. */
const freshOf = (params: { graphql?: boolean; websocket?: boolean }, names: { graphql: string; websocket: string; request: string }): Draft =>
  params.graphql
    ? { ...blank("", "POST", "/graphql", names.graphql), body: bodyOfKind("graphql", []), protocol: "graphql" }
    : params.websocket
      ? { ...blank("", "GET", "/", names.websocket), protocol: "websocket", websocket: { subprotocols: [], messages: [] } }
      : blank("", "GET", "/", names.request);
const fromItem = ({ basis: _basis, createdAt: _c, updatedAt: _u, ...item }: ApiItem): Draft => item;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The saved `next`, keeping each part changed in `now` since `sent` went to be saved, on the saved id and etag. */
function typedOver(sent: Draft, now: Draft, next: Draft): Draft {
  const out: Record<string, unknown> = { ...now };
  for (const k of new Set([...Object.keys(now), ...Object.keys(next)]) as Set<keyof Draft>) if (same(now[k], sent[k])) out[k] = next[k];
  return { ...(out as Draft), id: next.id ?? null, ...(next.etag ? { etag: next.etag } : {}) };
}

/** What a folder gives the requests in it: its own auth, headers and variables over those of the folders above. */
function givenBy({ request: folder, inherited: up }: { request: ApiItem; inherited: ApiInherited }): ApiInherited {
  const own = Object.fromEntries(Object.keys(folder.variables).map((name) => [name, folder.id]));
  return { ...up, ...(folder.auth.kind === "inherit" ? {} : { auth: folder.auth }), headers: [...folder.headers, ...up.headers], variables: { ...up.variables, ...folder.variables }, variablesFrom: { ...up.variablesFrom, ...own } };
}

const WIDE = "(min-width: 1600px)";
const wideMedia = () => (typeof matchMedia === "function" ? matchMedia(WIDE) : null);

/** Whether the response stands beside the request: in a wide window, or as the person last chose in this browser (DOC-30 OQ 42). */
function useBeside(): [boolean, (beside: boolean) => void] {
  const [chosen, setChosen] = useState(() => readOwn("api.response"));
  const wide = useSyncExternalStore(
    (changed) => {
      const media = wideMedia();
      media?.addEventListener("change", changed);
      return () => media?.removeEventListener("change", changed);
    },
    () => wideMedia()?.matches ?? false,
  );
  const choose = (on: boolean) => {
    const next = on ? "beside" : "below";
    writeOwn("api.response", next);
    setChosen(next);
  };
  return [chosen === null ? wide : chosen === "beside", choose];
}

/** The environment a send goes to, chosen for the whole API (DOC-30 OQ 43); its address is the tooltip. */
function EnvironmentPicker({ envs, active, onChoose }: { envs: readonly Environment[]; active: Environment | undefined; onChoose(id: string): void }) {
  const { t } = useTranslation("api");
  const name = (e: Environment) => (
    <span className="flex min-w-0 items-center gap-inline-xs font-sans">
      <span aria-hidden="true" className={ENV_TEXT[envColor(e)]}>
        ●
      </span>
      <span className="truncate">{e.name}</span>
      {e.protected ? <Icon icon={Shield} size="sm" label={t(($) => $.env.protected)} /> : null}
      {e.baseUrl.startsWith("http://") ? <Icon icon={Warning} size="sm" tone="warning" label={t(($) => $.response.unencrypted)} /> : null}
    </span>
  );
  return (
    <Select
      size="small"
      aria-label={t(($) => $.request.environment)}
      className={`w-auto max-w-panel-xs shrink-0 ${active?.protected ? "bg-danger-subtle text-danger-fg" : ""}`}
      placeholder={t(($) => $.request.noEnvironment)}
      title={active?.baseUrl}
      items={envs.map((e) => ({ value: e.id, label: name(e) }))}
      value={active?.id ?? null}
      onValueChange={(id) => id && onChoose(String(id))}
    >
      {envs.map((e) => (
        <SelectItem key={e.id} value={e.id}>
          <span className="flex min-w-0 items-center gap-inline-xl">
            {name(e)}
            <span className="ms-auto truncate font-mono text-caption-1 text-fg-muted">{e.baseUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "")}</span>
          </span>
        </SelectItem>
      ))}
    </Select>
  );
}

export function RequestTab({ profile, connId, client, tab, active: tabShown, note, navigate, openTab, updateProfile, useTabActions, onLive }: TabProps) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const state = useApiState(connId);
  // `new`: a request outside the spec, in the folder it names ("" for none).
  // `history`: a send of my history, as it was written, unsaved; `again` sends it once it is open.
  const params = tab.params as { request?: string; endpoint?: string; new?: string; history?: string; again?: boolean; graphql?: boolean; websocket?: boolean };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<Draft | null>(null);
  // A new request as it opened: a preview until the person changes it (§3.1).
  const [start, setStart] = useState<Draft | null>(null);
  const [saveError, setSaveError] = useState<DescribedError | null>(null);
  const [spec, setSpec] = useState<SpecParam[] | null>(null);
  const [bodyTypes, setBodyTypes] = useState<string[]>([]);
  const [operation, setOperation] = useState<ApiEndpointDetail | null>(null);
  const [bodyProblems, setBodyProblems] = useState(0);
  // Send was pressed: only then is an empty required param marked (guidelines §4.2).
  const [tried, setTried] = useState(false);
  // My secrets, for the set-up list: what is still missing for this environment (§3.17.8).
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
  // How the request fits the spec now (§3.5): where it is attached and the fields that no longer fit.
  const [fit, setFit] = useState<ApiFit | null>(null);
  const [specPath, setSpecPath] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [inherited, setInherited] = useState<ApiInherited | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [findings, setFindings] = useState<ApiFinding[]>([]);
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved ?? start);
  const [shown, setShown] = useState<Shown>({ kind: "none" });
  // What waits for the person's word before it goes to a protected environment.
  // `told`: a read the server counts as a write, and the answers given before that showed: they are not asked again.
  const [confirming, setConfirming] = useState<{ what: Draft; told?: { env: string; said: Said } } | null>(null);
  const [part, setPart] = useState<string | null>(null);
  /** A change to an HTTP request that loses something, while it is asked. */
  const [changing, setChanging] = useState<{ to: Draft; lost: boolean; from: string | null } | null>(null);
  const [querySpot, setQuerySpot] = useState<GraphqlSpot | null>(null);
  const [spot, setSpot] = useState<ScriptSpot | null>(null);
  const sending = useRef<AbortController | null>(null);
  const activeId = state.prefs?.activeEnvironment;
  const gql = useGraphqlRequest(draft, environmentsOf(profile.fields).find((e) => e.id === activeId));
  // A WebSocket: it opens and stays open, messages go out on it, and it always needs the right to write (DOC-41 §7).
  const ws = isWebsocket(draft);
  const writeGate = useGateFor("api.send.write", gql.on ? t(($) => $.graphql.refusal) : ws ? t(($) => $.websocket.refusal) : t(($) => $.send.refusal), profile);
  const uploadGate = useGateFor("api.schema.upload", "", profile);
  const publishGate = useGateFor("api.samples.publish", t(($) => $.publish.refusal), profile);
  const links = usePlaceLinks();
  const [publishing, setPublishing] = useState(false);
  const [savingAs, setSavingAs] = useState(false);
  const [coding, setCoding] = useState(false);
  const [published, setPublished] = useState<string | null>(null);
  const [notSecret, setNotSecret] = useState<string[]>([]);
  const [beside, setBeside] = useBeside();
  /** As the person dragged it; until then a GraphQL document gets more than half. */
  const [split, setSplit] = useState<number[] | null>(null);
  // The URL as it is being typed; the draft follows it while the path is the endpoint's.
  // `gives` is the URL it made of the draft: once a row changes that, the draft's URL shows again.
  const [typedUrl, setTypedUrl] = useState<{ text: string; gives: string; wrong: boolean } | null>(null);
  const [paramsText, setParamsText] = useState(false);
  const jq = useValueQuery({ client, profile, updateProfile });
  useEffect(() => () => sending.current?.abort(), []);
  const [listing, setListing] = useState(false);
  // Files on their way to the body or the message, or that failed: its part stays, out of sight, until they are there or it was read.
  const [uploads, setUploads] = useState(0);
  const countUpload = (more: 1 | -1) => setUploads((n) => n + more);
  const live = shown.kind === "done" ? shown.live : undefined;
  const liveState = useLiveState(live?.feed);
  const connected = liveState !== null && liveState !== "over";
  // The page goes, or shows another answer: nobody reads the connection any more.
  useEffect(() => () => live?.leave(), [live]);
  // Send again from History: once, when the request and my environment are known.
  const sendNow = useRef<() => Promise<boolean>>(async () => false);
  const { plan, setPlan, count: sentCount } = usePlan(sendNow);
  // The answer of the send under way goes to a file too.
  const toFile = useRef(false);
  // What a delay or a repeat was started for: another environment, or a write that must ask, ends it.
  /** A script may write whatever the method is: with one that runs, a person who may write sends as a write. */
  const procedureFor = (what: Draft): "read" | "write" => {
    if (isWebsocket(what)) return "write";
    const around = running(what, state.items, profile.fields);
    const needs = gql.needsOf(what);
    return (needs === undefined ? procedureOf(what.method ?? "GET") === "write" : needs !== null) || ((around.own || around.above) && writeGate === null) ? "write" : "read";
  };
  const asksFirst = draft !== null && procedureFor(draft) === "write" && environmentsOf(profile.fields).find((e) => e.id === activeId)?.protected === true;
  useEffect(() => setPlan(null), [activeId, asksFirst, setPlan]);
  const sentAgain = useRef(false);
  useEffect(() => {
    if (params.again && draft && state.prefs && !gql.waits && !sentAgain.current) {
      sentAgain.current = true;
      void sendNow.current();
    }
  });
  const showing = useReread(connId, params.request, dirty || saving, () => setReloadKey((k) => k + 1));
  const fieldId = useId();
  // The request the first save made: the tab moves to it, and has it already.
  const justSaved = useRef<string | null>(null);
  // A step to another request leaves the connection of this one. A send under way goes on, since a
  // write may have reached the API, but its answer is not shown there; what still waits or asks ends.
  const place = JSON.stringify([params.request, params.endpoint, params.new, params.history]);
  const wasAt = useRef(place);
  useEffect(() => {
    if (wasAt.current === place) return;
    wasAt.current = place;
    if (params.request !== undefined && params.request === justSaved.current) return;
    // Until the other request is there, nothing can send this one again.
    setDraft(null);
    sending.current = null;
    toFile.current = false;
    stops.cancel();
    messages.leave();
    setConfirming(null);
    setPlan(null);
    setShown((now) => (now.kind === "sending" || (now.kind === "done" && now.live) ? { kind: "none" } : now));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- before the load below forgets justSaved
  }, [place]);

  useEffect(() => {
    if (connId === null) return;
    let gone = false;
    setError(null);
    if (params.request !== undefined && params.request === justSaved.current) {
      justSaved.current = null;
      void touchRecent(client, connId, params.request).catch(() => undefined);
      // Only how it fits the spec and what its folders give it are new: the draft stays as typed.
      client.api.requests
        .get({ connId, id: params.request })
        .then((got) => {
          if (gone) return;
          setFit(got.fit);
          setInherited(got.inherited);
        })
        .catch(() => undefined);
      return () => {
        gone = true;
      };
    }
    (async () => {
      const got = params.request ? await client.api.requests.get({ connId, id: params.request }) : null;
      const item = got?.request ?? null;
      const past = !item && params.history ? await client.api.history.get({ connId, id: params.history }) : null;
      const sent = past?.request ?? null;
      // A moved request is read from the endpoint it was found at now.
      const key = (item ? (got?.fit.match.key ?? item.endpoint) : null) ?? sent?.endpoint ?? params.endpoint ?? null;
      const detail = key ? await client.api.spec.endpoint({ connId, key, version: null }).catch(() => null) : null;
      // A request not saved yet is told by its folder what it takes.
      const parent = item ? undefined : (sent?.parent ?? params.new);
      const given = got?.inherited ?? (parent ? await client.api.requests.get({ connId, id: parent }).then(givenBy, () => undefined) : undefined);
      if (gone) return;
      setTried(false);
      setSpec(detail ? paramsOf(detail) : null);
      setOperation(detail);
      setFit(got?.fit ?? null);
      setSpecPath(detail && item && got?.fit.match.state === "moved" ? detail.path : null);
      const types = detail ? bodyTypesOf(detail) : [];
      setBodyTypes(types);
      setInherited(given);
      const outside = params.new !== undefined ? { ...freshOf(params, { graphql: t(($) => $.graphql.newRequest), websocket: t(($) => $.websocket.newRequest), request: t(($) => $.folder.newRequest) }), endpoint: null, ...(params.new ? { parent: params.new } : {}) } : null;
      // A send from history is a new request: its id is dropped, so Save never overwrites the one it came from.
      const fromHistory = sent ? (({ id: _id, ...rest }) => ({ ...rest, name: rest.name || t(($) => $.request.untitled) }))(sent) : null;
      const d = item ? fromItem(item) : fromHistory ? fromHistory : detail ? { ...blank(detail.key, detail.method, detail.path, summaryOf(detail) || `${detail.method} ${detail.path}`), body: types[0] ? bodyOfKind(kindOf({ mediaType: types[0], text: "", form: [] }), types) : null } : outside;
      // Opening it puts it first among my recent ones (§3.17.4).
      const recent = item?.id ?? (!sent ? params.endpoint : undefined);
      if (recent) void touchRecent(client, connId, recent).catch(() => undefined);
      // The response as it was; Send again shows the new one.
      if (past && !params.again) setShown({ kind: "kept", detail: past });
      setDraft(d);
      if (d?.websocket) messages.start(d.websocket);
      setStart(d);
      setSaved(item ? d : null);
      if (item) showing(item.updatedAt);
    })().catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t only names a new request
  }, [client, connId, params.request, params.endpoint, params.new, params.history, reloadKey]);

  const draftVariables = draft?.variables;
  // The names of the server's vaults, for `{{vault:`; without one it is not offered.
  const [vaults, setVaults] = useState<string[]>([]);
  const [picking, setPicking] = useState<{ give(reference: string): void } | null>(null);
  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => client.vaults.list({}))
      .then(({ names }) => !gone && setVaults(names))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client]);
  const folderOf = useMemo(() => Object.fromEntries(Object.entries(inherited?.variablesFrom ?? {}).map(([name, id]) => [name, state.items.find((i) => i.id === id)?.name ?? ""])), [inherited?.variablesFrom, state.items]);
  // What `{{` offers in every field of the request (§3.7).
  const variables = useMemo(
    () => variablesOf({ envs: environmentsOf(profile.fields), env: activeId, mine: state.prefs?.variables ?? {}, request: draftVariables ?? {}, folder: inherited?.variables ?? {}, folderOf, api: sharedOf(profile.fields), allApis: state.allApis, mineSecrets, storedSecrets: profile.storedSecrets ?? [] }),
    [profile, activeId, state.prefs?.variables, state.allApis, draftVariables, inherited?.variables, folderOf, mineSecrets],
  );
  const stops = useSendStops({ variables });
  const messages = useMessages({ client, connId, given: websocketOf(draft ?? {}), onChange: (websocket) => setDraft((now) => now && { ...now, websocket }), live: ws ? live : undefined, hosts: fmt.list(hostsOf(environmentsOf(profile.fields).find((e) => shown.kind === "done" && e.id === shown.out.environment), "websocket")), variables, note });
  useLeaveGuard(dirty || messages.unsent);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (error) return <ErrorState error={note(error)} />;
  if (!draft) return <LoadingRows label={t(($) => $.request.loading)} />;

  const envs = environmentsOf(profile.fields);
  const active = envs.find((e) => e.id === state.prefs?.activeEnvironment);
  const method = draft.method ?? "GET";
  const path = specPath ?? draft.path ?? "";
  const inSpec = spec !== null && draft.endpoint;
  const known = inSpec ? spec : null;
  // A query param I added to the endpoint, or a second value of one of its own; not one the last sync removed.
  const isMine = (v: ApiParamValue) => v.in === "query" && v.sendAnyway && !(fit?.marks ?? []).some((m) => m.kind === "removed" && m.field === `query:${v.name}`);
  const gone = known ? draft.params.filter((v) => !isMine(v) && !known.some((p) => p.in === v.in && p.name === v.name)) : [];
  const indexOf = (p: Pick<ApiParamValue, "in" | "name">) => draft.params.findIndex((v) => v.in === p.in && v.name === p.name && !isMine(v));
  const valueOf = (p: Pick<ApiParamValue, "in" | "name">) => draft.params[indexOf(p)]?.value ?? "";
  /** The draft with a param changed in its place, or added; one with no value, not kept by a tick, goes. */
  const withParam = (p: Pick<ApiParamValue, "in" | "name">, patch: Partial<ApiParamValue>): Draft => {
    const at = indexOf(p);
    const next = { ...(draft.params[at] ?? { in: p.in, name: p.name, value: "", sendAnyway: false }), ...patch };
    if (!next.off) delete next.off;
    if (patch.value === "" && !next.sendAnyway) return { ...draft, params: draft.params.filter((_, i) => i !== at) };
    return { ...draft, params: at < 0 ? [...draft.params, next] : draft.params.map((v, i) => (i === at ? next : v)) };
  };

  const save = async (what: Draft = draft): Promise<{ findings: ApiFinding[]; next: Draft } | null> => {
    if (saving) return null;
    setSaving(true);
    setSaveError(null);
    try {
      const { etag, ...request } = withoutBlank(what);
      const out = await client.api.requests.save({ connId, request, etag: etag ?? null });
      const next = fromItem({ ...out, kind: out.kind });
      setFindings(out.findings);
      setNotSecret([]);
      // What was typed while it saved stays, unsaved, on the saved id and etag: the next save updates it.
      setDraft((now) => (now === null || same(now, draft) ? next : typedOver(draft, now, next)));
      setSaved(next);
      showing(out.updatedAt);
      const again = reloadItems(client, connId).catch(() => undefined);
      if (next.body?.graphql) void checkQueries(client, connId);
      if (!params.request) {
        // The tree has the row before the tab becomes the request's, so it can show it.
        await again;
        justSaved.current = out.id;
        navigate?.({ kind: "api.request", params: { request: out.id, name: out.name }, title: out.name }, { replace: true });
      }
      return { findings: out.findings, next };
    } catch (e) {
      setSaveError(note(e));
      return null;
    } finally {
      setSaving(false);
    }
  };
  // A new request outside the spec, opened with no folder: its first Save asks for a name and a folder.
  const asksWhere = saved === null && !draft.id && params.new === "";
  const saveOrAsk = () => (asksWhere ? setSavingAs(true) : void save());
  /** Moves a finding's value to my secret variable of the active environment, then saves again (§3.17.7). */
  const move = async (place: string): Promise<ApiFinding[]> => {
    if (!active) return findings;
    const moved = await moveToSecret(client, connId, active.id, draft, place);
    const out = await save({ ...draft, ...moved });
    return out?.findings ?? findings;
  };
  // What the star pins: my saved request, or the endpoint of one not saved yet.
  const pin = draft.id ?? (!params.history ? draft.endpoint : null) ?? null;
  const pinned = pin !== null && state.prefs?.favourites.includes(pin) === true;
  // Checks (§3.16): a required param with no value; the body's schema problems come from its editor. Sending is still allowed.
  const isMissing = (p: SpecParam) => tried && p.required && !draft.params.some((v) => v.in === p.in && v.name === p.name && v.value !== "");
  // Only a raw body has an editor that checks it: another kind chosen since has no problems.
  const bodyWrong = kindOf(draft.body) === "raw" ? bodyProblems : 0;
  const missing = inSpec ? spec.filter(isMissing).length : 0;
  // The set-up items still missing: sending says which one blocks it (§3.17.8).
  const notSetUp = active ? progressOf(setupOf(profile.fields), active, state.prefs?.variables ?? {}, mineSecrets, profile.storedSecrets ?? []).filter((x) => !x.done).map((x) => x.item.name) : [];
  /** A cURL command pasted into the URL becomes the request (§3.16); anything else pastes as text. */
  const pasteCurl = (pasted: string, claim: () => void) => {
    if (ws || !/^\s*curl\s/.test(pasted)) return;
    claim();
    client.api.requests
      .parseCurl({ connId, command: pasted })
      .then((parsed) => setDraft({ ...parsed, id: draft.id ?? null, name: draft.name, ...(draft.parent ? { parent: draft.parent } : {}), ...(draft.etag ? { etag: draft.etag } : {}) } as Draft))
      .catch((e: unknown) => note(e));
  };
  const write = ws || gql.on ? ws || gql.needs !== null : procedureOf(method) === "write";
  // What the last send refused, at its variable's row.
  const around = running(draft, state.items, profile.fields);
  const refused = shown.kind === "error" ? shown.error : null;
  const [first, second] = refused?.names ?? [];
  const problem =
    refused?.field === "variables.circle" && first ? { name: first, message: second === first ? t(($) => $.stop.rowItself) : t(($) => $.stop.rowCircle, { name: second ?? "" }) } : refused?.field === "variables.shared" && first ? { name: first, message: t(($) => $.stop.rowSecret, { name: second ?? "" }) } : undefined;
  /** A shared value kept as mine for this environment: only values of my own may name my secrets. */
  const makeMine = (name: string) => {
    const value = variables.find((g) => g.name === name)?.places[0]?.value;
    if (!active || value === undefined) return;
    const mine = state.prefs?.variables ?? {};
    setPart("variables");
    void setVariables(client, connId, { ...mine, [active.id]: { ...mine[active.id], [name]: value } }).then(
      () => setShown({ kind: "none" }),
      (e: unknown) => setShown({ kind: "error", error: note(e), env: active.id }),
    );
  };
  /** The request as one of HTTP: a POST of its JSON to where its GraphQL went. */
  const toHttp = () => {
    const given = draft.body!.graphql!;
    const base = (active?.baseUrl ?? "").replace(/\/+$/, "");
    const under = gql.address === undefined ? path : gql.address.startsWith(`${base}/`) ? gql.address.slice(base.length) : null;
    const moved = method !== "POST" || (under !== null && under !== path);
    const to: Draft = { ...draft, method: "POST", body: asRaw(given), path: under ?? path, ...(moved ? { endpoint: null } : {}) };
    const next = { to, lost: (given.initPayload ?? "").trim() !== "", from: under === null ? gql.address! : null };
    if (next.lost || next.from !== null) setChanging(next);
    else change(to);
  };
  const change = (to: Draft) => {
    setChanging(null);
    setPart("body");
    if (!to.endpoint) setSpecPath(null);
    setDraft(to);
  };
  const sendOff = !active || connected || gql.waits || shown.kind === "sending" || (write && writeGate !== null);
  /** Sends `what` (the draft, or a redirect's GET) to the active environment; a write to a protected one asks first (§3.17.2). */
  const send = async (what: Draft = draft, confirmed = false): Promise<boolean> => {
    if (!active || connected || gql.waits || shown.kind === "sending") return false;
    setTried(true);
    const procedure = confirmed ? "write" : procedureFor(what);
    // The server may still count a read as a write (`?tenant=1` of its own): it says so before anything
    // leaves, and then it goes as one, once.
    const isWrite = (e: unknown) => as === "read" && writeGate === null && describeError(e).field === NEEDS_WRITE;
    let as = procedure;
    let asks = false;
    let given: Said = {};
    if (procedure === "write" && active.protected && !confirmed) {
      setConfirming({ what });
      return false;
    }
    setConfirming(null);
    const said: Said = confirmed && confirming?.told?.env === active.id ? confirming.told.said : {};
    const controller = new AbortController();
    sending.current = controller;
    // Not after a step to another request: the page is that one's.
    const current = () => sending.current === controller;
    const env = active.id;
    const sentFrom = { tab: tab.id, name: what.name };
    const before = shown;
    const go = () => setShown({ kind: "sending", since: Date.now(), env });
    // The answer is not shown, but History lists the send: a new object makes it read again. A send under way does so at its end.
    const reread = () => setShown((now) => (now.kind === "sending" ? now : { ...now }));
    go();
    const { etag: _etag, ...request } = withoutBlank(what);
    try {
      const scripts = running(what, state.items, profile.fields);
      // Unless it is gRPC the body says it, as on the server: a draft keeps the protocol it was saved with.
      const protocol = what.protocol === "grpc" || what.protocol === "websocket" ? what.protocol : what.body?.graphql ? "graphql" : "http";
      const hosts = fmt.list(hostsOf(active, protocol, !isWebsocket(what) && (scripts.own || scripts.above)), "disjunction");
      const input = { connId, environment: env, request, timeoutMs: null, protectedConfirmed: confirmed ? true : null };
      // The server's own limit is 300 s; the call waits a little longer for its answer.
      const out = await stops.through((said) => {
        given = said;
        const call = () => client.api.send[as]({ ...input, ...said }, { signal: controller.signal, timeoutMs: 310_000 });
        return call().catch((e: unknown) => {
          if (!isWrite(e) || active.protected) throw e;
          as = "write";
          return call();
        });
      }, hosts, (asking) => {
        if (current()) asking ? setShown(before) : go();
        return current();
      }, said);
      if (out === null) return false;
      if (!current() || controller.signal.aborted) {
        // Nobody will read what it opened. History has it a moment after it closed.
        if (out.live?.liveId) void client.api.live.close({ connId, liveId: out.live.liveId }).catch(() => undefined).then(() => setTimeout(reread, 1000));
        record(connId, sentFrom, linesOf(out, what.method ?? "GET"));
        if (current()) setShown({ kind: "none" });
        else reread();
        return false;
      }
      const rules = { api: afterOf(profile.fields), request: what.after ?? [] };
      const { live: offer } = out;
      const wanted = offer?.liveId !== undefined;
      const saved = toFile.current;
      const onOver = (it: Followed) => {
        const all = saved ? it.whole() : null;
        if (all !== null) download([all], fileNameOf(out.url, out.headers), header(out.headers, "content-type") || "text/plain");
      };
      const followed = wanted ? follow({ client, connId, liveId: offer.liveId!, offer, name: what.name, environment: active.name, url: offer.protocol === "graphqlTransportWs" || offer.protocol === "websocket" ? out.url.replace(/^http/i, "ws") : undefined, note, toFile: saved, onOver }) : undefined;
      setShown({ kind: "done", out, rules, ...(followed ? { live: followed, toFile: saved } : {}), ...(offer?.full?.mine ? { elsewhere: Math.max(0, offer.full.most - openCount()) } : {}) });
      record(connId, sentFrom, linesOf(out, what.method ?? "GET"));
      // A connection is open until it ends: a repeat stops at it, and nothing is saved yet.
      if (offer) return false;
      if (toFile.current && !out.scripts?.notSent) await saveBody(out, controller.signal, (e) => (current() ? setSaveError(e) : record(connId, sentFrom, [{ kind: "error", text: `${fileNameOf(out.url, out.headers)} · ${e.title}` }])));
      // A script that stops the send ends a repeat too.
      return out.scripts?.notSent !== "scriptFailed";
    } catch (e) {
      if (isWrite(e) && active.protected && current() && !controller.signal.aborted) {
        asks = true;
        setShown(before);
        // Not the consent to a vault value: the server keeps that itself, for the address it was given for.
        setConfirming({ what, told: { env, said: given.answers ? { answers: given.answers } : {} } });
        return false;
      }
      const error = controller.signal.aborted ? null : namesEditor(note(e));
      // An error with a field is about what was written, not about the connection.
      const unopened = (gql.socket || isWebsocket(what)) && error?.field === undefined && UNOPENED.includes(error?.kind ?? "");
      if (current()) setShown(error ? { kind: "error", env, ...(unopened ? { error: { ...error, title: t(($) => $.live.refusedTitle), description: error.title }, unopened } : { error }) } : { kind: "none" });
      else reread();
      if (error) record(connId, sentFrom, [{ kind: "error", text: `${what.method ?? "GET"} ${what.path ?? ""} · ${error.title}` }]);
    } finally {
      if (current()) {
        if (!asks) toFile.current = false;
        sending.current = null;
      }
    }
    return false;
  };
  /** The whole body as a download: a cut or an expired one says so and saves nothing. */
  const saveBody = async (out: ApiSendOutput, signal: AbortSignal, failed: (error: DescribedError) => void) => {
    try {
      const bytes = await readBody(client, connId, out.body, signal);
      const type = out.headers.find((h) => h.name.toLowerCase() === "content-type")?.value;
      download([bytes as BlobPart], fileNameOf(out.url, out.headers), type || "application/octet-stream");
    } catch (e) {
      failed(note(e));
    }
  };
  sendNow.current = () => send();
  const openPast = (e: ApiHistoryEntry) => {
    const name = `${e.method} ${draft.path ?? ""}`;
    openTab({ kind: "api.request", params: { history: e.id, name }, title: name });
  };
  /** Ctrl+Enter: sends the request; on an open WebSocket, the message. */
  const go = () => {
    // The editor's own key and the page's may both come, before the page is drawn again.
    if (sending.current) return;
    if (ws && messages.open) void messages.send();
    else if (!sendOff && !wrongPath && !plan) void send();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      saveOrAsk();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      go();
    }
  };
  const bodyMarks = (fit?.marks ?? []).filter((m) => /^(body|form):/.test(m.field)).length;
  const paramMarks = (fit?.marks.length ?? 0) - bodyMarks;
  const marksOf = (p: Pick<SpecParam, "in" | "name">): ApiMark[] => (fit?.marks ?? []).filter((m) => m.field === `${p.in}:${p.name}`);
  /** A param's row, and under it what the last sync made of it (§3.5, mockup c-params, c-moved). */
  const row = (p: SpecParam, notInSpec = false) => {
    const marks = marksOf(p);
    const typed = draft.params[indexOf(p)];
    const fresh = marks.find((m) => m.kind === "new");
    const retyped = marks.find((m) => m.kind === "retyped");
    const copyFrom = fresh?.was !== undefined ? valueOf({ in: p.in, name: fresh.was }) : "";
    const missed = !notInSpec && isMissing(p);
    const note = notInSpec ? t(($) => $.marks.removed) : fresh ? (fresh.required ? t(($) => $.marks.newRequired) : t(($) => $.marks.new)) : retyped ? t(($) => $.marks.retyped, { type: retyped.expected ?? "" }) : null;
    return (
      <Fragment key={`${p.in} ${p.name}`}>
        <tr className={note || missed ? "" : "border-b border-border-subtle"}>
          <td className="py-stack-xs pe-inline-sm align-middle leading-none">
            {notInSpec || p.in === "path" ? null : <Checkbox checked={typed !== undefined && !typed.off} aria-label={t(($) => $.rows.send, { name: p.name })} onCheckedChange={(on) => setDraft(withParam(p, { off: !on }))} />}
          </td>
          <td className={`py-stack-xs pe-inline-md font-mono text-body-1 ${notInSpec ? "line-through" : ""}`} title={p.description || undefined}>
            {p.name}
            {p.required ? (
              <span className="text-danger-fg" title={t(($) => $.request.required)}>
                *
              </span>
            ) : null}
          </td>
          <td className="py-stack-xs pe-inline-md">
            <Input size="small" aria-label={t(($) => $.request.valueOf, { name: p.name })} className={`font-mono ${typed?.off ? "text-fg-muted" : ""}`} value={valueOf(p)} placeholder={t(($) => $.request.empty)} aria-invalid={missed || undefined} aria-describedby={missed ? `${fieldId}-${p.in}-${p.name}` : undefined} onValueChange={(v) => setDraft(withParam(p, { value: v }))} />
          </td>
          <td className={`py-stack-xs font-mono text-caption-1 text-fg-muted ${p.deprecated ? "line-through" : ""}`}>{p.type}</td>
        </tr>
        {missed ? (
          <tr className={note ? "" : "border-b border-border-subtle"} data-testid="param-missing">
            <td colSpan={2} />
            <td colSpan={2} id={`${fieldId}-${p.in}-${p.name}`} className="pb-stack-xs text-caption-1 text-danger-fg">
              {t(($) => $.checks.empty)}
            </td>
          </tr>
        ) : null}
        {note ? (
          <tr className="border-b border-border-subtle" data-testid="param-mark">
            <td />
            <td colSpan={3} className="pb-stack-xs">
              <span className="flex flex-wrap items-center gap-inline-md text-caption-1 text-warning-fg">
                <Icon icon={Warning} size="sm" /> {note}
                {notInSpec ? (
                  <label className="flex items-center gap-inline-xs text-fg">
                    <Checkbox checked={typed?.sendAnyway === true && !typed.off} onCheckedChange={(v) => setDraft(withParam(p, { sendAnyway: v, off: false }))} aria-label={t(($) => $.marks.sendAnywayOf, { name: p.name })} />
                    {t(($) => $.marks.sendAnyway)}
                  </label>
                ) : null}
                {fresh && fresh.was !== undefined && copyFrom !== "" ? (
                  <Button size="small" appearance="subtle" onClick={() => setDraft(withParam(p, { value: copyFrom }))}>
                    {t(($) => $.marks.copyValue, { was: fresh.was! })}
                  </Button>
                ) : null}
                {fresh && p.type.includes("uuid") && valueOf(p) === "" ? (
                  <Button size="small" appearance="subtle" onClick={() => setDraft(withParam(p, { value: "{{$uuid}}" }))}>
                    {t(($) => $.marks.useValue, { value: "{{$uuid}}" })}
                  </Button>
                ) : null}
              </span>
            </td>
          </tr>
        ) : null}
      </Fragment>
    );
  };
  const url = urlOf(path, draft, known);
  // A GraphQL request has its document in the place of its params and its body.
  const shows = part ?? (gql.on ? "query" : ws ? "message" : "params");
  const hasParams = !gql.on || draft.params.length > 0;
  // Scripts do not run for a WebSocket: the part is there only to take out what was written before.
  const hasScripts = !ws || countParts(draft.scripts, draft.after) > 0;
  const view = ws ? (shows === "body" || shows === "query" || (shows === "scripts" && !hasScripts) ? "message" : shows) : gql.on ? (shows === "body" || (shows === "params" && !hasParams) ? "query" : shows) : shows === "query" ? "body" : shows;
  const setGraphql = (graphql: NonNullable<NonNullable<Draft["body"]>["graphql"]>) => setDraft({ ...draft, body: { ...draft.body!, graphql } });
  // The places of a misfit are those of the saved query.
  const opening = isWebsocket(confirming?.what ?? null);
  const asking = confirming?.what.body?.graphql != null;
  const asSaved = draft.id != null && draft.body?.graphql?.query === saved?.body?.graphql?.query;
  const typing = typedUrl?.gives === url ? typedUrl : null;
  const wrongPath = typing?.wrong === true;
  const countOf = (n: number) => (n > 0 ? <span className="ps-inline-xs text-caption-1 text-fg-muted">{n}</span> : null);
  const groups: { in: SpecParam["in"]; label: string }[] = [
    { in: "path", label: t(($) => $.request.inPath) },
    { in: "query", label: t(($) => $.request.inQuery) },
    { in: "header", label: t(($) => $.request.inHeader) },
    { in: "cookie", label: t(($) => $.request.inCookie) },
  ];

  const refusal = (e: DescribedError, again?: () => void) => <NotSent error={e} client={client} variables={variables} onShow={() => setPart("variables")} onMakeMine={makeMine} onAgain={again} />;

  return (
    <Page>
      <div onKeyDown={onKeyDown} className="contents">
        <SpecBanner connId={connId} client={client} openTab={openTab} note={note} className="mx-inset-lg mt-inset-lg" />
        <header className="flex shrink-0 items-center gap-inline-md px-inset-lg pt-inset-lg">
          <h2 className="flex min-w-0 flex-1 items-center gap-inline-md">
            <Input aria-label={t(($) => $.request.name)} className="min-w-0 max-w-panel-xl flex-1 text-subtitle-2" title={draft.name} value={draft.name} onValueChange={(name) => setDraft({ ...draft, name })} />
            {saved ? null : <span className="shrink-0 text-body-1 text-fg-muted">{t(($) => $.request.notSaved)}</span>}
          </h2>
          <Button appearance="secondary" loading={saving} disabled={!dirty && saved !== null} title={t(($) => $.request.saveKeys, { keys: displayBinding("Mod+S") })} onClick={saveOrAsk}>
            <Icon icon={Save} /> {t(($) => $.request.save)}
          </Button>
          <Button appearance="subtle" onClick={() => setCoding(true)}>
            <Icon icon={Code} /> {t(($) => $.snippets.button)}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.request.more)} />}>
              <Icon icon={MoreHorizontal} />
            </DropdownMenuTrigger>
            <DropdownMenuContent aria-label={t(($) => $.request.more)}>
              <DropdownMenuItem onClick={() => setSavingAs(true)}>
                <Icon icon={Save} /> {t(($) => $.saveAs.menu)}
              </DropdownMenuItem>
              {pin ? (
                <DropdownMenuItem onClick={() => void toggleFavourite(client, connId, pin).catch((e: unknown) => note(e))}>
                  <Icon icon={Star} /> {pinned ? t(($) => $.tree.unpin) : t(($) => $.tree.pin)}
                </DropdownMenuItem>
              ) : null}
              {draft.id && fit?.match.state === "notInSpec" ? (
                <DropdownMenuItem onClick={() => setAttaching(true)}>
                  <Icon icon={Link} /> {t(($) => $.marks.attach)}
                </DropdownMenuItem>
              ) : null}
              {draft.body?.graphql ? (
                <DropdownMenuItem onClick={toHttp}>
                  <Icon icon={Code} /> {t(($) => $.graphql.toHttp)}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setListing(true)}>
                <Icon icon={PlugConnected} /> {t(($) => $.live.showOpen)}
              </DropdownMenuItem>
              {links && draft.endpoint ? (
                <DropdownMenuItem onClick={() => links.copy({ kind: "api.request", params: { endpoint: draft.endpoint!, name: `${method} ${path}` }, title: `${method} ${path}` })}>
                  <Icon icon={Link} /> {t(($) => $.share.copyEndpoint)}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem {...deniedItem(publishGate)} onClick={() => setPublishing(true)}>
                <Icon icon={BoxMultiple} /> {t(($) => $.share.publish)}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-stack-md pt-stack-md">
          <div className="flex flex-col gap-stack-md px-inset-lg">
          <div className="flex min-w-0 items-center gap-inline-sm">
          <div className="flex min-w-0 flex-1 items-center gap-inline-sm rounded-md border border-border-subtle p-inline-sm font-mono text-body-1" aria-label={t(($) => $.request.url)} role="group">
            {gql.on || ws || draft.endpoint ? (
              <Method method={gql.on ? "GQL" : ws ? "WS" : method} />
            ) : (
              <Combobox<string>
                size="small"
                aria-label={t(($) => $.request.method)}
                className="w-field shrink-0 font-mono"
                items={METHODS}
                value={METHODS.includes(method) ? method : null}
                inputValue={method}
                // Leaving the field clears a text that is not in the list; only typing may.
                onInputValueChange={(typed, { reason }) => (typed !== "" || reason === "input-change") && setDraft({ ...draft, method: methodOf(typed) })}
                emptyMessage={t(($) => $.request.customMethod)}
              >
                {(m: string) => (
                  <ComboboxItem key={m} value={m}>
                    <Method method={m} />
                  </ComboboxItem>
                )}
              </Combobox>
            )}
            <EnvironmentPicker envs={envs} active={active} onChoose={(id) => void chooseEnvironment(client, connId, id).catch((e: unknown) => note(e))} />
            {gql.address ? <Input size="small" readOnly aria-label={t(($) => $.graphql.address)} className="min-w-0 flex-1 font-mono" title={gql.address} value={gql.address} /> : (
            <VariableSuggest variables={variables} onVault={vaults.length > 0 ? (give) => setPicking({ give }) : undefined}>
            <Input
              size="small"
              aria-label={t(($) => $.request.path)}
              className="min-w-0 flex-1 font-mono"
              title={shapeOf(draft, active?.baseUrl ?? "").url}
              value={typing?.text ?? url}
              aria-invalid={wrongPath || undefined}
              aria-describedby={wrongPath ? `${fieldId}-url` : undefined}
              onValueChange={(text) => {
                // A whole address of this environment is its path.
                const base = active?.baseUrl.replace(/\/+$/, "");
                const full = ws ? text.replace(/^ws(?=s?:\/\/)/i, "http") : text;
                const next = withUrl(draft, base && full.startsWith(`${base}/`) ? full.slice(base.length) : text, path, known);
                setTypedUrl({ text, gives: next ? urlOf(specPath ?? next.path ?? "", next, known) : url, wrong: next === null });
                if (next) setDraft(next);
              }}
              onBlur={() => setTypedUrl(null)}
              onPaste={(e) => pasteCurl(e.clipboardData.getData("text"), () => e.preventDefault())}
            />
            </VariableSuggest>
            )}
          </div>
          {write && writeGate ? (
            <Gated refusal={writeGate}>
              <Button appearance="primary">
                <Icon icon={ws ? PlugConnected : Send} /> {ws ? t(($) => $.websocket.connect) : t(($) => $.send.send)}
              </Button>
            </Gated>
          ) : ws ? (
            // One button in every state, so that the focus stays on it.
            <Button appearance={connected ? "secondary" : "primary"} disabled={!connected && sendOff && shown.kind !== "sending"} loading={shown.kind === "sending"} title={connected ? undefined : active ? t(($) => $.websocket.connectKeys, { name: active.name, keys: bindingOf("primary") }) : t(($) => $.request.noEnvironment)} onClick={() => (connected ? live?.disconnect() : void send())}>
              <Icon icon={connected ? PlugDisconnected : PlugConnected} /> {connected ? t(($) => $.live.disconnect) : live && shown.kind === "done" && shown.out.environment === activeId ? t(($) => $.websocket.reconnect) : t(($) => $.websocket.connect)}
            </Button>
          ) : connected ? (
            <Button appearance="secondary" onClick={() => live?.disconnect()}>
              <Icon icon={Dismiss} /> {t(($) => $.live.disconnect)}
            </Button>
          ) : (
            <SendButton
              off={sendOff}
              name={active?.name}
              title={active ? t(($) => $.send.keys, { name: active.name, keys: bindingOf("primary") }) : t(($) => $.request.noEnvironment)}
              plan={plan}
              count={sentCount}
              onPlan={setPlan}
              onSend={() => void send()}
              onSendToFile={() => {
                toFile.current = true;
                void send();
              }}
              noRepeat={asksFirst ? t(($) => $.send.noRepeat, { name: active?.name ?? "" }) : null}
            />
          )}
          </div>
          {wrongPath ? (
            <p id={`${fieldId}-url`} className="text-caption-1 text-danger-fg" data-testid="wrong-path">
              {t(($) => $.rows.wrongPath, { path })}
            </p>
          ) : null}
          {notSetUp.length > 0 ? (
            <Alert intent="info" data-testid="not-set-up">
              <AlertTitle>{t(($) => $.checks.notSetUp, { env: active?.name ?? "", names: notSetUp.join(", ") })}</AlertTitle>
              <AlertDescription>{t(($) => $.checks.notSetUpLine)}</AlertDescription>
            </Alert>
          ) : null}
          {saveError ? (
            <Alert intent="danger" data-testid="save-error">
              <AlertTitle>{t(($) => $.request.notSavedTitle)}</AlertTitle>
              <AlertDescription>{saveError.title}</AlertDescription>
            </Alert>
          ) : null}
          {fit?.match.state === "moved" ? (
            <Alert intent="info" data-testid="moved-note">
              <AlertTitle>{t(($) => $.marks.movedTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.marks.movedLine, { was: fit.match.was ?? "" })}</AlertDescription>
            </Alert>
          ) : null}
          {fit?.match.state === "notInSpec" && draft.id && draft.endpoint ? (
            <Alert intent="warning" data-testid="not-in-spec">
              <AlertTitle>{t(($) => $.marks.notInTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.marks.notInLine)}</AlertDescription>
              <AlertActions>
                <Button size="small" appearance="secondary" onClick={() => setAttaching(true)}>
                  {t(($) => $.marks.attach)}
                </Button>
              </AlertActions>
            </Alert>
          ) : null}

          {published ? (
            <Alert intent="success" data-testid="published" onDismiss={() => setPublished(null)}>
              <AlertTitle>{t(($) => $.publish.done, { name: published })}</AlertTitle>
            </Alert>
          ) : null}

          {findings.filter((f) => !notSecret.includes(f.place)).length > 0 ? (
            <Alert intent="warning" data-testid="secret-findings">
              <AlertTitle>{t(($) => $.request.findingsTitle, { count: findings.filter((f) => !notSecret.includes(f.place)).length })}</AlertTitle>
              <AlertDescription>
                <ul className="flex flex-col gap-stack-xs">
                  {findings
                    .filter((f) => !notSecret.includes(f.place))
                    .map((f) => (
                      <li key={f.place} className="flex flex-wrap items-center gap-inline-md">
                        <span>{t(($) => $.request.findingAt, { place: placeLabel(draft, f) })}</span>
                        {whereOf(draft, f.place) && active ? (
                          <Button size="small" appearance="secondary" onClick={() => void move(f.place)}>
                            <Icon icon={LockClosed} /> {t(($) => $.publish.move)}
                          </Button>
                        ) : null}
                        <Button size="small" appearance="subtle" onClick={() => setNotSecret([...notSecret, f.place])}>
                          {t(($) => $.publish.keep)}
                        </Button>
                      </li>
                    ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          </div>
          <Resizable orientation={beside ? "horizontal" : "vertical"} className="min-h-0 flex-1 border-t border-border-subtle" aria-label={t(($) => $.send.split)} sizes={split ?? (gql.on && !beside ? [60, 40] : [50, 50])} onSizesChange={setSplit}>
          <ResizablePanel minSize={30} className="flex min-h-0 min-w-0 flex-col overflow-auto px-inset-lg pt-stack-sm">
          <Tabs value={view} onValueChange={(v) => setPart(String(v))}>
            <TabsList aria-label={t(($) => $.request.parts)}>
              {gql.on ? <TabsTrigger value="query">{t(($) => $.graphql.query)}</TabsTrigger> : null}
              {ws ? <TabsTrigger value="message">{t(($) => $.websocket.message)}</TabsTrigger> : null}
              {hasParams ? (
              <TabsTrigger value="params">
                {t(($) => $.request.params)}
                {countOf(draft.params.filter((p) => p.name !== "" && isSent(p, known)).length)}
                {missing > 0 ? <Icon icon={Warning} size="sm" tone="danger" label={t(($) => $.checks.missing, { count: missing })} /> : paramMarks > 0 ? <Icon icon={Warning} size="sm" tone="warning" label={t(($) => $.tree.marks, { count: paramMarks })} /> : null}
              </TabsTrigger>
              ) : null}
              {gql.on || ws ? null : (
              <TabsTrigger value="body">
                {t(($) => $.request.body)}
                {bodyWrong > 0 || bodyMarks > 0 ? <Icon icon={Warning} size="sm" tone="warning" label={bodyWrong > 0 ? t(($) => $.checks.body, { count: bodyWrong }) : t(($) => $.tree.marks, { count: bodyMarks })} /> : null}
              </TabsTrigger>
              )}
              <TabsTrigger value="auth">{t(($) => $.request.auth)}</TabsTrigger>
              <TabsTrigger value="headers">{t(($) => $.request.headers)}{countOf(draft.headers.filter((h) => !h.off && h.name !== "").length)}</TabsTrigger>
              <TabsTrigger value="variables">{t(($) => $.request.variables)}</TabsTrigger>
              {hasScripts ? (
              <TabsTrigger value="scripts">
                {t(($) => $.scripts.title)}
                {countOf(countParts(draft.scripts, draft.after))}
              </TabsTrigger>
              ) : null}
              <TabsTrigger value="docs">{t(($) => $.request.docs)}</TabsTrigger>
              <TabsTrigger value="settings">
                {t(($) => $.request.settings)}
                {hasSettings(draft) ? (
                  <span role="img" aria-label={t(($) => $.settings.changed)} title={t(($) => $.settings.changed)} className="ps-inline-xs text-accent-subtle-fg">
                    ●
                  </span>
                ) : null}
              </TabsTrigger>
            </TabsList>
            <VariableSuggest variables={variables} onVault={vaults.length > 0 ? (give) => setPicking({ give }) : undefined}>
            {gql.on && draft.body?.graphql ? (
            <TabsContent value="query" className="flex flex-col gap-stack-sm pt-stack-sm">
              {asSaved ? <GraphqlMisfit client={client} connId={connId} request={draft.id!} onSpot={setQuerySpot} onChange={(version) => openTab({ kind: "api.graphql", params: version === undefined ? {} : { version }, title: t(($) => $.graphql.page) })} /> : null}
              <GraphqlPanel client={client} connId={connId} given={draft.body.graphql} onChange={setGraphql} asked={envs.some((e) => e.graphqlUrl)} mayUpload={mayEditProfile(profile) && updateProfile !== undefined && uploadGate === null} refused={writeGate && !gql.waits ? gql.needs : null} socket={gql.socket} variables={variables} vaults={vaults} spot={querySpot} onSpot={() => setQuerySpot(null)} />
            </TabsContent>
            ) : null}
            {ws ? (
            <TabsContent value="message" keepMounted={uploads > 0} className="pt-stack-sm data-hidden:hidden">
              <WebsocketPanel client={client} connId={connId} given={websocketOf(draft)} onChange={(websocket) => setDraft({ ...draft, websocket })} messages={messages} to={shown.kind === "done" ? envs.find((e) => e.id === shown.out.environment) : undefined} refused={writeGate} refusal={refusal} variables={variables} vaults={vaults} onSubmit={go} onBusy={countUpload} />
            </TabsContent>
            ) : null}
            <TabsContent value="params" className="flex flex-col gap-stack-sm pt-stack-md">
              {known ? (
                <>
                  <TextSwitch text={paramsText} onText={setParamsText} />
                  {paramsText ? (
                    <RowsText label={t(($) => $.request.params)} rows={draft.params} onChange={(rows) => setDraft({ ...draft, params: paramsOfRows(rows, draft, known) })} />
                  ) : (
                    <>
                      {known.length === 0 && gone.length === 0 ? (
                        <p className="text-body-1 text-fg-muted">{t(($) => $.request.noParams)}</p>
                      ) : (
                  <table className="w-full" aria-label={t(($) => $.request.params)}>
                    <thead>
                      <tr className="text-start text-caption-1 text-fg-muted">
                        <th className="w-icon-lg" />
                        <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colName)}</th>
                        <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colValue)}</th>
                        <th className="text-start font-normal">{t(($) => $.request.colType)}</th>
                      </tr>
                    </thead>
                    {groups.map((g) => {
                      const rows = known.filter((p) => p.in === g.in);
                      return rows.length > 0 ? (
                        <tbody key={g.in}>
                          <tr>
                            <th colSpan={4} className="pt-stack-sm text-start text-caption-1-strong text-fg-muted">
                              {g.label}
                            </th>
                          </tr>
                          {rows.map((p) => row(p))}
                        </tbody>
                      ) : null;
                    })}
                    {gone.length > 0 ? (
                      <tbody>
                        <tr>
                          <th colSpan={4} className="pt-stack-sm text-start text-caption-1-strong text-fg-muted">
                            {t(($) => $.request.gone)}
                          </th>
                        </tr>
                        {gone.map((v) => row({ in: v.in, name: v.name, required: false, type: "—", description: "", deprecated: true }, true))}
                      </tbody>
                    ) : null}
                  </table>
                      )}
                      <span className="text-caption-1-strong text-fg-muted">{t(($) => $.rows.notInSpec)}</span>
                      <KeyValueEditor
                        aria-label={t(($) => $.rows.notInSpec)}
                        keyLabel={t(($) => $.request.colName)}
                        allowDuplicates
                        canTurnOff
                        value={draft.params.filter(isMine).map((p) => ({ key: p.name, value: p.value, ...(p.off ? { off: true } : {}) }))}
                        onChange={(rows) => setDraft({ ...draft, params: [...draft.params.filter((p) => !isMine(p)), ...rows.map((r) => ({ in: "query" as const, name: r.key, value: r.value, sendAnyway: true, ...(r.off ? { off: true } : {}) }))] })}
                        addLabel={t(($) => $.request.addParam)}
                        size="small"
                      />
                    </>
                  )}
                </>
              ) : (
                <Rows label={t(($) => $.request.queryParams)} rows={draft.params.filter((p) => p.in === "query")} onChange={(rows) => setDraft({ ...draft, params: [...draft.params.filter((p) => p.in !== "query"), ...rows.map((r) => ({ in: "query" as const, sendAnyway: false, ...r }))] })} addLabel={t(($) => $.request.addParam)} />
              )}
              <p className="text-caption-1 text-fg-muted">{known ? t(($) => $.request.paramsNote) : t(($) => $.request.outsideNote)}</p>
            </TabsContent>
            <TabsContent value="headers" className="pt-stack-md">
              <HeadersPanel client={client} connId={connId} env={active?.id} variables={variables} draft={draft} onChange={setDraft} folder={inherited?.headers ?? []} note={note} />
            </TabsContent>
            <TabsContent value="auth" className="pt-stack-md">
              <AuthPanel client={client} connId={connId} profile={profile} env={active} auth={draft.auth} inherited={inherited?.auth} operation={operation?.operation} onChange={(auth) => setDraft({ ...draft, auth })} onSecrets={setMineSecrets} />
            </TabsContent>
            <TabsContent value="body" keepMounted={!ws && uploads > 0} className="pt-stack-md data-hidden:hidden">
              <BodyPanel onBusy={countUpload} client={client} connId={connId} detail={operation} variables={variables} vaults={vaults} onProblems={setBodyProblems} marks={(fit?.marks ?? []).filter((m) => /^(body|form):/.test(m.field))} body={draft.body} specTypes={bodyTypes} soapAction={draft.headers.find((h) => !h.off && h.name.toLowerCase() === "soapaction")?.value.replace(/^"(.*)"$/, "$1")} onChange={(body) => setDraft({ ...draft, ...(body?.graphql && !draft.endpoint ? { method: "POST" } : {}), body })} />
            </TabsContent>
            </VariableSuggest>
            <TabsContent value="scripts" className="flex flex-col gap-stack-md pt-stack-md">
              {ws ? (
                <Alert intent="info">
                  <AlertTitle>{t(($) => $.websocket.notRun)}</AlertTitle>
                </Alert>
              ) : null}
              <ScriptsPanel of="request" name={draft.name} api={profile.name} scripts={draft.scripts} rules={draft.after ?? []} onScripts={(scripts) => setDraft(withScripts(draft, scripts))} onRules={(after) => setDraft({ ...draft, after })} inherited={afterOf(profile.fields).length} spot={spot} onSpot={() => setSpot(null)} />
            </TabsContent>
            <TabsContent value="docs" className="flex flex-col gap-stack-lg pt-stack-md">
              <NotesPanel draft={draft} onChange={setDraft} />
              {operation ? (
                <section aria-label={t(($) => $.notes.fromSpec)} className="flex flex-col gap-stack-sm">
                  <h3 className="text-body-1-strong">{t(($) => $.notes.fromSpec)}</h3>
                  <EndpointDocs detail={operation} />
                </section>
              ) : (
                <p className="text-body-1 text-fg-muted">{t(($) => $.request.noDocs)}</p>
              )}
            </TabsContent>
            <TabsContent value="settings" className="pt-stack-md">
              <SettingsPanel draft={draft} onChange={setDraft} envName={active?.name} mayReconnect={method === "GET" && !active?.protected && !around.own && !around.above} />
            </TabsContent>
            <TabsContent value="variables" className="pt-stack-md">
              <VariablesPanel client={client} connId={connId} env={active} profile={profile} folder={inherited?.variables ?? {}} folderOf={folderOf} request={draft.variables} onRequest={(next) => setDraft({ ...draft, variables: next })} updateProfile={updateProfile} onSecrets={setMineSecrets} problem={problem} />
            </TabsContent>
          </Tabs>
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel minSize={25} className="flex min-h-0 min-w-0 flex-col" id="api-response">
            <section aria-label={t(($) => $.response.region)} className="flex min-h-0 flex-1 flex-col">
              <ResponsePane beside={beside} onBeside={setBeside} shown={shown} envNameOf={(id) => envs.find((e) => e.id === id)?.name ?? id} client={client} connId={connId} query={jq} onCancel={() => sending.current?.abort()} onFollow={(path) => void send({ ...draft, endpoint: null, method: "GET", ...redirectOf(path), body: null })} onClear={() => setShown({ kind: "none" })}
                socket={ws}
                mayOpen={writeGate === null}
                refusal={(e) => refusal(e, () => void send())}
                scriptOwner={(script) => (script.on === "api" ? profile.name : script.on === "folder" ? (state.items.find((i) => i.id === script.folder)?.name ?? "") : null)}
                onScript={({ script, line }) => {
                  if (script.on === "api") return openTab(placeOf("api.scripts"));
                  const folder = state.items.find((i) => i.id === script.folder);
                  if (folder) return openTab(openFolder(folder));
                  setPart("scripts");
                  setSpot({ event: script.event, line });
                }}
                onWithoutScripts={running(draft, state.items, profile.fields).above || !draft.scripts ? undefined : () => void send(withScripts(draft, { ...draft.scripts!, on: false }))}
                onAddTest={(event) => {
                  setPart("scripts");
                  setSpot({ event });
                }}
                onError={gql.on ? (at) => {
                  setPart("query");
                  setQuerySpot(at);
                } : undefined}
                tab={tab.id}
                active={tabShown}
                onOpenConnections={() => setListing(true)}
                history={<RequestHistory client={client} connId={connId} draft={draft} sent={shown} live={live?.feed} envNameOf={(id) => envs.find((e) => e.id === id)?.name ?? id} onOpen={openPast} note={note} />} />
            </section>
          </ResizablePanel>
          </Resizable>
        </div>
      </div>
      {live ? <Following key={live.liveId} live={live} useTabActions={useTabActions} onLive={onLive} /> : null}
      {stops.dialog}
      {messages.dialogs}
      {listing ? <OpenConnections elsewhere={shown.kind === "done" ? shown.elsewhere : undefined} onClose={() => setListing(false)} /> : null}
      {picking ? <VaultPickDialog client={client} connId={connId} onClose={() => setPicking(null)} onPick={picking.give} /> : null}
      <SnippetsDialog open={coding} onOpenChange={setCoding} shape={shapeOf(draft, active?.baseUrl ?? "", inherited?.headers ?? [], gql.address)} />
      <SaveAsDialog
        open={savingAs}
        onOpenChange={setSavingAs}
        name={draft.name}
        folder={draft.parent ?? null}
        items={state.items}
        fresh={asksWhere}
        onCheck={() => findTwin(client, connId, draft, state.items)}
        makeFolder={(choice) => folderIdOf(client, connId, choice)}
        onSave={async (name, parent) => {
          if (asksWhere) {
            const { parent: _p, ...rest } = draft;
            if (!(await save({ ...rest, name, ...(parent ? { parent } : {}) }))) throw new Error(t(($) => $.request.notSavedTitle));
            return;
          }
          const { etag: _etag, id: _id, parent: _parent, ...rest } = withoutBlank(draft);
          const out = await client.api.requests.save({ connId, request: { ...rest, id: null, name, parent }, etag: null });
          await reloadItems(client, connId);
          openTab({ kind: "api.request", params: { request: out.id, name: out.name }, title: out.name });
        }}
        onOpen={(item) => openTab({ kind: "api.request", params: { request: item.id, name: item.name }, title: item.name })}
      />
      <PublishDialog
        open={publishing}
        onOpenChange={setPublishing}
        draft={draft}
        canMove={active !== undefined}
        onCheck={async () => {
          // The sample is a copy of what is saved: save first, which also runs the detector.
          const out = await save();
          if (!out) throw new Error(t(($) => $.publish.saveFirst));
          return out.findings;
        }}
        onMove={move}
        onPublish={async ({ name, description, kept }) => {
          const id = draft.id;
          if (!id) throw new Error(t(($) => $.publish.saveFirst));
          const out = await client.api.samples.publish({ connId, requestId: id, sampleId: null, name, description, kept: kept.length > 0 ? kept : null });
          await reloadSamples(client, connId);
          setPublished(out.sample.name);
        }}
      />
      <AlertDialog open={confirming !== null} onOpenChange={(open) => {
        if (open) return;
        toFile.current = false;
        setConfirming(null);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {opening ? t(($) => $.websocket.protectedTitle, { name: active?.name ?? "" }) : !asking ? t(($) => $.send.protectedTitle, { method, path: draft.endpoint ? path : path || "/", name: active?.name ?? "" }) : gql.operation?.name ? t(($) => $.graphql.protectedTitle, { kind: gql.operation.kind, operation: gql.operation.name, name: active?.name ?? "" }) : t(($) => $.graphql.protectedUnknown, { name: active?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">{asking || opening ? (gql.address ?? shapeOf(draft, active?.baseUrl ?? "").url) : t(($) => $.send.protectedLine, { name: active?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          {opening ? <p className="text-body-1">{t(($) => $.websocket.protectedLine)}</p> : null}
          {confirming?.told ? <p className="text-body-1">{t(($) => $.graphql.countsAsWrite)}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" onClick={() => void send(confirming?.what ?? draft, true)}>
              <Icon icon={opening ? PlugConnected : Send} /> {opening ? t(($) => $.websocket.toProtected, { name: active?.name ?? "" }) : asking && gql.operation ? t(($) => $.graphql.sendDo, { kind: gql.operation.kind }) : t(($) => $.send.toProtected, { name: active?.name ?? "" })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={changing !== null} onOpenChange={(open) => !open && setChanging(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.graphql.toHttpTitle)}</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">
              {changing?.lost ? <span className="block">{t(($) => $.graphql.toHttpPayload)}</span> : null}
              {changing?.from ? <span className="block">{t(($) => $.graphql.toHttpAddress, { url: shapeOf(changing.to, active?.baseUrl ?? "").url, address: changing.from })}</span> : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction onClick={() => change(changing!.to)}>{t(($) => $.graphql.toHttpDo)}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AttachDialog
        open={attaching}
        onOpenChange={setAttaching}
        endpoints={state.index?.endpoints ?? []}
        busy={saving}
        onAttach={(key) => {
          setSaving(true);
          client.api.requests
            .attach({ connId, id: draft.id!, key })
            .then(async () => {
              setAttaching(false);
              await reloadItems(client, connId);
              setReloadKey((k) => k + 1);
            })
            .catch((e: unknown) => (setAttaching(false), setSaveError(note(e))))
            .finally(() => setSaving(false));
        }}
      />
    </Page>
  );
}
