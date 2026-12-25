// Save as (DOC-30 §3.17.4; mockup o-twin): a copy of the request under a new name. When one of mine
// on the same endpoint is already identical, the dialog says so and offers to open that one instead.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { MightyClient } from "@/app/client";
import type { ApiItemDraft, ApiItemSummary } from "@/gen/api";
import { type FolderChoice, FolderField, chosenWell } from "./FolderField";

/** What makes two requests the same: where they go and everything they send, not their name or when they were saved. */
const sameness = (r: Pick<ApiItemDraft, "endpoint" | "method" | "path" | "params" | "headers" | "body" | "auth" | "variables" | "after" | "scripts" | "timeoutMs">) =>
  JSON.stringify([r.endpoint ?? null, r.method ?? null, r.path ?? null, r.params, r.headers, r.body ?? null, r.auth, r.variables, r.after ?? [], r.scripts ?? null, r.timeoutMs ?? null]);

/** One of my other requests on the same endpoint that is the same as `draft`, or null. */
export async function findTwin(client: MightyClient, connId: string, draft: ApiItemDraft, items: readonly ApiItemSummary[]): Promise<ApiItemSummary | null> {
  const mine = items.filter((i) => i.kind === "request" && i.id !== draft.id && i.method === draft.method && i.path === draft.path && (i.endpoint ?? null) === (draft.endpoint ?? null));
  for (const item of mine) {
    const { request } = await client.api.requests.get({ connId, id: item.id });
    if (sameness(request) === sameness(draft)) return item;
  }
  return null;
}

export function SaveAsDialog({ open, onOpenChange, name: initial, folder: inFolder, items, fresh = false, makeFolder, onCheck, onSave, onOpen }: { /** The folder it starts in. */ folder: string | null; items: readonly ApiItemSummary[]; /** The first Save of a new request: the same questions, no copy. */ fresh?: boolean; open: boolean; onOpenChange: (open: boolean) => void; name: string; onCheck: () => Promise<ApiItemSummary | null>; /** The chosen folder's id, a new one made first. */ makeFolder: (choice: FolderChoice) => Promise<string | null>; onSave: (name: string, folder: string | null) => Promise<void>; onOpen: (item: ApiItemSummary) => void }) {
  const { t } = useTranslation("api");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<FolderChoice>(null);
  const [twin, setTwin] = useState<ApiItemSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState(false);
  if (open && !seen) {
    setSeen(true);
    setName(fresh ? initial : t(($) => $.saveAs.copyName, { name: initial }));
    setFolder(inFolder);
    setTwin(null);
    setError(null);
  }
  if (!open && seen) setSeen(false);
  const save = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (!force) {
        const found = await onCheck();
        if (found) return setTwin(found);
      }
      const parent = await makeFolder(folder);
      // Kept in the field, so a second try does not make another.
      setFolder(parent);
      await onSave(name.trim(), parent);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{fresh ? t(($) => $.saveAs.freshTitle) : t(($) => $.saveAs.title)}</DialogTitle>
          {fresh ? null : <DialogDescription>{t(($) => $.saveAs.line)}</DialogDescription>}
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel>{t(($) => $.tree.name)}</FieldLabel>
            <Input value={name} onValueChange={(v) => (setName(v), setTwin(null))} />
          </Field>
          <FolderField items={items} value={folder} onChange={setFolder} />
          {twin ? (
            <Alert intent="warning" data-testid="twin">
              <AlertTitle>{t(($) => $.saveAs.twinTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.saveAs.twinLine, { name: twin.name })}</AlertDescription>
              <AlertActions>
                <Button size="small" appearance="secondary" onClick={() => (onOpen(twin), onOpenChange(false))}>
                  {t(($) => $.saveAs.openIt, { name: twin.name })}
                </Button>
              </AlertActions>
            </Alert>
          ) : null}
          {error ? (
            <p role="alert" className="text-body-1 text-danger-fg">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="subtle" disabled={busy} onClick={() => onOpenChange(false)}>
            {t(($) => $.auth.cancel)}
          </Button>
          <Button appearance="primary" disabled={name.trim() === "" || !chosenWell(folder)} loading={busy} onClick={() => void save(twin !== null)}>
            {twin ? t(($) => $.saveAs.anyway) : t(($) => $.saveAs.submit)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
