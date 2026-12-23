// The map of a table (DOC-19 §5.3, TSK-74), from its Open map in the tree: PostGIS makes the tiles,
// so a table of any size draws what is in view. Only the shapes and the primary key travel; a
// row's other columns are read when its shape is picked. The map has database sessions of its own
// on the server (`db.map.openTable`), which end with the tab.
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Page, PageHeader } from "@/app/page";
import { DisconnectedState, ErrorState } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { describeError } from "@/app/messages";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { ToolbarButton } from "@/components/ui/toolbar";
import type { DbMapRow, DbMapTable } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Globe } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { PanelState } from "./analysis";
import { readTableMap, tableMapPlace } from "./map-place";
import { MapFrame, MapPopup } from "./MapPanel";
import type { MapView } from "./map-view";
import type { OpenTable } from "./table-tiles";
import { openTable } from "./tree";

/** The server's cut of a value: one character more says that there is more. */
const VALUE_TEXT = 200;

export function MapTab(props: TabProps) {
  const { connId, profile, tab } = props;
  // The map before, closed: a connection keeps few open, so the next one waits for its place.
  const closed = useRef<Promise<unknown>>(Promise.resolve());
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const { schema, table } = readTableMap(tab.params);
  return <TableMap key={JSON.stringify([connId, schema, table])} {...props} connId={connId} closed={closed} />;
}

function TableMap({ tab, profile, connId, closed, client, note, navigate, openTab, go }: TabProps & { connId: string; closed: RefObject<Promise<unknown>> }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const toast = useToast();
  const place = readTableMap(tab.params);
  const { schema, table } = place;
  // The place's column, and the one chosen here since (a screen without the shell keeps only that).
  const [chosen, setChosen] = useState({ from: place.column, column: place.column });
  const column = chosen.from === place.column ? chosen.column : place.column;

  // ---- The map's sessions on the server ----
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<DbMapTable | null>(null);
  const [failure, setFailure] = useState<DescribedError | null>(null);
  const noted = useRef(note);
  noted.current = note;
  useEffect(() => {
    let live = true;
    const opening = closed.current.then(() => (live ? client.db.map.openTable({ connId, schema, table, column: column ?? null }) : null));
    opening.then(
      (answer) => {
        if (!live || !answer) return;
        setOpened(answer);
        setFailure(null);
      },
      (e: unknown) => live && setFailure(noted.current(e)),
    );
    return () => {
      live = false;
      // One that answers after the tab has gone is closed as well; a connection that has ended closed it.
      closed.current = opening.then((answer) => (answer?.mapId === undefined ? undefined : client.db.map.closeTable({ connId, mapId: answer.mapId }))).catch(() => undefined);
    };
  }, [client, connId, closed, schema, table, column, attempt]);
  const again = () => setAttempt((n) => n + 1);
  const map = opened?.mapId !== undefined && !opened.empty ? (opened as OpenTable) : null;

  const [popup] = useState(() => document.createElement("div"));
  const [view, setView] = useState<MapView | null>(null);
  const [tiles, setTiles] = useState<{ full: boolean; error: unknown }>({ full: false, error: null });
  const [picked, setPicked] = useState<{ mapId: string; key: string[] } | null>(null);
  const shown = picked && picked.mapId === map?.mapId ? picked.key : null;
  useEffect(() => {
    if (map) view?.setTable(map, { map: client.db.map, connId });
  }, [view, map, client, connId]);
  useEffect(() => {
    if (map) view?.selectKey(shown);
  }, [view, map, shown]);

  const rows = (
    <Button appearance="secondary" onClick={(e) => linkTo({ openTab, ...(go ? { go } : {}) })(openTable(schema, table), e)}>
      {t(($) => $.tableMap.openRows)}
    </Button>
  );
  const facts = [profile.name, schema, ...(opened?.column === undefined ? [] : [opened.column]), ...(opened && opened.srid !== 0 ? [`EPSG:${opened.srid}`] : [])];
  const header = <PageHeader title={t(($) => $.tableMap.title, { name: table })} subtitle={facts.join(" · ")} actions={rows} />;

  if (!opened)
    return (
      <Page>
        {header}
        {failure ? (
          <div className="p-inset-lg">
            <ErrorState error={failure} onRetry={again} onRefresh={again} />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <Spinner label={t(($) => $.tableMap.opening)} />
          </div>
        )}
      </Page>
    );

  const problem = opened.problem;
  const why =
    problem === "noPostgis"
      ? { title: t(($) => $.tableMap.noPostgis), text: t(($) => $.tableMap.noPostgisHint) }
      : problem === "oldPostgis"
        ? { title: t(($) => $.tableMap.oldPostgis, { version: opened.postgis ?? "" }), text: t(($) => $.tableMap.oldPostgisHint) }
        : problem === "noColumn"
          ? { title: t(($) => $.tableMap.noColumn), text: t(($) => $.tableMap.noColumnHint) }
          : problem === "noSrid"
            ? { title: t(($) => $.tableMap.noSrid), text: t(($) => $.tableMap.noSridHint, { column: opened.column ?? "" }) }
            : opened.empty
              ? { title: t(($) => $.map.nothing), text: t(($) => $.tableMap.emptyHint, { column: opened.column ?? "" }) }
              : null;
  const none = why && <PanelState icon={<Icon icon={Globe} />} title={why.title} text={why.text} />;
  // Without another column to choose, there is no map to show.
  if (none && opened.columns.length < 2)
    return (
      <Page>
        {header}
        {none}
      </Page>
    );
  const failed = tiles.error === null ? null : describeError(tiles.error);

  return (
    <Page>
      {header}
      <div className="flex min-h-0 flex-1 flex-col pt-stack-md" data-testid="db-table-map">
        {/* It holds the choice of another column, which may have what this one has not. */}
        <MapFrame
          testId="db-table-map-canvas"
          label={t(($) => $.tableMap.title, { name: table })}
          popup={popup}
          view={view}
          onView={setView}
          onPickKey={(key) => map && setPicked({ mapId: map.mapId, key })}
          onTiles={setTiles}
          server={{ map: client.db.map, connId }}
          columns={opened.columns.map((c) => ({ value: c, label: c }))}
          column={opened.column ?? ""}
          onColumn={(next) => {
            setChosen({ from: place.column, column: next });
            navigate?.(tableMapPlace({ schema, table, column: next }), { replace: true });
          }}
          tools={
            <ToolbarButton
              render={<Button appearance="subtle" size="small" />}
              disabled={!view || !map}
              onClick={() => {
                if (!view?.pickCentre()) toast.add({ type: "info", title: t(($) => $.tableMap.noneCentre) });
              }}
            >
              {t(($) => $.tableMap.pickCentre)}
            </ToolbarButton>
          }
          drawing={map ? false : null}
          cover={none && <div className="absolute inset-0 flex bg-canvas">{none}</div>}
          notices={
            <>
              {failure || (map && failed) ? (
                <Alert intent="danger" data-testid="db-table-map-failed">
                  <AlertTitle>{t(($) => $.tableMap.failed)}</AlertTitle>
                  <AlertDescription>
                    {(failure ?? failed)!.title}. {failed?.remoteCode === "57014" ? t(($) => $.tableMap.slowHint) : null}
                  </AlertDescription>
                  <AlertActions>
                    <Button size="small" appearance="secondary" onClick={again}>
                      {t(($) => $.error.tryAgain)}
                    </Button>
                  </AlertActions>
                </Alert>
              ) : null}
              {map && tiles.full ? (
                <Alert intent="info" data-testid="db-table-map-full">
                  <AlertTitle>{t(($) => $.tableMap.full)}</AlertTitle>
                  <AlertDescription>{t(($) => $.tableMap.fullHint)}</AlertDescription>
                </Alert>
              ) : null}
            </>
          }
          notes={opened.sridFromRows && map ? [t(($) => $.tableMap.sridFromRows, { srid: `EPSG:${opened.srid}` })] : []}
        />
      </div>
      {createPortal(
        map && shown ? (
          <ShapeRow
            key={JSON.stringify([map.mapId, shown])}
            names={map.key}
            values={shown}
            read={(signal) => client.db.map.row({ connId, mapId: map.mapId, key: shown }, { signal })}
            more={(count) => t(($) => $.tableMap.moreColumns, { count, n: f.count(count) })}
            onClose={() => {
              setPicked(null);
              // The button goes: the focus must not go with it.
              view?.focus();
            }}
          />
        ) : null,
        popup,
      )}
    </Page>
  );
}

/** The columns of a picked shape's row, read now. */
function ShapeRow({ names, values, read, more, onClose }: { names: readonly string[]; values: readonly string[]; read(signal: AbortSignal): Promise<DbMapRow>; more(count: number): string; onClose(): void }) {
  const { t } = useTranslation("db");
  const [row, setRow] = useState<DbMapRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const keyed = values.length > 0;
  useEffect(() => {
    const gone = new AbortController();
    if (keyed)
      read(gone.signal).then(setRow, (e: unknown) => {
        if (!gone.signal.aborted) setError(describeError(e).title);
      });
    return () => gone.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- another shape has another key, so another ShapeRow
  }, []);
  const cut = (text: string) => ([...text].length > VALUE_TEXT ? `${[...text].slice(0, VALUE_TEXT).join("")}…` : text);
  return (
    <MapPopup title={keyed ? names.map((name, i) => `${name} ${cut(values[i] ?? "")}`).join(", ") : t(($) => $.tableMap.shape)} fields={row?.fields.map((x) => ({ name: x.name, value: x.value === undefined ? null : cut(x.value) })) ?? []} more={row && row.more > 0 ? more(row.more) : null} onClose={onClose}>
      {!keyed ? (
        <p className="text-body-1 text-fg-muted">{t(($) => $.tableMap.noKey)}</p>
      ) : error !== null ? (
        <Alert intent="danger">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : !row ? (
        <Spinner size="sm" label={t(($) => $.tableMap.reading)} />
      ) : null}
    </MapPopup>
  );
}
