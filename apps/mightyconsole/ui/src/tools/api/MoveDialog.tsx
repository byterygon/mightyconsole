// Move {name} (mockup t-move): what dragging a row into a folder does, from the keyboard.
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ApiItemSummary } from "@/gen/api";
import { type FolderChoice, FolderField, chosenWell, folderIdOf } from "./FolderField";
import { reloadItems, useApiState } from "./state";

export function MoveDialog({ client, connId, item, onClose }: { client: MightyClient; connId: string; item: ApiItemSummary; onClose: () => void }) {
  const { t } = useTranslation("api");
  const { items } = useApiState(connId);
  const from = item.parent ?? null;
  const [to, setTo] = useState<FolderChoice>(from);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const move = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosenWell(to) || to === from) return;
    setBusy(true);
    setError(null);
    try {
      const parent = await folderIdOf(client, connId, to);
      // A folder made for it is kept in the field, so a second try does not make another.
      setTo(parent);
      await client.api.requests.move({ connId, ids: [item.id], parent });
      onClose();
    } catch (err) {
      setError(describeError(err).title);
    } finally {
      await reloadItems(client, connId).catch(() => undefined);
      setBusy(false);
    }
  };
  return (
    <Dialog open size="sm" onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form className="contents" onSubmit={(e) => void move(e)}>
          <DialogHeader>
            <DialogTitle>{t(($) => $.tree.moveTitle, { name: item.name })}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <FolderField items={items} except={item.id} value={to} onChange={setTo} />
            {error ? (
              <p role="alert" className="text-body-1 text-danger-fg">
                {error}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy} disabled={!chosenWell(to) || to === from}>
              {t(($) => $.tree.move)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
