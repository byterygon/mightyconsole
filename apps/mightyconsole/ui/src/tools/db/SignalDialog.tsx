// Cancel query and Terminate session (DOC-33 §5.4, TSK-77; mockup databases-v02, 13-perf.js): the ⋯
// menu of a session, and the AlertDialog that names it and asks for its PID. The call carries the
// session's and the query's start as the list showed them, so the server signals that one or none;
// its answer is shown here, PostgreSQL's refusal in PostgreSQL's words.
import { isRpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { placeOfProfile, type Refusal } from "@/app/access";
import { AccessNotice, deniedItem, useAccess, useGateFor, useRefusals } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { approvalIdOf, namedByDialog } from "@/app/confirmations";
import { describeError } from "@/app/messages";
import { nameOf } from "@/app/session";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Code } from "@/components/ui/code";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { DbPerfSession, ToolError } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { DismissCircle, Eye, History, MoreHorizontal, Stop } from "@/lib/icons";
import type { TabProps } from "../types";

export interface SignalTarget {
  client: MightyClient;
  connId: string;
  profile: TabProps["profile"];
}

/** What was chosen, with the session as the list showed it then. */
export interface Signal {
  kind: "cancel" | "terminate";
  session: DbPerfSession;
}

/** SQLSTATE `insufficient_privilege`. */
const NOT_PERMITTED = "42501";

export function SessionMenu({ session: s, target, onOpen, onSignal }: { session: DbPerfSession; target: SignalTarget; onOpen(s: DbPerfSession): void; onSignal(signal: Signal): void }) {
  const { t } = useTranslation("db");
  const cancelGate = useGateFor("db.perf.cancelBackend", t(($) => $.signal.cancelling), target.profile);
  const terminateGate = useGateFor("db.perf.terminateBackend", t(($) => $.signal.terminating), target.profile);
  const off = s.startedUs === undefined ? t(($) => $.signal.cannotCheck) : s.kind !== "client backend" ? t(($) => $.signal.notClient) : null;
  const noQuery = off ?? (s.state !== "active" || s.queryStartedUs === undefined ? t(($) => $.signal.noQuery) : null);
  const item = (gate: Refusal | null, why: string | null) => (gate !== null ? deniedItem(gate) : why !== null ? { disabled: true, title: why } : {});
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.signal.about, { pid: s.pid })} />}>
        <Icon icon={MoreHorizontal} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onOpen(s)}>
          <Icon icon={Eye} /> {t(($) => $.signal.showDetails)}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem {...item(cancelGate, noQuery)} onClick={() => onSignal({ kind: "cancel", session: s })}>
          <Icon icon={Stop} /> {t(($) => $.signal.cancelItem)}
        </DropdownMenuItem>
        <DropdownMenuItem danger {...item(terminateGate, off)} onClick={() => onSignal({ kind: "terminate", session: s })}>
          <Icon icon={DismissCircle} /> {t(($) => $.signal.terminateItem)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Codes that, without a tool's own details, do not say whether the call got to PostgreSQL. */
const UNANSWERED = ["Unavailable", "DeadlineExceeded", "Internal", "Cancelled"];

/** Why nothing (or perhaps nothing) was signalled. */
type Failure = { refusal: Refusal } | { title: string; words?: string; detail?: string };

export function SignalDialog({ signal: { kind, session: s }, target: { client, connId, profile }, user, onClose, onSettled }: { signal: Signal; target: SignalTarget; user: string; onClose(): void; onSettled(): void }) {
  const { t } = useTranslation("db");
  const { t: common } = useTranslation("common");
  const f = useFormat();
  const toast = useToast();
  const { me } = useAccess();
  const refusalOf = useRefusals();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const pid = String(s.pid);
  const cancel = kind === "cancel";
  const started = s.queryStartedUs === undefined ? null : new Date(s.queryStartedUs / 1000);

  const failureOf = (error: unknown): Failure => {
    const refusal = refusalOf(error, cancel ? t(($) => $.signal.cancelling) : t(($) => $.signal.terminating), { place: placeOfProfile(profile), profile: profile.name });
    if (refusal) return { refusal };
    const e = describeError(error);
    if (e.remoteCode === NOT_PERMITTED) return { title: t(($) => $.signal.refused), words: e.title, detail: t(($) => $.signal.refusedWhy, { user }) };
    if (e.kind === "NotFound" && e.resource === "session") return { title: t(($) => $.signal.gone), detail: t(($) => $.signal.goneDetail, { pid }) };
    if (e.kind === "Conflict") return { title: t(($) => $.signal.changed), detail: t(($) => $.signal.changedDetail, { pid }) };
    // Lost before the signal, the server lets it be tried again; lost after it, or on the way to the server, nobody knows.
    if (e.kind === "Connect" && isRpcError(error) && (error.details as Partial<ToolError>).retryable) return { title: t(($) => $.signal.failed), words: e.title, detail: t(($) => $.signal.notSent) };
    if (e.kind === "Connect" || (!e.kind && UNANSWERED.includes(e.code ?? ""))) return { title: t(($) => $.signal.noAnswer), words: e.title, detail: t(($) => $.signal.noAnswerDetail, { pid }) };
    return { title: t(($) => $.signal.failed), words: e.title };
  };
  const send = async () => {
    if (typed !== pid || busy || failure !== null || s.startedUs === undefined) return;
    const input = { connId, pid: s.pid, startedUs: s.startedUs };
    setBusy(true);
    try {
      // The PID was typed here, so the server's challenge for it is answered without asking again.
      if (!cancel) await namedByDialog("db.perf.terminateBackend", pid, () => client.db.perf.terminateBackend(input));
      else if (s.queryStartedUs !== undefined) {
        const query = { ...input, queryStartedUs: s.queryStartedUs };
        await namedByDialog("db.perf.cancelBackend", pid, () => client.db.perf.cancelBackend(query));
      }
      toast.add({ title: cancel ? t(($) => $.signal.cancelSent, { pid }) : t(($) => $.signal.terminateSent, { pid }), type: "success" });
      onClose();
      onSettled();
    } catch (error) {
      setBusy(false);
      // The person closed the server's own question: nothing was sent.
      if (isRpcError(error) && approvalIdOf(error) !== null) return;
      setFailure(failureOf(error));
      onSettled();
    }
  };

  const facts: [string, string, boolean?][] = [
    [t(($) => $.confirm.profile), profile.name],
    ["PID", pid, true],
    [t(($) => $.perf.user), s.user ?? "—", true],
    [t(($) => $.perf.application), s.application || "—"],
    [t(($) => $.signal.queryStart), started ? t(($) => $.signal.started, { time: f.dateTime(started), ago: f.relative(started) }) : "—"],
  ];
  return (
    <AlertDialog size="lg" open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent data-testid="db-signal">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{cancel ? t(($) => $.signal.cancelTitle, { pid }) : t(($) => $.signal.terminateTitle, { pid })}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogBody className="flex flex-col gap-stack-md">
            <DescriptionList>
              {facts.map(([term, value, mono]) => (
                <DescriptionListItem key={term}>
                  <DescriptionListTerm>{term}</DescriptionListTerm>
                  <DescriptionListDetails className={mono ? "font-mono wrap-anywhere" : "wrap-anywhere"}>{value}</DescriptionListDetails>
                </DescriptionListItem>
              ))}
            </DescriptionList>
            {s.query !== undefined ? <CodeBlock code={s.query} language="sql" appearance="inset" wrap aria-label={t(($) => $.perf.query)} className="max-h-panel-xs" /> : null}
            <div className="flex flex-col gap-stack-xs">
              <span className="text-body-1-strong">{t(($) => $.confirm.whatHappens)}</span>
              <span>{cancel ? t(($) => $.signal.cancelWhat) : t(($) => $.signal.terminateWhat)}</span>
            </div>
            {failure === null ? (
              <Field>
                <FieldLabel>
                  <span>
                    <Trans t={t} i18nKey={($) => $.signal.type} values={{ pid }} components={{ code: <Code /> }} />
                  </span>
                </FieldLabel>
                <Input value={typed} onValueChange={setTyped} className="font-mono" inputMode="numeric" autoComplete="off" spellCheck={false} aria-label={t(($) => $.signal.field)} autoFocus />
                <FieldDescription>{t(($) => $.signal.hint)}</FieldDescription>
              </Field>
            ) : "refusal" in failure ? (
              <AccessNotice refusal={failure.refusal} />
            ) : (
              <Alert intent="danger" role="alert">
                <AlertTitle>{failure.title}</AlertTitle>
                <AlertDescription>
                  <span className="flex flex-col gap-stack-xs">
                    {failure.words ? (
                      <span lang="en" className="font-mono wrap-anywhere">
                        {failure.words}
                      </span>
                    ) : null}
                    {failure.detail ? <span>{failure.detail}</span> : null}
                  </span>
                </AlertDescription>
              </Alert>
            )}
          </AlertDialogBody>
          <AlertDialogFooter>
            {me ? (
              <Tooltip>
                <TooltipTrigger render={<span className="me-auto flex items-center gap-inline-xs text-caption-1 text-fg-muted" />}>
                  <Icon icon={History} size="xs" /> {t(($) => $.confirm.recordedAs, { name: nameOf(me) })}
                </TooltipTrigger>
                <TooltipContent>{t(($) => $.signal.recordedHint)}</TooltipContent>
              </Tooltip>
            ) : null}
            <AlertDialogCancel>{failure === null ? t(($) => $.signal.keep) : common(($) => $.action.close)}</AlertDialogCancel>
            {failure === null ? (
              <AlertDialogAction type="submit" appearance="danger" disabled={typed !== pid} loading={busy}>
                {cancel ? t(($) => $.signal.cancel) : t(($) => $.signal.terminate)}
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
