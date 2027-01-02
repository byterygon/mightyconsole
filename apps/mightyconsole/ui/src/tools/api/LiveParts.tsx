// What a request's page shows of an answer that goes on (DOC-41 §3, §4; mockup api-protocols l-*):
// how the connection stands, its messages, why it was refused, and the connections open in this
// window. The server keeps no list for the page: a connection belongs to the session that opened it
// (§10.1), so those of other windows are only counted.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { useActiveClock } from "@/app/while-active";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiSendOutput, LiveClosed } from "@/gen/api";
import type { Format } from "@/i18n/format";
import { useFormat } from "@/i18n/format";
import { Document, List } from "@/lib/icons";
import type { ValueQuery } from "@/messaging/query";
import type { TabProps } from "../types";
import { BodyView } from "./BodyView";
import { type Followed, type LiveFeed, lostAnswer, useLiveState, useLiveView, useOpenConnections, wholeSource } from "./live";
import { MessageList, endKind, useEndWords } from "./MessageList";

/** Tells the shell about the connection while the tab has one: the tab's dot, the question before it closes, Stop. */
export function Following({ live, useTabActions, onLive }: { live: Followed } & Pick<TabProps, "useTabActions" | "onLive">) {
  const over = useLiveState(live.feed) === "over";
  const words = useEndWords();
  useTabActions({ stop: live.disconnect });
  useEffect(() => {
    const { closed, failed, answer } = live.feed.get();
    onLive(over ? { status: "ended", reason: closed ? words(closed, answer) : (failed?.title ?? "") } : { status: "live" });
    return () => onLive(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the shell gives a new function each time
  }, [over]);
  return null;
}

/** How long, in its two largest units: "2 min 25 sec". */
function lasted(fmt: Format, ms: number): string {
  const unit = ms >= 86_400_000 ? 86_400_000 : ms >= 3_600_000 ? 3_600_000 : ms >= 60_000 ? 60_000 : 1000;
  const rest = ms % unit;
  const small = unit === 1000 ? 0 : rest - (rest % (unit === 86_400_000 ? 3_600_000 : unit / 60));
  return [Math.max(1000, ms - rest), small].filter((x) => x > 0).map(fmt.duration).join(" ");
}

/** How the connection stands, in place of the status, time and size of an answer. */
export function LiveFacts({ feed, active, failed }: { feed: LiveFeed; active: boolean; /** The answer has a status of failure: being open is no good news. */ failed: boolean }) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const view = useLiveView(feed, active);
  const now = useActiveClock(active, view.state !== "over");
  const words = useEndWords();
  const kind = view.failed ? "error" : view.closed ? endKind(view.closed, view.answer) : null;
  const word = {
    connecting: t(($) => $.live.state.connecting),
    open: t(($) => $.live.state.open),
    reconnecting: t(($) => $.live.state.reconnecting),
    over: kind === "error" ? t(($) => $.live.state.error) : kind === "cut" ? t(($) => $.live.state.cut) : t(($) => $.live.state.ended),
  }[view.state];
  const tone = view.state === "open" ? (failed ? "text-fg-muted" : "text-success-fg") : view.state === "reconnecting" ? "text-warning-fg" : kind === "error" || kind === "cut" ? "text-danger-fg" : "text-fg-muted";
  return (
    <>
      <span role="status">
        <span className={`text-body-1-strong ${tone}`} data-testid="live-state">
          {word}
        </span>
        {view.closed ? <span className="sr-only">. {words(view.closed, view.answer)}</span> : null}
      </span>
      <span className="text-body-1 text-fg-muted">{lasted(fmt, Math.max(0, (view.until ?? now) - view.since))}</span>
      <span className="text-body-1 text-fg-muted">{t(($) => $.live.count, { count: view.count, n: fmt.count(view.count) })}</span>
    </>
  );
}

/** The part of the response that an answer in one piece has its body in. */
export function LivePane({ out, live, toFile, active, client, connId, query, onOpenConnections }: {
  out: ApiSendOutput;
  /** None when it was refused. */
  live: Followed | undefined;
  toFile: boolean;
  active: boolean;
  client: MightyClient;
  connId: string;
  query: ValueQuery;
  onOpenConnections(): void;
}) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const offer = out.live!;
  const over = useLiveState(live?.feed) === "over";
  const [asText, setAsText] = useState(false);
  // An answer of lines that came to its end is a document again: whole, as it came.
  const text = useMemo(() => (over && offer.protocol === "ndjson" ? (live?.whole() ?? null) : null), [over, offer, live]);
  const source = useMemo(() => (asText && text !== null ? wholeSource(text, out) : null), [asText, text, out]);
  const full = offer.full;
  if (!live)
    return (
      <Alert intent="danger" data-testid="live-refused">
        <AlertTitle>{t(($) => $.live.refusedTitle)}</AlertTitle>
        <AlertDescription>{full ? (full.mine ? t(($) => $.live.fullMine, { count: full.most, n: fmt.count(full.most) }) : t(($) => $.live.fullServer, { count: full.most, n: fmt.count(full.most) })) : offer.refused}</AlertDescription>
        {full?.mine ? (
          <AlertActions>
            <Button size="small" appearance="secondary" onClick={onOpenConnections}>
              {t(($) => $.live.showOpen)}
            </Button>
          </AlertActions>
        ) : null}
      </Alert>
    );
  return (
    <>
      {offer.notRun ? (
        <Alert intent="info" className="shrink-0" data-testid="not-run">
          <AlertTitle>{t(($) => $.live.scriptsTitle)}</AlertTitle>
          <AlertDescription>{offer.protocol === "websocket" ? t(($) => $.websocket.notRun) : t(($) => $.live.scriptsLine)}</AlertDescription>
        </Alert>
      ) : null}
      {toFile && !over ? <p className="shrink-0 text-caption-1 text-fg-muted">{t(($) => $.live.toFile)}</p> : null}
      {source ? (
        <>
          <Button size="small" appearance="subtle" className="shrink-0 self-start" onClick={() => setAsText(false)}>
            <Icon icon={List} /> {t(($) => $.live.asList)}
          </Button>
          <BodyView out={source} client={client} connId={connId} query={query} />
        </>
      ) : (
        <MessageList
          feed={live.feed}
          client={client}
          connId={connId}
          query={query}
          from={out}
          sends={offer.takesMessages}
          active={active}
          actions={
            text === null ? null : (
              <IconButton size="small" appearance="subtle" aria-label={t(($) => $.live.asText)} title={t(($) => $.live.asText)} onClick={() => setAsText(true)}>
                <Icon icon={Document} />
              </IconButton>
            )
          }
        />
      )}
    </>
  );
}

/** How a connection of history went: "The API ended the connection · 10 messages". */
export function useWent() {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const words = useEndWords();
  /** `status` tells a WebSocket by its 101. */
  return (live: LiveClosed, status: number) => {
    const count = live.messagesIn + live.messagesOut;
    return `${words(live, lostAnswer(live, status === 101))} · ${t(($) => $.live.count, { count, n: fmt.count(count) })}`;
  };
}

/** The connections open in this window, each with a way to end it; `elsewhere` is how many more there were when a send was refused for their number. */
export function OpenConnections({ elsewhere = 0, onClose }: { elsewhere?: number | undefined; onClose(): void }) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const open = useOpenConnections();
  const now = useActiveClock(true, open.length > 0);
  return (
    <Dialog open size="lg" onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.live.openTitle)}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {open.length === 0 ? (
            <p className="text-body-1 text-fg-muted">{t(($) => $.live.openNone)}</p>
          ) : (
            <Table aria-label={t(($) => $.live.openTitle)} tableClassName="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-1/3">{t(($) => $.history.request)}</TableHead>
                  <TableHead>{t(($) => $.history.environment)}</TableHead>
                  <TableHead>{t(($) => $.live.openFor)}</TableHead>
                  <TableHead className="w-1/4">
                    <span className="sr-only">{t(($) => $.history.actions)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {open.map((o) => (
                  <TableRow key={o.liveId}>
                    <TableCell className="truncate" title={o.name}>
                      {o.name}
                    </TableCell>
                    <TableCell className="truncate" title={o.environment}>
                      {o.environment}
                    </TableCell>
                    <TableCell wrap>{lasted(fmt, Math.max(0, now - o.feed.get().since))}</TableCell>
                    <TableCell className="text-end">
                      <Button size="small" appearance="secondary" aria-label={t(($) => $.live.disconnectOf, { name: o.name })} onClick={o.disconnect}>
                        {t(($) => $.live.disconnect)}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {elsewhere > 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.live.elsewhere, { count: elsewhere, n: fmt.count(elsewhere) })}</p> : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button appearance="secondary" />}>{t(($) => $.live.close)}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
