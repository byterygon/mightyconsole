// `langgraph`: a LangGraph Studio-like UI for any LangGraph (Agent) Server (Mightyconsole spec
// §11, TSK-84). The browser talks only to mightyconsole-server, which calls the LangGraph Server
// API. Screens: assistants (graph, schemas, config), threads, a thread (run with live streaming,
// interrupts and resume; state; checkpoint history with fork and time travel), the store.
import { useTranslation } from "react-i18next";
import { SecretControl } from "@/app/secret-control";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type * as api from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Braces, DatabaseMultiple, Flash, History } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { type SiblingContext, type SiblingList, levelRoute, path, placeRoute } from "@/app/router";
import { viewOf } from "@/app/tab-view";
import type { ConnectionFormProps, ProfileSchema, ToolModule } from "../types";
import { ASSISTANT_VIEWS, AssistantsTab, AssistantTab } from "./assistants";
import { shortId, statusLabel } from "./shared";
import { StoreTab } from "./store";
import { THREAD_VIEWS, ThreadTab } from "./thread";
import { ThreadsTab } from "./threads";
import { LangGraphMark } from "../marks";
import { FormSection, HintLabel } from "@/app/form-parts";

export const DEFAULT_URL = "http://127.0.0.1:2024";
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";

const notConnected = () => i18n.t(($) => $.siblings.connectFirst, { ns: "langgraph" });
const VIEW_LABELS: Record<(typeof ASSISTANT_VIEWS | typeof THREAD_VIEWS)[number], () => string> = {
  graph: () => i18n.t(($) => $.view.graph, { ns: "langgraph" }),
  schemas: () => i18n.t(($) => $.view.schemas, { ns: "langgraph" }),
  config: () => i18n.t(($) => $.view.config, { ns: "langgraph" }),
  versions: () => i18n.t(($) => $.view.versions, { ns: "langgraph" }),
  run: () => i18n.t(($) => $.view.run, { ns: "langgraph" }),
  state: () => i18n.t(($) => $.view.state, { ns: "langgraph" }),
  history: () => i18n.t(($) => $.view.history, { ns: "langgraph" }),
  runs: () => i18n.t(($) => $.view.runs, { ns: "langgraph" }),
};
/** How many recent threads a thread segment lists beside it. */
export const RECENT_THREADS = 20;

/** The assistant segment's siblings: the server's assistants (DOC-21 §3.7). */
export async function assistantSiblings({ client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(notConnected());
  const list = await client.langgraph.assistants.search({ connId, graphId: null, metadata: null, limit: 100, offset: null });
  return {
    heading: i18n.t(($) => $.nav.assistants, { ns: "langgraph" }),
    items: list.map((a) => ({ label: a.name || a.assistantId, description: a.graphId, params: { assistantId: a.assistantId } })),
    all: { label: i18n.t(($) => $.siblings.allAssistants, { ns: "langgraph" }), place: { kind: "langgraph.assistants", params: {} } },
  };
}

/** The thread segment's siblings: the most recently updated threads. */
export async function threadSiblings({ client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(notConnected());
  const list = await client.langgraph.threads.search({ connId, metadata: null, status: null, limit: RECENT_THREADS, offset: null });
  return {
    heading: i18n.t(($) => $.siblings.recentThreads, { ns: "langgraph" }),
    items: list.map((th) => ({ label: shortId(th.threadId), description: statusLabel(th.status), params: { threadId: th.threadId } })),
    all: { label: i18n.t(($) => $.siblings.allThreads, { ns: "langgraph" }), place: { kind: "langgraph.threads", params: {} } },
  };
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** `Name: value` lines (the extra headers; values are secrets). */
export function parseHeaderLines(lines: string): { headers: { name: string; value: string }[]; error?: string } {
  const headers: { name: string; value: string }[] = [];
  for (const [i, raw] of lines.split("\n").entries()) {
    const line = raw.trim();
    if (line === "") continue;
    const at = line.indexOf(":");
    if (at <= 0) return { headers, error: i18n.t(($) => $.form.headerLine, { ns: "langgraph", line: i + 1 }) };
    headers.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() });
  }
  return { headers };
}

/** The LangGraph profile (spec §11.1): `fields.url`, `fields.tls`; `secrets.apiKey`, `secrets.headerLines`, `secrets.clientKeyPem`; `extras.inputs`. */
export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { url: DEFAULT_URL, headers: [], tls: { enabled: false } }, secrets: {}, extras: { inputs: [] } }),
  validate(record) {
    const errors: Record<string, string> = {};
    const url = text(record.fields["url"]).trim();
    if (url === "") errors["url"] = i18n.t(($) => $.form.urlRequired, { ns: "langgraph", url: DEFAULT_URL });
    else {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") errors["url"] = i18n.t(($) => $.form.urlScheme, { ns: "langgraph" });
        else if (parsed.username || parsed.password) errors["url"] = i18n.t(($) => $.form.urlCredentials, { ns: "langgraph" });
      } catch {
        errors["url"] = i18n.t(($) => $.form.urlInvalid, { ns: "langgraph", url: DEFAULT_URL });
      }
    }
    const lines = record.secrets["headerLines"];
    if (typeof lines === "string") {
      const parsed = parseHeaderLines(lines);
      if (parsed.error) errors["headerLines"] = parsed.error;
    }
    return errors;
  },
  // A space never belongs in the scheme or host (one in the path is fine); the rest waits for Save.
  typing: (fields) => (/^([^/?#]*\/\/)?[^/?#]*\s/.test(text(fields["url"]).trim()) ? { url: i18n.t(($) => $.form.urlInvalid, { ns: "langgraph", url: DEFAULT_URL }) } : {}),
  migrations: {},
};

/** The LangGraph connection form: the URL and API key first, then closed sections (guidelines §4.2): headers, and TLS certificates for https. */
function ConnectionForm({ fields, secrets, storedSecrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("langgraph");
  const url = text(fields["url"]);
  const tls = (fields["tls"] ?? {}) as Record<string, unknown>;
  const setTls = (patch: Record<string, unknown>) => onFields({ tls: { ...tls, ...patch } });
  const https = url.trim().toLowerCase().startsWith("https://");
  const given = (key: string) => text(secrets[key]) !== "" || storedSecrets.has(key);
  const tlsChanged = text(tls["caPem"]).trim() !== "" || text(tls["serverName"]).trim() !== "" || text(tls["clientCertPem"]).trim() !== "" || given("clientKeyPem");
  return (
    <>
      <Field invalid={errors["url"] !== undefined}>
        <HintLabel hint={t(($) => $.form.urlHint, { url: DEFAULT_URL })}>{t(($) => $.form.url)}</HintLabel>
        <Input value={url} onValueChange={(v) => onFields({ url: v })} placeholder={DEFAULT_URL} disabled={disabled} />
        {errors["url"] ? <FieldError match>{errors["url"]}</FieldError> : null}
      </Field>
      <Field>
        <HintLabel hint={t(($) => $.form.apiKeyDescription)}>{t(($) => $.form.apiKey)}</HintLabel>
        <SecretControl secretKey="apiKey" noun={t(($) => $.form.apiKeyNoun)} value={text(secrets["apiKey"])} onValueChange={(v) => onSecrets({ apiKey: v })} disabled={disabled} />
      </Field>
      <FormSection title={t(($) => $.form.headers)} changed={given("headerLines")} invalid={errors["headerLines"] !== undefined}>
        <Field invalid={errors["headerLines"] !== undefined}>
          <HintLabel hint={t(($) => $.form.headersHint)}>{t(($) => $.form.headers)}</HintLabel>
          <SecretControl secretKey="headerLines" noun={t(($) => $.form.headersNoun)} multiline rows={3} value={text(secrets["headerLines"])} onValueChange={(v) => onSecrets({ headerLines: v })} placeholder="Authorization: Bearer …" disabled={disabled} />
          <FieldDescription>{t(($) => $.form.headersDescription)}</FieldDescription>
          {errors["headerLines"] ? <FieldError match>{errors["headerLines"]}</FieldError> : null}
        </Field>
      </FormSection>
      {https ? (
        <FormSection title={t(($) => $.form.sectionTls)} changed={tlsChanged}>
          <Field>
            <HintLabel hint={t(($) => $.form.caDescription)}>{t(($) => $.form.ca)}</HintLabel>
            <Textarea value={text(tls["caPem"])} onValueChange={(v) => setTls({ caPem: v, enabled: true })} rows={3} placeholder={PEM_CERTIFICATE} disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.serverName)}</FieldLabel>
            <Input value={text(tls["serverName"])} onValueChange={(v) => setTls({ serverName: v })} placeholder={t(($) => $.form.serverNamePlaceholder)} disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.clientCert)}</FieldLabel>
            <Textarea value={text(tls["clientCertPem"])} onValueChange={(v) => setTls({ clientCertPem: v })} rows={3} placeholder={PEM_CERTIFICATE} disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.clientKey)}</FieldLabel>
            <SecretControl secretKey="clientKeyPem" noun={t(($) => $.form.clientKeyNoun)} multiline rows={3} value={text(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} disabled={disabled} />
          </Field>
        </FormSection>
      ) : null}
    </>
  );
}

export const langgraphTool: ToolModule = {
  id: "langgraph",
  label: "LangGraph",
  icon: Flash,
  mark: LangGraphMark,
  category: "Workflows and agents",
  order: 60,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "langgraph" });
  },
  profile,
  ConnectionForm,
  sidebarTree: ({ profile: p }) => [
    { id: `${p.id}/assistants`, label: i18n.t(($) => $.nav.assistants, { ns: "langgraph" }), icon: <Icon icon={Braces} />, open: { kind: "langgraph.assistants", params: {}, title: i18n.t(($) => $.nav.assistantsOn, { ns: "langgraph", profile: p.name }) } },
    { id: `${p.id}/threads`, label: i18n.t(($) => $.nav.threads, { ns: "langgraph" }), icon: <Icon icon={History} />, open: { kind: "langgraph.threads", params: {}, title: i18n.t(($) => $.nav.threadsOn, { ns: "langgraph", profile: p.name }) } },
    { id: `${p.id}/store`, label: i18n.t(($) => $.nav.store, { ns: "langgraph" }), icon: <Icon icon={DatabaseMultiple} />, open: { kind: "langgraph.store", params: {}, title: i18n.t(($) => $.nav.storeOn, { ns: "langgraph", profile: p.name }) } },
  ],
  // DOC-21 §3.7: /langgraph/<profile>/assistants, …/assistants/<id>/<graph|schemas|config>,
  // …/threads, …/threads/<id>/<run|state|history>, …/store.
  // The tree that follows the tab (DOC-21 §3.2.1): an assistant or a thread under its list.
  nodeOfTab: ({ kind }, p) =>
    kind === "langgraph.assistants" || kind === "langgraph.assistant" ? [`${p.id}/assistants`] : kind === "langgraph.threads" || kind === "langgraph.thread" ? [`${p.id}/threads`] : kind === "langgraph.store" ? [`${p.id}/store`] : [],
  tabKinds: {
    "langgraph.assistants": { title: () => i18n.t(($) => $.nav.assistants, { ns: "langgraph" }), Component: AssistantsTab, href: () => ({ path: "assistants" }) },
    "langgraph.assistant": {
      title: (params) => i18n.t(($) => $.nav.assistant, { ns: "langgraph", name: text(params["name"]) || text(params["assistantId"]) }),
      Component: AssistantTab,
      href: (p) => (text(p["assistantId"]) ? { path: path("assistants", text(p["assistantId"]), viewOf(p, ASSISTANT_VIEWS, "graph")) } : null),
    },
    "langgraph.threads": { title: () => i18n.t(($) => $.nav.threads, { ns: "langgraph" }), Component: ThreadsTab, href: () => ({ path: "threads" }) },
    "langgraph.thread": {
      title: (params) => i18n.t(($) => $.nav.thread, { ns: "langgraph", id: text(params["threadId"]).slice(0, 8) }),
      Component: ThreadTab,
      href: (p) => (text(p["threadId"]) ? { path: path("threads", text(p["threadId"]), viewOf(p, THREAD_VIEWS, "run")) } : null),
    },
    "langgraph.store": { title: () => i18n.t(($) => $.nav.store, { ns: "langgraph" }), Component: StoreTab, href: () => ({ path: "store" }) },
  },
  routes: (parent) => [
    placeRoute(parent, "assistants", () => i18n.t(($) => $.nav.assistants, { ns: "langgraph" }), () => ({ kind: "langgraph.assistants", params: {} }), {
      children: (assistants) => [
        levelRoute(
          assistants,
          "$assistantId",
          (p) => p["assistantId"] ?? "",
          (assistant) =>
            ASSISTANT_VIEWS.map((view) =>
              placeRoute(assistant, view, VIEW_LABELS[view], (p) => ({ kind: "langgraph.assistant", params: { assistantId: p["assistantId"] ?? "", view } })),
            ),
          assistantSiblings,
        ),
      ],
    }),
    placeRoute(parent, "threads", () => i18n.t(($) => $.nav.threads, { ns: "langgraph" }), () => ({ kind: "langgraph.threads", params: {} }), {
      children: (threads) => [
        levelRoute(
          threads,
          "$threadId",
          (p) => shortId(p["threadId"] ?? ""),
          (thread) => THREAD_VIEWS.map((view) => placeRoute(thread, view, VIEW_LABELS[view], (p) => ({ kind: "langgraph.thread", params: { threadId: p["threadId"] ?? "", view } }))),
          threadSiblings,
        ),
      ],
    }),
    placeRoute(parent, "store", () => i18n.t(($) => $.nav.store, { ns: "langgraph" }), () => ({ kind: "langgraph.store", params: {} })),
  ],
  actions: [],
  async connect(client, record) {
    const out = await client.langgraph.connect({ profileId: record.id });
    return { connId: out.connId };
  },
  async disconnect(client, connId) {
    await client.langgraph.disconnect({ connId });
  },
};
