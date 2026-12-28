// Settings → Vaults (DOC-40 §5, §9; mockup api-auth k-list, k-none): the vaults of the server's
// configuration by name, each with my login: set, replaced or removed, never shown.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { VaultLogin } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { CheckmarkCircle, Key, MoreHorizontal } from "@/lib/icons";
import { VaultLoginDialog } from "@/tools/api/VaultDialogs";
import type { MightyClient } from "./client";
import { describeError } from "./messages";
import { EmptyPart, ErrorState, LoadingRows } from "./states";
import type { DescribedError } from "@/tools/types";

export function VaultsSettings({ client }: { client: MightyClient }) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const [names, setNames] = useState<string[] | null>(null);
  const [logins, setLogins] = useState<VaultLogin[]>([]);
  const [error, setError] = useState<DescribedError | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [setting, setSetting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    setError(null);
    Promise.all([client.vaults.list({}), client.vaults.login.status({})]).then(
      ([list, status]) => !gone && (setNames(list.names), setLogins(status.logins)),
      (e: unknown) => !gone && setError(describeError(e)),
    );
    return () => {
      gone = true;
    };
  }, [client, round]);
  const remove = async () => {
    const vault = removing!;
    setBusy(true);
    setFailed(null);
    try {
      await client.vaults.login.remove({ vault });
      setLogins((now) => now.filter((l) => l.vault !== vault));
    } catch (e) {
      setFailed(describeError(e).title);
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  };
  if (error) return <ErrorState error={error} onRetry={() => setRound(round + 1)} />;
  if (names === null) return <LoadingRows label={t(($) => $.vaults.loading)} />;
  if (names.length === 0)
    return (
      <EmptyPart icon={Key} title={t(($) => $.vaults.none)}>
        <span className="text-body-1 text-fg-muted">{t(($) => $.vaults.noneLine)}</span>
      </EmptyPart>
    );
  return (
    <div className="flex flex-col gap-stack-md">
      <p className="text-body-1 text-fg-muted">{t(($) => $.vaults.line)}</p>
      {failed ? (
        <Alert intent="danger">
          <AlertTitle>{t(($) => $.vaults.notRemoved)}</AlertTitle>
          <AlertDescription>{failed}</AlertDescription>
        </Alert>
      ) : null}
      <Table aria-label={t(($) => $.vaults.title)} tableClassName="table-fixed" resizable={false}>
        <colgroup>
          <col />
          <col className="w-1/3" />
          <col className="w-1/3" />
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>{t(($) => $.vaults.vault)}</TableHead>
            <TableHead>{t(($) => $.vaults.myLogin)}</TableHead>
            <TableHead>
              <span className="sr-only">{t(($) => $.vars.actions)}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {names.map((name) => {
            const login = logins.find((l) => l.vault === name);
            const kind = login?.kind === "appRole" ? t(($) => $.vaults.appRole) : t(($) => $.vaults.token);
            return (
              <TableRow key={name} data-vault={name}>
                <TableCell className="text-body-1-strong" title={name}>
                  {name}
                </TableCell>
                <TableCell>
                  {login ? (
                    <span className="flex min-w-0 items-center gap-inline-xs">
                      <Icon icon={CheckmarkCircle} tone="success" size="sm" />
                      <span className="truncate">{t(($) => $.vaults.setOn, { kind, date: fmt.date(new Date(login.setAt)) })}</span>
                    </span>
                  ) : (
                    <span className="text-fg-muted">{t(($) => $.vaults.notSet)}</span>
                  )}
                </TableCell>
                <TableCell align="end">
                  <span className="inline-flex items-center gap-inline-xs">
                    <Button size="small" appearance="secondary" onClick={() => setSetting(name)}>
                      {login ? t(($) => $.auth.replace) : t(($) => $.vaults.setLogin)}
                    </Button>
                    {login ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.vars.actionsOf, { name })} />}>
                          <Icon icon={MoreHorizontal} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem danger onClick={() => setRemoving(name)}>
                            {t(($) => $.vaults.removeLogin)}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {setting ? <VaultLoginDialog client={client} vault={setting} onClose={() => setSetting(null)} onSaved={(saved) => setLogins((now) => [...now.filter((l) => l.vault !== saved.vault), saved])} /> : null}
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && !busy && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vaults.removeTitle, { vault: removing ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.vaults.removeLine)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" loading={busy} onClick={() => void remove()}>
              {t(($) => $.auth.remove)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
