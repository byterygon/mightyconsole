// A pod's Terminal (DOC-21 §8.3, mockup frames g-term, g-ended, g-forbidden, r-noexec): the
// Terminal (xterm.js) on `k8s.pods.exec` with a TTY, in the container the bar picks, running the
// command typed (bash when the image has it, else sh); exec has no user or working directory.
// The size follows the panel. Disconnect ends the exec; the exit code shows in the scrollback
// and the footer, and Reconnect starts another. Without `k8s.exec` Mightyconsole refuses before
// any call; the cluster's own refusal (RBAC) is worded apart.
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccessPage, useGateFor } from "@/app/access-ui";
import { liveTimeout } from "@/app/client";
import { type ExecWords, splitCommand, useExecSession } from "@/app/exec-session";
import { CopyButton, PageBar, PageFooter } from "@/app/page";
import { EmptyPart, ErrorState } from "@/app/states";
import { useActiveGate } from "@/app/while-active";
import { Button } from "@/components/ui/button";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Terminal, type TerminalHandle } from "@/components/ui/terminal";
import * as api from "@/gen/api";
import { ArrowClockwise, Dismiss, LockClosed, Play, WindowConsole } from "@/lib/icons";
import type { TabProps } from "../types";
import type { PodContainer } from "./model";

export interface TerminalPanelProps extends Pick<TabProps, "client" | "connId" | "note" | "active" | "profile"> {
  context: string;
  namespace: string;
  pod: string;
  containers: readonly PodContainer[];
  container: string;
  onContainer: (name: string) => void;
}

export function TerminalPanel({ client, connId, note, active, profile, context, namespace, pod, containers, container, onContainer }: TerminalPanelProps) {
  const { t } = useTranslation("k8s");
  const refusal = useGateFor("k8s.pods.exec", t(($) => $.terminal.what), profile, { namespace, context });
  const gate = useActiveGate(active);
  const terminal = useRef<TerminalHandle>(null);
  const [command, setCommand] = useState("");
  const words: ExecWords = { ended: t(($) => $.terminal.ended), exited: (code) => t(($) => $.terminal.exited, { code }), disconnected: t(($) => $.terminal.disconnected) };
  const { session, error, size, busy, connect: start, disconnect, onData, onResize } = useExecSession({ client, connId, note, gate, terminal, words });
  const connect = () =>
    start(({ terminalId, cols, rows }) =>
      client.k8s.pods.exec({ connId: connId ?? "", namespace, pod, container, command: splitCommand(command), cols, rows, terminalId }, liveTimeout(api.procedures.k8s.pods.exec)),
    );

  if (refusal) return <AccessPage refusal={refusal} title={t(($) => $.terminal.mayNot)} />;
  const runnable = containers.filter((c) => !c.init || c.state === "running");
  const chosen = containers.find((c) => c.name === container);
  if (chosen && chosen.state !== "running" && !busy) {
    return <EmptyPart icon={WindowConsole} title={t(($) => $.terminal.notRunning, { container, state: chosen.reason || chosen.state || "—" })} className="px-inset-lg" />;
  }
  // The cluster refused (RBAC): Mightyconsole would let the person, the cluster does not.
  if (error?.kind === "Forbidden" && !busy) {
    return (
      <EmptyState className="m-auto">
        <EmptyStateIcon>
          <Icon icon={LockClosed} />
        </EmptyStateIcon>
        <EmptyStateTitle render={<h2 />}>{t(($) => $.terminal.clusterRefused)}</EmptyStateTitle>
        <EmptyStateDescription>{t(($) => $.terminal.clusterRefusedLine, { message: error.title })}</EmptyStateDescription>
        <EmptyStateActions>
          <CopyButton value={error.title} what={t(($) => $.terminal.details)} />
          <Button appearance="secondary" onClick={connect}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.retry, { ns: "common" })}
          </Button>
        </EmptyStateActions>
      </EmptyState>
    );
  }
  const program = (splitCommand(command) ?? ["shell"])[0]!.split("/").pop() ?? "shell";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar aria-label={t(($) => $.terminal.options)} className="flex-nowrap pb-stack-sm">
        <Select
          aria-label={t(($) => $.pod.container)}
          size="small"
          items={Object.fromEntries(runnable.map((c) => [c.name, c.name]))}
          value={container}
          onValueChange={(v) => v && onContainer(v as string)}
          disabled={busy}
          className="w-auto shrink-0"
        >
          {runnable.map((c) => (
            <SelectItem key={c.name} value={c.name}>
              {c.name}
            </SelectItem>
          ))}
        </Select>
        <Input aria-label={t(($) => $.terminal.command)} size="small" value={command} onValueChange={setCommand} placeholder={t(($) => $.terminal.commandPlaceholder)} disabled={busy} className="min-w-0 flex-1 font-mono" />
        {busy ? (
          <Button size="small" appearance="secondary" onClick={disconnect}>
            <Icon icon={Dismiss} /> {t(($) => $.terminal.disconnect)}
          </Button>
        ) : session.state === "ended" ? (
          <Button size="small" appearance="primary" onClick={connect}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.terminal.reconnect)}
          </Button>
        ) : (
          <Button size="small" appearance="primary" onClick={connect} disabled={connId === null}>
            <Icon icon={Play} /> {t(($) => $.action.connect, { ns: "common" })}
          </Button>
        )}
      </PageBar>
      {error ? (
        <div className="px-inset-lg pb-stack-sm">
          <ErrorState error={error} onRetry={connect} />
        </div>
      ) : null}
      <Terminal ref={terminal} aria-label={t(($) => $.terminal.label, { program, container })} readOnly={!busy} onData={onData} onResize={onResize} className="min-h-0 flex-1 border-t border-border-subtle" />
      <PageFooter>
        <Icon icon={WindowConsole} />
        <span>
          {session.state === "idle"
            ? t(($) => $.terminal.idle, { program: command.trim() ? program : t(($) => $.terminal.bashOrSh), container })
            : session.state === "connecting"
              ? t(($) => $.terminal.connecting)
              : session.state === "open"
                ? t(($) => $.terminal.open, { program, cols: size.cols, rows: size.rows })
                : `${session.reason.charAt(0).toUpperCase()}${session.reason.slice(1)}`}
        </span>
        <span className="flex-1" />
        <span>{t(($) => $.terminal.audited)}</span>
      </PageFooter>
    </div>
  );
}
