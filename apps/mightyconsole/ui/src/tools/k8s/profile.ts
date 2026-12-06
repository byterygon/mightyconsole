// The Kubernetes profile (DOC-21 §8.1): one kubeconfig (`secrets.kubeconfig`, write-only, Open
// question 87), the contexts the tree shows (`fields.contexts`, all when empty), the default one,
// the last namespace per context, and the exec plugin switch (a host-access field: saving it on
// needs profiles.hostAccess; exec plugins do not run in v0.1 either way, Open question 89).
import { i18n } from "@/i18n/i18n";
import type { AuthKind } from "@/gen/api";
import type { ProfileSchema } from "../types";

/** The largest kubeconfig the server takes (`tools/k8s/kubeconfig.rs` `MAX_KUBECONFIG`). */
export const MAX_KUBECONFIG = 1024 * 1024;

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { contexts: [], defaultContext: "", namespaces: {}, allowExecPlugins: false }, secrets: {}, extras: { pinnedResources: [] } }),
  validate(record) {
    const errors: Record<string, string> = {};
    const kubeconfig = record.secrets["kubeconfig"];
    if (typeof kubeconfig === "string" && kubeconfig.length > MAX_KUBECONFIG) errors["kubeconfig"] = i18n.t(($) => $.form.tooBig, { ns: "k8s", kib: MAX_KUBECONFIG / 1024 });
    return errors;
  },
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
