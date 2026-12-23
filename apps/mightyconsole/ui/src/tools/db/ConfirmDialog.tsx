// The Destructive confirmation (DOC-25 §3.3.6; DOC-33 §5.2, OQ 1 and 21; mockup r-confirm,
// r-confirm-long): DBee's AlertDialog as the answer to the server's challenge. The server refused
// `db.query.destroy` with `ApprovalRequired`; the dialog says where it runs and what, the person
// types the connection's whole name, and `app.confirmations.confirm` sends what they typed (the
// server compares it with the phrase). A lapsed challenge asks again; wrong answers pause.
import { isRpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Code } from "@/components/ui/code";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { MightyClient } from "@/app/client";
import { History } from "@/lib/icons";

export interface Confirming {
  approvalId: string;
  sql: string;
  statementKind: string;
  /** The challenge is for a plan: nothing will run. */
  explain?: boolean;
}

export interface ConfirmDialogProps {
  confirming: Confirming | null;
  client: MightyClient;
  /** The connection (profile) name: the phrase. The server's phrase is the call's `connectionName`, which QueryTab sends as this same name; the server checks the typed text against its own copy. */
  name: string;
  /** `host:port · database` and the user, for the facts. */
  server: string;
  user: string;
  /** Who is signed in, for "Recorded as". */
  as: string | null;
  /** What the person typed, kept across "Ask again". */
  typed: string;
  onTyped(typed: string): void;
  /** Confirmed: run it. */
  onConfirmed(): void;
  /** Lapsed: send the call again for a new challenge. */
  onAgain(): void;
  onCancel(): void;
}

/** "Run DROP TABLE on orders-…-cluster-a?": a long name cut in the middle in the title (§4.8); the facts and the phrase keep it whole. */
const shortName = (name: string) => (name.length > 40 ? `${name.slice(0, 18)}…${name.slice(-12)}` : name);

export function ConfirmDialog({ confirming, client, name, server, user, as, typed, onTyped, onConfirmed, onAgain, onCancel }: ConfirmDialogProps) {
  const { t } = useTranslation("db");
  const { t: ts } = useTranslation("shell");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lapsed, setLapsed] = useState(false);
  const kind = confirming?.statementKind ?? "";
  const explain = confirming?.explain === true;
  const what = explain ? t(($) => $.confirm.explainWhat, { kind }) : /^DELETE\b/i.test(kind) ? t(($) => $.confirm.whatDelete) : /^UPDATE\b/i.test(kind) ? t(($) => $.confirm.whatUpdate) : /^(DROP|TRUNCATE)\b/i.test(kind) ? t(($) => $.confirm.whatDrop, { kind }) : t(($) => $.confirm.whatOther, { kind });
  const close = () => {
    setError(null);
    setLapsed(false);
  };
  const confirm = async () => {
    if (!confirming) return;
    setBusy(true);
    setError(null);
    try {
      await client.app.confirmations.confirm({ approvalId: confirming.approvalId, typed });
      close();
      onConfirmed();
    } catch (e) {
      if (isRpcError(e) && /expired/i.test(e.message)) setLapsed(true);
      else if (isRpcError(e) && e.code === "ResourceExhausted") setError(ts(($) => $.confirm.paused));
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog
      size="lg"
      open={confirming !== null}
      onOpenChange={(open) => {
        if (!open) {
          close();
          onCancel();
        }
      }}
    >
      <AlertDialogContent data-testid="db-confirm">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle title={explain ? t(($) => $.confirm.explainTitle, { kind, name }) : t(($) => $.confirm.title, { kind, name })}>
              {explain ? t(($) => $.confirm.explainTitle, { kind, name: shortName(name) }) : t(($) => $.confirm.title, { kind, name: shortName(name) })}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogBody className="flex flex-col gap-stack-md">
            <DescriptionList>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.confirm.tool)}</DescriptionListTerm>
                <DescriptionListDetails>{t(($) => $.tool.label)}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.confirm.profile)}</DescriptionListTerm>
                <DescriptionListDetails className="wrap-anywhere">
                  <b>{name}</b>
                </DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.confirm.server)}</DescriptionListTerm>
                <DescriptionListDetails className="font-mono wrap-anywhere">{server}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.confirm.user)}</DescriptionListTerm>
                <DescriptionListDetails className="font-mono">{user}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.confirm.risk)}</DescriptionListTerm>
                <DescriptionListDetails>
                  <Badge variant="danger" appearance="tint">
                    {t(($) => $.risk.destructive)}
                  </Badge>{" "}
                  <span className="font-mono">{kind}</span>
                </DescriptionListDetails>
              </DescriptionListItem>
            </DescriptionList>
            <CodeBlock code={confirming?.sql ?? ""} language="sql" appearance="inset" wrap aria-label={t(($) => $.confirm.statement)} className="max-h-panel-xs" />
            <div className="flex flex-col gap-stack-xs">
              <span className="text-body-1-strong">{t(($) => $.confirm.whatHappens)}</span>
              <span>{what}</span>
            </div>
            <Field invalid={lapsed || error !== null}>
              <FieldLabel>
                {/* One flowing line: the label is a flex row, which would make each word of a long name its own column. */}
                <span className="min-w-0 wrap-anywhere">
                  <Trans t={t} i18nKey={($) => $.confirm.type} values={{ name }} components={{ code: <Code /> }} />
                </span>
              </FieldLabel>
              <Input value={typed} onValueChange={onTyped} className="font-mono" autoComplete="off" spellCheck={false} aria-label={t(($) => $.confirm.field)} disabled={lapsed} autoFocus />
              {lapsed ? (
                <FieldError match role="alert">
                  {ts(($) => $.confirm.expiredDetail)}
                </FieldError>
              ) : error ? (
                <FieldError match role="alert">
                  {error}
                </FieldError>
              ) : (
                <FieldDescription>{t(($) => $.confirm.exactly)}</FieldDescription>
              )}
            </Field>
          </AlertDialogBody>
          <AlertDialogFooter>
            {as ? (
              <Tooltip>
                <TooltipTrigger render={<span className="me-auto flex items-center gap-inline-xs text-caption-1 text-fg-muted" />}>
                  <Icon icon={History} size="xs" /> {t(($) => $.confirm.recordedAs, { name: as })}
                </TooltipTrigger>
                <TooltipContent>{explain ? t(($) => $.confirm.explainRecordedHint) : t(($) => $.confirm.recordedHint)}</TooltipContent>
              </Tooltip>
            ) : null}
            <AlertDialogCancel>{ts(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            {lapsed ? (
              <AlertDialogAction
                type="button"
                onClick={() => {
                  close();
                  onAgain();
                }}
              >
                {ts(($) => $.confirm.askAgain)}
              </AlertDialogAction>
            ) : (
              <AlertDialogAction type="submit" appearance="danger" disabled={typed !== name} loading={busy}>
                {explain ? t(($) => $.confirm.explainButton, { kind }) : t(($) => $.confirm.button, { kind })}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
