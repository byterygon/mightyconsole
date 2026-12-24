// The change log (DOC-30 §3.4, §3.17.6; mockup c-log, c-compare): every kept version of the spec
// with what it changed (breaking, other, added), which of my requests and the samples each change
// touches, and one endpoint's outline in two versions side by side. Copy as Markdown is for the
// backend team. Opening it marks the version as seen. Auto refresh is off until chosen.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiChanges, ApiItemSummary, ApiSampleSummary } from "@/gen/api";
import { diffLines } from "@/lib/diff";
import { Add, ArrowRight, Copy, Delete, Subtract, Warning } from "@/lib/icons";
import type { TFunction } from "i18next";
import type { TabProps } from "../types";
import { breakingCount, impactOf, logOf, outlineOf, type Detail, type LogRow } from "./changes";
import { clearNotice, reload, stateOf, useApiState } from "./state";
import { ChangesSwitch, PartBar } from "./page-parts";
import { Method, openRequest } from "./tree";

/** One row's sentence. */
export function describe(t: TFunction<"api">, d: Detail): string {
  switch (d.kind) {
    case "removed":
      return t(($) => $.changes.removed);
    case "added":
      return t(($) => $.changes.added);
    case "break": {
      const at = d.brk.at;
      if (d.retyped) return t(($) => $.changes.retyped, { at, from: d.retyped.from, to: d.retyped.to });
      switch (d.brk.kind) {
        case "requiredParam":
          return t(($) => $.changes.requiredParam, { at });
        case "requiredProperty":
          return t(($) => $.changes.requiredProperty, { at });
        case "typeChanged":
          return t(($) => $.changes.typeChanged, { at });
        case "enumValueRemoved":
          return t(($) => $.changes.enumValueRemoved, { at });
        case "mediaTypeRemoved":
          return t(($) => $.changes.mediaTypeRemoved, { at });
        case "securityAdded":
          return t(($) => $.changes.securityAdded, { at });
      }
      return at;
    }
    case "moved":
      return t(($) => $.changes.moved, { from: d.from, operationId: d.operationId });
    case "paramAdded":
      return t(($) => $.changes.paramAdded, { at: `${d.param.in} ${d.param.name}` });
    case "paramRemoved":
      return t(($) => $.changes.paramRemoved, { at: `${d.param.in} ${d.param.name}` });
    case "paramRetyped":
      return t(($) => $.changes.retyped, { at: `${d.retyped.in} ${d.retyped.name}`, from: d.retyped.from, to: d.retyped.to });
    case "body":
      return t(($) => $.changes.body);
    case "responses":
      return t(($) => $.changes.responses, { statuses: d.statuses.join(", ") });
    case "security":
      return t(($) => $.changes.security);
  }
}

/** "touches 2 of your requests, 3 samples", or nothing. */
function touches(t: TFunction<"api">, r: Pick<LogRow, "requests" | "samples">): string | null {
  if (r.requests > 0 && r.samples > 0) return t(($) => $.changes.touchesBoth, { requests: r.requests, samples: r.samples });
  if (r.requests > 0) return t(($) => $.changes.touchesRequests, { count: r.requests });
  if (r.samples > 0) return t(($) => $.changes.touchesSamples, { count: r.samples });
  return null;
}

const ICON = { removed: Delete, break: Warning, moved: ArrowRight, added: Add } as const;

export function ChangesTab({ profile, connId, client, note, openTab, tab, active, navigate }: TabProps) {
  const { t, i18n } = useTranslation("api");
  const state = useApiState(connId);
  const versions = useMemo(() => [...(state.versions?.versions ?? [])].sort((a, b) => b.version - a.version), [state.versions]);
  const [picked, setPicked] = useState<number | null>(null);
  const [compare, setCompare] = useState<{ key: string; from: number; to: number } | null>(null);
  // The changes of each version from the one before it, read once.
  const [byVersion, setByVersion] = useState<Record<number, ApiChanges>>({});
  const [samples, setSamples] = useState<ApiSampleSummary[]>([]);
  const [error, setError] = useState<unknown>(null);
  const selected = picked ?? state.versions?.current ?? null;
  const before = (v: number) => versions.find((x) => x.version < v)?.version;

  useEffect(() => {
    clearNotice(profile.id);
  }, [profile.id]);
  const load = async () => {
    if (connId === null) return;
    const list = await client.api.samples.list({ connId });
    setSamples(list.samples);
    const next: Record<number, ApiChanges> = {};
    await Promise.all(
      versions.map(async (v) => {
        const from = before(v.version);
        if (from !== undefined) next[v.version] = await client.api.spec.changes({ connId, from, to: v.version });
      }),
    );
    setByVersion(next);
  };
  useEffect(() => {
    load().then(() => setError(null), setError);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads the versions it is keyed on
  }, [client, connId, state.versions]);
  const auto = useAutoRefresh({
    kind: tab.kind,
    defaultMs: 0,
    active,
    enabled: connId !== null && state.versions !== null,
    data: state.versions,
    run: async () => {
      await reload(client, connId!, true);
      if (stateOf(connId!).error) throw stateOf(connId!).error;
    },
    note,
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const changes = selected !== null ? byVersion[selected] : undefined;
  const log = changes ? logOf(changes, state.items, samples) : null;
  const impact = impactOf(state.items);
  const from = selected !== null ? before(selected) : undefined;
  const time = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" });
  const who = (by: string) => (by.startsWith("system:") ? by : (by.split(":").at(-1) ?? by));

  const markdown = () => {
    if (!log || selected === null) return "";
    const section = (title: string, rows: LogRow[]) => (rows.length === 0 ? [] : [`## ${title} (${rows.length})`, "", ...rows.map((r) => `- \`${r.method} ${r.path}\`: ${describe(t, r.detail)}`), ""]);
    return [`# ${t(($) => $.changes.title, { name: profile.name })}`, "", t(($) => $.changes.compared, { to: selected, from: from ?? "—" }), "", ...section(t(($) => $.changes.breaking), log.breaking), ...section(t(($) => $.changes.other), log.other), ...section(t(($) => $.changes.addedGroup), log.added)].join("\n");
  };

  const rowView = (r: LogRow) => {
    const kind = r.detail.kind === "removed" ? "removed" : r.detail.kind === "added" ? "added" : r.detail.kind === "moved" ? "moved" : r.detail.kind === "break" ? "break" : null;
    const touch = touches(t, r);
    return (
      <li key={r.id} className="flex items-start gap-inline-md border-b border-border-subtle py-stack-sm">
        <span className="pt-stack-xs">{kind ? <Icon icon={ICON[kind]} tone={kind === "added" ? "success" : "danger"} /> : <Icon icon={Subtract} tone="muted" />}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
          <button type="button" className="flex min-w-0 items-center gap-inline-md text-start" onClick={() => selected !== null && from !== undefined && setCompare({ key: r.key, from, to: selected })}>
            <Method method={r.method} /> <span className="truncate font-mono text-body-1">{r.path}</span>
          </button>
          <span className="text-caption-1 text-fg-muted">{describe(t, r.detail)}</span>
        </div>
        {touch ? (
          <Badge variant="warning" appearance="tint">
            {touch}
          </Badge>
        ) : null}
      </li>
    );
  };
  const group = (title: string, rows: LogRow[]) =>
    rows.length === 0 ? null : (
      <section className="flex flex-col" aria-label={title}>
        <h3 className="py-stack-sm text-body-1-strong">
          {title} <span className="font-normal text-fg-muted">{rows.length}</span>
        </h3>
        <ul>{rows.map(rowView)}</ul>
      </section>
    );

  return (
    <>
      <PartBar line={selected === null ? t(($) => $.changes.none) : from === undefined ? t(($) => $.spec.version, { version: selected }) : t(($) => $.changes.compared, { to: selected, from })}>
        <AutoRefreshControl auto={auto} />
        <Button appearance="subtle" disabled={!log} onClick={() => void navigator.clipboard.writeText(markdown())}>
          <Icon icon={Copy} /> {t(($) => $.changes.copy)}
        </Button>
        <ChangesSwitch connId={connId} tab={tab} navigate={navigate} />
      </PartBar>
      <PageRegion className="flex-row overflow-hidden">
        <nav aria-label={t(($) => $.changes.versions)} className="flex w-panel-sm shrink-0 flex-col gap-stack-sm overflow-auto border-e border-border-subtle p-inset-lg">
          <h3 className="text-body-1-strong">{t(($) => $.changes.versions)}</h3>
          {versions.map((v) => {
            const c = byVersion[v.version];
            return (
              <button
                key={v.version}
                type="button"
                aria-current={v.version === selected ? "true" : undefined}
                onClick={() => (setPicked(v.version), setCompare(null))}
                className="flex flex-col gap-stack-xs rounded-md border border-border-subtle p-inset-sm text-start aria-[current=true]:border-accent-compound"
              >
                <span className="flex items-center gap-inline-sm text-body-1-strong">
                  {t(($) => $.spec.version, { version: v.version })}
                  {c && breakingCount(c) > 0 ? (
                    <Badge variant="danger" appearance="tint">
                      {t(($) => $.changes.breakingCount, { count: breakingCount(c) })}
                    </Badge>
                  ) : null}
                </span>
                <span className="text-caption-1 text-fg-muted">
                  {time.format(v.fetchedAt)} · {t(($) => $.changes.by, { who: who(v.fetchedBy) })}
                </span>
              </button>
            );
          })}
          <p className="text-caption-1 text-fg-muted">{t(($) => $.changes.kept)}</p>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-stack-md overflow-auto p-inset-lg">
          {error ? <ErrorState error={note(error)} /> : null}
          {!state.versions && !error ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
          {compare ? (
            <Compare
              key={compare.key}
              connId={connId}
              client={client}
              target={compare}
              versions={versions.map((v) => v.version)}
              onChange={setCompare}
              onClose={() => setCompare(null)}
            />
          ) : (
            <>
              {selected === state.versions?.current && (impact.missing.length > 0 || impact.notInSpec.length > 0 || impact.moved.length > 0) ? (
                <Alert intent="warning" data-testid="impact">
                  <AlertTitle>{t(($) => $.changes.yours)}</AlertTitle>
                  <AlertDescription>
                    {impact.missing.length > 0 ? <Names label={t(($) => $.changes.missing, { count: impact.missing.length })} items={impact.missing} open={(i) => openTab(openRequest(i))} /> : null}
                    {impact.notInSpec.length > 0 ? <Names label={t(($) => $.changes.notIn, { count: impact.notInSpec.length })} items={impact.notInSpec} open={(i) => openTab(openRequest(i))} /> : null}
                    {impact.moved.length > 0 ? <Names label={t(($) => $.changes.movedMine, { count: impact.moved.length })} items={impact.moved} open={(i) => openTab(openRequest(i))} /> : null}
                  </AlertDescription>
                </Alert>
              ) : null}
              {log && changes ? (
                <>
                  {changes.infoVersion ? <p className="text-body-1 text-fg-muted">{t(($) => $.changes.infoVersion, { from: changes.infoVersion.from, to: changes.infoVersion.to })}</p> : null}
                  {group(t(($) => $.changes.breaking), log.breaking)}
                  {group(t(($) => $.changes.other), log.other)}
                  {group(t(($) => $.changes.addedGroup), log.added)}
                  {changes.serversAdded.length + changes.serversRemoved.length > 0 ? (
                    <p className="text-body-1 text-fg-muted">
                      {changes.serversAdded.length > 0 ? t(($) => $.changes.serversAdded, { servers: changes.serversAdded.join(", ") }) : null}{" "}
                      {changes.serversRemoved.length > 0 ? t(($) => $.changes.serversRemoved, { servers: changes.serversRemoved.join(", ") }) : null}
                    </p>
                  ) : null}
                  {log.breaking.length + log.other.length + log.added.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.changes.nothing)}</p> : null}
                </>
              ) : selected !== null && from === undefined ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.changes.first)}</p>
              ) : null}
            </>
          )}
        </div>
      </PageRegion>
    </>
  );
}

function Names({ label, items, open }: { label: string; items: ApiItemSummary[]; open: (i: ApiItemSummary) => void }) {
  return (
    <span className="block">
      {label}:{" "}
      {items.map((i, n) => (
        <span key={i.id}>
          {n > 0 ? ", " : ""}
          <button type="button" className="text-accent-subtle-fg underline" onClick={() => open(i)}>
            {i.name}
          </button>
        </span>
      ))}
    </span>
  );
}

/** One endpoint's outline in two versions, line by line (mockup c-compare). */
function Compare({ connId, client, target, versions, onChange, onClose }: Pick<TabProps, "client"> & { connId: string; target: { key: string; from: number; to: number }; versions: number[]; onChange: (t: { key: string; from: number; to: number }) => void; onClose: () => void }) {
  const { t } = useTranslation("api");
  const [lines, setLines] = useState<{ kind: "same" | "removed" | "added"; text: string }[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let gone = false;
    setLines(null);
    const read = (version: number) => client.api.spec.endpoint({ connId, key: target.key, version }).then(outlineOf, () => [] as string[]);
    Promise.all([read(target.from), read(target.to)])
      .then(([a, b]) => !gone && setLines(diffLines(a.join("\n"), b.join("\n"))))
      .catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [client, connId, target.key, target.from, target.to]);
  const [method, ...rest] = target.key.split(" ");
  const pad = Math.max(0, ...(lines ?? []).map((l) => l.text.split("\t")[0]!.length));
  const cell = (text: string) => {
    const [name, type] = text.split("\t");
    return type === undefined ? name : `${name!.padEnd(pad)}  ${type}`;
  };
  const pick = (which: "from" | "to", label: string) => (
    <Select size="small" aria-label={label} className="w-control-xl" items={versions.map((v) => ({ value: String(v), label: `v${v}` }))} value={String(target[which])} onValueChange={(v) => onChange({ ...target, [which]: Number(v) })}>
      {versions.map((v) => (
        <SelectItem key={v} value={String(v)}>{`v${v}`}</SelectItem>
      ))}
    </Select>
  );
  return (
    <section className="flex min-h-0 flex-col gap-stack-md" aria-label={t(($) => $.changes.compare)}>
      <div className="flex items-center gap-inline-md">
        <Method method={method ?? ""} /> <span className="flex-1 font-mono text-body-1">{rest.join(" ")}</span>
        {pick("from", t(($) => $.changes.from))}
        <Icon icon={ArrowRight} tone="muted" />
        {pick("to", t(($) => $.changes.to))}
        <Button appearance="subtle" onClick={onClose}>
          {t(($) => $.changes.back)}
        </Button>
      </div>
      {error ? <p className="text-danger-fg">{String(error)}</p> : null}
      {!lines && !error ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
      {lines ? (
        <table className="w-full table-fixed border border-border-subtle font-mono text-code" data-testid="compare">
          <tbody>
            {lines.map((l, n) => (
              <tr key={n}>
                <td className={`w-1/2 whitespace-pre px-inset-sm ${l.kind === "removed" ? "bg-danger-subtle" : ""}`}>{l.kind === "added" ? "" : cell(l.text)}</td>
                <td className={`w-1/2 whitespace-pre border-s border-border-subtle px-inset-sm ${l.kind === "added" ? "bg-success-subtle" : ""}`}>{l.kind === "removed" ? "" : cell(l.text)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
