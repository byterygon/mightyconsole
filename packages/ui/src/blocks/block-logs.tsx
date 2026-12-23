import { useCallback, useState } from "react";
import { BlockFrame, BlockHeading, BlockShell, LONG_NAME, type BlockProps } from "@/blocks/block-shell";
import { Badge } from "@/components/badge/badge";
import { EmptyState, EmptyStateTitle } from "@/components/empty-state/empty-state";
import { Icon } from "@/components/icon/icon";
import { SearchInput } from "@/components/search-input/search-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/table/table";
import { Terminal, type TerminalHandle } from "@/components/terminal/terminal";
import { ToggleGroup, ToggleGroupItem } from "@/components/toggle-group/toggle-group";
import { WindowConsole } from "@/lib/icons";

export type LogLevel = "Debug" | "Info" | "Warning" | "Error";

export interface LogEntry {
  time: string;
  level: LogLevel;
  message: string;
}

const levelVariant = { Debug: "neutral", Info: "info", Warning: "warning", Error: "danger" } as const satisfies Record<LogLevel, string>;

/** The sample entries, newest first. */
export const sampleEntries: readonly LogEntry[] = [
  { time: "10:42:18.204", level: "Info", message: "Order 88213 sent to the warehouse in 38 ms" },
  { time: "10:42:18.117", level: "Warning", message: "Queue is 80 % full, 4,012 messages wait" },
  { time: "10:42:17.960", level: "Error", message: "Unable to reach db.shop.example:5432, the next try is in 10 s" },
  { time: "10:42:17.402", level: "Info", message: "Order 88212 sent to the warehouse in 41 ms" },
  { time: "10:42:16.988", level: "Info", message: "Order 88211 sent to the warehouse in 36 ms" },
  { time: "10:42:16.310", level: "Debug", message: "Cache hit for customer 5521" },
  { time: "10:42:15.874", level: "Info", message: "Order 88210 sent to the warehouse in 44 ms" },
  { time: "10:42:15.120", level: "Warning", message: "Order 88209 took 1,204 ms" },
  { time: "10:42:14.733", level: "Info", message: "Order 88208 sent to the warehouse in 39 ms" },
];

const longEntries: readonly LogEntry[] = sampleEntries.map((entry) => (entry.level === "Error" ? { ...entry, message: `Unable to reach ${LONG_NAME}.example:5432 after 3 tries, the next try is in 10 s` } : entry));

const paint = (code: number, text: string) => `\u001b[${code}m${text}\u001b[0m`;
const prompt = `${paint(32, "worker@orders")}:${paint(34, "/app")}$ `;

/** The sample session, with the ANSI colours a process writes. */
export const sampleSession = [
  `${prompt}ls`,
  `${paint(34, "config")}  ${paint(34, "logs")}  ${paint(32, "start.sh")}  ${paint(35, "current")}  readme.txt`,
  `${prompt}./start.sh --check`,
  `${paint(32, "ok")}    queue    ${paint(36, "4,012 waiting")}`,
  `${paint(33, "slow")}  storage  1,204 ms`,
  `${paint(31, "fail")}  database db.shop.example:5432`,
  prompt,
].join("\r\n");

const levels = { all: Object.keys(levelVariant), warnings: ["Warning", "Error"], errors: ["Error"] };

export interface BlockLogsProps extends BlockProps {
  /** Newest first. */
  entries?: readonly LogEntry[] | undefined;
  /** What the terminal shows; a real one writes the process's output through the Terminal's ref. */
  session?: string | undefined;
  /** Keystrokes for the process. */
  onTerminalData?: ((data: Uint8Array) => void) | undefined;
}

/** Log entries read from the newest (guidelines 4.5), with a terminal below them. */
export function BlockLogs({ long = false, contained, className, entries = long ? longEntries : sampleEntries, session = sampleSession, onTerminalData }: BlockLogsProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<keyof typeof levels>("all");
  const shown = entries.filter((entry) => levels[filter].includes(entry.level) && entry.message.toLowerCase().includes(query.trim().toLowerCase()));
  const terminal = useCallback(
    (handle: TerminalHandle | null) => {
      handle?.reset();
      handle?.write(session);
    },
    [session],
  );
  return (
    <BlockFrame name="Logs and terminal" contained={contained} className={className}>
      <BlockShell page="logs" tabs={["orders-worker", "Terminal"]}>
        <BlockHeading className="sr-only">Log of orders-worker</BlockHeading>
        <div className="flex items-center gap-inline-sm border-b border-border-subtle px-inset-md py-inset-sm">
          <SearchInput aria-label="Search lines" placeholder="Search lines" value={query} onValueChange={setQuery} className="min-w-0 max-w-panel-xs flex-1" />
          <ToggleGroup aria-label="Level" data-part="level-filter" value={[filter]} onValueChange={([next]) => next && setFilter(next as keyof typeof levels)}>
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="warnings">Warnings</ToggleGroupItem>
            <ToggleGroupItem value="errors">Errors</ToggleGroupItem>
          </ToggleGroup>
          <Badge variant="success" data-part="live" className="ms-auto shrink-0">
            Live
          </Badge>
        </div>
        {shown.length === 0 ? (
          <EmptyState className="flex-1">
            <EmptyStateTitle>No lines match these filters</EmptyStateTitle>
          </EmptyState>
        ) : (
          <Table aria-label="Log of orders-worker" size="extra-small" className="min-h-0 flex-1">
            <TableHeader className="sr-only">
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Level</TableHead>
                <TableHead>Message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((entry, index) => (
                <TableRow key={`${entry.time} ${entry.message}`} data-part={index === 0 ? "newest" : undefined}>
                  <TableCell className="font-mono text-fg-muted">{entry.time}</TableCell>
                  <TableCell>
                    <Badge size="sm" variant={levelVariant[entry.level]} data-part="level">
                      {entry.level}
                    </Badge>
                  </TableCell>
                  <TableCell wrap className="w-full max-w-none wrap-anywhere font-mono">
                    {entry.message}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <BlockHeading level={2} className="flex items-center gap-inline-sm border-y border-border-subtle bg-inset px-inset-md py-inset-xs text-caption-1-strong">
          <Icon icon={WindowConsole} size="sm" />
          Terminal
        </BlockHeading>
        <Terminal ref={terminal} aria-label="Terminal of orders-worker" onData={onTerminalData} className="min-h-0 flex-1 rounded-none border-0" />
      </BlockShell>
    </BlockFrame>
  );
}
