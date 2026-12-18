// TSK-117 and DOC-29 (TSK-211 to TSK-214), the connection tree against the lab's routes profile
// (squid, Dante, two jump hosts, targets on an internal network that only a proxy or a jump host
// reaches) with the Docker, Temporal and LangGraph profiles beside it. Named routes are gone: every
// SSH host, proxy and connection has one line saying where it is reached from. The server's checks:
// tests/tree.rs (lines, confirmation, secrets, impact check, Docker sockets), tests/tree_migration.rs
// (what an old store's routes become, and an old file's import), tests/docker.rs,
// tests/nats.rs and tests/langgraph.rs (the tools through a proxy), tests/registry_path.rs (the Schema Registry), the team that shares one SSH host (tests/docker.rs, tests/docker_lab.rs), tests/routes_lab.rs (feature lab-tests) and
// net-route's own lab test. The UI's: test/network.test.tsx and test/connection-tree.test.ts
// (jsdom); the screens are walked by the `network-map` checklist. Run
// `pnpm --filter @byterygon/mightyconsole acceptance routes --lab-up --strict`.
import { type Checklist, cargo, command, vitest } from "../checklist.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

export default {
  id: "routes",
  task: "TSK-214",
  title: "Connection tree: proxies, SSH hosts and the line into each thing",
  builtWhen: "apps/mightyconsole/server/src/profiles/tree.rs",
  lab: ["routes", "docker", "temporal", "langgraph", "kafka"],
  items: [
    {
      id: "lines",
      text: "(DOC-29) Every SSH host, proxy and connection has one line (Reached from) saved in the same call as the thing; a connection never connects Direct on its own (from nothing is refused); no loop, one owner per chain; a proxy's password and a command line's secret variables are write-only; a thing with something below it is not deleted; export and import carry each connection's chain, never a secret value.",
      lab: false,
      checks: [
        cargo("a_connection_follows_its_reached_from_and_never_connects_direct"),
        cargo("lines_make_no_loop_and_keep_one_owner"),
        cargo("a_connection_s_own_reached_from_takes_its_secrets_a_change_higher_up_keeps_them"),
        vitest("test/connection-tree.test.ts", "export and import"),
      ],
    },
    {
      id: "migration",
      text: "(DOC-29 Migration) What an old store's routes become: every connection takes exactly the hops it took before, with its secrets and trusted keys; a host reached two ways is copied; a missing route is reached from nothing; the old routes and links stay in the backup table; an old export file with routes still imports and follows the same rule.",
      lab: false,
      checks: [
        cargo("every_connection_takes_the_hops_it_took_before"),
        cargo("a_start_over_routes_gives_every_connection_its_line"),
        cargo("an_import_carries_lines_and_an_old_file_s_routes_follow_the_same_rule"),
      ],
    },
    {
      id: "hop-kinds",
      text: "(DOC-23 §4) Each hop kind reaches a target only a proxy or a jump host reaches: HTTP CONNECT (http and https, Basic), SOCKS5 (user and password), an SSH jump host, an SSH command, a local command, and the System proxy when chosen.",
      lab: true,
      checks: [command("net-route through the lab's proxies", ["cargo", "test", "-p", "net-route", "--locked", "--features", "lab-tests", "--test", "lab"])],
    },
    {
      id: "multi-hop",
      text: "(DOC-29) An SSH host behind another is a multi-hop path: the SSH host Test of jump2 goes through jump1, each key trusted in its own SSH host.",
      lab: true,
      checks: [lab("the_tree_tests_a_host_behind_another_and_docker_keeps_its_way_through_the_migration")],
    },
    {
      id: "tools",
      text: "(DOC-29 Docker) Docker over TCP (with TLS end to end, or plain with its warning) and a Docker unix socket on an SSH host, Temporal (with its codec server and S3) and LangGraph connect through the line into the connection.",
      lab: true,
      checks: [
        cargo("a_docker_api_port_is_reached_through_a_proxy"),
        cargo("a_langgraph_server_is_reached_through_a_route"),
        cargo("a_docker_socket_on_an_ssh_host_goes_through_the_host_s_path"),
        lab("docker_on_the_internal_network_over_tcp_through_squid_and_with_tls_through_dante"),
        lab("temporal_and_langgraph_through_squid"),
      ],
    },
    {
      id: "nats",
      text: "(TSK-118, DOC-23 §7 and Open question (a)) NATS connects along the line into it, though its client takes no dialer: through HTTP CONNECT, SOCKS5, an SSH channel and an SSH command (`nc` on a login that may not forward). TLS checks the server's own name, never the loopback address the client dials; the cluster's announced servers are not dialled; a local listener takes one connection each time it is armed; and after the path's SSH session drops the connection says reconnecting, then connected, by itself.",
      lab: true,
      checks: [
        cargo("a_listener_takes_one_connection_each_time_it_is_armed"),
        cargo("tls_along_a_path_checks_the_server_s_real_name"),
        cargo("a_path_s_outage_is_told_with_its_hop_and_the_client_comes_back_along_it"),
        lab("nats_with_tls_through_squid_and_dante_checks_the_server_s_own_name"),
        lab("nats_behind_a_jump_host_comes_back_after_its_session_drops"),
      ],
    },
    {
      id: "registry",
      text: "(TSK-298, DOC-23 §4.1 and (cx)) The Schema Registry of a NATS or Kafka connection goes along the connection's path for every use (connect, the registry's Test, decoding, producing, the subjects): through HTTP CONNECT, SOCKS5 and an SSH host. TLS checks the registry's own name and CA end to end, its credentials go to it alone, the outbound policy checks its name; a path that fails names the hop and nothing is dialled from this server, though it could reach the address; a draft goes its own way; two connections share no schema.",
      lab: true,
      checks: [
        cargo("a_registry_beside_a_path_is_reached_along_it_for_every_use_and_never_from_here"),
        cargo("tls_and_credentials_along_a_path_are_the_registry_s_own"),
        cargo("a_draft_s_registry_goes_the_draft_s_way_without_the_stored_password"),
        cargo("connections_that_reach_different_registries_at_one_address_share_no_schema"),
        cargo("every_tool_connects_through_the_outbound_policy", { label: "a registry's name behind a proxy, denied and allowed" }),
        command("redirects and proxy variables lead nowhere", ["cargo", "test", "-p", "message-codecs", "--locked", "--test", "codecs", "redirects_and_proxy_variables_lead_nowhere"]),
        lab("a_registry_behind_the_hop_serves_nats_and_kafka_through_squid_dante_and_a_jump_host"),
        lab("a_registry_this_server_could_reach_is_not_dialled_when_the_path_fails"),
      ],
    },
    {
      id: "errors-per-hop",
      text: "(DOC-23 §9, (q)) A failure names the hop (or the target) and its kind: a tool's error carries ToolError.hop through hyper and tonic, and the error state draws the path with the failing hop red and the later ones Not tried.",
      lab: false,
      checks: [cargo("a_hop_that_refuses_is_named_in_docker_s_error"), vitest("test/network.test.tsx", "a failing hop")],
    },
    {
      id: "host-key-on-a-jump-host",
      text: "(DOC-23 4.3, (r)) An SSH hop's unknown key stops the connection before any login, names the hop and the SSH host, and Trust saves it into that SSH host; the Docker host's own key behind the jump host is asked for next.",
      lab: true,
      checks: [lab("docker_over_ssh_through_a_jump_host_trusts_each_key_in_its_own_ssh_host")],
    },
    {
      id: "team-shares-a-host",
      text: "(TSK-167, DOC-23 (ae), DOC-25 §3.4.2, DOC-27) A team shares one SSH host with two users: the administrator (profiles.manage) or a workspace's admin saves the host once with its key or password and a shared or workspace Docker connection reached from it; a viewer, or a member of the assigned group, connects through the host's login and sees where it goes but never a secret, and may not edit, delete or test it with its stored login; a person outside every role or group that covers the connection sees no host and is refused the connection; a viewer or member cannot create a shared host.",
      lab: true,
      checks: [
        cargo("a_shared_ssh_host_is_used_by_the_roles_that_read_the_connection_and_its_key_stays_on_the_server"),
        cargo("a_workspace_s_ssh_host_is_used_by_the_group_assigned_and_by_nobody_outside_it"),
        lab("a_team_shares_one_ssh_host_and_only_those_who_read_the_connection_use_it"),
      ],
    },
    {
      id: "command-line",
      text: "(DOC-23 4.4, 11.3, (s)) A local command needs profiles.hostAccess; a command line starts not confirmed and nothing below it can be tested or used until a person confirms it after reading it in full; a changed argument asks again.",
      lab: false,
      checks: [cargo("a_command_line_needs_host_access_and_a_confirmation"), vitest("test/network.test.tsx", "a command is read before it is confirmed")],
    },
  ],
} satisfies Checklist;
