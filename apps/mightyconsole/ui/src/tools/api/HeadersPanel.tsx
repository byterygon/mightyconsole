// A request's headers (TSK-396, TSK-397; mockup api-request p-headers): my own, and those a send adds,
// as the server would add them now, each with where it comes from. A tick leaves one out. A secret is
// never shown: the server masks it.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Checkbox } from "@/components/ui/checkbox";
import type { ApiAddedHeader, ApiHeaderValue, ApiItemDraft } from "@/gen/api";
import type { DescribedError } from "../types";
import { HEADER_NAMES, Rows } from "./Rows";
import { withSettings } from "./settings";
import { withoutBlank } from "./row-text";

/** Typing waits this long before the headers are asked for again. */
const PAUSE_MS = 300;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface Line extends ApiAddedHeader {
  off?: boolean;
}

export function HeadersPanel({ client, connId, env, variables, draft, onChange, folder, note }: {
  client: MightyClient;
  connId: string;
  env: string | undefined;
  /** What the variables hold: a change asks again. */
  variables: unknown;
  draft: ApiItemDraft;
  onChange: (draft: ApiItemDraft) => void;
  /** What the folders give, the nearest first. */
  folder: readonly ApiHeaderValue[];
  note: (e: unknown) => DescribedError;
}) {
  const { t } = useTranslation("api");
  const [got, setGot] = useState<{ added: ApiAddedHeader[] } | { error: string } | null>(null);
  const { etag: _etag, ...request } = withoutBlank(draft) as ApiItemDraft & { etag?: string };
  const asked = useRef({ request, note });
  asked.current = { request, note };
  const key = JSON.stringify([request, variables]);
  useEffect(() => {
    if (!env) return setGot(null);
    let gone = false;
    const timer = setTimeout(() => {
      client.api.send
        .preview({ connId, environment: env, request: asked.current.request })
        .then((out) => !gone && setGot(out))
        .catch((e: unknown) => !gone && setGot({ error: asked.current.note(e).title }));
    }, PAUSE_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [client, connId, env, key]);

  const leaveOut = draft.settings?.leaveOut ?? [];
  const lines: Line[] = got && "added" in got ? [...got.added] : [];
  for (const name of leaveOut) if (!lines.some((l) => same(l.name, name))) lines.push({ name, from: same(name, "Content-Type") ? "body" : "server", off: true });
  if (draft.settings?.cookies === false) lines.push({ name: "Cookie", from: "cookies", off: true });

  const from = (l: Line) => {
    switch (l.from) {
      case "folder":
        return t(($) => $.rows.fromFolder);
      case "credential":
        return t(($) => $.request.auth);
      case "body":
        return t(($) => $.request.body);
      case "cookies":
        return t(($) => $.rows.fromCookies);
      case "server":
        return same(l.name, "User-Agent") ? t(($) => $.rows.always) : t(($) => $.rows.needed);
    }
  };
  /** The draft with the line sent or not; undefined when that is not the request's to choose. */
  const tick = (l: Line): ApiItemDraft | undefined => {
    const on = l.off === true;
    if (l.from === "folder") {
      const given = folder.find((h) => same(h.name, l.name));
      return given && { ...draft, headers: [...draft.headers, { ...given, off: true }] };
    }
    if (l.from === "cookies") return withSettings(draft, { cookies: on });
    if (l.from === "body" || same(l.name, "User-Agent")) return withSettings(draft, { leaveOut: on ? leaveOut.filter((n) => !same(n, l.name)) : [...leaveOut, l.name] });
    return undefined;
  };
  return (
    <div className="flex flex-col gap-stack-lg">
      <Rows label={t(($) => $.request.headers)} title={t(($) => $.rows.own)} rows={draft.headers} onChange={(headers) => onChange({ ...draft, headers })} addLabel={t(($) => $.request.addHeader)} suggestions={HEADER_NAMES} />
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
            {lines.map((l) => {
              const next = tick(l);
              return (
                <tr key={`${l.from} ${l.name}`} className="border-b border-border-subtle text-body-1">
                  <td className="py-stack-xs pe-inline-sm align-middle leading-none">
                    <Checkbox checked={!l.off} disabled={!next} aria-label={t(($) => $.rows.send, { name: l.name })} onCheckedChange={() => next && onChange(next)} />
                  </td>
                  <td className={`py-stack-xs pe-inline-md font-mono wrap-anywhere ${l.off ? "text-fg-muted" : ""}`}>{l.name}</td>
                  <td className="py-stack-xs pe-inline-md font-mono text-fg-muted wrap-anywhere">{l.off ? t(($) => $.rows.notSent) : (l.value ?? t(($) => $.rows.counted))}</td>
                  <td className="py-stack-xs text-fg-muted">{from(l)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!env ? <p className="text-body-1 text-fg-muted">{t(($) => $.request.noEnvironment)}</p> : null}
        {got && "error" in got ? (
          <p role="status" className="text-body-1 text-warning-fg" data-testid="headers-unknown">
            {t(($) => $.rows.unknown, { why: got.error })}
          </p>
        ) : null}
        <p className="text-caption-1 text-fg-muted">{t(($) => $.rows.addedLine)}</p>
      </div>
    </div>
  );
}
