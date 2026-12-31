// A saved query that no longer fits the schema (DOC-41 §5.1; mockup api-protocols g-unfit): it is never
// rewritten and can still be sent; the banner names what does not fit and leads to the change.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { versionThatChanged } from "./graphql-schema";
import type { GraphqlSpot } from "./GraphqlPanel";
import { useApiState } from "./state";

/** Places named in the banner; the editor marks the others. */
const NAMED = 3;

export function GraphqlMisfit({ client, connId, request, onSpot, onChange }: { client: MightyClient; connId: string; request: string; onSpot(at: GraphqlSpot): void; onChange(version: number | undefined): void }) {
  const { t } = useTranslation("api");
  const { misfits } = useApiState(connId).graphql;
  const [busy, setBusy] = useState(false);
  const places = misfits?.requests.find((m) => m.request === request)?.places ?? [];
  const first = places[0];
  if (!misfits || !first) return null;
  const show = async () => {
    setBusy(true);
    onChange(await versionThatChanged(client, connId, places.map((p) => p.name)));
    setBusy(false);
  };
  return (
    <Alert intent="warning" data-testid="misfit">
      <AlertTitle>{t(($) => $.graphql.misfitTitle)}</AlertTitle>
      <AlertDescription className="wrap-anywhere">
        {places.slice(0, NAMED).map(({ line, column, name, why }) => (
          <span key={`${line} ${column} ${name}`} className="block">
            {why === "gone" ? t(($) => $.graphql.misfitGone, { name, version: misfits.version, line }) : why === "missing" ? t(($) => $.graphql.misfitMissing, { name, version: misfits.version, line }) : t(($) => $.graphql.misfitType, { name, version: misfits.version, line })}
          </span>
        ))}
        {places.length > NAMED ? <span className="block">{t(($) => $.graphql.moreErrors, { count: places.length - NAMED })}</span> : null}
      </AlertDescription>
      <AlertActions>
        <Button size="small" appearance="secondary" onClick={() => onSpot({ line: first.line, column: first.column })}>
          {t(($) => $.graphql.show)}
        </Button>
        <Button size="small" appearance="secondary" loading={busy} onClick={() => void show()}>
          {t(($) => $.graphql.showChange)}
        </Button>
      </AlertActions>
    </Alert>
  );
}
