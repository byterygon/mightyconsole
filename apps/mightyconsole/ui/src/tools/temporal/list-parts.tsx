// Parts of the Workflows list from the TSK-91 mockup frame `temporal-workflows`: the Columns
// chooser (hide and reorder, kept per tab kind in this browser) and Save query (into the profile's
// saved queries, which the tree lists under Workflows, where its menu renames and deletes them).
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { str } from "@/app/router";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { ArrowDown, ArrowUp, ColumnTriple, Star } from "@/lib/icons";
import type { ResourceAction, TabProps } from "../types";
import { namespaceOf, savedQueriesOf, type SavedQuery } from "./profile";

/**
 * The namespace and query a list shows are its tab's params (TSK-204): a step of the mounted tab (a
 * saved query in the tree) is followed, and what the list picks itself is written back in place, so
 * the tree can apply the same saved query again. A typed draft is dropped only for another query.
 */
export function useListPlace({ tab, navigate, profile }: TabProps, title: (namespace: string, query: string) => string) {
  const fromNamespace = str(tab.params["namespace"]) || namespaceOf(profile);
  const fromQuery = str(tab.params["query"]);
  const [namespace, setNamespace] = useState(fromNamespace);
  const [draft, setDraft] = useState(fromQuery);
  // The query the table shows: what Run last sent.
  const [query, setQuery] = useState(fromQuery);
  useEffect(() => setNamespace(fromNamespace), [fromNamespace]);
  useEffect(() => {
    setQuery(fromQuery);
    setDraft(fromQuery);
  }, [fromQuery]);
  const show = (ns: string, q: string) => {
    setNamespace(ns);
    setQuery(q);
    navigate?.({ kind: tab.kind, params: { ...tab.params, namespace: ns, query: q }, title: title(ns, q) }, { replace: true });
  };
  return { namespace, query, draft, setDraft, show };
}

/** The list's columns after Workflow ID (which always shows first). */
export const WORKFLOW_COLUMNS = [
  { id: "status", get label() { return i18n.t(($) => $.column.status, { ns: "temporal" }); } },
  { id: "type", get label() { return i18n.t(($) => $.column.type, { ns: "temporal" }); } },
  { id: "start", get label() { return i18n.t(($) => $.column.start, { ns: "temporal" }); } },
  { id: "close", get label() { return i18n.t(($) => $.column.close, { ns: "temporal" }); } },
  { id: "duration", get label() { return i18n.t(($) => $.column.duration, { ns: "temporal" }); } },
  { id: "taskQueue", get label() { return i18n.t(($) => $.column.taskQueue, { ns: "temporal" }); } },
  { id: "history", get label() { return i18n.t(($) => $.column.history, { ns: "temporal" }); } },
  { id: "runId", get label() { return i18n.t(($) => $.column.runId, { ns: "temporal" }); } },
] as const;
export type WorkflowColumn = (typeof WORKFLOW_COLUMNS)[number]["id"];

/** Which columns show, in which order. */
export interface ColumnChoice {
  order: WorkflowColumn[];
  hidden: WorkflowColumn[];
}

const DEFAULT_CHOICE: ColumnChoice = { order: WORKFLOW_COLUMNS.map((c) => c.id), hidden: [] };
const KNOWN = new Set<string>(WORKFLOW_COLUMNS.map((c) => c.id));

/** A stored choice made whole: unknown ids dropped, new columns added at the end. */
export function normalizeChoice(raw: unknown): ColumnChoice {
  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const order = (Array.isArray(value["order"]) ? value["order"] : []).filter((id): id is WorkflowColumn => typeof id === "string" && KNOWN.has(id));
  const unique = [...new Set(order)];
  for (const c of WORKFLOW_COLUMNS) if (!unique.includes(c.id)) unique.push(c.id);
  const hidden = (Array.isArray(value["hidden"]) ? value["hidden"] : []).filter((id): id is WorkflowColumn => typeof id === "string" && KNOWN.has(id));
  return { order: unique, hidden: [...new Set(hidden)] };
}

/** The columns shown, in order. */
export function shownColumns(choice: ColumnChoice): WorkflowColumn[] {
  return choice.order.filter((id) => !choice.hidden.includes(id));
}

/** Moves a column one place up (-1) or down (+1). */
export function moveColumn(choice: ColumnChoice, id: WorkflowColumn, by: -1 | 1): ColumnChoice {
  const order = [...choice.order];
  const at = order.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return choice;
  [order[at], order[to]] = [order[to]!, order[at]!];
  return { ...choice, order };
}

/** The choice kept per tab kind in this browser; the default when storage is empty or refused. */
export function useColumnChoice(kind: string): [ColumnChoice, (next: ColumnChoice) => void] {
  const key = `mightyconsole.columns.${kind}`;
  const [choice, setChoice] = useState<ColumnChoice>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? normalizeChoice(JSON.parse(raw)) : DEFAULT_CHOICE;
    } catch {
      return DEFAULT_CHOICE;
    }
  });
  const update = (next: ColumnChoice) => {
    setChoice(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // A private window or blocked storage: the choice lasts for this tab only.
    }
  };
  return [choice, update];
}

/** The Columns button beside Run: show, hide and reorder the columns. */
export function ColumnsButton({ choice, onChange }: { choice: ColumnChoice; onChange(next: ColumnChoice): void }) {
  const { t } = useTranslation("temporal");
  const label = (id: WorkflowColumn) => WORKFLOW_COLUMNS.find((c) => c.id === id)!.label;
  return (
    <Popover>
      <PopoverTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.columns.title)} />}>
        <Icon icon={ColumnTriple} />
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={t(($) => $.columns.title)}>
        <PopoverTitle>{t(($) => $.columns.title)}</PopoverTitle>
        <ul className="flex flex-col gap-stack-xs">
          {choice.order.map((id, i) => (
            <li key={id} className="flex items-center gap-inline-sm">
              <Field orientation="horizontal" className="min-w-0 flex-1">
                <Checkbox checked={!choice.hidden.includes(id)} onCheckedChange={(v) => onChange({ ...choice, hidden: v === true ? choice.hidden.filter((h) => h !== id) : [...choice.hidden, id] })} />
                <FieldLabel>{label(id)}</FieldLabel>
              </Field>
              <IconButton size="small" aria-label={t(($) => $.columns.moveUp, { column: label(id) })} disabled={i === 0} onClick={() => onChange(moveColumn(choice, id, -1))}>
                <Icon icon={ArrowUp} />
              </IconButton>
              <IconButton size="small" aria-label={t(($) => $.columns.moveDown, { column: label(id) })} disabled={i === choice.order.length - 1} onClick={() => onChange(moveColumn(choice, id, 1))}>
                <Icon icon={ArrowDown} />
              </IconButton>
            </li>
          ))}
        </ul>
        <Button size="small" appearance="subtle" className="self-start" onClick={() => onChange(DEFAULT_CHOICE)}>
          {t(($) => $.columns.reset)}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** Save query: names the query shown and keeps it in the profile; a saved one can be removed. */
export function SaveQueryButton({ query, saved, onSave, onRemove, disabled }: { query: string; saved: readonly SavedQuery[]; onSave(name: string): Promise<void>; onRemove(name: string): Promise<void>; disabled?: boolean }) {
  const { t } = useTranslation("temporal");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const existing = saved.find((s) => s.query === query);
  const clash = saved.find((s) => s.name === name.trim() && s.query !== query);
  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setName(existing?.name ?? "");
      }}
    >
      <PopoverTrigger render={<Button appearance="secondary" disabled={disabled === true || query.trim() === ""} />}>
        <Icon icon={Star} /> {existing ? t(($) => $.saved.saved) : t(($) => $.saved.saveQuery)}
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={t(($) => $.saved.saveQuery)}>
        <form
          className="flex flex-col gap-stack-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void act(() => onSave(name.trim()));
          }}
        >
          <PopoverTitle>{existing ? t(($) => $.saved.savedAs, { name: existing.name }) : t(($) => $.saved.saveThis)}</PopoverTitle>
          <Field>
            <FieldLabel>{t(($) => $.saved.name)}</FieldLabel>
            <Input value={name} onValueChange={setName} placeholder={t(($) => $.saved.placeholder)} autoComplete="off" autoFocus />
            <FieldDescription>{clash ? t(($) => $.saved.replaces, { name: clash.name }) : t(($) => $.saved.shows)}</FieldDescription>
          </Field>
          <div className="flex items-center gap-inline-sm">
            <Button type="submit" size="small" appearance="primary" disabled={name.trim() === ""} loading={busy}>
              {existing ? t(($) => $.saved.rename) : t(($) => $.saved.save)}
            </Button>
            {existing ? (
              <Button size="small" appearance="subtle" onClick={() => void act(() => onRemove(existing.name))}>
                {t(($) => $.saved.remove)}
              </Button>
            ) : null}
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** The saved queries with `name` set to `query` (replacing one of that name or that query). */
export function withSaved(list: readonly SavedQuery[], name: string, query: string): SavedQuery[] {
  return [...list.filter((s) => s.name !== name && s.query !== query), { name, query }];
}

/** The saved queries with `from` named `to`, in the same place; unchanged when `from` is gone. */
export function renameSaved(list: readonly SavedQuery[], from: string, to: string): SavedQuery[] {
  return list.flatMap((s) => (s.name === to && s.name !== from ? [] : s.name === from ? [{ ...s, name: to }] : [s]));
}

/** Why `to` cannot be the new name of `from`, or null. */
export function renameError(list: readonly SavedQuery[], from: string, to: string): string | null {
  if (to === "") return i18n.t(($) => $.saved.nameRequired, { ns: "temporal" });
  return to !== from && list.some((s) => s.name === to) ? i18n.t(($) => $.saved.nameTaken, { ns: "temporal", name: to }) : null;
}

/** A saved query's Rename and Delete in the tree's context menu (TSK-95). */
export function savedQueryActions(name: string, list: readonly SavedQuery[]): ResourceAction[] {
  return [
    {
      label: i18n.t(($) => $.saved.renameAction, { ns: "temporal" }),
      prompt: { title: i18n.t(($) => $.saved.renameTitle, { ns: "temporal", name }), label: i18n.t(($) => $.saved.name, { ns: "temporal" }), value: name, submit: i18n.t(($) => $.saved.rename, { ns: "temporal" }), validate: (to) => renameError(list, name, to) },
      run: ({ value, updateProfile }) => updateProfile((r) => ({ ...r, extras: { ...r.extras, savedQueries: renameSaved(savedQueriesOf(r.extras), name, value) } })),
    },
    {
      // Named in full: the profile's own Delete is in the same menu.
      label: i18n.t(($) => $.saved.deleteAction, { ns: "temporal" }),
      danger: true,
      confirm: { title: i18n.t(($) => $.saved.deleteTitle, { ns: "temporal", name }), description: i18n.t(($) => $.saved.deleteDetail, { ns: "temporal" }), submit: i18n.t(($) => $.saved.delete, { ns: "temporal" }) },
      run: ({ updateProfile }) => updateProfile((r) => ({ ...r, extras: { ...r.extras, savedQueries: savedQueriesOf(r.extras).filter((s) => s.name !== name) } })),
    },
  ];
}
