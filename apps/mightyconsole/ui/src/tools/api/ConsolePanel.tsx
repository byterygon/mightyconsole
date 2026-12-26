// The Console part of a response (DOC-39 §7.2; mockup x-console): newest first, the time, the kind, the
// text and where it was written.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiScriptRef, ApiSendOutput } from "@/gen/api";
import { Copy, Delete, WindowConsole } from "@/lib/icons";
import { type ConsoleKind, clear, useConsole } from "./console";
import { scriptName } from "./scripts";

export const TONES = { log: "neutral", sent: "info", warning: "warning", error: "danger" } as const;

export function ConsolePanel({ connId, tab, shown, owner, onTimeline }: { connId: string; tab: string; /** The answer in view: its line opens the Timeline. */ shown: ApiSendOutput | null; owner(script: ApiScriptRef): string | null; onTimeline(): void }) {
  const { t, i18n } = useTranslation("api");
  const nameOf = (script: ApiScriptRef) => scriptName(script, owner(script));
  const lines = useConsole(connId);
  const [all, setAll] = useState(false);
  const [kind, setKind] = useState<ConsoleKind | "any">("any");
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const time = useMemo(() => new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hour12: false }), [i18n.language]);
  const labels: Record<ConsoleKind, string> = { log: t(($) => $.console.log), sent: t(($) => $.console.sent), warning: t(($) => $.console.warning), error: t(($) => $.console.error) };
  const kinds = [{ value: "any", label: t(($) => $.console.any) }, ...(["log", "sent", "warning", "error"] as const).map((k) => ({ value: k, label: labels[k] }))];
  const mine = lines.filter((l) => all || l.tab === tab);
  const wanted = query.trim().toLowerCase();
  const rows = mine.filter((l) => (kind === "any" || l.kind === kind) && (wanted === "" || l.text.toLowerCase().includes(wanted))).toReversed();
  const from = (l: (typeof rows)[number]) => [all ? l.name : null, l.script ? (l.line === undefined ? nameOf(l.script) : t(($) => $.scripts.at, { script: nameOf(l.script), n: l.line })) : null].filter(Boolean).join(" · ");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-sm" data-testid="console">
      <div className="flex flex-wrap items-center gap-inline-md">
        <ToggleGroup size="small" aria-label={t(($) => $.console.scope)} value={[all ? "all" : "this"]} onValueChange={(v) => v[0] && setAll(v[0] === "all")}>
          <ToggleGroupItem value="this">{t(($) => $.console.this)}</ToggleGroupItem>
          <ToggleGroupItem value="all">{t(($) => $.console.all)}</ToggleGroupItem>
        </ToggleGroup>
        <SearchInput size="small" className="min-w-field flex-1" aria-label={t(($) => $.console.search)} placeholder={t(($) => $.console.search)} value={query} onValueChange={setQuery} />
        <Select size="small" className="w-field shrink-0" aria-label={t(($) => $.console.kind)} items={kinds} value={kind} onValueChange={(v) => setKind(v as ConsoleKind | "any")}>
          {kinds.map((k) => (
            <SelectItem key={k.value} value={k.value}>
              {k.label}
            </SelectItem>
          ))}
        </Select>
        <span role="status" className={`text-caption-1 ${copied === "failed" ? "text-danger-fg" : "text-fg-muted"}`}>
          {copied === "done" ? t(($) => $.response.copied) : copied === "failed" ? t(($) => $.response.copyFailed) : null}
        </span>
        <IconButton size="small" appearance="subtle" aria-label={t(($) => $.console.copy)} title={t(($) => $.console.copy)} disabled={rows.length === 0} onClick={() => void navigator.clipboard.writeText(rows.map((l) => [time.format(l.at), labels[l.kind], l.text, from(l)].filter(Boolean).join("\t")).join("\n")).then(() => setCopied("done"), () => setCopied("failed"))}>
          <Icon icon={Copy} />
        </IconButton>
        <IconButton size="small" appearance="subtle" aria-label={t(($) => $.console.clear)} title={t(($) => $.console.clear)} disabled={mine.length === 0} onClick={() => clear(connId, all ? undefined : tab)}>
          <Icon icon={Delete} />
        </IconButton>
      </div>
      {mine.length === 0 ? (
        <EmptyState className="flex-1">
          <EmptyStateIcon>
            <Icon icon={WindowConsole} />
          </EmptyStateIcon>
          <EmptyStateTitle>{t(($) => $.console.empty)}</EmptyStateTitle>
        </EmptyState>
      ) : rows.length === 0 ? (
        <p className="text-body-1 text-fg-muted">{t(($) => $.console.noMatch)}</p>
      ) : (
        <ul className="flex flex-col font-mono text-caption-1" aria-label={t(($) => $.console.title)}>
          {rows.map((l) => (
            <li key={l.id} className="flex flex-wrap items-baseline gap-x-inline-md border-b border-border-subtle py-stack-xs" data-kind={l.kind}>
              <span className="shrink-0 text-fg-muted">{time.format(l.at)}</span>
              <Badge variant={TONES[l.kind]} className="shrink-0">
                {labels[l.kind]}
              </Badge>
              <span className="min-w-0 shrink grow basis-panel-xs break-words whitespace-pre-wrap">{l.text}</span>
              {l.sent && l.sent === shown?.timeline ? (
                <Button size="small" appearance="subtle" onClick={onTimeline}>
                  {t(($) => $.response.timeline)}
                </Button>
              ) : null}
              <span className="max-w-panel-xs shrink-0 truncate text-fg-muted" title={from(l)}>
                {from(l)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
