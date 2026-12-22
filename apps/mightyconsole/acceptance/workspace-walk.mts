#!/usr/bin/env node
// A team's workspace in real browsers against the lab's Dex and NATS (TSK-168, DOC-27 §3.8). Each
// person has a browser of their own: Alice (mc-admins: tenant administrator), Bob (mc-viewers,
// made the workspace's admin), Carol (no group: her only access is the workspace) and Dan
// (mc-viewers: a role everywhere, never assigned in the workspace).
//
//   node workspace-walk.mts SERVER EVIDENCE_DIR
//
// Like admin-walk.mts it starts SERVER on https://localhost:17443 with `[auth.oidc]` from
// `lab/.generated/credentials.json` and the lab's groups mapped to roles with no default role. It
// needs `lab up idp nats`, a built UI and a Chromium browser. The walk:
//
//  1. Everyone signs in (the pickers know only people who have); Carol lands on the no-role page.
//  2. Alice makes the local group payments-dev with Carol in it, and the workspace Payments with
//     Bob as its admin (Users and roles → Groups, Workspaces).
//  3. Bob opens Payments from the account menu and adds two NATS connections to it: nats-prod from
//     its Connections tab, nats-eu from the pane's Add connection with the owner choice (Personal or
//     Payments, never Shared for a viewer). The lab's NATS needs no SSH host or route.
//  4. Bob assigns payments-dev viewer on the whole workspace and Carol operator on nats-eu (Access);
//     the Who picker opens on typing alone.
//  5. Carol checks again and the app opens on her workspace's section: she publishes through
//     nats-eu; on nats-prod, where Payments makes her a viewer, Publish and a stream's Purge are
//     off with the reason (nats.write, nats.destroy; her role in Payments; a workspace admin
//     grants it) and pressing Publish offers Copy access request (TSK-198). Dan, viewer
//     everywhere, sees neither, and a link to one says no such profile exists for him.
//  6. Carol makes a folder in Payments with nats-prod in it; after a reload it is still there (her
//     preferences on the server).
//  7. Bob removes Carol's assignment: her session ends.
//
// The walk publishes on `walk.workspace`, which no stream of the lab binds, so the nats checklist's
// counts stay as seeded.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dialog, field, press, shown, text, tree } from "./admin-walk.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const PORT = 17443;
const ORIGIN = `https://localhost:${PORT}`;
const NATS = "nats://127.0.0.1:4222";
/** Names the walk gives; a run starts from an empty data directory, so they never clash. */
const WORKSPACE = "Payments";
const GROUP = "payments-dev";
const PROD = "nats-prod";
const EU = "nats-eu";
const FOLDER = "On call";
const SUBJECT = "walk.workspace";

type Cdp = typeof import("../ui/scripts/cdp.ts");
type Page = import("../ui/scripts/cdp.ts").Page;

interface Idp {
  issuer: string;
  caFile: string;
  clientId: string;
  clientSecretFile: string;
  redirectUris: string[];
  users: { username: string; email: string; password: string }[];
}

/** The visible options of the open listbox. */
const options = `[...document.querySelectorAll("[role=option]")].filter((o) => o.checkVisibility())`;
/** A button in the element `within` by its text. */
const button = (within: string, label: string) => `[...(${within})?.querySelectorAll("button, [role=tab]") ?? []].find((b) => b.checkVisibility() && ((b.textContent || "").replace(/\\s+/g, " ").trim() === ${JSON.stringify(label)} || b.getAttribute("aria-label") === ${JSON.stringify(label)}))`;
/** The sidebar's section of an owner (`workspace:<id>`, `personal`, `shared`). */
const section = (owner: string) => `document.querySelector('[data-section-node="s:${owner}"]')`;
/** Whether the profile row `name` sits in the folder `folder` of `owner` (the tree is flat: rows by level). */
const inFolder = (owner: string, folder: string, name: string) => `(() => {
  const rows = [...document.querySelectorAll("[role=treeitem]")];
  const at = rows.findIndex((r) => r.querySelector('[data-folder-node="f:${owner}|${folder}"]'));
  if (at < 0) return false;
  const level = Number(rows[at].getAttribute("aria-level"));
  for (const r of rows.slice(at + 1)) {
    if (Number(r.getAttribute("aria-level")) <= level) return false;
    if ((r.textContent || "").trim().startsWith(${JSON.stringify(name)})) return true;
  }
  return false;
})()`;

async function main(server: string, evidence: string): Promise<number> {
  const { findBrowser } = await import("../../../packages/ui/scripts/browser-check.ts");
  const cdp: Cdp = await import("../ui/scripts/cdp.ts");
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("workspace walk: no browser (set BYTERYGON_BROWSER)");
    return 1;
  }
  const generated = join(APP, "lab", ".generated");
  const credentials = JSON.parse(readFileSync(join(generated, "credentials.json"), "utf8")) as { idp?: Idp };
  const idp = credentials.idp;
  if (!idp || !["alice", "bob", "carol", "dan"].every((u) => idp.users.some((x) => x.username === u))) {
    console.error("workspace walk: lab/.generated/credentials.json needs idp with alice, bob, carol and dan (run `lab down`, then `lab up idp nats`)");
    return 1;
  }
  if (!idp.redirectUris.includes(`${ORIGIN}/auth/callback`)) {
    console.error(`workspace walk: the lab's Dex does not register ${ORIGIN}/auth/callback (run \`lab down\`, then \`lab up idp\`)`);
    return 1;
  }
  const ui = join(APP, "ui", "dist");
  if (!existsSync(join(ui, "index.html"))) {
    const build = spawnSync("pnpm", ["--filter", "@byterygon/mightyconsole", "build"], { stdio: "inherit" });
    if (build.status !== 0) return 1;
  }
  const user = (name: string) => idp.users.find((u) => u.username === name)!;
  const data = mkdtempSync(join(tmpdir(), "mightyconsole-workspace-walk-"));
  const shots = join(evidence, "screenshots");
  mkdirSync(shots, { recursive: true });
  const config = join(data, "config.toml");
  writeFileSync(
    config,
    [
      "[server]",
      `listen = "127.0.0.1:${PORT}"`,
      `public_origin = "${ORIGIN}"`,
      "",
      "[auth]",
      'default_role = ""',
      "",
      "[[auth.group_roles]]",
      'group = "idp:mc-admins"',
      'role = "admin"',
      "",
      "[[auth.group_roles]]",
      'group = "idp:mc-viewers"',
      'role = "viewer"',
      "",
      "[auth.oidc]",
      `issuer = "${idp.issuer}"`,
      `client_id = "${idp.clientId}"`,
      `client_secret_file = "${join(generated, idp.clientSecretFile)}"`,
      `ca_file = "${join(generated, idp.caFile)}"`,
      'scopes = ["openid", "profile", "email", "groups"]',
      'display_name = "Lab Dex"',
      "",
    ].join("\n"),
  );
  chmodSync(config, 0o600);

  let child: ChildProcess | undefined;
  const browsers: ChildProcess[] = [];
  const pages: [string, Page][] = [];
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) failures.push(what);
    return ok;
  };
  /** A step the rest depends on: a failure stops the walk. */
  const must = (ok: boolean, what: string) => {
    if (!check(ok, what)) throw new Error(`stopped: ${what}`);
  };
  let n = 0;
  const shot = async (page: Page, name: string) => {
    await cdp.sleep(400);
    await page.screenshot(join(shots, `workspace-${String(++n).padStart(2, "0")}-${name}.png`));
  };
  const run = <T,>(page: Page, expression: string) => cdp.run(page, expression) as Promise<T>;
  const until = (page: Page, expression: string, ms = 20_000) => cdp.waitUntil(page, expression, ms);
  const browser = async (name: string) => {
    const dir = join(data, name);
    mkdirSync(dir);
    const b = await cdp.launchBrowser(browserPath, dir);
    browsers.push(b.chrome);
    const page = await cdp.openPage(b.cdp);
    pages.push([name, page]);
    return page;
  };
  /** Signs `who` in through Dex in `page` and waits for the page Mightyconsole shows them. */
  const signIn = async (page: Page, who: string, landed: string) => {
    const u = user(who);
    await page.navigate(`${ORIGIN}/`);
    must(await until(page, `[...document.querySelectorAll("a")].some((a) => (a.textContent || "").includes("Continue with Lab Dex"))`, 30_000), `${who}: the sign-in page offers Continue with Lab Dex`);
    await run(page, `[...document.querySelectorAll("a")].find((a) => (a.textContent || "").includes("Continue with Lab Dex")).click()`);
    must(await until(page, `location.host === "localhost:5556" && document.querySelector("input[name=login]")`, 30_000), `${who}: Dex's login form`);
    await page.evaluate(`(() => {
      document.querySelector("input[name=login]").value = ${JSON.stringify(u.email)};
      document.querySelector("input[name=password]").value = ${JSON.stringify(u.password)};
      document.querySelector("form").requestSubmit();
      return true;
    })()`);
    must(await until(page, `location.origin === ${JSON.stringify(ORIGIN)} && (${landed})`, 30_000), `${who}: signed in, back on Mightyconsole`);
  };
  const inApp = `document.querySelector('[data-testid="account-button"]') !== null`;
  const accountMenu = async (page: Page) => {
    await until(page, `document.querySelector('[data-testid="account-button"]') !== null`, 20_000);
    await run(page, `document.querySelector('[data-testid="account-button"]').click()`);
    return until(page, `document.querySelector('[data-testid="account-summary"]') !== null`, 10_000);
  };
  /** Types into the field `el` as a keyboard does (focus, then the browser's own text input). */
  const typeKeys = async (page: Page, el: string, value: string) => {
    await run(page, `(${el}).focus()`);
    await page.send("Input.insertText", { text: value });
  };
  /** Picks the option whose text starts with `option` after typing `typed` into the combobox `input`. */
  const pick = async (page: Page, input: string, typed: string, option: string, what: string) => {
    await typeKeys(page, input, typed);
    const match = `${options}.find((o) => (o.textContent || "").trim().startsWith(${JSON.stringify(option)}))`;
    must(await until(page, match, 10_000), `${what}: typing ${typed} offers ${option}`);
    await run(page, press(match));
    await cdp.sleep(300);
  };
  /** Picks `option` in the Base UI select labelled `label` inside `within`. */
  const choose = async (page: Page, within: string, label: string, option: string) => {
    await run(page, press(`${within}.querySelector('[aria-label="${label}"]')`));
    must(await until(page, `${options}.some((o) => o.textContent.trim() === ${JSON.stringify(option)})`, 10_000), `the ${label} list offers ${option}`);
    await run(page, press(`${options}.find((o) => o.textContent.trim() === ${JSON.stringify(option)})`));
    await cdp.sleep(300);
  };
  /** Clicks a button once it is there and on (a pane's buttons stay off until its data loads). */
  const tap = async (page: Page, el: string) => {
    must(await until(page, `(${el}) && !(${el}).disabled`, 15_000), `a button is on: ${el.slice(-60)}`);
    await run(page, `(${el}).click()`);
  };
  const natsPane = async (page: Page) => {
    await page.navigate(`${ORIGIN}/nats`);
    return until(page, `__mc.button("Add connection")`, 20_000);
  };
  /** Opens Payments' settings from the account menu (Your workspaces). */
  const settings = async (page: Page, id: string) => {
    must(await accountMenu(page), "the account menu opens");
    must(await until(page, `document.querySelector('[data-testid="account-workspaces"] [data-workspace="${id}"]')`, 10_000), `Your workspaces lists ${WORKSPACE}`);
    await run(page, `document.querySelector('[data-testid="account-workspaces"] [data-workspace="${id}"]').click()`);
    must(await until(page, `${text(dialog("workspace-settings"))}.includes(${JSON.stringify(WORKSPACE)})`, 10_000), `${WORKSPACE}'s settings open`);
  };
  const tab = async (page: Page, label: string) => {
    await run(page, press(button(dialog("workspace-settings"), label)));
    await cdp.sleep(300);
  };
  /** The NATS profile sheet: a name and the lab's server, then Save. */
  const fillNats = async (page: Page, name: string) => {
    must(await until(page, `${field("Name")} && ${field("Servers")}`, 10_000), `the NATS profile sheet for ${name}`);
    await run(page, `__mc.type(${field("Name")}, ${JSON.stringify(name)})`);
    await run(page, `__mc.type(${field("Servers")}, ${JSON.stringify(NATS)})`);
  };
  const ownerOptions = (page: Page) => run<string[]>(page, `[...document.querySelectorAll("[data-owner-option]")].map((l) => l.dataset.ownerOption)`);
  const ownerChecked = (page: Page, owner: string) => run<boolean>(page, `document.querySelector('[data-owner-option="${owner}"] [role=radio]')?.getAttribute("aria-checked") === "true"`);
  /** Sends one message on SUBJECT through `profile`'s Publish; the composer's result or its error. */
  const publish = async (page: Page, profile: string) => {
    await page.navigate(`${ORIGIN}/nats/${profile}/publish`);
    must(await until(page, `${field("Subject")} && [...document.querySelectorAll("[data-slot=composer] button[type=submit]")].some((b) => b.checkVisibility())`, 30_000), `${profile}: the Publish form`);
    await run(page, `__mc.type(${field("Subject")}, ${JSON.stringify(SUBJECT)})`);
    await run(page, `[...document.querySelectorAll("[data-slot=composer] button[type=submit]")].find((b) => b.checkVisibility()).click()`);
    await until(page, `document.querySelector("[data-slot=composer-result]") || document.querySelector("[data-slot=composer] [data-slot=field-error]")`, 30_000);
    return run<{ result: string; error: string }>(page, `({ result: document.querySelector("[data-slot=composer-result]")?.innerText ?? "", error: document.querySelector("[data-slot=composer] [data-slot=field-error]")?.innerText ?? "" })`);
  };
  /** A control the person's grants do not cover: its permission, and the reason it is described by. */
  const denied = (page: Page, selector: string) =>
    run<{ perm: string; disabled: boolean; why: string } | null>(page, `(() => { const b = ${selector}; if (!b) return null; const id = b.getAttribute("aria-describedby"); return { perm: b.dataset.denied ?? "", disabled: b.disabled || b.getAttribute("aria-disabled") === "true", why: (id && document.getElementById(id)?.textContent) || "" }; })()`);
  const sendButton = `[...document.querySelectorAll("[data-slot=composer] button[type=submit]")].find((b) => b.checkVisibility())`;
  const ended = (page: Page) => until(page, `[...document.querySelectorAll("[role=alertdialog]")].some((d) => (d.textContent || "").includes("Your session ended"))`, 30_000);

  try {
    child = spawn(server, ["--config", config, "--data", data, "--ui", ui], { stdio: ["ignore", "ignore", "pipe"] });
    const [startup] = await cdp.waitForLine(child, /[\s\S]*open https:\/\/localhost:\d+\//, "mightyconsole-server");
    writeFileSync(join(evidence, "workspace-walk-server.log"), startup ?? "");

    // --- 1. Everyone signs in ----------------------------------------------------------------
    const bob = await browser("bob");
    await signIn(bob, "bob", inApp);
    const carol = await browser("carol");
    await signIn(carol, "carol", `document.body.innerText.includes("no role here yet")`);
    const dan = await browser("dan");
    await signIn(dan, "dan", inApp);
    const alice = await browser("alice");
    await signIn(alice, "alice", inApp);

    // --- 2. Alice: a local group, and the workspace with Bob as its admin ---------------------
    must(await accountMenu(alice), "Alice's account menu opens");
    await run(alice, `${shown("Users and roles")}.click()`);
    must(await until(alice, dialog("admin-users"), 20_000), "Users and roles opens");
    await run(alice, press(shown("Groups")));
    must(await until(alice, dialog("admin-groups"), 10_000), "the Groups tab");
    await tap(alice, button(dialog("admin-groups"), "New group…"));
    must(await until(alice, dialog("group-dialog"), 10_000), "New group opens");
    await run(alice, `__mc.type(${field("Name", dialog("group-dialog"))}, ${JSON.stringify(GROUP)})`);
    await pick(alice, `${dialog("group-dialog")}.querySelector('[data-slot="multi-select-input"]')`, "Carol", "Carol Nogroup", "the group's Members");
    await shot(alice, "new-group");
    await tap(alice, button(dialog("group-dialog"), "Create group"));
    must(await until(alice, `__mc.has("Group ${GROUP} created")`, 10_000), `${GROUP} is made with Carol in it`);

    await run(alice, press(shown("Workspaces")));
    must(await until(alice, dialog("admin-workspaces"), 10_000), "the Workspaces tab");
    await tap(alice, button(dialog("admin-workspaces"), "New workspace…"));
    must(await until(alice, dialog("workspace-dialog"), 10_000), "New workspace opens");
    await run(alice, `__mc.type(${field("Name", dialog("workspace-dialog"))}, ${JSON.stringify(WORKSPACE)})`);
    await pick(alice, `${dialog("workspace-dialog")}.querySelector('[data-slot="multi-select-input"]')`, "Bob", "Bob Viewer", "Workspace admins");
    await shot(alice, "new-workspace");
    await tap(alice, button(dialog("workspace-dialog"), "Create workspace"));
    const row = `[...document.querySelectorAll('[data-testid="admin-workspaces"] tr[data-workspace]')].find((r) => r.textContent.includes(${JSON.stringify(WORKSPACE)}))`;
    must(await until(alice, `${row}?.textContent.includes("Bob Viewer")`, 10_000), `${WORKSPACE} is listed with Bob as its admin`);
    const id = await run<string>(alice, `${row}.dataset.workspace`);
    const owner = `workspace:${id}`;
    await shot(alice, "workspaces");

    // --- 3. Bob adds two NATS connections to Payments -----------------------------------------
    must(await natsPane(bob), "Bob's NATS pane");
    await settings(bob, id);
    await shot(bob, "workspace-settings");
    await tab(bob, "Connections");
    await run(bob, press(button(dialog("workspace-settings"), "Add")));
    must(await until(bob, shown("NATS connection…"), 10_000), "Connections → Add offers a NATS connection");
    await run(bob, `${shown("NATS connection…")}.click()`);
    await fillNats(bob, PROD);
    const offered = await ownerOptions(bob);
    check(offered.length === 2 && offered.includes("personal") && offered.includes(owner), `a workspace admin who is a viewer chooses Personal or ${WORKSPACE}, never Shared (${offered.join(", ")})`);
    check(await ownerChecked(bob, owner), `added from ${WORKSPACE}'s settings, the owner is ${WORKSPACE}`);
    await shot(bob, "owner-choice");
    await run(bob, `__mc.click(__mc.button("Save"))`);
    must(await until(bob, `${section(owner)} && ${tree(PROD)}`, 20_000), `${PROD} is in ${WORKSPACE}'s section of Bob's pane`);

    await run(bob, `__mc.click(__mc.button("Add connection"))`);
    await fillNats(bob, EU);
    check(await ownerChecked(bob, "personal"), "Add connection from the pane starts as Personal");
    await run(bob, `__mc.click(document.querySelector('[data-owner-option="${owner}"] [role=radio]'))`);
    check(await until(bob, `document.querySelector('[data-owner-option="${owner}"] [role=radio]')?.getAttribute("aria-checked") === "true"`, 5_000), `Bob picks ${WORKSPACE} as the owner`);
    await run(bob, `__mc.click(__mc.button("Save"))`);
    must(await until(bob, `${tree(EU)}`, 20_000), `${EU} is in Bob's pane`);
    check(!(await run<boolean>(bob, `Boolean(${section("personal")})`)), `${EU} went to ${WORKSPACE}: Bob has no Personal section`);
    await shot(bob, "workspace-section");

    // --- 4. Bob assigns the group and Carol ----------------------------------------------------
    await settings(bob, id);
    await tab(bob, "Access");
    await tap(bob, button(dialog("workspace-settings"), "Add assignment…"));
    must(await until(bob, dialog("assignment-dialog"), 10_000), "Add assignment opens");
    const who = `${dialog("assignment-dialog")}.querySelector('input[aria-label="Who"]')`;
    // Typing alone opens the Who list (the person types; nothing is clicked first).
    await typeKeys(bob, who, "payments");
    check(await until(bob, `${options}.some((o) => o.dataset.pick === "group:local:${GROUP}")`, 10_000), `typing "payments" alone opens the Who list with ${GROUP}`);
    await shot(bob, "who-picker");
    await run(bob, press(`${options}.find((o) => o.dataset.pick === "group:local:${GROUP}")`));
    await cdp.sleep(300);
    await tap(bob, button(dialog("assignment-dialog"), "Add assignment"));
    must(await until(bob, `!${dialog("assignment-dialog")} && document.querySelector('[data-testid="workspace-settings"] tr[data-assignment="group:local:${GROUP}"]')`, 10_000), `${GROUP} is viewer on the whole workspace`);

    await tap(bob, button(dialog("workspace-settings"), "Add assignment…"));
    must(await until(bob, dialog("assignment-dialog"), 10_000), "Add assignment opens again");
    await pick(bob, who, "Carol", "Carol Nogroup", "Who");
    await choose(bob, dialog("assignment-dialog"), "Role", "operator");
    await run(bob, press(`[...${dialog("assignment-dialog")}.querySelectorAll("label")].find((l) => l.textContent.includes("One connection"))?.querySelector("[role=radio]")`));
    must(await until(bob, `${dialog("assignment-dialog")}.querySelector('[aria-label="Connection"]')`, 5_000), "One connection asks which");
    await choose(bob, dialog("assignment-dialog"), "Connection", EU);
    await shot(bob, "carol-operator");
    await tap(bob, button(dialog("assignment-dialog"), "Add assignment"));
    const carolRow = `[...document.querySelectorAll('[data-testid="workspace-settings"] tr[data-assignment^="user:"]')].find((r) => r.textContent.includes("Carol"))`;
    must(await until(bob, `!${dialog("assignment-dialog")} && ${carolRow}?.textContent.includes("operator") && ${carolRow}?.textContent.includes(${JSON.stringify(EU)})`, 10_000), `Carol is operator on ${EU}`);
    // Given by and Since (TSK-198): stamped by the server from who made the change.
    check(await run<boolean>(bob, `${carolRow}.textContent.includes("Bob Viewer")`), "Carol's assignment is given by Bob Viewer");
    check(await run<boolean>(bob, `/· by Alice Admin/.test(document.querySelector('[data-testid="workspace-settings"] table[aria-label="Workspace admins"]')?.textContent ?? "")`), "Bob has been a workspace admin since Alice Admin appointed him");
    await shot(bob, "access");

    // --- 5. Carol writes on nats-eu, reads nats-prod; Dan sees nothing of Payments ------------
    await run(carol, `__mc.click(__mc.button("Check again"))`);
    must(await until(carol, inApp, 20_000), "a workspace assignment opens the app for Carol (DOC-27 OQ 16)");
    must(await natsPane(carol), "Carol's NATS pane");
    check(await until(carol, `${section(owner)} && ${tree(PROD)} && ${tree(EU)}`, 20_000), `Carol's pane has ${WORKSPACE}'s section with ${PROD} and ${EU}`);
    // The section's buttons come with the workspace's details, a moment after the section: wait for them.
    check(await until(carol, `${section(owner)}.querySelector('[aria-label="About ${WORKSPACE}"]') && !${section(owner)}.querySelector('[aria-label="${WORKSPACE} settings"]')`, 10_000), `Carol, assigned, gets ${WORKSPACE}'s information, not its settings`);
    await shot(carol, "carol-section");
    const wrote = await publish(carol, EU);
    check(/Published/.test(wrote.result), `operator on ${EU}: Carol publishes on ${SUBJECT} (${wrote.result || wrote.error})`);
    await shot(carol, "carol-publishes");
    // On nats-prod Payments makes her a viewer: the UI says so before the call (app.me lists the workspace's grants).
    await carol.navigate(`${ORIGIN}/nats/${PROD}/publish`);
    must(await until(carol, `${sendButton}?.dataset.denied`, 30_000), `${PROD}: the Publish form, its Send off`);
    const send = await denied(carol, sendButton);
    check(send?.perm === "nats.write" && send.disabled, `viewer on ${PROD} (through ${GROUP}): Send is off for nats.write (${JSON.stringify(send)})`);
    check(Boolean(send?.why.includes(`Your role in ${WORKSPACE}, viewer, does not include nats.write`)), `the reason names her role in ${WORKSPACE} (${send?.why})`);
    await run(carol, `${sendButton}.parentElement.click()`);
    check(await until(carol, `__mc.has("A workspace admin of ${WORKSPACE} can grant it.") && __mc.has("Copy access request")`, 10_000), `pressing Send says who grants it, with Copy access request`);
    await shot(carol, "carol-refused");
    // A stream's Purge, the TSK-168 finding: off too. It sits in the header's ⋯ menu (TSK-343).
    await carol.navigate(`${ORIGIN}/nats/${PROD}/streams/ORDERS/info`);
    const more = `document.querySelector('button[aria-label="More for ORDERS"]:not(:disabled)')`;
    must(await until(carol, more, 30_000), `${PROD}: the ORDERS stream's ⋯ menu`);
    await run(carol, `${more}.click()`);
    const purge = `[...document.querySelectorAll("[role=menuitem]")].find((m) => m.checkVisibility() && (m.textContent || "").trim().startsWith("Purge"))`;
    // A menu item says why it is off in its title, which names the permission.
    const why = `Your role in ${WORKSPACE}, viewer, does not include nats.destroy`;
    must(await until(carol, `${purge}?.title.includes(${JSON.stringify(why)})`, 30_000), `${PROD}: the ORDERS stream with Purge off`);
    const purged = await run<{ disabled: boolean; why: string }>(carol, `((m) => ({ disabled: m.getAttribute("aria-disabled") === "true", why: m.title }))(${purge})`);
    check(purged.disabled, `viewer on ${PROD}: Purge is off for nats.destroy (${JSON.stringify(purged)})`);
    await shot(carol, "carol-purge-off");
    await run(carol, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    must(await until(carol, `!${purge}`, 10_000), "the ⋯ menu closes");

    must(await natsPane(dan), "Dan's NATS pane");
    await cdp.sleep(1_000);
    check(!(await run<boolean>(dan, `Boolean(${section(owner)} || ${tree(PROD)} || ${tree(EU)})`)), `Dan (viewer everywhere) sees no ${WORKSPACE} section and none of its connections`);
    await dan.navigate(`${ORIGIN}/nats/${PROD}/server`);
    check(await until(dan, `__mc.has("This link needs a NATS profile named ${PROD}")`, 20_000), `a link to ${PROD} opens nothing for Dan`);
    await shot(dan, "dan-nothing");

    // --- 6. Carol's folder, kept on the server ------------------------------------------------
    must(await natsPane(carol), "Carol's NATS pane again");
    must(await until(carol, tree(PROD), 20_000), `${PROD} in Carol's pane`);
    await run(carol, `${tree(PROD)}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))`);
    must(await until(carol, shown("Move to folder"), 10_000), "the context menu has Move to folder");
    await run(carol, press(shown("Move to folder")));
    must(await until(carol, shown("New folder…"), 10_000), "Move to folder offers New folder…");
    await run(carol, `${shown("New folder…")}.click()`);
    must(await until(carol, field("Folder name"), 10_000), "New folder asks for a name");
    await run(carol, `__mc.type(${field("Folder name")}, ${JSON.stringify(FOLDER)})`);
    await run(carol, `__mc.click(__mc.button("Create"))`);
    // The dialog closes once the server has the folders (app.preferences.set answered).
    check(await until(carol, `!${field("Folder name")}`, 10_000), "the folder dialog closes once saved");
    check(await until(carol, inFolder(owner, FOLDER, PROD), 10_000), `${PROD} is in Carol's folder ${FOLDER} in ${WORKSPACE}`);
    check(!(await run<boolean>(carol, `Boolean(document.querySelector('[data-testid="folder-notice"]'))`)), "the server kept the folder: no notice under the filter");
    await natsPane(carol);
    check(await until(carol, inFolder(owner, FOLDER, PROD), 20_000), `after a reload ${FOLDER} still holds ${PROD} (Carol's preferences on the server)`);
    await shot(carol, "carol-folder");

    // --- 7. Bob removes Carol's assignment: her session ends ----------------------------------
    await settings(bob, id);
    await tab(bob, "Access");
    must(await until(bob, carolRow, 10_000), "Carol's assignment in Access");
    await run(bob, `${carolRow}.querySelector('[aria-label="Remove the assignment"]').click()`);
    check(await until(bob, `!(${carolRow})`, 10_000), "Bob removes Carol's assignment");
    check(await ended(carol), "Carol's page shows Your session ended");
    await shot(carol, "carol-session-ended");
  } catch (error) {
    const message = String((error as Error).message);
    if (!message.startsWith("stopped: ")) failures.push(message);
    console.error(`workspace walk: ${message}`);
    for (const [name, page] of pages) await page.screenshot(join(shots, `workspace-failure-${name}.png`)).catch(() => undefined);
  } finally {
    for (const b of browsers) b.kill();
    child?.kill();
    await cdp.sleep(500);
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  writeFileSync(join(evidence, "workspace-walk.txt"), failures.length === 0 ? "ok\n" : `${failures.join("\n")}\n`);
  console.log(failures.length === 0 ? "workspace walk: ok" : `workspace walk: ${failures.length} failed`);
  return failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [server, evidence] = process.argv.slice(2);
  if (!server || !evidence) {
    console.error("usage: node workspace-walk.mts SERVER EVIDENCE_DIR");
    process.exit(2);
  }
  main(resolve(server), resolve(evidence)).then((code) => process.exit(code));
}
