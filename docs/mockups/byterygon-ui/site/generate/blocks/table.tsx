import { useState } from "react";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { EmptyState, EmptyStateActions, EmptyStateTitle } from "@/components/empty-state/empty-state";
import { Icon } from "@/components/icon/icon";
import { RelativeTime } from "@/components/relative-time/relative-time";
import { SearchInput } from "@/components/search-input/search-input";
import { Select, SelectItem } from "@/components/select/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/table/table";
import { ArrowClockwise } from "@/lib/icons";

export interface Service {
  name: string;
  status: "Running" | "Degraded" | "Failed" | "Stopped";
  region: string;
  version: string;
  requestsPerMinute: number;
  memoryMb: number;
  updatedAt: Date;
}

const tone = { Running: "success", Degraded: "warning", Failed: "danger", Stopped: "neutral" } as const;
const ANY = "any";

/** A filter over a table: its first item takes it away. */
function Filter({ label, values, value, onChange }: { label: string; values: string[]; value: string; onChange: (value: string) => void }) {
  const items = [{ value: ANY, label: `Any ${label.toLowerCase()}` }, ...values.map((v) => ({ value: v, label: v }))];
  return (
    <Select aria-label={label} className="w-field" items={items} value={value} onValueChange={(next) => onChange(next ?? ANY)}>
      {items.map((item) => (
        <SelectItem key={item.value} value={item.value}>
          {item.label}
        </SelectItem>
      ))}
    </Select>
  );
}

/** Many things of one kind: a header, one row of filters, the table, and what an empty result shows. */
export function ServicesTable({ services, onOpen, onAdd, onRefresh }: { services: Service[]; onOpen: (service: Service) => void; onAdd: () => void; onRefresh: () => void }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState(ANY);
  const [region, setRegion] = useState(ANY);
  const regions = [...new Set(services.map((service) => service.region))].sort();
  const text = query.trim().toLowerCase();
  const rows = services.filter((service) => service.name.toLowerCase().includes(text) && (status === ANY || service.status === status) && (region === ANY || service.region === region));
  const asked = [query.trim(), status, region].filter((part) => part !== "" && part !== ANY).join(", ");
  const clear = () => {
    setQuery("");
    setStatus(ANY);
    setRegion(ANY);
  };
  return (
    <section className="flex min-w-0 flex-col gap-stack-md">
      <header className="flex items-center gap-inline-md">
        <div className="flex min-w-0 grow flex-col">
          <h1 className="text-subtitle-1 text-fg">Services</h1>
          <span className="text-caption-1 text-fg-muted">
            {services.length} services in {regions.length} regions
          </span>
        </div>
        <Button appearance="secondary" onClick={onRefresh}>
          <Icon icon={ArrowClockwise} />
          Refresh
        </Button>
        {services.length > 0 && (
          <Button appearance="primary" onClick={onAdd}>
            Add service
          </Button>
        )}
      </header>
      <div className="flex items-center gap-inline-md">
        <SearchInput className="w-panel-xs" aria-label="Search services" placeholder="Search services" value={query} onValueChange={setQuery} />
        <Filter label="Status" values={Object.keys(tone)} value={status} onChange={setStatus} />
        <Filter label="Region" values={regions} value={region} onChange={setRegion} />
        <span className="ms-auto text-caption-1 text-fg-muted">
          {rows.length} of {services.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <EmptyState>
          <EmptyStateTitle>{asked === "" ? "No services added" : `No services match ${asked}`}</EmptyStateTitle>
          <EmptyStateActions>
            {asked === "" ? (
              <Button appearance="primary" onClick={onAdd}>
                Add service
              </Button>
            ) : (
              <Button appearance="secondary" onClick={clear}>
                Clear filters
              </Button>
            )}
          </EmptyStateActions>
        </EmptyState>
      ) : (
        <Table aria-label="Services" size="small">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Version</TableHead>
              <TableHead align="end">Requests/min</TableHead>
              <TableHead align="end">Memory</TableHead>
              <TableHead>Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((service) => (
              <TableRow key={service.name}>
                <TableCell title={service.name}>
                  <button type="button" className="block max-w-full truncate text-fg-link" onClick={() => onOpen(service)}>
                    {service.name}
                  </button>
                </TableCell>
                <TableCell>
                  <Badge variant={tone[service.status]}>{service.status}</Badge>
                </TableCell>
                <TableCell className="font-mono">{service.version}</TableCell>
                <TableCell align="end">{service.requestsPerMinute.toLocaleString()}</TableCell>
                <TableCell align="end">{service.memoryMb.toLocaleString()} MB</TableCell>
                <TableCell>
                  <RelativeTime date={service.updatedAt} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
