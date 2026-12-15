
  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const mon = (o = {}, frameOpts = {}) => frame({ page: monitorPage(o), ...frameOpts });
  const dead = (o = {}, frameOpts = {}) => frame({ tab: "fraud-check", page: consumerPage(o), ...frameOpts });

  // 1 Monitor
  add("monitor", "mon-streams", "Monitor · Streams view (Alice, admin on edge-nats)",
    () => mon({ hover: "PAYMENTS" }),
    [["What you see", "<p>The Monitor tab of <b>edge-nats</b>, opened from the connection's tree (or the Server tab). KPI strip, then the tree grid: pinned ORDERS and PAYMENTS first, then by status (critical, warning, OK), then by name. ORDERS is expanded: its consumers sit under a sub-header with their own columns.</p>"],
     ["Numbers", "<p>From DOC-28 §6: INVENTORY at 96% of max messages is critical; SHIPMENTS at 85% with <i>discard new</i> is a warning; billing has 10 / 10 ack pending. ORDERS is a warning (82% of its bytes) with a red dot: its worst consumer is critical.</p>"],
     ["KPI strip", "<p>Redrawn for OQ 27 (Uy Son, 2026-12-03; TSK-284): Messages, Storage, Memory, Warnings, Critical; the counts of streams and consumers are in the footer.</p>"],
     ["Controls", "<p>Source label with an info hint, the interval (Every 10 s), Pause, a text filter, Problems only, and the KV / Object Store switch. Hovering a row shows Pin and Health rules (PAYMENTS here); there is no More menu (DOC-28 OQ 32, Uy Son 2026-12-15).</p>"]]);
  add("monitor", "mon-tooltip", "Monitor · A status tooltip names the rule and its numbers",
    () => mon({ tip: "billing" }),
    [["Tooltip", "<p>Hover or focus on a status cell: the worst rule with the numbers that set it (10 of 10 ack pending, max ack pending 10), the other rules that fired, and where the thresholds come from, with a link to the stream's Health rules.</p>"]]);
  add("monitor", "mon-problems", "Monitor · Problems only",
    () => mon({ problems: true, open: ["ORDERS", "INVENTORY"] }),
    [["Filter", "<p>Only rows with a warning or a critical stay; a stream stays when one of its consumers has a problem. Hidden OK consumers are counted under their stream. Pinned streams still come first.</p>"]]);
  add("monitor", "mon-critical", "Monitor · A click on Critical filters the grid to it",
    () => mon({ kpi: "crit", open: ["ORDERS"] }),
    [["KPI strip", "<p>Warnings and Critical are buttons (DOC-28 §3.2: a click filters the grid). Drawn: the tile stays pressed, a second click clears it. Here INVENTORY, and ORDERS for billing.</p>"]]);
  add("monitor", "mon-controls", "Monitor · Interval menu, JSZ source, slow server, KV and Object Store streams shown",
    () => mon({ menu: "interval", source: "jsz", slow: 2, backing: true }),
    [["Interval", "<p>5 s, 10 s (default), 30 s, 1 min; never under 5 s. A hidden tab pauses its watch.</p>"],
     ["Source", "<p>\"JSZ via system account\" when the profile has one (DOC-28 OQ 1); otherwise \"JetStream API\". The badge counts ticks skipped because the last one was still running.</p>"],
     ["Backing streams", "<p>With the switch on, KV_config and OBJ_reports appear with a KV / Object Store badge. DEAD_LETTERS always carries its dead-letter stream badge.</p>"]]);

  // 2 Health rules
  add("rules", "hr-sheet", "Health rules · ORDERS (Alice, may edit the profile)",
    () => mon({ hover: "ORDERS" }, { overlay: rulesSheet() }),
    [["Opened from", "<p>The Health rules button on the stream's row. One sheet per stream: rules for the stream, then for its consumers.</p>"],
     ["What changed", "<p>Near a limit warns at 85% here (default 80%); No new message after 15 min (off by default); Idle with work turned off. Changed values are marked and each has a Reset.</p>"],
     ["Kept on the profile", "<p><code>extras.monitor.streams[\"ORDERS\"]</code>, saved with the profile's etag. Thresholds of a stream that no longer exists are listed at the bottom so they can be deleted.</p>"]]);
  add("rules", "hr-readonly", "Health rules · read only (Dan, viewer)",
    () => mon({ hover: "ORDERS" }, { user: "dan", overlay: rulesSheet({ ro: true }) }),
    [["Who may change them", "<p>DOC-28 OQ 3 is open. Drawn with its default: whoever may edit the profile. Dan reads the values; switches and fields are off.</p>"]]);

  // 3 Events
  add("events", "ev-list", "Events · the account's JetStream advisories",
    () => mon({ view: "events" }),
    [["What you see", "<p>Advisories of the last hour, newest first, kept at most 10,000. Filters by kind, stream and consumer. Each row links to what it is about: max deliveries and terminated to the consumer's Dead letters, NAK to the message, the rest to the stream or consumer.</p>"]]);
  add("events", "ev-noperm", "Events · the account may not subscribe to advisories",
    () => mon({ view: "events", evNoPerm: true }),
    [["State", "<p>The subscription to <code>$JS.EVENT.ADVISORY.&gt;</code> was refused. The view says so; Streams and the Dead letters from a dead-letter stream keep working.</p>"]]);

  // 4 Dead letters
  add("dead", "dl-list", "Consumer tab · Dead letters of fraud-check",
    () => dead(),
    [["Where", "<p>A new view of the Consumer tab (Info, Dead letters), reached from the Monitor's badge, an Events link, or the tree.</p>"],
     ["Rows", "<p>Sequence, subject, advisory time, deliveries, reason (max deliveries or terminated), and whether the message is still in the stream (<code>nats.streams.getMessage</code> when shown). Rows no longer in the stream can only be dismissed. A delivered row keeps its new sequence.</p>"],
     ["Message", "<p>The selected row's message in the message viewer, decoded (DOC-21 §5).</p>"],
     ["Redrawn (TSK-284)", "<p>The Consumer page's header and actions as built since TSK-226 and the NATS operations; the source line and the dates of TSK-282.</p>"],
     ["Rows no longer in the stream (TSK-286)", "<p>Their checkbox is on like the others (DOC-28 OQ 31, Uy Son 2026-12-15): Dismiss works on them, Deliver again leaves them out.</p>"]]);
  add("dead", "dl-none", "Dead letters · no dead-letter stream, nothing in the last hour (empty)",
    () => dead({ none: true }),
    [["Empty", "<p>Without a dead-letter stream the list holds only the advisories the Monitor saw in the last hour; the alert offers Create a dead-letter stream.</p>"]]);
  add("dead", "dl-create", "Dead letters · Create a dead-letter stream",
    () => dead({ none: true }, { overlay: createDlg() }),
    [["Defaults", "<p>DOC-28 §3.7 and OQ 8: file storage, limits retention, 7 days, 256 MiB, replicas as the largest stream it serves (3 for ORDERS). Created with <code>nats.streams.create</code> (<code>nats.write</code>).</p>"],
     ["Subjects", "<p>Redrawn for OQ 28 (TSK-283, Uy Son 2026-12-14): an editable list, prefilled for this stream (<code>…MAX_DELIVERIES.ORDERS.&gt;</code>, <code>…MSG_TERMINATED.ORDERS.&gt;</code>). <b>Only fraud-check</b> narrows it to <code>ORDERS.fraud-check</code> (then reads <b>Every consumer of ORDERS</b>); <b>Add a subject</b> adds a line for other streams, consumers or the account-wide pair. Each line must be a subject under one of the two advisories, naming a stream and a consumer (<code>*</code> for any) or <code>&gt;</code>; a line that overlaps another is refused with the reason.</p>"],
     ["Name", "<p>Follows the subjects until typed: ORDERS_DLQ, ORDERS_fraud-check_DLQ, DEAD_LETTERS for the account-wide pair.</p>"],
     ["Overlap", "<p>NATS refuses subjects another stream already takes (10065) without naming it; the dialog names it: \"PAYMENTS_DLQ already takes some of these advisories, and NATS gives each subject to one stream only.\"</p>"]]);
  add("dead", "dl-viewer", "Dead letters · read only (Dan, viewer)",
    () => dead({ user: "dan", roTip: true }, { user: "dan" }),
    [["No nats.write", "<p>Dan reads the list and the messages. Deliver again is off, with the reason on hover; Dismiss works (it is local to his browser).</p>"]]);

  // 5 Deliver again
  add("again", "dr-dialog", "Deliver again · subject, other consumers, Nats-Msg-Id, delete originals",
    () => dead({}, { overlay: againDlg() }),
    [["Subject", "<p>The original subject, or another one typed (such as a retry subject only the failing consumer reads). The warning names the other consumers whose filters match.</p>"],
     ["Headers", "<p>Nats-Msg-Id dropped by default; every other Nats-* header always dropped (OQ 25); Mightyconsole-Redelivered-From and -At added.</p>"],
     ["Delete the originals", "<p>Off by default; ticked here, so the button becomes Deliver and delete… and the destroy confirmation follows.</p>"]]);
  add("again", "dr-confirm", "Deliver again · confirming the delete of the originals",
    () => dead({}, { overlay: confirmDlg() }),
    [["Pattern", "<p>The destroy confirmation of the security mockup (DOC-25): what the tool knows, what happens, the typed name, a challenge that expires. One confirmation for the batch: DOC-28 OQ 2's default.</p>"]]);
  add("again", "dr-result", "Deliver again · the result list (a run with four rows selected)",
    () => dead({}, { overlay: resultDlg() }),
    [["Result", "<p>Each sequence: delivered (with its new sequence), skipped (no longer in the stream) or failed (with the error; its original is kept).</p>"]]);
  add("again", "dr-nodestroy", "Deliver again · without nats.destroy (Bob, operator)",
    () => dead({}, { user: "bob", overlay: againDlg({ del: false, nodestroy: true }) }),
    [["Option off", "<p>DOC-28 §6: a person without <code>nats.destroy</code> sees the option off with the reason. Delivering copies needs only <code>nats.write</code>.</p>"]]);

  // 6 States
  add("states", "st-loading", "States · loading the first snapshot", () => frame({ page: statePage("loading"), tree: true }),
    [["Loading", "<p>Skeleton tiles and rows until the first snapshot arrives; rates and sparklines need a second tick.</p>"]]);
  add("states", "st-empty", "States · no streams", () => frame({ page: statePage("empty") }),
    [["Empty", "<p>No stream on the connection: the grid says so and offers New stream (<code>nats.write</code>).</p>"]]);
  add("states", "st-error", "States · the connection dropped", () => frame({ page: statePage("error"), state: "Disconnected" }),
    [["Error", "<p>The poller stops with the connection. Retry starts it again; the one-hour history starts from nothing.</p>"]]);
  add("states", "st-noperm", "States · no nats.read on the profile (Finn)", () => frame({ user: "finn", page: statePage("noperm"), state: "Disconnected" }),
    [["No permission", "<p>Without <code>nats.read</code> the Monitor shows the refusal with Copy access request, as other tabs do.</p>"]]);
