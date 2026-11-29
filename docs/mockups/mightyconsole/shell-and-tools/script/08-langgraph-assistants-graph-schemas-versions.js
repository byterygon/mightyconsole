  // ---------- LangGraph: assistants, graph, schemas, versions, state, history, runs, events, store ----------
  const LG_TABS = ["Assistants", "support-agent", "Threads", "Thread 3f2a9c1e", "Store"];
  const tabsLG = (selTitle) => LG_TABS.map((t) => ({ tool: "langgraph", title: t, sel: t === selTitle, live: t === "Thread 3f2a9c1e" && selTitle === "Thread 3f2a9c1e" }));
  const lgFrame = (selTab, treeSel, body, overlay = "", rail = false) =>
    frame("", tabsLG(selTab), (rail ? railA("langgraph") : drawerA("langgraph") + connPane("langgraph", lgTree(treeSel))) + content(body), "langgraph", "agents-dev", overlay);
  const lgTree = (sel) =>
    [
      row(0, "agents-dev", { chev: "open", mark: "langgraph", status: "connected" }),
      row(1, "Assistants", { icon: "board", meta: "4", sel: sel === "assistants" }),
      row(1, "Threads", { icon: "chat", meta: "312", sel: sel === "threads" }),
      row(1, "Store", { icon: "database", sel: sel === "store" }),
      row(0, "staging-agents", { chev: "closed", mark: "langgraph", status: "off" }),
    ].join("");
  const tabRow = (items, selected) => `<div class="stabs" role="tablist">${items.map(([t, n, isNew]) => `<span class="stab${t === selected ? " sel" : ""}">${t}${n ? ` <span class="n">${n}</span>` : ""}${isNew ? ` ${bdg("info", "New")}` : ""}</span>`).join("")}</div>`;
  const diffLines = (lines) => `<pre class="code diff">${lines.map(([k, t]) => `<span class="dl ${k}">${k === "add" ? "+" : k === "del" ? "−" : " "} ${t}</span>`).join("")}</pre>`;

  // The support graph, drawn top to bottom; `xray` opens the retrieve subgraph.
  function lgGraph({ xray = true, selected = "retrieve", height = 600 } = {}) {
    const W = 620, nodeW = 132, nodeH = 32;
    const N = {
      __start__: [240, 16], classify: [240, 76], answer_faq: [40, 170], retrieve: [360, 170],
      draft_reply: [240, 350], human_review: [240, 420], send_reply: [240, 490], __end__: [240, 556],
    };
    if (xray) Object.assign(N, { search_kb: [360, 220], rerank: [360, 262] });
    const SUB = new Set(["search_kb", "rerank"]);
    const center = (n) => [N[n][0] + nodeW / 2, N[n][1] + (SUB.has(n) ? 13 : nodeH / 2)];
    const bottom = (n) => N[n][1] + (SUB.has(n) ? 26 : nodeH);
    let s = "";
    const arrow = (x, y) => `<path d="M${x - 4} ${y - 6} L${x} ${y} L${x + 4} ${y - 6} z" fill="var(--by-color-border-strong)"/>`;
    const edge = (a, b, { dashed = false, label = "", lx = 6 } = {}) => {
      const [ax] = center(a); const [bx] = center(b);
      const y1 = bottom(a), y2 = N[b][1];
      const midY = (y1 + y2) / 2;
      s += `<path d="M${ax} ${y1} C ${ax} ${midY}, ${bx} ${midY}, ${bx} ${y2 - 4}" fill="none" stroke="var(--by-color-border-strong)" stroke-width="1.5" ${dashed ? 'stroke-dasharray="5 4"' : ""}/>` + arrow(bx, y2);
      if (label) s += `<text x="${(ax + bx) / 2 + lx}" y="${midY - 4}" fill="var(--by-color-fg-muted)" font-size="11">${label}</text>`;
    };
    edge("__start__", "classify");
    edge("classify", "answer_faq", { dashed: true, label: "faq", lx: -40 });
    edge("classify", "retrieve", { dashed: true, label: "billing, account" });
    if (xray) {
      edge("retrieve", "search_kb");
      edge("search_kb", "rerank");
      edge("rerank", "draft_reply");
    } else edge("retrieve", "draft_reply");
    edge("draft_reply", "human_review");
    edge("human_review", "send_reply", { dashed: true, label: "approved" });
    edge("send_reply", "__end__");
    // answer_faq goes down the left side into send_reply.
    const [fx] = center("answer_faq");
    const [, sy] = center("send_reply");
    s += `<path d="M${fx} ${bottom("answer_faq")} L${fx} ${sy - 12} Q ${fx} ${sy}, ${fx + 12} ${sy} L${N.send_reply[0] - 4} ${sy}" fill="none" stroke="var(--by-color-border-strong)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
    s += `<path d="M${N.send_reply[0] - 6} ${sy - 4} L${N.send_reply[0]} ${sy} L${N.send_reply[0] - 6} ${sy + 4} z" fill="var(--by-color-border-strong)"/>`;
    // human_review loops back to draft_reply on the right.
    const [hx, hy] = center("human_review"); const [, dy] = center("draft_reply");
    const rx = hx + nodeW / 2;
    s += `<path d="M${rx} ${hy} C ${rx + 56} ${hy}, ${rx + 56} ${dy}, ${rx + 4} ${dy}" fill="none" stroke="var(--by-color-border-strong)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
    s += `<path d="M${rx + 6} ${dy - 4} L${rx} ${dy} L${rx + 6} ${dy + 4} z" fill="var(--by-color-border-strong)"/>`;
    s += `<text x="${rx + 52}" y="${(hy + dy) / 2 + 4}" fill="var(--by-color-fg-muted)" font-size="11">changes requested</text>`;
    if (xray) {
      const [x, y] = N.retrieve;
      s += `<rect x="${x - 16}" y="${y - 10}" width="${nodeW + 32}" height="${bottom("rerank") - y + 34}" rx="8" fill="none" stroke="var(--by-color-accent-bg)" stroke-dasharray="3 3"/>`;
      s += `<text x="${x + nodeW + 22}" y="${y + 6}" fill="var(--by-color-accent-subtle-fg)" font-size="11">subgraph</text>`;
    }
    for (const name of Object.keys(N)) {
      const [x, y] = N[name];
      const term = name.startsWith("__"), isSel = name === selected, isSub = SUB.has(name);
      const w = isSub ? nodeW - 28 : nodeW, h = isSub ? 26 : nodeH, dx = isSub ? 14 : 0;
      s += `<rect x="${x + dx}" y="${y}" width="${w}" height="${h}" rx="${term ? 16 : 5}" fill="${isSel ? "var(--by-color-accent-subtle-bg)" : "var(--by-color-bg-surface)"}" stroke="${isSel ? "var(--by-color-accent-bg)" : "var(--by-color-border-default)"}" stroke-width="${isSel ? 2 : 1}"/>`;
      s += `<text x="${x + nodeW / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-size="${isSub ? 11 : 12}" fill="${term ? "var(--by-color-fg-muted)" : "var(--by-color-fg-default)"}">${name}</text>`;
    }
    return `<svg class="graph" viewBox="0 0 ${W} ${height}" width="100%" height="${height}" role="img" aria-label="Graph support: classify routes to answer_faq or retrieve; draft_reply, human_review, send_reply">${s}</svg>`;
  }

  const ASSISTANTS = [
    ["support", "support-agent", "a1f4c2e0-…-9b10", "3", "2 days ago", "Answers billing and account questions; a person approves refunds"],
    ["support", "support-agent-strict", "c7d20b91-…-04ee", "1", "5 days ago", "Same graph, every reply reviewed"],
    ["research", "research-agent", "5e09a3b4-…-77c1", "2", "yesterday", "Searches the knowledge base and cites sources"],
    ["summarize", "summarizer", "0b8e61f2-…-d3a9", "1", "3 weeks ago", "Summarises a ticket thread"],
  ];
  function langgraphAssistants() {
    let body = "", last = "";
    for (const a of ASSISTANTS) {
      if (a[0] !== last) {
        body += `<tr class="fold"><td colspan="5">${ic("flow", "ev-ic")}graph <b style="color: var(--by-color-fg-default)">${a[0]}</b></td></tr>`;
        last = a[0];
      }
      const hov = a[1] === "support-agent";
      body += `<tr${hov ? ' class="hov"' : ""}><td><span class="idcell"><span class="lnk">${a[1]}</span>${hov ? cp("Copy assistant ID", true) : ""}</span></td><td class="mono muted">${a[2]}</td><td class="r">v${a[3]}</td><td>${a[4]}</td><td class="muted trunc" style="max-width: 360px">${a[5]}</td></tr>`;
    }
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Assistants</h2><p class="pg-sub">agents-dev · 4 assistants on 3 graphs</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button></div></div>
      <div class="pg-bar">${sel("Graph: Any", 200)}<div class="in" style="flex: 1">${ic("search")}<span class="t">Filter by name or description</span></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl" aria-label="Assistants"><thead><tr><th>Name</th><th>Assistant ID</th><th class="r">Version</th><th>Updated</th><th>Description</th></tr></thead><tbody>${body}</tbody></table></div></div>
    </div>`;
  }
  const assistantHead = (tab) => `<div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">support-agent ${cp("Copy assistant ID")} ${bdg("neu", "v3")}</h2><p class="pg-sub">Graph <b>support</b> · assistant a1f4c2e0-…-9b10 · updated 2 days ago</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b">${ic("chat")}Threads</button><button class="b primary">${ic("add")}New thread</button></div>
      </div>
      ${tabRow([["Graph"], ["Schemas", "5"], ["Config"], ["Versions", "3", true]], tab)}`;
  function langgraphAssistantGraph() {
    return `<div class="pg">${assistantHead("Graph")}
      <div class="sub-bar">
        <span class="check"><span class="box on">${ic("checkmark")}</span>Show subgraphs (xray)</span>
        ${sel("Depth: 1", 120).replace('class="in val"', 'class="in val" style="height: var(--by-size-control-sm); width: 120px"')}
        <span class="flex"></span>
        <span class="muted" style="font-size: var(--by-text-caption-1-size)">— edge · - - conditional</span>
        <span class="segb"><span>Fit</span><span>−</span><span class="sel">100%</span><span>+</span></span>
      </div>
      <div class="split">
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); overflow: hidden">${lgGraph()}</div>
        <aside class="side" style="width: 380px" aria-label="Node retrieve">
          <div class="side-head"><h3 class="sec-t">retrieve ${bdg("info", "subgraph")}</h3><p class="pg-sub">2 nodes inside: search_kb, rerank</p></div>
          <dl class="kv"><dt>From</dt><dd><span class="lnk" style="color: var(--by-color-fg-link)">classify</span> when <span class="mono">intent in (billing, account)</span></dd><dt>To</dt><dd><span class="lnk" style="color: var(--by-color-fg-link)">draft_reply</span></dd><dt>Writes</dt><dd class="mono">documents, citations</dd><dt>Metadata</dt><dd class="mono">{"tags": ["kb"]}</dd></dl>
          <div class="side-head"><h3 class="sec-t">In the last 50 runs</h3></div>
          <dl class="kv"><dt>Visited</dt><dd>41 runs</dd><dt>Median time</dt><dd>1.8 s</dd><dt>Errors</dt><dd>2 · last: <span class="mono">TimeoutError</span></dd></dl>
          <button class="b subtle sm" style="align-self: flex-start">${ic("chat", "sm")}Threads that passed here</button>
        </aside>
      </div>
    </div>`;
  }
  function langgraphAssistantSchemas() {
    const list = [["Input", "messages, customer_id, channel"], ["Output", "messages, refund"], ["State", "8 keys"], ["Config", "model, temperature"], ["Context", "tenant"]];
    return `<div class="pg">${assistantHead("Schemas")}
      <div class="split">
        <div class="side" style="width: 260px; order: 0; border-inline-start: 0; border-inline-end: 1px solid var(--by-color-border-subtle); padding-inline: var(--by-space-inset-sm); gap: var(--by-space-stack-xs)">
          ${list.map(([n, d], i) => `<div class="m-row${i === 0 ? " sel" : ""}" style="height: auto; padding: var(--by-space-inset-xs) var(--by-space-inline-md); flex-direction: column; align-items: flex-start; gap: 2px"><span><b>${n}</b></span><span class="muted" style="font-size: var(--by-text-caption-1-size)">${d}</span></div>`).join("")}
        </div>
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-md)">
          <div style="display: flex; align-items: center; gap: var(--by-space-inline-md)"><span class="sec-t">Input schema</span><span class="muted">JSON Schema draft 2020-12 · 3 properties, 2 required</span><span class="flex"></span><span class="segb"><span class="sel">Tree</span><span>JSON</span></span><button class="b subtle sm">${ic("copy", "sm")}Copy</button></div>
          <table class="tbl" style="margin-inline: calc(-1 * var(--by-space-inset-lg)); width: calc(100% + 2 * var(--by-space-inset-lg))"><thead><tr><th>Property</th><th>Type</th><th>Required</th><th>Description</th></tr></thead><tbody>
            <tr><td class="mono">messages</td><td class="mono muted">array of Message</td><td>${bdg("info", "required")}</td><td class="muted">The conversation so far</td></tr>
            <tr><td class="mono">customer_id</td><td class="mono muted">string</td><td>${bdg("info", "required")}</td><td class="muted">Used by classify to look up payments</td></tr>
            <tr><td class="mono">channel</td><td class="mono muted">"email" | "chat"</td><td class="muted">—</td><td class="muted">Default "chat"</td></tr>
          </tbody></table>
          <div style="display: flex; align-items: center; gap: var(--by-space-inline-md)"><span class="sec-t">Example input</span><span class="muted">made from the schema</span><span class="flex"></span><button class="b sm">${ic("add", "sm")}Start a thread with it</button></div>
          ${monaco(['{', '  <span class="k">"messages"</span>: [ { <span class="k">"role"</span>: <span class="s">"human"</span>, <span class="k">"content"</span>: <span class="s">""</span> } ],', '  <span class="k">"customer_id"</span>: <span class="s">""</span>,', '  <span class="k">"channel"</span>: <span class="s">"chat"</span>', '}'], { tag: "JSON · read only" })}
        </div>
      </div>
    </div>`;
  }
  function langgraphAssistantVersions() {
    const vers = [["3", "2 days ago", "model gpt-4.1 → claude-sonnet-5-5, temperature 0.2", true], ["2", "9 days ago", "interrupt_before human_review"], ["1", "3 weeks ago", "created"]];
    return `<div class="pg">${assistantHead("Versions")}
      <div class="split">
        <div class="main">
          <div class="tbl-wrap" style="flex: none"><table class="tbl" aria-label="Versions"><thead><tr><th class="r" style="width: 72px">Version</th><th>Created</th><th>Change</th><th></th></tr></thead><tbody>
            ${vers.map(([v, t, c, s]) => `<tr${s ? ' class="sel"' : ""}><td class="r">v${v}</td><td>${t}</td><td class="muted">${c}</td><td>${v === "3" ? bdg("ok", "current") : ""}</td></tr>`).join("")}
          </tbody></table></div>
          <div class="sub-bar" style="border-top: 0; margin-top: var(--by-space-stack-md)"><span class="sec-t">v2 → v3</span><span class="muted">config and metadata</span><span class="flex"></span><span class="segb"><span class="sel">Side by side</span><span>Unified</span></span></div>
          <div style="padding: var(--by-space-inset-sm) var(--by-space-inset-lg)">${diffLines([["eq", '"configurable": {'], ["del", '  "model": "gpt-4.1",'], ["add", '  "model": "claude-sonnet-5-5",'], ["del", '  "temperature": 0.7'], ["add", '  "temperature": 0.2'], ["eq", "},"], ["eq", '"interrupt_before": ["human_review"]']])}</div>
        </div>
        <aside class="side" style="width: 360px">
          <div class="side-head"><h3 class="sec-t">Read only in v0.1</h3><p class="pg-sub" style="white-space: normal">Editing an assistant, and setting another version as current, are "Later" in DOC-20. The list and the diff come from the server's versions endpoint.</p></div>
          <button class="b sm" style="align-self: flex-start" disabled>${ic("arrow-reset", "sm")}Make v2 current</button>
        </aside>
      </div>
    </div>`;
  }

  const threadHead = (tab) => `<div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title"><span class="mono" style="font-size: inherit">Thread 3f2a9c1e</span> ${cp("Copy thread ID")} ${bdg("warn", "Interrupted")}</h2><p class="pg-sub">agents-dev · assistant <b>support-agent</b> · checkpoint <span class="mono">1ef7a0c2</span> · 14 checkpoints · 3 runs · updated 2 minutes ago</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b ib" aria-label="More: Copy as JSON, Delete thread">${ic("more-horizontal")}</button></div>
      </div>
      ${tabRow([["Run"], ["State"], ["History", "14"], ["Runs", "3", true]], tab)}`;

  function langgraphThreadState() {
    return `<div class="pg">${threadHead("State")}
      <div class="sub-bar"><span class="muted">At checkpoint</span><span class="mono">1ef7a0c2</span>${cp("Copy checkpoint ID")}<span class="vsep"></span><span class="muted">Next</span>${bdg("warn", "human_review")}<span class="flex"></span><span class="segb"><span class="sel">Tree</span><span>JSON</span></span><button class="b sm">${ic("code", "sm")}Edit state</button></div>
      <div class="split">
        <div class="main">
          <div class="m-tree" style="padding: var(--by-space-stack-sm) var(--by-space-inset-sm); gap: 0">
            ${treeRow(0, true, "values", "object · 8 keys", "6.4 KiB")}
            ${treeRow(1, true, "messages", "array[4]", "1.2 KiB")}
            ${treeRow(2, false, "[0]", 'human · "My order 48213 was charged twice."', "96 B")}
            ${treeRow(2, false, "[1]", 'ai · classify · "Category: billing…"', "212 B")}
            ${treeRow(2, false, "[2]", 'tool · lookup_payments · "2 captures…"', "180 B")}
            ${treeRow(2, false, "[3]", 'ai · draft_reply · "I can see two charges…"', "640 B", "", true)}
            ${treeRow(1, null, "intent", '"billing"', "9 B")}
            ${treeRow(1, null, "customer_id", '"c-2207"', "8 B")}
            ${treeRow(1, false, "documents", "array[6]", "4.1 KiB")}
            ${treeRow(1, false, "refund", '{ "amount": 129.9, "currency": "EUR", "approved": null }', "58 B")}
            ${treeRow(1, null, "attempts", "1", "1 B")}
            ${treeRow(0, false, "metadata", "object · 5 keys", "312 B")}
          </div>
          <div class="pg-foot"><span>Selected</span><span class="mono" style="color: var(--by-color-fg-default)">.values.messages[3]</span>${cp("Copy path")}<span class="vsep"></span><span>Large values load as you open them, as for Temporal payloads</span></div>
        </div>
        <aside class="side" style="width: 400px" aria-label="Tasks">
          <div class="side-head"><h3 class="sec-t">Tasks</h3><p class="pg-sub">What runs next</p></div>
          <div class="alert"><span>${ic("warning")}</span><div class="body"><span><b>human_review</b> is interrupted</span><span class="mono" style="white-space: normal">{"question": "Refund 129.90 EUR to the card ending 4417?"}</span></div><button class="b sm">Resume…</button></div>
          <div class="side-head"><h3 class="sec-t">Checkpoint</h3></div>
          <dl class="kv"><dt>ID</dt><dd><span class="idcell"><span class="mono">1ef7a0c2-…-41d8</span>${cp("Copy checkpoint ID")}</span></dd><dt>Parent</dt><dd class="mono">1ef7a0b9-…-0c12</dd><dt>Step</dt><dd>4 · source loop</dd><dt>Writes</dt><dd class="mono">draft_reply → messages, refund</dd><dt>Created</dt><dd>10:44:06</dd></dl>
        </aside>
      </div>
    </div>`;
  }
  function editStateSheet() {
    return sheet("Edit state", "Thread 3f2a9c1e · makes a new checkpoint after 1ef7a0c2", `
      <div class="fgrid">
        ${fld("As node", dd("draft_reply"), { hint: "The update counts as written by this node; the graph continues from what follows it." })}
        ${fld("Checkpoint", inp("1ef7a0c2 (latest)", { mono: true, after: ic("chevron-down", "sm") }), { hint: "An older one forks a new branch." })}
      </div>
      <div class="field"><label>Values to write</label>
      ${monaco(['{', '  <span class="k">"refund"</span>: {', '    <span class="k">"amount"</span>: <span class="n">129.90</span>,', '    <span class="k">"currency"</span>: <span class="s">"EUR"</span>,', '    <span class="k">"approved"</span>: <span class="n">true</span><span class="cursor"></span>', '  }', '}'], { cur: 4, tag: "JSON · state schema", style: "min-height: 160px" })}
      <span class="hint">Completion and validation from the assistant's state schema; reducers apply as the graph defines them (messages are appended, not replaced).</span></div>
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}What changes<span class="d">1 key</span></h4>${diffLines([["eq", '"refund": {'], ["eq", '  "amount": 129.9,'], ["eq", '  "currency": "EUR",'], ["del", '  "approved": null'], ["add", '  "approved": true'], ["eq", "}"]])}</div>`,
      `${ic("save")}Update state`, `<button class="b subtle">Update and continue the run</button>`);
  }
  const CKPTS = [
    ["14", "loop", "human_review", "interrupt", "10:44:07"],
    ["13", "loop", "draft_reply", "human_review", "10:44:06", true],
    ["12", "loop", "retrieve", "draft_reply", "10:44:05"],
    ["11", "loop", "classify", "retrieve", "10:44:03"],
    ["10", "input", "—", "classify", "10:44:02"],
    ["9", "update", "(by a person) as human_review", "send_reply", "10:31:40"],
    ["8", "fork", "from step 6", "draft_reply", "10:30:12"],
    ["7", "loop", "send_reply", "—", "10:21:55"],
  ];
  function langgraphThreadHistory() {
    return `<div class="pg">${threadHead("History")}
      <div class="sub-bar">${sel("Source: Any", 160).replace('class="in val"', 'class="in val" style="height: var(--by-size-control-sm); width: 160px"')}<span class="muted">14 checkpoints · 2 branches</span><span class="flex"></span><button class="b sm">${ic("branch-fork", "sm")}Fork from here</button><button class="b sm primary">${ic("play", "sm")}Run from here</button></div>
      <div class="split">
        <div class="main"><div class="tbl-wrap"><table class="tbl" aria-label="Checkpoints"><thead><tr><th class="r" style="width: 56px">Step</th><th>Source</th><th>Wrote</th><th>Next</th><th>Created</th></tr></thead><tbody>
          ${CKPTS.map(([n, src, w, nx, t, s]) => `<tr${s ? ' class="sel"' : ""}><td class="r">${n}</td><td>${src === "fork" ? bdg("info", "fork") : src === "update" ? bdg("warn", "update") : src === "input" ? bdg("neu", "input") : `<span class="muted">loop</span>`}</td><td class="mono">${w}</td><td class="mono muted">${nx}</td><td>${t}</td></tr>`).join("")}
        </tbody></table></div></div>
        <aside class="side" style="width: 460px" aria-label="Step 13">
          <div class="side-head"><h3 class="sec-t">Step 13 · draft_reply ${cp("Copy checkpoint ID")}</h3><p class="pg-sub">What changed since step 12</p></div>
          <span class="segb" style="align-self: flex-start"><span class="sel">Diff</span><span>Full state</span><span>Graph</span></span>
          ${diffLines([["eq", '"messages": [ …3 unchanged,'], ["add", '  { "type": "ai", "name": "draft_reply",'], ["add", '    "content": "I can see two charges of 129.90 EUR…" }'], ["eq", "],"], ["del", '"refund": null,'], ["add", '"refund": { "amount": 129.9, "currency": "EUR", "approved": null },'], ["eq", '"intent": "billing"']])}
          <div class="chain"><span class="muted">Next:</span>${bdg("warn", "human_review")}<span class="muted">· parent step 12 · branch main</span></div>
        </aside>
      </div>
    </div>`;
  }
  const EVENTS = [
    ["1", "+0 ms", "metadata", "", "run 1ef9c0d4 · support-agent"],
    ["2", "+12 ms", "values", "", "messages 1, customer_id"],
    ["3", "+840 ms", "updates", "classify", "intent: billing"],
    ["4", "+1.1 s", "messages", "classify", "42 tokens · \"Category: billing…\""],
    ["5", "+1.9 s", "updates", "retrieve", "documents 6, citations 3"],
    ["6", "+2.0 s", "custom", "retrieve", "{\"progress\": \"reranked 6\"}"],
    ["7", "+3.4 s", "messages", "draft_reply", "118 tokens · \"I can see two charges…\""],
    ["8", "+3.5 s", "updates", "draft_reply", "messages +1, refund"],
    ["9", "+3.5 s", "values", "", "8 keys"],
    ["10", "+3.6 s", "updates", "__interrupt__", "human_review: Refund 129.90 EUR…?"],
  ];
  function langgraphRunEvents() {
    const chips = [["All", "148", true], ["values", "12"], ["updates", "31"], ["messages", "96"], ["custom", "6"], ["debug", "0"], ["errors", "0"]];
    return `<div class="pg">${threadHead("Run")}
      <div class="sub-bar">
        ${sel("Run 1ef9c0d4 · interrupted · 3.6 s", 300).replace('class="in val"', 'class="in val" style="height: var(--by-size-control-sm); width: 300px"')}
        <div class="chips">${chips.map(([t, n, s]) => `<span class="chip${s ? " sel" : ""}${n === "0" ? " dis" : ""}">${t} <span class="n">${n}</span></span>`).join("")}</div>
        <span class="flex"></span>
        <span class="segb"><span>Messages</span><span class="sel">Events</span></span>
      </div>
      <div class="split">
        <div class="main"><div class="tbl-wrap"><table class="tbl" aria-label="Run events"><thead><tr><th class="r" style="width: 56px">#</th><th class="r">Time</th><th>Mode</th><th>Node</th><th>Summary</th></tr></thead><tbody>
          ${EVENTS.map(([n, t, m, node, sum]) => `<tr${n === "7" ? ' class="sel"' : ""}${m === "updates" && node === "__interrupt__" ? ' class="fail"' : ""}><td class="r muted">${n}</td><td class="r muted">${t}</td><td>${bdg(m === "messages" ? "info" : m === "custom" ? "warn" : "neu", m)}</td><td class="mono">${node}</td><td class="muted trunc" style="max-width: 320px">${esc(sum)}</td></tr>`).join("")}
        </tbody></table></div>
        <div class="pg-foot"><span>Message tokens are folded into one row per message (118 chunks → 1); "Show chunks" lists them.</span></div></div>
        <aside class="side" style="width: 420px">
          <div class="side-head"><h3 class="sec-t">Event 7 · messages · draft_reply ${cp("Copy event as JSON")}</h3><p class="pg-sub">118 chunks, 10:44:05.402 → 10:44:06.118</p></div>
          <div class="msg" style="max-width: 100%"><div class="txt">I can see two charges of 129.90 EUR for order 48213, at 10:42:08 and 10:42:11. I've asked a colleague to approve a refund of the second charge; you'll get a confirmation by email.</div></div>
          <dl class="kv"><dt>Model</dt><dd class="mono">claude-sonnet-5-5</dd><dt>Tokens</dt><dd>in 1,204 · out 118</dd><dt>Run</dt><dd><span class="idcell"><span class="mono">1ef9c0d4-…-7a2e</span>${cp("Copy run ID")}</span></dd></dl>
        </aside>
      </div>
    </div>`;
  }
  const RUNS = [
    ["1ef9c0d4", "interrupted", "support-agent", "10:44:02", "3.6 s", "reject", "waiting at human_review"],
    ["1ef9b7a1", "success", "support-agent", "10:30:12", "6.2 s", "reject", ""],
    ["1ef9a210", "error", "support-agent", "10:21:40", "14.8 s", "enqueue", "TimeoutError: retrieve took longer than 10 s"],
  ];
  function langgraphRuns() {
    const st = { interrupted: "warn", success: "ok", error: "bad", running: "info" };
    return `<div class="pg">${threadHead("Runs")}
      <div class="pg-region" style="margin-top: 0; border-top: 0"><div class="tbl-wrap" style="flex: none"><table class="tbl" aria-label="Runs"><thead><tr><th>Run ID</th><th>Status</th><th>Assistant</th><th>Started</th><th class="r">Duration</th><th>Multitask</th><th>Note</th><th></th></tr></thead><tbody>
        ${RUNS.map(([id, s, a, t, d, m, note], i) => `<tr${i === 0 ? ' class="hov"' : ""}><td><span class="idcell"><span class="mono lnk">${id}</span>${i === 0 ? cp("Copy run ID", true) : ""}</span></td><td>${bdg(st[s], s)}</td><td>${a}</td><td>${t}</td><td class="r">${d}</td><td class="mono muted">${m}</td><td class="muted trunc" style="max-width: 280px">${note}</td><td>${i === 0 ? `<button class="b sm">Resume…</button>` : `<button class="b subtle sm">Events</button>`}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="sub-bar" style="border-top: 1px solid var(--by-color-border-subtle); margin-top: var(--by-space-stack-lg)"><span class="sec-t">Run 1ef9a210 · error</span><span class="flex"></span><button class="b subtle sm">${ic("play", "sm")}Run again with the same input</button></div>
      <div style="padding: var(--by-space-inset-sm) var(--by-space-inset-lg)">
<pre class="code">TimeoutError: retrieve took longer than 10 s
  at search_kb (graph/retrieve.py:41)
  during node retrieve, step 3, checkpoint 1ef9a1f7</pre></div></div>
    </div>`;
  }
  function resumeSheet() {
    return sheet("Resume the run", "Thread 3f2a9c1e · interrupted at human_review", `
      <div class="alert" style="border-color: var(--by-color-border-subtle); background: var(--by-color-bg-inset)">${ic("info")}<div class="body"><span class="muted">The graph asked</span><span class="mono" style="white-space: normal">{"question": "Refund 129.90 EUR to the card ending 4417?", "options": ["approve", "reject", "edit"]}</span></div></div>
      <span class="segb" style="align-self: flex-start; height: var(--by-size-control-md)"><span class="sel">Resume with a value</span><span>Update state and continue</span><span>Go to node</span></span>
      <div class="field"><label>Value for interrupt()</label>
      ${monaco(['{ <span class="k">"action"</span>: <span class="s">"approve"</span>, <span class="k">"note"</span>: <span class="s">"duplicate capture confirmed"</span><span class="cursor"></span> }'], { cur: 0, tag: "JSON", style: "min-height: 64px" })}
      <span class="hint">Sent as <span class="mono">Command(resume=…)</span>. The options the graph listed are suggested.</span></div>
      ${fsec("Run options", false, "same assistant · stream values, updates, messages · multitask reject")}`,
      `${ic("play")}Resume`);
  }
  const ITEMS = [
    ["memory-01", "users › ana", '{"preference": "email", "language": "de"}', "2 days ago", "64 B"],
    ["memory-02", "users › ana", '{"note": "prefers refunds to card"}', "2 days ago", "41 B", true],
    ["profile", "users › ana", '{"tier": "gold", "since": "2021-04"}', "a week ago", "38 B"],
    ["memory-01", "users › minh", '{"preference": "chat"}', "today", "24 B"],
    ["faq-refunds", "kb › support", '{"text": "Refunds go to the card used…", "embedding": [384]}', "a month ago", "3.1 KiB"],
  ];
  function langgraphStore() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Store</h2><p class="pg-sub">agents-dev · namespace <b>users › ana</b> · 3 items</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b primary">${ic("add")}Put item</button></div></div>
      <div class="split" style="margin-top: var(--by-space-stack-md); border-top: 1px solid var(--by-color-border-subtle)">
        <div class="side" style="width: 220px; order: 0; border-inline-start: 0; border-inline-end: 1px solid var(--by-color-border-subtle); padding: var(--by-space-inset-sm); gap: 0">
          ${row(0, "All namespaces", { icon: "folder" })}${row(0, "kb", { chev: "open", icon: "folder" })}${row(1, "support", { icon: "folder", meta: "12" })}${row(0, "users", { chev: "open", icon: "folder" })}${row(1, "ana", { icon: "folder", meta: "3", sel: true })}${row(1, "minh", { icon: "folder", meta: "1" })}${row(1, "sofia", { icon: "folder", meta: "4" })}
        </div>
        <div class="main">
          <div class="sub-bar" style="border-bottom: 0; padding-top: var(--by-space-stack-md)"><div class="in" style="flex: 1">${ic("search")}<span class="t">Semantic query, e.g. "refund preferences"</span></div><div class="in mono" style="width: 200px"><span class="t">Filter {"tier": "gold"}</span></div><button class="b">Search</button></div>
          <div class="tbl-wrap"><table class="tbl" aria-label="Items"><thead><tr><th>Key</th><th>Value</th><th>Updated</th><th class="r">Size</th></tr></thead><tbody>
            ${ITEMS.filter((i) => i[1] === "users › ana").map(([k, , v, t, sz, s]) => `<tr${s ? ' class="sel"' : ""}><td><span class="idcell"><span class="mono">${k}</span>${s ? cp("Copy key", true) : ""}</span></td><td class="mono muted trunc" style="max-width: 300px">${esc(v)}</td><td>${t}</td><td class="r">${sz}</td></tr>`).join("")}
          </tbody></table></div>
        </div>
        <aside class="side" style="width: 340px">
          <div class="side-head"><h3 class="sec-t">memory-02 ${cp("Copy key")}</h3><p class="pg-sub">users › ana · created 2 days ago · updated 2 days ago</p></div>
<pre class="code">{
  <span class="k">"note"</span>: <span class="s">"prefers refunds to card"</span>
}</pre>
          <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b sm">${ic("code", "sm")}Edit</button><button class="b subtle sm">${ic("copy", "sm")}Copy value</button><button class="b subtle sm danger">${ic("delete", "sm")}Delete…</button></div>
        </aside>
      </div>
    </div>`;
  }

