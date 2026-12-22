import { useMemo, useState } from "react";
import { BlockFrame, BlockHeading, BlockShell, LONG_NAME, statusVariant, useNarrow, useRegionLabel, type BlockProps, type ServiceStatus } from "@/blocks/block-shell";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/dropdown-menu/dropdown-menu";
import { EmptyState, EmptyStateActions, EmptyStateTitle } from "@/components/empty-state/empty-state";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { RelativeTime } from "@/components/relative-time/relative-time";
import { SearchInput } from "@/components/search-input/search-input";
import { Select, SelectItem } from "@/components/select/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/table/table";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ArrowClockwise, Delete, MoreHorizontal } from "@/lib/icons";

export interface Service {
  name: string;
  status: ServiceStatus;
  region: string;
  version: string;
  /** Requests a minute. */
  requests: number;
  memoryMb: number;
  /** How many minutes ago it changed. */
  updatedMinutes: number;
}

const service = (name: string, status: ServiceStatus, region: string, version: string, requests: number, memoryMb: number, updatedMinutes: number): Service => ({ name, status, region, version, requests, memoryMb, updatedMinutes });

/** The sample services. */
export const sampleServices: readonly Service[] = [
  service("payments-api", "Running", "eu-west-1", "2.14.0", 12840, 612, 2),
  service("orders-api", "Running", "eu-west-1", "5.3.1", 9412, 498, 4),
  service("orders-worker", "Degraded", "eu-west-1", "5.3.1", 3076, 1204, 4),
  service("search-index", "Running", "us-east-1", "1.9.7", 2655, 2310, 11),
  service("mail-sender", "Failed", "eu-west-1", "0.8.2", 0, 0, 13),
  service("catalog-api", "Running", "us-east-1", "3.0.4", 7318, 540, 18),
  service("image-resizer", "Stopped", "ap-south-1", "1.2.0", 0, 0, 26),
  service("sessions", "Running", "eu-west-1", "4.1.0", 15027, 388, 31),
  service("billing-export", "Running", "eu-west-1", "2.2.5", 42, 120, 37),
  service("stock-sync", "Running", "ap-south-1", "1.0.9", 318, 256, 41),
  service("reports-api", "Degraded", "us-east-1", "0.9.9", 87, 730, 44),
  service("geo-lookup", "Running", "us-east-1", "6.0.0", 4190, 412, 52),
  service("webhooks", "Running", "eu-west-1", "2.0.1", 1733, 301, 55),
  service("audit-writer", "Running", "eu-west-1", "1.1.3", 912, 198, 58),
  service("feature-flags", "Running", "ap-south-1", "3.4.2", 6204, 144, 59),
];

/** The same services, every other one with an 80-character name. */
export const longServices: readonly Service[] = sampleServices.map((item, index) => (index % 2 === 0 ? { ...item, name: `${LONG_NAME.slice(0, -1)}${String.fromCharCode(97 + index)}` } : item));

export interface ServicesPageProps {
  services: readonly Service[];
  /** The selected row, by name. */
  selected?: string | undefined;
  onOpen?: ((service: Service) => void) | undefined;
  onAdd?: (() => void) | undefined;
  onRefresh?: (() => void) | undefined;
  /** Adds a menu at the end of each row with the delete action. */
  onDelete?: ((service: Service) => void) | undefined;
}

/** Many things of one kind (guidelines 4.3): a header, one row of filters, the table, and what no match shows. */
export function ServicesPage({ services, selected, onOpen, onAdd, onRefresh, onDelete }: ServicesPageProps) {
  const narrow = useNarrow();
  const label = useRegionLabel();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const regions = useMemo(() => [...new Set(services.map((item) => item.region))].sort(), [services]);
  const rows = services.filter((item) => item.name.includes(query.trim().toLowerCase()) && (status === null || item.status === status) && (region === null || item.region === region));
  const clear = () => {
    setQuery("");
    setStatus(null);
    setRegion(null);
  };
  return (
    <section aria-label={label("Services")} className="flex min-h-0 flex-1 flex-col gap-stack-md p-inset-lg">
      <header className="flex items-start gap-inline-sm">
        <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
          <BlockHeading data-part="title" className="truncate text-subtitle-1">
            Services
          </BlockHeading>
          <p className="truncate text-caption-1 text-fg-muted">
            {services.length} services in {regions.length} regions
          </p>
        </div>
        <Button appearance="secondary" onClick={onRefresh}>
          <Icon icon={ArrowClockwise} />
          Refresh
        </Button>
        <Button appearance="primary" data-part="main-action" onClick={onAdd}>
          Add service
        </Button>
      </header>
      <div className="flex items-center gap-inline-sm">
        <SearchInput aria-label="Search services" placeholder="Search services" value={query} onValueChange={setQuery} className="min-w-0 max-w-panel-xs flex-1" />
        <Filter label="Status" value={status} options={Object.keys(statusVariant)} onChange={setStatus} />
        <Filter label="Region" value={region} options={regions} onChange={setRegion} />
        <span role="status" className="ms-auto shrink-0 text-caption-1 text-fg-muted">
          {rows.length} of {services.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <EmptyState className="flex-1">
          <EmptyStateTitle>No services match these filters</EmptyStateTitle>
          <EmptyStateActions>
            <Button appearance="secondary" onClick={clear}>
              Clear filters
            </Button>
          </EmptyStateActions>
        </EmptyState>
      ) : (
        <Table aria-label={label("List of services")} size="small" className="min-h-0 flex-1">
          <TableHeader>
            <TableRow data-part="header-row">
              <TableHead className="w-full">Name</TableHead>
              <TableHead>Status</TableHead>
              {narrow ? null : <TableHead>Version</TableHead>}
              <TableHead align="end" data-part="number">
                Requests/min
              </TableHead>
              {narrow ? null : (
                <TableHead align="end" data-part="number">
                  Memory
                </TableHead>
              )}
              <TableHead>Updated</TableHead>
              {onDelete ? <TableHead aria-label="Actions" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((item) => (
              <TableRow key={item.name} selected={item.name === selected} className="group/row">
                <TableCell title={item.name} className="max-w-[var(--by-border-width-0)]">
                  <button type="button" data-part="name-link" onClick={() => onOpen?.(item)} className={cn("block max-w-full cursor-pointer truncate rounded-sm text-start text-fg-link", focusRing)}>
                    {item.name}
                  </button>
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant[item.status]} data-part="status">
                    {item.status}
                  </Badge>
                </TableCell>
                {narrow ? null : <TableCell className="font-mono text-code">{item.version}</TableCell>}
                <TableCell align="end" data-part="number">
                  {item.requests.toLocaleString()}
                </TableCell>
                {narrow ? null : (
                  <TableCell align="end" data-part="number">
                    {item.memoryMb.toLocaleString()} MB
                  </TableCell>
                )}
                <TableCell className="text-fg-muted">
                  <RelativeTime date={now - item.updatedMinutes * 60_000} />
                </TableCell>
                {onDelete ? (
                  <TableCell align="end">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<IconButton appearance="subtle" size="small" aria-label={`Actions for ${item.name}`} className="opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 data-popup-open:opacity-100" />}
                      >
                        <Icon icon={MoreHorizontal} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem danger onClick={() => onDelete(item)}>
                          <Icon icon={Delete} />
                          Delete service…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** One filter of the row: its own name until a value is chosen, and a first item that clears it. */
function Filter({ label, value, options, onChange }: { label: string; value: string | null; options: readonly string[]; onChange: (value: string | null) => void }) {
  const items = [{ value: null, label }, ...options.map((option) => ({ value: option, label: option }))];
  return (
    <Select<string | null> aria-label={label} items={items} value={value} onValueChange={onChange} className="w-auto shrink-0">
      {items.map((item) => (
        <SelectItem key={item.label} value={item.value}>
          {item.value === null ? `Any ${label.toLowerCase()}` : item.label}
        </SelectItem>
      ))}
    </Select>
  );
}

export interface BlockTableProps extends BlockProps, Omit<ServicesPageProps, "services"> {
  services?: readonly Service[] | undefined;
}

/** A table page in an app shell: navigation, tabs, filters and fifteen services. */
export function BlockTable({ long = false, contained, className, services = long ? longServices : sampleServices, selected = "orders-api", ...page }: BlockTableProps) {
  return (
    <BlockFrame name="Table" contained={contained} className={className}>
      <BlockShell page="services" tabs={["Services", "Orders", "payments-api"]}>
        <ServicesPage services={services} selected={selected} {...page} />
      </BlockShell>
    </BlockFrame>
  );
}
