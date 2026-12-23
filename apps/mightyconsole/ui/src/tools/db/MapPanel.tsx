// A result's shapes on a map beside the grid (DOC-19 §5.2, §5.4; mockup databases-v02, m-*): the
// loaded rows' geometry, decoded in the Worker, over nothing or an offline basemap. The selected
// shape is the grid's selected row. MapLibre (map-view.ts) loads when the panel opens.
import { isRpcError } from "@byterygon/ambidex";
import type { ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Field, FieldDescription, FieldItem, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar";
import { type MightyClient, ServicesContext } from "@/app/client";
import { describeError } from "@/app/messages";
import type { DbBasemapFile, DbMapProblem, ToolError } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Add, ChevronDown, Dismiss, Globe, Subtract } from "@/lib/icons";
import { listProfiles } from "@/profiles/server";
import { PanelState, SidePanel, useAnalysis, useLoadedNote } from "./analysis";
import type { Basemap, TileServer } from "./basemap";
import { isMapSource } from "./map-source";
import type { MapView, MapViewOptions } from "./map-view";
import type { ShapesResult } from "./shapes";
import { transformSql } from "./sql";

/** What the server says of a PostGIS column: `geometry` or `geography` (TSK-66). */
const POSTGIS = "pg.postgis";
export const isShape = (field: ArrowField): boolean => field.metadata[POSTGIS] !== undefined;

/** The popup's rows, and the length of a value in it: the cell viewer has the rest. */
const POPUP_FIELDS = 30;
const POPUP_TEXT = 200;

/** The basemap the person chose holds for every result until the page closes; a File cannot be kept longer. */
let chosen: Basemap | null = null;

function hasWebGl2(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}

export interface MapPanelProps {
  stream: ArrowStream<unknown>;
  fields: readonly ArrowField[];
  rows: number;
  streaming: boolean;
  partial: boolean;
  /** The statement that gave the result. */
  statement: string | undefined;
  /** The grid's active row. */
  selected: number | null;
  onSelect(row: number, column: number): void;
  cellValue(row: number, column: number): string | null | undefined;
  onSql(sql: string): void;
  /** Where the MBTiles files are; `null` while not connected. */
  server: TileServer | null;
  /** The map of the whole table the statement started from (DOC-19 §5.2), offered when the result is over the cap. */
  tableMap?: { name: string; open(): void } | undefined;
  onClose(): void;
}

export function MapPanel({ stream, fields, rows, streaming, partial, statement, selected, onSelect, cellValue, onSql, server, tableMap, onClose }: MapPanelProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const shapes = fields.flatMap((x, i) => (isShape(x) ? [i] : []));
  const [picked, setPicked] = useState(shapes[0]!);
  const column = shapes.includes(picked) ? picked : shapes[0]!;
  // While rows arrive, the map is drawn again each time they have doubled, not twice a second.
  const upTo = streaming && rows > 0 ? 2 ** Math.floor(Math.log2(rows)) : rows;
  const answer = useAnalysis<ShapesResult>(stream, fields, { map: column }, upTo, streaming);
  const result = answer && "result" in answer ? answer.result : null;
  const { note, short } = useLoadedNote(result?.rows ?? rows, rows, partial);

  const [popup] = useState(() => document.createElement("div"));
  const [view, setView] = useState<MapView | null>(null);
  /** The row whose popup was closed. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (result) view?.setShapes(result);
  }, [view, result]);
  const open = selected !== null && dismissed !== selected;
  useEffect(() => {
    if (view && result) setShown(view.select(selected, open) && open);
  }, [view, result, selected, open]);

  const empty = result?.drawn === 0 || (rows === 0 && !streaming);
  const names = fields.map((x) => x.name);
  const name = names[column]!;
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  const other = result?.otherSrids.reduce((n, [, count]) => n + count, 0) ?? 0;
  const srids = result?.otherSrids.slice(0, 3).map(([srid]) => `EPSG:${srid}`).join(", ") ?? "";
  const notes: string[] = [];
  if (result) {
    if (result.empty > 0) notes.push(t(($) => $.map.empty, { count: result.empty, n: f.count(result.empty) }));
    if (result.noSrid > 0) notes.push(t(($) => $.map.noSrid, { count: result.noSrid, n: f.count(result.noSrid) }));
    if (result.curved > 0) notes.push(t(($) => $.map.curved, { count: result.curved, n: f.count(result.curved) }));
    if (result.outside > 0) notes.push(t(($) => $.map.outside, { count: result.outside, n: f.count(result.outside) }));
    if (result.damaged > 0) notes.push(t(($) => $.map.damaged, { count: result.damaged, n: f.count(result.damaged) }));
  }
  const others = shown && selected !== null ? fields.flatMap((x, i) => (isShape(x) ? [] : [{ name: x.name, value: cellValue(selected, i) }])) : [];

  return (
    <SidePanel testId="db-map" title={t(($) => $.map.title)} closeLabel={t(($) => $.map.close)} onClose={onClose} note={note} short={short} flush>
      <MapFrame
        testId="db-map-canvas"
        label={t(($) => $.map.label)}
        rowsStay
        popup={popup}
        view={view}
        onView={setView}
        onPick={(row) => {
          setDismissed(null);
          onSelect(row, column);
        }}
        server={server}
        columns={shapes.map((i) => ({ value: String(i), label: names[i]! }))}
        column={String(column)}
        onColumn={(v) => setPicked(Number(v))}
        drawing={!empty && !(answer && "error" in answer) ? !result : null}
        cover={
          answer && "error" in answer ? (
            <div className="absolute inset-0 flex flex-col justify-center bg-canvas p-inset-md">
              <Alert intent="danger">
                <AlertTitle>{t(($) => $.map.failed)}</AlertTitle>
                <AlertDescription className="font-mono">{answer.error}</AlertDescription>
              </Alert>
            </div>
          ) : empty ? (
            <div className="absolute inset-0 flex bg-canvas" data-testid="db-map-none">
              <PanelState icon={<Icon icon={Globe} />} title={t(($) => $.map.nothing)} />
            </div>
          ) : null
        }
        notes={notes}
      >
        {other > 0 ? (
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.map.srid, { count: other, n: f.count(other), srids })}</AlertTitle>
            <AlertDescription>{twice === undefined ? t(($) => $.map.sridHint) : t(($) => $.pivot.twice, { name: twice })}</AlertDescription>
            <AlertActions>
              <Button
                size="small"
                appearance="secondary"
                disabled={statement === undefined || twice !== undefined}
                onClick={() => statement !== undefined && onSql(transformSql({ statement, columns: names, geometry: name, geography: fields[column]!.metadata[POSTGIS] === "geography" }))}
              >
                {t(($) => $.map.transform)}
              </Button>
            </AlertActions>
          </Alert>
        ) : null}
        {result && result.capped > 0 ? (
          <Alert intent="info">
            <AlertTitle>{t(($) => $.map.capped, { count: result.drawn, n: f.count(result.drawn) })}</AlertTitle>
            <AlertDescription>{t(($) => $.map.cappedHint, { count: result.capped, n: f.count(result.capped) })}</AlertDescription>
            {tableMap ? (
              <AlertActions>
                <Button size="small" appearance="secondary" onClick={tableMap.open}>
                  {t(($) => $.tableMap.openOf, { name: tableMap.name })}
                </Button>
              </AlertActions>
            ) : null}
          </Alert>
        ) : null}
      </MapFrame>
      {createPortal(
        shown && selected !== null ? (
          <MapPopup
            title={t(($) => $.map.row, { n: f.count(selected + 1) })}
            fields={others.slice(0, POPUP_FIELDS)}
            more={others.length > POPUP_FIELDS ? t(($) => $.map.moreColumns, { count: others.length - POPUP_FIELDS, n: f.count(others.length - POPUP_FIELDS) }) : null}
            onClose={() => {
              setDismissed(selected);
              // The button goes: the focus must not go with it.
              view?.focus();
            }}
          />
        ) : null,
        popup,
      )}
    </SidePanel>
  );
}

export interface MapFrameProps extends Pick<MapViewOptions, "label" | "popup" | "onPickKey" | "onTiles"> {
  testId: string;
  /** The rows are in the grid beside the map, whatever happens to it. */
  rowsStay?: boolean;
  view: MapView | null;
  /** The map was made, or has ended. */
  onView(view: MapView | null): void;
  onPick?(row: number): void;
  /** Where the MBTiles files are; `null` while not connected. */
  server: TileServer | null;
  /** The geometry columns to choose from. */
  columns: readonly { value: string; label: string }[];
  column: string;
  onColumn(value: string): void;
  /** More tools, after the others. */
  tools?: ReactNode;
  /** The shapes are not here yet; `null` when there are none to come. */
  drawing: boolean | null;
  /** Covers the map: why there is nothing to draw. */
  cover: ReactNode;
  /** On the map, under its tools: what depends on the tiles in view must not change the map's size, which would change them. */
  notices?: ReactNode;
  notes: readonly string[];
  /** Alerts above the map. */
  children?: ReactNode;
}

/** The map with its tools, basemap and failures: a result's shapes (MapPanel) or a table's (MapTab). */
export function MapFrame({ testId, label, rowsStay = false, popup, view, onView, onPick, onPickKey, onTiles, server, columns, column, onColumn, tools, drawing, cover, notices, notes, children }: MapFrameProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const host = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState<"webgl" | "load" | "stuck" | "lost" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tileErrors, setTileErrors] = useState(0);
  const [file, setFile] = useState(chosen);
  /** The map source whose style MapLibre did not take. */
  const [refused, setRefused] = useState<string | null>(null);
  const client = useContext(ServicesContext)?.client ?? null;
  // Chosen in another tab, maybe: its connection may be closed.
  const basemap = useMemo(() => (server && file?.through ? file.through(server) : file), [server, file]);
  const calls = useRef({ onPick, onPickKey, onTiles });
  useEffect(() => {
    calls.current = { onPick, onPickKey, onTiles };
  });

  useEffect(() => {
    if (!hasWebGl2()) {
      setFailed("webgl");
      return undefined;
    }
    let live = true;
    let made: MapView | null = null;
    const stop = (why: "webgl" | "load" | "stuck" | "lost") => {
      if (!live) return;
      made?.dispose();
      made = null;
      onView(null);
      setFailed(why);
    };
    import("./map-view").then(
      ({ createMapView }) => {
        if (!live) return;
        try {
          made = createMapView({
            container: host.current!,
            label,
            popup,
            onPick: (row) => calls.current.onPick?.(row),
            onPickKey: (key) => calls.current.onPickKey?.(key),
            onTiles: (state) => calls.current.onTiles?.(state),
            onZoom: setZoom,
            onBusy: setBusy,
            onTileError: () => setTileErrors((n) => n + 1),
            onStyleRefused: () => {
              setRefused(chosen?.name ?? "");
              use(null);
            },
            onStuck: () => {
              // Its style may be what holds the worker: the next try goes without it.
              if (chosen?.source) {
                setRefused(chosen.name);
                use(null);
              }
              stop("stuck");
            },
            onLost: () => stop("lost"),
          });
          onView(made);
        } catch {
          stop("webgl");
        }
      },
      () => stop("load"),
    );
    return () => {
      live = false;
      made?.dispose();
    };
    // The label's language does not remake the map.
  }, [attempt, popup]);

  useEffect(() => view?.setBasemap(basemap), [view, basemap]);

  const use = (next: Basemap | null) => {
    if (chosen !== next) chosen?.close?.();
    chosen = next;
    if (next) setRefused(null);
    setTileErrors(0);
    setFile(next);
  };

  return (
    <>
      <div className="flex shrink-0 flex-col gap-stack-sm px-inset-md py-inset-xs empty:hidden">
        {children}
        {basemap && tileErrors > 0 ? (
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.map.tilesFailed, { name: basemap.name })}</AlertTitle>
            <AlertDescription>{t(($) => $.map.tilesFailedHint)}</AlertDescription>
          </Alert>
        ) : null}
        {refused !== null ? (
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.map.styleRefused, { name: refused })}</AlertTitle>
            <AlertDescription>{t(($) => $.map.styleRefusedHint)}</AlertDescription>
          </Alert>
        ) : null}
        {basemap?.source && basemap.source.problems.length > 0 ? <LeftOut name={basemap.name} problems={basemap.source.problems} /> : null}
        {notes.map((text) => (
          <p key={text} className="text-caption-1 text-fg-muted">
            {text}
          </p>
        ))}
      </div>
      <div className="mc-map relative min-h-0 flex-1 overflow-hidden border-t border-border-subtle">
        {/* MapLibre makes its own element `position: relative`, so the size comes from one around it. */}
        <div className="absolute inset-0">
          <div ref={host} className="size-full" data-testid={testId} />
        </div>
        {failed ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-stack-md bg-canvas p-inset-lg">
            <PanelState
              icon={<Icon icon={Globe} />}
              title={failed === "webgl" ? t(($) => $.map.noWebGl) : failed === "stuck" ? t(($) => $.map.stuck) : failed === "lost" ? t(($) => $.map.lost) : t(($) => $.map.loadFailed)}
              text={failed === "webgl" ? rowsStay ? t(($) => $.map.noWebGlHint) : t(($) => $.tableMap.noWebGlHint) : failed === "stuck" ? rowsStay ? t(($) => $.map.stuckHint) : t(($) => $.tableMap.stuckHint) : failed === "lost" ? t(($) => $.map.lostHint) : rowsStay ? t(($) => $.map.loadFailedHint) : undefined}
            />
            {failed === "webgl" ? null : (
              <Button
                appearance="secondary"
                onClick={() => {
                  setFailed(null);
                  setAttempt((n) => n + 1);
                }}
              >
                {t(($) => $.error.tryAgain)}
              </Button>
            )}
          </div>
        ) : (
          <>
            {cover}
            {/* Stays over an empty map too: it holds the choice of another column. */}
            <div className="pointer-events-none absolute inset-x-inset-sm top-inset-sm flex flex-col items-start gap-stack-sm *:pointer-events-auto">
              <Toolbar aria-label={t(($) => $.map.tools)} className="max-w-full bg-(--by-elevation-flyout-bg)">
                <ToolbarButton render={<IconButton appearance="subtle" size="small" aria-label={t(($) => $.map.zoomOut)} />} disabled={!view} onClick={() => view?.zoomBy(-1)}>
                  <Icon icon={Subtract} />
                </ToolbarButton>
                <span className="text-caption-1 text-fg-muted">{t(($) => $.map.zoom, { z: f.count(Math.round(zoom)) })}</span>
                <ToolbarButton render={<IconButton appearance="subtle" size="small" aria-label={t(($) => $.map.zoomIn)} />} disabled={!view} onClick={() => view?.zoomBy(1)}>
                  <Icon icon={Add} />
                </ToolbarButton>
                <ToolbarButton render={<Button appearance="subtle" size="small" />} disabled={!view} onClick={() => view?.fit()}>
                  {t(($) => $.map.fit)}
                </ToolbarButton>
                <ToolbarSeparator />
                <BasemapChoice basemap={basemap} server={server} client={client} onChange={use} />
                {columns.length > 1 ? (
                  <Select size="small" aria-label={t(($) => $.map.column)} items={Object.fromEntries(columns.map((c) => [c.value, c.label]))} value={column} onValueChange={(v) => v !== null && onColumn(v)}>
                    {columns.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </Select>
                ) : null}
                {tools}
              </Toolbar>
              {notices}
            </div>
            {drawing !== null && (drawing || !view || busy) ? (
              <Badge variant="neutral" appearance="tint" className="absolute end-inset-sm bottom-inset-xl" data-testid="db-map-busy">
                <Spinner size="sm" label={null} /> {t(($) => $.map.drawing)}
              </Badge>
            ) : null}
            <div className="absolute end-0 bottom-0 max-w-2/3 truncate rounded-ss-sm bg-surface px-inset-xs text-caption-1 text-fg-muted" data-testid="db-map-source">
              {basemap ? [basemap.name, basemap.attribution].filter(Boolean).join(" · ") : t(($) => $.map.grid)}
            </div>
          </>
        )}
      </div>
    </>
  );
}

export interface MapPopupProps {
  title: string;
  fields: readonly { name: string; value?: string | null | undefined }[];
  /** Columns that are not listed. */
  more: string | null;
  /** In place of the columns. */
  children?: ReactNode;
  onClose(): void;
}

/** The row of a shape, in MapLibre's popup. */
export function MapPopup({ title, fields, more, children, onClose }: MapPopupProps) {
  const { t } = useTranslation("db");
  return (
    <div role="group" aria-label={title} className="flex max-h-panel-xs w-panel-xs flex-col" data-testid="db-map-popup">
      <div className="flex shrink-0 items-center gap-inline-sm ps-inset-sm">
        <span className="min-w-0 flex-1 truncate text-body-1-strong">{title}</span>
        <IconButton
          size="small"
          aria-label={t(($) => $.map.closeRow)}
          onClick={onClose}
        >
          <Icon icon={Dismiss} />
        </IconButton>
      </div>
      <div tabIndex={0} className="min-h-0 overflow-auto px-inset-sm pb-inset-sm">
        <DescriptionList>
          {fields.map(({ name: term, value }, i) => (
            <DescriptionListItem key={i}>
              <DescriptionListTerm>{term}</DescriptionListTerm>
              <DescriptionListDetails className="font-mono wrap-anywhere">
                {value === null || value === undefined ? "NULL" : value.length > POPUP_TEXT ? `${value.slice(0, POPUP_TEXT)}…` : value}
              </DescriptionListDetails>
            </DescriptionListItem>
          ))}
        </DescriptionList>
        {more !== null ? <p className="text-caption-1 text-fg-muted">{more}</p> : null}
        {children}
      </div>
    </div>
  );
}

/** The MBTiles files of the server's basemaps folder. */
function ServerFiles({ server, value, onChange }: { server: TileServer; value: string | null; onChange(name: string): void }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const [files, setFiles] = useState<DbBasemapFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    server.map.basemaps({ connId: server.connId }).then(
      (list) => live && setFiles(list.files),
      (e: unknown) => live && setError(describeError(e).title),
    );
    return () => {
      live = false;
    };
  }, [server]);
  if (error)
    return (
      <Alert intent="danger">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  if (!files) return <Spinner size="sm" label={t(($) => $.map.listing)} />;
  if (files.length === 0) return <p className="text-body-1 text-fg-muted">{t(($) => $.map.noFiles)}</p>;
  const words = Object.fromEntries(files.map((x) => [x.name, `${x.name} · ${f.bytes(x.bytes)}`]));
  return (
    <Select size="small" aria-label={t(($) => $.map.server)} placeholder={t(($) => $.map.choose)} items={words} value={value} onValueChange={(v) => v !== null && onChange(v)}>
      {files.map((x) => (
        <SelectItem key={x.name} value={x.name}>
          {words[x.name]}
        </SelectItem>
      ))}
    </Select>
  );
}

const SHOWN_PROBLEMS = 3;

/** What of a map source is left out, and why. */
function LeftOut({ name, problems }: { name: string; problems: readonly DbMapProblem[] }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const more = problems.length - SHOWN_PROBLEMS;
  // Written out: the key extractor reads the types of this file only.
  const partOf = (part: "tiles" | "fonts" | "icons" | "layers") => t(($) => $.map.part[part]);
  const why = (reason: "origin" | "mapbox" | "unsupported" | "failed", part: string, origin: string) => t(($) => $.map.left[reason], { part, origin });
  return (
    <Alert intent="warning" data-testid="db-map-left">
      <AlertTitle>{t(($) => $.map.notWhole, { name })}</AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-stack-xs">
          {problems.slice(0, SHOWN_PROBLEMS).map((p, i) => (
            <li key={i} className="wrap-anywhere">
              {why(p.reason, partOf(p.part), p.origin ?? "")}
            </li>
          ))}
          {more > 0 ? <li>{t(($) => $.map.leftMore, { count: more, n: f.count(more) })}</li> : null}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

type Source = { id: string; name: string };

/** The map sources the person may use (their profiles of the map kind). */
function MapSources({ client, value, onChange }: { client: MightyClient; value: string | null; onChange(source: Source): void }) {
  const { t } = useTranslation("db");
  const [sources, setSources] = useState<Source[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    listProfiles(client).then(
      (all) => live && setSources(all.filter((p) => p.tool === "db" && isMapSource(p.fields))),
      (e: unknown) => live && setError(describeError(e).title),
    );
    return () => {
      live = false;
    };
  }, [client]);
  if (error)
    return (
      <Alert intent="danger">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  if (!sources) return <Spinner size="sm" label={t(($) => $.map.sourcesListing)} />;
  if (sources.length === 0) return <p className="text-body-1 text-fg-muted">{t(($) => $.map.noSources)}</p>;
  return (
    <Select size="small" aria-label={t(($) => $.map.source)} placeholder={t(($) => $.map.chooseSource)} items={Object.fromEntries(sources.map((x) => [x.id, x.name]))} value={value} onValueChange={(v) => v !== null && onChange(sources.find((x) => x.id === v)!)}>
      {sources.map((x) => (
        <SelectItem key={x.id} value={x.id}>
          {x.name}
        </SelectItem>
      ))}
    </Select>
  );
}

/** None, a PMTiles file read in this browser, an MBTiles file of the server (DOC-33 OQ 8), or a map source (§8). */
function BasemapChoice({ basemap, server, client, onChange }: { basemap: Basemap | null; server: TileServer | null; client: MightyClient | null; onChange(basemap: Basemap | null): void }) {
  const { t } = useTranslation("db");
  const [choice, setChoice] = useState<string>(basemap ? (basemap.source ? "source" : basemap.through ? "server" : "file") : "none");
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const asked = useRef(0);
  const read = async (file: File | string | undefined) => {
    const mine = ++asked.current;
    setError(null);
    setOpening(false);
    if (!file) return onChange(null);
    const name = typeof file === "string" ? file : file.name;
    const { openPmtiles, openServerFile, BasemapError } = await import("./basemap");
    try {
      const next = typeof file !== "string" ? await openPmtiles(file) : server && (await openServerFile(server, file));
      // Another file was picked, or None chosen, meanwhile.
      if (mine === asked.current) onChange(next);
    } catch (e) {
      if (mine !== asked.current) return;
      const refused = isRpcError(e) ? (e.details as Partial<ToolError> | undefined) : undefined;
      if (typeof file === "string" && refused?.kind !== "Invalid") return setError(describeError(e).title);
      const reason = refused ? (refused.field === "format" ? "tiles" : "notMbtiles") : e instanceof BasemapError ? e.reason : "damaged";
      setError(
        reason === "notPmtiles"
          ? t(($) => $.map.notPmtiles, { name })
          : reason === "notMbtiles"
            ? t(($) => $.map.notMbtiles, { name })
            : reason === "tiles"
              ? t(($) => $.map.otherTiles, { name })
              : t(($) => $.map.damagedFile, { name }),
      );
    }
  };
  const open = async (source: Source) => {
    const mine = ++asked.current;
    setError(null);
    setOpening(true);
    try {
      const next = await (await import("./basemap")).openMapSource(client!.db, source);
      if (mine === asked.current) onChange(next);
      else next.close?.();
    } catch (e) {
      if (mine === asked.current) setError(describeError(e).title);
    } finally {
      if (mine === asked.current) setOpening(false);
    }
  };
  return (
    <Popover>
      <PopoverTrigger render={<ToolbarButton render={<Button appearance="subtle" size="small" />} />} data-testid="db-basemap">
        <Icon icon={Globe} /> <span className="max-w-24 truncate">{basemap?.name ?? t(($) => $.map.noBasemap)}</span> <Icon icon={ChevronDown} size="xs" />
      </PopoverTrigger>
      <PopoverContent align="start">
        <PopoverTitle>{t(($) => $.map.basemap)}</PopoverTitle>
        <Field>
          <RadioGroup
            aria-label={t(($) => $.map.basemap)}
            value={choice}
            onValueChange={(next) => {
              setChoice(next as string);
              setError(null);
              if (next === "none") void read(undefined);
            }}
          >
            <FieldItem>
              <FieldLabel>
                <RadioGroupItem value="none" /> {t(($) => $.map.none)}
              </FieldLabel>
              <FieldDescription>{t(($) => $.map.noneHint)}</FieldDescription>
            </FieldItem>
            <FieldItem>
              <FieldLabel>
                <RadioGroupItem value="file" /> {t(($) => $.map.file)}
              </FieldLabel>
              <FieldDescription>{t(($) => $.map.fileHint)}</FieldDescription>
            </FieldItem>
            <FieldItem>
              <FieldLabel>
                <RadioGroupItem value="server" disabled={!server} /> {t(($) => $.map.server)}
              </FieldLabel>
              <FieldDescription>{t(($) => $.map.serverHint)}</FieldDescription>
            </FieldItem>
            <FieldItem>
              <FieldLabel>
                <RadioGroupItem value="source" disabled={!client} /> {t(($) => $.map.source)}
              </FieldLabel>
              <FieldDescription>{t(($) => $.map.sourceHint)}</FieldDescription>
            </FieldItem>
          </RadioGroup>
        </Field>
        {choice === "file" ? <FileInput size="small" accept=".pmtiles" aria-label={t(($) => $.map.file)} chooseLabel={t(($) => $.map.choose)} onFilesChange={(files) => void read(files[0])} /> : null}
        {choice === "server" && server ? <ServerFiles server={server} value={basemap?.through ? basemap.name : null} onChange={(name) => void read(name)} /> : null}
        {choice === "source" && client ? <MapSources client={client} value={basemap?.source?.id ?? null} onChange={(source) => void open(source)} /> : null}
        {opening ? <Spinner size="sm" label={t(($) => $.map.opening)} /> : null}
        {choice !== "none" && error ? (
          <Alert intent="danger">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        ) : null}
        <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
          {t(($) => $.map.noNames)} <InfoHint label={t(($) => $.map.noNamesAbout)}>{t(($) => $.map.noNamesHint)}</InfoHint>
        </p>
      </PopoverContent>
    </Popover>
  );
}
