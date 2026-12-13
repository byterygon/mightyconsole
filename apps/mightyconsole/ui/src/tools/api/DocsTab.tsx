// The docs view (DOC-30 §3.16, OQ 44; mockup t-docs): the spec read like Swagger UI, endpoints by
// tag, each opening to its description, parameters, body and answers, with Try it into the request
// editor. One search over paths, summaries and operationIds. An endpoint is read when it is opened.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, LoadingRows } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import type { ApiEndpoint, ApiEndpointDetail } from "@/gen/api";
import { Send } from "@/lib/icons";
import type { TabProps } from "../types";
import { EndpointDocs } from "./EndpointDocs";
import { useApiState } from "./state";
import { Method, openEndpoint, tagOf } from "./tree";

export function DocsTab({ profile, connId, client, note, openTab }: TabProps) {
  const { t } = useTranslation("api");
  const { index, versions } = useApiState(connId);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, ApiEndpointDetail | "failed">>({});
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const needle = search.trim().toLowerCase();
  const match = (e: ApiEndpoint) => needle === "" || [e.method, e.path, e.summary, e.operationId].some((x) => x?.toLowerCase().includes(needle));
  const tags = new Map<string, ApiEndpoint[]>();
  for (const e of (index?.endpoints ?? []).filter(match)) tags.set(tagOf(e), [...(tags.get(tagOf(e)) ?? []), e]);
  const toggle = (e: ApiEndpoint) => {
    if (open === e.key) return setOpen(null);
    setOpen(e.key);
    if (details[e.key]) return;
    client.api.spec
      .endpoint({ connId, key: e.key, version: null })
      .then((d) => setDetails((all) => ({ ...all, [e.key]: d })))
      .catch((err: unknown) => (note(err), setDetails((all) => ({ ...all, [e.key]: "failed" }))));
  };
  return (
    <Page>
      <PageHeader
        title={t(($) => $.docs.title, { name: index?.title ?? profile.name })}
        subtitle={index ? t(($) => $.docs.subtitle, { version: versions?.current ?? 0, openapi: index.openapi, count: index.total }) : undefined}
        actions={<SearchInput aria-label={t(($) => $.docs.search)} placeholder={t(($) => $.docs.search)} value={search} onValueChange={setSearch} className="w-panel-sm" />}
      />
      <PageRegion className="gap-stack-lg overflow-auto p-inset-lg">
        {!index ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
        {index && tags.size === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.docs.noMatch)}</p> : null}
        {[...tags].map(([tag, endpoints]) => (
          <section key={tag} className="flex flex-col gap-stack-sm" aria-label={tag || t(($) => $.tree.untagged)}>
            <h3 className="text-body-1-strong">{tag || t(($) => $.tree.untagged)}</h3>
            {endpoints.map((e) => {
              const detail = details[e.key];
              return (
                <div key={e.key} className="rounded-md border border-border-subtle p-inset-sm" data-testid="doc-endpoint">
                  <div className="flex items-center gap-inline-md">
                    <button type="button" aria-expanded={open === e.key} className="flex min-w-0 flex-1 items-center gap-inline-md text-start" onClick={() => toggle(e)}>
                      <Method method={e.method} />
                      <span className={`truncate font-mono text-body-1-strong ${e.deprecated ? "line-through" : ""}`}>{e.path}</span>
                      <span className="truncate text-body-1 text-fg-muted">{e.summary}</span>
                    </button>
                    <Button size="small" appearance="subtle" onClick={() => openTab(openEndpoint(e))}>
                      <Icon icon={Send} /> {t(($) => $.docs.tryIt)}
                    </Button>
                  </div>
                  {open === e.key ? (
                    <div className="pt-stack-sm">
                      {detail === undefined ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
                      {detail === "failed" ? <p className="text-body-1 text-danger-fg">{t(($) => $.docs.failed)}</p> : null}
                      {detail && detail !== "failed" ? <EndpointDocs detail={detail} /> : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </section>
        ))}
      </PageRegion>
    </Page>
  );
}
