// Add assignment (DOC-27 §3.5; mockup ws-assign, decision 4): who (one search over people and
// groups, `workspaces.directory`: 2 or more letters, up to 20 of each), which role (no role with an
// administration permission is offered; viewer by default) and where (the whole workspace, also
// covering connections added later, or one connection). The same dialog changes an assignment's
// role. Appoint… picks a person the same way (workspace admins are people, DOC-27 OQ 5).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import type { AssignmentWire, Person, WorkspaceView } from "@/gen/api";
import { Cube, PlugConnected } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { HintLabel } from "../form-parts";
import type { MightyClient } from "../client";

// ---- People's names: the directory answers them; assignments carry only ids.

let names: ReadonlyMap<string, string> = new Map();
const nameListeners = new Set<() => void>();

/** Keeps the names of people the page learnt (admins, directory answers). */
export function rememberNames(people: readonly Person[]) {
  if (people.every((p) => names.get(p.id) === p.displayName)) return;
  const next = new Map(names);
  for (const p of people) next.set(p.id, p.displayName);
  names = next;
  for (const l of nameListeners) l();
}

export function useNames(): ReadonlyMap<string, string> {
  return useSyncExternalStore(
    (l) => {
      nameListeners.add(l);
      return () => nameListeners.delete(l);
    },
    () => names,
    () => names,
  );
}

/** A person's name when known, else their id without its `human:` prefix. */
export function nameOf(id: string, known: ReadonlyMap<string, string>): string {
  return known.get(id) ?? id.replace(/^human:(account|oidc):/, "");
}

/**
 * Asks the directory for the names of people an assignment names that the page does not know
 * (each by its own id: the directory matches ids too). An audited read, at most `limit` of them.
 */
export async function resolveNames(client: MightyClient, workspaceId: string, ids: readonly string[], limit = 20): Promise<void> {
  const unknown = [...new Set(ids)].filter((id) => !names.has(id) && id.length >= 2 && id.length <= 100).slice(0, limit);
  for (const id of unknown) {
    try {
      const out = await client.workspaces.directory({ id: workspaceId, query: id });
      rememberNames(out.people.filter((p) => p.id === id));
    } catch {
      return;
    }
  }
}

/** `local` or `idp`, from `local:<name>` / `idp:<name>`. */
export function groupKind(group: string): "local" | "idp" {
  return group.startsWith("idp:") ? "idp" : "local";
}

interface Pick {
  /** `user:<id>` or `group:<local:x|idp:x>`. */
  value: string;
  label: string;
  kind: "person" | "group";
}

/** The directory's people and groups matching what was typed (2 or more letters). */
function useDirectory(client: MightyClient, workspaceId: string, query: string, people: boolean, groups: boolean): { picks: Pick[]; loading: boolean } {
  const [picks, setPicks] = useState<Pick[]>([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    const mine = ++seq.current;
    if (q.length < 2) {
      setPicks([]);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      client.workspaces.directory({ id: workspaceId, query: q }).then(
        (out) => {
          if (mine !== seq.current) return;
          rememberNames(out.people);
          setPicks([
            ...(people ? out.people.map((p): Pick => ({ value: `user:${p.id}`, label: p.displayName, kind: "person" })) : []),
            ...(groups ? out.groups.map((g): Pick => ({ value: `group:${g.group}`, label: g.group.replace(/^(local|idp):/, ""), kind: "group" })) : []),
          ]);
          setLoading(false);
        },
        () => mine === seq.current && setLoading(false),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [client, workspaceId, query, people, groups]);
  return { picks, loading };
}

function WhoPicker({ client, workspaceId, people, groups, onPick }: { client: MightyClient; workspaceId: string; people: boolean; groups: boolean; onPick: (pick: Pick | null) => void }) {
  const { t } = useTranslation("workspaces");
  const [query, setQuery] = useState("");
  const { picks, loading } = useDirectory(client, workspaceId, query, people, groups);
  return (
    <Combobox<Pick>
      items={picks}
      filter={null}
      itemToStringLabel={(p) => p.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onInputValueChange={setQuery}
      onValueChange={(p) => onPick(p ?? null)}
      aria-label={t(($) => $.assign.who)}
      placeholder={people && groups ? t(($) => $.assign.whoPlaceholder) : t(($) => $.assign.personPlaceholder)}
      status={loading ? t(($) => $.assign.searching) : query.trim().length < 2 ? t(($) => $.assign.typeMore) : null}
      emptyMessage={query.trim().length < 2 ? null : t(($) => $.assign.noMatch)}
    >
      {(p: Pick) => (
        <ComboboxItem key={p.value} value={p} data-pick={p.value}>
          <span className="flex items-center gap-inline-sm">
            <span>{p.label}</span>
            <span className="ms-auto text-caption-1 text-fg-muted">{p.kind === "person" ? t(($) => $.assign.person) : groupKind(p.value.slice(6)) === "idp" ? t(($) => $.assign.idpGroup) : t(($) => $.assign.localGroup)}</span>
          </span>
        </ComboboxItem>
      )}
    </Combobox>
  );
}

export interface AssignmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: MightyClient;
  workspace: WorkspaceView;
  /** The workspace's connections, for "One connection". */
  connections: readonly ProfileRecord[];
  /** The roles offered (no administration role). */
  roles: readonly string[];
  /** The assignment whose role changes; a new one without it. */
  initial: AssignmentWire | null;
  onSave: (assignment: AssignmentWire) => Promise<void>;
}

export function AssignmentDialog({ open, onOpenChange, client, workspace, connections, roles, initial, onSave }: AssignmentDialogProps) {
  const { t } = useTranslation("workspaces");
  const known = useNames();
  const [who, setWho] = useState<string | null>(initial?.who ?? null);
  const [role, setRole] = useState(initial?.role ?? (roles.includes("viewer") ? "viewer" : (roles[0] ?? "viewer")));
  const [scope, setScope] = useState<"workspace" | "one">(initial && initial.where !== "workspace" ? "one" : "workspace");
  const [profile, setProfile] = useState<string | null>(initial && initial.where !== "workspace" ? initial.where : null);
  const [saving, setSaving] = useState(false);
  const where = scope === "workspace" ? "workspace" : profile;
  const save = async () => {
    if (!who || !where) return;
    setSaving(true);
    try {
      await onSave({ who, role, where });
    } finally {
      setSaving(false);
    }
  };
  const whoText = initial ? (initial.who.startsWith("user:") ? nameOf(initial.who.slice(5), known) : initial.who.slice(6).replace(/^(local|idp):/, "")) : "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="md">
      <DialogContent data-testid="assignment-dialog">
        <DialogHeader>
          <DialogTitle>{initial ? t(($) => $.assign.changeTitle) : t(($) => $.assign.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.assign.lead, { name: workspace.name })}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          <Field>
            <FieldLabel>{t(($) => $.assign.who)}</FieldLabel>
            {initial ? <b>{whoText}</b> : <WhoPicker client={client} workspaceId={workspace.id} people groups onPick={(p) => setWho(p?.value ?? null)} />}
            {initial ? null : <FieldDescription>{t(($) => $.assign.whoLine)}</FieldDescription>}
          </Field>
          <Field>
            <HintLabel hint={t(($) => $.assign.roleHint)}>{t(($) => $.assign.role)}</HintLabel>
            <Select aria-label={t(($) => $.assign.role)} items={roles.map((r) => ({ value: r, label: r }))} value={role} onValueChange={(v) => v && setRole(String(v))} className="w-panel-xs">
              {roles.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </Select>
            <FieldDescription>{t(($) => $.assign.roleLine)}</FieldDescription>
          </Field>
          <fieldset className="flex flex-col gap-stack-sm">
            <legend className="text-body-1-strong">{t(($) => $.assign.where)}</legend>
            <RadioGroup aria-label={t(($) => $.assign.where)} value={scope} onValueChange={(v) => setScope(v === "one" ? "one" : "workspace")} disabled={initial !== null}>
              <label className="flex items-start gap-inline-sm">
                <RadioGroupItem value="workspace" />
                <span className="flex flex-col">
                  <span className="flex items-center gap-inline-xs text-body-1">
                    <Icon icon={Cube} tone="muted" /> {t(($) => $.where.workspace)}
                  </span>
                  <span className="text-caption-1 text-fg-muted">{t(($) => $.assign.wholeLine)}</span>
                </span>
              </label>
              <label className="flex items-start gap-inline-sm">
                <RadioGroupItem value="one" />
                <span className="flex flex-col">
                  <span className="flex items-center gap-inline-xs text-body-1">
                    <Icon icon={PlugConnected} tone="muted" /> {t(($) => $.assign.one)}
                  </span>
                  <span className="text-caption-1 text-fg-muted">{t(($) => $.assign.oneLine)}</span>
                </span>
              </label>
            </RadioGroup>
            {scope === "one" ? (
              <Select
                aria-label={t(($) => $.assign.connection)}
                placeholder={t(($) => $.assign.connection)}
                items={connections.map((p) => ({ value: `profile:${p.id}`, label: p.name }))}
                value={profile}
                onValueChange={(v) => setProfile(v ? String(v) : null)}
                disabled={initial !== null}
                className="w-panel-xs"
              >
                {connections.map((p) => (
                  <SelectItem key={p.id} value={`profile:${p.id}`}>
                    {p.name}
                  </SelectItem>
                ))}
              </Select>
            ) : null}
          </fieldset>
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Button appearance="primary" loading={saving} disabled={!who || !where} onClick={() => void save()}>
            {initial ? t(($) => $.assign.saveRole) : t(($) => $.assign.title)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Appoint… a workspace admin: a person from the directory. */
export function PersonPicker({ open, onOpenChange, client, workspace, onPick }: { open: boolean; onOpenChange: (open: boolean) => void; client: MightyClient; workspace: WorkspaceView; onPick: (id: string) => Promise<void> }) {
  const { t } = useTranslation("workspaces");
  const [who, setWho] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="md">
      <DialogContent data-testid="appoint-dialog">
        <DialogHeader>
          <DialogTitle>{t(($) => $.admins.appointTitle)}</DialogTitle>
          <DialogDescription>{t(($) => $.admins.appointLead, { name: workspace.name })}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel>{t(($) => $.admins.person)}</FieldLabel>
            <WhoPicker client={client} workspaceId={workspace.id} people groups={false} onPick={(p) => setWho(p ? p.value.slice("user:".length) : null)} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Button
            appearance="primary"
            loading={saving}
            disabled={!who}
            onClick={() => {
              if (!who) return;
              setSaving(true);
              void onPick(who).finally(() => setSaving(false));
            }}
          >
            {t(($) => $.admins.appointButton)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
