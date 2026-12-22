import { useState } from "react";
import { BlockFrame, BlockHeading, BlockShell, LONG_NAME, statusVariant, useNarrow, useRegionLabel, type BlockProps, type ServiceStatus } from "@/blocks/block-shell";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { Card } from "@/components/card/card";
import { Chart } from "@/components/chart/chart";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { RelativeTime } from "@/components/relative-time/relative-time";
import { Stat, StatLabel, StatValue } from "@/components/stat/stat";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/table/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/tabs/tabs";
import { cn } from "@/lib/cn";
import { Delete, MoreHorizontal } from "@/lib/icons";

export interface ServiceEvent {
  minutesAgo: number;
  status: ServiceStatus;
  message: string;
}

export interface ServiceDetail {
  name: string;
  status: ServiceStatus;
  /** What it is and where it lives, in one line. */
  context: string;
  /** Two to six numbers that summarise it. */
  facts: readonly { label: string; value: string }[];
  /** Requests a second over the last hour. */
  requests: readonly { time: string; completed: number; retried: number; refused: number }[];
  /** Newest first. */
  events: readonly ServiceEvent[];
  replicas: readonly { name: string; status: ServiceStatus; memoryMb: number }[];
}

const completed = [62, 66, 64, 71, 75, 73, 80, 84, 82, 88, 86, 91];
const retried = [18, 20, 24, 22, 27, 25, 31, 28, 33, 30, 34, 32];
const refused = [6, 5, 8, 7, 9, 12, 10, 14, 11, 13, 12, 15];

/** The sample service. */
export const sampleDetail: ServiceDetail = {
  name: "payments-api",
  status: "Running",
  context: "Service in eu-west-1, version 2.14.0",
  facts: [
    { label: "Requests/min", value: "12,840" },
    { label: "Failed", value: "0.4 %" },
    { label: "Memory", value: "612 MB" },
    { label: "Replicas", value: "4 of 4" },
  ],
  requests: completed.map((value, index) => ({ time: `10:${String(index * 5).padStart(2, "0")}`, completed: value, retried: retried[index]!, refused: refused[index]! })),
  events: [
    { minutesAgo: 2, status: "Running", message: "Replica 4 is ready" },
    { minutesAgo: 3, status: "Degraded", message: "Replica 4 is slow to start" },
    { minutesAgo: 9, status: "Failed", message: "Replica 4 stopped with code 137" },
    { minutesAgo: 9, status: "Running", message: "Scaled from 3 to 4 replicas" },
    { minutesAgo: 41, status: "Running", message: "Version 2.14.0 is live" },
  ],
  replicas: [158, 149, 153, 152].map((memoryMb, index) => ({ name: `replica-${index + 1}`, status: "Running", memoryMb })),
};

export interface BlockDetailProps extends BlockProps {
  service?: ServiceDetail | undefined;
  onRestart?: (() => void) | undefined;
  onScale?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
}

/** One thing in depth (guidelines 4.4): its name and status, a few numbers, its parts as tabs, a chart and its events. */
export function BlockDetail({ long = false, contained, className, service = long ? { ...sampleDetail, name: LONG_NAME } : sampleDetail, onRestart, onScale, onDelete }: BlockDetailProps) {
  return (
    <BlockFrame name="Detail page" contained={contained} className={className}>
      <BlockShell page="services" tabs={[service.name, "Services"]}>
        <DetailPage service={service} onRestart={onRestart} onScale={onScale} onDelete={onDelete} />
      </BlockShell>
    </BlockFrame>
  );
}

function DetailPage({ service, onRestart, onScale, onDelete }: Omit<BlockDetailProps, keyof BlockProps> & { service: ServiceDetail }) {
  const narrow = useNarrow();
  const label = useRegionLabel();
  const [tab, setTab] = useState("overview");
  return (
    <section aria-label={label(service.name)} className="flex min-h-0 flex-1 flex-col gap-stack-md overflow-y-auto p-inset-lg">
      <header className="flex items-start gap-inline-sm">
        <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
          <div className="flex min-w-0 items-center gap-inline-sm">
            <BlockHeading title={service.name} className="truncate text-subtitle-1">
              {service.name}
            </BlockHeading>
            <Badge variant={statusVariant[service.status]} data-part="status" className="shrink-0">
              {service.status}
            </Badge>
          </div>
          <p className="truncate text-caption-1 text-fg-muted">{service.context}</p>
        </div>
        <Button appearance="secondary" onClick={onRestart}>
          Restart
        </Button>
        <Button appearance="primary" data-part="main-action" onClick={onScale}>
          Scale…
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label="More actions" data-part="more-actions" />}>
            <Icon icon={MoreHorizontal} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem danger onClick={() => onDelete?.()}>
              <Icon icon={Delete} />
              Delete service…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div data-part="summary" className={cn("grid grid-cols-4 gap-gap-sm", narrow && "grid-cols-2")}>
        {service.facts.map((fact) => (
          <Card key={fact.label} className="p-inset-md">
            <Stat size="sm">
              <StatLabel>{fact.label}</StatLabel>
              <StatValue>{fact.value}</StatValue>
            </Stat>
          </Card>
        ))}
      </div>
      <Tabs value={tab} onValueChange={(value) => setTab(String(value))} size="small" className="flex flex-col gap-stack-md">
        <TabsList aria-label="Parts of the service" data-part="tabs">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="replicas">Replicas</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="flex flex-col gap-stack-md">
          <Card data-part="chart" className="flex flex-col gap-stack-sm p-inset-md">
            <BlockHeading level={2} className="text-body-1-strong">
              Requests per second
            </BlockHeading>
            <Chart
              type="line"
              // As low as the drawing's, so that the events under it show without scrolling.
              className="[&_[data-slot=chart-plot]]:h-field"
              aria-label="Requests per second by result over one hour"
              data={service.requests.map((point) => ({ ...point }))}
              x="time"
              series={[
                { key: "completed", label: "Completed" },
                { key: "retried", label: "Retried" },
                { key: "refused", label: "Refused" },
              ]}
            />
          </Card>
          <Events events={service.events} />
        </TabsContent>
        <TabsContent value="events">
          <Events events={service.events} />
        </TabsContent>
        <TabsContent value="replicas">
          <Replicas replicas={service.replicas} />
        </TabsContent>
      </Tabs>
    </section>
  );
}

function Events({ events }: { events: readonly ServiceEvent[] }) {
  const label = useRegionLabel();
  const [now] = useState(() => Date.now());
  return (
    <Table aria-label={label("Events")} size="small">
      <TableHeader>
        <TableRow>
          <TableHead>Time</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="w-full">Event</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {events.map((event) => (
          <TableRow key={`${event.minutesAgo} ${event.message}`}>
            <TableCell className="text-fg-muted">
              <RelativeTime date={now - event.minutesAgo * 60_000} />
            </TableCell>
            <TableCell>
              <Badge variant={statusVariant[event.status]}>{event.status}</Badge>
            </TableCell>
            <TableCell title={event.message}>{event.message}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Replicas({ replicas }: { replicas: ServiceDetail["replicas"] }) {
  const label = useRegionLabel();
  return (
    <Table aria-label={label("Replicas")} size="small">
      <TableHeader>
        <TableRow>
          <TableHead className="w-full">Name</TableHead>
          <TableHead>Status</TableHead>
          <TableHead align="end">Memory</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {replicas.map((replica) => (
          <TableRow key={replica.name}>
            <TableCell title={replica.name}>{replica.name}</TableCell>
            <TableCell>
              <Badge variant={statusVariant[replica.status]}>{replica.status}</Badge>
            </TableCell>
            <TableCell align="end">{replica.memoryMb.toLocaleString()} MB</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
