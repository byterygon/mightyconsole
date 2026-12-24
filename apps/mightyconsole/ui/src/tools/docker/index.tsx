// `docker`: Docker (Mightyconsole spec §10, TSK-81), a Portainer-like view of a host the server
// reaches with nothing installed on it: over SSH, a local socket or TCP (DOC-23 §6, TSK-116; a
// plain TCP profile carries the Unencrypted badge in the connection list). Batch 1: the profile and its form (the
// SSH login is a saved SSH host since TSK-144), trust on first use of the host key (the shell's HostKeyDialog through `trustHostKey`), and
// the Host page. Batch 2b: the Containers list, live through `docker.events`, and a container's
// Overview, Logs and Inspect; the tree groups the containers by Compose project (spec §10.4).
// Batch 2c: the container's Stats and Terminal (exec). Batch 3: Images, Volumes and Networks, each
// a list with Inspect (a sheet) and Remove. Batch 4: the tree's counts, the Host page's disk usage
// and events, a container's Processes. TSK-244: Stats of every container, the host's (a tree node)
// and a Compose project's (its tab's third view). TSK-372: the pages of an image, a volume and a network.
import type { AnyRoute } from "@tanstack/react-router";
import { Icon } from "@/components/ui/icon";
import { type SiblingContext, type SiblingList, levelRoute, path, placeRoute, str } from "@/app/router";
import { viewOf } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { ContainerRow } from "@/gen/api";
import { BoxMultiple, Cube, Globe, HardDrive, Image, Server, Stack, TableSimple } from "@/lib/icons";
import type { ResourceNode, ToolModule } from "../types";
import { CONTAINER_VIEWS, ContainerTab } from "./ContainerTab";
import { ContainersTab } from "./ContainersTab";
import { ConnectionForm } from "./ConnectionForm";
import { byStateThenName, groupByProject, imageTitle, stateLabel } from "./format";
import { HOST_VIEWS, HostTab } from "./HostTab";
import { ImagesTab } from "./ImagesTab";
import { ImageTab } from "./ImageTab";
import { NetworksTab } from "./NetworksTab";
import { NetworkTab } from "./NetworkTab";
import { trustHostKey as trustOnHost } from "@/profiles/ssh-hosts";
import { hostOf, isPlainTcp, profile, targetOf } from "./profile";
import { PROJECT_VIEWS, ProjectTab } from "./ProjectTab";
import { StatsTab } from "./StatsWatch";
import { dockerTreeData, treeContainersOf, treeCountsOf, treeDownOf } from "./tree-data";
import { VolumesTab } from "./VolumesTab";
import { VolumeTab } from "./VolumeTab";

const VIEW_LABELS: Record<(typeof CONTAINER_VIEWS)[number], () => string> = {
  overview: () => i18n.t(($) => $.view.overview, { ns: "docker" }),
  logs: () => i18n.t(($) => $.view.logs, { ns: "docker" }),
  stats: () => i18n.t(($) => $.view.stats, { ns: "docker" }),
  terminal: () => i18n.t(($) => $.view.terminal, { ns: "docker" }),
  files: () => i18n.t(($) => $.view.files, { ns: "docker" }),
  inspect: () => i18n.t(($) => $.view.inspect, { ns: "docker" }),
};
const PROJECT_VIEW_LABELS: Record<(typeof PROJECT_VIEWS)[number], () => string> = {
  logs: () => i18n.t(($) => $.view.logs, { ns: "docker" }),
  containers: () => i18n.t(($) => $.view.containers, { ns: "docker" }),
  stats: () => i18n.t(($) => $.view.stats, { ns: "docker" }),
};

/** A container's tree node: it opens the container's Overview. */
function containerNode(profileId: string, row: ContainerRow, label = row.name): ResourceNode {
  const stopped = row.state !== "running";
  return {
    id: `${profileId}/containers/${row.name}`,
    label,
    icon: <Icon icon={Cube} />,
    ...(stopped ? { meta: <span className="text-caption-1 text-fg-muted">{stateLabel(row.state)}</span> } : {}),
    open: { kind: "docker.container", params: { id: row.name, view: "overview" }, title: row.name },
  };
}

/** The containers under the tree's Containers: a folder per Compose project, then the others. */
export function containersTree(profileId: string, rows: readonly ContainerRow[], down: readonly string[] = []): ResourceNode[] {
  // A remembered project without containers, dimmed with "Down" (mockup frame c-down-done).
  const downNodes = down
    .filter((project) => !rows.some((r) => r.project === project))
    .map(
      (project): ResourceNode => ({
        id: `${profileId}/projects/${project}`,
        label: project,
        icon: <Icon icon={Stack} className="text-fg-disabled" />,
        meta: <span className="text-caption-1 text-fg-muted">{i18n.t(($) => $.compose.down, { ns: "docker" })}</span>,
        open: { kind: "docker.project", params: { project, view: "logs" }, title: project },
      }),
    );
  return [...downNodes, ...groupByProject(rows).flatMap((group): ResourceNode[] => {
    if (group.project === null) return group.rows.map((r) => containerNode(profileId, r));
    const up = group.rows.filter((r) => r.state === "running").length;
    return [
      {
        id: `${profileId}/projects/${group.project}`,
        label: group.project,
        icon: <Icon icon={Stack} />,
        meta: <span className="text-caption-1 text-fg-muted">{up === group.rows.length ? up : `${up}/${group.rows.length}`}</span>,
        // Double-click opens the project's merged logs (batch 4b).
        open: { kind: "docker.project", params: { project: group.project, view: "logs" }, title: group.project },
        children: group.rows.map((r) => containerNode(profileId, r, r.service && group.rows.filter((o) => o.service === r.service).length === 1 ? r.service : r.name)),
      },
    ];
  })];
}

/** The container segment's siblings: the host's containers, running first. */
async function containerSiblings({ client, connId, profile: p }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.siblings.connectFirst, { ns: "docker" }));
  const rows = [...(await client.docker.containers.list({ connId, all: true }))].sort(byStateThenName);
  return {
    heading: i18n.t(($) => $.siblings.containersOn, { ns: "docker", profile: p.name }),
    items: rows.map((r) => ({ label: r.name, description: stateLabel(r.state), params: { container: r.name } })),
    all: { label: i18n.t(($) => $.siblings.allContainers, { ns: "docker" }), place: { kind: "docker.containers", params: {} } },
  };
}

/** The project segment's siblings: the host's Compose projects. */
async function projectSiblings({ client, connId, profile: p }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.siblings.connectFirst, { ns: "docker" }));
  const projects = await client.docker.compose.projects({ connId });
  return {
    heading: i18n.t(($) => $.siblings.projectsOn, { ns: "docker", profile: p.name }),
    items: projects.map((pr) => ({ label: pr.project, description: pr.down ? i18n.t(($) => $.compose.down, { ns: "docker" }) : i18n.t(($) => $.count.service, { ns: "docker", count: pr.services.length }), params: { project: pr.project } })),
    all: { label: i18n.t(($) => $.siblings.allContainers, { ns: "docker" }), place: { kind: "docker.containers", params: {} } },
  };
}

export const dockerTool: ToolModule = {
  id: "docker",
  label: "Docker",
  // Docker's trademark guidelines need written approval for the whale in software, so Docker
  // keeps Fluent's box-multiple (DOC-21 Open question 45 (e)).
  icon: BoxMultiple,
  category: "Infrastructure",
  order: 40,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "docker" });
  },
  profile,
  ConnectionForm,
  sidebarTree({ profile: p, connId }): readonly ResourceNode[] {
    const rows = treeContainersOf(connId);
    const down = treeDownOf(connId);
    const counts = treeCountsOf(connId);
    const countMeta = (n: number | undefined) => (n === undefined ? {} : { meta: <span className="text-caption-1 text-fg-muted">{n}</span> });
    const up = rows?.filter((r) => r.state === "running").length ?? 0;
    return [
      {
        id: `${p.id}/stats`,
        label: i18n.t(($) => $.view.stats, { ns: "docker" }),
        icon: <Icon icon={TableSimple} />,
        open: { kind: "docker.stats", params: {}, title: i18n.t(($) => $.watch.tabTitle, { ns: "docker", profile: p.name }) },
      },
      {
        id: `${p.id}/containers`,
        label: i18n.t(($) => $.nav.containers, { ns: "docker" }),
        icon: <Icon icon={BoxMultiple} />,
        ...(rows ? { meta: <span className="text-caption-1 text-fg-muted">{i18n.t(($) => $.nav.containersMeta, { ns: "docker", total: rows.length, up })}</span> } : {}),
        open: { kind: "docker.containers", params: {}, title: i18n.t(($) => $.nav.containersOn, { ns: "docker", profile: p.name }) },
        ...(rows && (rows.length > 0 || down.length > 0) ? { children: containersTree(p.id, rows, down), expanded: true } : {}),
      },
      {
        id: `${p.id}/images`,
        label: i18n.t(($) => $.nav.images, { ns: "docker" }),
        ...countMeta(counts.images),
        icon: <Icon icon={Image} />,
        open: { kind: "docker.images", params: {}, title: i18n.t(($) => $.nav.imagesOn, { ns: "docker", profile: p.name }) },
      },
      {
        id: `${p.id}/volumes`,
        label: i18n.t(($) => $.nav.volumes, { ns: "docker" }),
        ...countMeta(counts.volumes),
        icon: <Icon icon={HardDrive} />,
        open: { kind: "docker.volumes", params: {}, title: i18n.t(($) => $.nav.volumesOn, { ns: "docker", profile: p.name }) },
      },
      {
        id: `${p.id}/networks`,
        label: i18n.t(($) => $.nav.networks, { ns: "docker" }),
        ...countMeta(counts.networks),
        icon: <Icon icon={Globe} />,
        open: { kind: "docker.networks", params: {}, title: i18n.t(($) => $.nav.networksOn, { ns: "docker", profile: p.name }) },
      },
      {
        id: `${p.id}/host`,
        label: i18n.t(($) => $.nav.host, { ns: "docker" }),
        icon: <Icon icon={Server} />,
        open: { kind: "docker.host", params: {}, title: i18n.t(($) => $.nav.hostOn, { ns: "docker", profile: p.name }) },
      },
    ];
  },
  sidebarData: dockerTreeData,
  // DOC-21 §3.7: /docker/<profile>/stats, …/containers, …/containers/<name>/<view>,
  // …/projects/<project>/<view>, …/images, …/images/<tag or id>, …/volumes, …/volumes/<name>,
  // …/networks, …/networks/<name or id>, …/host, …/host/disk-usage, …/host/events.
  // The tree that follows the tab (DOC-21 §3.2.1): a container wherever the tree draws it (under
  // its Compose project or not; the shell finds it), a project under Containers.
  nodeOfTab: ({ kind, params }, p) => {
    const name = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
    switch (kind) {
      case "docker.container":
        return [`${p.id}/containers`, `${p.id}/containers/${name("id")}`];
      case "docker.project":
        return [`${p.id}/containers`, `${p.id}/projects/${name("project")}`];
      case "docker.containers":
        return [`${p.id}/containers`];
      case "docker.stats":
        return [`${p.id}/stats`];
      case "docker.image":
      case "docker.images":
        return [`${p.id}/images`];
      case "docker.volume":
      case "docker.volumes":
        return [`${p.id}/volumes`];
      case "docker.network":
      case "docker.networks":
        return [`${p.id}/networks`];
      case "docker.host":
        return [`${p.id}/host`];
      default:
        return [];
    }
  },
  tabKinds: {
    "docker.stats": {
      title: () => i18n.t(($) => $.view.stats, { ns: "docker" }),
      Component: StatsTab,
      href: () => ({ path: "stats" }),
    },
    "docker.containers": {
      title: () => i18n.t(($) => $.nav.containers, { ns: "docker" }),
      Component: ContainersTab,
      href: () => ({ path: "containers" }),
    },
    "docker.container": {
      title: (params) => str(params["id"]) || i18n.t(($) => $.nav.container, { ns: "docker" }),
      Component: ContainerTab,
      href: (params) => (str(params["id"]) ? { path: path("containers", str(params["id"]), viewOf(params, CONTAINER_VIEWS, "overview")) } : null),
    },
    "docker.project": {
      title: (params) => str(params["project"]) || i18n.t(($) => $.nav.project, { ns: "docker" }),
      Component: ProjectTab,
      href: (params) => (str(params["project"]) ? { path: path("projects", str(params["project"]), viewOf(params, PROJECT_VIEWS, "logs")) } : null),
    },
    "docker.images": {
      title: () => i18n.t(($) => $.nav.images, { ns: "docker" }),
      Component: ImagesTab,
      href: () => ({ path: "images" }),
    },
    "docker.image": {
      title: (params) => imageTitle(str(params["id"])) || i18n.t(($) => $.nav.image, { ns: "docker" }),
      Component: ImageTab,
      href: (params) => (str(params["id"]) ? { path: path("images", str(params["id"])) } : null),
    },
    "docker.volumes": {
      title: () => i18n.t(($) => $.nav.volumes, { ns: "docker" }),
      Component: VolumesTab,
      href: () => ({ path: "volumes" }),
    },
    "docker.volume": {
      title: (params) => str(params["id"]) || i18n.t(($) => $.nav.volume, { ns: "docker" }),
      Component: VolumeTab,
      href: (params) => (str(params["id"]) ? { path: path("volumes", str(params["id"])) } : null),
    },
    "docker.networks": {
      title: () => i18n.t(($) => $.nav.networks, { ns: "docker" }),
      Component: NetworksTab,
      href: () => ({ path: "networks" }),
    },
    "docker.network": {
      title: (params) => str(params["id"]) || i18n.t(($) => $.nav.network, { ns: "docker" }),
      Component: NetworkTab,
      href: (params) => (str(params["id"]) ? { path: path("networks", str(params["id"])) } : null),
    },
    "docker.host": {
      title: () => i18n.t(($) => $.nav.host, { ns: "docker" }),
      Component: HostTab,
      href: (params) => {
        const view = viewOf(params, HOST_VIEWS, "overview");
        return { path: view === "overview" ? "host" : path("host", view) };
      },
    },
  },
  routes: (parent: AnyRoute) => [
    placeRoute(parent, "stats", () => i18n.t(($) => $.view.stats, { ns: "docker" }), () => ({ kind: "docker.stats", params: {} })),
    placeRoute(parent, "containers", () => i18n.t(($) => $.nav.containers, { ns: "docker" }), () => ({ kind: "docker.containers", params: {} }), {
      children: (containers) => [
        levelRoute(
          containers,
          "$container",
          (p) => p["container"] ?? "",
          (container) => CONTAINER_VIEWS.map((view) => placeRoute(container, view, VIEW_LABELS[view], (p) => ({ kind: "docker.container", params: { id: p["container"] ?? "", view } }))),
          containerSiblings,
        ),
      ],
    }),
    // The Projects crumb opens the containers, grouped by project.
    placeRoute(parent, "projects", () => i18n.t(($) => $.nav.projects, { ns: "docker" }), () => ({ kind: "docker.containers", params: {} }), {
      children: (projects) => [
        levelRoute(
          projects,
          "$project",
          (p) => p["project"] ?? "",
          (project) => PROJECT_VIEWS.map((view) => placeRoute(project, view, PROJECT_VIEW_LABELS[view], (p) => ({ kind: "docker.project", params: { project: p["project"] ?? "", view } }))),
          projectSiblings,
        ),
      ],
    }),
    placeRoute(parent, "images", () => i18n.t(($) => $.nav.images, { ns: "docker" }), () => ({ kind: "docker.images", params: {} }), {
      children: (images) => [placeRoute(images, "$image", (p) => imageTitle(p["image"] ?? ""), (p) => ({ kind: "docker.image", params: { id: p["image"] ?? "" } }))],
    }),
    placeRoute(parent, "volumes", () => i18n.t(($) => $.nav.volumes, { ns: "docker" }), () => ({ kind: "docker.volumes", params: {} }), {
      children: (volumes) => [placeRoute(volumes, "$volume", (p) => p["volume"] ?? "", (p) => ({ kind: "docker.volume", params: { id: p["volume"] ?? "" } }))],
    }),
    placeRoute(parent, "networks", () => i18n.t(($) => $.nav.networks, { ns: "docker" }), () => ({ kind: "docker.networks", params: {} }), {
      children: (networks) => [placeRoute(networks, "$network", (p) => p["network"] ?? "", (p) => ({ kind: "docker.network", params: { id: p["network"] ?? "" } }))],
    }),
    placeRoute(parent, "host", () => i18n.t(($) => $.nav.host, { ns: "docker" }), () => ({ kind: "docker.host", params: {} }), {
      children: (host) => [
        placeRoute(host, "disk-usage", () => i18n.t(($) => $.host.disk, { ns: "docker" }), () => ({ kind: "docker.host", params: { view: "disk-usage" } })),
        placeRoute(host, "events", () => i18n.t(($) => $.host.events, { ns: "docker" }), () => ({ kind: "docker.host", params: { view: "events" } })),
      ],
    }),
  ],
  actions: [],
  async connect(client, record) {
    const out = await client.docker.connect({ profileId: record.id });
    return { connId: out.connId };
  },
  async disconnect(client, connId) {
    await client.docker.disconnect({ connId });
  },
  // The key belongs to the profile's SSH host (DOC-23 §4.3): every user of the host follows.
  async trustHostKey(client, record, key) {
    await trustOnHost(client, hostOf(record), key);
  },
  targetOf,
  profileBadges(record) {
    return isPlainTcp(record.fields) ? [{ label: i18n.t(($) => $.tool.unencrypted, { ns: "docker" }), tone: "warning", hint: i18n.t(($) => $.tool.unencryptedHint, { ns: "docker" }) }] : [];
  },
};
