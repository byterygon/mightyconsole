// `echo`, the sample tool of the foundation (TSK-79): the UI half of the server's echo tool. It
// shows every part of a ToolModule a real tool fills: a versioned profile schema with a secret, a
// connection form, a resource tree under a connected profile, and two tab kinds: a request
// (`echo.ping`, Mod+Enter sends) and a live view (`echo.ticks`: a stream with credits, Live badge,
// Pause, Stop, Clear, Restart). Since TSK-80 it also serves the messaging core's test backend: the
// Messages and Composer tabs (messages.tsx) on the topic `echo` of `echo.messages.*`.
import { SecretControl } from "@/app/secret-control";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@/components/ui/toolbar";
import { liveTimeout } from "@/app/client";
import { placeRoute } from "@/app/router";
import { useActiveGate } from "@/app/while-active";
import { EmptyPart, ErrorState, LiveBadge } from "@/app/states";
import * as api from "@/gen/api";
import { ArrowUp as Send, Braces, Edit, Flash, List, Pause, Play, Stop, Subtract } from "@/lib/icons";
import { ComposeTab, MessagesTab } from "./messages";
import type { ConnectionFormProps, DescribedError, LiveState, ProfileSchema, TabProps, ToolModule } from "../types";
import { HintLabel } from "@/app/form-parts";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { greeting: "" }, secrets: {}, extras: {} }),
  validate(record) {
    const errors: Record<string, string> = {};
    const greeting = record.fields["greeting"];
    if (greeting !== undefined && typeof greeting !== "string") errors["greeting"] = i18n.t(($) => $.profile.notText, { ns: "echo" });
    else if (typeof greeting === "string" && greeting.length > 200) errors["greeting"] = i18n.t(($) => $.profile.tooLong, { ns: "echo", max: 200 });
    return errors;
  },
  typing: (fields) => (typeof fields["greeting"] === "string" && fields["greeting"].length > 200 ? { greeting: i18n.t(($) => $.profile.tooLong, { ns: "echo", max: 200 }) } : {}),
  migrations: {},
};

function ConnectionForm({ fields, secrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("echo");
  const token = secrets["token"];
  return (
    <>
      <Field invalid={errors["greeting"] !== undefined}>
        <HintLabel hint={t(($) => $.profile.greetingHint)}>{t(($) => $.profile.greeting)}</HintLabel>
        <Input value={typeof fields["greeting"] === "string" ? fields["greeting"] : ""} onValueChange={(v) => onFields({ greeting: v })} disabled={disabled} />
        {errors["greeting"] ? <FieldError match>{errors["greeting"]}</FieldError> : null}
      </Field>
      <Field>
        <HintLabel hint={t(($) => $.profile.tokenHint)}>{t(($) => $.profile.token)}</HintLabel>
        <SecretControl secretKey="token" noun={t(($) => $.profile.tokenNoun)} value={typeof token === "string" ? token : ""} onValueChange={(v) => onSecrets({ token: v })} disabled={disabled} />
      </Field>
    </>
  );
}

/** `echo.ping`: a text, Send (Mod+Enter), the answer. */
function PingTab({ connId, client, useTabActions, note }: TabProps) {
  const { t } = useTranslation("echo");
  const [text, setText] = useState("hello");
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (connId === null) return;
    setBusy(true);
    setError(null);
    try {
      const out = await client.echo.ping({ connId, text });
      setAnswer(`${out.greeting}: ${out.text}`);
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };
  useTabActions({ primary: () => void send() });
  return (
    <div data-testid="echo-ping" className="flex min-h-0 flex-1 flex-col">
      <Toolbar aria-label={t(($) => $.ping.actions)}>
        <ToolbarGroup>
          <ToolbarButton render={<Button appearance="primary" loading={busy} />} onClick={() => void send()}>
            <Icon icon={Send} /> {t(($) => $.action.send, { ns: "common" })}
          </ToolbarButton>
        </ToolbarGroup>
      </Toolbar>
      <div className="flex flex-col gap-stack-md p-inset-md">
        <Field>
          <FieldLabel>{t(($) => $.ping.text)}</FieldLabel>
          <Input value={text} onValueChange={setText} />
        </Field>
        {error ? <ErrorState error={error} onRetry={() => void send()} /> : answer === null ? <EmptyPart icon={Send} title={t(($) => $.ping.empty)} /> : <output className="text-body-1 text-fg">{answer}</output>}
      </div>
    </div>
  );
}

/** One line of `echo.ticks` (the server's `EchoTick`; chunk lines are not in the generated API). */
interface EchoTick {
  seq: number;
}

/** Rows a ticks view keeps on screen. */
const MAX_ROWS = 200;

/** `echo.ticks`: a live view. Pausing stops pulling chunks, so the server stops at its credits. */
function TicksTab({ tab, connId, client, useTabActions, onLive, note, active }: TabProps) {
  const { t } = useTranslation("echo");
  const gate = useActiveGate(active);
  const [rows, setRows] = useState<number[]>([]);
  const [live, setLive] = useState<LiveState | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const run = useRef<{ cancel(): void; pause(on: boolean): void; paused(): boolean } | null>(null);
  const lastSeq = useRef(-1);

  const report = (next: LiveState | null) => {
    setLive(next);
    onLive(next);
  };

  const start = () => {
    if (connId === null || run.current !== null) return;
    setError(null);
    const call = client.echo.ticks({ connId, streamId: crypto.randomUUID(), intervalMs: 200, count: null }, liveTimeout(api.procedures.echo.ticks));
    const iterator = call.chunks()[Symbol.asyncIterator]();
    let paused = false;
    let resume: (() => void) | null = null;
    let received = 0;
    let since = Date.now();
    const decoder = new TextDecoder();
    run.current = {
      cancel: () => {
        call.cancel();
        resume?.();
      },
      pause: (on) => {
        paused = on;
        if (!on) resume?.();
        report(on ? { status: "paused", buffered: rows.length } : { status: "live" });
      },
      paused: () => paused,
    };
    report({ status: "live" });
    void (async () => {
      try {
        for (;;) {
          if (paused) await new Promise<void>((r) => (resume = r));
          resume = null;
          // Hidden (TSK-107): no further pull, so the server stops at its credits.
          await gate.idle();
          const next = await iterator.next();
          if (next.done) break;
          for (const line of decoder.decode(next.value).split("\n")) {
            if (line === "") continue;
            const tick = JSON.parse(line) as EchoTick;
            lastSeq.current = tick.seq;
            received++;
            setRows((r) => [tick.seq, ...r].slice(0, MAX_ROWS));
          }
          const elapsed = (Date.now() - since) / 1000;
          if (elapsed >= 1 && !paused) {
            report({ status: "live", ratePerSec: received / elapsed });
            received = 0;
            since = Date.now();
          }
        }
        await call.result;
        report({ status: "ended", reason: "done" });
      } catch (e) {
        const d = note(e);
        if (d.code === "Cancelled") report({ status: "ended", reason: "stopped" });
        else {
          setError(d);
          report({ status: "ended", reason: d.title });
        }
      } finally {
        run.current = null;
      }
    })();
  };

  const stop = () => run.current?.cancel();
  const pause = () => run.current?.pause(!run.current.paused());
  const clear = () => setRows([]);
  useTabActions({ primary: start, stop, pause, clear });
  useEffect(() => () => run.current?.cancel(), []);
  // The handle went away (disconnect, server lost): the stream ended with it.
  useEffect(() => {
    if (connId === null) run.current?.cancel();
  }, [connId]);

  const running = live?.status === "live" || live?.status === "paused";
  return (
    <div data-testid="echo-ticks" className="flex min-h-0 flex-1 flex-col">
      <Toolbar aria-label={t(($) => $.ticks.actions, { title: tab.title })}>
        <ToolbarGroup>
          <ToolbarButton render={<Button appearance="primary" disabled={running} />} onClick={start}>
            <Icon icon={Play} /> {live?.status === "ended" ? t(($) => $.action.restart, { ns: "common" }) : t(($) => $.action.start, { ns: "common" })}
          </ToolbarButton>
          <ToolbarButton render={<Button appearance="secondary" disabled={!running} />} onClick={pause}>
            <Icon icon={live?.status === "paused" ? Play : Pause} /> {live?.status === "paused" ? t(($) => $.action.resume, { ns: "common" }) : t(($) => $.action.pause, { ns: "common" })}
          </ToolbarButton>
          <ToolbarButton render={<Button appearance="secondary" disabled={!running} />} onClick={stop}>
            <Icon icon={Stop} /> {t(($) => $.action.stop, { ns: "common" })}
          </ToolbarButton>
          <ToolbarSeparator />
          <ToolbarButton render={<Button appearance="subtle" />} onClick={clear}>
            <Icon icon={Subtract} /> {t(($) => $.action.clear, { ns: "common" })}
          </ToolbarButton>
        </ToolbarGroup>
        {live ? <LiveBadge live={live} unit={t(($) => $.ticks.rate)} /> : null}
      </Toolbar>
      {error ? <ErrorState error={error} onRetry={start} /> : null}
      {rows.length === 0 ? (
        <EmptyPart icon={List} title={running ? t(($) => $.ticks.waiting) : t(($) => $.ticks.empty)} />
      ) : (
        <ol aria-label={t(($) => $.ticks.list)} className="min-h-0 flex-1 overflow-auto p-inset-sm font-mono text-code text-fg">
          {rows.map((seq) => (
            <li key={seq}>{t(($) => $.ticks.tick, { seq })}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

type EchoTab = "ping" | "ticks" | "messages" | "compose";

/** A tab kind's name, in the UI's language when it is asked (the shell asks at render). */
function tabName(tab: EchoTab): string {
  switch (tab) {
    case "ping":
      return i18n.t(($) => $.tab.ping, { ns: "echo" });
    case "ticks":
      return i18n.t(($) => $.tab.ticks, { ns: "echo" });
    case "messages":
      return i18n.t(($) => $.tab.messages, { ns: "echo" });
    case "compose":
      return i18n.t(($) => $.tab.compose, { ns: "echo" });
  }
}

/**
 * "Ping · local": the title a new tab is stored with. The strip shows the tab's name at render
 * (renderTitle); it adds the profile only where two tabs would read the same (DOC-21 §3.2).
 */
function tabTitle(tab: EchoTab, profile: string): string {
  return i18n.t(($) => $.tab.title, { ns: "echo", tab: tabName(tab), profile });
}

export const echoTool: ToolModule = {
  id: "echo",
  label: "Echo",
  icon: Braces,
  // The sample tool: no mark, and last in the navigation.
  category: "Other",
  order: 1000,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "echo" });
  },
  profile,
  ConnectionForm,
  sidebarTree: ({ profile: p }) => [
    { id: `${p.id}/ping`, label: tabName("ping"), icon: <Icon icon={Send} />, open: { kind: "echo.ping", params: {}, title: tabTitle("ping", p.name) } },
    { id: `${p.id}/ticks`, label: tabName("ticks"), icon: <Icon icon={Flash} />, open: { kind: "echo.ticks", params: {}, title: tabTitle("ticks", p.name) } },
    { id: `${p.id}/messages`, label: tabName("messages"), icon: <Icon icon={List} />, open: { kind: "echo.messages", params: {}, title: tabTitle("messages", p.name) } },
    { id: `${p.id}/compose`, label: tabName("compose"), icon: <Icon icon={Edit} />, open: { kind: "echo.compose", params: {}, title: tabTitle("compose", p.name) } },
  ],
  // DOC-21 §3.7: /echo/<profile>/ping, …/ticks, …/messages, …/compose.
  // The tree that follows the tab (DOC-21 §3.2.1): each tab kind has its own node.
  nodeOfTab: ({ kind }, p) => [`${p.id}/${({ "echo.ping": "ping", "echo.ticks": "ticks", "echo.messages": "messages", "echo.compose": "compose" } as Record<string, string>)[kind] ?? "ping"}`],
  tabKinds: {
    "echo.ping": { title: () => tabName("ping"), renderTitle: () => tabName("ping"), Component: PingTab, href: () => ({ path: "ping" }) },
    "echo.ticks": { title: () => tabName("ticks"), renderTitle: () => tabName("ticks"), Component: TicksTab, href: () => ({ path: "ticks" }) },
    "echo.messages": { title: () => tabName("messages"), renderTitle: () => tabName("messages"), Component: MessagesTab, href: () => ({ path: "messages" }) },
    "echo.compose": { title: () => tabName("compose"), renderTitle: () => tabName("compose"), Component: ComposeTab, href: () => ({ path: "compose" }) },
  },
  routes: (parent) => [
    placeRoute(parent, "ping", () => tabName("ping"), () => ({ kind: "echo.ping", params: {} })),
    placeRoute(parent, "ticks", () => tabName("ticks"), () => ({ kind: "echo.ticks", params: {} })),
    placeRoute(parent, "messages", () => tabName("messages"), () => ({ kind: "echo.messages", params: {} })),
    placeRoute(parent, "compose", () => tabName("compose"), () => ({ kind: "echo.compose", params: {} })),
  ],
  actions: [],
  async connect(client, record) {
    const out = await client.echo.connect({ profileId: record.id });
    return { connId: out.connId };
  },
  async disconnect(client, connId) {
    await client.echo.disconnect({ connId });
  },
};
