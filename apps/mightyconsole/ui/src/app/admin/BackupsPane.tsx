// Backups (DOC-25 §3.4.6, DOC-31 question 3, TSK-294): an administrator who holds
// `admin.secrets.manage` takes the online backup (`admin.backup.snapshot`) and sees the newest one
// still in the data directory (`admin.secrets.status`'s `lastBackup`). A failure (a full disk)
// stays in place, and the last backup shown stays the one before it. The last backup refreshes on
// its own (a backup taken elsewhere, by another administrator or the CLI), Off by default.
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { RelativeTime } from "@/components/ui/relative-time";
import { useFormat } from "@/i18n/format";
import { DatabaseMultiple } from "@/lib/icons";
import { AutoRefreshControl, useAutoRefresh } from "../auto-refresh";
import type { MightyClient } from "../client";
import { describeError } from "../messages";
import { EmptyPart, LoadingRows } from "../states";
import { Failure, useLoad } from "./parts";

export function BackupsPane({ client }: { client: MightyClient }) {
  const { t } = useTranslation("admin");
  const format = useFormat();
  const status = useLoad(() => client.admin.secrets.status({}), [client]);
  // The panel is mounted only while its tab is shown, so it is always active.
  const auto = useAutoRefresh({ kind: "admin.backups", defaultMs: 0, active: true, enabled: status.data !== null, data: status.data, run: status.refresh, note: describeError });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const backUp = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await client.admin.backup.snapshot({});
      status.reload();
    } catch (error) {
      setFailed(error);
    } finally {
      setBusy(false);
    }
  };
  const last = status.data?.lastBackup ?? null;
  const slash = last ? last.file.lastIndexOf("/") : -1;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-lg overflow-auto" data-testid="admin-backups">
      <div className="flex flex-wrap items-center gap-inline-md">
        <p className="min-w-0 flex-1 text-caption-1 text-fg-muted">{t(($) => $.backups.lead)}</p>
        <AutoRefreshControl auto={auto} />
        {/* busy: two presses in one second would write the same name. */}
        <Button appearance="primary" loading={busy} disabled={busy} onClick={() => void backUp()}>
          {t(($) => $.backups.backUp)}
        </Button>
      </div>
      {failed ? <Failure error={failed} onRetry={() => void backUp()} /> : null}
      <section aria-labelledby="backups-last" className="flex flex-col gap-stack-sm">
        <h3 id="backups-last" className="text-body-1-strong">
          {t(($) => $.backups.last)}
        </h3>
        {status.error ? (
          <Failure error={status.error} onRetry={status.reload} />
        ) : !status.data ? (
          <LoadingRows label={t(($) => $.backups.last)} />
        ) : last ? (
          <DescriptionList data-testid="backups-last">
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.backups.file)}</DescriptionListTerm>
              <DescriptionListDetails className="font-mono">{last.file.slice(slash + 1)}</DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.backups.place)}</DescriptionListTerm>
              <DescriptionListDetails>
                <Trans t={t} i18nKey={($) => $.backups.placeValue} values={{ dir: last.file.slice(0, slash + 1) }} components={{ code: <Code /> }} />
              </DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.backups.size)}</DescriptionListTerm>
              <DescriptionListDetails>{format.bytes(last.bytes)}</DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.backups.taken)}</DescriptionListTerm>
              <DescriptionListDetails>
                <RelativeTime date={last.takenMs} />
              </DescriptionListDetails>
            </DescriptionListItem>
          </DescriptionList>
        ) : (
          <EmptyPart icon={DatabaseMultiple} title={t(($) => $.backups.none)} />
        )}
      </section>
      <section aria-labelledby="backups-what" className="flex flex-col gap-stack-sm">
        <h3 id="backups-what" className="text-body-1-strong">
          {t(($) => $.backups.what)}
        </h3>
        <DescriptionList>
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.backups.holds)}</DescriptionListTerm>
            <DescriptionListDetails>{t(($) => $.backups.holdsValue)}</DescriptionListDetails>
          </DescriptionListItem>
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.backups.removal)}</DescriptionListTerm>
            <DescriptionListDetails>{t(($) => $.backups.removalValue)}</DescriptionListDetails>
          </DescriptionListItem>
        </DescriptionList>
        <Alert intent="warning" data-testid="backups-key">
          <AlertTitle>{t(($) => $.backups.keyTitle)}</AlertTitle>
          <AlertDescription>{t(($) => $.backups.keyText)}</AlertDescription>
        </Alert>
      </section>
    </div>
  );
}
