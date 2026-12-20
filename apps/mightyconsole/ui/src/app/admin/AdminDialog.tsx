// Users and roles (TSK-135 §5, DOC-25 §3.3, DOC-27 §3.7): the four screens of administration
// (Users, Roles, Groups, Workspaces) in one large dialog, opened from the account menu and the palette.
// Each tab keeps its own gate (`adminReach` in admin.ts): the four need `admin.users.read`; Backups (TSK-294)
// needs `admin.secrets.manage` alone (DOC-25 OQ 40), so a person who holds only that sees only Backups.
// Everything it shows comes from `admin.*`, and each change goes back through it: the server decides.
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MightyClient } from "../client";
import { BackupsPane } from "./BackupsPane";
import { GroupsPane } from "./GroupsPane";
import { RolesPane } from "./RolesPane";
import { UsersPane } from "./UsersPane";
import { WorkspacesPane } from "./WorkspacesPane";
import { useProfileChoices } from "./parts";
import { InfoHint } from "@/components/ui/info-hint";
import { useTranslation } from "react-i18next";

export interface AdminDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  client: MightyClient;
  /** The caller's own user id. */
  selfId: string;
  /** The caller holds `admin.users.read`: Users, Roles, Groups and Workspaces. */
  users?: boolean;
  /** The caller holds `admin.secrets.manage`: the Backups tab. */
  backups?: boolean;
}

export function AdminDialog({ open, onOpenChange, client, selfId, users = false, backups = false }: AdminDialogProps) {
  const { t } = useTranslation("admin");
  // Only the people's tabs limit an assignment to profiles.
  const profiles = useProfileChoices(client, users);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="xl">
      <DialogContent data-testid="admin-dialog" className="min-h-panel-lg">
        <DialogHeader>
          <DialogTitle>{t(($) => $.title)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.lead)} <InfoHint label={t(($) => $.hintLabel)}>{t(($) => $.hint)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col">
          {/* A tab whose grant is lost while open goes away; Base UI then selects one that exists (tested). */}
          <Tabs defaultValue={users ? "users" : "backups"} className="flex min-h-0 flex-1 flex-col gap-stack-md">
            <TabsList aria-label={t(($) => $.tabs.label)}>
              {users ? (
                <>
                  <TabsTrigger value="users">{t(($) => $.tabs.users)}</TabsTrigger>
                  <TabsTrigger value="roles">{t(($) => $.tabs.roles)}</TabsTrigger>
                  <TabsTrigger value="groups">{t(($) => $.tabs.groups)}</TabsTrigger>
                  <TabsTrigger value="workspaces">{t(($) => $.tabs.workspaces)}</TabsTrigger>
                </>
              ) : null}
              {backups ? <TabsTrigger value="backups">{t(($) => $.tabs.backups)}</TabsTrigger> : null}
            </TabsList>
            {users ? (
              <>
                <TabsContent value="users" className="flex min-h-0 flex-1 flex-col">
                  <UsersPane client={client} profiles={profiles} selfId={selfId} />
                </TabsContent>
                <TabsContent value="roles" className="flex min-h-0 flex-1 flex-col">
                  <RolesPane client={client} />
                </TabsContent>
                <TabsContent value="groups" className="flex min-h-0 flex-1 flex-col">
                  <GroupsPane client={client} profiles={profiles} />
                </TabsContent>
                <TabsContent value="workspaces" className="flex min-h-0 flex-1 flex-col">
                  <WorkspacesPane client={client} />
                </TabsContent>
              </>
            ) : null}
            {backups ? (
              <TabsContent value="backups" className="flex min-h-0 flex-1 flex-col">
                <BackupsPane client={client} />
              </TabsContent>
            ) : null}
          </Tabs>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
