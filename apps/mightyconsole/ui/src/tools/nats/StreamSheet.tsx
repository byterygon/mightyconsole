// Create or edit a stream (§6.3 "Stream form", §6.4), a form sheet (guidelines §4.2): name,
// description, subjects as tags, storage and retention first, then sections named after what they
// hold, closed on their defaults. On edit, what the server cannot change after creation is read only with a lock
// and says so. The server's error marks the field it names and keeps the rest of the form.
import { useSheetGuard } from "@/app/leave-guard";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { JsonView } from "@/app/json-view";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import { parseDuration } from "@/app/duration";
import { FormSection, HintLabel, MarkedContext, Required, useFormMarks } from "@/app/form-parts";
import type { NatsStreamConfig, NatsStreamInfo } from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Code, LockClosed, Save } from "@/lib/icons";
import { ChangedMeanwhile } from "./parts";
import { SubjectsInput, pendingErrors } from "./SubjectsInput";
import { NO_LIMIT } from "./ack-pending";
import { AckPendingField } from "./AckPendingField";
import { EMPTY_STREAM, FIXED_AFTER_CREATE, SERVER_LABEL, DEFAULT_WINDOW_MS, configOf, draftField, draftOf, publishingLine, streamErrors, type StreamDraft, type StreamField } from "./stream-form";
import { levelReason, useServerLevel, type NatsVersion } from "./api-level";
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

export function StreamSheet({ open, onOpenChange, stream: given, profileName, connId, client, onSaved }: StreamSheetProps) {
  const { t } = useTranslation("nats");
  // The tab may never refresh, so Save reads the stream again: what it read stands until a refresh.
  const [read, setRead] = useState<NatsStreamConfig | undefined>(undefined);
  useEffect(() => setRead(undefined), [given]);
  const stream = read ?? given;
  const editing = stream !== undefined;
  const [d, setD] = useState<StreamDraft>(EMPTY_STREAM);
  // What was typed as a subject or a tag and not added yet.
  const [pending, setPending] = useState<Partial<Record<"subjects" | "placementTags", string>>>({});
  // The configuration the draft was taken from: the locks and "nothing changed" follow it, not a refresh.
  const [from, setFrom] = useState<NatsStreamConfig | undefined>(undefined);
  const was = from ?? stream;
  const start = was ? draftOf(was) : EMPTY_STREAM;
  const typed = JSON.stringify(d) !== JSON.stringify(start) || Object.values(pending).some((text) => text !== "");
  const releaseGuard = useSheetGuard(open, typed ? { d, pending } : null);
  const level = useServerLevel(client, connId, open);
  const formRef = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(formRef);
  // Bumped when the sheet opens: the form remounts, so its sections start from the new draft.
  const [opened, setOpened] = useState(0);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: StreamField | null } | null>(null);
  const [asJson, setAsJson] = useState(false);
  const take = () => {
    setFrom(stream);
    setD(stream ? draftOf(stream) : EMPTY_STREAM);
    setPending({});
    setOpened((n) => n + 1);
    marks.clear();
    setServer(null);
  };
  useEffect(() => {
    if (!open) {
      setFrom(undefined);
      return;
    }
    take();
    setAsJson(false);
    // Reset when it opens, not when a refresh of the stream arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (patch: Partial<StreamDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer((s) => (s && s.field && s.field in patch ? null : s));
  };
  const errors: Partial<Record<StreamField, string>> = { ...streamErrors(d), ...pendingErrors(pending) };
  const fixed = (f: StreamField) => editing && FIXED_AFTER_CREATE.includes(f);
  const errorOf = (f: StreamField): string | null => (server?.field === f ? server.title : marks.has(f) ? (errors[f] ?? null) : null);
  const wrong = (...fields: StreamField[]) => fields.some((f) => errorOf(f) !== null);
  // What the form cannot edit (sources, a mirror) is sent as it is now.
  const config = configOf(d, stream);
  const unchanged = editing && JSON.stringify(config) === JSON.stringify(configOf(start, stream));
  const changedMeanwhile = open && stream !== undefined && was !== undefined && JSON.stringify(configOf(draftOf(stream), stream)) !== JSON.stringify(configOf(start, was));

  const save = async () => {
    if (busy) return;
    if (!marks.press(errors)) {
      // The marked fields are in the form, not in the JSON.
      setAsJson(false);
      return;
    }
    if (unchanged) {
      releaseGuard();
      onOpenChange(false);
      return;
    }
    setBusy(true);
    setServer(null);
    try {
      let sent = config;
      if (editing) {
        // The save sends the whole configuration: it must not undo a change nobody has seen here.
        const { config: now } = await client.nats.js.streams.info({ connId, stream: stream.name });
        setRead(now);
        if (JSON.stringify(configOf(draftOf(now), now)) !== JSON.stringify(configOf(draftOf(stream), stream))) return;
        sent = configOf(d, now);
      }
      const info = editing ? await client.nats.js.streams.update({ connId, config: sent }) : await client.nats.js.streams.create({ connId, config });
      releaseGuard();
      onSaved(info);
      onOpenChange(false);
    } catch (e) {
      const err = describeError(e);
      const field = draftField(err.field);
      setServer({ title: err.title, field });
      if (field) {
        setAsJson(false);
        marks.focus();
      }
    } finally {
      setBusy(false);
    }
  };

  // What each section holds beside its defaults, for its header (guidelines §4.2).
  const line = (...parts: (string | false)[]) => parts.filter((p) => p !== false && p !== "").join(" · ");
  const value = (f: StreamField) => (d[f] as string).trim();
  const limitsLine = line(
    value("maxBytes") && t(($) => $.streamForm.line.bytes, { value: d.maxBytes }),
    value("maxMessages") && t(($) => $.streamForm.line.messages, { value: d.maxMessages }),
    value("maxAge") && t(($) => $.streamForm.line.age, { value: d.maxAge }),
    value("maxMessageSize") && t(($) => $.streamForm.line.messageSize, { value: d.maxMessageSize }),
    value("maxMessagesPerSubject") && t(($) => $.streamForm.line.perSubject, { value: d.maxMessagesPerSubject }),
    value("maxConsumers") && t(($) => $.streamForm.line.consumers, { value: d.maxConsumers }),
    d.discard !== "old" && t(($) => $.streamForm.line.discard, { value: d.discard }),
  );
  // The server gives every stream a duplicate window: its 2 minutes say nothing.
  const duplicates = parseDuration(d.duplicateWindow);
  const publishingValues = line(
    publishingLine(d) ?? false,
    d.allowRollup && t(($) => $.streamForm.line.rollup, { state: t(($) => $.value.on) }),
    duplicates !== null && duplicates !== DEFAULT_WINDOW_MS && t(($) => $.streamForm.line.window, { window: d.duplicateWindow }),
  );
  const replicasLine = line(
    value("replicas") !== "" && value("replicas") !== "1" && t(($) => $.streamForm.line.replicas, { count: 2, n: d.replicas }),
    value("placementCluster") && t(($) => $.value.cluster, { name: d.placementCluster }),
    d.placementTags.join(", "),
  );
  const readingLine = line(
    !d.allowDirect && t(($) => $.streamForm.line.directGet, { state: t(($) => $.value.off) }),
    d.denyDelete && t(($) => $.streamForm.line.denyDelete, { state: t(($) => $.value.on) }),
    d.denyPurge && t(($) => $.streamForm.line.denyPurge, { state: t(($) => $.value.on) }),
  );
  // The server's 1 for a stream made without a first sequence says nothing.
  const firstLine = value("firstSequence") !== "" && value("firstSequence") !== "1" && t(($) => $.streamForm.line.firstSequence, { value: d.firstSequence });
  const storedLine = line(d.compression === "s2" && t(($) => $.value.s2Compression), firstLine);
  const copyLine = line(
    value("transformDestination") && t(($) => $.streamForm.line.transform, { subject: d.transformDestination }),
    value("republishDestination") && t(($) => $.streamForm.line.republish, { subject: d.republishDestination }),
    d.republishHeadersOnly && t(($) => $.consumerForm.line.headersOnly),
  );
  const consumersLine = line(
    value("consumerInactiveThreshold") && t(($) => $.streamForm.line.inactive, { value: d.consumerInactiveThreshold }),
    value("consumerMaxAckPending") && (d.consumerMaxAckPending === NO_LIMIT ? t(($) => $.consumerForm.line.noAckPendingLimit) : t(($) => $.streamForm.line.ackPending, { value: d.consumerMaxAckPending })),
  );

  // Message TTL cannot be turned off once on (DOC-21 OQ 144, checked in the lab: 10052).
  const ttlLocked = was?.allowMessageTtl === true;
  // A counter stream needs limits retention and discard old and rules out TTL and schedules (10052).
  const counter = d.allowCounter;
  const ttlBlocked = !ttlLocked && counter;
  const ttlLine = d.allowMessageTtl ? (d.subjectDeleteMarkerTtl ? t(($) => $.streamForm.line.ttlMarker, { marker: d.subjectDeleteMarkerTtl }) : t(($) => $.streamForm.line.ttlOn)) : "";

  const serverLabels = Object.entries(stream?.metadata ?? {}).filter(([key]) => SERVER_LABEL.test(key));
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
        <Checkbox checked={d[f]} onCheckedChange={(v) => set({ [f]: v } as Partial<StreamDraft>)} disabled={disabled} /> {label}
      </FieldLabel>
      <FieldDescription>{description}</FieldDescription>
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );

  // Schedules: one way (10052), and NATS refuses them with discard new, with sources and on a counter stream.
  const schedulesLocked = was?.allowSchedules === true;
  // A reason never traps a checkbox that is on: it can always be turned off before Save.
  const schedulesWhy = schedulesLocked ? t(($) => $.streamForm.schedulesLocked) : d.allowSchedules ? null : counter ? t(($) => $.streamForm.notWithCounter) : d.discard === "new" ? t(($) => $.streamForm.schedulesNotWithDiscardNew) : editing && stream.sources.length > 0 ? t(($) => $.streamForm.schedulesNotWithSources) : null;
  // A setting of NATS 2.12 or 2.14: off with the version below the server's level (DOC-21 OQ 156), never hidden.
  const flag = (f: "allowCounter" | "allowSchedules" | "allowAtomic" | "allowBatched", need: NatsVersion, label: string, description: string, hint: string, blocked: string | null = null, locked = false, extra: ReactNode = null) => {
    const why = (locked ? blocked : null) ?? levelReason(need, level, profileName) ?? blocked;
    return (
      <Field invalid={errorOf(f) !== null}>
        <HintLabel hint={hint} about={label}>
          <Checkbox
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
        {changedMeanwhile ? <ChangedMeanwhile title={t(($) => $.streamForm.changedTitle)} onReload={take} /> : null}
        <SheetBody>
          {asJson ? (
            <JsonView modeKey="nats.stream.config" defaultMode="text" aria-label={t(($) => $.streamForm.asJsonLabel)} value={config} className="max-h-panel-md" />
          ) : (
            <form
              key={opened}
              ref={formRef}
              id="stream-form"
              noValidate
              aria-label={editing ? t(($) => $.streamForm.edit) : t(($) => $.streamForm.newTitle)}
              className="flex flex-col gap-stack-md"
              onBlur={() => marks.settle(errors)}
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <MarkedContext.Provider value={marks.marked}>
              <Field invalid={errorOf("name") !== null}>
                <FieldLabel>
                  {t(($) => $.field.name)}
                  <Required />
                </FieldLabel>
                <div className="flex items-center gap-inline-sm">
                  <Input value={d.name} onValueChange={(name) => set({ name })} readOnly={fixed("name")} autoComplete="off" spellCheck={false} className="font-mono" />
                  <Locked on={fixed("name")} />
                </div>
                {fixed("name") ? <FieldDescription>{t(($) => $.streamForm.fixedDescription)}</FieldDescription> : null}
                {errorOf("name") ? <FieldError match>{errorOf("name")}</FieldError> : null}
              </Field>
              <Field invalid={errorOf("description") !== null}>
                <FieldLabel>{t(($) => $.field.description)}</FieldLabel>
                <Input value={d.description} onValueChange={(description) => set({ description })} autoComplete="off" />
                {errorOf("description") ? <FieldError match>{errorOf("description")}</FieldError> : null}
              </Field>
              <SubjectsInput label={t(($) => $.term.subjectsTitle)} value={d.subjects} onChange={(subjects) => set({ subjects })} error={errorOf("subjects")} pending={pending.subjects ?? ""} onPendingChange={(subjects) => setPending((p) => ({ ...p, subjects }))} />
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
              <FormSection title={t(($) => $.field.limits)} changed={limitsLine !== ""} summary={limitsLine} invalid={wrong("maxBytes", "maxMessages", "maxAge", "maxMessageSize", "maxMessagesPerSubject", "maxConsumers", "discard", "discardNewPerSubject")}>
                {text("maxBytes", t(($) => $.field.maxBytes), t(($) => $.field.noLimit))}
                {text("maxMessages", t(($) => $.streamForm.maxMessages), t(($) => $.field.noLimit))}
                {text("maxAge", t(($) => $.streamForm.maxAge), t(($) => $.field.noLimit), t(($) => $.streamForm.maxAgeDescription))}
                {text("maxMessageSize", t(($) => $.streamForm.maxMessageSize), t(($) => $.field.noLimit))}
                {text("maxMessagesPerSubject", t(($) => $.streamForm.perSubject), t(($) => $.field.noLimit), t(($) => $.streamForm.perSubjectDescription))}
                {text("maxConsumers", t(($) => $.streamForm.maxConsumers), t(($) => $.field.noLimit))}
                <Field invalid={errorOf("discard") !== null}>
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
                  {errorOf("discard") ? <FieldError match>{errorOf("discard")}</FieldError> : null}
                </Field>
                {d.discard === "new" ? <div className="ps-inline-xl">{toggle("discardNewPerSubject", t(($) => $.streamForm.perSubjectToo), t(($) => $.streamForm.perSubjectTooDescription))}</div> : null}
              </FormSection>
              <FormSection title={t(($) => $.streamForm.publishing)} changed={publishingValues !== ""} summary={publishingValues} invalid={wrong("allowCounter", "allowSchedules", "allowAtomic", "allowBatched", "allowRollup", "duplicateWindow")}>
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
                {toggle("allowRollup", t(($) => $.streamForm.allowRollup), t(($) => $.streamForm.allowRollupDescription))}
                {text("duplicateWindow", t(($) => $.streamForm.duplicateWindow), "2m", t(($) => $.streamForm.duplicateWindowDescription))}
              </FormSection>
              <FormSection title={t(($) => $.streamForm.messageTtl)} changed={d.allowMessageTtl} summary={ttlLine} invalid={wrong("allowMessageTtl", "subjectDeleteMarkerTtl")}>
                <Field invalid={errorOf("allowMessageTtl") !== null}>
                  <FieldLabel>
                    <Checkbox checked={d.allowMessageTtl} onCheckedChange={(allowMessageTtl) => set({ allowMessageTtl })} disabled={ttlLocked || ttlBlocked} /> {t(($) => $.streamForm.allowMessageTtl)} <Locked on={ttlLocked} />
                  </FieldLabel>
                  <FieldDescription>{ttlLocked ? t(($) => $.streamForm.ttlLocked) : ttlBlocked ? t(($) => $.streamForm.notWithCounter) : t(($) => $.streamForm.allowMessageTtlDescription)}</FieldDescription>
                  {d.allowMessageTtl && !ttlLocked ? (
                    <Alert intent="warning" className="mt-stack-xs">
                      <AlertDescription>{t(($) => $.streamForm.ttlOneWay)}</AlertDescription>
                    </Alert>
                  ) : null}
                  {errorOf("allowMessageTtl") ? <FieldError match>{errorOf("allowMessageTtl")}</FieldError> : null}
                </Field>
                {d.allowMessageTtl ? <div className="ps-inline-xl">{text("subjectDeleteMarkerTtl", t(($) => $.streamForm.markerTtl), t(($) => $.value.none), t(($) => $.streamForm.markerTtlDescription))}</div> : null}
              </FormSection>
              <FormSection title={t(($) => $.streamForm.replicasPlacement)} changed={replicasLine !== ""} summary={replicasLine} invalid={wrong("replicas", "placementCluster", "placementTags")}>
                {text("replicas", t(($) => $.field.replicas), "1", t(($) => $.streamForm.replicasDescription))}
                {text("placementCluster", t(($) => $.streamForm.placementCluster), t(($) => $.value.none))}
                <SubjectsInput label={t(($) => $.streamForm.placementTags)} value={d.placementTags} onChange={(placementTags) => set({ placementTags })} placeholder={t(($) => $.streamForm.tagPlaceholder)} error={errorOf("placementTags")} pending={pending.placementTags ?? ""} onPendingChange={(placementTags) => setPending((p) => ({ ...p, placementTags }))} />
              </FormSection>
              <FormSection title={t(($) => $.streamForm.readingDeleting)} changed={readingLine !== ""} summary={readingLine} invalid={wrong("allowDirect", "denyDelete", "denyPurge")}>
                {toggle("allowDirect", t(($) => $.streamForm.allowDirect), t(($) => $.streamForm.allowDirectDescription))}
                {toggle("denyDelete", t(($) => $.term.denyDelete), t(($) => $.streamForm.denyDeleteDescription))}
                {toggle("denyPurge", t(($) => $.term.denyPurge), t(($) => $.streamForm.denyPurgeDescription))}
              </FormSection>
              <FormSection title={t(($) => $.streamForm.compressionSequence)} changed={storedLine !== ""} summary={storedLine} invalid={wrong("compression", "firstSequence")}>
                <Field invalid={errorOf("compression") !== null}>
                  <FieldLabel>{t(($) => $.streamForm.compression)}</FieldLabel>
                  <ToggleGroup aria-label={t(($) => $.streamForm.compression)} value={[d.compression]} onValueChange={(v) => v[0] && set({ compression: v[0] as StreamDraft["compression"] })}>
                    <ToggleGroupItem value="none">{t(($) => $.auth.none)}</ToggleGroupItem>
                    <ToggleGroupItem value="s2">S2</ToggleGroupItem>
                  </ToggleGroup>
                  <FieldDescription>{t(($) => $.streamForm.fileOnly)}</FieldDescription>
                  {errorOf("compression") ? <FieldError match>{errorOf("compression")}</FieldError> : null}
                </Field>
                {text("firstSequence", t(($) => $.streamForm.firstSequence), "1", fixed("firstSequence") ? t(($) => $.streamForm.firstSequenceFixed) : undefined, fixed("firstSequence"))}
              </FormSection>
              <FormSection title={t(($) => $.streamForm.transformRepublish)} changed={copyLine !== ""} summary={copyLine} invalid={wrong("transformSource", "transformDestination", "republishSource", "republishDestination", "republishHeadersOnly")}>
                {text("transformSource", t(($) => $.streamForm.transformSource), ">")}
                {text("transformDestination", t(($) => $.streamForm.transformDestination), t(($) => $.value.none), t(($) => $.streamForm.transformDescription))}
                {text("republishSource", t(($) => $.streamForm.republishSource), ">")}
                {text("republishDestination", t(($) => $.streamForm.republishDestination), t(($) => $.value.none), t(($) => $.streamForm.republishDescription))}
                {toggle("republishHeadersOnly", t(($) => $.streamForm.headersOnly), t(($) => $.streamForm.headersOnlyDescription))}
              </FormSection>
              <FormSection title={t(($) => $.streamForm.consumerLimits)} changed={consumersLine !== ""} summary={consumersLine} invalid={wrong("consumerInactiveThreshold", "consumerMaxAckPending")}>
                {text("consumerInactiveThreshold", t(($) => $.streamForm.inactiveThreshold), t(($) => $.field.noLimit), t(($) => $.streamForm.inactiveThresholdDescription))}
                <AckPendingField label={t(($) => $.streamForm.maxAckPending)} value={d.consumerMaxAckPending} onChange={(consumerMaxAckPending) => set({ consumerMaxAckPending })} error={errorOf("consumerMaxAckPending")} description={t(($) => $.streamForm.maxAckPendingDescription)} />
              </FormSection>
              <FormSection title={t(($) => $.streamForm.metadata)} changed={d.metadata.length > 0} summary={t(($) => $.consumerForm.labelsLine, { count: d.metadata.length })} invalid={wrong("metadata")}>
                <Field invalid={errorOf("metadata") !== null}>
                  <FieldLabel>{t(($) => $.streamForm.metadata)}</FieldLabel>
                  {/* A field of its own, so the editor marks only its wrong rows. */}
                  <Field invalid={false}>
                    <KeyValueEditor aria-label={t(($) => $.streamForm.metadata)} value={d.metadata} onChange={(rows) => set({ metadata: rows.map(({ key, value }) => ({ key, value })) })} allowDuplicates={false} keyLabel={t(($) => $.consumerForm.labelName)} valueLabel={t(($) => $.consumerForm.labelValue)} addLabel={t(($) => $.consumerForm.addLabel)} />
                  </Field>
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
              </FormSection>
              </MarkedContext.Provider>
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
          {/* Two elements: one button turning into a submit button while it is pressed would press twice. */}
          <Button key={asJson ? "json" : "form"} appearance="primary" loading={busy} {...(asJson ? { onClick: () => void save() } : { type: "submit" as const, form: "stream-form" })}>
            <Icon icon={Save} /> {editing ? t(($) => $.action.save) : t(($) => $.streamForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
