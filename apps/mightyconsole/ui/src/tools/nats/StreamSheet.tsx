// Create or edit a stream (§6.3 "Stream form", §6.4; mockup frame nats-stream-form): name,
// subjects as tags, storage, retention, then Limits open and Replication and Options folded with
// their values. On edit, what the server cannot change after creation is read only with a lock
// and says so. The server's error marks the field it names and keeps the rest of the form.
import { useSheetGuard } from "@/app/leave-guard";
import { useEffect, useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { JsonView } from "@/app/json-view";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import { Fold, Required } from "@/app/form-parts";
import type { NatsStreamConfig, NatsStreamInfo } from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Code, LockClosed, Save } from "@/lib/icons";
import { SubjectsInput } from "./SubjectsInput";
import { EMPTY_STREAM, FIXED_AFTER_CREATE, SERVER_LABEL, configOf, draftField, draftOf, publishingLine, streamErrors, type StreamDraft, type StreamField } from "./stream-form";
import { levelReason, useServerLevel, type NatsVersion } from "./api-level";
import { HintLabel } from "@/app/form-parts";
import { useTranslation } from "react-i18next";

export interface StreamSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The stream being edited; absent to create one. */
  stream?: NatsStreamConfig;
  profileName: string;
  connId: string;
  client: MightyClient;
  onSaved(info: NatsStreamInfo): void;
}

function Locked({ on }: { on: boolean }) {
  const { t } = useTranslation("nats");
  return on ? <Icon icon={LockClosed} size="sm" className="text-fg-muted" aria-label={t(($) => $.streamForm.fixed)} /> : null;
}

export function StreamSheet({ open, onOpenChange, stream, profileName, connId, client, onSaved }: StreamSheetProps) {
  const { t } = useTranslation("nats");
  const editing = stream !== undefined;
  const [d, setD] = useState<StreamDraft>(EMPTY_STREAM);
  const releaseGuard = useSheetGuard(open, d);
  const level = useServerLevel(client, connId, open);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: StreamField | null } | null>(null);
  const [asJson, setAsJson] = useState(false);
  useEffect(() => {
    if (!open) return;
    setD(stream ? draftOf(stream) : EMPTY_STREAM);
    setTried(false);
    setServer(null);
    setAsJson(false);
  }, [open, stream]);
  const set = (patch: Partial<StreamDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer((s) => (s && s.field && s.field in patch ? null : s));
  };
  const errors = streamErrors(d);
  const fixed = (f: StreamField) => editing && FIXED_AFTER_CREATE.includes(f);
  const errorOf = (f: StreamField): string | null => (server?.field === f ? server.title : tried ? (errors[f] ?? null) : null);
  const config = configOf(d, stream);

  const save = async () => {
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    setServer(null);
    try {
      const info = editing ? await client.nats.js.streams.update({ connId, config }) : await client.nats.js.streams.create({ connId, config });
      releaseGuard();
      onSaved(info);
      onOpenChange(false);
    } catch (e) {
      const err = describeError(e);
      setServer({ title: err.title, field: draftField(err.field) });
    } finally {
      setBusy(false);
    }
  };

  const limitsLine = [d.maxBytes && t(($) => $.streamForm.line.bytes, { value: d.maxBytes }), d.maxMessages && t(($) => $.streamForm.line.messages, { value: d.maxMessages }), d.maxAge && t(($) => $.streamForm.line.age, { value: d.maxAge }), t(($) => $.streamForm.line.discard, { value: d.discard })].filter(Boolean).join(" · ");
  const replicaCount = d.replicas || "1";
  const replicationLine = t(($) => $.streamForm.line.replication, { replicas: t(($) => $.streamForm.line.replicas, { count: replicaCount === "1" ? 1 : 2, n: replicaCount }), window: d.duplicateWindow || t(($) => $.streamForm.line.defaultWindow) });
  const onOff = (on: boolean) => (on ? t(($) => $.value.on) : t(($) => $.value.off));
  const optionsLine = [
    t(($) => $.streamForm.line.directGet, { state: onOff(d.allowDirect) }),
    t(($) => $.streamForm.line.rollup, { state: onOff(d.allowRollup) }),
    t(($) => $.streamForm.line.denyDelete, { state: onOff(d.denyDelete) }),
    t(($) => $.streamForm.line.denyPurge, { state: onOff(d.denyPurge) }),
    d.compression === "s2" ? t(($) => $.value.s2Compression) : t(($) => $.value.noCompression),
  ].join(" · ");

  // Message TTL cannot be turned off once on (DOC-21 OQ 144, checked in the lab: 10052).
  const ttlLocked = editing && stream.allowMessageTtl;
  // A counter stream needs limits retention and discard old and rules out TTL and schedules (10052).
  const counter = d.allowCounter;
  const ttlBlocked = !ttlLocked && counter;
  const ttlLine = d.allowMessageTtl ? (d.subjectDeleteMarkerTtl ? t(($) => $.streamForm.line.ttlMarker, { marker: d.subjectDeleteMarkerTtl }) : t(($) => $.streamForm.line.ttlOn)) : t(($) => $.streamForm.line.ttlOff);

  const serverLabels = Object.entries(stream?.metadata ?? {}).filter(([key]) => SERVER_LABEL.test(key));
  const advanced: readonly [StreamField, boolean][] = [
    ["metadata", d.metadata.length > 0],
    ["transformDestination", d.transformDestination !== ""],
    ["republishDestination", d.republishDestination !== ""],
    ["placementCluster", d.placementCluster !== "" || d.placementTags.length > 0],
    ["consumerInactiveThreshold", d.consumerInactiveThreshold !== ""],
    ["consumerMaxAckPending", d.consumerMaxAckPending !== ""],
    // The server's 1 for a stream made without one says nothing.
    ["firstSequence", Number(d.firstSequence) > 1],
  ];
  const advancedNames: Partial<Record<StreamField, string>> = {
    metadata: t(($) => $.streamForm.metadata),
    transformDestination: t(($) => $.streamForm.subjectTransform),
    republishDestination: t(($) => $.streamForm.republish),
    placementCluster: t(($) => $.streamForm.placement),
    consumerInactiveThreshold: t(($) => $.streamForm.inactiveThreshold),
    consumerMaxAckPending: t(($) => $.streamForm.maxAckPending),
    firstSequence: t(($) => $.streamForm.firstSequence),
  };
  const advancedLine = advanced.filter(([, on]) => on).map(([f]) => advancedNames[f]).join(" · ") || t(($) => $.connection.none);
  const advancedWrong = advanced.some(([f]) => errorOf(f) !== null);

  const text = (f: StreamField, label: string, placeholder: string, description?: string, readOnly = false) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>
        {label} <Locked on={readOnly} />
      </FieldLabel>
      <Input value={d[f] as string} onValueChange={(v) => set({ [f]: v } as Partial<StreamDraft>)} placeholder={placeholder} readOnly={readOnly} autoComplete="off" spellCheck={false} className="font-mono" />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );
  const toggle = (f: "allowDirect" | "allowRollup" | "denyDelete" | "denyPurge" | "discardNewPerSubject" | "republishHeadersOnly", label: string, description: string, disabled = false) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>
        <Switch checked={d[f]} onCheckedChange={(v) => set({ [f]: v } as Partial<StreamDraft>)} disabled={disabled} /> {label}
      </FieldLabel>
      <FieldDescription>{description}</FieldDescription>
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );

  // Schedules: one way (10052), and NATS refuses them with discard new, with sources and on a counter stream.
  const schedulesLocked = editing && stream.allowSchedules;
  // A reason never traps a switch that is on: it can always be turned off before Save.
  const schedulesWhy = schedulesLocked ? t(($) => $.streamForm.schedulesLocked) : d.allowSchedules ? null : counter ? t(($) => $.streamForm.notWithCounter) : d.discard === "new" ? t(($) => $.streamForm.schedulesNotWithDiscardNew) : editing && stream.sources.length > 0 ? t(($) => $.streamForm.schedulesNotWithSources) : null;
  // A switch of NATS 2.12 or 2.14: off with the version below the server's level (DOC-21 OQ 156), never hidden.
  const flag = (f: "allowCounter" | "allowSchedules" | "allowAtomic" | "allowBatched", need: NatsVersion, label: string, description: string, hint: string, blocked: string | null = null, locked = false, extra: ReactNode = null) => {
    const why = (locked ? blocked : null) ?? levelReason(need, level, profileName) ?? blocked;
    return (
      <Field invalid={errorOf(f) !== null}>
        <HintLabel hint={hint} about={label}>
          <Switch
            checked={d[f]}
            onCheckedChange={(v) => set(f === "allowCounter" && v ? { allowCounter: true, retention: "limits", discard: "old", allowMessageTtl: false, allowSchedules: false } : ({ [f]: v } as Partial<StreamDraft>))}
            disabled={why !== null}
          />{" "}
          {label}{" "}
          <Badge title={t(($) => $.level.badge, { version: need })} className="font-mono">
            {need}
          </Badge>{" "}
          <Locked on={locked} />
        </HintLabel>
        <FieldDescription>{why ?? description}</FieldDescription>
        {extra}
        {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
      </Field>
    );
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{editing ? t(($) => $.streamForm.editTitle, { name: stream.name }) : t(($) => $.streamForm.newTitle)}</SheetTitle>
          <SheetDescription>{editing ? t(($) => $.streamForm.editSubtitle, { profile: profileName }) : profileName}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {asJson ? (
            <JsonView modeKey="nats.stream.config" defaultMode="text" aria-label={t(($) => $.streamForm.asJsonLabel)} value={config} className="max-h-panel-md" />
          ) : (
            <form
              id="stream-form"
              aria-label={editing ? t(($) => $.streamForm.edit) : t(($) => $.streamForm.newTitle)}
              className="flex flex-col gap-stack-lg"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <Field invalid={errorOf("name") !== null}>
                  <FieldLabel>
                    {t(($) => $.field.name)}
                    <Required />
                  </FieldLabel>
                  <div className="flex items-center gap-inline-sm">
                    <Input value={d.name} onValueChange={(name) => set({ name })} readOnly={fixed("name")} autoComplete="off" spellCheck={false} className="font-mono" placeholder="ORDERS" />
                    <Locked on={fixed("name")} />
                  </div>
                  {fixed("name") ? <FieldDescription>{t(($) => $.streamForm.fixedDescription)}</FieldDescription> : null}
                  {errorOf("name") ? <FieldError match>{errorOf("name")}</FieldError> : null}
                </Field>
                <Field>
                  <FieldLabel>{t(($) => $.field.description)}</FieldLabel>
                  <Input value={d.description} onValueChange={(description) => set({ description })} autoComplete="off" />
                </Field>
                <div className="col-span-2 flex flex-col gap-stack-xs">
                  <SubjectsInput label={t(($) => $.term.subjectsTitle)} value={d.subjects} onChange={(subjects) => set({ subjects })} placeholder="orders.>" />
                  {errorOf("subjects") ? (
                    <p role="alert" className="text-caption-1 text-danger-fg">
                      {errorOf("subjects")}
                    </p>
                  ) : null}
                </div>
                <Field invalid={errorOf("storage") !== null}>
                  <FieldLabel>{t(($) => $.field.storage)}</FieldLabel>
                  <div className="flex items-center gap-inline-sm">
                    <ToggleGroup aria-label={t(($) => $.field.storage)} value={[d.storage]} onValueChange={(v) => v[0] && set({ storage: v[0] as StreamDraft["storage"] })} disabled={fixed("storage")}>
                      <ToggleGroupItem value="file">{t(($) => $.field.file)}</ToggleGroupItem>
                      <ToggleGroupItem value="memory">{t(($) => $.field.memory)}</ToggleGroupItem>
                    </ToggleGroup>
                    <Locked on={fixed("storage")} />
                  </div>
                  {fixed("storage") ? <FieldDescription>{t(($) => $.streamForm.fixedDescription)}</FieldDescription> : null}
                  {errorOf("storage") ? <FieldError match>{errorOf("storage")}</FieldError> : null}
                </Field>
                <Field invalid={errorOf("retention") !== null}>
                  <HintLabel hint={t(($) => $.streamForm.retentionHint)}>{t(($) => $.term.retention)}</HintLabel>
                  <div className="flex items-center gap-inline-sm">
                    <ToggleGroup aria-label={t(($) => $.term.retention)} value={[d.retention]} onValueChange={(v) => v[0] && set({ retention: v[0] as StreamDraft["retention"] })} disabled={fixed("retention") || counter}>
                      <ToggleGroupItem value="limits">{t(($) => $.field.limits)}</ToggleGroupItem>
                      <ToggleGroupItem value="interest">{t(($) => $.term.interest)}</ToggleGroupItem>
                      <ToggleGroupItem value="workQueue">{t(($) => $.term.workQueueTitle)}</ToggleGroupItem>
                    </ToggleGroup>
                    <Locked on={fixed("retention")} />
                  </div>
                  <FieldDescription>{counter ? t(($) => $.streamForm.retentionByCounter) : fixed("retention") ? t(($) => $.streamForm.fixedDescription) : t(($) => $.streamForm.retentionDescription)}</FieldDescription>
                  {errorOf("retention") ? <FieldError match>{errorOf("retention")}</FieldError> : null}
                </Field>
              </div>
              <Fold title={t(($) => $.field.limits)} value={t(($) => $.streamForm.line.limits, { limits: limitsLine })} open>
                <div className="grid grid-cols-3 gap-x-inline-xl gap-y-stack-md">
                  {text("maxBytes", t(($) => $.field.maxBytes), t(($) => $.field.noLimit))}
                  {text("maxMessages", t(($) => $.streamForm.maxMessages), t(($) => $.field.noLimit))}
                  {text("maxAge", t(($) => $.streamForm.maxAge), t(($) => $.field.noLimit), t(($) => $.streamForm.maxAgeDescription))}
                  {text("maxMessageSize", t(($) => $.streamForm.maxMessageSize), t(($) => $.field.noLimit))}
                  {text("maxMessagesPerSubject", t(($) => $.streamForm.perSubject), t(($) => $.field.noLimit), t(($) => $.streamForm.perSubjectDescription))}
                  {text("maxConsumers", t(($) => $.streamForm.maxConsumers), t(($) => $.field.noLimit))}
                </div>
                <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                  <Field>
                    <FieldLabel>{t(($) => $.term.discardTitle)}</FieldLabel>
                    <Select<StreamDraft["discard"]>
                      items={[
                        { value: "old", label: t(($) => $.streamForm.discardOld) },
                        { value: "new", label: t(($) => $.streamForm.discardNew) },
                      ]}
                      value={d.discard}
                      onValueChange={(discard) => set({ discard: discard ?? "old" })}
                      disabled={counter}
                    >
                      <SelectItem value="old">{t(($) => $.streamForm.discardOld)}</SelectItem>
                      <SelectItem value="new">{t(($) => $.streamForm.discardNew)}</SelectItem>
                    </Select>
                    <FieldDescription>{counter ? t(($) => $.streamForm.discardByCounter) : t(($) => $.streamForm.discardDescription)}</FieldDescription>
                  </Field>
                  {d.discard === "new" ? toggle("discardNewPerSubject", t(($) => $.streamForm.perSubjectToo), t(($) => $.streamForm.perSubjectTooDescription)) : null}
                </div>
              </Fold>
              <Fold title={t(($) => $.streamForm.replication)} value={replicationLine}>
                <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                  {text("replicas", t(($) => $.field.replicas), "1", t(($) => $.streamForm.replicasDescription))}
                  {text("duplicateWindow", t(($) => $.streamForm.duplicateWindow), "2m", t(($) => $.streamForm.duplicateWindowDescription))}
                </div>
              </Fold>
              <Fold title={t(($) => $.streamForm.publishing)} value={publishingLine(d)} open={!editing}>
                <p className="text-body-1 text-fg-muted">{t(($) => $.streamForm.publishingDescription)}</p>
                {flag(
                  "allowCounter",
                  "2.12",
                  t(($) => $.streamForm.allowCounter),
                  t(($) => $.streamForm.allowCounterDescription),
                  t(($) => $.streamForm.allowCounterHint),
                  editing ? t(($) => $.streamForm.counterLocked) : null,
                  editing,
                  counter && !editing ? (
                    <>
                      <FieldDescription>{t(($) => $.streamForm.counterLocked)}</FieldDescription>
                      <FieldDescription>{t(($) => $.streamForm.counterTotalHint)}</FieldDescription>
                    </>
                  ) : null,
                )}
                {flag(
                  "allowSchedules",
                  "2.12",
                  t(($) => $.streamForm.allowSchedules),
                  t(($) => $.streamForm.allowSchedulesDescription),
                  t(($) => $.streamForm.allowSchedulesHint),
                  schedulesWhy,
                  schedulesLocked,
                  d.allowSchedules && !schedulesLocked ? (
                    <Alert intent="warning" className="mt-stack-xs">
                      <AlertTitle>{t(($) => $.streamForm.schedulesOneWayTitle)}</AlertTitle>
                      <AlertDescription>{t(($) => $.streamForm.schedulesOneWay)}</AlertDescription>
                    </Alert>
                  ) : null,
                )}
                {flag("allowAtomic", "2.12", t(($) => $.streamForm.allowAtomic), t(($) => $.streamForm.allowAtomicDescription), t(($) => $.streamForm.allowAtomicHint))}
                {flag("allowBatched", "2.14", t(($) => $.streamForm.allowBatched), t(($) => $.streamForm.allowBatchedDescription), t(($) => $.streamForm.allowBatchedHint))}
              </Fold>
              <Fold title={t(($) => $.streamForm.messageTtl)} value={ttlLine}>
                <Field invalid={errorOf("allowMessageTtl") !== null}>
                  <FieldLabel>
                    <Switch checked={d.allowMessageTtl} onCheckedChange={(allowMessageTtl) => set({ allowMessageTtl })} disabled={ttlLocked || ttlBlocked} /> {t(($) => $.streamForm.allowMessageTtl)} <Locked on={ttlLocked} />
                  </FieldLabel>
                  <FieldDescription>{ttlLocked ? t(($) => $.streamForm.ttlLocked) : ttlBlocked ? t(($) => $.streamForm.notWithCounter) : t(($) => $.streamForm.allowMessageTtlDescription)}</FieldDescription>
                  {d.allowMessageTtl && !ttlLocked ? (
                    <Alert intent="warning" className="mt-stack-xs">
                      <AlertDescription>{t(($) => $.streamForm.ttlOneWay)}</AlertDescription>
                    </Alert>
                  ) : null}
                  {errorOf("allowMessageTtl") ? <FieldError match>{errorOf("allowMessageTtl")}</FieldError> : null}
                </Field>
                {d.allowMessageTtl ? text("subjectDeleteMarkerTtl", t(($) => $.streamForm.markerTtl), t(($) => $.value.none), t(($) => $.streamForm.markerTtlDescription)) : null}
              </Fold>
              <Fold title={t(($) => $.field.options)} value={optionsLine}>
                <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                  {toggle("allowDirect", t(($) => $.streamForm.allowDirect), t(($) => $.streamForm.allowDirectDescription))}
                  {toggle("allowRollup", t(($) => $.streamForm.allowRollup), t(($) => $.streamForm.allowRollupDescription))}
                  {toggle("denyDelete", t(($) => $.term.denyDelete), t(($) => $.streamForm.denyDeleteDescription))}
                  {toggle("denyPurge", t(($) => $.term.denyPurge), t(($) => $.streamForm.denyPurgeDescription))}
                  <Field>
                    <FieldLabel>{t(($) => $.streamForm.compression)}</FieldLabel>
                    <ToggleGroup aria-label={t(($) => $.streamForm.compression)} value={[d.compression]} onValueChange={(v) => v[0] && set({ compression: v[0] as StreamDraft["compression"] })}>
                      <ToggleGroupItem value="none">{t(($) => $.auth.none)}</ToggleGroupItem>
                      <ToggleGroupItem value="s2">S2</ToggleGroupItem>
                    </ToggleGroup>
                    <FieldDescription>{t(($) => $.streamForm.fileOnly)}</FieldDescription>
                  </Field>
                </div>
              </Fold>
              <Fold title={t(($) => $.streamForm.advanced)} value={advancedLine} open={advancedWrong}>
                <Field invalid={errorOf("metadata") !== null}>
                  <FieldLabel>{t(($) => $.streamForm.metadata)}</FieldLabel>
                  <KeyValueEditor aria-label={t(($) => $.streamForm.metadata)} value={d.metadata} onChange={(rows) => set({ metadata: rows.map(({ key, value }) => ({ key, value })) })} allowDuplicates={false} keyLabel={t(($) => $.consumerForm.labelName)} valueLabel={t(($) => $.consumerForm.labelValue)} addLabel={t(($) => $.consumerForm.addLabel)} />
                  {serverLabels.map(([key, value]) => (
                    <p key={key} className="text-caption-1 text-fg-muted">
                      <span className="font-mono">
                        {key}={value}
                      </span>{" "}
                      · {t(($) => $.consumerForm.setByServer)}
                    </p>
                  ))}
                  {errorOf("metadata") ? <FieldError match>{errorOf("metadata")}</FieldError> : null}
                </Field>
                <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                  {text("transformSource", t(($) => $.streamForm.transformSource), ">")}
                  {text("transformDestination", t(($) => $.streamForm.transformDestination), t(($) => $.value.none), t(($) => $.streamForm.transformDescription))}
                  {text("republishSource", t(($) => $.streamForm.republishSource), ">")}
                  {text("republishDestination", t(($) => $.streamForm.republishDestination), t(($) => $.value.none), t(($) => $.streamForm.republishDescription))}
                  {toggle("republishHeadersOnly", t(($) => $.streamForm.headersOnly), t(($) => $.streamForm.headersOnlyDescription))}
                  {text("placementCluster", t(($) => $.streamForm.placementCluster), t(($) => $.value.none))}
                  <div className="col-span-2">
                    <SubjectsInput label={t(($) => $.streamForm.placementTags)} value={d.placementTags} onChange={(placementTags) => set({ placementTags })} placeholder={t(($) => $.streamForm.tagPlaceholder)} />
                  </div>
                  {text("firstSequence", t(($) => $.streamForm.firstSequence), "1", fixed("firstSequence") ? t(($) => $.streamForm.firstSequenceFixed) : undefined, fixed("firstSequence"))}
                  <span />
                  {text("consumerInactiveThreshold", t(($) => $.streamForm.inactiveThreshold), t(($) => $.field.noLimit), t(($) => $.streamForm.inactiveThresholdDescription))}
                  {text("consumerMaxAckPending", t(($) => $.streamForm.maxAckPending), t(($) => $.field.noLimit), t(($) => $.streamForm.maxAckPendingDescription))}
                </div>
              </Fold>
              {editing && stream.sources.length > 0 ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.streamForm.sourcesKept, { names: stream.sources.map((s) => s.name).join(", ") })}</p>
              ) : null}
            </form>
          )}
          {server ? (
            <Alert intent="danger" className="mt-stack-md">
              <AlertDescription>
                {server.field ? <strong className="font-mono">{server.field}: </strong> : null}
                <span lang="en">{server.title}</span>
                {server.field ? <span className="block text-fg-muted">{t(($) => $.streamForm.fieldMarked)}</span> : null}
              </AlertDescription>
            </Alert>
          ) : null}
        </SheetBody>
        <SheetFooter>
          <Button appearance="subtle" onClick={() => setAsJson((j) => !j)}>
            <Icon icon={Code} /> {asJson ? t(($) => $.streamForm.showForm) : t(($) => $.streamForm.showJson)}
          </Button>
          <span className="flex-1" />
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          <Button appearance="primary" type="submit" form="stream-form" loading={busy} disabled={asJson}>
            <Icon icon={Save} /> {editing ? t(($) => $.streamForm.update) : t(($) => $.streamForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
