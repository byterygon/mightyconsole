// "My access" (TSK-135 §3, the link every refusal carries): the roles in force on this session and
// how each reached the person, and the permissions those roles grant with where each holds. It
// reads `app.me`; nothing here changes anything, and the server decides every call.
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Me } from "@/gen/api";
import { scopeText, viaText } from "./session";
import { InfoHint } from "@/components/ui/info-hint";
import { useTranslation } from "react-i18next";

/** "everywhere", "nowhere", or the entries it holds in. */
function whereText(grant: Me["permissions"][number]): string {
  return scopeText(grant.everywhere ? null : grant.scope);
}

export function MyAccessDialog({ open, onOpenChange, me }: { open: boolean; onOpenChange(open: boolean): void; me: Me }) {
  const { t } = useTranslation("shell");
  // Permission ids: code-point order, the same in every language (DOC-26 §3.5).
  const permissions = [...me.permissions].sort((a, b) => (a.perm < b.perm ? -1 : a.perm > b.perm ? 1 : 0));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="my-access" className="max-w-panel-md">
        <DialogHeader>
          <DialogTitle>{t(($) => $.access.myAccess)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.myAccess.lead)} <InfoHint label={t(($) => $.myAccess.hintLabel)}>{t(($) => $.myAccess.hint)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg">
          <section aria-labelledby="my-access-roles" className="flex flex-col gap-stack-sm">
            <h3 id="my-access-roles" className="text-body-1-strong">
              {t(($) => $.myAccess.roles)}
            </h3>
            {me.roles.length === 0 ? (
              <p className="text-body-1 text-fg-muted">{t(($) => $.myAccess.noRole)}</p>
            ) : (
              <Table aria-label={t(($) => $.myAccess.rolesTable)}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t(($) => $.myAccess.role)}</TableHead>
                    <TableHead>{t(($) => $.myAccess.where)}</TableHead>
                    <TableHead>{t(($) => $.myAccess.how)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {me.roles.map((grant) => (
                    <TableRow key={`${grant.role}|${grant.via}|${(grant.scope ?? []).join(",")}`}>
                      <TableCell>
                        <Badge variant={grant.role === "admin" ? "info" : "neutral"}>{grant.role}</Badge>
                      </TableCell>
                      <TableCell className="break-all">{scopeText(grant.scope)}</TableCell>
                      <TableCell>{viaText(grant.via)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>
          <section aria-labelledby="my-access-perms" className="flex flex-col gap-stack-sm">
            <h3 id="my-access-perms" className="text-body-1-strong">
              {t(($) => $.myAccess.permissions)}
            </h3>
            <p className="text-caption-1 text-fg-muted">{t(($) => $.myAccess.personal)}</p>
            <Table aria-label={t(($) => $.myAccess.permissionsTable)}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(($) => $.myAccess.permission)}</TableHead>
                  <TableHead>{t(($) => $.myAccess.where)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {permissions.map((grant) => (
                  <TableRow key={grant.perm}>
                    <TableCell className="font-mono">{grant.perm}</TableCell>
                    <TableCell className="break-all">{whereText(grant)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.close, { ns: "common" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
