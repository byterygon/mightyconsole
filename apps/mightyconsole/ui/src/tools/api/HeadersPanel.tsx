// A request's headers (TSK-396; mockup api-request p-headers): my own, and those a send adds, each
// with where it comes from. A credential is never shown, only that one is sent.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Checkbox } from "@/components/ui/checkbox";
import type { ApiAuthChoice, ApiBody, ApiHeaderValue, ApiMineSecret } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { useScheme } from "./AuthPanel";
import { type Environment, PARTS, extraSchemesOf, partSecret, schemeSecret } from "./profile";
import { HEADER_NAMES, Rows } from "./Rows";

/** The header the scheme's credential goes in; null when it goes elsewhere, as an API key in the query does. */
function useCredentialHeader(client: MightyClient, connId: string, profile: ProfileRecord, scheme: string | null): string | null {
  const [found, setFound] = useState<{ scheme: string; header: string | null } | null>(null);
  const extra = extraSchemesOf(profile.fields).some((x) => x.name === scheme);
  useEffect(() => {
    if (!scheme || extra) return;
    let gone = false;
    client.api.spec
      .schema({ connId, ref: "#/components/securitySchemes", version: null })
      .then((s) => (s.value as Record<string, { type?: string; in?: string; name?: string }> | null)?.[scheme])
      .catch(() => undefined)
      .then((def) => !gone && setFound({ scheme, header: def?.type !== "apiKey" ? "Authorization" : def.in === "header" ? (def.name ?? null) : null }));
    return () => {
      gone = true;
    };
  }, [client, connId, scheme, extra]);
  if (!scheme) return null;
  return extra ? "Authorization" : found?.scheme === scheme ? found.header : null;
}

export function HeadersPanel({ client, connId, profile, env, headers, onChange, folder, body, auth, inheritedAuth, operation, mine }: {
  client: MightyClient;
  connId: string;
  profile: ProfileRecord;
  env: Environment | undefined;
  headers: readonly ApiHeaderValue[];
  onChange: (headers: ApiHeaderValue[]) => void;
  /** What the folders give, the nearest first. */
  folder: readonly ApiHeaderValue[];
  body: ApiBody | null | undefined;
  auth: ApiAuthChoice;
  inheritedAuth: ApiAuthChoice | undefined;
  operation?: unknown;
  mine: readonly ApiMineSecret[];
}) {
  const { t } = useTranslation("api");
  const { scheme } = useScheme({ client, connId, profile, auth, inherited: inheritedAuth, operation });
  const credential = useCredentialHeader(client, connId, profile, scheme);
  const extra = extraSchemesOf(profile.fields).find((x) => x.name === scheme);
  const field = env && scheme ? (extra ? partSecret(env.id, scheme, PARTS[extra.type][0]!.part) : schemeSecret(env.id, scheme)) : null;
  const hasValue = field !== null && (mine.some((m) => m.field === field) || (profile.storedSecrets ?? []).includes(field));

  const same = (name: string) => (h: { name: string }) => h.name.toLowerCase() === name.toLowerCase();
  const given: ApiHeaderValue[] = [];
  const seen: { name: string }[] = [...headers];
  for (const h of folder) {
    if (seen.some(same(h.name))) continue;
    seen.push(h);
    if (!h.off) given.push(h);
  }
  const media = body?.graphql ? "application/json" : body?.mediaType;
  const own = (name: string) => headers.some((h) => !h.off && same(name)(h));
  const added: { name: string; value: string; from: string; folder?: ApiHeaderValue }[] = [
    ...(credential && hasValue ? [{ name: credential, value: "•••", from: t(($) => $.request.auth) }] : []),
    ...(media ? [{ name: "Content-Type", value: media, from: t(($) => $.request.body) }] : []),
    ...given.map((h) => ({ name: h.name, value: h.value, from: t(($) => $.rows.fromFolder), folder: h })),
    ...(env ? [{ name: "Host", value: hostOf(env.baseUrl), from: t(($) => $.rows.always) }] : []),
    ...(own("User-Agent") || given.some(same("User-Agent")) ? [] : [{ name: "User-Agent", value: "Mightyconsole", from: t(($) => $.rows.always) }]),
    ...(body ? [{ name: "Content-Length", value: t(($) => $.rows.counted), from: t(($) => $.rows.always) }] : []),
  ];
  return (
    <div className="flex flex-col gap-stack-lg">
      <Rows label={t(($) => $.request.headers)} title={t(($) => $.rows.own)} rows={headers} onChange={onChange} addLabel={t(($) => $.request.addHeader)} suggestions={HEADER_NAMES} />
      <div className="flex flex-col gap-stack-xs">
        <table className="w-full" aria-label={t(($) => $.rows.added)}>
          <thead>
            <tr className="text-caption-1 text-fg-muted">
              <th className="w-icon-lg" />
              <th className="pe-inline-md text-start text-caption-1-strong">{t(($) => $.rows.added)}</th>
              <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colValue)}</th>
              <th className="text-start font-normal">{t(($) => $.rows.from)}</th>
            </tr>
          </thead>
          <tbody>
            {added.map((h) => (
              <tr key={`${h.from} ${h.name}`} className="border-b border-border-subtle text-body-1">
                <td className="py-stack-xs pe-inline-sm align-middle leading-none">
                  {h.folder ? <Checkbox checked aria-label={t(($) => $.rows.send, { name: h.name })} onCheckedChange={() => onChange([...headers, { ...h.folder!, off: true }])} /> : null}
                </td>
                <td className="py-stack-xs pe-inline-md font-mono wrap-anywhere">{h.name}</td>
                <td className="py-stack-xs pe-inline-md font-mono text-fg-muted wrap-anywhere">{h.value}</td>
                <td className="py-stack-xs text-fg-muted">{h.from}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-caption-1 text-fg-muted">{t(($) => $.rows.addedLine)}</p>
      </div>
    </div>
  );
}

const hostOf = (base: string) => {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
};
