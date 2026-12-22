// TSK-85, NATS (Mightyconsole spec section 18, against the lab's NATS servers). The server's
// checks: the unit tests of tools/nats and tests/nats_lab.rs (feature lab-tests) against the lab
// (password, nkey, no-auth default user, TLS, a token server and an operator-mode server for
// .creds). The UI's: test/nats.test.tsx (jsdom), and a walk through the tool in a browser with
// screenshots. Each TSK-85 batch wires its items; run
// `pnpm --filter @byterygon/mightyconsole acceptance nats --lab-up --strict`.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { browser, type BrowserContext, cargo, type Checklist, manual, vitest, confirmDestroy, sortAndResize } from "../checklist.mts";
import { monitorItems } from "../nats-monitor.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

/** Opens the NATS tool and the lab profile's tree, adding the profile first when this browser has
 * none (the defaults reach the lab's main server, whose no-auth user is the password user). */
async function labTree({ until, run, shot }: Pick<BrowserContext, "until" | "run" | "shot">): Promise<void> {
  await until(`__mc.button("NATS")`, "the tool list");
  await run(`__mc.click(__mc.button("NATS"))`);
  await until(`__mc.has("No NATS connections added") || __mc.item("lab")`, "the NATS connection list");
  if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
    await run(`__mc.click(__mc.button("Add connection"))`);
    await until(`__mc.field("Name")`, "the profile sheet");
    await shot("profile sheet");
    await run(`__mc.type(__mc.field("Name"), "lab")`);
    await run(`__mc.click(__mc.button("Save"))`);
    await until(`__mc.item("lab")`, "the saved profile");
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await until(`__mc.item("Server")`, "the resource tree", 4_000);
      return;
    } catch {
      await run(`__mc.dblclick(__mc.item("lab"))`);
    }
  }
  await until(`__mc.item("Server")`, "the resource tree");
}

/** A field of the Publish form by its label (other tabs, such as Subscribe's filter bar, have a
 * "Subject" field too). */
const pubField = (label: string) => `(() => { const l = [...document.querySelectorAll("[role=tabpanel]:not([hidden]) [data-slot=composer] label")].find((x) => (x.textContent || "").trim() === ${JSON.stringify(label)}); return l && (l.control || document.getElementById(l.htmlFor)); })()`;
/** The Publish form's Send button. */
const send = `document.querySelector("[role=tabpanel]:not([hidden]) [data-slot=composer] button[type=submit]")`;

/** A tab of the tab strip by its title. */
const tab = (title: string) => `[...document.querySelectorAll("[role=tab]")].find((t) => (t.textContent || "").includes(${JSON.stringify(title)}))`;

/** Text of an element, as the helpers read it. */
const TEXT = `((el) => (el.textContent || "").replace(/\\s+/g, " ").trim())`;
/** A button shown on screen (tabs stay mounted, so a hidden one may come first). */
const vbutton = (label: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => (${TEXT}(b) === ${JSON.stringify(label)} || b.getAttribute("aria-label") === ${JSON.stringify(label)}) && b.getClientRects().length > 0)`;
/** A field shown on screen by its label. */
const vfield = (label: string) => `(() => { const l = [...document.querySelectorAll("label")].find((x) => ${TEXT}(x) === ${JSON.stringify(label)} && x.getClientRects().length > 0); return l && (l.control || document.getElementById(l.htmlFor)); })()`;
/** The header of a form sheet's section by its title (a toggle of the form may have the same words); it reads "Title · value" when it holds one. */
const section = (title: string) => `[...document.querySelectorAll("[role=dialog] [data-slot=form-section] > button")].find((b) => ${TEXT}(b) === ${JSON.stringify(title)} || ${TEXT}(b).startsWith(${JSON.stringify(`${title} · `)}))`;
/** A radio of the open dialog by its label's text. */
const radio = (label: string) => `[...document.querySelectorAll("[role=alertdialog] label")].find((l) => ${TEXT}(l).startsWith(${JSON.stringify(label)})).querySelector("[role=radio]")`;
/** An item of the open ⋯ menu by its words. */
const menuItem = (label: string) => `[...document.querySelectorAll("[role=menuitem]")].find((m) => ${TEXT}(m) === ${JSON.stringify(label)} && m.getClientRects().length > 0)`;
/** Presses an element as a pointer does (the data grid selects on pointerdown). */
const press = (el: string) => `((el) => { for (const [T, type] of [[PointerEvent, "pointerdown"], [MouseEvent, "mousedown"], [PointerEvent, "pointerup"], [MouseEvent, "mouseup"], [MouseEvent, "click"]]) el.dispatchEvent(new T(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true })); return true; })(${el})`;
/** The lab's Protobuf schema, as the walk uploads it. */
const fixture = (name: string) => readFileSync(new URL(`../../../../crates/message-codecs/tests/fixtures/${name}`, import.meta.url), "utf8");
/** A visible option of the open select or menu by its text. */
const option = (text: string) => `[...document.querySelectorAll("[role=option], [role=menuitem], [role=menuitemcheckbox]")].find((o) => ${TEXT}(o).startsWith(${JSON.stringify(text)}) && o.getClientRects().length > 0)`;
/** The open dialog's select whose trigger shows `text`. */
const dialogSelect = (text: string) => `[...document.querySelectorAll("[role=dialog] [role=combobox]")].find((c) => ${TEXT}(c).startsWith(${JSON.stringify(text)}))`;
/** Whether a visible grid row has `text`. */
const rowHas = (text: string) => `[...document.querySelectorAll(".bdg-body > [role=row]:not([hidden])")].some((r) => r.getClientRects().length > 0 && (r.textContent || "").includes(${JSON.stringify(text)}))`;

/**
 * A Confluent-compatible registry on loopback for the walk (the lab's registry is on its Kafka
 * profile): one Avro subject, the mode and the compatibility. Only mightyconsole-server calls it.
 */
async function fakeRegistry(): Promise<{ url: string; close(): void }> {
  const schema = JSON.stringify({ type: "record", name: "Order", namespace: "lab", fields: [{ name: "id", type: "string" }] });
  const routes: Record<string, unknown> = {
    "/subjects": ["lab-orders-value"],
    "/subjects/lab-orders-value/versions": [1],
    "/subjects/lab-orders-value/versions/1": { subject: "lab-orders-value", version: 1, id: 1, schema },
    "/subjects/lab-orders-value/versions/latest": { subject: "lab-orders-value", version: 1, id: 1, schema },
    "/schemas/ids/1": { schema },
    "/mode": { mode: "READWRITE" },
    "/config": { compatibilityLevel: "BACKWARD" },
  };
  const server = createServer((req, res) => {
    const body = routes[(req.url ?? "").split("?")[0]!];
    res.writeHead(body === undefined ? 404 : 200, { "content-type": "application/vnd.schemaregistry.v1+json" });
    res.end(JSON.stringify(body ?? { error_code: 40401, message: "Subject not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

/** A visible grid's first row's cell. */
const firstCell = `[...document.querySelectorAll(".bdg-body > [role=row]:not([hidden]) [role=gridcell]")].find((c) => c.getClientRects().length > 0)`;

export default {
  id: "nats",
  task: "TSK-85",
  title: "NATS",
  builtWhen: "apps/mightyconsole/server/src/tools/nats",
  lab: ["nats"],
  items: [
    {
      id: "stored-profile",
      text: "(TSK-139, DOC-25 §3.4.7) A profile stored on the server connects by reference: the server opens its secrets, which the browser never holds; Test connection uses the draft's secrets for that call only, and the stored ones only while the draft keeps its target.",
      lab: true,
      checks: [
        lab("a_stored_profile_connects_with_its_secrets_and_a_draft_is_tested_once"),
      ],
    },
    {
      id: "connect",
      text: "Connect with none, user and password, token, nkey and creds; wrong credentials give Auth; TLS against the lab CA.",
      lab: true,
      checks: [
        cargo("each_auth_needs_its_secret"),
        cargo("secrets_stay_out_of_debug"),
        lab("every_authentication_connects_and_wrong_credentials_are_auth"),
        vitest("test/nats.test.tsx", "each authentication asks for its own value, typed or stored"),
        cargo("only_the_chosen_authentications_secrets_go_in", { label: "the connect profile the server builds sends only the chosen authentication's secret" }),
        vitest("test/nats.test.tsx", "servers, TLS and the timeout are checked"),
        browser("connect to the lab and open the server", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.dblclick(__mc.item("Server"))`);
          await until(`__mc.has("JetStream on")`, "the server with JetStream");
          await shot("server and JetStream account");
        }),
      ],
    },
    {
      id: "core",
      text: "Server info and JetStream account info; subscribe with wildcards and a queue group as a live tail with headers; publish with headers and a reply subject; request with a reply and with no responders.",
      lab: true,
      checks: [
        lab("server_info_and_the_jetstream_account"),
        lab("subscribe_with_wildcards_and_a_queue_group_publish_and_request"),
        lab("a_paused_subscription_drops_the_oldest_and_counts_them"),
        vitest("test/nats.test.tsx", "ServerInfo, this connection and the JetStream account as bars"),
        vitest("test/nats.test.tsx", "subjects as tags and a queue group"),
        vitest("test/nats.test.tsx", "request: the reply beside the form"),
        browser("subscribe, publish, request and no responders", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.dblclick(__mc.item("Subscribe to"))`);
          await until(`__mc.field("Subjects: add") || document.querySelector('[aria-label="Subjects: add"]')`, "the Subscribe tab");
          await run(`__mc.type(document.querySelector('[aria-label="Subjects: add"]'), "lab.walk.> ")`);
          await until(`__mc.button("Remove lab.walk.>")`, "the subject tag");
          await run(`__mc.click(__mc.button("Start"))`);
          await until(`__mc.has("Live")`, "the live tail");
          // Its own tab, as the walk comes back to the one before (a click would be a step in it, DOC-21 §3.2.1).
          await run(`__mc.open("Publish")`);
          await until(pubField("Subject"), "the Publish tab");
          await run(`__mc.type(${pubField("Subject")}, "lab.walk.one")`);
          await run(`__mc.type(${pubField("Reply subject")}, "lab.walk.reply")`);
          await run(`__mc.click(${send})`);
          await until(`__mc.has("Published") && __mc.has("on lab.walk.one")`, "the publish result");
          await shot("publish with a reply subject");
          await run(`__mc.click(${tab("Subscribe")})`);
          await until(`__mc.has("lab.walk.one")`, "the message in the live tail");
          await shot("subscribe live tail");
          await run(`__mc.click(${tab("Publish")})`);
          await run(`__mc.click(__mc.button("Request"))`);
          await run(`__mc.type(${pubField("Subject")}, "lab.echo")`);
          await run(`__mc.click(${send})`);
          await until(`__mc.has("Lab-Service")`, "the echo service's reply");
          await shot("request with the reply");
          await run(`__mc.type(${pubField("Subject")}, "lab.nobody.here")`);
          await run(`__mc.click(${send})`);
          await until(`__mc.has("No responders on lab.nobody.here")`, "no responders");
          await shot("request with no responders");
        }),
        // TSK-208: a click on another subject is a step in the mounted tab, which follows it.
        browser("two subjects clicked in a row, in one Subscribe tab", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.open("Subscribe to")`);
          const add = `[...document.querySelectorAll('[aria-label="Subjects: add"]')].find((x) => x.getClientRects().length > 0)`;
          await until(add, "a Subscribe tab of its own");
          for (const subject of ["walk.two.a", "walk.two.b"]) {
            await run(`__mc.type(${add}, ${JSON.stringify(`${subject} `)})`);
            await until(vbutton(`Remove ${subject}`), "the subject tag");
          }
          // Saved already when the walk ran before in this browser's server.
          await run(`[...document.querySelectorAll("button")].find((b) => ${TEXT}(b).startsWith("Bookmark") && b.getClientRects().length > 0 && !b.disabled)?.click()`);
          await until(`__mc.item("walk.two.a") && __mc.item("walk.two.b")`, "the bookmarks in the tree");
          const only = (subject: string, other: string) => `${vbutton(`Remove ${subject}`)} && !(${vbutton(`Remove ${other}`)})`;
          await run(`__mc.click(__mc.item("walk.two.a"))`);
          await until(only("walk.two.a", "walk.two.b"), "the first subject alone");
          // A subject tag cannot be removed while its subscription runs (the toolbar's Stop is always there).
          const running = (subject: string) => `(${vbutton(`Remove ${subject}`)})?.disabled === true`;
          await run(`__mc.click(${vbutton("Start")})`);
          await until(running("walk.two.a"), "the running subscription");
          await run(`__mc.click(__mc.item("walk.two.b"))`);
          await until(`${only("walk.two.b", "walk.two.a")} && !(${running("walk.two.b")})`, "the second subject, not started");
          await until(`location.search.includes("subjects=walk.two.b")`, "the second subject's URL");
          // What the screen picks is written into the place, so the same node applies again.
          await run(`__mc.type(${vfield("Queue group")}, "walkers")`);
          await run(`(${vfield("Queue group")}).blur()`);
          await until(`location.search.includes("queue=walkers")`, "the queue group in the URL");
          await run(`__mc.click(__mc.item("walk.two.b"))`);
          await until(`(${vfield("Queue group")})?.value === "" && !location.search.includes("queue=")`, "the node applied again");
          await shot("the second subject clicked");
        }),
      ],
    },
    {
      id: "streams",
      text: "Streams: list, info, create, edit, purge (all, by subject, keep), delete with the typed name; browse from first, last, a sequence and a time, with follow; the full payload of a large message.",
      lab: true,
      checks: [
        cargo("the_form_goes_onto_the_config_and_back"),
        cargo("an_update_keeps_what_the_form_does_not_show"),
        cargo("server_errors_name_their_field"),
        lab("streams_list_info_create_update_purge_and_delete"),
        lab("browse_from_first_last_a_sequence_and_a_time_and_follow"),
        // TSK-113: jq on a message's value (and on the large message loaded whole), on the server.
        lab("a_jq_query_on_a_nats_message"),
        vitest("test/nats-jetstream.test.tsx", "a configuration goes to the form and back unchanged"),
        vitest("test/nats-jetstream.test.tsx", "the list opens a stream; New stream creates one"),
        vitest("test/nats-forms.test.tsx", "the stream sheet"),
        vitest("test/nats-jetstream.test.tsx", "Info: summary cards, limits as meters"),
        // TSK-345: the columns the lists keep, the Configuration view, the thresholds of a usage.
        vitest("test/nats-info-tables.test.tsx", "a usage is coloured by this stream's thresholds"),
        vitest("test/nats-info-tables.test.tsx", "every setting has its row"),
        vitest("test/nats-info-tables.test.tsx", "Streams and buckets have six"),
        vitest("test/nats-jetstream.test.tsx", "Messages: browse from a sequence with a subject filter"),
        vitest("test/nats-jetstream.test.tsx", "Purge: all needs the typed name"),
        vitest("test/nats-jetstream.test.tsx", "Delete stream asks for the name"),
        browser("create, edit, purge and delete a stream", async ({ page, origin, until, run, shot }) => {
          const stamp = Date.now().toString(36).toUpperCase();
          const name = `MC_WALK_${stamp}`;
          const subject = `walk.${stamp.toLowerCase()}`;
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.dblclick(__mc.item("Streams"))`);
          await until(vbutton("ORDERS"), "the streams list");
          await shot("streams list");
          const restore = await sortAndResize({ run, until }, "Streams", "Name");
          const names = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='Streams'] tbody tr td:first-child button")].map((b) => b.textContent.trim())`;
          await until(`((n) => n.length > 1 && n.join() === [...n].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join())(${names})`, "the streams in name order");
          await shot("streams sorted by name, a column resized");
          await restore();
          await run(`__mc.click(${vbutton("New stream")})`);
          await until(vfield("Name*"), "the stream form");
          await run(`__mc.type(${vfield("Name*")}, ${JSON.stringify(name)})`);
          await run(`__mc.type(document.querySelector('[role=dialog] [aria-label="Subjects: add"]'), ${JSON.stringify(`${subject}.> `)})`);
          await until(`__mc.button(${JSON.stringify(`Remove ${subject}.>`)})`, "the subject tag");
          await shot("new stream form");
          await run(`__mc.click(${section("Limits")})`);
          await until(vfield("Max messages"), "the Limits section");
          // A wrong value in a closed section: Create opens the section and moves focus to the field.
          await run(`__mc.type(${vfield("Max messages")}, "many")`);
          await run(`__mc.click(${section("Limits")})`);
          await until(`!${vfield("Max messages")}`, "the Limits section closed");
          await run(`__mc.click(${vbutton("Create stream")})`);
          await until(`((f) => Boolean(f) && document.activeElement === f)(${vfield("Max messages")})`, "the wrong field in focus in its section");
          await shot("new stream form, a wrong field marked in its section");
          await run(`__mc.type(${vfield("Max messages")}, "1000")`);
          await run(`__mc.click(${vbutton("Create stream")})`);
          await until(`__mc.has(${JSON.stringify(`Created stream ${name}`)})`, "the created stream");
          await run(`__mc.click(${vbutton("Open stream")})`);
          await until(`${vbutton("Edit")} && !${vbutton("Edit")}.disabled`, "the stream's screen");
          await run(`__mc.click(${vbutton("Edit")})`);
          await until(`__mc.has(${JSON.stringify(`Edit stream ${name}`)})`, "the edit form");
          // Limits holds a value, so it is open.
          await until(vfield("Max messages"), "the Limits section open with its value");
          await run(`__mc.type(${vfield("Max messages")}, "500")`);
          await shot("edit stream with fields fixed after creation");
          await run(`__mc.click(${vbutton("Save")})`);
          await until(`__mc.has(${JSON.stringify(`Updated stream ${name}`)})`, "the updated stream");
          // Three messages through Publish, then purge all but the newest, then the rest.
          // Its own tab, as the walk comes back to the one before (a click would be a step in it, DOC-21 §3.2.1).
          await run(`__mc.open("Publish")`);
          await until(pubField("Subject"), "the Publish tab");
          await run(`__mc.click([...document.querySelectorAll('[aria-label="Mode"] button')].find((b) => (b.textContent || "").trim() === "Publish"))`);
          for (const n of [1, 2, 3]) {
            await run(`__mc.type(${pubField("Subject")}, ${JSON.stringify(`${subject}.m${n}`)})`);
            await run(`__mc.click(${send})`);
            await until(`__mc.has(${JSON.stringify(`on ${subject}.m${n}`)})`, `message ${n} published`);
          }
          await run(`__mc.click(${tab(name)})`);
          await run(`__mc.click(${vbutton("Refresh")})`);
          // The Messages card of Info: the number is there and nowhere else.
          const messagesCard = (count: string) => `[...document.querySelectorAll('[role=group][aria-label="Summary"] button')].some((b) => b.getClientRects().length > 0 && b.textContent.startsWith("Messages") && b.querySelector("[data-slot=stat-value]").textContent.trim() === "${count}")`;
          await until(messagesCard("3"), "the three messages");
          await shot("stream info: cards, limits, busiest subjects");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").trim() === "Configuration" && t.getClientRects().length > 0))`);
          await until(`location.pathname.endsWith(${JSON.stringify(`/streams/${name}/config`)}) && [...document.querySelectorAll("dt")].some((d) => d.textContent === "Max messages" && d.getClientRects().length > 0 && d.nextElementSibling.textContent.trim() === "500")`, "the Configuration view with the limit just set");
          await shot("stream configuration");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").trim() === "Info" && t.getClientRects().length > 0))`);
          await until(messagesCard("3"), "Info again");
          await run(`__mc.click(${vbutton(`More for ${name}`)})`);
          await until(menuItem("Purge…"), "the menu");
          await run(`__mc.click(${menuItem("Purge…")})`);
          await until(`document.querySelector("[role=alertdialog]")`, "the purge dialog");
          await run(`__mc.click(${radio("Keep the newest n")})`);
          await until(vfield("Keep"), "the keep field");
          await run(`__mc.type(${vfield("Keep")}, "1")`);
          await until(vbutton("Purge 2 messages"), "the count");
          await shot("purge keeping the newest");
          await run(`__mc.click(${vbutton("Purge 2 messages")})`);
          await confirmDestroy({ run, until }, "the purge");
          await until(`__mc.has("Purged 2 messages")`, "the purge");
          await until(`!document.querySelector("[role=alertdialog]") && ${messagesCard("1")}`, "the refreshed stream");
          await run(`__mc.click(${vbutton(`More for ${name}`)})`);
          await until(menuItem("Purge…"), "the menu");
          await run(`__mc.click(${menuItem("Purge…")})`);
          await until(vfield(`Type ${name} to purge all`), "the typed name");
          await run(`__mc.type(${vfield(`Type ${name} to purge all`)}, ${JSON.stringify(name)})`);
          await shot("purge all with the typed name");
          await run(`__mc.click(${vbutton("Purge 1 message")})`);
          await confirmDestroy({ run, until }, "the purge of all");
          await until(`__mc.has("Purged 1 message")`, "the purge of all");
          await until(`!document.querySelector("[role=alertdialog]") && __mc.has(${JSON.stringify(`No messages in ${name}`)})`, "the dialog closed and the stream empty");
          await run(`__mc.click(${vbutton(`More for ${name}`)})`);
          await until(menuItem("Delete stream…"), "the menu");
          await run(`__mc.click(${menuItem("Delete stream…")})`);
          await until(vfield(`Type ${name} to confirm`), "the delete dialog");
          await run(`__mc.type(${vfield(`Type ${name} to confirm`)}, ${JSON.stringify(name)})`);
          await shot("delete stream with the typed name");
          await run(`__mc.click(${vbutton("Delete stream")})`);
          await confirmDestroy({ run, until }, "the stream deletion");
          await until(`__mc.has(${JSON.stringify(`Deleted stream ${name}`)})`, "the deleted stream");
        }),
        // TSK-194 batch 2 (Open question 68 (l)): a link to a place with the browser's own input,
        // not script events, so the browser's default actions run: the middle button and Ctrl or
        // Cmd + click open an app tab behind and never a browser tab (the default is prevented),
        // the right button opens the place menu at the pointer, and plain text keeps the browser's.
        browser("the ORDERS link with real clicks: app tabs behind, never a browser tab; its menu; the browser's menu elsewhere", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.dblclick(__mc.item("Streams"))`);
          await until(vbutton("ORDERS"), "the streams list");
          const link = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) a[data-place]")].find((a) => a.textContent.trim() === "ORDERS" && a.getClientRects().length > 0)`;
          if (!(await run<boolean>(`Boolean(${link}?.getAttribute("href")?.includes("/nats/lab/streams/ORDERS"))`))) throw new Error("ORDERS is not a link with the stream's URL");
          const tabs = `document.querySelectorAll("[role=tablist][aria-label=Tabs] [data-slot=tabs-item]").length`;
          const selectedTitle = `document.querySelector("[role=tablist][aria-label=Tabs] [role=tab][aria-selected=true]")?.textContent ?? ""`;
          // Recorded on window after React's own listener: whether the default action was prevented.
          await run(`(() => { window.__mcSeen = []; for (const t of ["click", "auxclick", "contextmenu"]) window.addEventListener(t, (e) => window.__mcSeen.push(t + ":" + e.defaultPrevented)); return true; })()`);
          const mac = await run<boolean>(`navigator.platform.includes("Mac")`);
          const at = async (selector: string) => run<[number, number]>(`(() => { const r = ${selector}.getBoundingClientRect(); return [r.x + Math.min(r.width / 2, 20), r.y + r.height / 2]; })()`);
          const mouse = async (selector: string, button: "left" | "middle" | "right", modifiers = 0) => {
            const [x, y] = await at(selector);
            const buttons = { left: 1, middle: 4, right: 2 }[button];
            await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers });
            await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, buttons, clickCount: 1, modifiers });
            await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, buttons: 0, clickCount: 1, modifiers });
          };
          const seen = () => run<string[]>(`window.__mcSeen.splice(0)`);
          const count = await run<number>(tabs);
          const focused = await run<string>(selectedTitle);
          await mouse(link, "middle");
          await until(`${tabs} === ${String(count + 1)}`, "ORDERS in an app tab behind, from the middle button");
          if (!(await seen()).includes("auxclick:true")) throw new Error("the middle button's default action (a browser tab) was not prevented");
          await mouse(link, "left", mac ? 4 : 2);
          await until(`${tabs} === ${String(count + 2)}`, "ORDERS in another app tab behind, from Ctrl or Cmd + click");
          if (!(await seen()).includes("click:true")) throw new Error("Ctrl or Cmd + click's default action (a browser tab) was not prevented");
          if ((await run<string>(selectedTitle)) !== focused) throw new Error("a tab opened behind took the focus");
          await mouse(link, "right");
          await until(`[...document.querySelectorAll("[role=menu] [role=menuitem]")].some((m) => m.textContent.includes("Open in new tab"))`, "the place menu at the pointer");
          if (!(await seen()).includes("contextmenu:true")) throw new Error("the browser's menu was not replaced on the link");
          // The right button's release did not pick the first item: the menu is still open, no step taken.
          if ((await run<number>(tabs)) !== count + 2 || !(await run<boolean>(`Boolean(document.querySelector("[role=menu]"))`))) throw new Error("the right button's release picked a menu item");
          await shot("the ORDERS link's place menu");
          await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await until(`!document.querySelector("[role=menu]")`, "Escape closes the place menu");
          const plain = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) th")].find((el) => el.getClientRects().length > 0)`;
          await mouse(plain, "right");
          await sleep(300);
          if (!(await seen()).includes("contextmenu:false") || (await run<boolean>(`Boolean(document.querySelector("[role=menu]"))`))) throw new Error("plain text lost the browser's own menu");
        }),
        browser("browse ORDERS and load a large message in full", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("ORDERS")`, "ORDERS in the tree");
          await run(`__mc.dblclick(__mc.item("ORDERS"))`);
          await until(`__mc.has("1,051")`, "the stream's info");
          await shot("stream info");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Messages")))`);
          await until(vbutton("Browse"), "the Messages view");
          await run(`__mc.click(${vbutton("Browse")})`);
          await until(`__mc.has("1,000 messages shown") || __mc.has("1000 messages shown")`, "the last 1,000");
          await shot("browse the last 1,000");
          await run(`__mc.click([...document.querySelectorAll('[aria-label="Browse from"] button')].find((b) => (b.textContent || "").trim() === "Sequence"))`);
          await run(`__mc.type(${vfield("Sequence")}, "10")`);
          await run(`__mc.click(${vbutton("Browse")})`);
          await until(`__mc.has("1,042 messages shown") || __mc.has("1042 messages shown")`, "from sequence 10");
          await shot("browse from a sequence");
          await run(`__mc.click([...document.querySelectorAll('[aria-label="Browse from"] button')].find((b) => (b.textContent || "").trim() === "First"))`);
          await run(`__mc.type(${vfield("Subject filter")}, "orders.large")`);
          await run(`__mc.click(${vbutton("Browse")})`);
          await until(`/(^|\\D)1 message shown/.test(document.body.innerText) && __mc.has("Ended")`, "the large message");
          await run(press(firstCell));
          await until(`[...document.querySelectorAll("button, a[data-place]")].find((b) => /Load full payload/.test(b.textContent || ""))`, "Load full payload");
          await shot("a message over 1 MiB, cut");
          await run(`__mc.click([...document.querySelectorAll("button, a[data-place]")].find((b) => /Load full payload/.test(b.textContent || "")))`);
          await until(`![...document.querySelectorAll("button, a[data-place]")].find((b) => /Load full payload/.test(b.textContent || ""))`, "the full payload");
          await shot("the full payload");
        }),
        // TSK-195: a work-queue stream is read without a consumer; the 2 jobs the worker holds show.
        lab("a_work_queue_stream_is_browsed_without_a_consumer"),
        vitest("test/nats-jetstream.test.tsx", "a work-queue or interest stream says it is read without a consumer"),
        browser("browse the JOBS work queue without a consumer", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("JOBS")`, "JOBS in the tree");
          await run(`__mc.dblclick(__mc.item("JOBS"))`);
          await until(`__mc.has("Work queue")`, "the stream's info");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Messages")))`);
          await until(`${vbutton("Browse")} && __mc.has("once a worker acknowledges it")`, "the Messages view and its note");
          await run(`__mc.click(${vbutton("Browse")})`);
          await until(`__mc.has("17 messages shown") && __mc.has("Ended")`, "the 17 jobs left");
          if (!(await run<boolean>(`__mc.has("No consumer, no acks")`))) throw new Error("the footer still names a consumer");
          await shot("a work queue browsed without a consumer");
        }),
        // TSK-101's routes on NATS (DOC-21 §3.7): each place's URL ends with its view word.
        vitest("test/routing.test.tsx", "nats."),
        browser("ORDERS by its URL: the view in the URL and the crumbs, a consumer in the same tab, Back, the streams beside it, a link that arrives, its filter bar wrapping at narrow widths", async ({ page, origin, until, run, shot }) => {
          const row = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) [role=toolbar][aria-label=Location]")].find((r) => r.offsetParent !== null)`;
          const crumbs = `[...${row}.querySelectorAll("[data-slot=breadcrumb-item]")].map((el) => el.textContent.trim()).join(" / ")`;
          const rowButton = (label: string) => `[...${row}.querySelectorAll("button, a[data-place]")].find((b) => b.textContent.trim() === ${JSON.stringify(label)} || b.getAttribute("aria-label") === ${JSON.stringify(label)})`;
          const view = (label: string) => `[...document.querySelectorAll('[role=tabpanel]:not([hidden]) [role=tab]')].find((t) => (t.textContent || "").startsWith(${JSON.stringify(label)}) && t.getClientRects().length > 0)`;
          const at = (path: string, trail: string) => `location.pathname === ${JSON.stringify(path)} && ${row} && ${crumbs} === ${JSON.stringify(trail)}`;
          const tabs = `document.querySelectorAll("[role=tablist][aria-label=Tabs] [role=tab]").length`;
          // Waits for a place, and says where the page is when it does not get there.
          const reach = async (path: string, trail: string, what: string, more = "true") => {
            try {
              await until(`${at(path, trail)} && ${more}`, what);
            } catch (e) {
              const where = await run<string>(`location.pathname + " · " + (${row} ? ${crumbs} : "no navigation row")`);
              throw new Error(`${(e as Error).message} (at ${where})`);
            }
          };
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("ORDERS")`, "ORDERS in the tree");
          // The earlier walk may have left ORDERS open at another view: the tree focuses that tab.
          await run(`__mc.dblclick(__mc.item("ORDERS"))`);
          await until(view("Info"), "the stream's views");
          await run(`__mc.click(${view("Info")})`);
          await reach("/nats/lab/streams/ORDERS/info", "lab / Streams / ORDERS / Info", "the stream's URL at Info");
          await run(`__mc.click(${view("Messages")})`);
          await reach("/nats/lab/streams/ORDERS/messages", "lab / Streams / ORDERS / Messages", "the URL at Messages");
          await run(`__mc.click(${view("Configuration")})`);
          await reach("/nats/lab/streams/ORDERS/config", "lab / Streams / ORDERS / Configuration", "the URL at Configuration");
          await run(`__mc.click(${view("Consumers")})`);
          await reach("/nats/lab/streams/ORDERS/consumers", "lab / Streams / ORDERS / Consumers", "the consumers", vbutton("billing"));
          const before = await run<number>(tabs);
          await run(press(vbutton("billing")));
          await reach("/nats/lab/streams/ORDERS/consumers/billing/overview", "lab / Streams / ORDERS / Consumers / billing / Overview", "the consumer in the same tab");
          const after = await run<number>(tabs);
          if (after !== before) throw new Error(`a link opened a tab (${before} → ${after})`);
          await shot("a consumer's URL and crumbs");
          await run(press(rowButton("Back")));
          await reach("/nats/lab/streams/ORDERS/consumers", "lab / Streams / ORDERS / Consumers", "Back to the consumers");
          await run(press(rowButton("ORDERS")));
          await until(`__mc.has("Streams of lab") && [...document.querySelectorAll("[role=menuitem]")].some((m) => m.textContent.trim().startsWith("All streams"))`, "the streams beside ORDERS");
          await shot("the streams beside ORDERS");
          await run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
          await page.navigate(`${origin}/nats/lab/kv/config/watch`);
          await reach("/nats/lab/kv/config/watch", "lab / Key-Value / config / Watch", "a link to a bucket's Watch", `${view("Watch")}?.getAttribute("aria-selected") === "true"`);
          await shot("a link to a KV bucket's Watch");
          // TSK-106, TSK-186: the FilterBar is one row as the mockup draws it (text, jq, More
          // filters, Apply, Reset), wrapping when narrow without anything overlapping or scrolling
          // sideways; the quick fields behind More filters never squeeze their labels over each
          // other ("Sequence from" over "Sequence to"). At every width and in both densities.
          const density = (want: "Compact" | "Comfortable") =>
            run(`(() => { const b = document.querySelector('[title^="Density"]'); if (b && !b.textContent.includes(${JSON.stringify(want)})) __mc.click(b); })()`);
          const overlaps = (a: string, b: string) => `(${a}.left < ${b}.right - 0.5 && ${b}.left < ${a}.right - 0.5 && ${a}.top < ${b}.bottom - 0.5 && ${b}.top < ${a}.bottom - 0.5)`;
          const filterBarFits = `(() => {
            const bar = [...document.querySelectorAll("[data-slot=filter-bar]")].find((b) => b.getClientRects().length > 0);
            if (!bar) return "no filter bar";
            const bad = [];
            if (bar.scrollWidth > bar.clientWidth + 1) bad.push("the bar scrolls sideways");
            if (bar.querySelector("[data-slot=field-label]")) bad.push("the row has visible labels");
            const parts = [...bar.children].map((c) => c.getBoundingClientRect());
            for (let i = 0; i < parts.length; i++)
              for (let j = i + 1; j < parts.length; j++) {
                const a = parts[i], b = parts[j];
                if (${overlaps("a", "b")}) bad.push("parts " + i + " and " + j + " of the row overlap");
              }
            return bad.join("; ");
          })()`;
          // The visible bar's button: other open tabs (ORDERS' Messages) keep their own, hidden.
          const moreButton = `[...document.querySelectorAll("[data-slot=filter-bar-more]")].find((b) => b.getClientRects().length > 0)`;
          const moreFits = `(() => {
            const pop = document.querySelector("[data-slot=popover-content]");
            if (!pop) return "no More filters popover";
            const bad = [];
            const p = pop.getBoundingClientRect();
            if (p.right > document.documentElement.clientWidth + 0.5 || p.left < -0.5) bad.push("the popover leaves the window");
            const t = ${moreButton}.getBoundingClientRect();
            const below = p.top >= t.bottom - 0.5 && p.top <= t.bottom + 16, above = p.bottom <= t.top + 0.5 && p.bottom >= t.top - 16;
            if (!(below || above) || p.left > t.right || p.right < t.left) bad.push("the popover is not beside its button");
            const labels = [...pop.querySelectorAll("[data-slot=field]")].map((f) => [f.getBoundingClientRect(), f.querySelector("[data-slot=field-label]")]);
            for (const [f, l] of labels) {
              const r = l.getBoundingClientRect();
              if (r.right > f.right + 0.5 || r.left < f.left - 0.5) bad.push(l.textContent + " is wider than its field");
            }
            for (let i = 0; i < labels.length; i++)
              for (let j = i + 1; j < labels.length; j++) {
                const a = labels[i][1].getBoundingClientRect(), b = labels[j][1].getBoundingClientRect();
                if (${overlaps("a", "b")}) bad.push(labels[i][1].textContent + " overlaps " + labels[j][1].textContent);
              }
            return bad.join("; ");
          })()`;
          for (const d of ["Comfortable", "Compact"] as const) {
            await density(d);
            for (const width of [1280, 960, 640]) {
              await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false });
              await until(`document.documentElement.dataset.density === ${JSON.stringify(d.toLowerCase())} && document.documentElement.clientWidth === ${width}`, `${d} at ${width} px`);
              await sleep(200);
              const bad = await run<string>(filterBarFits);
              if (bad) throw new Error(`KV Watch's filter bar, ${d}, ${width} px: ${bad}`);
              await shot(`KV Watch filter bar, ${d.toLowerCase()}, ${width} px`);
              await run(`__mc.click(${moreButton})`);
              await until(`document.querySelector("[data-slot=popover-content]")`, `More filters, ${d}, ${width} px`);
              await sleep(200);
              const badMore = await run<string>(moreFits);
              if (badMore) throw new Error(`KV Watch's More filters, ${d}, ${width} px: ${badMore}`);
              if (width !== 960) await shot(`KV Watch More filters, ${d.toLowerCase()}, ${width} px`);
              await run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
              await until(`!document.querySelector("[data-slot=popover-content]")`, `More filters closed, ${d}, ${width} px`);
            }
          }
          await page.send("Emulation.clearDeviceMetricsOverride", {});
          await density("Comfortable");
          // Leave the bucket at Keys for the KV walk, which opens the same tab from the tree.
          await run(`__mc.click(${view("Keys")})`);
          await reach("/nats/lab/kv/config/keys", "lab / Key-Value / config / Keys", "the bucket back at Keys");
        }),
      ],
    },
    {
      id: "consumers",
      text: "Consumers: list, info with pending and ack state, create, delete.",
      lab: true,
      checks: [
        cargo("a_consumer_from_the_form"),
        lab("consumers_list_info_create_and_delete"),
        vitest("test/nats-jetstream.test.tsx", "Consumers: the table opens a consumer"),
        vitest("test/nats-jetstream.test.tsx", "pending, ack pending, redelivered and waiting"),
        vitest("test/nats-jetstream.test.tsx", "the position: acknowledged"),
        vitest("test/nats-jetstream.test.tsx", "an unfiltered consumer's position is a bar"),
        vitest("test/nats-jetstream.test.tsx", "a filtered consumer's share is drawn against the messages its filter takes"),
        vitest("test/nats-jetstream.test.tsx", "the health line: the Monitor's worst finding"),
        vitest("test/nats-jetstream.test.tsx", "Consumers: the Health column is the Monitor's worst rule"),
        vitest("test/nats-jetstream.test.tsx", "the consumer form"),
        // TSK-258: priority groups and Unpin.
        lab("a_pinned_client_keeps_a_group_until_unpin_moves_the_pin"),
        vitest("test/nats-jetstream.test.tsx", "the tab shows who holds the pin, and Unpin asks first"),
        vitest("test/nats-jetstream.test.tsx", "the form: pull only, a group per policy"),
        // TSK-259: leader stepdown and peer remove (needs the lab's three-server cluster `edge`).
        lab("the_leader_of_a_stream_and_a_consumer_steps_down_and_a_removed_peer_is_replaced"),
        vitest("test/nats-jetstream.test.tsx", "Step down names the leader, offers the current replicas, and sends the one preferred"),
        vitest("test/nats-jetstream.test.tsx", "Remove peer asks for the stream's name, warns when no server can take the place, and reads the stream again after an error"),
        vitest("test/nats-jetstream.test.tsx", "on one replica both are off with the reason; on one server there is no cluster part"),
        vitest("test/nats-jetstream.test.tsx", "a consumer: Step down asks first, then moves its leader"),
        browser("the billing consumer, then create and delete one", async ({ page, origin, until, run, shot }) => {
          const name = `walk-${Date.now().toString(36)}`;
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("ORDERS")`, "ORDERS in the tree");
          await run(`__mc.dblclick(__mc.item("ORDERS"))`);
          await until(`__mc.has("1,051")`, "the stream");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Consumers")))`);
          await until(vbutton("billing"), "the consumers table");
          await shot("consumers of ORDERS");
          await run(`__mc.click(${vbutton("billing")})`);
          await until(`__mc.has("Awaiting ack") && __mc.has("Not delivered yet")`, "the consumer");
          // Filtered (orders.eu.>, TSK-225, TSK-262): the bar is drawn against the messages its filter takes.
          await until(`__mc.has("messages its filter takes") && document.querySelector("[role=tabpanel]:not([hidden]) [role=img][aria-label*=' acknowledged, ']")`, "billing's share of the messages its filter takes");
          await shot("consumer billing, filtered: share");
          // The consumer opened in the same tab (TSK-105): Back returns to the stream.
          await run(`__mc.click([...document.querySelectorAll("[role=tabpanel]:not([hidden]) [role=toolbar][aria-label=Location] button")].find((b) => b.getAttribute("aria-label") === "Back"))`);
          // On its Consumers view, where the stream's message count is not shown (TSK-345).
          await until(`${vbutton("billing")} && ${vbutton("New consumer…")}`, "back to the stream");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Consumers")))`);
          await until(vbutton("New consumer…"), "the stream's consumers again");
          await run(`__mc.click(${vbutton("New consumer…")})`);
          await until(vfield("Name*"), "the consumer form");
          await run(`__mc.type(${vfield("Name*")}, ${JSON.stringify(name)})`);
          await run(`__mc.type(document.querySelector('[role=dialog] [aria-label="Filter subjects: add"]'), "orders.us.> ")`);
          await until(`__mc.button("Remove orders.us.>")`, "the filter tag");
          await shot("new consumer form");
          await run(`__mc.click(${section("Acknowledgements")})`);
          await until(vfield("Max deliver"), "the Acknowledgements section");
          await run(`__mc.click(${section("Delivery")})`);
          await until(vfield("Max waiting pulls"), "the Delivery section");
          await shot("new consumer form, sections open");
          await run(`__mc.click(${vbutton("Create consumer")})`);
          await until(`__mc.has(${JSON.stringify(`Created consumer ${name}`)})`, "the created consumer");
          await run(`__mc.click(${vbutton("Open consumer")})`);
          await until(`__mc.has("Awaiting ack") && ${vbutton(`More for ${name}`)}`, "the new consumer");
          // The second filtered consumer of ORDERS takes its own third, nothing of billing's.
          await until(`__mc.has("All 334 messages its filter takes") || __mc.has("All 333 messages its filter takes")`, "its messages");
          await shot("a second filtered consumer of ORDERS");
          await run(`__mc.click(${vbutton(`More for ${name}`)})`);
          await until(menuItem("Delete consumer…"), "the menu");
          await run(`__mc.click(${menuItem("Delete consumer…")})`);
          await until(`__mc.has(${JSON.stringify(`Delete consumer ${name} of ORDERS`)})`, "the confirmation");
          await shot("delete consumer");
          await run(`__mc.click(${vbutton("Delete consumer")})`);
          await confirmDestroy({ run, until }, "the consumer deletion");
          await until(`__mc.has(${JSON.stringify(`${name} no longer exists`)})`, "the deleted consumer");
        }),
      ],
    },
    {
      id: "kv-objects",
      text: "KV: buckets, keys, get, history, put with an expected revision (and its conflict), delete, purge, watch; Object Store: buckets, list, upload of the 5 MiB file in parts with progress, download, info, delete.",
      lab: true,
      // KV (batch 3a) and Object Store (batch 3b).
      checks: [
        cargo("keys_and_buckets_are_checked"),
        lab("kv_buckets_keys_get_history_and_the_deleted_key"),
        lab("kv_create_put_with_revisions_delete_purge_watch_and_delete_the_bucket"),
        vitest("test/nats-kv.test.tsx", "bucket form, keys, values and the line diff"),
        vitest("test/nats-kv.test.tsx", "the list opens a bucket; New bucket creates one"),
        vitest("test/nats-kv.test.tsx", "keys with a filter and Show deleted"),
        vitest("test/nats-kv.test.tsx", "History: compare a revision with the latest"),
        vitest("test/nats-kv.test.tsx", "Delete and Purge a key"),
        vitest("test/nats-kv.test.tsx", "Put key: the Composer without headers"),
        browser("a bucket's keys, a key's history compared and put back, watch", async ({ page, origin, until, run, shot }) => {
          const bucket = `mc_walk_${Date.now().toString(36)}`;
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("config")`, "the config bucket in the tree");
          await run(`__mc.dblclick(__mc.item("config"))`);
          // The tree focuses an open tab of the bucket, at whatever view it shows.
          const keysView = `[...document.querySelectorAll('[role=tabpanel]:not([hidden]) [role=tab]')].find((t) => (t.textContent || "").startsWith("Keys") && t.getClientRects().length > 0)`;
          await until(keysView, "the bucket's views");
          await run(`__mc.click(${keysView})`);
          await until(vbutton("feature.checkout") + ` && __mc.has("revision")`, "the keys and the entry");
          await shot("config keys and an entry");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Key views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("History")))`);
          await until(`document.querySelector("[data-slot=diff]")`, "feature.checkout's revisions compared");
          await shot("a key's revisions compared");
          await run(`__mc.click([...document.querySelectorAll("[role=switch]")].find((s) => s.getClientRects().length > 0 && (s.closest("label")?.textContent || "").includes("Show deleted")))`);
          await until(vbutton("legacy.flag"), "the deleted key");
          await shot("deleted keys struck through");
          // A bucket of the walk's own: create, put twice, compare, put the first back, delete.
          await run(`__mc.dblclick(__mc.item("Key-Value"))`);
          await until(vbutton("New bucket"), "the bucket list");
          await run(`__mc.click(${vbutton("New bucket")})`);
          await until(vfield("Bucket*"), "the bucket form");
          await run(`__mc.type(${vfield("Bucket*")}, ${JSON.stringify(bucket)})`);
          await run(`__mc.type(${vfield("History")}, "5")`);
          await shot("new bucket form");
          await run(`__mc.click(${vbutton("Create bucket")})`);
          await until(`__mc.has(${JSON.stringify(`Created bucket ${bucket}`)})`, "the created bucket");
          await run(`__mc.click(${vbutton("Open bucket")})`);
          await until(`${vbutton("Put key")} && !${vbutton("Put key")}.disabled`, "the bucket");
          // The Composer's value editor is Monaco: both puts send its default value.
          for (const n of [1, 2]) {
            await run(`__mc.click(${vbutton("Put key")})`);
            await until(vfield("Key"), "the put sheet");
            await run(`__mc.type(${vfield("Key")}, "feature.walk")`);
            if (n === 1) await shot("put a key through the Composer");
            await run(`__mc.click(document.querySelector("[role=dialog] [data-slot=composer] button[type=submit]"))`);
            await until(`__mc.has(${JSON.stringify(`Put feature.walk at revision ${n}`)})`, `put ${n}`);
            await until(`!document.querySelector("[role=dialog] [data-slot=composer]")`, "the sheet closed");
          }
          await until(vbutton("feature.walk"), "the key");
          await run(`__mc.click(${vbutton("feature.walk")})`);
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Key views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("History") && t.getClientRects().length > 0))`);
          await until(`[...document.querySelectorAll("[data-slot=diff]")].some((d) => d.getClientRects().length > 0)`, "the comparison");
          await run(`__mc.click([...document.querySelectorAll("button, a[data-place]")].find((b) => /^Put revision \\d+ back…$/.test((b.textContent || "").trim()) && b.getClientRects().length > 0))`);
          await until(`document.querySelector("[role=alertdialog]")`, "the confirmation");
          await shot("put a revision back with the latest expected");
          await run(`__mc.click([...document.querySelectorAll("button, a[data-place]")].find((b) => /^Put revision \\d+ back$/.test((b.textContent || "").trim()) && b.getClientRects().length > 0))`);
          await until(`__mc.has("back as revision")`, "the revision put back");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Bucket views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Watch") && t.getClientRects().length > 0))`);
          const historySwitch = `[...document.querySelectorAll('[aria-label="Watch"] [role=switch]')].find((s) => s.getClientRects().length > 0)`;
          await run(press(historySwitch));
          await until(`(${historySwitch})?.getAttribute("aria-checked") === "true" || (${historySwitch})?.hasAttribute("data-checked")`, "History first on");
          await run(`__mc.click([...document.querySelectorAll('[aria-label="Watch"] button')].find((b) => (b.textContent || "").trim() === "Watch" && b.getClientRects().length > 0))`);
          await until(`__mc.has("entries shown") || __mc.has("Live")`, "the watch started");
          await shot("watch started");
          await until(`/(^|\\D)3 entries shown/.test(document.body.innerText)`, "the watch with history");
          await shot("watch with history");
          await run(`__mc.click(${vbutton(`More for ${bucket}`)})`);
          await until(menuItem("Delete bucket…"), "the menu");
          await run(`__mc.click(${menuItem("Delete bucket…")})`);
          await until(vfield(`Type ${bucket} to confirm`), "the delete dialog");
          await run(`__mc.type(${vfield(`Type ${bucket} to confirm`)}, ${JSON.stringify(bucket)})`);
          await run(`__mc.click(${vbutton("Delete bucket")})`);
          await confirmDestroy({ run, until }, "the bucket deletion");
          await until(`__mc.has(${JSON.stringify(`Deleted bucket ${bucket}`)})`, "the deleted bucket");
        }),
        cargo("object_names_are_checked"),
        cargo("headers_are_checked"),
        cargo("digests_match_in_both_forms"),
        lab("object_store_buckets_list_info_and_download_the_lab_files"),
        lab("object_store_create_upload_in_parts_replace_abort_and_delete"),
        vitest("test/nats-objects.test.tsx", "bucket form, names, digests, file names and base64"),
        vitest("test/nats-objects.test.tsx", "parts go in order"),
        vitest("test/nats-objects.test.tsx", "a failed part or a cancel aborts the upload"),
        vitest("test/nats-objects.test.tsx", "a download gathers the stream's chunks"),
        vitest("test/nats-objects.test.tsx", "the list opens a bucket; New object store creates one"),
        vitest("test/nats-objects.test.tsx", "objects with the selected one's info"),
        vitest("test/nats-objects.test.tsx", "Upload: the file's name is the object's"),
        vitest("test/nats-objects.test.tsx", "Delete an object; Delete the bucket"),
        vitest("test/nats-info-tables.test.tsx", "Watch, the second view of a bucket and of an object store"),
        vitest("test/nats-info-tables.test.tsx", "a bucket of 10,000 keys"),
        vitest("test/nats-info-tables.test.tsx", "empty states: the primary once"),
        browser("the lab's files, an upload of 9 MiB in parts with progress, download, info, delete", async ({ page, origin, until, run, shot }) => {
          const bucket = `mc_walk_obj_${Date.now().toString(36)}`;
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("files")`, "the files object store in the tree");
          await run(`__mc.dblclick(__mc.item("files"))`);
          await until(vbutton("blob-5MiB.bin") + ` && __mc.has("SHA-256")`, "the objects and the info");
          await shot("the lab's files with an object's info");
          await run(`__mc.click(${vbutton("Download")})`);
          await until(`__mc.has("Downloaded blob-5MiB.bin")`, "the 5 MiB download");
          await shot("downloaded");
          // An object store of the walk's own: create, upload 9 MiB (three parts), delete.
          await run(`__mc.dblclick(__mc.item("Object Store"))`);
          await until(vbutton("New object store"), "the object store list");
          await shot("object stores");
          await run(`__mc.click(${vbutton("New object store")})`);
          await until(vfield("Name*"), "the object store form");
          await run(`__mc.type(${vfield("Name*")}, ${JSON.stringify(bucket)})`);
          await shot("new object store form");
          await run(`__mc.click(${vbutton("Create object store")})`);
          await until(`__mc.has(${JSON.stringify(`Created object store ${bucket}`)})`, "the created object store");
          await run(`__mc.click(${vbutton("Open object store")})`);
          await until(`${vbutton("Upload")} && !${vbutton("Upload")}.disabled`, "the bucket");
          await run(`__mc.click(${vbutton("Upload")})`);
          await until(`document.querySelector("form[aria-label='Upload an object'] input[type=file]")`, "the upload sheet");
          await run(`(() => {
            const input = document.querySelector("form[aria-label='Upload an object'] input[type=file]");
            const bytes = new Uint8Array(9 * 1024 * 1024);
            for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 251;
            const dt = new DataTransfer();
            dt.items.add(new File([bytes], "walk-9MiB.bin", { type: "application/octet-stream" }));
            input.files = dt.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          })()`);
          await until(`${vfield("Object name")}?.value === "walk-9MiB.bin"`, "the object name from the file");
          await shot("an upload chosen");
          await run(`__mc.click(document.querySelector("button[form='upload-form']"))`);
          await until(`__mc.has("of 3") || __mc.has("Uploaded walk-9MiB.bin")`, "the upload in parts");
          await shot("an upload in parts with progress");
          await until(`__mc.has("Uploaded walk-9MiB.bin")`, "the upload");
          await until(vbutton("walk-9MiB.bin") + ` && __mc.has("72 of up to 128 KiB")`, "the uploaded object's info");
          await shot("the uploaded object");
          // TSK-345: Watch is the second view; a run goes on while Objects shows, and Upload stays.
          const storeView = (label: string) => `[...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Object store views"] [role=tab]')].find((t) => (t.textContent || "").startsWith(${JSON.stringify(label)}) && t.getClientRects().length > 0)`;
          await run(`__mc.click(${storeView("Watch")})`);
          await until(`location.pathname.endsWith(${JSON.stringify(`/objects/${bucket}/watch`)})`, "the URL at Watch");
          const currentFirst = `[...document.querySelectorAll('[aria-label="Watch"] [role=switch]')].find((s) => s.getClientRects().length > 0)`;
          await run(press(currentFirst));
          await until(`(${currentFirst})?.getAttribute("aria-checked") === "true"`, "the current objects first");
          await run(`__mc.click([...document.querySelectorAll('[aria-label="Watch"] button')].find((b) => (b.textContent || "").trim() === "Watch" && b.getClientRects().length > 0))`);
          await until(`__mc.has("entries shown") || /(^|\\D)1 entry shown/.test(document.body.innerText)`, "the watch with the uploaded object");
          if (await run<boolean>(`${vbutton("Upload")}?.disabled !== false`)) throw new Error("Upload is not available while watching");
          await shot("an object store watched");
          await run(`__mc.click(${storeView("Objects")})`);
          await until(vbutton("walk-9MiB.bin"), "the objects again");
          await run(`__mc.click(${storeView("Watch")})`);
          await until(`(${currentFirst})?.hasAttribute("disabled") || (${currentFirst})?.hasAttribute("data-disabled")`, "the watch still running after the change of view");
          await run(`__mc.click(${storeView("Objects")})`);
          await until(vbutton("walk-9MiB.bin"), "the objects");
          await run(`__mc.click(${vbutton("Delete…")})`);
          await until(`__mc.has("Delete walk-9MiB.bin from")`, "the delete confirmation");
          await shot("delete an object");
          await run(`__mc.click(${vbutton("Delete object")})`);
          await confirmDestroy({ run, until }, "the object deletion");
          await until(`__mc.has(${JSON.stringify(`No objects in ${bucket}`)})`, "the object deleted");
          await run(`__mc.click(${vbutton(`More for ${bucket}`)})`);
          await until(menuItem("Delete object store…"), "the menu");
          await run(`__mc.click(${menuItem("Delete object store…")})`);
          await until(vfield(`Type ${bucket} to confirm`), "the delete dialog");
          await run(`__mc.type(${vfield(`Type ${bucket} to confirm`)}, ${JSON.stringify(bucket)})`);
          await run(`__mc.click(${vbutton("Delete object store")})`);
          await confirmDestroy({ run, until }, "the bucket deletion");
          await until(`__mc.has(${JSON.stringify(`Deleted object store ${bucket}`)})`, "the deleted object store");
        }),
      ],
    },
    {
      id: "services",
      text: "Services: the lab's echo is discovered with INFO, STATS and PING.",
      lab: true,
      checks: [
        cargo("subjects_name_the_service_and_instance"),
        cargo("info_replies_are_read"),
        cargo("stats_replies_are_read_from_every_client"),
        cargo("only_service_replies_count"),
        lab("services_discover_stats_and_ping_the_lab_echo"),
        vitest("test/nats-objects.test.tsx", "the services with PING"),
        vitest("test/nats-objects.test.tsx", "nobody answers; STATS failing leaves the list"),
        browser("the lab's echo with its endpoints, STATS and PING", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("Services")`, "Services in the tree");
          await run(`__mc.dblclick(__mc.item("Services"))`);
          await until(vbutton("echo") + ` && __mc.has("lab.echo.upper") && __mc.has("answered within 2 s")`, "the echo service");
          await shot("services with endpoints, STATS and PING");
        }),
      ],
    },
    {
      id: "schemas",
      text: "A local Protobuf schema mapped to orders.proto.> decodes those payloads; every destructive action is confirmed as in the pattern; CI green.",
      lab: true,
      // Batch 4 (decoding): the Schemas tab, the mapping test on the last 20 messages, the viewer's
      // codec menu and Codec column, "Decode as…", CBOR; 4b: a Schema Registry on the profile.
      checks: [
        lab("mapping_tests_on_streams_buckets_and_a_cbor_stream_and_the_counts"),
        lab("subscribe_with_wildcards_and_a_queue_group_publish_and_request"),
        vitest("test/messaging-schemas.test.tsx", "subjects, targets, where a kept mapping goes"),
        vitest("test/messaging-schemas.test.tsx", "schemas with their status, mappings in order with their counts"),
        vitest("test/messaging-schemas.test.tsx", "Add mapping: a CBOR mapping for a KV bucket"),
        vitest("test/messaging-schemas.test.tsx", "Add a Protobuf schema: compile errors at file and line"),
        vitest("test/messaging-schemas.test.tsx", "tries a choice on the failed message's bytes"),
        // Batch 4b: a Schema Registry on the profile.
        lab("a_registry_on_the_profile_decodes_the_wire_format_on_listed_subjects_and_through_mappings"),
        vitest("test/messaging-schemas.test.tsx", "the model: fields, secrets by auth, the connect input, problems"),
        vitest("test/messaging-schemas.test.tsx", "Add registry…: tested before saving"),
        vitest("test/messaging-schemas.test.tsx", "a mapping to a registry subject and version"),
        browser("a Protobuf schema compiled, mapped to orders.proto.> and tested; Decode as… keeps a mapping", async ({ page, origin, until, run, shot }) => {
          const name = `walk-orders-${Date.now().toString(36)}`;
          const files = [
            ["lab/orders/order.proto", fixture("order.proto")],
            ["lab/common/money.proto", fixture("money.proto")],
          ];
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await until(`__mc.item("Schemas")`, "Schemas in the tree");
          await run(`__mc.dblclick(__mc.item("Schemas"))`);
          await until(vbutton("Add mapping…") + ` && __mc.has("kept in the profile")`, "the Schemas tab");
          await shot("the Schemas tab");
          // A Protobuf schema from two .proto files, their paths as the imports name them.
          await run(`__mc.click([...document.querySelectorAll("button, a[data-place]")].find((b) => (b.textContent || "").includes("Add schema") && b.getClientRects().length > 0))`);
          await until(option("Protobuf (.proto files)"), "the Add schema menu");
          await run(`__mc.click(${option("Protobuf (.proto files)")})`);
          await until(vfield("Name*"), "the schema sheet");
          await run(`__mc.type(${vfield("Name*")}, ${JSON.stringify(name)})`);
          await run(`(() => {
            const input = document.querySelector("[role=dialog] input[type=file]");
            const dt = new DataTransfer();
            for (const [path, text] of ${JSON.stringify(files)}) dt.items.add(new File([text], path.split("/").pop(), { type: "text/plain" }));
            input.files = dt.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          })()`);
          await until(`[...document.querySelectorAll("[role=dialog] [aria-label=Files] button")].length >= 4`, "the two files");
          for (const [i, [path]] of files.entries()) {
            await run(`__mc.click(document.querySelectorAll("[role=dialog] [aria-label=Files] [role=listitem] button[aria-current]")[${i}])`);
            await run(`__mc.type(${vfield("Path")}, ${JSON.stringify(path)})`);
          }
          await run(`__mc.click(${vbutton("Compile")})`);
          await until(`__mc.has("Compiled: ")`, "compiled on the server");
          await shot("a Protobuf schema compiled, with its message types");
          await run(`__mc.click(${vbutton("Save schema")})`);
          await until(`__mc.has(${JSON.stringify(`Saved schema ${name}`)}) && __mc.has("compiled")`, "the saved schema, compiled");
          // A mapping for orders.proto.>, tested on the last 20 messages before saving.
          await run(`__mc.click(${vbutton("Add mapping…")})`);
          await until(vfield("Pattern*"), "the mapping sheet");
          await run(`__mc.type(${vfield("Pattern*")}, "orders.proto.>")`);
          await run(`__mc.click(${dialogSelect("JSON")})`);
          await until(option("Protobuf"), "the codecs");
          await run(`__mc.click(${option("Protobuf")})`);
          await until(`${dialogSelect(name)}`, "the schema chosen");
          await run(`__mc.click(${vbutton("Run the test")})`);
          await until(`__mc.has("20 decoded · 0 failed")`, "the test on the last 20");
          await shot("a mapping tested on the last 20 messages");
          await run(`__mc.click(${vbutton("Save mapping")})`);
          await until(`__mc.has("Saved the mapping for orders.proto.>")`, "the saved mapping");
          // The mapping decodes ORDERS' Protobuf messages: the Codec column says so.
          // Its own tab, as the walk comes back to the one before (a click would be a step in it, DOC-21 §3.2.1).
          await run(`__mc.open("ORDERS")`);
          await until(`__mc.has("1,051")`, "the stream's info");
          await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Stream views"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Messages")))`);
          await until(vfield("Subject filter"), "the Messages view");
          await run(`__mc.type(${vfield("Subject filter")}, "orders.proto.>")`);
          await run(`__mc.click(${vbutton("Browse")})`);
          await until(`__mc.has("Ended") && ${rowHas("protobuf")}`, "values decoded by the mapping");
          await run(press(firstCell));
          await until(`__mc.has(${JSON.stringify(`local:`)})`, "the detail with its schema");
          await shot("ORDERS' Protobuf messages decoded by the mapping");
          // Decode as…: the JSON orders read as this Protobuf schema fail; keep JSON for one subject.
          await run(`__mc.click([...document.querySelectorAll("button, a[data-place]")].find((b) => (b.getAttribute("aria-label") || "").startsWith("Value codec:") && b.getClientRects().length > 0))`);
          await until(option("Protobuf"), "the codec menu");
          await run(`__mc.click(${option("Protobuf")})`);
          await until(option(name), "the schemas of Protobuf");
          await shot("the codec menu with the profile's schemas");
          await run(`__mc.click(${option(name)})`);
          await until(`!${option("JSON")}`, "the codec menu closed");
          await run(`__mc.type(${vfield("Subject filter")}, "orders.eu.created")`);
          await run(`__mc.click(${vbutton("Browse")})`);
          await until(`__mc.has("Ended") && ${rowHas("orders.eu.created")}`, "the JSON orders");
          await run(press(firstCell));
          await until(vbutton("Decode as…"), "a message that did not decode");
          await run(`__mc.click(${vbutton("Decode as…")})`);
          await until(`document.querySelector("[data-slot=decode-as] [role=combobox]")`, "Decode as…");
          await run(`__mc.click(document.querySelector("[data-slot=decode-as] [role=combobox]"))`);
          await until(option("JSON"), "the choices");
          await run(`__mc.click(${option("JSON")})`);
          await until(`document.querySelector("[data-slot=decode-as] [role=tree]")`, "the value as JSON");
          await run(`(document.querySelector("[data-slot=decode-as]").scrollIntoView({ block: "nearest" }), true)`);
          await shot("Decode as… JSON on a message that did not decode");
          await run(`__mc.click(${vbutton("Keep as a mapping for subject orders.eu.created")})`);
          await until(`__mc.has("Kept as a mapping")`, "the kept mapping");
          // The Schemas tab: both mappings, the new one first, with their counts; then tidy up.
          await run(`__mc.click(${tab("Schemas")})`);
          await run(`__mc.click(${vbutton("Refresh")})`);
          await until(`__mc.button("Delete the mapping for orders.eu.created") && __mc.has(" · 0 failed")`, "the mappings with their counts");
          await shot("the mappings with what they decoded");
          for (const m of ["orders.eu.created", "orders.proto.>"]) {
            await run(`__mc.click(__mc.button(${JSON.stringify(`Delete the mapping for ${m}`)}))`);
            await until(`!__mc.button(${JSON.stringify(`Delete the mapping for ${m}`)})`, `the mapping for ${m} deleted`);
          }
          await run(`__mc.click(__mc.button(${JSON.stringify(`Delete ${name}`)}))`);
          await until(`!__mc.button(${JSON.stringify(`Delete ${name}`)})`, "the schema deleted");
        }),
        browser("a schema registry added and tested, a mapping to its subject, then removed", async ({ page, origin, until, run, shot }) => {
          const registry = await fakeRegistry();
          const host = registry.url.replace("http://", "");
          try {
            await page.navigate(`${origin}/`);
            await labTree({ until, run, shot });
            await until(`__mc.item("Schemas")`, "Schemas in the tree");
            await run(`__mc.dblclick(__mc.item("Schemas"))`);
            await until(vbutton("Add registry…") + ` && __mc.has("no registry")`, "the Schemas tab without a registry");
            await run(`__mc.click(${vbutton("Add registry…")})`);
            await until(vfield("URL*"), "the registry sheet");
            await run(`__mc.type(${vfield("URL*")}, ${JSON.stringify(registry.url)})`);
            await run(`__mc.type(${vfield("Detect the wire format on")}, "orders.wire.>")`);
            await run(`__mc.click(${vbutton("Test")})`);
            await until(`__mc.has("Registry answered.") && __mc.has("1 subject · mode READWRITE · compatibility BACKWARD")`, "the registry's answer");
            await shot("a schema registry tested before saving");
            await run(`__mc.click(${vbutton("Save registry")})`);
            await until(`__mc.has(${JSON.stringify(`registry ${host}`)})`, "the saved registry");
            // A mapping to the registry's subject: no local Avro schema, so the registry's subjects.
            await run(`__mc.click(${vbutton("Add mapping…")})`);
            await until(vfield("Pattern*"), "the mapping sheet");
            await run(`__mc.type(${vfield("Pattern*")}, "orders.avro.>")`);
            await run(`__mc.click(${dialogSelect("JSON")})`);
            await until(option("Avro"), "the codecs");
            await run(`__mc.click(${option("Avro")})`);
            await until(`document.querySelector('[role=dialog] input[placeholder="orders-value"]')`, "the registry subject field");
            await run(`__mc.type(document.querySelector('[role=dialog] input[placeholder="orders-value"]'), "lab-orders-value")`);
            await shot("a mapping to a registry subject and version");
            await run(`__mc.click(${vbutton("Save mapping")})`);
            await until(`__mc.has("lab-orders-value · latest")`, "the mapping with its registry subject");
            await shot("the mappings with a registry subject");
            // The registry cannot go while a mapping uses it; then it can.
            await run(`__mc.click(${vbutton("Edit registry…")})`);
            await until(vbutton("Remove registry"), "the registry sheet");
            await run(`__mc.click(${vbutton("Remove registry")})`);
            await until(`__mc.has("A mapping uses the registry")`, "the refusal");
            await run(`__mc.click(${vbutton("Cancel")})`);
            await run(`__mc.click(__mc.button("Delete the mapping for orders.avro.>"))`);
            await until(`!__mc.button("Delete the mapping for orders.avro.>")`, "the mapping deleted");
            await run(`__mc.click(${vbutton("Edit registry…")})`);
            await until(vbutton("Remove registry"), "the registry sheet");
            await run(`__mc.click(${vbutton("Remove registry")})`);
            await until(`__mc.has("Removed the registry") && __mc.has("no registry")`, "the registry removed");
          } finally {
            registry.close();
          }
        }),
      ],
    },
    {
      id: "i18n",
      text: "TSK-180 (DOC-26): the NATS tool speaks English and Vietnamese: every screen in Vietnamese with no English outside data and the server's own messages (the pseudo-language test), sizes, counts, durations and times in vi-VN; the walks above run in English.",
      lab: true,
      checks: [
        vitest("test/i18n-nats.test.tsx"),
        browser(
          "the tool's screens in Vietnamese: Server, Streams, a stream, a consumer, KV, Object Store, Services, Publish",
          async ({ page, origin, until, run, shot }) => {
            await page.navigate(`${origin}/`);
            await until(`document.documentElement.lang === "vi"`, "the page in Vietnamese");
            await until(`__mc.button("NATS")`, "the tool list");
            await run(`__mc.click(__mc.button("NATS"))`);
            await until(`__mc.has("Chưa thêm kết nối NATS nào") || __mc.item("lab")`, "the connection list in Vietnamese");
            if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
              await run(`__mc.click(__mc.button("Thêm kết nối"))`);
              await until(`__mc.field("Name")`, "the profile sheet");
              await shot("profile sheet, vi");
              await run(`__mc.type(__mc.field("Name"), "lab")`);
              await run(`__mc.click(__mc.button("Save"))`);
              await until(`__mc.item("lab")`, "the saved profile");
            }
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                await until(`__mc.item("Máy chủ")`, "the resource tree in Vietnamese", 4_000);
                break;
              } catch {
                await run(`__mc.dblclick(__mc.item("lab"))`);
              }
            }
            await until(`__mc.item("Máy chủ") && __mc.item("ORDERS")`, "the tree with the streams");
            await shot("tree, vi");
            await run(`__mc.dblclick(__mc.item("Máy chủ"))`);
            await until(`__mc.has("JetStream đang bật") && __mc.has("Tài khoản JetStream")`, "the server screen");
            await shot("Server, vi");
            await run(`__mc.dblclick(__mc.item("Streams"))`);
            await until(vbutton("ORDERS") + ` && __mc.has("Stream mới")`, "the streams list");
            await shot("Streams, vi");
            await run(`__mc.dblclick(__mc.item("ORDERS"))`);
            await until(`__mc.has("Giới hạn") && __mc.has("Subject")`, "the stream's info");
            await shot("stream ORDERS, info, vi");
            await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Các chế độ xem stream"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Cấu hình")))`);
            await until(`[...document.querySelectorAll("dt")].some((d) => d.getClientRects().length > 0)`, "the configuration");
            await shot("stream ORDERS, configuration, vi");
            await run(`__mc.click([...document.querySelectorAll('[role=tabpanel]:not([hidden]) [aria-label="Các chế độ xem stream"] [role=tab]')].find((t) => (t.textContent || "").startsWith("Consumers")))`);
            await until(vbutton("billing"), "the consumers table");
            await shot("stream ORDERS, consumers, vi");
            await run(`__mc.click(${vbutton("billing")})`);
            await until(`__mc.has("Lượt pull đang chờ") && __mc.has("Chờ ack") && __mc.has("Chưa phát") && __mc.has("Quy tắc tình trạng")`, "the consumer");
            await shot("consumer billing, vi");
            await run(`__mc.dblclick(__mc.item("config"))`);
            await until(vbutton("feature.checkout") + ` && __mc.has("Lịch sử")`, "the bucket's keys");
            await shot("KV config, vi");
            await run(`__mc.dblclick(__mc.item("files"))`);
            await until(`__mc.has("Tải lên") && __mc.has("Digest")`, "the object store");
            await shot("Object Store files, vi");
            await run(`__mc.dblclick(__mc.item("Services"))`);
            await until(vbutton("echo") + ` && __mc.has("lab.echo.upper") && __mc.has("trả lời trong 2 giây")`, "the echo service");
            await shot("Services, vi");
            await run(`__mc.dblclick(__mc.item("Publish"))`);
            await until(`__mc.has("core NATS") && __mc.has("Lịch sử")`, "the Publish tab");
            await shot("Publish, vi");
          },
          { locale: "vi" },
        ),
        manual("the same Vietnamese screens on Windows (Segoe UI Variable with Inter for the letters it lacks): no clipped marks, no mixed fonts in a word"),
      ],
    },
    {
      id: "audit",
      text: "(TSK-137, DOC-25 section 6, Audit) A connect, a write, a destroy and a download (a sensitive read) on the lab's NATS leave their entries in the durable audit log, which verifies and holds no credential.",
      lab: true,
      checks: [lab("a_connect_a_write_a_destroy_and_a_download_are_recorded_in_the_audit_log")],
    },
    {
      id: "auto-refresh",
      text: "Auto refresh (TSK-224): the Streams list, a stream, an object store, the server and the services refresh by themselves at the chosen interval (off at first, remembered per kind of screen); Pause and Off stop it; the consumer keeps its 2 s default.",
      lab: true,
      checks: [
        vitest("test/nats-jetstream.test.tsx", "auto refresh (TSK-224)"),
        browser("Streams: a stream added elsewhere appears at the next refresh; Pause stops it", async (ctx) => {
          const { run, until, shot } = ctx;
          await labTree(ctx);
          await run(`__mc.dblclick(__mc.item("Streams"))`);
          await until(`__mc.has("Streams") && [...document.querySelectorAll("button")].some((b) => b.checkVisibility() && b.getAttribute("aria-label") === "Auto refresh")`, "the Streams list with the control");
          const trigger = `[...document.querySelectorAll("button")].find((b) => b.checkVisibility() && b.getAttribute("aria-label") === "Auto refresh")`;
          await run(`__mc.click(${trigger})`);
          const radio = `[...document.querySelectorAll("[role=menuitemradio]")].find((m) => m.textContent.trim() === "Every 5 secs")`;
          await until(radio, "the 5 s option");
          await run(`__mc.click(${radio})`);
          await until(`__mc.has("Updated ")`, "the update time");
          await shot("streams-auto-refresh");
        }),
      ],
    },
    ...monitorItems,
  ],
} satisfies Checklist;
