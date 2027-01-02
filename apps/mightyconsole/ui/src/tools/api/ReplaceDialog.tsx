// Find and replace in my requests (TSK-399; mockup t-replace): every change is seen, and can be left
// out, before it is made. The server finds them, for only it knows what looks like a secret.
import { type FormEvent, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { NoticeContext } from "@/app/page";
import { LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiReplaceChange, ApiReplaceItem, ApiReplaceLeft, ApiReplacePreviewOutput, ApiReplaceRunOutput } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { cn } from "@/lib/cn";
import { Folder } from "@/lib/icons";
import { folderPaths } from "./FolderField";
import { reloadItems, useApiState } from "./state";
import { badgeOf } from "./method";
import { Method, placeName } from "./tree";

/** A folder's id never is "all": the server makes them. */
const ALL = "all";
const MAX_TEXT = 200;

/** `before` cut at each `find`, when putting `put` there gives `after`; else whole, with nothing to mark. */
export function pieces(before: string, after: string, find: string, put: string, matchCase: boolean): { kept: string[]; found: string[] } {
  const word = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "gu" : "giu");
  const kept = before.split(word);
  return kept.join(put) === after ? { kept, found: before.match(word) ?? [] } : { kept: [before], found: [] };
}

function Line({ sign, kept, marks, className }: { sign: string; kept: readonly string[]; marks: readonly string[]; className: string }) {
  return (
    <div className={cn("px-inset-xs whitespace-pre-wrap wrap-anywhere", className)}>
      {`${sign} `}
      {kept.map((text, i) => (
        <span key={i}>
          {text}
          {i < kept.length - 1 ? <strong>{marks[i]}</strong> : null}
        </span>
      ))}
    </div>
  );
}

/** Puts the requests back as they were; one saved again since keeps what it has now. */
async function undo(client: MightyClient, connId: string, before: ApiReplaceRunOutput["before"]): Promise<string[]> {
  const kept: string[] = [];
  for (const { basis: _b, createdAt: _c, updatedAt: _u, position: _p, etag, ...request } of before) {
    await client.api.requests.save({ connId, request, etag }).catch(() => kept.push(request.name));
  }
  await reloadItems(client, connId);
  return kept;
}

export function ReplaceDialog({ client, connId, folder, onClose }: { client: MightyClient; connId: string; folder?: string; onClose: () => void }) {
  const { t } = useTranslation("api");
  const notify = useContext(NoticeContext);
  const { items } = useApiState(connId);
  const [find, setFind] = useState("");
  const [put, setPut] = useState("");
  const [where, setWhere] = useState(folder ?? ALL);
  const [matchCase, setMatchCase] = useState(true);
  const [listed, setListed] = useState<{ asked: string; out: ApiReplacePreviewOutput } | null>(null);
  /** The changes left out, as `id place`. */
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [left, setLeft] = useState<{ all: ApiReplaceLeft[]; names: string[] } | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the list answers: only a list of what is typed now may be made.
  const asked = JSON.stringify([find, put, where, matchCase, round]);
  useEffect(() => {
    setError(null);
    if (find.trim() === "") return setListed(null);
    let gone = false;
    const timer = setTimeout(() => {
      client.api.requests
        .replacePreview({ connId, find, with: put, matchCase, folder: where === ALL ? null : where })
        .then((out) => !gone && setListed({ asked, out }))
        .catch((e: unknown) => !gone && setError(describeError(e).title));
    }, 250);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [client, connId, find, put, where, matchCase, asked]);
  /** Another question: its list starts with every change ticked. */
  const ask = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setOff(new Set());
    setLeft(null);
  };

  const key = (item: ApiReplaceItem, c: ApiReplaceChange) => `${item.id} ${c.place}`;
  const current = listed?.asked === asked;
  // After a partial replace only what was not changed is listed again.
  const shown = (listed?.out.items ?? []).filter((i) => !left || left.all.some((l) => l.id === i.id));
  const all = shown.flatMap((i) => i.changes.filter((c) => !c.secret).map((c) => ({ item: i, change: c })));
  const picked = all.filter(({ item, change }) => !off.has(key(item, change)));
  const requests = new Set(picked.map(({ item }) => item.id)).size;

  const replace = async (e: FormEvent) => {
    e.preventDefault();
    if (!current || busy || picked.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const picks = shown.flatMap((i) => {
        const places = picked.filter(({ item }) => item === i).map(({ change }) => change.place);
        return places.length > 0 ? [{ id: i.id, etag: i.etag, places }] : [];
      });
      const out = await client.api.requests.replace({ connId, find, with: put, matchCase, picks });
      await reloadItems(client, connId).catch(() => undefined);
      if (out.changed > 0)
        notify({
          type: "success",
          title: t(($) => $.replace.done, { n: out.changed, count: out.before.length }),
          action: {
            label: t(($) => $.tree.undo),
            onClick: () =>
              void undo(client, connId, out.before)
                .then((kept) => kept.length > 0 && notify({ type: "warning", title: i18n.t(($) => $.tree.notUndone, { ns: "api", name: kept.join(", ") }) }))
                .catch(() => undefined),
          },
        });
      if (out.left.length === 0) return onClose();
      setLeft({ all: out.left, names: out.left.map((l) => shown.find((i) => i.id === l.id)?.name ?? l.id) });
      setRound((n) => n + 1);
    } catch (err) {
      setError(describeError(err).title);
    } finally {
      setBusy(false);
    }
  };

  const scopes = [{ value: ALL, label: t(($) => $.replace.everywhere) }, ...folderPaths(items).map((f) => ({ value: f.id, label: f.path }))];
  const namesOf = (why: ApiReplaceLeft["why"]) => left?.names.filter((_, i) => left.all[i]?.why === why) ?? [];
  const changed = namesOf("changed");
  const invalid = namesOf("invalid");
  return (
    <Dialog open size="xl" onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form className="contents" onSubmit={(e) => void replace(e)}>
          <DialogHeader>
            <DialogTitle>{t(($) => $.replace.title)}</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-stack-md">
            {left ? (
              <Alert intent="warning">
                <AlertTitle>{t(($) => $.replace.notChanged, { count: left.all.length })}</AlertTitle>
                <AlertDescription>
                  {changed.length > 0 ? <p>{t(($) => $.replace.savedSince, { count: changed.length, names: changed.join(", ") })}</p> : null}
                  {invalid.length > 0 ? <p>{t(($) => $.replace.invalid, { count: invalid.length, names: invalid.join(", ") })}</p> : null}
                </AlertDescription>
              </Alert>
            ) : null}
            <div className="grid gap-stack-md sm:grid-cols-3">
              <Field>
                <FieldLabel>{t(($) => $.replace.find)}</FieldLabel>
                <Input value={find} onValueChange={ask(setFind)} maxLength={MAX_TEXT} disabled={busy} autoComplete="off" spellCheck={false} autoFocus />
              </Field>
              <Field>
                <FieldLabel>{t(($) => $.replace.with)}</FieldLabel>
                <Input value={put} onValueChange={ask(setPut)} maxLength={MAX_TEXT} disabled={busy} autoComplete="off" spellCheck={false} />
              </Field>
              <Field>
                <FieldLabel>{t(($) => $.replace.in)}</FieldLabel>
                <Select items={scopes} value={where} disabled={busy} onValueChange={(v) => ask(setWhere)(String(v))} aria-label={t(($) => $.replace.in)}>
                  {scopes.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            </div>
            <label className="flex items-center gap-inline-sm self-start text-body-1">
              <Checkbox checked={matchCase} disabled={busy} onCheckedChange={ask(setMatchCase)} />
              {t(($) => $.replace.matchCase)}
            </label>
            <div role="region" aria-label={t(($) => $.replace.changes)} aria-busy={find.trim() !== "" && !current && !error} tabIndex={0} className="flex h-panel-sm flex-col gap-stack-lg overflow-auto border-t border-border-subtle pt-stack-md">
              {error ? (
                <p role="alert" className="text-body-1 text-danger-fg">
                  {error}
                </p>
              ) : find.trim() === "" ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.replace.start)}</p>
              ) : !listed ? (
                <LoadingRows label={t(($) => $.replace.looking)} />
              ) : shown.length === 0 && current ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.replace.none, { find })}</p>
              ) : (
                shown.map((item) => (
                  <section key={item.id} aria-label={item.name} className="flex flex-col gap-stack-xs">
                    <h3 className="flex items-center gap-inline-sm text-body-1-strong">
                      {badgeOf(item) ? <Method method={badgeOf(item)!} /> : <Icon icon={Folder} />}
                      <span className="min-w-0 wrap-anywhere">{item.name}</span>
                    </h3>
                    {item.changes.map((c) => {
                      const k = key(item, c);
                      const on = !c.secret && !off.has(k);
                      const place = placeName(c.place);
                      return (
                        <div key={c.place} className="flex items-start gap-inline-sm">
                          <label className="flex w-1/6 shrink-0 items-center gap-inline-sm text-body-1 text-fg-muted">
                            <Checkbox
                              size="small"
                              checked={on}
                              disabled={c.secret || busy}
                              aria-label={t(($) => $.replace.changeIn, { place, name: item.name })}
                              onCheckedChange={(tick) => {
                                const next = new Set(off);
                                if (tick) next.delete(k);
                                else next.add(k);
                                setOff(next);
                              }}
                            />
                            {place}
                          </label>
                          <div className={cn("min-w-0 flex-1 font-mono text-code", !on && "text-fg-muted")}>
                            {c.lines.map((l, i) => {
                              if (l.after === undefined) return <div key={i}>{l.before}</div>;
                              const { kept, found } = pieces(l.before, l.after, find, put, matchCase);
                              return (
                                <div key={i}>
                                  <Line sign="−" kept={kept} marks={found} className="bg-danger-subtle" />
                                  <Line sign="+" kept={found.length > 0 ? kept : [l.after]} marks={found.map(() => put)} className="bg-success-subtle" />
                                </div>
                              );
                            })}
                            {c.moreLines > 0 ? <p className="font-sans text-caption-1 text-fg-muted">{t(($) => $.replace.moreLines, { count: c.moreLines })}</p> : null}
                            {c.secret ? <p className="font-sans text-caption-1 text-fg-muted">{t(($) => $.replace.secret)}</p> : null}
                          </div>
                        </div>
                      );
                    })}
                  </section>
                ))
              )}
              {listed?.out.more && !error ? <p className="text-body-1 text-fg-muted">{t(($) => $.replace.more)}</p> : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <span role="status" className="mr-auto self-center text-body-1 text-fg-muted">
              {current && all.length > 0 ? t(($) => $.replace.count, { n: picked.length, m: all.length, count: requests }) : null}
            </span>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy} disabled={!current || picked.length === 0}>
              {current && picked.length > 0 ? t(($) => $.replace.go, { n: picked.length }) : t(($) => $.replace.goNone)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
