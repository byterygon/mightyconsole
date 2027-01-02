// One request of a run (mockup u-row): its row of data, its tests, what was logged, and the request
// and response as they were kept, masked.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingRows } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiAfterRule, ApiHeaderValue, ApiRun, ApiRunDetail, ApiRunRow, ApiScriptRef } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Dismiss, Open } from "@/lib/icons";
import { useValueQuery } from "@/messaging/query";
import type { TabProps } from "../types";
import { BodyView } from "./BodyView";
import { TONES } from "./ConsolePanel";
import { logged } from "./console";
import { placeOf } from "./page-parts";
import { afterOf } from "./profile";
import { scriptName } from "./scripts";
import { useApiState } from "./state";
import { TestsPanel, testsOf } from "./TestsPanel";
import { openEndpoint, openFolder, openRequest } from "./tree";

const NO_RULES: readonly ApiAfterRule[] = [];

function HeaderLines({ label, first, headers }: { label: string; first?: string; headers: readonly ApiHeaderValue[] }) {
  return (
    <pre aria-label={label} className="font-mono text-code break-all whitespace-pre-wrap">
      {[...(first ? [first] : []), ...headers.map((h) => `${h.name}: ${h.value}`)].join("\n")}
    </pre>
  );
}

export function RunDetail({ client, connId, profile, updateProfile, openTab, run, row, onClose }: TabProps & { connId: string; run: ApiRun; row: ApiRunRow; onClose(): void }) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const { items } = useApiState(connId);
  const query = useValueQuery({ client, profile, updateProfile });
  // null while it is read, "none" when it was not kept.
  const [detail, setDetail] = useState<ApiRunDetail | "none" | null>(null);
  const [rules, setRules] = useState(NO_RULES);
  const [part, setPart] = useState("tests");
  // A contract run runs no script and no rule, and its rows are endpoints.
  const contract = run.contract !== undefined;
  const item = items.find((i) => i.id === row.request);
  // The rules name their results only while they are those the run had.
  const same = item !== undefined && item.updatedAt <= run.startedAt && row.rules.some((r) => r.on === "request");
  useEffect(() => {
    let gone = false;
    setDetail(null);
    client.api.runs
      .detail({ connId, runId: run.id, n: row.n })
      .then((d) => !gone && setDetail(d))
      .catch(() => !gone && setDetail("none"));
    return () => {
      gone = true;
    };
  }, [client, connId, run.id, row.n]);
  useEffect(() => {
    let gone = false;
    setRules(NO_RULES);
    if (same)
      client.api.requests
        .get({ connId, id: row.request })
        .then(({ request }) => !gone && setRules(request.after))
        .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client, connId, row.request, same]);

  const owner = (script: ApiScriptRef) => (script.on === "api" ? profile.name : script.on === "folder" ? (items.find((i) => i.id === script.folder)?.name ?? "") : null);
  const toScript = ({ script }: { script: ApiScriptRef }) => {
    if (script.on === "api") return openTab(placeOf("api.scripts"));
    const folder = items.find((i) => i.id === script.folder);
    if (folder) openTab(openFolder(folder));
    else if (item) openTab(openRequest(item));
  };
  const apiRules = Date.parse(profile.updatedAt) <= run.startedAt ? afterOf(profile.fields) : NO_RULES;
  const checked = row.mismatches.length > 0 || (contract && row.status !== undefined && row.unchecked === undefined) ? { mismatches: row.mismatches } : undefined;
  const tests = testsOf({ rules: row.rules, scripts: { tests: row.tests }, check: checked }, { api: apiRules, request: rules });
  const kept = detail === "none" || detail === null ? undefined : detail;
  const lines = kept ? [...logged(kept, "before"), ...logged(kept, "after")] : [];
  const data = Object.entries(kept?.data ?? {}).map(([k, v]) => `${k} ${typeof v === "string" ? v : JSON.stringify(v)}`);
  const about = contract ? "" : [t(($) => $.run.repeatN, { n: row.iteration + 1 }), ...data].join(" · ");
  const request = item ? openRequest(item) : contract ? openEndpoint({ key: row.request, method: row.method, path: row.name }) : null;
  const labels = { log: t(($) => $.console.log), sent: t(($) => $.console.sent), warning: t(($) => $.console.warning), error: t(($) => $.console.error) };
  const muted = (text: string) => <p className="text-body-1 text-fg-muted">{text}</p>;
  const missing = detail === null ? <LoadingRows label={t(($) => $.run.reading)} /> : row.status === undefined ? muted(t(($) => $.run.noAnswerKept)) : muted(t(($) => $.run.detailNotKept));
  const panel = "flex min-h-0 flex-1 flex-col gap-stack-sm overflow-auto p-inset-md";
  return (
    <section aria-label={t(($) => $.run.details)} className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-stack-xs px-inset-md pt-stack-sm">
        <div className="flex items-center gap-inline-xs">
          <h3 className="min-w-0 flex-1 truncate text-body-1-strong" title={row.name}>
            {row.name}
          </h3>
          {request ? (
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.run.openRequest)} title={t(($) => $.run.openRequest)} onClick={() => openTab(request)}>
              <Icon icon={Open} />
            </IconButton>
          ) : null}
          <IconButton size="small" appearance="subtle" aria-label={t(($) => $.run.close)} title={t(($) => $.run.close)} onClick={onClose}>
            <Icon icon={Dismiss} />
          </IconButton>
        </div>
        {about ? (
          <p className="truncate text-caption-1 text-fg-muted" title={about}>
            {about}
          </p>
        ) : null}
        {row.error ? (
          <p className={`text-body-1 break-words ${row.outcome === "failed" ? "text-danger-fg" : "text-fg-muted"}`} data-testid="row-error">
            {row.error}
          </p>
        ) : null}
      </header>
      <Tabs value={part} onValueChange={(v) => setPart(String(v))} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList aria-label={t(($) => $.run.details)} className="px-inset-xs [&_[data-slot=tabs-trigger]]:px-inline-md">
          <TabsTrigger value="tests">{contract ? t(($) => $.response.theSpec) : row.checks > 0 ? `${t(($) => $.tests.title)} ${row.checksPassed}/${row.checks}` : t(($) => $.tests.title)}</TabsTrigger>
          {contract ? null : <TabsTrigger value="console">{t(($) => $.console.title)}</TabsTrigger>}
          <TabsTrigger value="request">{t(($) => $.history.request)}</TabsTrigger>
          <TabsTrigger value="response">{t(($) => $.response.region)}</TabsTrigger>
        </TabsList>
        <TabsContent value="tests" className={panel}>
          <TestsPanel rows={tests} notes={row.unchecked ? [row.unchecked] : []} owner={owner} onScript={toScript} />
        </TabsContent>
        <TabsContent value="console" className={panel}>
          {!kept ? (
            missing
          ) : lines.length === 0 ? (
            muted(t(($) => $.console.empty))
          ) : (
            <ul aria-label={t(($) => $.console.title)} className="flex flex-col font-mono text-caption-1">
              {lines.map((l, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-inline-md border-b border-border-subtle py-stack-xs">
                  <Badge variant={TONES[l.kind]}>{labels[l.kind]}</Badge>
                  <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{l.text}</span>
                  {l.script ? <span className="text-fg-muted">{l.line === undefined ? scriptName(l.script, owner(l.script)) : t(($) => $.scripts.at, { script: scriptName(l.script, owner(l.script)), n: l.line })}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
        <TabsContent value="request" className={panel}>
          {row.url ? <p className="font-mono text-code break-all">{`${row.method} ${row.url}`}</p> : null}
          {kept?.requestLine ? <HeaderLines label={t(($) => $.history.request)} first={kept.requestLine} headers={kept.requestHeaders} /> : missing}
        </TabsContent>
        <TabsContent value="response" className={panel}>
          {row.status !== undefined ? <p className="text-body-1">{[row.status, row.totalMs === undefined ? null : `${fmt.count(Math.round(row.totalMs))} ms`, row.bytesIn === undefined ? null : fmt.bytes(row.bytesIn)].filter((x) => x !== null).join(" · ")}</p> : null}
          {!kept?.requestLine ? (
            missing
          ) : (
            <>
              {kept.bodyBase64 !== undefined ? <KeptBody client={client} connId={connId} base64={kept.bodyBase64} headers={kept.responseHeaders} bytes={row.bytesIn ?? 0} url={row.url} environment={run.settings.environment} query={query} /> : muted(run.settings.keepBodies ? t(($) => $.response.bodyTooLarge) : contract ? t(($) => $.contract.bodyNotKept) : t(($) => $.run.bodyNotKept))}
              <h4 className="text-caption-1-strong text-fg-muted">{t(($) => $.response.headers)}</h4>
              <HeaderLines label={t(($) => $.response.headers)} headers={kept.responseHeaders} />
            </>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

/** BodyView reads its source again whenever the object changes, so it is made once. */
function KeptBody({ client, connId, base64, headers, bytes, url, environment, query }: Pick<Parameters<typeof BodyView>[0], "client" | "connId" | "query"> & { base64: string; headers: ApiHeaderValue[]; bytes: number; url: string; environment: string }) {
  const [out] = useState(() => ({ headers, body: { base64, bytes, cut: false }, url, environment }));
  return (
    <div className="flex h-panel-xs shrink-0 flex-col gap-stack-sm">
      <BodyView fits out={out} client={client} connId={connId} query={query} />
    </div>
  );
}
