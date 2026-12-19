// TSK-86, Kafka and Schema Registry (Mightyconsole spec section 18, against the lab). Each batch wires
// the checks of its items (cargo tests with the lab-tests feature, UI tests, a browser walk with
// screenshots: see foundation.mts); the server half of batch 1 wires spike and connect with tests/kafka_lab.rs, its UI half topics.
// Before the task closes: `pnpm --filter @byterygon/mightyconsole acceptance kafka --lab-up --strict`.
import { browser, cargo, type Checklist, confirmDestroy, vitest } from "../checklist.mts";
import { pasteInEditor } from "../editors.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

/** The visible button whose text is `label` (a hidden tool's pane may have one of the same name). */
const visible = (label: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => b.checkVisibility() && (b.textContent || "").trim() === ${JSON.stringify(label)})`;

type Step = Parameters<Parameters<typeof browser>[1]>[0];

/** The Kafka rail, the `lab` profile on the PLAINTEXT listener (saved the first time), connected. */
async function labTree({ until, run, shot }: Pick<Step, "until" | "run" | "shot">): Promise<void> {
  await until(`__mc.button("Kafka")`, "the tool rail");
  await run(`__mc.click(__mc.button("Kafka"))`);
  await until(`__mc.has("No Kafka connections added") || __mc.item("lab")`, "the Kafka connection list");
  if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
    await run(`__mc.click(${visible("Add connection")})`);
    await until(`__mc.field("Name") && __mc.has("Bootstrap servers")`, "the profile sheet");
    // The defaults are the lab's PLAINTEXT listener, 127.0.0.1:9092.
    await run(`__mc.type(__mc.field("Name"), "lab")`);
    await shot("profile sheet");
    await run(`__mc.click(__mc.button("Save"))`);
    await until(`__mc.item("lab")`, "the saved profile");
  }
  if (!(await run<boolean>(`Boolean(__mc.item("Brokers"))`))) await run(`__mc.dblclick(__mc.item("lab"))`);
  await until(`__mc.item("Brokers") && __mc.item("orders") && __mc.item("Internal")`, "the tree: brokers, the topics, the internal ones apart", 30_000);
  await shot("tree");
}

/** The lab's Schema Registry on the `lab` profile, through Kafka's Schemas tab (once). */
async function addRegistry({ until, run, shot }: Pick<Step, "until" | "run" | "shot">, creds: Step["lab"]): Promise<void> {
  const registryUrl = String((creds?.["schemaRegistry"] as { url?: string } | undefined)?.url ?? "");
  if (registryUrl === "") throw new Error("the lab's credentials name no Schema Registry");
  await run(`__mc.dblclick(__mc.item("Schemas"))`);
  await until(`${visible("Add registry…")} || ${visible("Edit registry…")}`, "the Schemas tab", 30_000);
  if (await run<boolean>(`Boolean(${visible("Add registry…")})`)) {
    await run(`__mc.click(${visible("Add registry…")})`);
    const url = `(() => { const l = [...document.querySelectorAll("label")].find((x) => (x.textContent || "").replace(/\\s+/g, " ").trim() === "URL*" && x.getClientRects().length > 0); return l && (l.control || document.getElementById(l.htmlFor)); })()`;
    await until(url, "the registry sheet");
    await run(`__mc.type(${url}, ${JSON.stringify(registryUrl)})`);
    await run(`__mc.click(${visible("Test")})`);
    await until(`__mc.has("Registry answered.")`, "the registry's answer", 30_000);
    await shot("the lab's registry, tested");
    await run(`__mc.click(${visible("Save registry")})`);
    await until(visible("Edit registry…"), "the saved registry", 30_000);
  }
}

/** A pointer press on an element, as the grid reads a click (NATS's walks do the same). */
const press = (el: string) => `((el) => { for (const [T, type] of [[PointerEvent, "pointerdown"], [MouseEvent, "mousedown"], [PointerEvent, "pointerup"], [MouseEvent, "mouseup"], [MouseEvent, "click"]]) el.dispatchEvent(new T(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true })); return true; })(${el})`;

/** A visible option of the open select or menu, by the start of its text. */
const option = (text: string) => `[...document.querySelectorAll("[role=option], [role=menuitem]")].find((o) => (o.textContent || "").replace(/\\s+/g, " ").trim().startsWith(${JSON.stringify(text)}) && o.getClientRects().length > 0)`;

/** "N records shown" in the visible view, or -1. */
const shown = `(() => { const m = /([\\d,]+) records? shown/.exec(document.body.innerText); return m ? Number(m[1].replace(/,/g, "")) : -1; })()`;

export default {
  id: "kafka",
  task: "TSK-86",
  title: "Kafka and Schema Registry",
  builtWhen: "apps/mightyconsole/server/src/tools/kafka",
  lab: ["kafka"],
  items: [
    {
      id: "spike",
      text: "The spike's result and the chosen client are recorded in 7.6 and Open question 2 is closed.",
      lab: true,
      checks: [lab("kafka_lab::every_compression_codec_fetches"), lab("kafka_lab::the_groups_are_described_by_their_coordinator")],
    },
    {
      id: "connect",
      text: "Connect over PLAINTEXT, SASL SCRAM-SHA-512 and SSL; wrong credentials give Auth.",
      lab: true,
      checks: [
        lab("kafka_lab::every_listener_connects_and_wrong_credentials_are_auth"),
        lab("kafka_lab::an_advertised_address_can_be_dialled_elsewhere"),
        lab("kafka_lab::a_stored_profile_browses_the_cluster_and_manages_topics"),
        cargo("tools::kafka::sasl::tests::scram_sha_256_follows_the_rfc"),
        cargo("tools::kafka::sasl::tests::a_server_cannot_weaken_or_stall_the_proof"),
      ],
    },
    {
      id: "topics",
      text: "Cluster and brokers; topics list, describe (partitions, watermarks, configs), create, delete with the typed name.",
      lab: true,
      checks: [
        vitest("src/tools/kafka/profile.test.ts"),
        browser("a profile on the lab's PLAINTEXT listener, its tree, the cluster, the topics; a topic created, described and deleted with its typed name", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });

          await run(`__mc.open("Brokers")`);
          await until(`__mc.has("Controller") && __mc.has("Reachable") && __mc.has("log.dirs")`, "the brokers and the first one's configs", 30_000);
          // The brokers' table is drawn, not squashed to nothing by the configs below it.
          await until(`[...document.querySelectorAll('[aria-label="Brokers"]')].some((t) => t.checkVisibility() && t.getBoundingClientRect().height > 60)`, "the brokers table on screen");
          await shot("cluster");

          await run(`__mc.open("Topics")`);
          await until(`__mc.link("orders") && __mc.has("2,000")`, "the topics with their message counts", 30_000);
          await shot("topics");

          const name = `walk-${Date.now().toString(36)}`;
          const form = `document.querySelector('form[aria-label="Create topic"]')`;
          await run(`__mc.click(${visible("Create topic")})`);
          await until(form, "the Create topic sheet");
          await run(`__mc.type(${form}.querySelectorAll("input")[0], ${JSON.stringify(name)})`);
          await run(`__mc.type(${form}.querySelectorAll("input")[1], "3")`);
          await shot("create topic");
          await run(`__mc.click(${visible("Create")})`);
          await until(`__mc.has(${JSON.stringify(`Created the topic ${name}`)}) && __mc.link(${JSON.stringify(name)})`, "the created topic in the list", 30_000);

          await run(`__mc.click(__mc.link(${JSON.stringify(name)}))`);
          await until(`__mc.has("Low watermark") && __mc.has("3 partitions")`, "the topic's partitions", 30_000);
          await shot("topic, partitions");
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.checkVisibility() && (t.textContent || "").trim() === "Configs"))`);
          await until(`__mc.has("cleanup.policy") && __mc.has("Source")`, "the topic's configs");
          await shot("topic, configs");

          await run(`__mc.click(${visible("Delete topic")})`);
          await confirmDestroy({ run, until }, `${name}'s deletion`);
          await until(`__mc.has(${JSON.stringify(`Deleted the topic ${name}`)})`, "deleted");
          await until(`!__mc.link(${JSON.stringify(name)})`, `${name} gone from the topics`, 30_000);
          await shot("deleted");
        }),
      ],
    },
    {
      id: "consume",
      text: "Consume from latest n, earliest, latest, an offset, offsets per partition and a time, to the end at start or following, on every compression codec, with filter and codecs; pausing stops fetching.",
      lab: true,
      checks: [
        vitest("src/tools/kafka/messages.test.ts", "a topic's consume bar"),
        browser("orders' Messages: the last 500, then only the shipped ones through the filter bar; a record's key and headers", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.dblclick(__mc.item("orders"))`);
          await until(`__mc.has("Low watermark")`, "the topic's partitions", 30_000);
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.checkVisibility() && (t.textContent || "").trim() === "Messages"))`);
          await until(visible("Consume"), "the Messages view and its consume bar");
          await shot("the consume bar");
          await run(`__mc.click(${visible("Consume")})`);
          await until(`${shown} === 500`, "the last 500 records", 60_000);
          await until(`[...document.querySelectorAll("[role=row][aria-rowindex]")].some((r) => r.checkVisibility() && /customer-\\d+/.test(r.textContent || ""))`, "the records' keys in the grid");
          await shot("the last 500 records");
          await run(`__mc.type([...document.querySelectorAll('input[aria-label="Text in value"]')].find((e) => e.checkVisibility()), "shipped")`);
          await run(`__mc.click(${visible("Apply")})`);
          await run(`__mc.click(${visible("Consume")})`);
          await until(`${shown} > 100 && ${shown} < 250`, "only the shipped ones, about a third", 60_000);
          await shot("filtered: the shipped ones");
          await run(press(`[...document.querySelectorAll(".bdg-body > [role=row]:not([hidden]) [role=gridcell]")].find((c) => c.getClientRects().length > 0)`));
          await until(`__mc.has("shipped") && [...document.querySelectorAll("[role=tab]")].some((t) => t.checkVisibility() && /Headers/.test(t.textContent || ""))`, "the record's detail");
          await shot("a record's detail");
        }),
        lab("kafka_lab::a_topic_is_read_from_the_last_n_offsets_and_a_time_and_decoded_with_the_registry"),
        lab("kafka_lab::a_consume_that_follows_reads_what_arrives_after_its_start"),
        cargo("tools::kafka::records::tests::every_codec_decodes_and_a_cut_batch_waits_for_the_next_fetch"),
        cargo("tools::kafka::records::tests::a_batch_that_decompresses_too_large_is_refused"),
        cargo("tools::kafka::records::tests::an_old_message_set_is_refused_with_its_offset"),
        cargo("tools::kafka::records::tests::read_committed_drops_aborted_transactions_and_every_marker"),
        cargo("tools::kafka::records::tests::a_record_becomes_a_message_and_a_null_value_a_tombstone"),
        cargo("tools::kafka::consume::tests::a_round_decompresses_no_more_than_its_budget_and_the_next_goes_on_from_there"),
        cargo("tools::kafka::consume::tests::latest_n_is_spread_by_message_count"),
      ],
    },
    {
      id: "registry-codecs",
      text: "Avro and Protobuf values from the registry decode; produce through the Composer encodes with the registry (wire format) and the message reads back identical; a tombstone on payments.",
      lab: true,
      // The walk writes to a topic of its own: the lab tests count the seeded topics' records.
      checks: [
        vitest("src/tools/kafka/messages.test.ts", "the Produce form"),
        browser("the lab's registry added in Kafka's Schemas tab; Produce through the Composer: an Avro value with the registry's latest orders-avro-value, then a tombstone, read back in Messages", async ({ page, origin, until, run, shot, lab: creds }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await addRegistry({ until, run, shot }, creds);
          const name = `walk-produce-${Date.now().toString(36)}`;
          await run(`__mc.open("Topics")`);
          await until(visible("Create topic"), "the topics", 30_000);
          const form = `document.querySelector('form[aria-label="Create topic"]')`;
          await run(`__mc.click(${visible("Create topic")})`);
          await until(form, "the Create topic sheet");
          await run(`__mc.type(${form}.querySelectorAll("input")[0], ${JSON.stringify(name)})`);
          await run(`__mc.type(${form}.querySelectorAll("input")[1], "1")`);
          await run(`__mc.click(${visible("Create")})`);
          await until(`__mc.has(${JSON.stringify(`Created the topic ${name}`)})`, "the topic of the walk", 30_000);

          await run(`__mc.open("Produce")`);
          const composer = `document.querySelector("[data-slot=composer]")`;
          await until(composer, "the Produce form");
          const combos = `[...${composer}.querySelectorAll("[role=combobox]")].filter((c) => c.checkVisibility())`;
          await run(`__mc.type(${combos}.find((c) => c.tagName === "INPUT"), ${JSON.stringify(name)})`);
          await run(`__mc.type([...${composer}.querySelectorAll("input")].find((i) => i.placeholder === "No key"), "customer-1")`);
          await run(`__mc.click(${combos}.find((c) => (c.textContent || "").trim().startsWith("JSON")))`);
          await until(option("Avro"), "the codecs");
          await run(`__mc.click(${option("Avro")})`);
          await until(visible("Registry"), "Schema from: Local or Registry");
          await run(`__mc.click(${visible("Registry")})`);
          await until(`${combos}.filter((c) => c.tagName === "INPUT").length === 2`, "the registry subject");
          await run(`__mc.type(${combos}.filter((c) => c.tagName === "INPUT")[1], "orders-avro-value")`);
          await until(`${visible("Insert example")}?.disabled === false`, "the subject's latest schema, inspected", 30_000);
          await run(`__mc.click(${visible("Insert example")})`);
          await shot("an Avro value from the registry");
          await run(`__mc.click(${visible("Send")})`);
          await until(`__mc.has("Written to partition 0 at offset 0 with registry:orders-avro-value/")`, "the record written with the registry's schema", 30_000);
          await shot("written with the registry's schema");
          await run(`__mc.click([...document.querySelectorAll("[role=switch]")].find((s) => s.checkVisibility() && /Tombstone/.test(s.closest("label")?.textContent || "")))`);
          await run(`__mc.click(${visible("Send")})`);
          await until(`__mc.has("Written to partition 0 at offset 1.")`, "the tombstone written", 30_000);

          await run(`__mc.open(${JSON.stringify(name)})`);
          await until(`__mc.has("Low watermark")`, "the topic", 30_000);
          await run(`__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.checkVisibility() && (t.textContent || "").trim() === "Messages"))`);
          await until(visible("Earliest"), "the consume bar");
          await run(`__mc.click(${visible("Earliest")})`);
          await run(`__mc.click(${visible("Consume")})`);
          await until(`${shown} === 2 && [...document.querySelectorAll("[role=row][aria-rowindex]")].some((r) => r.checkVisibility() && /avro/.test(r.textContent || ""))`, "both records read back, the first decoded as Avro", 60_000);
          await shot("read back: the Avro record and the tombstone");
          await run(`__mc.click(${visible("Delete topic")})`);
          await confirmDestroy({ run, until }, `${name}'s deletion`);
        }),
        lab("kafka_lab::a_topic_is_read_from_the_last_n_offsets_and_a_time_and_decoded_with_the_registry"),
        lab("kafka_lab::a_record_produced_with_the_registry_reads_back_identical_and_a_null_value_is_a_tombstone"),
        cargo("tools::kafka::produce::tests::murmur2_matches_the_java_client"),
        cargo("tools::kafka::produce::tests::a_header_given_twice_is_refused"),
        cargo("tools::kafka::records::tests::a_record_becomes_a_message_and_a_null_value_a_tombstone"),
      ],
    },
    {
      id: "groups",
      text: "Consumer groups list and describe with lag per partition; reset offsets previews and applies on the Empty group and refuses the active one.",
      lab: true,
      checks: [
        vitest("src/tools/kafka/messages.test.ts", "the Reset offsets dialog"),
        browser("Consumer groups with their lag; orders-live refuses a reset at Preview; orders-batch shifted by one on a partition with lag and back, each after a Preview and the typed name", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await run(`__mc.open("Consumer groups")`);
          const link = (text: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => b.checkVisibility() && (b.textContent || "").trim() === ${JSON.stringify(text)})`;
          await until(`${link("orders-batch")} && ${link("orders-live")} && __mc.has("Empty") && __mc.has("Stable")`, "the seeded groups and their states", 30_000);
          await shot("consumer groups");

          await run(`__mc.click(${link("orders-live")})`);
          await until(`__mc.has("Assigned partitions") && /orders \\[/.test(document.body.innerText)`, "orders-live's member and its partitions", 30_000);
          await shot("orders-live: members and offsets");
          const dialog = `[...document.querySelectorAll("[role=dialog]")].find((d) => d.checkVisibility() && /Reset offsets/.test(d.textContent || ""))`;
          await run(`__mc.click(${visible("Reset offsets")})`);
          await until(dialog, "the Reset offsets dialog");
          await run(`__mc.click(${visible("Preview")})`);
          await until(`__mc.has("The group has active members; stop them first")`, "the active group refused at Preview", 30_000);
          if (!(await run<boolean>(`${visible("Apply")}?.disabled === true`))) throw new Error("Apply is on without a preview");
          await shot("orders-live refuses a reset");
          await run(`__mc.click(${visible("Cancel")})`);

          const rows = `[...document.querySelectorAll('table[aria-label="Offsets"] tbody tr')].filter((r) => r.checkVisibility())`;
          // A partition with lag, so one further stays within the log.
          const lagging = `${rows}.find((r) => !["0", ""].includes(r.children[4]?.textContent?.trim() ?? ""))?.children[1]?.textContent?.trim() ?? null`;
          let partition = "";
          const committed = () => `(() => { const row = ${rows}.find((r) => r.children[1]?.textContent?.trim() === ${JSON.stringify(partition)}); return row ? row.children[2].textContent.trim() : null; })()`;
          const shift = async (by: string) => {
            await run(`__mc.click(${visible("Reset offsets")})`);
            await until(dialog, "the Reset offsets dialog");
            const inputs = `[...${dialog}.querySelectorAll("input:not([type=hidden])")].filter((i) => i.checkVisibility())`;
            await run(`__mc.type(${inputs}[1], ${JSON.stringify(partition)})`);
            await run(`__mc.click([...${dialog}.querySelectorAll("[role=combobox]")].find((c) => (c.textContent || "").trim().startsWith("Earliest")))`);
            await until(option("Shift by"), "the targets");
            await run(`__mc.click(${option("Shift by")})`);
            const shiftField = `${dialog}?.querySelector('input[placeholder="-100"]')`;
            await until(shiftField, "the Shift by field");
            await run(`__mc.type(${shiftField}, ${JSON.stringify(by)})`);
            await run(`__mc.click(${visible("Preview")})`);
            await until(`${dialog}.querySelector('[aria-label="Preview"] tbody tr') && ${visible("Apply")}?.disabled === false`, "the preview, and Apply on", 30_000);
            await shot(`shift by ${by}: the preview`);
            await run(`__mc.click(${visible("Apply")})`);
            await confirmDestroy({ run, until }, `the reset of orders-batch`);
            await until(`__mc.has("Reset 1 partition of orders-batch.")`, "the reset applied", 30_000);
          };
          await run(`__mc.open("Consumer groups")`);
          await until(link("orders-batch"), "the groups");
          await run(`__mc.click(${link("orders-batch")})`);
          await until(`${lagging} !== null`, "orders-batch's offsets, one partition with lag", 30_000);
          partition = await run<string>(lagging);
          const before = Number(await run<string>(committed()));
          await shift("1");
          await until(`Number(${committed()}) === ${before + 1}`, "the partition one further", 30_000);
          await shift("-1");
          await until(`Number(${committed()}) === ${before}`, "the partition back where the seed left it", 30_000);
          await shot("orders-batch back as seeded");
        }),

        lab("kafka_lab::consumer_groups_are_listed_with_lag_and_reset_only_while_nobody_holds_them"),
        lab("kafka_lab::the_groups_are_described_by_their_coordinator"),
        cargo("tools::kafka::groups::tests::a_member_assignment_is_decoded_and_an_empty_one_is_nothing"),
        cargo("tools::kafka::groups::tests::lag_needs_a_commit_and_never_goes_below_zero"),
      ],
    },
    {
      id: "registry",
      text: "Registry: subjects, versions, schema with references, compatibility check (incompatible change rejected with messages), register a new version, set the level; topics for a subject; CI green.",
      lab: true,
      // The walk leaves the seeded registry as it was: the lab tests count its versions and levels.
      checks: [
        lab("kafka_lab::the_registry_lists_subjects_checks_registers_and_sets_levels"),
        cargo("tools::kafka::registry::tests::a_subject_points_to_the_topics_its_strategy_names"),
        vitest("src/tools/kafka/messages.test.ts", "the Register new version form"),
        browser("Schema Registry: the subjects; orders-proto-value's reference and topic; orders-avro-value's versions, an incompatible change refused with the registry's reasons, its latest text registered again, its level set and set back", async (ctx) => {
          const { page, origin, until, run, shot, lab: creds } = ctx;
          await page.navigate(`${origin}/`);
          await labTree({ until, run, shot });
          await addRegistry({ until, run, shot }, creds);
          await until(`__mc.item("Schema Registry")`, "the Schema Registry node, now the profile has one", 30_000);
          await run(`__mc.open("Schema Registry")`);
          const link = (text: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => b.checkVisibility() && (b.textContent || "").trim() === ${JSON.stringify(text)})`;
          await until(`${link("orders-avro-value")} && ${link("orders-proto-value")} && __mc.has("BACKWARD")`, "the subjects with their levels", 30_000);
          await shot("the registry's subjects");

          await run(`__mc.click(${link("orders-proto-value")})`);
          await until(`${link("lab/common/money.proto")} && ${link("orders-proto (value)")}`, "its reference and its topic", 30_000);
          await shot("orders-proto-value: a reference and a topic");

          await run(`__mc.open("Schema Registry")`);
          await until(link("orders-avro-value"), "the subjects");
          await run(`__mc.click(${link("orders-avro-value")})`);
          await until(`__mc.has("version 2 · id")`, "the latest version", 30_000);
          await run(`__mc.click(${visible("Register new version")})`);
          await until(visible("Check compatibility"), "the Register new version form");
          // The latest text again: compatible, and registering it finds the same version.
          await run(`__mc.click(${visible("Check compatibility")})`);
          await until(`__mc.has("Compatible with the latest version.") && ${visible("Register")}?.disabled === false`, "compatible, Register on", 30_000);
          await run(`__mc.click(${visible("Register")})`);
          await until(`__mc.has("Registered orders-avro-value version 2")`, "the same version found", 30_000);
          // An incompatible change: customer as an int.
          await run(`__mc.click(${visible("Register new version")})`);
          await until(visible("Check compatibility"), "the form again");
          const breaking = JSON.stringify({ type: "record", name: "Order", namespace: "lab.orders", fields: [{ name: "id", type: "string" }, { name: "customer", type: "int" }] });
          await pasteInEditor(ctx, "New schema", breaking);
          await run(`__mc.click(${visible("Check compatibility")})`);
          await until(`__mc.has("Not compatible with the latest version:") && ${visible("Register")}?.disabled === true`, "refused with the registry's reasons, Register off", 30_000);
          await shot("an incompatible change refused");
          await run(`__mc.click(${visible("Cancel")})`);
          // The level, set and set back.
          const levelSelect = `[...document.querySelectorAll("[role=combobox]")].find((c) => c.checkVisibility() && c.getAttribute("aria-label") === "Compatibility")`;
          for (const [from, to] of [["BACKWARD", "FULL"], ["FULL", "BACKWARD"]] as const) {
            await until(`(${levelSelect}?.textContent || "").includes(${JSON.stringify(from)})`, `the level ${from}`, 30_000);
            await run(`__mc.click(${levelSelect})`);
            await until(option(to), "the levels");
            await run(`__mc.click(${option(to)})`);
            await until(`__mc.has(${JSON.stringify(`orders-avro-value's compatibility is now ${to}.`)})`, `the level set to ${to}`, 30_000);
          }
          await shot("the level set back");
        }),
      ],
    },
  ],
} satisfies Checklist;
