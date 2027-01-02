// The settings of one request (TSK-397; mockup api-request p-settings). They count for the next send
// and are saved with the request. The certificate check is not among them: it stays on.
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiItemDraft } from "@/gen/api";
import { DEFAULTS, MAX_REDIRECTS, MAX_TIMEOUT_S, withSettings, withTimeout } from "./settings";
import { goodNames, isWebsocket, namesOf, websocketOf } from "./websocket";

export function SettingsPanel({ draft, onChange, envName, mayReconnect }: { draft: ApiItemDraft; onChange: (draft: ApiItemDraft) => void; envName: string | undefined; /** A GET without scripts, to an environment that is not protected. */ mayReconnect: boolean }) {
  const { t } = useTranslation("api");
  const id = useId();
  const set = draft.settings ?? {};
  const follow = set.followRedirects ?? DEFAULTS.followRedirects;
  const ws = isWebsocket(draft);
  const row = (key: string, label: string, control: ReactNode, line?: string) => (
    <div className="flex items-center gap-inline-xl">
      <span id={`${id}-${key}`} className="w-field shrink-0">
        {label}
      </span>
      <span className="flex w-field shrink-0">{control}</span>
      <span className="text-caption-1 text-fg-muted">{line}</span>
    </div>
  );
  return (
    <div className="flex max-w-panel-xl flex-col gap-stack-md text-body-1">
      {ws ? <Subprotocols names={websocketOf(draft).subprotocols} onChange={(subprotocols) => onChange({ ...draft, websocket: { ...websocketOf(draft), subprotocols } })} /> : null}
      {draft.body?.graphql
        ? row(
            "method",
            t(($) => $.graphql.method),
            <ToggleGroup aria-label={t(($) => $.graphql.method)} size="small" value={[draft.method === "GET" ? "GET" : "POST"]} onValueChange={(v) => v[0] && onChange({ ...draft, method: String(v[0]) })}>
              <ToggleGroupItem value="POST">POST</ToggleGroupItem>
              <ToggleGroupItem value="GET">GET</ToggleGroupItem>
            </ToggleGroup>,
            t(($) => $.graphql.methodLine),
          )
        : null}
      {row("timeout", t(($) => $.settings.timeout), <NumberInput size="small" className="w-field" aria-label={t(($) => $.settings.timeout)} min={1} max={MAX_TIMEOUT_S} value={(draft.timeoutMs ?? DEFAULTS.timeoutMs) / 1000} onValueChange={(s) => onChange(withTimeout(draft, (s ?? DEFAULTS.timeoutMs / 1000) * 1000))} />, t(($) => $.settings.timeoutLine, { max: MAX_TIMEOUT_S }))}
      {ws ? null : row("follow", t(($) => $.settings.follow), <Switch aria-labelledby={`${id}-follow`} checked={follow} onCheckedChange={(followRedirects) => onChange(withSettings(draft, { followRedirects }))} />, t(($) => $.settings.followLine))}
      {ws ? null : row("most", t(($) => $.settings.most), <NumberInput size="small" className="w-field" aria-label={t(($) => $.settings.most)} min={1} max={MAX_REDIRECTS} disabled={!follow} value={set.maxRedirects ?? DEFAULTS.maxRedirects} onValueChange={(n) => onChange(withSettings(draft, { maxRedirects: n ?? DEFAULTS.maxRedirects }))} />)}
      {row("encode", t(($) => $.settings.encode), <Switch aria-labelledby={`${id}-encode`} checked={set.encodeUrl ?? true} onCheckedChange={(encodeUrl) => onChange(withSettings(draft, { encodeUrl }))} />, t(($) => $.settings.encodeLine))}
      {row("cookies", t(($) => $.settings.cookies), <Switch aria-labelledby={`${id}-cookies`} checked={set.cookies ?? true} onCheckedChange={(cookies) => onChange(withSettings(draft, { cookies }))} />, envName ? t(($) => $.settings.cookiesLine, { env: envName }) : undefined)}
      {ws ? null : row("reconnect", t(($) => $.settings.reconnect), <Switch aria-labelledby={`${id}-reconnect`} checked={set.reconnect === true} onCheckedChange={(reconnect) => onChange(withSettings(draft, { reconnect }))} />, set.reconnect && !mayReconnect ? t(($) => $.settings.reconnectNot) : t(($) => $.settings.reconnectLine))}
    </div>
  );
}

/** The subprotocols a WebSocket offers, in one field: what it cannot take is said here, before the server does. */
function Subprotocols({ names, onChange }: { names: string[]; onChange(names: string[]): void }) {
  const { t } = useTranslation("api");
  const id = useId();
  // As typed, until the names are others than it says.
  const [typed, setTyped] = useState("");
  const text = namesOf(typed).join() === names.join() ? typed : names.join(", ");
  const wrong = !goodNames(names);
  return (
    <div className="flex items-center gap-inline-xl">
      <label htmlFor={id} className="w-field shrink-0">
        {t(($) => $.websocket.subprotocols)}
      </label>
      <Input id={id} size="small" className="min-w-0 flex-1 font-mono" autoComplete="off" spellCheck={false} aria-invalid={wrong || undefined} aria-describedby={`${id}-line`} value={text} onValueChange={(next) => (setTyped(next), onChange(namesOf(next)))} />
      <span id={`${id}-line`} className={`min-w-0 flex-1 text-caption-1 ${wrong ? "text-danger-fg" : "text-fg-muted"}`}>
        {wrong ? t(($) => $.websocket.subprotocolsWrong) : t(($) => $.websocket.subprotocolsLine)}
      </span>
    </div>
  );
}
