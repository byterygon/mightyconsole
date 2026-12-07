// Proxies (DOC-23 §8.1, TSK-117; DOC-29): an HTTP CONNECT or SOCKS5 proxy with its login, a thing of
// the connection tree that other things are reached from. They live on the server (`proxies.*`),
// the password write-only; this module keeps the list the server answered, so Settings → Network
// and every form's Reached from read the same one, and reloads it when the server says a proxy
// or an SSH host changed.
import type { TFunction } from "i18next";
import { useSyncExternalStore } from "react";
import type { MightyClient } from "@/app/client";
import { formatFor } from "@/i18n/format";
import { formatLocaleOf, i18n } from "@/i18n/i18n";
import { type OwnerKey, PERSONAL, ownerKey, ownerWire } from "@/app/workspaces/owners";
import { type LineDraft, changesWay, directDraft, draftOfLine, lineInput } from "./tree";
import type { ProxyFields, ProxyKind, ProxyView } from "@/gen/api";

function store<T extends { id: string; name: string }>() {
  let items: readonly T[] = [];
  let loaded = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of listeners) l();
  };
  return {
    get: () => items,
    loaded: () => loaded,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(next: readonly T[]) {
      items = [...next].sort((a, b) => formatFor(formatLocaleOf(i18n.language)).compare(a.name, b.name));
      loaded = true;
      notify();
    },
    put(item: T) {
      this.publish([...items.filter((i) => i.id !== item.id), item]);
    },
    drop(id: string) {
      this.publish(items.filter((i) => i.id !== id));
    },
    reset(list: readonly T[]) {
      items = list;
      loaded = list.length > 0;
      notify();
    },
  };
}

const proxyStore = store<ProxyView>();

/** The proxies as last read. */
export const proxies = (): readonly ProxyView[] => proxyStore.get();

/** The proxies, re-rendering when they change. */
export function useProxies(): readonly ProxyView[] {
  return useSyncExternalStore(proxyStore.subscribe.bind(proxyStore), proxyStore.get, proxyStore.get);
}

export function proxyById(id: string | undefined | null): ProxyView | undefined {
  return id ? proxyStore.get().find((p) => p.id === id) : undefined;
}

/** Reads the proxies again. */
export async function reloadProxies(client: MightyClient): Promise<void> {
  proxyStore.publish((await client.proxies.list({})).proxies);
}

/** Forgets the list (sign-out, tests). */
export function resetProxies(list: readonly ProxyView[] = []) {
  proxyStore.reset(list);
}

// ---- labels ------------------------------------------------------------------------------------

function hopKind(kind: string): string {
  switch (kind) {
    case "httpConnect":
      return "HTTP CONNECT";
    case "socks5":
      return "SOCKS5";
    case "ssh":
      return "SSH";
    case "sshCommand":
      return i18n.t(($) => $.method.sshCommand, { ns: "network" });
    case "command":
      return i18n.t(($) => $.method.command, { ns: "network" });
    default:
      return kind;
  }
}

/** "Hop 2, SSH bastion.prod:22" (an error's or a line's node). */
export function hopTitle(hop: { index: number; kind: string; label: string }): string {
  if (hop.kind === "target") return i18n.t(($) => $.hop.target, { ns: "network", label: hop.label });
  return i18n.t(($) => $.hop.title, { ns: "network", n: hop.index + 1, kind: hopKind(hop.kind), label: hop.label });
}

export function proxyUrl(fields: Pick<ProxyFields, "kind" | "tls" | "host" | "port">): string {
  const scheme = fields.kind === "socks5" ? "socks5" : fields.tls ? "https" : "http";
  const host = fields.host.includes(":") ? `[${fields.host}]` : fields.host;
  return `${scheme}://${host}:${fields.port}`;
}

// ---- proxies -----------------------------------------------------------------------------------------

export interface ProxyDraft {
  name: string;
  kind: ProxyKind;
  tls: boolean;
  host: string;
  port: string;
  username: string;
  /** Typed; empty keeps the stored one. */
  password: string;
  caPem: string;
  owner: OwnerKey;
  /** Its Reached from (DOC-29). */
  line: LineDraft;
}

export const DEFAULT_PROXY_PORT: Record<ProxyKind, number> = { httpConnect: 3128, socks5: 1080 };

export function emptyProxyDraft(kind: ProxyKind = "httpConnect"): ProxyDraft {
  return { name: "", kind, tls: false, host: "", port: "", username: "", password: "", caPem: "", owner: PERSONAL, line: directDraft() };
}

export function proxyDraftOf(view: ProxyView): ProxyDraft {
  const f = view.fields;
  return { name: view.name, kind: f.kind, tls: f.tls, host: f.host, port: String(f.port), username: f.username ?? "", password: "", caPem: f.caPem ?? "", owner: ownerKey(view.owner), line: draftOfLine(view.line) };
}

export type ProxyErrors = Partial<Record<"name" | "host" | "port" | "username" | "caPem", string>>;

export function validateProxy(t: TFunction<"network">, d: ProxyDraft): ProxyErrors {
  const errors: ProxyErrors = {};
  if (d.name.trim() === "") errors.name = t(($) => $.proxy.invalid.name);
  const host = d.host.trim();
  if (host === "") errors.host = t(($) => $.proxy.invalid.host);
  else if (/\s|@|\/|:\/\//.test(host)) errors.host = t(($) => $.proxy.invalid.hostOnly);
  if (d.port.trim() !== "" && !(/^\d+$/.test(d.port.trim()) && Number(d.port) >= 1 && Number(d.port) <= 65535)) errors.port = t(($) => $.proxy.invalid.port);
  if (d.kind === "httpConnect" && d.username.includes(":")) errors.username = t(($) => $.proxy.invalid.username);
  if (d.caPem.trim() !== "" && !d.caPem.includes("-----BEGIN CERTIFICATE-----")) errors.caPem = t(($) => $.proxy.invalid.ca);
  return errors;
}

export function proxyFieldsOf(d: ProxyDraft): ProxyFields {
  return {
    kind: d.kind,
    host: d.host.trim(),
    port: d.port.trim() === "" ? DEFAULT_PROXY_PORT[d.kind] : Number(d.port),
    tls: d.kind === "httpConnect" && d.tls,
    username: d.username.trim() === "" ? null : d.username.trim(),
    caPem: d.kind === "httpConnect" && d.tls && d.caPem.trim() !== "" ? d.caPem : null,
  };
}

/** Whether saving the draft changes the way to what is reached through the proxy (the impact check). */
export function proxyChangesBelow(d: ProxyDraft, base: ProxyView): boolean {
  const f = proxyFieldsOf(d);
  // What the server counts as another way (`update_proxy`).
  return changesWay(base.line, d.line) || f.kind !== base.fields.kind || f.tls !== base.fields.tls || f.host.toLowerCase() !== base.fields.host.toLowerCase() || f.port !== base.fields.port;
}

export async function saveProxy(client: MightyClient, d: ProxyDraft, base?: ProxyView, impactSeen?: number): Promise<ProxyView> {
  const fields = proxyFieldsOf(d);
  const password = d.password === "" ? null : d.password;
  const line = !base || changesWay(base.line, d.line) ? { line: lineInput(d.line) } : {};
  const saved = base
    ? (await client.proxies.update({ id: base.id, etag: base.etag, name: d.name.trim(), fields, password, ...line, ...(impactSeen !== undefined ? { impactSeen } : {}) })).proxy
    : await client.proxies.create({ name: d.name.trim(), owner: ownerWire(d.owner), fields, password, ...line });
  proxyStore.put(saved);
  return saved;
}

export async function deleteProxy(client: MightyClient, proxy: ProxyView): Promise<void> {
  await client.proxies.delete({ id: proxy.id, name: proxy.name });
  proxyStore.drop(proxy.id);
}
