// Contract run of {name} (DOC-39 §6; mockup c-start): which endpoints of the spec are sent, each once,
// and where. Only those that read are ticked at first; one that needs a value nothing gives cannot be.
import { type FormEvent, memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { useFormMarks } from "@/app/form-parts";
import { describeError } from "@/app/messages";
import { ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { ApiContractEndpoint, ApiContractPlan, ApiContractSource } from "@/gen/api";
import { cn } from "@/lib/cn";
import { Play } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError } from "../types";
import { Method } from "./method";
import { EnvName } from "./page-parts";
import { environmentsOf } from "./profile";
import { needsOf, reads, startContract } from "./runs";
import { NotSent, useRunStops } from "./SendStops";
import { useApiState } from "./state";

export interface ContractSheetProps {
  client: MightyClient;
  connId: string;
  profile: ProfileRecord;
  /** The endpoints and environment of a run to look at again. */
  preset?: { environment: string; requests: readonly string[] } | undefined;
  onClose(): void;
  onStarted(runId: string): void;
}

export function ContractSheet({ client, connId, profile, preset, onClose, onStarted }: ContractSheetProps) {
  const { t } = useTranslation("api");
  const { prefs } = useApiState(connId);
  const writeRefused = useGateFor("api.runs.startWrite", t(($) => $.send.refusal), profile);
  const envs = environmentsOf(profile.fields);
  const [envId, setEnvId] = useState(preset && envs.some((e) => e.id === preset.environment) ? preset.environment : (prefs?.activeEnvironment ?? envs[0]?.id ?? ""));
  const env = envs.find((e) => e.id === envId);
  const stops = useRunStops(connId, profile, envId);
  const [plan, setPlan] = useState<ApiContractPlan | null>(null);
  const [unread, setUnread] = useState<DescribedError | null>(null);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(form);
  const load = async () => {
    setUnread(null);
    try {
      const next = await client.api.runs.contractPlan({ connId });
      setPlan(next);
      setOn(new Set(preset ? preset.requests : next.endpoints.filter(reads).map((e) => e.key)));
    } catch (e) {
      setUnread(describeError(e));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);

  const readsOnly = env?.protected === true || writeRefused !== null;
  const all = plan?.endpoints ?? [];
  const chosen = all.filter((e) => on.has(e.key) && e.needs.length === 0 && (!readsOnly || reads(e)));
  const ticks = new Set(chosen);
  const toggle = useCallback((key: string, ticked: boolean) => setOn((was) => new Set(ticked ? [...was, key] : [...was].filter((k) => k !== key))), []);
  const errors = chosen.length === 0 ? { endpoints: t(($) => $.contract.chooseOne) } : {};
  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !plan || !marks.press(errors)) return;
    setBusy(true);
    setError(null);
    try {
      const run = await stops.through((said) => startContract(client, connId, { environment: envId, name: profile.name, endpoints: chosen, keepBodies: prefs?.historyBodies === true, ...said }), stops.hostsOf());
      if (run === null) return setBusy(false);
      onStarted(run);
      onClose();
    } catch (err) {
      const d = describeError(err);
      setError(d.code === "Conflict" ? { ...d, title: t(($) => $.run.busy) } : d);
      setBusy(false);
    }
  };
  const none = marks.has("endpoints") && chosen.length === 0;
  return (
    <Sheet open size="md" onOpenChange={(open) => !open && !busy && onClose()}>
      <SheetContent>
        <form ref={form} className="contents" onSubmit={(e) => void start(e)}>
          <SheetHeader>
            <SheetTitle className="truncate" title={profile.name}>
              {t(($) => $.contract.of, { name: profile.name })}
            </SheetTitle>
            <SheetDescription>{t(($) => $.contract.line)}</SheetDescription>
          </SheetHeader>
          <SheetBody className="flex flex-col gap-stack-lg">
            {env?.protected ? (
              <Alert intent="warning" data-testid="run-protected">
                <AlertTitle>{t(($) => $.run.protectedTitle, { name: env.name })}</AlertTitle>
                <AlertDescription>{t(($) => $.contract.protectedLine)}</AlertDescription>
              </Alert>
            ) : writeRefused && !all.every(reads) ? (
              <Alert intent="info">
                <AlertTitle>{t(($) => $.run.readOnlyTitle)}</AlertTitle>
                <AlertDescription>{t(($) => $.run.readOnlyLine)}</AlertDescription>
              </Alert>
            ) : null}
            {unread ? <ErrorState error={unread} onRetry={() => void load()} /> : null}
            {!plan && !unread ? <LoadingRows label={t(($) => $.contract.loading)} /> : null}
            {plan ? (
              <div role="group" aria-labelledby="contract-endpoints" aria-describedby={none ? "contract-none" : undefined} className="flex flex-col gap-stack-xs">
                <div className="flex items-center gap-inline-sm">
                  <span id="contract-endpoints" className="text-body-1-strong">
                    {t(($) => $.contract.endpoints)}
                  </span>
                  <span className="text-caption-1 text-fg-muted">{t(($) => $.contract.chosen, { n: chosen.length, m: all.length })}</span>
                </div>
                <div className="max-h-panel-md overflow-auto rounded-md border border-border-subtle">
                  {all.map((e) => (
                    <EndpointRow key={e.key} endpoint={e} ticked={ticks.has(e)} held={readsOnly && !reads(e)} invalid={none} onToggle={toggle} />
                  ))}
                  {all.length === 0 ? <p className="p-inset-sm text-body-1 text-fg-muted">{t(($) => $.contract.noEndpoints)}</p> : null}
                </div>
                {none ? (
                  <p id="contract-none" role="alert" className="text-caption-1 text-danger-fg">
                    {errors.endpoints}
                  </p>
                ) : null}
                <div className="flex gap-inline-xs">
                  <Button size="small" appearance="subtle" onClick={() => setOn(new Set([...on, ...all.filter(reads).map((e) => e.key)]))}>
                    {t(($) => $.contract.allReads)}
                  </Button>
                  <Button size="small" appearance="subtle" onClick={() => setOn(new Set())}>
                    {t(($) => $.contract.clear)}
                  </Button>
                </div>
              </div>
            ) : null}
            <Field>
              <FieldLabel>{t(($) => $.request.environment)}</FieldLabel>
              <Select aria-label={t(($) => $.request.environment)} items={envs.map((e) => ({ value: e.id, label: <EnvName env={e} id={e.id} /> }))} value={envId || null} onValueChange={(id) => id && setEnvId(String(id))}>
                {envs.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    <EnvName env={e} id={e.id} />
                  </SelectItem>
                ))}
              </Select>
            </Field>
            {error ? (
              <NotSent error={error} client={client} variables={stops.variables} />
            ) : null}
          </SheetBody>
          <SheetFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy || (!plan && !unread)}>
              <Icon icon={Play} /> {t(($) => $.contract.go, { count: chosen.length })}
            </Button>
          </SheetFooter>
        </form>
        {stops.dialog}
      </SheetContent>
    </Sheet>
  );
}

/** Drawn again only when it changes: a spec can have a thousand. */
const EndpointRow = memo(function EndpointRow({ endpoint: e, ticked, held, invalid, onToggle }: { endpoint: ApiContractEndpoint; ticked: boolean; held: boolean; invalid: boolean; onToggle(key: string, ticked: boolean): void }) {
  const { t } = useTranslation("api");
  const from: Record<ApiContractSource, string> = { mine: t(($) => $.contract.mine), sample: t(($) => $.contract.sample), example: t(($) => $.contract.example), schema: t(($) => $.contract.schema) };
  const off = e.needs.length > 0 ? needsOf(e.needs) : held ? t(($) => $.run.writes) : null;
  return (
    <label data-endpoint={e.key} className={cn("flex min-w-0 items-center gap-inline-sm border-b border-border-subtle px-inset-sm py-inset-xs text-body-1 last:border-b-0", !ticked && "text-fg-muted")}>
      <Checkbox size="small" checked={ticked} disabled={off !== null} aria-invalid={(invalid && off === null) || undefined} onCheckedChange={(v) => onToggle(e.key, v)} />
      <Method method={e.method} />
      <span className="min-w-0 flex-1 truncate font-mono text-code" title={e.path}>
        {e.path}
      </span>
      <span className="max-w-1/2 shrink-0 truncate text-caption-1 text-fg-muted" title={off ?? e.name}>
        {off ?? from[e.source]}
      </span>
    </label>
  );
});
