// A broker's or a topic's configs (DOC-21 §7.3): name, value, where it comes from, read-only. A
// sensitive entry's value never leaves the server; it shows as hidden. View only in v0.1.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { gutterTable } from "@/app/page";
import { EmptyPart, NoMatch } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaConfigEntry } from "@/gen/api";
import { cn } from "@/lib/cn";
import { i18n } from "@/i18n/i18n";
import { List } from "@/lib/icons";

/** Where a config's value comes from, in the UI's language. */
export function sourceLabel(source: string): string {
  switch (source) {
    case "default":
      return i18n.t(($) => $.source.default, { ns: "kafka" });
    case "dynamicTopic":
      return i18n.t(($) => $.source.dynamicTopic, { ns: "kafka" });
    case "dynamicBroker":
      return i18n.t(($) => $.source.dynamicBroker, { ns: "kafka" });
    case "dynamicDefaultBroker":
      return i18n.t(($) => $.source.dynamicDefaultBroker, { ns: "kafka" });
    case "staticBroker":
      return i18n.t(($) => $.source.staticBroker, { ns: "kafka" });
    case "dynamicLogger":
      return i18n.t(($) => $.source.dynamicLogger, { ns: "kafka" });
    default:
      return i18n.t(($) => $.source.unknown, { ns: "kafka" });
  }
}

export function ConfigsTable({ entries, label }: { entries: readonly KafkaConfigEntry[]; label: string }) {
  const { t } = useTranslation("kafka");
  const [find, setFind] = useState("");
  const shown = entries.filter((e) => e.name.includes(find.trim()));
  return (
    <div className="flex shrink-0 flex-col gap-stack-sm">
      <div className="px-inset-lg">
        <SearchInput aria-label={t(($) => $.configs.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.configs.findPlaceholder)} className="max-w-panel-md font-mono" />
      </div>
      {shown.length === 0 && find.trim() ? (
        <NoMatch title={t(($) => $.configs.noneMatching, { text: find.trim() })} onClear={() => setFind("")} className="px-inset-lg" />
      ) : shown.length === 0 ? (
        <EmptyPart icon={List} title={t(($) => $.configs.none)} className="px-inset-lg" />
      ) : (
        <Table aria-label={label} className={cn("shrink-0", gutterTable)}>
          <TableHeader>
            <TableRow>
              <TableHead>{t(($) => $.configs.name)}</TableHead>
              <TableHead>{t(($) => $.configs.value)}</TableHead>
              <TableHead>{t(($) => $.configs.source)}</TableHead>
              <TableHead>{t(($) => $.configs.readOnly)}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((e) => (
              <TableRow key={e.name}>
                <TableCell className="break-all font-mono">{e.name}</TableCell>
                <TableCell className="break-all font-mono">{e.sensitive ? <span className="text-fg-muted">{t(($) => $.configs.hidden)}</span> : (e.value ?? <span className="text-fg-muted">{t(($) => $.value.none)}</span>)}</TableCell>
                <TableCell>{sourceLabel(e.source)}</TableCell>
                <TableCell>
                  {e.readOnly ? (
                    <Badge appearance="tint" variant="neutral">
                      {t(($) => $.configs.readOnly)}
                    </Badge>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
