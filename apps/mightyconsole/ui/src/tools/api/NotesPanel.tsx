// My own notes and tags of a request (TSK-397; mockup api-request p-docs): plain text, shown as
// written, never sent. They are saved with the request.
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Tag, TagGroup } from "@/components/ui/tag";
import { Textarea } from "@/components/ui/textarea";
import type { ApiItemDraft } from "@/gen/api";
import { Add, Edit } from "@/lib/icons";

/** The server's limits (requests.rs). */
const MAX_NOTES = 10_000;
const MAX_TAG = 50;
const MAX_TAGS = 20;

export function NotesPanel({ draft, onChange }: { draft: ApiItemDraft; onChange: (draft: ApiItemDraft) => void }) {
  const { t } = useTranslation("api");
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  // The field closed by a key: the focus goes back to the button, and its blur adds nothing.
  const back = useRef(false);
  const close = () => {
    back.current = true;
    setAdding(null);
  };
  const tags = draft.tags ?? [];
  const setTags = (next: string[]) => {
    const { tags: _was, ...rest } = draft;
    onChange(next.length > 0 ? { ...rest, tags: next } : rest);
  };
  const add = () => {
    const tag = adding?.trim() ?? "";
    if (tag !== "" && !tags.some((x) => x.toLowerCase() === tag.toLowerCase())) setTags([...tags, tag]);
    setAdding(null);
  };
  const setNotes = (notes: string) => {
    const { notes: _was, ...rest } = draft;
    onChange(notes === "" ? rest : { ...rest, notes });
  };
  return (
    <section aria-label={t(($) => $.notes.title)} className="flex max-w-panel-xl flex-col gap-stack-sm text-body-1">
      <div className="flex items-center gap-inline-md">
        <h3 className="text-body-1-strong">{t(($) => $.notes.title)}</h3>
        <Button size="small" appearance="subtle" className="ms-auto" onClick={() => setEditing(!editing)}>
          {editing ? null : <Icon icon={Edit} />} {editing ? t(($) => $.notes.done) : t(($) => $.notes.edit)}
        </Button>
      </div>
      {editing ? (
        <Textarea autoFocus aria-label={t(($) => $.notes.title)} rows={6} maxLength={MAX_NOTES} value={draft.notes ?? ""} onValueChange={setNotes} />
      ) : draft.notes ? (
        <p className="whitespace-pre-wrap wrap-anywhere">{draft.notes}</p>
      ) : (
        <p className="text-fg-muted">{t(($) => $.notes.none)}</p>
      )}
      <div className="flex flex-wrap items-center gap-inline-sm">
        {tags.length > 0 ? (
          <TagGroup aria-label={t(($) => $.notes.tags)}>
            {tags.map((tag) => (
              <Tag key={tag} role="listitem" size="md" onRemove={() => setTags(tags.filter((x) => x !== tag))}>
                {tag}
              </Tag>
            ))}
          </TagGroup>
        ) : null}
        {adding === null ? (
          <Button
            ref={(button: HTMLButtonElement | null) => {
              if (!button || !back.current) return;
              back.current = false;
              button.focus();
            }}
            size="small" appearance="subtle" disabled={tags.length >= MAX_TAGS} onClick={() => setAdding("")}>
            <Icon icon={Add} /> {t(($) => $.notes.addTag)}
          </Button>
        ) : (
          <Input
            autoFocus
            size="small"
            className="w-field"
            aria-label={t(($) => $.notes.newTag)}
            maxLength={MAX_TAG}
            value={adding}
            onValueChange={setAdding}
            onBlur={() => back.current || add()}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) (add(), close());
              else if (e.key === "Escape") close();
              else return;
              e.preventDefault();
            }}
          />
        )}
      </div>
    </section>
  );
}
