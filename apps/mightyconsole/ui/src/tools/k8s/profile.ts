// The Kubernetes profile (DOC-21 §8.1): one kubeconfig (`secrets.kubeconfig`, write-only, Open
// question 87), the contexts the tree shows (`fields.contexts`, all when empty), the default one,
// the last namespace per context, and the exec plugin switch (a host-access field: saving it on
// needs profiles.hostAccess; exec plugins do not run in v0.1 either way, Open question 89).
import { i18n } from "@/i18n/i18n";
import type { AuthKind } from "@/gen/api";
import type { FieldErrors, ProfileSchema } from "../types";

/** The largest kubeconfig the server takes (`tools/k8s/kubeconfig.rs` `MAX_KUBECONFIG`). */
export const MAX_KUBECONFIG = 1024 * 1024;

// A credential's key in a kubeconfig: certificates and keys (`*-data`), tokens, passwords, secrets.
const CREDENTIAL = /^[ \t]*(?:-[ \t]+)?(?:[\w.-]*-data|[\w-]*token|password|[\w-]*secret)[ \t]*:[ \t]*/gm;

/**
 * Where the credential values of a kubeconfig are, as the editor's concealed ranges (DOC-21 OQ 95):
 * each one drawn as "•••• <size>" until Show credentials.
 * shortcut: one-line values only; a block scalar (`token: |`) stays shown, rare in kubeconfigs.
 */
export function credentialRanges(text: string): { start: number; end: number; label: string }[] {
  const out: { start: number; end: number; label: string }[] = [];
  for (const m of text.matchAll(CREDENTIAL)) {
    const start = m.index + m[0].length;
    const lineEnd = text.indexOf("\n", start);
    const end = (lineEnd < 0 ? text.length : lineEnd) - (text[lineEnd - 1] === "\r" ? 1 : 0);
    const value = text.slice(start, end).trimEnd();
    if (value === "" || value.startsWith("|") || value.startsWith(">")) continue;
    out.push({ start, end: start + value.length, label: `•••• ${value.length < 1024 ? `${value.length} B` : `${(value.length / 1024).toFixed(1)} KiB`}` });
  }
  return out;
}

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { contexts: [], defaultContext: "", namespaces: {}, allowExecPlugins: false }, secrets: {}, extras: { pinnedResources: [] } }),
  validate(record) {
    const errors: Record<string, string> = {};
    const kubeconfig = record.secrets["kubeconfig"];
    if (typeof kubeconfig === "string" && kubeconfig.length > MAX_KUBECONFIG) errors["kubeconfig"] = i18n.t(($) => $.form.tooBig, { ns: "k8s", kib: MAX_KUBECONFIG / 1024 });
    return errors;
  },
  typing: (_fields, secrets): FieldErrors => (typeof secrets["kubeconfig"] === "string" && secrets["kubeconfig"].length > MAX_KUBECONFIG ? { kubeconfig: i18n.t(($) => $.form.tooBig, { ns: "k8s", kib: MAX_KUBECONFIG / 1024 }) } : {}),
  migrations: {},
};

/** The last namespace chosen in `context`, else `fallback` (the context's own). */
export function namespaceOf(fields: Record<string, unknown>, context: string, fallback: string): string {
  const all = fields["namespaces"];
  const chosen = typeof all === "object" && all !== null ? (all as Record<string, unknown>)[context] : undefined;
  return typeof chosen === "string" ? chosen : fallback;
}

/** How a context's user signs in, in the UI's language. */
export function authLabel(kind: AuthKind): string {
  switch (kind) {
    case "token":
      return i18n.t(($) => $.auth.token, { ns: "k8s" });
    case "clientCert":
      return i18n.t(($) => $.auth.clientCert, { ns: "k8s" });
    case "basic":
      return i18n.t(($) => $.auth.basic, { ns: "k8s" });
    case "exec":
      return i18n.t(($) => $.auth.exec, { ns: "k8s" });
    case "authProvider":
      return i18n.t(($) => $.auth.authProvider, { ns: "k8s" });
    case "none":
      return i18n.t(($) => $.auth.none, { ns: "k8s" });
  }
}

/** A built-in tree group's name, in the UI's language. */
export function groupName(id: "workloads" | "network" | "config" | "storage" | "cluster"): string {
  switch (id) {
    case "workloads":
      return i18n.t(($) => $.group.workloads, { ns: "k8s" });
    case "network":
      return i18n.t(($) => $.group.network, { ns: "k8s" });
    case "config":
      return i18n.t(($) => $.group.config, { ns: "k8s" });
    case "storage":
      return i18n.t(($) => $.group.storage, { ns: "k8s" });
    case "cluster":
      return i18n.t(($) => $.group.cluster, { ns: "k8s" });
  }
}
