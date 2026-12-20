// Pieces the three Users and roles screens share: loading with a reload, a failure shown in place,
// and the "where it applies" choice of an assignment (everywhere, or some profiles, or one profile's
// namespaces, DOC-25 §3.3.3).
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ComboboxItem } from "@/components/ui/combobox";
import { MultiSelect } from "@/components/ui/multi-select";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { MightyClient } from "../client";
import { describeError } from "../messages";
import { ErrorState } from "../states";
import { byName, scopeOf } from "./admin";

export interface Loaded<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload(): void;
  /** The auto refresh (apps/mightyconsole/AGENTS.md): the data stays, a failure is thrown, and a reload started meanwhile wins. */
  refresh(): Promise<void>;
}

/** Runs `load` now and again on `reload()`; a stale answer is dropped. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (data) => mine === seq.current && setState({ data, error: null, loading: false }),
      (error: unknown) => mine === seq.current && setState((s) => ({ ...s, error, loading: false })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const refresh = useCallback(async () => {
    const mine = seq.current;
    const data = await latest.current();
    if (mine === seq.current) setState({ data, error: null, loading: false });
  }, []);
  return { ...state, reload, refresh };
}

/** A failed load or action, in place: a refusal reads as one, anything else as the error it is. */
export function Failure({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  // ErrorState's margin beside a full-width alert would push it past the pane's edge.
  return (
    <div className="[&>[data-slot=alert]]:m-0">
      <ErrorState error={describeError(error)} {...(onRetry ? { onRetry } : {})} />
    </div>
  );
}

export interface ProfileChoice {
  id: string;
  name: string;
  tool: string;
}

/** The stored profiles an assignment can be limited to; nothing is asked while `enabled` is false. */
export function useProfileChoices(client: MightyClient, enabled = true): ProfileChoice[] {
  const [list, setList] = useState<ProfileChoice[]>([]);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    client.profiles.list({}).then(
      (out) => live && setList(out.profiles.map((p) => ({ id: p.id, name: p.name, tool: p.tool }))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, enabled]);
  return list;
}

export interface WhereValue {
  /** Chosen profile ids; none = everywhere. */
  profiles: string[];
  /** One namespace pattern, when exactly one profile is chosen. */
  namespace: string;
}

export const EVERYWHERE: WhereValue = { profiles: [], namespace: "" };

export const scopeFrom = (value: WhereValue): string[] | null => scopeOf(value.profiles, value.namespace);

/** "Where it applies": everywhere unless profiles are ticked; one profile may be limited to namespaces. */
export function WhereField({ profiles, value, onChange }: { profiles: readonly ProfileChoice[]; value: WhereValue; onChange(next: WhereValue): void }) {
  const { t } = useTranslation("admin");
  const tick = (id: string, on: boolean) => {
    const next = on ? [...value.profiles, id] : value.profiles.filter((p) => p !== id);
    onChange({ profiles: next, namespace: next.length === 1 ? value.namespace : "" });
  };
  return (
    <fieldset className="flex flex-col gap-stack-sm">
      <legend className="text-body-1-strong">{t(($) => $.where.title)}</legend>
      <p className="text-caption-1 text-fg-muted">{value.profiles.length === 0 ? t(($) => $.where.everywhere) : t(($) => $.where.only)}</p>
      <div className="flex max-h-panel-xs flex-col gap-stack-xs overflow-auto">
        {profiles.length === 0 ? <span className="text-caption-1 text-fg-muted">{t(($) => $.where.none)}</span> : null}
        {profiles.map((p) => (
          <label key={p.id} className="flex items-center gap-inline-sm text-body-1">
            <Checkbox checked={value.profiles.includes(p.id)} onCheckedChange={(on) => tick(p.id, on === true)} aria-label={`${p.name} (${p.tool})`} />
            <span>{p.name}</span>
            <span className="text-caption-1 text-fg-muted">{p.tool}</span>
          </label>
        ))}
      </div>
      {value.profiles.length === 1 ? (
        <Field>
          <FieldLabel>{t(($) => $.where.namespaces)}</FieldLabel>
          <Input value={value.namespace} onValueChange={(namespace) => onChange({ ...value, namespace })} className="font-mono" placeholder="orders-*" autoComplete="off" spellCheck={false} />
          <FieldDescription>{t(($) => $.where.namespacesHint)}</FieldDescription>
        </Field>
      ) : null}
    </fieldset>
  );
}

export interface PersonChoice {
  id: string;
  name: string;
}

/** Everyone who can be picked (built-in accounts, OIDC users after their first sign-in), by name. */
export function usePeople(client: MightyClient): PersonChoice[] {
  const people = useLoad(() => client.admin.users.list({ text: null, role: null, group: null, disabled: null, offset: null }), [client]);
  return (people.data?.users ?? []).map((u) => ({ id: u.id, name: u.displayName || u.username || u.email || u.id })).sort((a, b) => byName(a.name, b.name));
}

/** Several people from `people`, as chips; `value` holds principal ids (an unknown one shows as its id). */
export function PeoplePicker({ people, value, onChange, label }: { people: readonly PersonChoice[]; value: readonly string[]; onChange(ids: string[]): void; label?: string }) {
  const { t } = useTranslation("admin");
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? id;
  return (
    <MultiSelect<string>
      items={people.map((p) => p.id)}
      value={[...value]}
      onValueChange={(ids) => onChange(ids)}
      itemToStringLabel={nameOf}
      placeholder={t(($) => $.people.placeholder)}
      emptyMessage={t(($) => $.people.none)}
      clearLabel={t(($) => $.people.clear)}
      removeLabel={(name) => t(($) => $.people.remove, { name })}
      {...(label ? { "aria-label": label } : {})}
    >
      {(id: string) => (
        <ComboboxItem key={id} value={id}>
          {nameOf(id)}
        </ComboboxItem>
      )}
    </MultiSelect>
  );
}

/** "Local group" or "IdP group" beside a group's name. */
export function GroupKind({ group }: { group: string }) {
  const { t } = useTranslation("admin");
  return group.startsWith("idp:") ? <Badge variant="info">{t(($) => $.groups.kind.idp)}</Badge> : <Badge variant="neutral">{t(($) => $.groups.kind.local)}</Badge>;
}
