// What the person may do, as the UI shows it (DOC-25 §3.3, TSK-140 batch 2). `app.me` lists the
// roles in force and the permissions they grant, each with where; this reads that list the way the
// server's `Scope::covers` reads a scope, so a button can say "you cannot" before the call is sent.
// It is a hint only: the server checks every call again, and a refusal it sends (`PermissionDenied`
// with the permission, the target and the kind of reason) is worded here too.
import { isRpcError } from "@byterygon/ambidex";
import type { Me, MyWorkspace, PermissionGrant, RoleGrant } from "@/gen/api";
import * as api from "@/gen/api";
import { nameOf, scopeText } from "./session";
import { formatFor } from "@/i18n/format";
import { formatLocaleOf, i18n } from "@/i18n/i18n";

/** Where a call acts: a stored profile, and below it a Kubernetes context and a namespace. */
export interface Place {
  profileId?: string | undefined;
  context?: string | undefined;
  namespace?: string | undefined;
  /** The profile is the person's own personal one (or one the browser still keeps). */
  personal?: boolean | undefined;
  /** The id of the workspace the profile is in: its rights come from that workspace alone (DOC-27 §3.3), as `app.me.workspaces` lists them. */
  workspace?: string | undefined;
}

/** The tools, as the server's `catalogue::TOOLS` lists them: on a workspace's connection only their own permissions (and `term.write` on their terminals) come from the workspace. */
const TOOL_IDS = new Set(["nats", "kafka", "rabbitmq", "k8s", "temporal", "docker", "langgraph", "api", "db", "echo"]);

/** Whether a workspace decides `perm` on its connections (`catalogue::belongs_to`); every other permission comes from the tenant roles there too. */
export function isToolPerm(perm: string): boolean {
  return perm === "term.write" || TOOL_IDS.has(perm.slice(0, perm.indexOf(".")));
}

/** What `holds` reads: the tenant grants, and each workspace's. */
type Grants = Pick<Me, "permissions"> & Partial<Pick<Me, "workspaces">>;

/** The place of a stored profile (and a namespace or context below it). A profile the browser still keeps is the person's own. */
export function placeOfProfile(profile: { id: string; owner?: { kind: string; user?: string | null; id?: string } | undefined }, below?: { namespace?: string | undefined; context?: string | undefined }): Place {
  const workspace = profile.owner?.kind === "workspace" ? profile.owner.id : undefined;
  return { profileId: profile.id, personal: profile.owner === undefined || profile.owner.kind === "personal", ...(workspace ? { workspace } : {}), ...(below?.namespace ? { namespace: below.namespace } : {}), ...(below?.context ? { context: below.context } : {}) };
}

/** The workspace a place is in, as `app.me` lists it; `undefined` outside one or when the person takes no part in it. */
export function workspaceAt(me: Partial<Pick<Me, "workspaces">>, place?: Place): MyWorkspace | undefined {
  return place?.workspace === undefined ? undefined : me.workspaces?.find((w) => w.id === place.workspace);
}

/** The target id the server builds for a place (`<profile>/ctx:<context>/ns:<namespace>`). */
export function targetId(place: Place): string | null {
  if (!place.profileId) return null;
  return `${place.profileId}${place.context ? `/ctx:${place.context}` : ""}${place.namespace ? `/ns:${place.namespace}` : ""}`;
}

/** The place a target id names (`P`, `P/ns:n`, `P/ctx:c`, `P/ctx:c/ns:n`). */
export function placeOf(id: string): Place {
  const at = id.lastIndexOf("/ns:");
  const namespace = at >= 0 ? id.slice(at + 4) : undefined;
  const head = at >= 0 ? id.slice(0, at) : id;
  const c = head.indexOf("/ctx:");
  return { profileId: c >= 0 ? head.slice(0, c) : head, ...(c >= 0 ? { context: head.slice(c + 5) } : {}), ...(namespace ? { namespace } : {}) };
}

interface Entry {
  profile: string;
  context: string | null;
  namespace: string | null;
}

/** A scope entry (`profile:P/ctx:c/ns:pattern`) in its segments; `null` for `personal` or an unreadable one. */
function parseEntry(text: string): Entry | null {
  const rest = text.startsWith("profile:") ? text.slice("profile:".length) : null;
  if (rest === null) return null;
  const at = rest.lastIndexOf("/ns:");
  const namespace = at >= 0 ? rest.slice(at + 4) : null;
  const head = at >= 0 ? rest.slice(0, at) : rest;
  const c = head.indexOf("/ctx:");
  return { profile: c >= 0 ? head.slice(0, c) : head, context: c >= 0 ? head.slice(c + 5) : null, namespace };
}

/** A name, or a prefix ending in `*`. */
function matches(pattern: string, name: string): boolean {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : pattern === name;
}

/** Whether `entry` covers `place`: the entry's segments are a prefix of the place's, as on the server. */
export function covers(entry: string, place: Place): boolean {
  if (entry === "personal") return place.personal === true;
  const e = parseEntry(entry);
  if (e === null || !place.profileId || e.profile !== place.profileId) return false;
  if (e.context !== null) {
    if (place.context !== e.context) return false;
  } else if (place.context !== undefined && e.namespace !== null) {
    return false;
  }
  return e.namespace === null || (place.namespace !== undefined && matches(e.namespace, place.namespace));
}

function grantOf(me: Pick<Me, "permissions">, perm: string): PermissionGrant | undefined {
  return me.permissions.find((g) => g.perm === perm);
}

/** Whether any role in force grants `perm`, wherever. */
export function holdsAnywhere(me: Pick<Me, "permissions">, perm: string): boolean {
  const grant = grantOf(me, perm);
  return grant !== undefined && (grant.everywhere || grant.scope.length > 0);
}

/**
 * Whether the person holds `perm` at `place`. Without a place, whether they hold it anywhere (the
 * question of a tool's entry). On their own personal profiles a person holds every permission of
 * the tool, provided they hold `profiles.personal` (DOC-25 §3.3.3).
 */
export function holds(me: Grants, perm: string, place?: Place): boolean {
  if (perm === "app.self") return true;
  if (place === undefined) return holdsAnywhere(me, perm);
  if (place.personal === true && holdsAnywhere(me, "profiles.personal")) return true;
  // A workspace's connection: only that workspace's grants count, never the tenant's (DOC-27 §3.3). Its admins hold every permission of the tool.
  if (place.workspace !== undefined && isToolPerm(perm)) {
    const ws = workspaceAt(me, place);
    if (ws === undefined) return false;
    if (ws.admin) return true;
    const grant = grantOf(ws, perm);
    return grant !== undefined && (grant.everywhere || grant.scope.some((entry) => covers(entry, place)));
  }
  const grant = grantOf(me, perm);
  if (grant === undefined) return false;
  return grant.everywhere || grant.scope.some((entry) => covers(entry, place));
}

/** The permission a procedure (`nats.js.streams.delete`) needs, from the generated table. */
export function permOf(procedure: string): string | null {
  let node: unknown = api.procedures;
  for (const part of procedure.split(".")) {
    if (typeof node !== "object" || node === null) return null;
    node = (node as Record<string, unknown>)[part];
  }
  const perm = (node as { perm?: unknown } | undefined)?.perm;
  return typeof perm === "string" ? perm : null;
}

/** The risk of a procedure (`Read`, `Write`, `Destructive`, …). */
export function riskOf(procedure: string): string | null {
  let node: unknown = api.procedures;
  for (const part of procedure.split(".")) {
    if (typeof node !== "object" || node === null) return null;
    node = (node as Record<string, unknown>)[part];
  }
  const risk = (node as { risk?: unknown } | undefined)?.risk;
  return typeof risk === "string" ? risk : null;
}

/** Whether the person may call `procedure` at `place`; `true` when the table does not know it. */
export function mayCall(me: Grants, procedure: string, place?: Place): boolean {
  const perm = permOf(procedure);
  return perm === null || holds(me, perm, place);
}

/** What a tool's entry needs: the permission to read something of it. */
export function toolPerm(tool: string): string {
  return `${tool}.read`;
}

/**
 * Whether the person can use a tool at all: they hold its read permission somewhere, they may
 * keep personal profiles (and hold every permission of the tool on those), a workspace's
 * assignments grant it, or they administer a workspace (and may add its connections of any tool).
 */
export function toolOpen(me: Grants, tool: string): boolean {
  const perm = toolPerm(tool);
  return holdsAnywhere(me, perm) || holdsAnywhere(me, "profiles.personal") || (me.workspaces ?? []).some((w) => w.admin || holdsAnywhere(w, perm));
}

/** The roles in force that apply at `place` (everywhere, or scoped to cover it). */
export function rolesAt(me: Pick<Me, "roles">, place?: Place): RoleGrant[] {
  if (place === undefined) return [...me.roles];
  return me.roles.filter((r) => r.scope === null || r.scope.some((entry) => covers(entry, place)));
}

/** "operator", or "operator and member", or "operator, viewer and member", in the UI's language. */
export function listRoles(roles: readonly RoleGrant[]): string {
  const names = [...new Set(roles.map((r) => r.role))];
  if (names.length <= 1) return names[0] ?? "";
  return formatFor(formatLocaleOf(i18n.language)).list(names);
}

// ── Refusals ────────────────────────────────────────────────────────────────────────────────────

/** `details` of a `PermissionDenied` the server sent (DOC-25 §3.3.4); never the caller's other permissions. */
export interface DeniedDetails {
  perm: string;
  target?: { kind: string; id: string };
  /** `missing`, `scope`, `unknown` or `policy`. */
  reason: string;
}

/** The details of a refusal, `null` for any other error (or a refusal without them). */
export function denialOf(error: unknown): DeniedDetails | null {
  if (!isRpcError(error) || error.code !== "PermissionDenied") return null;
  const d = (error.details ?? undefined) as Partial<DeniedDetails> | undefined;
  if (typeof d?.perm !== "string") return null;
  const out: DeniedDetails = { perm: d.perm, reason: typeof d.reason === "string" ? d.reason : "policy" };
  if (d.target && typeof d.target.id === "string") out.target = { kind: String(d.target.kind), id: d.target.id };
  return out;
}

/** Everything the "you cannot do this because X, ask Y" text says. */
export interface Refusal {
  perm: string;
  /** What the person tried, as a phrase that goes before "needs": "Deleting a stream". */
  what: string | null;
  /** Where, in the person's words: a profile's name, "orders-eu in orders-temporal", or null. */
  where: string | null;
  /** The target the server named, for the access request. */
  target: string | null;
  reason: "missing" | "scope" | "unknown" | "policy";
  /** The roles that apply at that place, and whether they cover it: a workspace's own there. */
  roles: RoleGrant[];
  /** The name of the workspace the place is in: then its admins grant, not the administrators (DOC-27 OQ 18 (b)). */
  workspace?: string;
  at: Date;
}

/** What the caller knows about where a call acts, so the text can use names, not ids. */
export interface Where {
  place?: Place;
  /** The profile's name. */
  profile?: string;
  /** The namespace, context, bucket… in words ("namespace orders-eu"). */
  below?: string;
}

function whereText(where: Where | undefined, target: string | null): string | null {
  if (where?.profile) return where.below ? i18n.t(($) => $.access.belowOf, { ns: "shell", below: where.below, profile: where.profile }) : where.profile;
  return target;
}

function reasonOf(value: string | undefined): Refusal["reason"] {
  return value === "missing" || value === "scope" || value === "unknown" ? value : "policy";
}

/** The grants and roles that decide `perm` at `place`: its workspace's for a tool's own permission, else the tenant's. */
function decidingAt(me: Pick<Me, "roles" | "permissions"> & Partial<Pick<Me, "workspaces">>, perm: string, place?: Place): { grants: Pick<Me, "roles" | "permissions">; workspace?: string } {
  if (place?.workspace === undefined || !isToolPerm(perm)) return { grants: me };
  const ws = workspaceAt(me, place);
  return ws === undefined ? { grants: { roles: [], permissions: [] } } : { grants: ws, workspace: ws.name };
}

/** The refusal of a call the UI knows it cannot make: the person's roles at `where` lack `perm`. */
export function refusalBefore(me: Pick<Me, "roles" | "permissions"> & Partial<Pick<Me, "workspaces">>, perm: string, what: string | null, where?: Where, now: Date = new Date()): Refusal {
  const { grants, workspace } = decidingAt(me, perm, where?.place);
  return {
    perm,
    what,
    where: whereText(where, targetId(where?.place ?? {})),
    target: targetId(where?.place ?? {}),
    reason: holdsAnywhere(grants, perm) ? "scope" : "missing",
    roles: rolesAt(grants, where?.place),
    ...(workspace !== undefined ? { workspace } : {}),
    at: now,
  };
}

/** The refusal the server sent, worded with what the caller knows about the place. */
export function refusalAfter(me: Pick<Me, "roles" | "permissions"> & Partial<Pick<Me, "workspaces">>, details: DeniedDetails, what: string | null, where?: Where, now: Date = new Date()): Refusal {
  const target = details.target?.id ?? targetId(where?.place ?? {});
  const { grants, workspace } = decidingAt(me, details.perm, where?.place);
  return { perm: details.perm, what, where: whereText(where, target), target, reason: reasonOf(details.reason), roles: rolesAt(grants, where?.place), ...(workspace !== undefined ? { workspace } : {}), at: now };
}

/**
 * The headline: "Deleting a stream needs nats.destroy on nats-prod". `what` is the caller's phrase
 * ("Deleting a stream"): each area words its own, in the UI's language, as it is converted.
 */
export function headline(r: Refusal): string {
  const what = r.what ?? i18n.t(($) => $.access.this, { ns: "shell" });
  return r.where ? i18n.t(($) => $.access.needsOn, { ns: "shell", what, perm: r.perm, where: r.where }) : i18n.t(($) => $.access.needs, { ns: "shell", what, perm: r.perm });
}

/** The line under it: which of the person's roles apply, and why they fall short. */
export function becauseText(r: Refusal): string {
  if (r.reason === "unknown") return i18n.t(($) => $.access.because.unknown, { ns: "shell", perm: r.perm });
  if (r.workspace !== undefined) {
    if (r.roles.length === 0) return i18n.t(($) => $.access.because.workspaceNone, { ns: "shell", workspace: r.workspace });
    return i18n.t(($) => $.access.because.workspaceRoles, { ns: "shell", count: new Set(r.roles.map((x) => x.role)).size, roles: listRoles(r.roles), perm: r.perm, workspace: r.workspace });
  }
  if (r.reason === "policy") return i18n.t(($) => $.access.because.policy, { ns: "shell" });
  if (r.roles.length > 0) {
    const count = new Set(r.roles.map((x) => x.role)).size;
    const roles = listRoles(r.roles);
    return r.where ? i18n.t(($) => $.access.because.rolesThere, { ns: "shell", count, roles, perm: r.perm }) : i18n.t(($) => $.access.because.rolesHere, { ns: "shell", count, roles, perm: r.perm });
  }
  if (r.reason === "scope") return r.where ? i18n.t(($) => $.access.because.elsewhereNotOn, { ns: "shell", perm: r.perm, where: r.where }) : i18n.t(($) => $.access.because.elsewhereNotHere, { ns: "shell", perm: r.perm });
  return r.where ? i18n.t(($) => $.access.because.noneCovers, { ns: "shell", where: r.where }) : i18n.t(($) => $.access.because.noneCoversThis, { ns: "shell" });
}

/** "Who can grant it": a workspace's admins for a place in one, else the administrators by name when the server told them, else the role. */
export function grantersText(admins: readonly string[] | null, workspace?: string): string {
  // An assigned person is not told a workspace's admins (DOC-27 §3.5).
  if (workspace !== undefined) return i18n.t(($) => $.access.granters.workspace, { ns: "shell", workspace });
  if (admins === null || admins.length === 0) return i18n.t(($) => $.access.granters.anyAdmin, { ns: "shell" });
  const shown = admins.slice(0, 3);
  const more = admins.length - shown.length;
  const list = formatFor(formatLocaleOf(i18n.language)).list(shown);
  return more > 0 ? i18n.t(($) => $.access.granters.namedMore, { ns: "shell", list, more }) : i18n.t(($) => $.access.granters.named, { ns: "shell", list });
}

/** The plain text of a request for access, with the permission and the place. */
export function requestOf(me: Pick<Me, "displayName" | "username" | "user" | "email" | "tenant" | "roles">, r: Refusal): string {
  const lines = [`Access request for Mightyconsole (${me.tenant})`, `Name: ${nameOf(me)}`];
  if (me.email) lines.push(`Email: ${me.email}`);
  lines.push(`User: ${me.user}`);
  const groups = me.roles.map((x) => x.via).filter((v) => v.startsWith("group:")).map((v) => v.slice("group:".length));
  if (groups.length > 0) lines.push(`Groups: ${[...new Set(groups)].join(", ")}`);
  lines.push(`Needs: ${r.perm}${r.where ? ` on ${r.where}` : ""}`);
  if (r.target && r.target !== r.where) lines.push(`Target: ${r.target}`);
  // English, as the rest of the request (see accessRequest in session.ts).
  const en = i18n.getFixedT("en", "shell");
  if (r.workspace !== undefined) {
    lines.push(`Workspace: ${r.workspace} (its workspace admins grant this)`);
    lines.push(`Roles there: ${r.roles.map((x) => `${x.role} (${x.scope === null ? "the whole workspace" : scopeText(x.scope, en)})`).join("; ") || "none"}`);
  }
  lines.push(`Roles now: ${me.roles.map((x) => `${x.role} (${scopeText(x.scope, en)})`).join("; ") || "none"}`);
  lines.push(`When: ${r.at.toISOString()}`);
  return lines.join("\n");
}
