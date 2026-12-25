// Where a request or a folder of mine goes (mockup t-move): the same field in Move, in Save for a
// new request and in Save as. New folder… is last in its list and asks for a name under it.
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiItemSummary } from "@/gen/api";

/** A folder's id, the top (null), or a new folder at the top by its name. */
export type FolderChoice = string | null | { create: string };

export const chosenWell = (choice: FolderChoice): boolean => choice === null || typeof choice === "string" || choice.create.trim() !== "";

/** The chosen folder's id; a new one is made first. */
export async function folderIdOf(client: MightyClient, connId: string, choice: FolderChoice): Promise<string | null> {
  if (choice === null || typeof choice === "string") return choice;
  const { id } = await client.api.requests.save({ connId, request: { kind: "folder", name: choice.create.trim(), parent: null, params: [], headers: [], auth: { kind: "inherit" }, variables: {}, after: [] }, etag: null });
  return id;
}

/** My folders with the way to each ("Checkout / Refunds"), without those in `except` and what they hold. */
export function folderPaths(items: readonly ApiItemSummary[], except: readonly string[] = []): { id: string; path: string }[] {
  const under = (parent: string | undefined, way: string[]): { id: string; path: string }[] =>
    items.flatMap((f) => (f.kind === "folder" && f.parent === parent && !except.includes(f.id) ? [{ id: f.id, path: [...way, f.name].join(" / ") }, ...under(f.id, [...way, f.name])] : []));
  return under(undefined, []);
}

const TOP = "top";
const NEW = "new";

export function FolderField({ items, except, value, onChange }: { items: readonly ApiItemSummary[]; except?: readonly string[]; value: FolderChoice; onChange: (choice: FolderChoice) => void }) {
  const { t } = useTranslation("api");
  const creating = value !== null && typeof value === "object";
  // An id never is "top" or "new": the server makes them.
  const options = [{ value: TOP, label: t(($) => $.tree.noFolder) }, ...folderPaths(items, except).map((f) => ({ value: f.id, label: f.path })), { value: NEW, label: t(($) => $.tree.newFolderMore) }];
  return (
    <>
      <Field>
        <FieldLabel>{t(($) => $.tree.folder)}</FieldLabel>
        <Select items={options} value={value === null ? TOP : creating ? NEW : value} onValueChange={(v) => onChange(v === TOP ? null : v === NEW ? { create: "" } : String(v))} aria-label={t(($) => $.tree.folder)}>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {creating ? (
        <Field>
          <FieldLabel>{t(($) => $.tree.folderName)}</FieldLabel>
          <Input value={value.create} onValueChange={(create) => onChange({ create })} autoComplete="off" autoFocus />
        </Field>
      ) : null}
    </>
  );
}
