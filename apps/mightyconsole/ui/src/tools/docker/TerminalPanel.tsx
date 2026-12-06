// A container's Terminal (Mightyconsole spec §10.4, TSK-81 mockup frame docker-terminal): the
// Terminal (xterm.js) on `docker.containers.exec` with a TTY. Before connecting, the bar sets the
// command (default: bash when the image has it, else sh), the user and the working directory.
// Keys go out through `term.write`, batched every 10 ms (spec §2.7); the size follows the panel
// through `term.resize`, debounced by 100 ms. Disconnect ends the exec; the exit code shows in the
// scrollback and the footer, and New session starts another in the same place.
import { useRef, useState } from "react";
import { type ExecWords, splitCommand, useExecSession } from "@/app/exec-session";
import { useActiveGate } from "@/app/while-active";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Terminal, type TerminalHandle } from "@/components/ui/terminal";
import { liveTimeout } from "@/app/client";
import { PageBar, PageFooter } from "@/app/page";
import { EmptyLine, ErrorState } from "@/app/states";
import * as api from "@/gen/api";
import { Add, Dismiss, Play, WindowConsole } from "@/lib/icons";
import type { TabProps } from "../types";

export { splitCommand };

/** The command the server runs when none is given (spec §10.4). */
export const DEFAULT_COMMAND = "/bin/sh -c 'command -v bash >/dev/null && exec bash || exec sh'";

const WORDS: ExecWords = { ended: "ended", exited: (code) => `exited with code ${code}`, disconnected: "disconnected" };

export interface TerminalPanelProps extends Pick<TabProps, "client" | "connId" | "note" | "active"> {
  container: string;
  running: boolean;
  /** The container's user and working dir, as placeholders. */
  defaultUser: string;
  defaultWorkdir: string;
}

export function TerminalPanel({ client, connId, note, container, running, defaultUser, defaultWorkdir, active }: TerminalPanelProps) {
  const gate = useActiveGate(active);
  const terminal = useRef<TerminalHandle>(null);
  const [command, setCommand] = useState("");
  const [user, setUser] = useState("");
  const [workdir, setWorkdir] = useState("");
  const { session, error, size, busy, connect: start, disconnect, onData, onResize } = useExecSession({ client, connId, note, gate, terminal, words: WORDS });
  const connect = () =>
    start(({ terminalId, cols, rows }) =>
      client.docker.containers.exec(
        { connId: connId ?? "", id: container, cmd: splitCommand(command), user: user.trim() || null, workdir: workdir.trim() || null, cols, rows, terminalId },
        liveTimeout(api.procedures.docker.containers.exec),
      ),
    );

  if (!running) return <EmptyLine>Not running: start {container} to open a terminal in it.</EmptyLine>;
  const program = (splitCommand(command) ?? ["shell"])[0]!.split("/").pop();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar aria-label="Exec options" className="flex-nowrap pb-stack-sm">
        <Input aria-label="Command" size="small" value={command} onValueChange={setCommand} placeholder={DEFAULT_COMMAND} disabled={busy} className="min-w-0 flex-1 font-mono" />
        <Input aria-label="User" size="small" value={user} onValueChange={setUser} placeholder={defaultUser || "image user"} disabled={busy} className="w-1/6 shrink-0" />
        <Input aria-label="Working directory" size="small" value={workdir} onValueChange={setWorkdir} placeholder={defaultWorkdir || "/"} disabled={busy} className="w-1/6 shrink-0 font-mono" />
        {busy ? (
          <Button size="small" appearance="secondary" onClick={disconnect}>
            <Icon icon={Dismiss} /> Disconnect
          </Button>
        ) : session.state === "ended" ? (
          <Button size="small" appearance="primary" onClick={connect}>
            <Icon icon={Add} /> New session
          </Button>
        ) : (
          <Button size="small" appearance="primary" onClick={connect} disabled={connId === null}>
            <Icon icon={Play} /> Connect
          </Button>
        )}
      </PageBar>
      {error ? (
        <div className="px-inset-lg pb-stack-sm">
          <ErrorState error={error} onRetry={connect} />
        </div>
      ) : null}
      <Terminal ref={terminal} aria-label={`Terminal, ${program} in ${container}`} readOnly={!busy} onData={onData} onResize={onResize} className="min-h-0 flex-1 border-t border-border-subtle" />
      <PageFooter>
        <Icon icon={WindowConsole} />
        <span>
          {session.state === "idle"
            ? `Not connected · Connect runs ${command.trim() ? program : "bash, or sh"} in ${container}`
            : session.state === "connecting"
              ? "Connecting…"
              : session.state === "open"
                ? `${program} · TTY ${size.cols}×${size.rows} · resized with the panel`
                : `${session.reason[0]!.toUpperCase()}${session.reason.slice(1)}`}
        </span>
        <span className="flex-1" />
        <span>Ctrl+Shift+C / V copy and paste</span>
      </PageFooter>
    </div>
  );
}
