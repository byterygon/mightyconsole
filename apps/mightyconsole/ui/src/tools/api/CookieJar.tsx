// The cookie jar of one environment (DOC-30 §3.16, OQ 24, OQ 78; mockup s-cookies): my cookies for
// this API, kept in memory for the open connection and sent back by domain and path; values shown
// to their person (OQ 78, decided 2026-12-12). Edit changes a value, Delete one cookie, Clear all
// the environment's.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiCookie } from "@/gen/api";
import { Delete, Edit } from "@/lib/icons";

const keyOf = (c: ApiCookie) => `${c.name} ${c.domain} ${c.path}`;

/** A cookie's name, with the domain and path it is sent to beneath. */
export function CookieName({ cookie }: { cookie: ApiCookie }) {
  const { t } = useTranslation("api");
  return (
    <span className="flex flex-col">
      <span className="font-mono">{cookie.name}</span>
      <span className="font-mono text-caption-1 text-fg-muted" title={t(($) => $.response.domainPath)}>
        {cookie.domain}
        {cookie.path}
      </span>
    </span>
  );
}

export function CookieJar({ client, connId, env, envName, version }: {
  client: MightyClient;
  connId: string;
  /** The environment's id. */
  env: string;
  envName: string;
  /** Changes with each response, so the jar is read again. */
  version: unknown;
}) {
  const { t } = useTranslation("api");
  const [cookies, setCookies] = useState<ApiCookie[] | null>(null);
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (work: () => Promise<ApiCookie[] | null>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      if (next) setCookies(next);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void run(async () => (await client.api.cookies.list({ connId, environment: env })).cookies);
  }, [client, connId, env, version, run]);

  const save = async (c: ApiCookie, value: string) => {
    if (await run(async () => (await client.api.cookies.set({ connId, environment: env, cookie: { ...c, value } })).cookies)) setEditing(null);
  };
  const remove = (c: ApiCookie | null) =>
    run(async () => {
      await client.api.cookies.delete({ connId, environment: env, name: c?.name ?? null, domain: c?.domain ?? null, path: c?.path ?? null });
      return (await client.api.cookies.list({ connId, environment: env })).cookies;
    });

  return (
    <div className="flex flex-col gap-stack-sm" data-testid="cookie-jar">
      <div className="flex items-center gap-inline-sm">
        <span className="text-body-1-strong">{t(($) => $.response.jar, { env: envName })}</span>
        <InfoHint label={t(($) => $.response.jar, { env: envName })}>{t(($) => $.response.jarLine)}</InfoHint>
        <span className="flex-1" />
        <Button size="small" appearance="subtle" disabled={busy || !cookies || cookies.length === 0} onClick={() => void remove(null)}>
          <Icon icon={Delete} /> {t(($) => $.response.clearAll)}
        </Button>
      </div>
      {cookies && cookies.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.response.jarEmpty, { env: envName })}</p> : null}
      {cookies && cookies.length > 0 ? (
        <Table aria-label={t(($) => $.response.jar, { env: envName })}>
          <TableHeader>
            <TableRow>
              <TableHead>{t(($) => $.response.name)}</TableHead>
              <TableHead>{t(($) => $.response.value)}</TableHead>
              <TableHead>
                <span className="sr-only">{t(($) => $.response.actions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cookies.map((c) => {
              const key = keyOf(c);
              const open = editing?.key === key;
              return (
                <TableRow key={key}>
                  <TableCell>
                    <CookieName cookie={c} />
                  </TableCell>
                  <TableCell className="font-mono break-all whitespace-normal">
                    {open ? (
                      <Input
                        aria-label={t(($) => $.response.valueOf, { name: c.name })}
                        className="font-mono"
                        value={editing.value}
                        onValueChange={(value) => setEditing({ key, value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void save(c, editing.value);
                          if (e.key === "Escape") setEditing(null);
                        }}
                      />
                    ) : (
                      c.value
                    )}
                  </TableCell>
                  <TableCell className="text-end whitespace-nowrap">
                    {open ? (
                      <>
                        <Button size="small" appearance="primary" loading={busy} onClick={() => void save(c, editing.value)}>
                          {t(($) => $.response.saveCookie)}
                        </Button>
                        <Button size="small" appearance="subtle" onClick={() => setEditing(null)}>
                          {t(($) => $.response.cancel)}
                        </Button>
                      </>
                    ) : (
                      <>
                        <IconButton size="small" appearance="subtle" aria-label={t(($) => $.response.editCookie, { name: c.name })} onClick={() => setEditing({ key, value: c.value })} disabled={busy}>
                          <Icon icon={Edit} />
                        </IconButton>
                        <IconButton size="small" appearance="subtle" aria-label={t(($) => $.response.deleteCookie, { name: c.name })} onClick={() => void remove(c)} disabled={busy}>
                          <Icon icon={Delete} />
                        </IconButton>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
      {error ? <p className="text-caption-1 text-danger-fg">{error}</p> : null}
    </div>
  );
}
