// The response of a send (DOC-30 §3.8.5, §3.16; mockup s-*, e-*): its status, time and size beside its
// parts; which environment and credential the server used on Timeline, the spec check on Checks; the body shown as data (JSON in the
// JSON view with its Query bar, text in a read-only editor, the rest as hex with Save), headers,
// the cookies it set and the jar (values shown to their person, OQ 78), the timeline and the checks. A send that failed keeps the request in view.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { bindingOf } from "@/app/shortcuts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { HexView } from "@/components/ui/hex-view";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiSendOutput } from "@/gen/api";
import { ArrowDownload, ArrowRight, CheckmarkCircle, PanelBottom, Send, SplitVertical, Warning } from "@/lib/icons";
import type { MightyClient } from "@/app/client";
import { ValueExplorer } from "@/messaging/ValueExplorer";
import type { ValueQuery } from "@/messaging/query";
import { download } from "../db/download";
import type { DescribedError } from "../types";
import { CookieJar, CookieName } from "./CookieJar";
import { fileNameOf, readBody, toneOf, viewOf } from "./send";
import { UseValue } from "./UseValue";

/** What the pane shows; `env` is the environment it went to, which stays when the active one changes. */
export type Shown = { kind: "none" } | { kind: "sending"; since: number; env: string } | { kind: "error"; error: DescribedError; env: string } | { kind: "done"; out: ApiSendOutput };

const TONE_TEXT = { success: "text-success-fg", info: "text-info-fg", warning: "text-warning-fg", danger: "text-danger-fg" } as const;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return <span className="font-mono text-body-1 text-fg-muted">{((now - since) / 1000).toFixed(1)} s</span>;
}

export function ResponsePane({ beside, onBeside, shown, envNameOf, client, connId, query, onCancel, onFollow }: {
  /** Beside the request; else below it. */
  beside: boolean;
  onBeside(beside: boolean): void;
  shown: Shown;
  /** An environment's name by its id. */
  envNameOf(id: string): string;
  client: MightyClient;
  connId: string;
  query: ValueQuery;
  onCancel(): void;
  /** Sends a GET to the path a redirect may be followed to. */
  onFollow(path: string): void;
}) {
  const { t, i18n } = useTranslation("api");
  const size = (n: number) => new Intl.NumberFormat(i18n.language, { style: "unit", unit: n >= 1_048_576 ? "megabyte" : n >= 1024 ? "kilobyte" : "byte", unitDisplay: "narrow", maximumFractionDigits: 1 }).format(n >= 1_048_576 ? n / 1_048_576 : n >= 1024 ? n / 1024 : n);
  const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);

  const place = beside ? t(($) => $.response.putBelow) : t(($) => $.response.putBeside);
  const toggle = (
    <IconButton size="small" appearance="subtle" className="shrink-0" aria-label={place} title={place} onClick={() => onBeside(!beside)}>
      <Icon icon={beside ? PanelBottom : SplitVertical} />
    </IconButton>
  );
  if (shown.kind === "none")
    return (
      <>
        <div className="flex justify-end px-inset-lg pt-stack-sm">{toggle}</div>
      <EmptyState className="flex-1">
        <EmptyStateIcon>
          <Icon icon={Send} />
        </EmptyStateIcon>
        <EmptyStateTitle>{t(($) => $.response.noneTitle)}</EmptyStateTitle>
        <EmptyStateDescription>{t(($) => $.response.noneLine, { keys: bindingOf("primary") })}</EmptyStateDescription>
      </EmptyState>
      </>
    );
  if (shown.kind === "sending")
    return (
      <div className="flex flex-col gap-stack-md p-inset-lg" role="status">
        <div className="flex items-center gap-inline-md">
          <span className="text-body-1-strong">{t(($) => $.response.sending)}</span>
          <Elapsed since={shown.since} />
          <span className="flex-1" />
          <span className="text-body-1 text-fg-muted">{envNameOf(shown.env)}</span>
          {toggle}
        </div>
        <span className="text-body-1 text-fg-muted">{t(($) => $.response.waiting)}</span>
        <div>
          <Button appearance="secondary" onClick={onCancel}>{t(($) => $.response.cancel)}</Button>
        </div>
      </div>
    );
  if (shown.kind === "error")
    return (
      <div className="flex flex-col gap-stack-md p-inset-lg" data-testid="send-error">
        <div className="flex items-center gap-inline-md">
          <span className="text-body-1-strong text-danger-fg">{t(($) => $.response.notSent)}</span>
          <span className="flex-1" />
          <span className="text-body-1 text-fg-muted">{envNameOf(shown.env)}</span>
          {toggle}
        </div>
        <Alert intent="danger">
          <AlertTitle>{shown.error.title}</AlertTitle>
          {shown.error.description ? <AlertDescription>{shown.error.description}</AlertDescription> : null}
        </Alert>
      </div>
    );

  const { out } = shown;
  const tone = toneOf(out.status);
  // The spec's check and each rule, one count for all.
  const checks = [...(out.check && !out.check.unchecked ? [out.check.mismatches.length === 0] : []), ...out.rules.map((r) => r.passed !== false && !r.error)];
  const passed = checks.filter(Boolean).length;
  const whose = out.credential.whose === "mine" ? t(($) => $.response.credMine) : out.credential.whose === "api" ? t(($) => $.response.credApi) : t(($) => $.response.credNone);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="response">
      <Tabs defaultValue="body" size="small" className="flex min-h-0 flex-1 flex-col">
        {/* Beside the request the pane is narrow: the status takes a line of its own, above the tabs. */}
        <div className={`flex min-w-0 gap-inline-md px-inset-lg pt-stack-xs ${beside ? "flex-col-reverse" : "items-center"}`}>
          <TabsList aria-label={t(($) => $.response.parts)} className="min-w-0 flex-1">
            <TabsTrigger value="body">{t(($) => $.response.body)}</TabsTrigger>
            <TabsTrigger value="headers" count={out.headers.length}>
              {t(($) => $.response.headers)}
            </TabsTrigger>
            <TabsTrigger value="cookies" count={out.cookiesSet.length}>
              {t(($) => $.response.cookies)}
            </TabsTrigger>
            <TabsTrigger value="checks">
              {t(($) => $.response.checks)}
              {checks.length > 0 ? (
                <span className={`ps-inline-xs text-caption-1 ${passed === checks.length ? "text-fg-muted" : "text-warning-fg"}`} data-testid="checks-count">
                  {passed}/{checks.length}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="timeline">{t(($) => $.response.timeline)}</TabsTrigger>
          </TabsList>
          <span className="flex min-w-0 shrink-0 items-center gap-inline-md whitespace-nowrap">
            <span className={`max-w-panel-xs truncate text-body-1-strong ${TONE_TEXT[tone]}`} title={`${out.status} ${out.reason}`} data-testid="response-status">
              {out.status} {out.reason}
            </span>
            <span className="font-mono text-body-1 text-fg-muted">{ms(out.timeline.timings.totalMs)}</span>
            <span className="font-mono text-body-1 text-fg-muted">{size(out.body.bytes)}</span>
            <span className="ms-auto flex">{toggle}</span>
          </span>
        </div>
        <TabsContent value="body" className="flex min-h-0 flex-1 flex-col gap-stack-sm overflow-auto p-inset-lg">
          {out.redirect ? (
            <Alert intent="info" data-testid="redirect">
              <AlertTitle>{t(($) => $.response.redirectTitle)}</AlertTitle>
              <AlertDescription>
                <span className="font-mono">{out.redirect.location}</span>
                <br />
                {out.redirect.follow ? t(($) => $.response.redirectLine) : t(($) => $.response.redirectOther)}
              </AlertDescription>
              {out.redirect.follow ? (
                <div className="pt-stack-sm">
                  <Button size="small" appearance="secondary" onClick={() => onFollow(out.redirect!.follow!)}>
                    <Icon icon={ArrowRight} /> {t(($) => $.response.follow)}
                  </Button>
                </div>
              ) : null}
            </Alert>
          ) : null}
          {out.body.cut ? (
            <Alert intent="warning">
              <AlertTitle>{t(($) => $.response.cutTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.response.cutLine)}</AlertDescription>
            </Alert>
          ) : null}
          <Body out={out} client={client} connId={connId} query={query} />
        </TabsContent>
        <TabsContent value="headers" className="overflow-auto p-inset-lg">
          <Table aria-label={t(($) => $.response.headers)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.response.name)}</TableHead>
                <TableHead>{t(($) => $.response.value)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {out.headers.map((h, i) => (
                <TableRow key={`${h.name}-${i}`}>
                  <TableCell className="font-mono">{h.name}</TableCell>
                  <TableCell className="font-mono break-all whitespace-normal">{h.value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TabsContent>
        <TabsContent value="cookies" className="flex flex-col gap-stack-sm overflow-auto p-inset-lg">
          <span className="text-body-1-strong">{t(($) => $.response.cookiesSet)}</span>
          {out.cookiesSet.length === 0 ? (
            <p className="text-body-1 text-fg-muted">{t(($) => $.response.noCookies)}</p>
          ) : (
            <Table aria-label={t(($) => $.response.cookiesSet)}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(($) => $.response.name)}</TableHead>
                  <TableHead>{t(($) => $.response.value)}</TableHead>
                  <TableHead>{t(($) => $.response.expires)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {out.cookiesSet.map((c) => (
                  <TableRow key={`${c.name} ${c.domain} ${c.path}`}>
                    <TableCell>
                      <CookieName cookie={c} />
                    </TableCell>
                    <TableCell className="font-mono break-all whitespace-normal">{c.value}</TableCell>
                    <TableCell className="whitespace-normal">{c.expires ? new Date(c.expires).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" }) : t(($) => $.response.session)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <CookieJar client={client} connId={connId} env={out.environment} envName={envNameOf(out.environment)} version={out} />
        </TabsContent>
        <TabsContent value="timeline" className="flex flex-col gap-stack-md overflow-auto p-inset-lg">
          <p className="flex flex-wrap items-center gap-inline-md text-body-1" data-testid="response-source">
            <span>
              {envNameOf(out.environment)} · {whose}
              {out.credential.scheme ? ` (${out.credential.scheme})` : ""}
            </span>
            {out.unencrypted ? <Badge variant="warning">{t(($) => $.response.unencrypted)}</Badge> : null}
          </p>
          {out.replaced.length > 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.response.replaced, { names: out.replaced.join(", ") })}</p> : null}
          {!out.inHistory ? <p className="text-body-1 text-fg-muted">{t(($) => $.response.notInHistory)}</p> : null}
          <Timeline out={out} ms={ms} />
        </TabsContent>
        <TabsContent value="checks" className="flex flex-col gap-stack-sm overflow-auto p-inset-lg">
          <Checks out={out} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Body({ out, client, connId, query }: { out: ApiSendOutput; client: MightyClient; connId: string; query: ValueQuery }) {
  const { t } = useTranslation("api");
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setBytes(null);
    setError(null);
    readBody(client, connId, out.body, controller.signal)
      .then(setBytes)
      .catch((e: unknown) => !controller.signal.aborted && setError(e instanceof Error ? e.message : String(e)));
    return () => controller.abort();
  }, [client, connId, out]);
  if (error)
    return (
      <Alert intent="danger">
        <AlertTitle>{t(($) => $.response.readFailed)}</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  if (!bytes) return <span className="text-body-1 text-fg-muted">{t(($) => $.response.reading)}</span>;
  const { view, text, language } = viewOf(out.headers, bytes);
  if (view === "empty") return <p className="text-body-1 text-fg-muted">{t(($) => $.response.emptyBody)}</p>;
  const type = out.headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
  const bar = (
    <div className="flex items-center gap-inline-sm">
      {view === "hex" ? <span className="text-body-1 text-fg-muted">{t(($) => $.response.asHex, { type: type || "application/octet-stream" })}</span> : null}
      <span className="flex-1" />
      <Button size="small" appearance="secondary" onClick={() => download([bytes as BlobPart], fileNameOf(out.url, out.headers), type || "application/octet-stream")}>
        <Icon icon={ArrowDownload} /> {t(($) => $.response.save)}
      </Button>
    </div>
  );
  if (view === "json")
    return (
      <>
        {bar}
        <ValueExplorer text={text} label={t(($) => $.response.body)} query={query} modeKey="api.response.body" className="min-h-0 flex-1" valueActions={(active) => <UseValue active={active} client={client} connId={connId} env={out.environment} />} />
      </>
    );
  if (view === "text")
    return (
      <>
        {bar}
        <CodeEditor aria-label={t(($) => $.response.body)} value={text} language={language} readOnly className="min-h-panel-sm flex-1" />
      </>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-sm">
      {bar}
      <HexView bytes={bytes} aria-label={t(($) => $.response.body)} className="min-h-panel-sm flex-1" />
    </div>
  );
}

function Timeline({ out, ms }: { out: ApiSendOutput; ms: (n: number) => string }) {
  const { t } = useTranslation("api");
  const tl = out.timeline;
  const total = Math.max(tl.timings.totalMs, 1);
  const tlsEnd = tl.timings.tlsMs !== undefined ? tl.timings.connectMs + tl.timings.tlsMs : tl.timings.connectMs;
  const bars: [string, number, number][] = [
    [t(($) => $.response.connect), 0, tl.timings.connectMs],
    ...(tl.timings.tlsMs !== undefined ? ([["TLS", tl.timings.connectMs, tlsEnd]] as [string, number, number][]) : []),
    [t(($) => $.response.firstByte), tlsEnd, tl.timings.firstByteMs],
    [t(($) => $.response.download), tl.timings.firstByteMs, tl.timings.totalMs],
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-inline-sm text-body-1" aria-label={t(($) => $.response.path)}>
        <span className="text-body-1-strong">{t(($) => $.response.path)}</span>
        <span>{t(($) => $.response.thisServer)}</span>
        {tl.hops.map((h) => (
          <span key={h} className="flex items-center gap-inline-xs">
            <Icon icon={ArrowRight} size="sm" /> {h}
          </span>
        ))}
        <span className="flex items-center gap-inline-xs">
          <Icon icon={ArrowRight} size="sm" /> <span className="font-mono">{out.url.replace(/^(https?:\/\/[^/]+).*$/, "$1")}</span>
        </span>
      </div>
      <Table aria-label={t(($) => $.response.timings)} data-testid="timings">
        <TableBody>
          {bars.map(([name, from, to]) => (
            <TableRow key={name}>
              <TableCell className="whitespace-nowrap">{name}</TableCell>
              <TableCell className="w-full">
                <span className="relative block h-stack-sm rounded-sm bg-neutral-subtle">
                  <span className="absolute inset-y-0 rounded-sm bg-accent-solid" style={{ insetInlineStart: `${(from / total) * 100}%`, width: `${Math.max(1, ((to - from) / total) * 100)}%` }} />
                </span>
              </TableCell>
              <TableCell className="text-end font-mono whitespace-nowrap">{ms(Math.max(0, to - from))}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {tl.tls ? (
        <p className="text-body-1">
          {t(($) => $.response.tlsFacts, { version: tl.tls.version, cipher: tl.tls.cipher, chain: t(($) => $.response.chain, { count: tl.tls.chain }), sha: tl.tls.certificateSha256.slice(0, 16) })}
        </p>
      ) : null}
      <pre className="shrink-0 overflow-x-auto rounded-md border border-border-subtle p-inset-md font-mono text-caption-1" aria-label={t(($) => $.response.exchange)}>
        {[tl.requestLine, ...tl.requestHeaders.map((h) => `${h.name}: ${h.value}`), "", tl.responseLine, ...out.headers.map((h) => `${h.name}: ${h.value}`)].join("\n")}
      </pre>
      {tl.dynamic.length > 0 ? (
        <div className="flex flex-col gap-stack-xs">
          <span className="text-body-1-strong">{t(($) => $.response.dynamic)}</span>
          {tl.dynamic.map((d) => (
            <span key={d.name} className="font-mono text-caption-1">
              {`{{${d.name}}}`} = {d.value}
            </span>
          ))}
        </div>
      ) : null}
      <p className="text-caption-1 text-fg-muted">{t(($) => $.response.timelineLine)}</p>
    </>
  );
}

function Checks({ out }: { out: ApiSendOutput }) {
  const { t } = useTranslation("api");
  const check = out.check;
  return (
    <>
      <span className="text-body-1-strong">{t(($) => $.response.theSpec)}</span>
      {!check ? (
        <p className="text-body-1 text-fg-muted">{t(($) => $.response.notInSpec)}</p>
      ) : check.unchecked ? (
        <p className="text-body-1 text-fg-muted">
          {t(($) => $.response.unchecked)}: {check.unchecked}
        </p>
      ) : check.mismatches.length === 0 ? (
        <p className="flex items-center gap-inline-xs text-body-1 text-success-fg">
          <Icon icon={CheckmarkCircle} size="sm" /> {t(($) => $.response.matches)}
        </p>
      ) : (
        <ul className="flex flex-col gap-stack-xs" data-testid="mismatches">
          {check.mismatches.map((m, i) => (
            <li key={`${m.path}-${i}`} className="flex flex-col rounded-md border border-border-subtle p-inset-sm">
              <span className="flex items-center gap-inline-xs font-mono text-body-1-strong">
                <Icon icon={Warning} size="sm" className="text-warning-fg" /> {m.path || "$"}
              </span>
              <span className="text-body-1">{m.message}</span>
            </li>
          ))}
          {check.more ? <li className="text-caption-1 text-fg-muted">{t(($) => $.response.moreDifferences)}</li> : null}
        </ul>
      )}
      {out.rules.length > 0 ? (
        <>
          <span className="pt-stack-sm text-body-1-strong">{t(($) => $.response.rules)}</span>
          <ul className="flex flex-col gap-stack-xs">
            {out.rules.map((r) => (
              <li key={`${r.on}-${r.folder ?? ""}-${r.index}`} className="flex items-center gap-inline-xs font-mono text-caption-1">
                {r.passed === false || r.error ? <Icon icon={Warning} size="sm" className="text-danger-fg" /> : <Icon icon={CheckmarkCircle} size="sm" className="text-success-fg" />}
                {r.variable ? `${r.variable} = ${r.actual}` : r.actual}
                {r.error ? ` · ${r.error}` : ""}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}
