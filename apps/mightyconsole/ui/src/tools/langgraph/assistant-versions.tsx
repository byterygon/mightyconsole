// An assistant's Versions (DOC-21 §11.2.1, the TSK-91 mockup's langgraph-assistant-versions, Open
// question 45 (n), TSK-96): every version newest first with what it changed, the diff of config,
// context and metadata against the version before (side by side or unified). Read only:
// "Make current" and editing are Later (DOC-20).
import { Fragment, useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths } from "@/app/table-prefs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { gutterTable } from "@/app/page";
import type * as api from "@/gen/api";
import { cn } from "@/lib/cn";
import { ArrowUndo, History } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { DiffView } from "./diff-view";
import type { useLoad } from "./shared";
import { sideBySide, versionChange, versionDiff } from "./versions";

export interface VersionsPanelProps extends Pick<TabProps, "connId" | "client" | "note"> {
  assistantId: string;
  /** The first page, loaded by the tab for its count. */
  first: ReturnType<typeof useLoad<api.AssistantVersionsPage>>;
  /** The assistant's current version. */
  current: number | undefined;
}

const tag = (v: api.Assistant) => (v.version !== undefined ? `v${v.version}` : "—");

export function VersionsPanel({ assistantId, connId, client, note, first, current }: VersionsPanelProps) {
  const { t } = useTranslation("langgraph");
  const [more, setMore] = useState<api.Assistant[]>([]);
  const [moreNext, setMoreNext] = useState<{ offset: number | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [layout, setLayout] = useState<"side" | "unified">("side");
  useEffect(() => {
    setMore([]);
    setMoreNext(null);
  }, [first.data]);
  const versions = useMemo(() => [...(first.data?.items ?? []), ...more], [first.data, more]);
  const next = moreNext ? moreNext.offset : (first.data?.next ?? null);
  const at = Math.max(0, versions.findIndex((v) => v.version === selected));
  const chosen = versions[at];
  const before = versions[at + 1];
  const lines = useMemo(() => (chosen && before && chosen.cuts.length === 0 && before.cuts.length === 0 ? versionDiff(before, chosen) : null), [chosen, before]);
  const loadMore = async () => {
    if (!connId || next === null) return;
    setLoadingMore(true);
    try {
      const page = await client.langgraph.assistants.versions({ connId, assistantId, limit: 20, offset: next });
      setMore((m) => [...m, ...page.items]);
      setMoreNext({ offset: page.next ?? null });
    } catch (e) {
      setError(note(e));
    } finally {
      setLoadingMore(false);
    }
  };
  const older = versions.find((v) => v.version !== current);
  return (
    <Resizable orientation="horizontal" className="min-h-0 flex-1 border-t border-border-subtle">
      <ResizablePanel defaultSize={72} minSize={40}>
        <div className="flex h-full min-h-0 flex-col overflow-auto">
          {error ? <ErrorState error={error} onRetry={() => setError(null)} /> : null}
          {first.error ? <ErrorState error={first.error} onRetry={() => void first.reload()} /> : null}
          {first.loading && !first.data ? <LoadingRows label={t(($) => $.versions.loading)} /> : null}
          {versions.length > 0 ? (
            <Table aria-label={t(($) => $.view.versions)} className={gutterTable} {...columnWidths("langgraph.versions")}>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-end">{t(($) => $.column.version)}</TableHead>
                  <TableHead>{t(($) => $.column.created)}</TableHead>
                  <TableHead>{t(($) => $.column.change)}</TableHead>
                  <TableHead resizable={false}>
                    <span className="sr-only">{t(($) => $.column.current)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {versions.map((v, i) => (
                  <TableRow key={`${v.version ?? i}`} data-selected={i === at ? "" : undefined} aria-selected={i === at} onClick={() => setSelected(v.version ?? null)}>
                    <TableCell className="text-end">
                      <button type="button" onClick={() => setSelected(v.version ?? null)}>
                        {tag(v)}
                      </button>
                    </TableCell>
                    <TableCell>{v.createdAt ? <RelativeTime date={v.createdAt} /> : "—"}</TableCell>
                    <TableCell>{versionChange(versions[i + 1], v)}</TableCell>
                    <TableCell className="text-end">
                      {v.version !== undefined && v.version === current ? (
                        <Badge appearance="tint" variant="success">
                          {t(($) => $.versions.currentBadge)}
                        </Badge>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
          {next !== null ? (
            <div className="px-inset-lg py-stack-sm">
              <Button appearance="secondary" size="small" loading={loadingMore} onClick={() => void loadMore()}>
                {t(($) => $.versions.loadOlder)}
              </Button>
            </div>
          ) : null}
          {chosen && !before && !next ? <EmptyPart icon={History} title={versions.length === 1 ? t(($) => $.versions.onlyOne) : t(($) => $.versions.first)} className="px-inset-lg" /> : null}
          {chosen && before ? (
            <section aria-label={t(($) => $.versions.range, { before: tag(before), after: tag(chosen) })} className="flex flex-col border-t border-border-subtle">
              <div className="flex items-center gap-inline-md px-inset-lg py-stack-sm">
                <h3 className="flex-1 text-body-1 text-fg">
                  <Trans t={t} i18nKey={($) => $.versions.compared} values={{ before: tag(before), after: tag(chosen) }} components={{ b: <span className="text-body-1-strong" /> }} />
                </h3>
                <ToggleGroup aria-label={t(($) => $.versions.layout)} size="small" value={[layout]} onValueChange={(v) => v[0] && setLayout(v[0] as typeof layout)}>
                  <ToggleGroupItem value="side">{t(($) => $.versions.side)}</ToggleGroupItem>
                  <ToggleGroupItem value="unified">{t(($) => $.versions.unified)}</ToggleGroupItem>
                </ToggleGroup>
              </div>
              <div className="px-inset-lg pb-stack-md">
                {lines === null ? (
                  <p className="text-body-1 text-fg-muted">{t(($) => $.versions.tooBig)}</p>
                ) : lines.every((l) => l.kind === "same") ? (
                  <p className="text-body-1 text-fg-muted">{t(($) => $.versions.same)}</p>
                ) : layout === "unified" ? (
                  <DiffView label={t(($) => $.versions.diff)} lines={lines} />
                ) : (
                  <SideBySide lines={lines} />
                )}
              </div>
            </section>
          ) : null}
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize={20}>
        <div className="flex h-full flex-col gap-stack-sm overflow-auto px-inset-lg py-inset-md">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.versions.readOnly)}</h3>
          <p className="text-body-1 text-fg-muted">{t(($) => $.versions.readOnlyText)}</p>
          <div>
            <Button appearance="secondary" size="small" disabled title={t(($) => $.versions.later)}>
              <Icon icon={ArrowUndo} /> {older ? t(($) => $.versions.make, { version: tag(older) }) : t(($) => $.versions.makeAny)}
            </Button>
          </div>
        </div>
      </ResizablePanel>
    </Resizable>
  );
}

/** The diff in two columns: before on the left, after on the right. */
function SideBySide({ lines }: { lines: Parameters<typeof sideBySide>[0] }) {
  const { t } = useTranslation("langgraph");
  const rows = sideBySide(lines);
  const cell = (l: (typeof rows)[number]["left"], side: "left" | "right") => (
    <div data-kind={l?.kind ?? "empty"} className={cn("min-w-0 px-inset-xs whitespace-pre-wrap break-all", l?.kind === "removed" && "bg-danger-subtle text-danger-fg", l?.kind === "added" && "bg-success-subtle text-success-fg", side === "right" && "border-s border-border-subtle")}>
      {l ? l.text : " "}
    </div>
  );
  return (
    <div role="group" aria-label={t(($) => $.versions.diffSide)} data-slot="diff" className="grid grid-cols-2 overflow-auto rounded-md bg-layer-alt py-inset-xs font-mono text-code text-fg">
      {rows.flatMap((r, i) => [<Fragment key={`l${i}`}>{cell(r.left, "left")}</Fragment>, <Fragment key={`r${i}`}>{cell(r.right, "right")}</Fragment>])}
    </div>
  );
}
