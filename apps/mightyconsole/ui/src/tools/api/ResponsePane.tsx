// The response of a send (DOC-30 §3.8.5, §3.16; mockup s-*, e-*): its status, time and size beside its
// parts; which environment and credential the server used on Timeline, the scripts' tests, the rules and the spec check on Tests, what the scripts logged on Console; the body (BodyView), headers,
// the cookies it set and the jar (values shown to their person, OQ 78), the timeline and this
// request's history. A send that failed keeps the request in view. A kept response has only its body and headers.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { bindingOf } from "@/app/shortcuts";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiHistoryDetail, ApiScriptFailure, ApiScriptRef, ApiSendOutput } from "@/gen/api";
import { ArrowRight, Delete, MoreHorizontal, PanelBottom, PlugDisconnected, Send, SplitVertical } from "@/lib/icons";
import type { MightyClient } from "@/app/client";
import type { ValueQuery } from "@/messaging/query";
import type { DescribedError } from "../types";
import { BodyView } from "./BodyView";
import type { AnswerError } from "./graphql-operation";
import { ConsolePanel } from "./ConsolePanel";
import { CookieJar, CookieName } from "./CookieJar";
import type { Followed } from "./live";
import { LiveFacts, LivePane, useWent } from "./LiveParts";
import { scriptName } from "./scripts";
import { toneOf } from "./send";
import { type SentRules, TestsPanel, scriptRows, testsOf } from "./TestsPanel";

/** What the pane shows; `env` is the environment it went to, which stays when the active one changes. */
export type Shown = { kind: "none" } | { kind: "sending"; since: number; env: string } | { kind: "error"; error: DescribedError; env: string; /** A subscription whose WebSocket did not open. */ unopened?: boolean } | { kind: "done"; out: ApiSendOutput; rules: SentRules; /** The connection its answer goes on as. */ live?: Followed; toFile?: boolean; /** Refused for my number of connections: how many of them this window did not have. */ elsewhere?: number } | { kind: "kept"; detail: ApiHistoryDetail };

/** What a send in history kept, as the pane shows a response; `body` is null when none was kept. */
const keptOut = ({ entry, responseHeaders, bodyBase64 }: ApiHistoryDetail) => ({
  status: entry.status,
  reason: entry.reason,
  totalMs: entry.totalMs,
  headers: responseHeaders,
  bytes: entry.bytesIn,
  source: bodyBase64 === undefined ? null : { headers: responseHeaders, body: { base64: bodyBase64, bytes: entry.bytesIn, cut: false }, url: entry.url, environment: entry.environment },
});

const TONE_TEXT = { success: "text-success-fg", info: "text-info-fg", warning: "text-warning-fg", danger: "text-danger-fg" } as const;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return <span className="font-mono text-body-1 text-fg-muted">{((now - since) / 1000).toFixed(1)} s</span>;
}

/** A script that stopped: whose it is, where, and why; before the send, the request was not sent. */
function ScriptStopped({ failure, notSent, owner, onScript, onWithoutScripts }: { failure: ApiScriptFailure; notSent: boolean; owner: string | null; onScript(failure: ApiScriptFailure): void; onWithoutScripts?: (() => void) | undefined }) {
  const { t } = useTranslation("api");
  const { script, line: n, message } = failure;
  const name = scriptName(script, owner);
  const title = notSent
    ? n === undefined ? t(($) => $.scripts.notSent, { script: name }) : t(($) => $.scripts.notSentLine, { script: name, n })
    : n === undefined ? t(($) => $.scripts.stopped, { script: name }) : t(($) => $.scripts.stoppedLine, { script: name, n });
  return (
    <Alert intent="danger" data-testid="script-stopped">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="font-mono break-words">{message}</AlertDescription>
      <AlertActions>
        <Button size="small" appearance="secondary" onClick={() => onScript(failure)}>
          {owner !== null ? t(($) => $.scripts.open, { owner }) : n === undefined ? t(($) => $.scripts.goTo) : t(($) => $.scripts.goToLine, { n })}
        </Button>
        {notSent && owner === null && onWithoutScripts ? (
          <Button size="small" appearance="subtle" onClick={onWithoutScripts}>
            {t(($) => $.scripts.sendWithout)}
          </Button>
        ) : null}
      </AlertActions>
    </Alert>
  );
}

export function ResponsePane({ beside, onBeside, shown, envNameOf, client, connId, query, onCancel, onFollow, refusal, onClear, scriptOwner, onScript, onWithoutScripts, onAddTest, tab, active, onOpenConnections, onError, socket = false, mayOpen = true, history }: {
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
  /** A send that failed or was refused, with the way out of it. */
  refusal(error: DescribedError): ReactNode;
  onClear(): void;
  /** The folder or the API a script is on; null for the request itself. */
  scriptOwner(script: ApiScriptRef): string | null;
  /** Shows a script where it is written. */
  onScript(at: { script: ApiScriptRef; line?: number | undefined }): void;
  /** Opens the request's rules, or its script after the response. */
  onAddTest(what: "rules" | "after"): void;
  /** The workspace tab, whose lines the console shows first. */
  tab: string;
  /** The tab is shown. */
  active: boolean;
  onOpenConnections(): void;
  /** Of a GraphQL request: shows what an error of the answer is about in the query. */
  onError?: ((at: AnswerError) => void) | undefined;
  /** The request opens a WebSocket: it connects, and an answer in one piece is a refusal. */
  socket?: boolean;
  /** This person may open it. */
  mayOpen?: boolean;
  /** Sends the request with its scripts off; undefined while a folder or the API has some too. */
  onWithoutScripts?: (() => void) | undefined;
  /** The request's sends, on the History part. */
  history: ReactNode;
}) {
  const { t, i18n } = useTranslation("api");
  const size = (n: number) => new Intl.NumberFormat(i18n.language, { style: "unit", unit: n >= 1_048_576 ? "megabyte" : n >= 1024 ? "kilobyte" : "byte", unitDisplay: "narrow", maximumFractionDigits: 1 }).format(n >= 1_048_576 ? n / 1_048_576 : n >= 1024 ? n / 1024 : n);
  const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);

  const went = useWent();
  const [part, setPart] = useState("body");
  useEffect(() => {
    if (shown.kind === "sending") setPart("body");
  }, [shown.kind]);
  // One object per kept response: the body is read again only when it changes.
  const kept = useMemo(() => (shown.kind === "kept" ? keptOut(shown.detail) : null), [shown]);

  const place = beside ? t(($) => $.response.putBelow) : t(($) => $.response.putBeside);
  const toggle = (
    <IconButton size="small" appearance="subtle" className="shrink-0" aria-label={place} title={place} onClick={() => onBeside(!beside)}>
      <Icon icon={beside ? PanelBottom : SplitVertical} />
    </IconButton>
  );
  if (shown.kind === "sending")
    return (
      <div className="flex flex-col gap-stack-md p-inset-lg" role="status">
        <div className="flex items-center gap-inline-md">
          <span className="text-body-1-strong">{socket ? t(($) => $.websocket.connecting) : t(($) => $.response.sending)}</span>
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
  const scripts = shown.kind === "done" ? shown.out.scripts : undefined;
  const stopped = (scripts?.errors ?? []).map((failure, i) => <ScriptStopped key={i} failure={failure} notSent={scripts?.notSent === "scriptFailed"} owner={scriptOwner(failure.script)} onScript={onScript} onWithoutScripts={onWithoutScripts} />);
  const notKept = scripts?.notKept ? (
    <Alert intent="warning" data-testid="not-kept">
      <AlertTitle>{t(($) => $.scripts.notKept)}</AlertTitle>
      <AlertDescription>{scripts.notKept}</AlertDescription>
    </Alert>
  ) : null;
  const console = <ConsolePanel connId={connId} tab={tab} shown={shown.kind === "done" ? shown.out : null} owner={scriptOwner} onTimeline={() => setPart("timeline")} />;
  // Not sent by a script: the answer is empty, so nothing of it is shown.
  if (shown.kind === "none" || shown.kind === "error" || (shown.kind === "done" && scripts?.notSent))
    return (
      <Tabs value={part} onValueChange={(v) => setPart(String(v))} size="small" className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-inline-md px-inset-lg pt-stack-xs">
          <TabsList aria-label={t(($) => $.response.parts)} className="min-w-0 flex-1">
            <TabsTrigger value="body">{t(($) => $.response.region)}</TabsTrigger>
            <TabsTrigger value="console">{t(($) => $.console.title)}</TabsTrigger>
            <TabsTrigger value="history">{t(($) => $.history.tab)}</TabsTrigger>
          </TabsList>
          {shown.kind === "error" ? <span className="shrink-0 text-body-1-strong text-danger-fg">{shown.unopened ? t(($) => $.live.refusedTitle) : t(($) => $.response.notSent)}</span> : null}
          {shown.kind === "none" ? null : <span className="text-body-1 text-fg-muted">{envNameOf(shown.kind === "done" ? shown.out.environment : shown.env)}</span>}
          {toggle}
        </div>
        <TabsContent value="body" className="flex min-h-0 flex-1 flex-col overflow-auto">
          {shown.kind === "none" ? (
            <EmptyState className="flex-1">
              <EmptyStateIcon>
                <Icon icon={socket ? PlugDisconnected : Send} />
              </EmptyStateIcon>
              <EmptyStateTitle>{socket ? t(($) => $.websocket.idle) : t(($) => $.response.noneTitle)}</EmptyStateTitle>
              <EmptyStateDescription>{socket && !mayOpen ? null : socket ? t(($) => $.websocket.idleLine, { keys: bindingOf("primary") }) : t(($) => $.response.noneLine, { keys: bindingOf("primary") })}</EmptyStateDescription>
            </EmptyState>
          ) : shown.kind === "done" ? (
            <div className="flex flex-col gap-stack-md p-inset-lg" data-testid="not-sent">
              {stopped}
              {scripts?.notSent === "skipped" ? (
                <Alert intent="info">
                  <AlertTitle>{t(($) => $.scripts.skipped)}</AlertTitle>
                </Alert>
              ) : null}
              {notKept}
            </div>
          ) : (
            <div className="flex flex-col gap-stack-md p-inset-lg" data-testid="send-error">
              {refusal(shown.error)}
            </div>
          )}
        </TabsContent>
        <TabsContent value="console" className="flex min-h-0 flex-1 flex-col overflow-auto p-inset-lg">
          {console}
        </TabsContent>
        <TabsContent value="history" className="flex min-h-0 flex-1 flex-col gap-stack-sm overflow-auto p-inset-lg">
          {history}
        </TabsContent>
      </Tabs>
    );

  const out = shown.kind === "done" ? shown.out : null;
  // An answer that goes on: its messages in place of a body, and nothing was tested.
  const offer = out?.live;
  const live = shown.kind === "done" ? shown.live : undefined;
  const { status, reason, headers, totalMs, bytes } = kept ?? { ...out!, totalMs: out!.timeline.timings.totalMs, bytes: out!.body.bytes };
  const tone = toneOf(status);
  const tests = shown.kind === "kept" ? scriptRows(shown.detail.tests) : shown.kind === "done" ? testsOf(shown.out, shown.rules) : [];
  const passed = tests.filter((x) => x.outcome === "passed").length;
  const testNotes = !out
    ? []
    : [
        ...(!out.check ? [t(($) => $.response.notInSpec)] : out.check.unchecked !== undefined ? [`${t(($) => $.response.unchecked)}: ${out.check.unchecked}`] : out.check.more ? [t(($) => $.response.moreDifferences)] : []),
        ...(scripts?.testsCut ? [t(($) => $.tests.cut)] : []),
      ];
  const whose = out?.credential.whose === "mine" ? t(($) => $.response.credMine) : out?.credential.whose === "api" ? t(($) => $.response.credApi) : t(($) => $.response.credNone);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="response">
      <Tabs value={part} onValueChange={(v) => setPart(String(v))} size="small" className="flex min-h-0 flex-1 flex-col">
        {/* Beside the request the pane is narrow: the status takes a line of its own, above the tabs. */}
        <div className={`flex min-w-0 gap-inline-md px-inset-lg pt-stack-xs ${beside ? "flex-col-reverse" : "items-center"}`}>
          <TabsList aria-label={t(($) => $.response.parts)} className="min-w-0 flex-1">
            <TabsTrigger value="body">{offer ? t(($) => $.live.messages) : t(($) => $.response.body)}</TabsTrigger>
            <TabsTrigger value="headers" count={headers.length}>
              {t(($) => $.response.headers)}
            </TabsTrigger>
            {out ? (
            <TabsTrigger value="cookies" count={out.cookiesSet.length}>
              {t(($) => $.response.cookies)}
            </TabsTrigger>
            ) : null}
            {(out && !offer && !socket) || tests.length > 0 ? (
            <TabsTrigger value="tests">
              {t(($) => $.tests.title)}
              {tests.length > 0 ? (
                <span className={`ps-inline-xs text-caption-1 ${tests.some((x) => x.outcome === "failed") ? "text-warning-fg" : "text-fg-muted"}`} data-testid="tests-count">
                  {passed}/{tests.length}
                </span>
              ) : null}
            </TabsTrigger>
            ) : null}
            {out ? (
              <>
                <TabsTrigger value="console">{t(($) => $.console.title)}</TabsTrigger>
                <TabsTrigger value="timeline">{t(($) => $.response.timeline)}</TabsTrigger>
              </>
            ) : null}
            <TabsTrigger value="history">{t(($) => $.history.tab)}</TabsTrigger>
          </TabsList>
          <span className="flex min-w-0 shrink-0 items-center gap-inline-md whitespace-nowrap">
            {offer && tone === "success" ? null : (
            <span className={`max-w-panel-xs truncate text-body-1-strong ${TONE_TEXT[tone]}`} title={`${status} ${reason}`} data-testid="response-status">
              {status} {reason}
            </span>
            )}
            {offer ? (
              live ? <LiveFacts feed={live.feed} active={active} failed={tone !== "success"} /> : <span className="text-body-1-strong text-danger-fg">{t(($) => $.live.refusedTitle)}</span>
            ) : (
              <>
            <span className="font-mono text-body-1 text-fg-muted">{ms(totalMs)}</span>
            <span className="font-mono text-body-1 text-fg-muted">{size(bytes)}</span>
              </>
            )}
            <span className="ms-auto flex">
              <DropdownMenu>
                <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.response.more)} />}>
                  <Icon icon={MoreHorizontal} />
                </DropdownMenuTrigger>
                <DropdownMenuContent aria-label={t(($) => $.response.more)}>
                  <DropdownMenuItem onClick={() => setPart("history")}>{t(($) => $.response.compare)}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={onClear}>
                    <Icon icon={Delete} /> {t(($) => $.response.clear)}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {toggle}
            </span>
          </span>
        </div>
        <TabsContent value="body" keepMounted={live !== undefined} className={`flex min-h-0 flex-1 flex-col gap-stack-sm overflow-auto p-inset-lg data-hidden:hidden ${offer || socket || onError ? "py-stack-sm" : ""}`}>
          {kept && shown.kind === "kept" ? (
            <p className="text-caption-1 text-fg-muted" data-testid="kept-response">
              {t(($) => $.response.keptLine, { when: new Date(shown.detail.entry.at).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "medium" }) })}
            </p>
          ) : null}
          {stopped}
          {notKept}
          {out && socket && !offer ? (
            <Alert intent="danger" data-testid="handshake-refused">
              <AlertTitle>{t(($) => $.live.refusedTitle)}</AlertTitle>
              <AlertDescription className="wrap-anywhere">{t(($) => $.websocket.refusedLine, { host: URL.canParse(out.url) ? new URL(out.url).host : out.url, status: `${status} ${reason}`.trim() })}</AlertDescription>
            </Alert>
          ) : null}
          {out?.notRun ? (
            <Alert intent="info" data-testid="not-run">
              <AlertTitle>{t(($) => $.live.scriptsTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.websocket.notRun)}</AlertDescription>
            </Alert>
          ) : null}
          {out?.redirect ? (
            <Alert intent="info" data-testid="redirect">
              <AlertTitle>{t(($) => $.response.redirectTitle)}</AlertTitle>
              <AlertDescription>
                <span className="font-mono">{out.redirect.location}</span>
                {socket ? null : <br />}
                {socket ? null : out.redirect.follow ? t(($) => $.response.redirectLine) : t(($) => $.response.redirectOther)}
              </AlertDescription>
              {out.redirect.follow && !socket ? (
                <div className="pt-stack-sm">
                  <Button size="small" appearance="secondary" onClick={() => onFollow(out.redirect!.follow!)}>
                    <Icon icon={ArrowRight} /> {t(($) => $.response.follow)}
                  </Button>
                </div>
              ) : null}
            </Alert>
          ) : null}
          {out?.body.cut ? (
            <Alert intent="warning">
              <AlertTitle>{t(($) => $.response.cutTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.response.cutLine)}</AlertDescription>
            </Alert>
          ) : null}
          {out && offer ? (
            <LivePane key={offer.liveId} out={out} live={live} toFile={shown.kind === "done" && shown.toFile === true} active={active && part === "body"} client={client} connId={connId} query={query} onOpenConnections={onOpenConnections} />
          ) : out || kept?.source ? (
            <BodyView out={out ?? kept!.source!} client={client} connId={connId} query={query} onError={onError} />
          ) : (
            <p className="text-body-1 text-fg-muted">{shown.kind === "kept" && shown.detail.entry.live ? `${went(shown.detail.entry.live, shown.detail.entry.status)}. ${t(($) => $.live.notKept)}` : shown.kind === "kept" && shown.detail.entry.hasResponse ? t(($) => $.response.bodyTooLarge) : t(($) => $.response.notKept)}</p>
          )}
          {shown.kind === "kept" && shown.detail.entry.status === 101 && shown.detail.entry.live?.ended === "lost" && shown.detail.entry.live.why ? <p className="text-caption-1 wrap-anywhere text-fg-muted">{shown.detail.entry.live.why}</p> : null}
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
              {headers.map((h, i) => (
                <TableRow key={`${h.name}-${i}`}>
                  <TableCell className="font-mono">{h.name}</TableCell>
                  <TableCell className="font-mono break-all whitespace-normal">{h.value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TabsContent>
        {out ? (
          <>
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
          </>
        ) : null}
        <TabsContent value="tests" className="flex min-h-0 flex-1 flex-col gap-stack-sm overflow-auto p-inset-lg">
          <TestsPanel rows={tests} notes={testNotes} owner={scriptOwner} onScript={onScript} onAdd={onAddTest} />
        </TabsContent>
        <TabsContent value="console" className="flex min-h-0 flex-1 flex-col overflow-auto p-inset-lg">
          {console}
        </TabsContent>
        <TabsContent value="history" className="flex min-h-0 flex-1 flex-col gap-stack-sm overflow-auto p-inset-lg">
          {history}
        </TabsContent>
      </Tabs>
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
