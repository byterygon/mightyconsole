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

export function MoveDialog({ client, connId, moved, onClose }: { client: MightyClient; connId: string; moved: readonly Pick<ApiItemSummary, "id" | "name" | "parent">[]; onClose: () => void }) {
  const { t } = useTranslation("api");
  const { items } = useApiState(connId);
  const ids = moved.map((i) => i.id);
  // Several from different folders: any folder is a move for one of them.
  const from = moved.every((i) => i.parent === moved[0]?.parent) ? (moved[0]?.parent ?? null) : undefined;
  const [to, setTo] = useState<FolderChoice>(from ?? null);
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
      await client.api.requests.move({ connId, ids, parent });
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
            <DialogTitle>{moved.length === 1 ? t(($) => $.tree.moveTitle, { name: moved[0]!.name }) : t(($) => $.tree.moveManyTitle, { n: moved.length })}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <FolderField items={items} except={ids} value={to} onChange={setTo} />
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
