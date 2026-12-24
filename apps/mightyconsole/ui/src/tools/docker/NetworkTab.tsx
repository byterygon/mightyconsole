// `docker.network { id }` (mockup docker-guidelines n-one): one network, by its name, or by its ID
// when another network of the host has the same name; every subnet with its gateway, and the
// addresses of the containers on it.
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyPart } from "@/app/states";
import type { NetworkRow } from "@/gen/api";
import { Globe } from "@/lib/icons";
import { Section } from "../nats/parts";
import type { TabProps } from "../types";
import { Facts, Labels, edgeTable } from "./detail";
import { shortId } from "./format";
import { networkRefusal } from "./NetworksTab";
import { FullText, When, cutCell } from "./parts";
import { FactColumns, ProjectFact, ResourcePage, UnusedBadge, Users } from "./ResourcePage";
import { RemoveNetworkDialog } from "./remove-dialogs";

/** A container on the network, as `docker network inspect` lists the running ones. */
interface Endpoint {
  Name: string;
  /** `172.18.0.2/16`; empty without one. */
  IPv4Address?: string;
  IPv6Address?: string;
}

interface NetworkData {
  row: NetworkRow;
  endpoints: Endpoint[];
}

const withoutPrefix = (address: string | undefined) => (address ?? "").replace(/\/\d+$/, "");

/** Another network in the same tab starts afresh. */
export function NetworkTab(props: TabProps) {
  return <NetworkPage key={`${props.profile.id}/${String(props.tab.params["id"])}`} {...props} />;
}

function NetworkPage(props: TabProps) {
  const { t } = useTranslation("docker");
  const { client, profile } = props;
  const id = String(props.tab.params["id"]);
  const removeGate = useGateFor("docker.networks.remove", t(($) => $.refusal.removeNetwork), profile);
  const facts = t(($) => $.overview.facts);
  const subnets = t(($) => $.networks.subnets);
  const yes = (v: boolean) => (v ? t(($) => $.overview.yes) : t(($) => $.overview.no));
  return (
    <ResourcePage<NetworkData, NetworkRow>
      page={props}
      kind="network"
      name={props.tab.title || id}
      load={async (connId) => {
        const [{ inspect }, networks] = await Promise.all([client.docker.networks.inspect({ connId, id }), client.docker.networks.list({ connId })]);
        const row = networks.find((n) => n.id === inspect["Id"]);
        return { thing: row ? { row, endpoints: Object.values((inspect["Containers"] ?? {}) as Record<string, Endpoint>) } : null, total: networks.length };
      }}
      inspect={(connId) => client.docker.networks.inspect({ connId, id })}
      removeGate={removeGate}
      RemoveDialog={RemoveNetworkDialog}
      view={({ row, endpoints }, go) => ({
        title: { text: row.name, full: row.name },
        target: row,
        identity: row.id,
        refusal: networkRefusal(row),
        badges: (
          <>
            {row.builtIn ? (
              <Badge appearance="tint" variant="neutral" className="shrink-0">
                {t(($) => $.networks.predefined)}
              </Badge>
            ) : null}
            {row.internal ? (
              <Badge appearance="tint" variant="info" className="shrink-0">
                {t(($) => $.networks.internal)}
              </Badge>
            ) : null}
            {row.usedBy.length === 0 && !row.builtIn ? <UnusedBadge /> : null}
          </>
        ),
        body: (
          <>
            <FactColumns>
              <Facts
                label={facts}
                items={[
                  { term: t(($) => $.column.driver), value: row.driver },
                  { term: t(($) => $.resources.scope), value: row.scope },
                  { term: t(($) => $.networks.idTitle), value: `${shortId(row.id)}…`, full: row.id, mono: true, copy: t(($) => $.networks.networkId) },
                  { term: t(($) => $.column.created), value: <When ms={Date.parse(row.created ?? "")} /> },
                ]}
              />
              <Facts
                label={facts}
                items={[
                  { term: t(($) => $.nav.project), value: <ProjectFact project={row.project} go={go} /> },
                  { term: t(($) => $.networks.internal), value: yes(row.internal) },
                  { term: t(($) => $.networks.attachable), value: yes(row.attachable) },
                  { term: t(($) => $.networks.ipv6), value: yes(row.ipv6) },
                ]}
              />
            </FactColumns>
            <Section title={subnets} note={row.subnets.length > 0 ? String(row.subnets.length) : undefined}>
              {row.subnets.length === 0 ? (
                <EmptyPart icon={Globe} title={t(($) => $.networks.noSubnet)} className="px-[var(--by-border-width-0)]" />
              ) : (
                <Table aria-label={subnets} size="small" className={edgeTable} tableClassName="table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.column.subnet)}</TableHead>
                      <TableHead>{t(($) => $.networks.gateway)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {row.subnets.map((s) => (
                      <TableRow key={s.subnet}>
                        <TableCell className={cutCell}>
                          <FullText text={s.subnet} className="font-mono text-code" />
                        </TableCell>
                        <TableCell className={cutCell}>{s.gateway ? <FullText text={s.gateway} className="font-mono text-code" /> : "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Section>
            <Users
              list={row.usedBy}
              empty={t(($) => $.networks.noneAttached)}
              go={go}
              columns={[
                { head: t(($) => $.networks.ipv4Address), width: "w-1/6", cell: (name) => withoutPrefix(endpoints.find((e) => e.Name === name)?.IPv4Address) },
                { head: t(($) => $.networks.ipv6Address), width: "w-1/4", cell: (name) => withoutPrefix(endpoints.find((e) => e.Name === name)?.IPv6Address) },
              ]}
            />
            <Labels labels={row.labels} />
          </>
        ),
      })}
    />
  );
}
