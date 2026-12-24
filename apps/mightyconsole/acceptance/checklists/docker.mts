// TSK-81, Docker over SSH (Mightyconsole spec section 18, against the lab's docker-host), and
// TSK-116's transports (item transports: the local socket and TCP with or without TLS, DOC-23 §6). The
// server's checks: tests/docker.rs against a stand-in SSH server, tests/docker_lab.rs (feature
// lab-tests) against the lab's sshd and Docker. The UI's: test/docker.test.tsx and
// test/docker-containers.test.tsx (jsdom), and a walk in the browser against the lab. Batch 1
// wired host-key and errors, batch 2b the containers and the logs, batch 2c stats and exec, batch 3
// the images, volumes and networks (test/docker-resources.test.tsx), batch 4 the approved extras
// (test/docker-host.test.tsx: disk usage and events on the Host page, Processes, the tree's
// counts; test/docker-project.test.tsx: a Compose project's logs merged; test/docker-files.test.tsx:
// the read-only Files); TSK-244 the Stats of every container (test/docker-stats.test.tsx). Run `pnpm --filter @byterygon/mightyconsole acceptance docker --lab-up --strict`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, type Checklist, browser, cargo, command, manual, vitest, confirmDestroy, sortAndResize } from "../checklist.mts";

const LAB_GENERATED = join(dirname(fileURLToPath(import.meta.url)), "../../lab/.generated");

/** Adds the lab's Docker host as the profile `lab` (plain TCP, the lab's port 2375) and waits for the resource tree. */
async function labTree({ lab, until, run, shot }: Pick<BrowserContext, "lab" | "until" | "run" | "shot">): Promise<void> {
  const docker = (lab?.["docker"] ?? null) as { tcp: { plain: string } } | null;
  if (!docker) throw new Error("the lab's docker credentials are missing (run `lab up docker`)");
  await until(`__mc.button("Docker")`, "the tool rail");
  await run(`__mc.click(__mc.button("Docker"))`);
  await until(`__mc.has("No Docker connections added") || __mc.item("lab")`, "the Docker connection list");
  if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
    // Since TSK-213 the sheet has no SSH transport of its own (an SSH host is a node of the tree):
    // the lab's Engine over plain TCP from this server, the warning accepted.
    const [host, port] = docker.tcp.plain.split(":");
    const inDialog = (selector: string, label: string) => `[...document.querySelectorAll("[role=dialog] ${selector}")].find((el) => el.textContent.trim() === ${JSON.stringify(label)})`;
    await run(`__mc.click(__mc.button("Add connection"))`);
    await until(`__mc.field("Name") && ${inDialog("button, [role=radio]", "TCP")}`, "the profile sheet");
    await run(`__mc.type(__mc.field("Name"), "lab")`);
    await run(`__mc.click(${inDialog("button, [role=radio]", "TCP")})`);
    await until(`__mc.field("Host")`, "the TCP fields");
    await run(`__mc.type(__mc.field("Host"), ${JSON.stringify(host)})`);
    await run(`__mc.type(__mc.field("Port"), ${JSON.stringify(port)})`);
    await run(`__mc.click(document.querySelector("[role=dialog] [role=checkbox][aria-checked=true]"))`);
    await until(`__mc.has(${JSON.stringify(`I understand, and I accept this for ${host}`)})`, "the unencrypted warning");
    await run(`__mc.click([...document.querySelectorAll("[role=dialog] [role=checkbox]")].pop())`);
    await shot("profile sheet");
    await run(`__mc.click(${inDialog("button", "Save")})`);
    try {
      await until(`__mc.item("lab")`, "the saved profile", 8_000);
    } catch (e) {
      await shot("profile sheet after Save");
      const errors = await run<string>(`[...document.querySelectorAll("[role=dialog] [data-slot=field-error], [role=dialog] [role=alert]")].map((el) => el.textContent.trim()).join("; ")`);
      throw new Error(`${(e as Error).message}${errors ? `: ${errors}` : ""}`);
    }
  }
  await run(`__mc.dblclick(__mc.item("lab"))`);
  await until(`__mc.has("Trust lab?") || __mc.item("Containers")`, "the trust dialog or the tree");
  if (await run<boolean>(`__mc.has("Trust lab?")`)) {
    await shot("host key on first use");
    await run(`__mc.click(__mc.button("Trust and connect"))`);
  }
  await until(`__mc.item("Containers")`, "the resource tree");
}

/**
 * The lab's Docker over SSH, as a person adds it (DOC-29): the SSH host `lab-host` with the lab's
 * key, trusted at Test, then the connection `lab-ssh` reached from it, connected. Compose Up runs
 * only on such a connection.
 */
async function labSshTree({ page, origin, lab, until, run, shot }: Pick<BrowserContext, "page" | "origin" | "lab" | "until" | "run" | "shot">): Promise<void> {
  const docker = (lab?.["docker"] ?? null) as { host: string; port: number; user: string; keyFile: string } | null;
  if (!docker) throw new Error("the lab's docker credentials are missing (run `lab up docker`)");
  const key = readFileSync(join(LAB_GENERATED, docker.keyFile), "utf8");
  const inDialog = (selector: string, label: string) => `[...document.querySelectorAll("[role=dialog] ${selector}")].find((el) => el.textContent.trim() === ${JSON.stringify(label)})`;
  const option = (text: string) => `[...document.querySelectorAll("[role=option]")].find((o) => o.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  // By its address: beside the tree the page has no room for its section tabs (TSK-308).
  await page.navigate(`${origin}/settings/network`);
  await until(`__mc.button("SSH host")`, "the network map");
  await run(`__mc.click(__mc.button("SSH host"))`);
  // "Private key" is also the authentication choice's label.
  const keyText = `document.querySelector("[role=dialog] textarea")`;
  await until(`__mc.field("Username") && ${keyText}`, "the SSH host sheet");
  await run(`__mc.type(__mc.field("Name"), "lab-host")`);
  await run(`__mc.type(__mc.field("Host"), ${JSON.stringify(docker.host)})`);
  await run(`__mc.type(__mc.field("Port"), ${JSON.stringify(String(docker.port))})`);
  await run(`__mc.type(__mc.field("Username"), ${JSON.stringify(docker.user)})`);
  await run(`__mc.type(${keyText}, ${JSON.stringify(key)})`);
  await run(`__mc.click(${inDialog("button", "Test")})`);
  await until(`__mc.button("Trust and connect") || __mc.button("Trust") || __mc.has("The login works")`, "the host's key", 20_000);
  await run(`__mc.has("The login works") || __mc.click(__mc.button("Trust and connect") ?? __mc.button("Trust"))`);
  await until(`__mc.has("The login works")`, "the login", 20_000);
  await run(`__mc.click(${inDialog("button", "Save host")})`);
  await until(`!${keyText} && __mc.has("lab-host")`, "the saved host", 10_000);
  await shot("ssh host");
  await until(`!document.querySelector("[role=dialog]")`, "the SSH host sheet closed");

  await run(`__mc.click(__mc.button("Docker"))`);
  await until(`__mc.button("Add connection")`, "the Docker connection list");
  await run(`__mc.click(__mc.button("Add connection"))`);
  await until(`__mc.field("Name")`, "the profile sheet");
  await run(`__mc.type(__mc.field("Name"), "lab-ssh")`);
  // Reached from is a closed section of the sheet while it holds This server (TSK-305).
  await run(`__mc.click([...document.querySelectorAll("[role=dialog] [data-slot=collapsible-trigger]")].find((b) => b.textContent.startsWith("Reached from")))`);
  await until(`document.querySelector("[role=dialog] [aria-label='Reached from']")`, "the Reached from section");
  await run(`__mc.click(document.querySelector("[role=dialog] [aria-label='Reached from']"))`);
  await until(option("lab-host"), "lab-host in Reached from");
  await run(`__mc.click(${option("lab-host")})`);
  await until(`document.querySelector("[role=dialog] [aria-label='Reached from']").textContent.includes("lab-host")`, "reached from lab-host");
  await shot("profile sheet over ssh");
  await run(`__mc.click(${inDialog("button", "Save")})`);
  await until(`__mc.item("lab-ssh")`, "the saved profile", 10_000);
  await run(`__mc.dblclick(__mc.item("lab-ssh"))`);
  await until(`__mc.item("Containers")`, "the resource tree", 20_000);
}

/** The visible tab panel's buttons whose text is `label`. */
const visible = (label: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) button, [role=tabpanel]:not([hidden]) a[data-place]")].find((b) => b.textContent.trim() === ${JSON.stringify(label)} && b.offsetParent !== null)`;

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

/** The ssh-agent login against the lab: an agent of its own (a short socket path), holding the lab key only. */
const AGENT = [
  "set -e",
  'sock="/tmp/mc-agent-$$.sock"',
  'eval "$(ssh-agent -a "$sock" -s)" >/dev/null',
  'trap \'kill "$SSH_AGENT_PID"\' EXIT',
  'test "$SSH_AUTH_SOCK" = "$sock"',
  "ssh-add apps/mightyconsole/lab/.generated/ssh/lab_ed25519",
  "MIGHTYCONSOLE_LAB_DOCKER_AGENT=1 cargo test -p mightyconsole-server --features lab-tests --test integration -- lab_trust_on_first_use_then_every_login_method",
].join("\n");

export default {
  id: "docker",
  task: "TSK-81",
  title: "Docker over SSH",
  builtWhen: "apps/mightyconsole/server/src/tools/docker",
  lab: ["docker"],
  items: [
    {
      id: "stored-profile",
      text: "(TSK-139, DOC-25 §3.4.7) A profile stored on the server connects by reference: the server opens its secrets, which the browser never holds; Test connection uses the draft's secrets for that call only, and the stored ones only while the draft keeps its target.",
      lab: true,
      checks: [
        lab("a_stored_profile_logs_in_with_its_secrets_and_a_draft_keeps_its_target"),
      ],
    },
    {
      id: "host-key",
      text: "First connect shows the host key fingerprint and connects only after Trust; a changed key is refused until replaced; private key, key with passphrase, password and agent all work.",
      lab: true,
      checks: [
        cargo("an_unknown_host_key_stops_the_connection_before_any_login"),
        cargo("passwords_and_keys_are_checked_and_never_echoed"),
        command("lab: trust on first use, a changed key, key, key with passphrase, password and ssh-agent", ["sh", "-c", AGENT], { requires: ["ssh-agent", "ssh-add"] }),
        vitest("test/docker.test.tsx", "trust on first use in the shell"),
        vitest("test/docker.test.tsx", "host key dialog"),
      ],
    },
    {
      id: "containers",
      text: "Containers list grouped by Compose project and updated through events; start, stop, restart; remove with confirmation and options.",
      lab: true,
      checks: [
        cargo("containers_are_listed_acted_on_and_their_logs_split_by_stream"),
        lab("lab_containers_their_logs_and_the_events"),
        vitest("test/docker-containers.test.tsx", "Containers"),
        vitest("test/docker-containers.test.tsx", "helpers"),
        vitest("test/docker-lists.test.tsx"),
        browser("the lab's containers by project, a container's overview", async ({ page, origin, lab: credentials, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await run(`__mc.dblclick(__mc.item("Containers"))`);
          await until(`location.pathname === "/docker/lab/containers" && ${visible("shop-web-1")} && __mc.has("No project")`, "the containers grouped by project");
          await until(`__mc.has("Live") && !__mc.has("Live updates stopped")`, "the list live");
          await shot("containers by project");
          const restore = await sortAndResize({ run, until }, "Containers", "Name");
          await shot("containers sorted by name inside their projects, a column resized");
          await restore();
          // The approved lists (TSK-372): five columns, one State text, the actions of a selected row in the header.
          const table = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='Containers']")].find((t) => t.offsetParent !== null)`;
          const heads = await run<string>(`[...${table}.querySelectorAll("thead th")].map((th) => th.textContent.trim()).filter(Boolean).join()`);
          if (heads !== "Name,Image,State,Ports,Created") throw new Error(`Containers: the columns are ${heads}`);
          const rowOf = (name: string) => `[...${table}.querySelectorAll("tbody tr")].find((r) => r.cells[1]?.querySelector("button, a")?.textContent.trim() === ${JSON.stringify(name)})`;
          await until(`/^Running · .+/.test(${rowOf("tty")}.cells[3].textContent) && /^Exited \\(\\d+\\) · .+/.test(${rowOf("stopped")}.cells[3].textContent)`, "the State of a running and of an ended container");
          const inHeader = (label: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) header button")].find((b) => b.offsetParent !== null && b.textContent.trim() === ${JSON.stringify(label)})`;
          await run(`__mc.click(${rowOf("tty")}.querySelector("[role=checkbox]"))`);
          await until(`${inHeader("Restart")} && ${inHeader("Start")}.disabled`, "the actions in the header, Start off for a running container");
          await shot("containers, a row selected");
          await run(`__mc.click(${inHeader("Restart")})`);
          await until(`!${inHeader("Restart")} && document.activeElement?.getAttribute("aria-label") === "Select every container shown"`, "tty restarted, the selection cleared, the focus on Select every container shown", 30_000);
          await run(`__mc.click(${visible("shop-worker-1")})`);
          await until(`location.pathname === "/docker/lab/containers/shop-worker-1/overview" && __mc.has("Environment")`, "the worker's overview");
          await shot("container overview");
        }),
        manual("Start, Stop, Restart and Remove on the lab's containers from the UI (Remove on a container made for it: `docker run --name scratch busybox:1.37 true` on the docker-host)"),
      ],
    },
    {
      id: "logs-exec",
      text: "Logs with stdout and stderr separated (and the TTY container); live stats; exec terminal with resize and exit code.",
      lab: true,
      checks: [
        vitest("test/docker-containers.test.tsx", "a container"),
        browser("the worker's logs, stdout and stderr apart, followed", async ({ page, origin, lab: credentials, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await run(`__mc.dblclick(__mc.item("Containers"))`);
          await until(`${visible("shop-worker-1")}`, "the containers");
          await run(`__mc.click(${visible("shop-worker-1")})`);
          await until(`__mc.has("Environment")`, "the worker's overview");
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Logs" && t.offsetParent !== null))`);
          await until(`location.pathname.endsWith("/shop-worker-1/logs") && __mc.has("worker tick") && __mc.has("warning")`, "the worker's stdout and stderr");
          await shot("logs, stdout and stderr");
          // The newest tick shown (the viewer keeps the newest line in view while following).
          const ticks = `Math.max(0, ...[...document.querySelectorAll("[role=log] *")].map((el) => /^worker tick (\\d+)$/.exec(el.childElementCount === 0 ? el.textContent.trim() : "")).filter(Boolean).map((m) => Number(m[1])))`;
          const before = await run<number>(ticks);
          await until(`${ticks} > ${before}`, "a followed line (the worker writes every 2 s)", 10_000);
          await run(`__mc.click([...document.querySelectorAll("[role=tabpanel]:not([hidden]) button, [role=tabpanel]:not([hidden]) a[data-place]")].find((b) => b.textContent.trim() === "stderr" && b.offsetParent !== null))`);
          await until(`!__mc.has("worker tick") && __mc.has("warning")`, "stderr only");
          await shot("logs, stderr only");
        }),
        cargo("an_exec_terminal_takes_input_resizes_and_ends_with_the_exit_code"),
        cargo("stats_come_as_samples_and_a_stopped_container_has_none"),
        lab("lab_an_exec_shell_and_live_stats"),
        vitest("test/docker-containers.test.tsx", "stats and the terminal"),
        browser("the worker's stats, then a shell in it to its exit code", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const tab = (label: string) => `__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === ${JSON.stringify(label)} && t.offsetParent !== null))`;
          const rows = `([...document.querySelectorAll("[role=tabpanel]:not([hidden]) .xterm-rows")].map((r) => r.textContent).join("\\n"))`;
          /** Types a line into xterm.js as a keyboard does (its hidden text area, then Enter). */
          const typeLine = async (text: string) => {
            await run(`document.querySelector("[role=tabpanel]:not([hidden]) .xterm-helper-textarea").focus()`);
            await page.send("Input.insertText", { text });
            for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
          };
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await run(`__mc.dblclick(__mc.item("Containers"))`);
          await until(`${visible("shop-worker-1")}`, "the containers");
          await run(`__mc.click(${visible("shop-worker-1")})`);
          await until(`__mc.has("Environment")`, "the worker's overview");
          await run(tab("Stats"));
          await until(`location.pathname.endsWith("/shop-worker-1/stats") && __mc.has("PIDs") && /of \\d+ CPUs?/.test(document.body.textContent)`, "the stat tiles");
          // A few samples, so the charts have lines.
          await until(`document.querySelectorAll("[role=tabpanel]:not([hidden]) [aria-label='Samples, newest first'] tbody tr").length > 0 || (${visible("Table")} && (__mc.click(${visible("Table")}), false))`, "the samples table", 10_000);
          await until(`document.querySelectorAll("[role=tabpanel]:not([hidden]) [aria-label='Samples, newest first'] tbody tr").length >= 3`, "three samples", 10_000);
          await shot("stats, samples");
          await run(`__mc.click(${visible("Table")})`);
          await until(`document.querySelector("[aria-label='CPU, last 5 minutes']")`, "the charts");
          await shot("stats, charts");
          await run(tab("Terminal"));
          await until(`location.pathname.endsWith("/shop-worker-1/terminal") && ${visible("Connect")}`, "the terminal's Connect");
          await run(`__mc.click(${visible("Connect")})`);
          await until(`${visible("Disconnect")} && ${rows}.includes("#")`, "sh's prompt (busybox has no bash)");
          await typeLine("echo hi-$((1+2))");
          await until(`${rows}.includes("hi-3")`, "the command's output");
          await typeLine("stty size");
          await until(`/\\d+ \\d+/.test(${rows}.split("stty size")[1] ?? "")`, "the TTY's size");
          await shot("terminal");
          await typeLine("exit 3");
          await until(`__mc.has("Exited with code 3") && ${rows}.includes("[exited with code 3]")`, "the exit code");
          await shot("terminal, exited");
        }),
      ],
    },
    {
      id: "resources",
      text: "Images, volumes and networks: list, inspect, remove with the in-use refusal; the host info.",
      lab: true,
      checks: [
        cargo("images_volumes_and_networks_show_what_uses_them_and_refusals_come_back_per_item"),
        lab("lab_images_volumes_and_networks_with_docker_s_refusals"),
        vitest("test/docker-resources.test.tsx", "images"),
        vitest("test/docker-resources.test.tsx", "volumes and networks"),
        vitest("test/docker-pages.test.tsx"),
        browser("from a container to its image, its volume and its network, and back", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const at = (path: string) => `decodeURIComponent(location.pathname) === ${JSON.stringify(path)}`;
          const overview = `${at("/docker/lab/containers/stopped/overview")} && __mc.has("Environment")`;
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await run(`__mc.dblclick(__mc.item("Containers"))`);
          await until(visible("stopped"), "the containers");
          await run(`__mc.click(${visible("stopped")})`);
          await until(overview, "the container's overview");
          /** Opens a link of the overview, checks the page, and comes back by its Used by. */
          const visit = async (label: string, path: string, text: string, what: string) => {
            await run(`__mc.click(${visible(label)})`);
            await until(`${path} && __mc.has("Live") && __mc.has(${JSON.stringify(text)}) && ${visible("stopped")}`, what);
            await shot(what);
            await run(`__mc.click(${visible("stopped")})`);
            await until(overview, `the overview again, from ${what}`);
          };
          // The seed pulls busybox by its digest, so the image has no tag: its page is opened by the image ID.
          await visit("busybox:1.37", `/^\\/docker\\/lab\\/images\\/sha256:[0-9a-f]{64}$/.test(decodeURIComponent(location.pathname))`, "What its containers run by default", "the image's page");
          await visit("lab-cache", at("/docker/lab/volumes/lab-cache"), "/var/lib/docker/volumes/lab-cache/_data", "the volume's page");
          await visit("lab-net", at("/docker/lab/networks/lab-net"), "Gateway", "the network's page");
        }),
        // The walk removes lab-scratch and lab-scratch-net; the seed brings them back.
        command("lab: seed the docker host again (lab-scratch, lab-scratch-net)", ["node", "apps/mightyconsole/lab/lab.mts", "seed", "docker"]),
        browser("images, volumes and networks: in use refused, inspect, unused ones removed; the host", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const row = (table: string, text: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='${table}'] tbody tr")].find((r) => r.textContent.includes(${JSON.stringify(text)}))`;
          const inDialog = (label: string) => `[...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
          const removeItem = `[...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.trim().startsWith("Remove…"))`;
          const openMenu = async (name: string) => {
            await run(`__mc.click(document.querySelector("[role=tabpanel]:not([hidden]) button[aria-label='Actions for ${name}']"))`);
            await until(removeItem, `the menu of ${name}`);
          };
          const closeMenu = async () => {
            for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
            await until(`!document.querySelector("[role=menuitem]")`, "the menu closed");
          };
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });

          // Images: busybox (pulled by digest) runs in tty and the shop: Remove is off, with why.
          await run(`__mc.dblclick(__mc.item("Images"))`);
          await until(`location.pathname === "/docker/lab/images"`, "the Images tab");
          try {
            await until(`${row("Images", "busybox")}`, "busybox in the images");
          } catch (e) {
            await shot("images, not found");
            throw new Error(`${(e as Error).message}: ${await run<string>(`[...document.querySelectorAll("[role=tabpanel]:not([hidden])")].map((p) => p.textContent.slice(0, 600)).join(" | ") || document.querySelector("main")?.textContent.slice(0, 600)`)}`);
          }
          await shot("images");
          await run(`__mc.click(${row("Images", "busybox")}.querySelector("button[aria-label^='Actions for']"))`);
          await until(`[...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.includes("Remove"))?.getAttribute("aria-disabled") === "true" && __mc.has("Docker refuses to remove an image a running container uses")`, "Remove off for an image in use");
          // Used by names two and "+n more"; the reason names them all.
          await until(`[...document.querySelectorAll("[role=menuitem]")].some((m) => /Remove.*\\btty\\b/.test(m.textContent))`, "tty in the reason");
          await shot("images, in-use refusal");
          await run(`__mc.click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.includes("Inspect")))`);
          await until(`__mc.has("docker image inspect") && document.querySelector("[role=dialog] [aria-label^='docker image inspect']")`, "the image's inspect");
          await shot("image inspect");
          await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await until(`!document.querySelector("[role=dialog]")`, "the sheet closed");

          // Volumes: lab-cache is the stopped container's, so Remove is off; lab-scratch goes by its typed name.
          await run(`__mc.dblclick(__mc.item("Volumes"))`);
          await until(`location.pathname === "/docker/lab/volumes" && ${row("Volumes", "lab-scratch")}`, "the volumes");
          await shot("volumes");
          // The mountpoint left the table (TSK-372); the volume's page and Inspect have it.
          await openMenu("lab-cache");
          await run(`__mc.click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.includes("Inspect")))`);
          await until(`document.querySelector("[role=dialog]")?.textContent.includes("Mountpoint")`, "the volume's mountpoint in Inspect");
          await closeMenu();
          await until(`!document.querySelector("[role=dialog]")`, "the sheet closed");
          await openMenu("lab-cache");
          await until(`${removeItem}?.getAttribute("aria-disabled") === "true" && ${removeItem}.textContent.includes("In use by stopped")`, "Remove off for lab-cache");
          await shot("volumes, in-use refusal");
          await closeMenu();
          await openMenu("lab-scratch");
          await run(`__mc.click(${removeItem})`);
          await until(`document.querySelector("[role=alertdialog] input") && document.querySelector("[role=alertdialog]").textContent.includes("lab-scratch to remove it")`, "the typed-name dialog");
          await run(`__mc.type(document.querySelector("[role=alertdialog] input"), "lab-scratch")`);
          await shot("remove volume, name typed");
          await run(`__mc.click(${inDialog("Remove volume")})`);
          await confirmDestroy({ run, until }, "the volume removal");
          await until(`!${row("Volumes", "lab-scratch")}`, "lab-scratch removed");

          // Networks: bridge is predefined; lab-scratch-net has nothing attached and goes.
          await run(`__mc.dblclick(__mc.item("Networks"))`);
          await until(`location.pathname === "/docker/lab/networks" && ${row("Networks", "lab-scratch-net")}`, "the networks");
          await shot("networks");
          await openMenu("bridge");
          await until(`${removeItem}?.getAttribute("aria-disabled") === "true" && ${removeItem}.textContent.includes("Every engine has bridge")`, "bridge kept");
          await closeMenu();
          await openMenu("lab-scratch-net");
          await run(`__mc.click(${removeItem})`);
          await until(`(document.querySelector("[role=alertdialog]")?.textContent ?? "").includes("Remove network lab-scratch-net?")`, "the confirmation");
          await run(`__mc.click(${inDialog("Remove network")})`);
          await confirmDestroy({ run, until }, "the network removal");
          await until(`!${row("Networks", "lab-scratch-net")}`, "lab-scratch-net removed");

          await run(`__mc.dblclick(__mc.item("Host"))`);
          await until(`location.pathname === "/docker/lab/host" && __mc.has("Kernel")`, "the host's facts");
          await shot("host");
        }),
      ],
    },
    {
      id: "extras",
      text: "Approved additions (DOC-21 Open question 45 q): disk usage and the host's events on the Host page; Processes in Stats; counts in the tree; a Compose project's logs merged; a read-only Files tab.",
      lab: true,
      checks: [
        cargo("the_host_has_its_disk_usage_and_counts_and_a_container_its_processes"),
        lab("lab_disk_usage_counts_and_a_containers_processes"),
        vitest("test/docker-host.test.tsx"),
        browser("the tree's counts, the host's disk usage, the worker's processes, and their top event on the Host page", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const row = (table: string, text: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='${table}'] tbody tr")].find((r) => r.textContent.includes(${JSON.stringify(text)}))`;
          const tab = (title: string) => `[...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim().startsWith(${JSON.stringify(title)}) && t.offsetParent !== null)`;
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await until(`["Images", "Volumes", "Networks"].every((n) => /\\d+$/.test(__mc.item(n)?.textContent.trim() ?? ""))`, "the tree's counts");

          await run(`__mc.dblclick(__mc.item("Host"))`);
          await until(`location.pathname === "/docker/lab/host" && __mc.has("Kernel")`, "the host's facts");
          await run(`__mc.click(${tab("Disk usage")})`);
          await until(`location.pathname === "/docker/lab/host/disk-usage" && ${row("Disk usage", "Build cache")} && ${row("Disk usage", "Volumes")}`, "the disk usage");
          await until(`/\\(\\d+ %\\)/.test(${row("Disk usage", "Images")}.textContent)`, "the images' reclaimable share");
          await shot("host, disk usage");

          // `docker top` is a container event: the Host page, still open in its own tab, lists it.
          await run(`__mc.click(__mc.item("Containers").querySelector('[aria-label="Open Containers in new tab"]'))`);
          await until(tab("Containers"), "Containers in a tab behind");
          await run(`__mc.click(${tab("Containers")})`);
          await until(`${visible("shop-worker-1")}`, "the containers");
          await run(`__mc.click(${visible("shop-worker-1")})`);
          await until(`__mc.has("Environment")`, "the worker's overview");
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Stats" && t.offsetParent !== null))`);
          await until(`location.pathname.endsWith("/shop-worker-1/stats") && document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='Processes'] tbody tr").length > 0`, "the worker's processes");
          await shot("stats, processes");
          await run(`__mc.click(${tab("Host")})`);
          await until(`location.pathname === "/docker/lab/host/disk-usage" && ${tab("Events")}`, "the Host page as it was left");
          await run(`__mc.click(${tab("Events")})`);
          await until(`location.pathname === "/docker/lab/host/events" && [...document.querySelectorAll("[role=tabpanel]:not([hidden]) ol[aria-label='Events'] li")].some((li) => li.textContent.includes("container top"))`, "the top event on the Host page");
          await shot("host, events");
        }),
        lab("lab_a_projects_containers_log_apart"),
        vitest("test/docker-project.test.tsx"),
        browser("the shop project's logs merged with a service column, a service hidden, its restart leaving lines", async ({ page, origin, lab: credentials, until, run, shot }) => {
          // Visible lines only: the worker's own Logs tab (logs-exec) stays mounted, hidden, with its lines.
          const logHas = (text: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) [role=log] *")].some((el) => el.childElementCount === 0 && el.offsetParent !== null && el.textContent.includes(${JSON.stringify(text)}))`;
          const chip = (label: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) [role=group][aria-label=Services] button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await until(`__mc.item("shop")`, "the shop project in the tree");
          await run(`__mc.dblclick(__mc.item("shop"))`);
          await until(`location.pathname === "/docker/lab/projects/shop/logs" && ${logHas("web listening on :8080")} && ${logHas("worker tick")}`, "web's and worker's lines merged", 10_000);
          await until(`${logHas("web")} && ${logHas("worker")} && __mc.has("Following 2 of 2 containers")`, "the service column, both followed");
          await shot("project logs");
          await run(`__mc.click(${chip("worker")})`);
          await until(`!${logHas("worker tick")} && ${logHas("web listening on :8080")}`, "worker hidden");
          await shot("project logs, web only");
          await run(`__mc.click(${chip("worker")})`);
          await until(`${logHas("worker tick")}`, "worker shown again");

          // Containers: the project's only, with its menu; Restart all leaves a stop line per container and they join again.
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim().startsWith("Containers") && t.offsetParent !== null))`);
          await until(`location.pathname === "/docker/lab/projects/shop/containers" && ${visible("shop-web-1")} && !${visible("tty")}`, "the project's containers");
          await shot("project containers");
          await run(`__mc.click(document.querySelector("button[aria-label='Actions for project shop']"))`);
          await until(`[...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.includes("Restart all"))`, "the project menu");
          await run(`__mc.click([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.includes("Restart all")))`);
          await until(`[...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent.trim() === "Restart 2 containers")`, "the confirmation");
          await run(`__mc.click([...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent.trim() === "Restart 2 containers"))`);
          await until(`!document.querySelector("[role=alertdialog]")`, "restarted");
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Logs" && t.offsetParent !== null))`);
          await until(`location.pathname === "/docker/lab/projects/shop/logs" && ${logHas("[shop-worker-1 stopped")} && ${logHas("[shop-web-1 stopped")}`, "a line per stopped container", 30_000);
          await until(`[...document.querySelectorAll("[role=tabpanel]:not([hidden]) [role=log] *")].filter((el) => el.childElementCount === 0 && el.offsetParent !== null && el.textContent === "web listening on :8080").length >= 2 && __mc.has("Following 2 of 2 containers")`, "both joined again after the restart", 30_000);
          await shot("project logs after a restart");
        }),
        cargo("a_containers_files_are_listed_read_and_downloaded_from_its_archive"),
        lab("lab_a_containers_files_read_through_its_archive"),
        vitest("test/docker-files.test.tsx"),
        browser("the web container's files: the root, /www, index.html previewed read only; a stopped container's /etc", async ({ page, origin, lab: credentials, until, run, shot }) => {
          // Only what is shown: the other container's tab keeps its Files mounted out of sight.
          const entry = (name: string) => `[...document.querySelectorAll("table[aria-label=Files] tbody td button")].find((b) => b.offsetParent !== null && b.textContent.startsWith(${JSON.stringify(name)}))`;
          const here = `[...document.querySelectorAll("nav[aria-label=Folder] [aria-current=location]")].find((el) => el.offsetParent !== null)?.textContent`;
          const filesOf = async (name: string) => {
            await run(`__mc.dblclick(__mc.item("Containers"))`);
            await until(`${visible(name)}`, "the containers");
            await run(`__mc.click(${visible(name)})`);
            await until(`[...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Files" && t.offsetParent !== null)`, `${name}'s views`);
            await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Files" && t.offsetParent !== null))`);
            await until(`location.pathname.endsWith("/${name}/files") && ${entry("etc")}`, `${name}'s root`);
          };
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await filesOf("shop-web-1");
          await shot("files, root");
          await run(`__mc.click(${entry("www")})`);
          await until(`${here} === "www" && ${entry("index.html")}`, "/www");
          await run(`__mc.click(${entry("index.html")})`);
          await until(`document.querySelector("[role=tabpanel]:not([hidden]) aside[aria-label='Preview of index.html']") && __mc.has("5 B · text")`, "the preview");
          await until(`(document.querySelector("[role=tabpanel]:not([hidden]) aside .monaco-editor")?.textContent ?? "").includes("shop")`, "the text in Monaco", 15_000);
          await shot("files, preview");
          await filesOf("stopped");
          await run(`__mc.click(${entry("etc")})`);
          await until(`${here} === "etc" && ${entry("passwd")}`, "a stopped container's /etc");
          await shot("files, stopped container");
        }),
      ],
    },
    {
      id: "stats",
      text: "(TSK-244, DOC-21 Open question 114) Stats of every running container, numbers now without history: a Stats node under the host and a Stats view in a Compose project's tab; one frame every 2 s from docker.stats.watch, CPU as docker stats reads it, at most 50 containers, the busiest first; the host's table grouped by project with each group's sums and a total.",
      lab: true,
      checks: [
        cargo("the_stats_watch_reads_every_running_container_of_its_scope"),
        lab("lab_stats_of_the_host_and_of_a_project"),
        vitest("test/docker-stats.test.tsx"),
        browser("the host's Stats grouped by project, then the shop project's Stats", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const row = (text: string) => `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='Stats'] tr")].find((r) => r.textContent.trim().startsWith(${JSON.stringify(text)}))`;
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await run(`__mc.dblclick(__mc.item("Stats"))`);
          await until(`location.pathname === "/docker/lab/stats" && ${row("shop")} && ${row("Total")}`, "the host's stats with the shop group and the total");
          await until(`/\\d %/.test(${row("shop-web-1")}.textContent)`, "shop-web-1's numbers");
          await shot("host stats");
          await run(`__mc.dblclick(__mc.item("shop"))`);
          await until(`location.pathname.startsWith("/docker/lab/projects/shop/")`, "the shop project's tab");
          const view = `[...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Stats" && t.offsetParent !== null)`;
          // The views come with the project's containers, after the address.
          await until(view, "the project's Stats view");
          await run(`__mc.click(${view})`);
          await until(`location.pathname === "/docker/lab/projects/shop/stats" && ${row("shop-web-1")} && ${row("Total")} && [...document.querySelectorAll("[role=tabpanel]:not([hidden]) th")].some((th) => th.textContent.trim() === "Service")`, "the project's stats with the Service column");
          await shot("project stats");
        }),
      ],
    },
    {
      id: "compose",
      text: "(TSK-245, DOC-21 Open questions 115, 116, 118, 119) A Compose project's Down removes its containers and labelled networks through the Docker API and keeps its volumes and images; Clean up previews, then removes what the project leaves that nothing else uses, never a host prune. Both are docker.destroy with the typed project name checked by the server, audited with the names removed. The server remembers a project per connection, so one without containers shows as Down, with Clean up… and Forget.",
      lab: true,
      checks: [
        cargo("compose_down_and_clean_up_check_the_typed_name_and_stay_in_the_project"),
        cargo("clean_up_takes_only_what_the_project_leaves"),
        cargo("the_run_refuses_what_the_plan_does_not_hold"),
        cargo("a_connection_keeps_its_newest_projects_and_forgets_on_request"),
        vitest("test/docker-compose.test.tsx"),
        // Each step brings drop down: the seed brings it back first.
        command("lab: seed the docker host again (the drop project)", ["node", "apps/mightyconsole/lab/lab.mts", "seed", "docker"], { again: true }),
        lab("lab_compose_down_then_clean_up_of_the_drop_project"),
        command("lab: seed the docker host again (the drop project)", ["node", "apps/mightyconsole/lab/lab.mts", "seed", "docker"], { again: true }),
        browser("the drop project: Down with the typed name, the Down page, Clean up of its volume, Forget", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const menuItem = (label: string) => `[...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.trim() === ${JSON.stringify(label)})`;
          const dialogButton = (label: string) => `[...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
          await page.navigate(`${origin}/`);
          await labTree({ lab: credentials, until, run, shot });
          await until(`__mc.item("drop")`, "the drop project in the tree");
          await run(`__mc.dblclick(__mc.item("drop"))`);
          await until(`location.pathname.startsWith("/docker/lab/projects/drop/") && [...document.querySelectorAll("header button")].find((b) => b.textContent.trim().startsWith("Compose"))`, "the project's Compose menu", 10_000);
          await run(`__mc.click([...document.querySelectorAll("header button")].find((b) => b.textContent.trim().startsWith("Compose")))`);
          await until(`${menuItem("Down…")} && ${menuItem("Clean up…")}`, "Down… and Clean up…");
          await shot("compose menu");
          await run(`__mc.click(${menuItem("Down…")})`);
          await until(`__mc.has("Down drop on lab?") && __mc.has("drop-app-1") && __mc.has("drop_data")`, "Down's dialog, what goes and what stays");
          await shot("down dialog");
          await run(`__mc.click(${dialogButton("Down drop")})`);
          await confirmDestroy({ run, until }, "Down");
          await until(`__mc.has("Stopped and removed 1 container") && __mc.has("Kept volumes drop_data")`, "Down's result", 30_000);
          await until(`__mc.has("down: no container left") && __mc.has("/lab/drop.yaml")`, "the Down page", 10_000);
          await shot("down page");

          await run(`__mc.click([...document.querySelectorAll("header button")].find((b) => b.textContent.trim() === "Clean up…"))`);
          await until(`__mc.has("Clean up drop on lab?") && __mc.has("drop_data") && __mc.has("data: lost for good")`, "the preview");
          await shot("clean up preview");
          await run(`__mc.click([...document.querySelectorAll("[role=dialog] button")].find((b) => /^Remove \\d+ items?$/.test(b.textContent.trim())))`);
          await confirmDestroy({ run, until }, "Clean up");
          await until(`__mc.has("Removed volume drop_data")`, "Clean up's result", 30_000);
          await shot("clean up result");

          await run(`__mc.click([...document.querySelectorAll("header button")].find((b) => b.textContent.trim() === "Forget"))`);
          await until(`__mc.has("No container of drop on lab")`, "forgotten");
        }),
        command("lab: seed the docker host again (the drop project)", ["node", "apps/mightyconsole/lab/lab.mts", "seed", "docker"], { again: true }),
      ],
    },
    {
      id: "compose-up",
      text: "(TSK-246, TSK-274, DOC-21 Open questions 116, 117, 119, 154) Compose Up runs docker --host 'unix://<the connection's socket path>' compose … up --detach --no-build on the host over SSH as the profile's login, only with docker.compose.up (admin). Every label value and the socket path are checked before any command (a Compose project name; absolute paths without a line break, quote or .. step) and passed single-quoted; the host's checks (a login that may run commands, Compose 2, the files) come first, and the dialog shows the exact command with those values marked. The output streams and is not kept; the command goes on when the tab closes, and the audit records its start and end with the connection, login, project, command line and exit code.",
      lab: true,
      checks: [
        cargo("compose_up_checks_the_labels_runs_as_the_login_and_records_start_and_end"),
        cargo("hostile_values_are_refused"),
        cargo("the_host_checks_stop_at_the_first_that_fails"),
        cargo("a_host_command_has_a_start_and_an_end_with_how_it_ended"),
        vitest("test/docker-compose.test.tsx", "Compose Up"),
        command("lab: seed the docker host again (the drop project)", ["node", "apps/mightyconsole/lab/lab.mts", "seed", "docker"], { again: true }),
        lab("lab_compose_up_brings_the_drop_project_back_as_the_login"),
        browser("the drop project: Up… with its checks and the marked command, then Compose's output", async ({ page, origin, lab: credentials, until, run, shot }) => {
          const menuItem = (label: string) => `[...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.trim() === ${JSON.stringify(label)})`;
          const dialogButton = (label: string) => `[...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
          await page.navigate(`${origin}/`);
          await labSshTree({ page, origin, lab: credentials, until, run, shot });
          await until(`__mc.item("drop")`, "the drop project in the tree");
          await run(`__mc.dblclick(__mc.item("drop"))`);
          await until(`location.pathname.startsWith("/docker/lab-ssh/projects/drop/") && [...document.querySelectorAll("header button")].find((b) => b.textContent.trim().startsWith("Compose"))`, "the project's Compose menu", 10_000);
          await run(`__mc.click([...document.querySelectorAll("header button")].find((b) => b.textContent.trim().startsWith("Compose")))`);
          await until(menuItem("Up…"), "Up…");
          await run(`__mc.click(${menuItem("Up…")})`);
          await until(`__mc.has("Up drop on lab-ssh?") && __mc.has("may run a command") && __mc.has("The files are on lab-ssh") && document.querySelectorAll("[role=dialog] mark[data-from-label]").length === 4`, "Up's checks and the marked command", 30_000);
          await shot("up dialog");
          await run(`__mc.click(${dialogButton("Up drop")})`);
          await until(`__mc.has("Up drop: done in")`, "Up's end", 120_000);
          await shot("up done");
        }),
        command("lab: seed the docker host again (the drop project)", ["node", "apps/mightyconsole/lab/lab.mts", "seed", "docker"], { again: true }),
      ],
    },
    {
      id: "transports",
      text: "(TSK-116, DOC-23 §6) Beside SSH, a Docker profile connects over a local socket (a Unix socket or a Windows named pipe; saving one needs profiles.hostAccess, and the sheet says whoever opens the page is root on the machine) or over TCP: with TLS against the pinned CA and with a client certificate (no skip), or without TLS only once the person ticks the warning, recorded with who and when. A plain TCP profile carries the Unencrypted badge in the connection list and on the Host page, whose banner cannot be dismissed. Every Docker screen works on each transport (one stream per request through the transport).",
      lab: true,
      checks: [
        cargo("a_local_socket_reaches_the_engine_and_says_why_it_cannot"),
        cargo("plain_tcp_connects_only_with_the_persons_acceptance"),
        cargo("tls_checks_the_engines_certificate_and_sends_the_client_certificate"),
        lab("lab_tcp_with_tls_and_client_certificates"),
        lab("lab_plain_tcp_only_with_the_acceptance"),
        lab("lab_the_local_socket"),
        vitest("test/docker-transports.test.tsx", "profile"),
        vitest("test/docker-transports.test.tsx", "the form"),
        vitest("test/docker-transports.test.tsx", "the Host page"),
      ],
    },
    {
      id: "errors",
      text: "A host without streamlocal forwarding gives the explained error; LogViewer and Terminal in packages/ui if this task lands first; CI green.",
      lab: true,
      checks: [
        cargo("a_host_that_does_not_forward_the_socket_is_explained"),
        cargo("a_session_the_host_ends_turns_the_connection_failed"),
        lab("lab_a_user_without_socket_forwarding_gets_the_explained_error"),
        manual("LogViewer and Terminal in packages/ui (TSK-81 batch 2) and CI green on every TSK-81 PR"),
      ],
    },
  ],
} satisfies Checklist;
