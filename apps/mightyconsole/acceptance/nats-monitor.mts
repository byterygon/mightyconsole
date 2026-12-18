// DOC-28 section 6, the NATS Monitor and Dead letters (TSK-193): items of the NATS checklist, in
// their own file for size. Not here: the system-account (JSZ) item, because DOC-28 OQ 1 decided
// there is no system account in this version (TSK-191).
//
// The walks make their own streams and consumers (`nats-wire.mts`) and delete them, so the lab's
// seed stays as it is and a run can be repeated.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { browser, type BrowserContext, cargo, confirmDestroy, type Item, vitest, sortAndResize } from "./checklist.mts";
import { natsWire, type NatsWire } from "./nats-wire.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });
const q = JSON.stringify;
const TEXT = `((el) => (el.textContent || "").replace(/\\s+/g, " ").trim())`;
const visible = `((el) => el.getClientRects().length > 0)`;
/** A button on screen by its text or accessible name (tabs stay mounted). */
const button = (label: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => (${TEXT}(b) === ${q(label)} || b.getAttribute("aria-label") === ${q(label)}) && ${visible}(b))`;
/** A visible checkbox, radio or switch by its accessible name or its label's text. */
const control = (label: string) => `[...document.querySelectorAll("[role=checkbox], [role=switch]")].find((c) => (c.getAttribute("aria-label") === ${q(label)} || (c.closest("label") && ${TEXT}(c.closest("label")) === ${q(label)})) && ${visible}(c))`;
/** A visible row of the Monitor's grid or of the Dead letters table whose cell `column` is `name`. */
const row = (name: string, column = 2) => `[...document.querySelectorAll("tbody tr")].find((r) => { const c = r.querySelector("td:nth-child(${String(column)})"); return c && ${visible}(r) && ${TEXT}(c).startsWith(${q(name)}); })`;
const cell = (name: string, column: number | string) => `((r) => r ? ${TEXT}(r.querySelector("td:nth-child(" + ${String(column)} + ")")) : "")(${row(name)})`;
const appTab = (title: string) => `[...document.querySelectorAll("[role=tablist][aria-label=Tabs] [role=tab]")].find((t) => ${TEXT}(t).includes(${q(title)}))`;
/** A view's tab inside a screen (Events, Dead letters), by the start of its text. */
const view = (title: string) => `[...document.querySelectorAll("[role=tab]")].find((t) => ${TEXT}(t).startsWith(${q(title)}) && ${visible}(t))`;
/** The grid's columns (DOC-28 §3.2): status, name, messages, bytes, inflow, highest limit. */
const STATUS = 1;
/** By its head: a narrow grid leaves Bytes out, before it. */
const INFLOW = `([...document.querySelectorAll("table thead th")].filter((th) => th.offsetParent !== null).findIndex((th) => th.textContent.trim().startsWith("Inflow")) + 1)`;

type Walk = Pick<BrowserContext, "page" | "origin" | "run" | "until" | "shot">;

/** Closes the app tabs this browser restored from earlier walks, all but the one on screen, so one
 * of each is there to find. */
async function closeOtherAppTabs({ run, until }: Pick<Walk, "run" | "until">): Promise<void> {
  const others = `[...document.querySelectorAll('[role=tablist][aria-label=Tabs] [role=tab][aria-selected=false]')]`;
  for (let left = await run<number>(`${others}.length`); left > 0; left--) {
    await run(`${others}[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })) || true`);
    await until(`${others}.length < ${String(left)}`, "a restored tab closed", 5_000);
  }
}

/** The lab's connection (added when this browser has none), then its Monitor. */
async function openMonitor(walk: Walk): Promise<void> {
  const { page, origin, run, until } = walk;
  await page.navigate(`${origin}/`);
  await until(`__mc.button("NATS")`, "the tool list");
  await run(`__mc.click(__mc.button("NATS"))`);
  await until(`__mc.has("No NATS connections added") || __mc.item("lab")`, "the NATS connection list");
  if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
    await run(`__mc.click(__mc.button("Add connection"))`);
    await until(`__mc.field("Name")`, "the profile sheet");
    await run(`__mc.type(__mc.field("Name"), "lab")`);
    await run(`__mc.click(__mc.button("Save"))`);
    await until(`__mc.item("lab")`, "the saved profile");
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await until(`__mc.item("Monitor")`, "the resource tree", 4_000);
      break;
    } catch {
      await run(`__mc.dblclick(__mc.item("lab"))`);
    }
  }
  await until(`__mc.item("Monitor")`, "Monitor in the tree");
  await run(`__mc.dblclick(__mc.item("Monitor"))`);
  await closeOtherAppTabs({ run, until });
  await until(row("ORDERS"), "the Monitor's rows", 20_000);
}

async function pickInterval({ run, until }: Pick<Walk, "run" | "until">, every: string): Promise<void> {
  const item = `[...document.querySelectorAll("[role=menuitemradio]")].find((m) => ${TEXT}(m) === ${q(every)})`;
  await run(`__mc.click([...document.querySelectorAll("button")].find((b) => /^Every \\d/.test(${TEXT}(b)) && ${visible}(b)))`);
  await until(item, "the intervals");
  await run(`__mc.click(${item})`);
}

/** The Monitor refreshing every 5 s, the shortest. */
async function everyFiveSeconds(walk: Pick<Walk, "run" | "until">): Promise<void> {
  await pickInterval(walk, "Every 5 s");
  await walk.until(`__mc.has("Live · every 5 s")`, "the 5 s interval", 20_000);
}

/** Runs a walk with a NATS client and streams of its own, which are deleted whatever happens. */
async function withScratch(ctx: BrowserContext, walk: (nats: NatsWire, name: string, create: (stream: string, config: Record<string, unknown>) => Promise<void>) => Promise<void>): Promise<void> {
  const nats = await natsWire(ctx.lab!.nats as { url: string; user: string; password: string });
  const name = `MC_MON_${Date.now().toString(36).toUpperCase()}`;
  const made: string[] = [];
  try {
    await walk(nats, name, async (stream, config) => {
      await nats.request(`$JS.API.STREAM.CREATE.${stream}`, { name: stream, ...config });
      made.push(stream);
    });
  } finally {
    // Leaving the app ends this page's watches, so they do not poll under later walks.
    await ctx.page.navigate("about:blank");
    for (const stream of made) await nats.request(`$JS.API.STREAM.DELETE.${stream}`).catch(() => {});
    nats.close();
  }
}

const consumer = (nats: NatsWire, stream: string, name: string, config: Record<string, unknown>) =>
  nats.request(`$JS.API.CONSUMER.CREATE.${stream}.${name}`, { stream_name: stream, config: { durable_name: name, ack_policy: "explicit", ...config } });

const publish = async (nats: NatsWire, subject: string, n: number) => {
  for (let i = 0; i < n; i++) await nats.request(subject, { n: i });
};

/** The consumer takes `n` messages once and gives up on them (max_deliver 1): the next pull after
 * the ack wait is when the server sends the max-deliveries advisories (TSK-188). */
async function giveUp(nats: NatsWire, stream: string, name: string, n: number): Promise<void> {
  await consumer(nats, stream, name, { max_deliver: 1, ack_wait: 1e9 });
  nats.pull(stream, name, n);
  await sleep(1_500);
  nats.pull(stream, name, n);
  await sleep(500);
}

/** A stream with three dead letters of `charger`, kept in a capture stream of its own; the second
 * message is deleted afterwards. */
async function deadLetters(nats: NatsWire, name: string, create: (stream: string, config: Record<string, unknown>) => Promise<void>): Promise<string> {
  const subject = `${name.toLowerCase()}.charge`;
  await create(`${name}_DLQ`, { subjects: [`$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.${name}.>`, `$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.${name}.>`] });
  await create(name, { subjects: [`${name.toLowerCase()}.>`], allow_direct: true });
  await publish(nats, subject, 3);
  await giveUp(nats, name, "charger", 3);
  await nats.request(`$JS.API.STREAM.MSG.DELETE.${name}`, { seq: 2 });
  return subject;
}

/** From the Monitor: the stream expanded, its consumer opened, on the Dead letters view. With
 * `keepMonitor` it opens in an app tab of its own, so the walk can go back to the Monitor; a plain
 * click takes the Monitor's tab there and ends its watch. */
async function openDeadLetters({ run, until }: Pick<Walk, "run" | "until">, stream: string, name: string, keepMonitor = false): Promise<void> {
  await until(row(stream), `${stream} in the Monitor`, 20_000);
  await run(`__mc.click(${button(`Show the consumers of ${stream}`)})`);
  await until(button(name), `the consumer ${name}`, 20_000);
  await run(`${button(name)}.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: ${String(keepMonitor)}, shiftKey: ${String(keepMonitor)} }))`);
  await until(view("Dead letters"), "the consumer's views");
  await run(`__mc.click(${view("Dead letters")})`);
}

/** A stream at 96 % of its 100 messages with a consumer holding all 10 of its max ack pending. */
async function nearItsLimits(nats: NatsWire, name: string, create: (stream: string, config: Record<string, unknown>) => Promise<void>): Promise<void> {
  await create(name, { subjects: [`${name.toLowerCase()}.>`], max_msgs: 100 });
  await publish(nats, `${name.toLowerCase()}.a`, 96);
  await consumer(nats, name, "stuck", { max_ack_pending: 10, ack_wait: 3600e9 });
  nats.pull(name, "stuck", 10);
  await sleep(500);
}

async function hover({ page, run }: Pick<Walk, "page" | "run">, element: string): Promise<void> {
  const [x, y] = await run<[number, number]>(`((r) => [r.x + r.width / 2, r.y + r.height / 2])(${element}.getBoundingClientRect())`);
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
}

/** A NATS server of the walk's own (the lab's image), to stop and start: other walks use the lab's. */
async function ownServer() {
  const name = `mc-monitor-stops-${Date.now().toString(36)}`;
  const image = /^\s*image: (nats:\S+)$/m.exec(readFileSync(new URL("../lab/compose.yaml", import.meta.url), "utf8"))![1]!;
  // A port picked now, not by Docker: one it picks changes when the container starts again.
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
  const docker = (...args: string[]) => execFileSync("docker", args, { stdio: ["ignore", "ignore", "pipe"] });
  docker("run", "-d", "--name", name, "-p", `127.0.0.1:${String(port)}:4222`, image, "-js", "-sd", "/data");
  return {
    url: `nats://127.0.0.1:${String(port)}`,
    async seed() {
      for (let attempt = 1; ; attempt++) {
        try {
          const nats = await natsWire({ url: this.url, user: "", password: "" });
          await nats.request("$JS.API.STREAM.CREATE.KEPT", { name: "KEPT", subjects: ["kept.>"] });
          await publish(nats, "kept.a", 12);
          nats.close();
          return;
        } catch (e) {
          if (attempt === 20) throw e;
          await sleep(500);
        }
      }
    },
    stop: () => docker("stop", "-t", "2", name),
    start: () => docker("start", name),
    remove: () => docker("rm", "-f", name),
  };
}

/** The Monitor on screen says what it knows while its server is stopped, and is live again by itself after. */
async function serverStops(walk: Walk, server: Awaited<ReturnType<typeof ownServer>>): Promise<void> {
  const { page, origin, run, until, shot } = walk;
  await page.navigate(`${origin}/`);
  await until(`__mc.button("NATS")`, "the tool list");
  await run(`__mc.click(__mc.button("NATS"))`);
  await until(`__mc.button("Add connection")`, "the NATS connection list");
  await run(`__mc.click(__mc.button("Add connection"))`);
  await until(`__mc.field("Name") && __mc.field("Servers")`, "the profile sheet");
  await run(`__mc.type(__mc.field("Name"), "stops")`);
  await run(`__mc.type(__mc.field("Servers"), ${q(server.url)})`);
  await run(`__mc.click(__mc.button("Save"))`);
  await until(`__mc.item("stops")`, "the saved profile");
  // Under "stops", the last connection of the tree: "lab" of earlier walks may be open above it.
  const node = (label: string) => `[...document.querySelectorAll("[role=treeitem]")].slice([...document.querySelectorAll("[role=treeitem]")].indexOf(__mc.item("stops"))).find((n) => ${TEXT}(n).startsWith(${q(label)}))`;
  await run(`__mc.dblclick(__mc.item("stops"))`);
  await until(node("Monitor"), "the resource tree");
  // Other tabs' Monitors stay in the page, hidden.
  const totals = `[...document.querySelectorAll('[role=group][aria-label="Totals"]')].find(${visible})`;
  const twelve = `${totals} && ${TEXT}(${totals}).startsWith("Messages12")`;
  const live = `__mc.has("Live · every 5 s") && ${row("KEPT")} && ${twelve}`;
  const notLive = async (when: string) => {
    if (await run<boolean>(`__mc.has("Live ·")`)) throw new Error(`the Monitor says Live ${when}`);
  };

  // What the sidebar and the status bar say of the connection (DOC-28 OQ 34), every state either of
  // them showed since `watchState`, so a moment of "connected" in the outage is seen.
  const states = `[__mc.item("stops"), document.querySelector('[aria-label="Status"]')].map((el) => /reconnecting|disconnected|connected|connecting|failed/.exec(el?.textContent ?? "")?.[0] ?? "nothing")`;
  const says = (state: string) => `${states}.every((s) => s === ${q(state)})`;
  const watchState = () => run(`(clearInterval(window.__watching), (window.__states = new Set()), (window.__watching = setInterval(() => ${states}.forEach((s) => window.__states.add(s)), 50)), true)`);
  const onlyReconnecting = async (when: string) => {
    const seen = await run<string[]>(`[...window.__states]`);
    if (seen.join() !== "reconnecting") throw new Error(`the sidebar and the status bar said ${seen.join(", ")} ${when}`);
    if (await run<boolean>(`Boolean(${node("Monitor")})`)) throw new Error(`the connection's tree is open ${when}`);
  };
  const connectedAgain = () => until(`${says("connected")} && ${node("Monitor")}`, "connected and the tree again, by itself", 40_000);

  // Open when the server stops: the numbers stay, marked as old.
  await run(`__mc.dblclick(${node("Monitor")})`);
  await until(row("KEPT"), "the stream's row", 20_000);
  await everyFiveSeconds(walk);
  await run(`document.querySelector("[role=menu]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) ?? true`);
  await until(live, "the live Monitor", 20_000);
  await until(says("connected"), "connected in the sidebar and the status bar");
  server.stop();
  const old = `__mc.has("Not current") && __mc.has("These numbers are from") && __mc.has("The last tick failed") && ${row("KEPT")} && ${twelve}`;
  // At the drop itself, not when the next tick fails (up to two intervals later).
  await until(old, "the old numbers, said to be old", 3_000);
  await until(says("reconnecting"), "reconnecting in the sidebar and the status bar", 3_000);
  // Through the next ticks and the client's own reconnect attempts.
  await watchState();
  await sleep(12_000);
  await onlyReconnecting("while its server is stopped");
  await until(old, "the old numbers two ticks later", 100);
  await notLive("while its server is stopped");
  await shot("the server stopped under the Monitor");
  server.start();
  await until(live, "Live and the numbers again", 40_000);
  await connectedAgain();

  // Opened after the stop: the error, no numbers. The tree is closed for the outage, so the tab is
  // reloaded: a new Monitor that has read nothing yet.
  server.stop();
  await until(says("reconnecting"), "reconnecting in the sidebar and the status bar", 3_000);
  await run(`${appTab("Monitor")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))`);
  await watchState();
  const reload = `[...document.querySelectorAll("[role=menuitem]")].find((m) => ${TEXT}(m).startsWith("Reload"))`;
  await until(reload, "the tab's menu");
  await run(`__mc.click(${reload})`);
  await until(`__mc.has("Unable to read the server") && ${button("Retry")}`, "the error with Retry", 20_000);
  await notLive("after it was opened on a stopped server");
  if (await run<boolean>(`Boolean(${totals}) || __mc.has("0 streams")`)) throw new Error("zeros where nothing was read");
  await shot("opened after the server stopped");
  // At the reconnect, not when the interval is over.
  await pickInterval(walk, "Every 1 min");
  await sleep(1_000);
  await onlyReconnecting("in the second outage");
  server.start();
  await until(`__mc.has("Live ·") && ${row("KEPT")}`, "Live and the numbers by themselves", 25_000);
  await connectedAgain();
  await shot("the server is back");
  await run(`(clearInterval(window.__watching), true)`);
  // Later walks find no tab of this server.
  await run(`document.querySelector('[role=tablist][aria-label=Tabs] [role=tab][aria-selected=true]').dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })) || true`);
}

export const monitorItems: Item[] = [
  {
    id: "monitor-list",
    text: "(DOC-28 §6) The Monitor of the lab's NATS lists every stream and its consumers; KV and Object Store backing streams appear only with the switch.",
    lab: true,
    checks: [
      vitest("test/nats-monitor.test.tsx", "pinned first, then the worst of the stream and its consumers"),
      vitest("test/nats-monitor.test.tsx", "shows the rows by status"),
      browser("the lab's streams and consumers; the backing streams with the switch", async (ctx) => {
        const { run, until, shot, page } = ctx;
        await openMonitor(ctx);
        for (const stream of ["ORDERS", "JOBS", "PAYMENTS", "PAYMENTS_DLQ"]) await until(row(stream), `${stream} in the Monitor`);
        if (await run<boolean>(`Boolean(${row("KV_config")} || ${row("OBJ_files")})`)) throw new Error("a backing stream shows without the switch");
        await run(`__mc.click(${button("Show the consumers of ORDERS")})`);
        await until(row("billing"), "ORDERS' consumer billing", 20_000);
        await shot("streams with a stream's consumers");
        const restore = await sortAndResize(ctx, "Streams and consumers", "Stream");
        await shot("sorted by stream, a column resized");
        await restore();
        await run(`__mc.click(${control("Show KV and Object Store streams")})`);
        await until(`${row("KV_config")} && ${row("OBJ_files")}`, "the backing streams");
        await shot("with the KV and Object Store streams");
        await page.navigate("about:blank");
      }),
    ],
  },
  {
    id: "monitor-rates",
    text: "(DOC-28 §6) Publishing raises a stream's inflow and sparkline within two ticks; a purge or a recreated stream does not show a negative rate. (The walk uses a stream of its own: other walks count ORDERS' messages.)",
    lab: true,
    checks: [
      cargo("inflow_is_the_rise_of_last_seq"),
      cargo("a_recreated_stream_restarts_its_history"),
      cargo("a_consumer_restarts_when_a_counter_falls"),
      cargo("the_next_one_is_a_delta_of_changed_fields"),
      cargo("a_growing_backlog_and_its_drain_time"),
      browser("inflow rises with publishing; none negative after a purge and a recreation", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          const config = { subjects: [`${name.toLowerCase()}.>`] };
          await create(name, config);
          await openMonitor(ctx);
          await everyFiveSeconds(ctx);
          await until(row(name), "the walk's stream", 20_000);
          const negative = async () => {
            const shown = await run<string>(cell(name, INFLOW));
            if (/[-−]\s*\d/.test(shown)) throw new Error(`a negative inflow: ${shown}`);
          };
          // Two ticks of 5 s, and a little for the update to arrive.
          const rising = `/[1-9]/.test(${cell(name, INFLOW)}) && Boolean(${row(name)}.querySelector("td:nth-child(" + ${INFLOW} + ") svg"))`;
          let stop = false;
          const feed = (async () => {
            while (!stop) {
              await publish(nats, `${name.toLowerCase()}.a`, 5);
              await sleep(500);
            }
          })();
          try {
            await until(rising, "the inflow and its sparkline", 12_000);
          } finally {
            stop = true;
            await feed;
          }
          await shot("inflow rising");
          await nats.request(`$JS.API.STREAM.PURGE.${name}`);
          await until(`${cell(name, 3)} === "0"`, "the purged stream", 15_000);
          await negative();
          await nats.request(`$JS.API.STREAM.DELETE.${name}`);
          await nats.request(`$JS.API.STREAM.CREATE.${name}`, { name, ...config });
          await publish(nats, `${name.toLowerCase()}.a`, 3);
          await until(`${cell(name, 3)} === "3"`, "the recreated stream", 15_000);
          await negative();
          await shot("after a purge and a recreation");
        });
      }),
    ],
  },
  {
    id: "monitor-ack-saturated",
    text: "(DOC-28 §6) A consumer with max ack pending 10 and no acks turns critical with \"Ack pending saturated\", and its tooltip shows 10 / 10.",
    lab: true,
    checks: [
      cargo("ack_pending_saturated"),
      vitest("test/nats-monitor.test.tsx", "a finding in words"),
      browser("a consumer holding 10 of 10 is critical, its tooltip names the numbers", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          await nearItsLimits(nats, name, create);
          await openMonitor(ctx);
          await until(row(name), "the walk's stream", 20_000);
          await run(`__mc.click(${button(`Show the consumers of ${name}`)})`);
          await until(`${cell("stuck", STATUS)}.startsWith("Critical")`, "the consumer critical", 20_000);
          await hover(ctx, `${row("stuck")}.querySelector("td [tabindex='0']")`);
          await until(`__mc.has("Ack pending saturated") && __mc.has("10 of 10 ack pending")`, "the tooltip's numbers");
          await shot("ack pending saturated, the tooltip");
        });
      }),
    ],
  },
  {
    id: "monitor-thresholds",
    text: "(DOC-28 §6) A stream at 96% of max messages is critical (at 85% with discard new, warning); with its thresholds changed in the Health rules sheet it is OK, and the change is still there after a reload and for another user of the shared profile.",
    lab: true,
    checks: [
      cargo("near_a_limit"),
      cargo("thresholds_on_a_shared_profile_are_the_same_for_everyone_who_uses_it"),
      lab("the_monitor_shows_health_rates_thresholds_and_dead_letters"),
      vitest("test/nats-monitor-rules-events.test.tsx", "shows the stream's values as changed"),
      vitest("test/nats-monitor-rules-events.test.tsx", "who may change them"),
      browser("96 % is critical; the stream's own thresholds make it OK, also after a reload", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          const status = (level: string) => `${cell(name, STATUS)}.startsWith(${q(level)})`;
          const field = (label: string) => `[...document.querySelectorAll("[role=dialog] input")].find((i) => i.getAttribute("aria-label") === ${q(label)})`;
          await nearItsLimits(nats, name, create);
          await openMonitor(ctx);
          await until(status("Critical"), "the stream critical at 96 %", 20_000);
          await run(`__mc.click(${button(`Health rules of ${name}`)})`);
          await until(field("Near a limit · Critical at"), "the Health rules sheet");
          await run(`__mc.type(${field("Near a limit · Critical at")}, "99")`);
          await run(`__mc.type(${field("Near a limit · Warning at")}, "97")`);
          await run(`${field("Near a limit · Warning at")}.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))`);
          await shot("health rules changed for one stream");
          await run(`__mc.click(${button("Save")})`);
          await until(`!document.querySelector("[role=dialog]") && ${status("OK")}`, "OK under the stream's thresholds", 20_000);
          await shot("OK under its own thresholds");
          await openMonitor(ctx);
          await until(row(name), "the walk's stream after a reload", 20_000);
          await until(status("OK"), "still OK after a reload", 20_000);
        });
      }),
    ],
  },
  {
    id: "monitor-polling",
    text: "(DOC-28 §6) The interval changes the poll rhythm; a hidden tab stops polling (no STREAM.LIST on the server while hidden); closing the last Monitor stops the poller.",
    lab: true,
    checks: [
      vitest("test/nats-monitor.test.tsx", "expanding a stream, the interval and a hidden tab"),
      vitest("test/nats-monitor.test.tsx", "a hidden tab pauses its watch on the server"),
      browser("STREAM.LIST on the NATS server: every 5 s, none while the tab is hidden or closed", async (ctx) => {
        await withScratch(ctx, async (nats) => {
          const { run, until, page } = ctx;
          // Earlier walks leave no watch behind, and the tree has loaded before counting starts.
          await openMonitor(ctx);
          await everyFiveSeconds(ctx);
          const asked = nats.count("$JS.API.STREAM.LIST");
          const during = async (ms: number) => {
            const before = asked();
            await sleep(ms);
            return asked() - before;
          };
          // At least `n` within `ms`: the same check as counting the whole window, but it ends as soon
          // as they came (TSK-250). The windows that must stay empty are waited in full.
          const atLeast = async (n: number, ms: number) => {
            const before = asked();
            const end = Date.now() + ms;
            while (asked() - before < n && Date.now() < end) await sleep(100);
            return asked() - before;
          };
          const shown = await atLeast(2, 12_000);
          if (shown < 2) throw new Error(`every 5 s: ${String(shown)} STREAM.LIST in 12 s`);
          await run(`__mc.open("Server")`);
          await until(`__mc.has("JetStream on")`, "the Server tab over the Monitor");
          await sleep(6_000);
          const hidden = await during(12_000);
          if (hidden !== 0) throw new Error(`hidden: ${String(hidden)} STREAM.LIST in 12 s`);
          await run(`__mc.click(${appTab("Monitor")})`);
          if ((await atLeast(1, 8_000)) < 1) throw new Error("shown again: no STREAM.LIST in 8 s");
          await page.navigate("about:blank");
          await sleep(6_000);
          const closed = await during(12_000);
          if (closed !== 0) throw new Error(`closed: ${String(closed)} STREAM.LIST in 12 s`);
        });
      }),
    ],
  },
  {
    id: "monitor-limits",
    text: "(DOC-28 §6) 2,000 streams: the screen says what was left out beyond the limit; no frame over the budget. (Shown with small limits, not 2,000 real streams.)",
    checks: [
      cargo("the_nats_monitor_section_has_bounded_limits"),
      cargo("rows_beyond_the_limits_are_left_out"),
      cargo("lines_are_packed_under_the_chunk_size"),
      vitest("test/nats-monitor.test.tsx", "the footer says what was left out beyond the limits"),
    ],
  },
  {
    id: "monitor-states",
    text: "(DOC-28 §3.5, §3.6, mockup frames st-loading, st-empty, ev-list, ev-noperm, hr-sheet; TSK-286) Before its first snapshot the Monitor draws skeleton tiles and rows and no number; with no streams it shows an empty state with New stream; the Events filters read Kind, Stream, Consumer before their value; a refused advisory subscription has a labelled Copy the subject; a Health rules unit stands inside its field; a dead letter's Schema tab shows its schema.",
    lab: true,
    checks: [
      vitest("test/nats-monitor.test.tsx", "before the first snapshot"),
      vitest("test/nats-monitor.test.tsx", "no streams: an empty state"),
      vitest("test/nats-monitor-rules-events.test.tsx", "each filter names what it filters"),
      vitest("test/nats-monitor-rules-events.test.tsx", "an account that may not subscribe to advisories says so"),
      vitest("test/nats-monitor-rules-events.test.tsx", "a unit stands inside its field"),
      vitest("test/nats-dead-letters.test.tsx", "the Schema tab of a message"),
      browser("the Events filters, a Health rules unit and the Stream page's one line, on the lab's NATS", async (ctx) => {
        const { run, until, shot } = ctx;
        const filter = (name: string) => `[...document.querySelectorAll("[role=combobox]")].some((c) => ${TEXT}(c).startsWith(${q(name)}) && ${TEXT}(c).includes("All "))`;
        await openMonitor(ctx);
        await run(`__mc.click(${view("Events")})`);
        await until(filter("Consumer"), "the Events filters");
        await shot("events: filters name what they filter");
        for (const name of ["Kind", "Stream", "Consumer"]) if (!(await run<boolean>(filter(name)))) throw new Error(`the ${name} filter does not start with its name`);
        await run(`__mc.click(${view("Streams")})`);
        await run(`__mc.click(${button("Health rules of ORDERS")})`);
        await until(`__mc.has("Health rules · ORDERS")`, "the Health rules sheet");
        await shot("health rules: the unit inside its field");
        const unit = `((i) => i && i.closest("[data-slot=number-input]").parentElement.textContent)(document.querySelector('[role=dialog] input[aria-label="Near a limit · Warning at"]'))`;
        if (!String(await run<string>(unit)).includes("%")) throw new Error("the % is not inside the field's box");
        await run(`__mc.click(${button("Cancel")})`);
        await run(`__mc.open("ORDERS")`);
        await until(`__mc.has("Messages") && __mc.has("Consumers")`, "the stream page");
        await shot("the stream page: one line under its views");
      }),
    ],
  },
  {
    id: "monitor-i18n",
    text: "(DOC-28 §6) Every string of the Monitor, Health rules, Events and Dead letters in English and Vietnamese (the pseudo-language tests); the walks above run in English.",
    lab: true,
    checks: [
      vitest("test/nats-monitor.test.tsx", "the Monitor in other languages"),
      vitest("test/nats-monitor-rules-events.test.tsx", "in other languages"),
      vitest("test/nats-dead-letters.test.tsx", "in other languages"),
      browser(
        "the Monitor in Vietnamese",
        async ({ page, origin, run, until, shot }) => {
          await page.navigate(`${origin}/`);
          await until(`document.documentElement.lang === "vi" && __mc.button("NATS")`, "the page in Vietnamese");
          await run(`__mc.click(__mc.button("NATS"))`);
          await until(`__mc.has("Chưa thêm kết nối NATS nào") || __mc.item("lab")`, "the NATS connection list");
          if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
            await run(`__mc.click(__mc.button("Thêm kết nối"))`);
            await until(`__mc.field("Name")`, "the profile sheet");
            await run(`__mc.type(__mc.field("Name"), "lab")`);
            await run(`__mc.click(__mc.button("Save"))`);
            await until(`__mc.item("lab")`, "the saved profile");
          }
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              await until(`__mc.item("Giám sát")`, "the resource tree", 4_000);
              break;
            } catch {
              await run(`__mc.dblclick(__mc.item("lab"))`);
            }
          }
          await run(`__mc.dblclick(__mc.item("Giám sát"))`);
          await until(`${row("ORDERS")} && __mc.has("Chỉ hiện vấn đề")`, "the Monitor in Vietnamese", 20_000);
          await shot("Monitor, vi");
          await page.navigate("about:blank");
        },
        { locale: "vi" },
      ),
    ],
  },
  {
    id: "monitor-server-stops",
    text: "(DOC-28 §3.2, OQ 34; TSK-287, TSK-288) When the NATS server stops, the sidebar and the status bar say reconnecting until it is back, never connected, and the Monitor does not say Live: it keeps the last numbers and says how old they are; loaded after the stop it shows the error, never zeros; all recover by themselves.",
    lab: true,
    checks: [
      vitest("test/nats-monitor.test.tsx", "while ticks fail"),
      vitest("test/shell.test.tsx", "while the tool reconnects"),
      browser("a NATS server of its own, stopped and started under an open Monitor and before one opens", async (ctx) => {
        const server = await ownServer();
        try {
          await server.seed();
          await serverStops(ctx, server);
        } finally {
          server.remove();
          await ctx.page.navigate("about:blank");
        }
      }),
    ],
  },
  {
    id: "dead-letters-advisories",
    text: "(DOC-28 §6) A consumer that fails messages produces max-deliveries advisories, shown in Events and in its Dead letters view, with the message readable and decoded. (The failing consumer is the walk's own; the seeded charger gave up before any Monitor was open. The consumer is opened by a plain click, which ends the Monitor's watch: the server keeps its dead-letter advisories for 10 minutes, DOC-28 OQ 29.)",
    lab: true,
    checks: [
      cargo("advisories_become_events"),
      cargo("an_ended_pollers_dead_letters_are_kept_for_a_while"),
      vitest("test/nats-monitor-rules-events.test.tsx", "each kind in words"),
      vitest("test/nats-dead-letters.test.tsx", "lists the dead letters"),
      browser("a consumer gives up while the Monitor is open: Events, then its Dead letters with the message", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          await create(name, { subjects: [`${name.toLowerCase()}.>`], allow_direct: true });
          await openMonitor(ctx);
          await until(row(name), "the walk's stream", 20_000);
          await publish(nats, `${name.toLowerCase()}.charge`, 2);
          await giveUp(nats, name, "charger", 2);
          await run(`__mc.click(${view("Events")})`);
          await until(`__mc.has("Max deliveries") && __mc.has(${q(name)})`, "the advisories in Events", 20_000);
          await shot("max deliveries advisories in Events");
          await run(`__mc.click(${view("Streams")})`);
          await openDeadLetters(ctx, name, "charger");
          await until(`__mc.has("Only advisories seen in the last hour") && ${button("1")}`, "the dead letters from the advisories", 20_000);
          await run(`__mc.click(${button("1")})`);
          await until(`__mc.has(${q(`seq 1 · ${name.toLowerCase()}.charge`)}) && __mc.has("json")`, "the message, decoded");
          await shot("a dead letter's message from the advisories");
        });
      }),
    ],
  },
  {
    id: "dead-letters-capture",
    text: "(DOC-28 §6, OQ 28) \"Create a dead-letter stream\" creates it for the subjects the person chose (prefilled for this stream, named after them); after a server restart of Mightyconsole the Dead letters view still lists the earlier dead letters from it. A subject another stream already takes is refused with that stream named. (A view with no Monitor open holds no advisories, as after a restart.)",
    lab: true,
    checks: [
      lab("a_dead_letter_stream_for_one_consumer_is_found_and_a_wider_one_overlaps"),
      vitest("test/nats-dead-letters.test.tsx", "Create a dead-letter stream"),
      vitest("test/nats-dead-letters.test.tsx", "a dead-letter stream's subjects"),
      vitest("test/nats-dead-letters.test.tsx", "never claims the last hour"),
      vitest("test/nats-dead-letters.test.tsx", "the advisory's time has its date"),
      browser("dead letters listed from a capture stream; the Create dialog and NATS's overlap error", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          await deadLetters(nats, name, create);
          await create(`${name}_NEW`, { subjects: [`${name.toLowerCase()}new.>`] });
          await publish(nats, `${name.toLowerCase()}new.a`, 1);
          await consumer(nats, `${name}_NEW`, "idle", {});
          await openMonitor(ctx);
          await openDeadLetters(ctx, name, "charger", true);
          await until(`__mc.has(${q(`dead-letter stream ${name}_DLQ`)}) && ${button("3")}`, "the list from the capture stream", 20_000);
          await shot("dead letters from a capture stream");
          await run(`__mc.click(${appTab("Monitor")})`);
          await openDeadLetters(ctx, `${name}_NEW`, "idle");
          await until(button("Create a dead-letter stream…"), "a consumer with no capture stream", 20_000);
          await run(`__mc.click(${button("Create a dead-letter stream…")})`);
          await until(button("Create stream"), "the dialog");
          await shot("create a dead-letter stream");
          // A line another capture stream already takes: NATS's 10065, with that stream named.
          const third = `document.querySelector('input[aria-label="Subject 3"]')`;
          await run(`__mc.click(${button("Add a subject")})`);
          await until(third, "a third subject line");
          await run(`__mc.type(${third}, ${q(`$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.${name}.charger`)})`);
          await run(`__mc.click(${button("Create stream")})`);
          await until(`__mc.has(${q(`${name}_DLQ already takes some of these advisories`)})`, "NATS's overlap, naming the stream (DOC-28 OQ 28)");
          await shot("create refused next to another capture stream");
          // This stream's subjects alone: created, and the view reads from it.
          try {
            await run(`__mc.click(${button("Remove subject 3")})`);
            await run(`__mc.click(${button("Create stream")})`);
            await until(`__mc.has(${q(`No dead letters in ${name}_NEW_DLQ`)})`, "the new dead-letter stream, named after its stream", 20_000);
            await shot("created for this stream");
          } finally {
            await nats.request(`$JS.API.STREAM.DELETE.${name}_NEW_DLQ`).catch(() => {});
          }
        });
      }),
    ],
  },
  {
    id: "dead-letters-redeliver",
    text: "(DOC-28 §6) Deliver again to the original subject: the consumer receives the copies with Mightyconsole-Redelivered-From; the audit log has one Write entry with the sequences, and no payload. With \"delete the original\", the originals are gone after the confirmation.",
    lab: true,
    checks: [
      lab("dead_letters_are_listed_delivered_again_and_their_originals_deleted"),
      cargo("a_copy_drops_every_server_header_and_says_where_it_came_from"),
      cargo("too_many_sequences_leave_only_their_count"),
      vitest("test/nats-dead-letters.test.tsx", "Deliver again: the warning"),
      browser("deliver again and delete the original after the confirmation", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          await deadLetters(nats, name, create);
          await openMonitor(ctx);
          await openDeadLetters(ctx, name, "charger");
          await until(control("Select sequence 1"), "the dead letters", 20_000);
          await run(`__mc.click(${control("Select sequence 1")})`);
          await until(`${button("Deliver again…")} && !${button("Deliver again…")}.disabled`, "Deliver again");
          await run(`__mc.click(${button("Deliver again…")})`);
          await until(control("Delete the originals after delivery"), "the dialog");
          await run(`__mc.click(${control("Delete the originals after delivery")})`);
          await until(button("Deliver and delete…"), "delete after");
          await shot("deliver again and delete the original");
          await run(`__mc.click(${button("Deliver and delete…")})`);
          await confirmDestroy({ run, until }, "deleting the original");
          await until(`__mc.has("delivered as 4")`, "the result");
          await shot("delivered again");
          const copy = (await nats.request(`$JS.API.STREAM.MSG.GET.${name}`, { seq: 4 })) as { message: { hdrs?: string } };
          const headers = Buffer.from(copy.message.hdrs ?? "", "base64").toString();
          if (!headers.includes(`Mightyconsole-Redelivered-From: ${name}/1`)) throw new Error(`the copy's headers: ${headers}`);
          await nats.request(`$JS.API.STREAM.MSG.GET.${name}`, { seq: 1 }).then(
            () => {
              throw new Error("the original is still in the stream");
            },
            () => {},
          );
        });
      }),
    ],
  },
  {
    id: "dead-letters-many",
    text: "(DOC-28 §3.8, OQ 30) Select all above 100 dead letters, then Deliver again: it is on, the dialog sends the copies in calls of at most 100 and shows one result list; \"Delete the originals\" is off with its reason. Every off state of Deliver again says why.",
    lab: true,
    checks: [
      vitest("test/nats-dead-letters.test.tsx", "Select all above 100"),
      vitest("test/nats-dead-letters.test.tsx", "every off state of Deliver again"),
      browser("120 dead letters: Select all, Deliver again in two calls, one result list", async (ctx) => {
        await withScratch(ctx, async (nats, name, create) => {
          const { run, until, shot } = ctx;
          const subject = `${name.toLowerCase()}.charge`;
          await create(`${name}_DLQ`, { subjects: [`$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.${name}.>`, `$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.${name}.>`] });
          await create(name, { subjects: [`${name.toLowerCase()}.>`], allow_direct: true });
          await publish(nats, subject, 120);
          await giveUp(nats, name, "charger", 120);
          await openMonitor(ctx);
          await openDeadLetters(ctx, name, "charger");
          await until(`__mc.has(${q(`dead-letter stream ${name}_DLQ`)}) && ${control("Select every dead letter")}`, "the 120 dead letters", 30_000);
          const off = `${button("Deliver again…")}.disabled`;
          await until(off, "Deliver again off while nothing is selected");
          await until(`${button("Deliver again…")}.title.startsWith("Select")`, "the reason, nothing selected");
          await run(`__mc.click(${control("Select every dead letter")})`);
          await until(`__mc.has("120 selected")`, "Select all");
          await until(`!${off}`, "Deliver again on above 100 rows");
          await run(`__mc.click(${button("Deliver again…")})`);
          await until(button("Deliver 120 messages"), "the dialog");
          await until(`__mc.has("Off above 100")`, "the reason that Delete the originals is off");
          await shot("deliver 120 messages again");
          await run(`__mc.click(${button("Deliver 120 messages")})`);
          await until(`__mc.has("Delivered 120 of 120 messages again")`, "one result list", 60_000);
          await shot("delivered 120 messages in two calls");
          const info = (await nats.request(`$JS.API.STREAM.INFO.${name}`)) as { state: { messages: number } };
          if (info.state.messages !== 240) throw new Error(`the stream holds ${String(info.state.messages)} messages, not 240`);
        });
      }),
    ],
  },
  {
    id: "dead-letters-no-destroy",
    text: "(DOC-28 §6) A person without nats.destroy sees \"delete the original\" off with the reason.",
    checks: [vitest("test/nats-dead-letters.test.tsx", "without nats.destroy")],
  },
  {
    id: "dead-letters-gone",
    text: "(DOC-28 §6) A message already removed from the stream is shown as no longer in the stream and is skipped.",
    lab: true,
    // The lab test of dead-letters-redeliver covers "skipped"; the UI never sends a removed one.
    checks: [
      browser("the lab's PAYMENTS: the deleted message is no longer in the stream", async (ctx) => {
        const { run, until, shot, page } = ctx;
        await openMonitor(ctx);
        await openDeadLetters(ctx, "PAYMENTS", "charger");
        await until(`__mc.has("no longer in the stream") && ${button("2")}`, "the removed message", 20_000);
        await run(`__mc.click(${button("2")})`);
        await until(`__mc.has("No longer in the stream. It can only be dismissed.")`, "the dismiss-only hint");
        await shot("a message no longer in the stream");
        await page.navigate("about:blank");
      }),
    ],
  },
];
