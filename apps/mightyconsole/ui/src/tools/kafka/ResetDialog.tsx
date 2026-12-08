// Reset offsets (DOC-21 §7.3, §7.4): the topic, its partitions (all or a list), the target
// (earliest, latest, an offset, a time, shift by n), Preview (current → next per partition through
// `kafka.groups.previewReset`, Read), then Apply (`kafka.groups.resetOffsets`, Destructive: the
// shell asks for the group's name). Apply is on only after a Preview of exactly these inputs, and
// sends those inputs. The server refuses both while the group has members.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { gutterTable } from "@/app/page";
import { ErrorState } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaResetOffsetsInput, KafkaResetRow, KafkaResetTo } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError } from "../types";

export interface ResetDraft {
  topic: string;
  /** Partition numbers separated by commas; every one when empty. */
  partitions: string;
  to: KafkaResetTo;
  offset: string;
  /** `datetime-local` text. */
  time: string;
  shiftBy: string;
}

/** The reset as the server takes it (without the connection), or the field at fault. */
export function resetInput(groupId: string, d: ResetDraft): Omit<KafkaResetOffsetsInput, "connId"> | { field: keyof ResetDraft; message: string } {
  const bad = (field: keyof ResetDraft, key: "topic" | "partitions" | "offset" | "time" | "shiftBy") => ({ field, message: i18n.t(($) => $.reset.invalid[key], { ns: "kafka" }) });
  if (d.topic.trim() === "") return bad("topic", "topic");
  let partitions: number[] | null = null;
  if (d.partitions.trim() !== "") {
    const list = d.partitions.split(/[\s,]+/).filter(Boolean);
    if (list.some((p) => !/^\d+$/.test(p))) return bad("partitions", "partitions");
    partitions = [...new Set(list.map(Number))].sort((a, b) => a - b);
  }
  const base = { groupId, topic: d.topic.trim(), partitions, to: d.to, offset: null, timeUs: null, shiftBy: null };
  switch (d.to) {
    case "offset":
      return /^\d+$/.test(d.offset.trim()) ? { ...base, offset: Number(d.offset.trim()) } : bad("offset", "offset");
    case "time": {
      const ms = Date.parse(d.time);
      return d.time !== "" && !Number.isNaN(ms) ? { ...base, timeUs: ms * 1000 } : bad("time", "time");
    }
    case "shiftBy":
      return /^[+-]?\d+$/.test(d.shiftBy.trim()) && Number(d.shiftBy.trim()) !== 0 ? { ...base, shiftBy: Number(d.shiftBy.trim()) } : bad("shiftBy", "shiftBy");
    default:
      return base;
  }
}

export interface ResetDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  groupId: string;
  /** The group's topics, to start from. */
  topics: readonly string[];
  connId: string;
  client: MightyClient;
  profile: ProfileRecord;
  note(error: unknown): DescribedError;
  onApplied(rows: KafkaResetRow[]): void;
}

export function ResetDialog({ open, onOpenChange, groupId, topics, connId, client, profile, note, onApplied }: ResetDialogProps) {
  const { t } = useTranslation("kafka");
  const [draft, setDraft] = useState<ResetDraft>({ topic: topics[0] ?? "", partitions: "", to: "earliest", offset: "", time: "", shiftBy: "" });
  const [preview, setPreview] = useState<{ key: string; rows: KafkaResetRow[] } | null>(null);
  const [problem, setProblem] = useState<{ field: keyof ResetDraft; message: string } | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const gate = useGateFor("kafka.groups.resetOffsets", t(($) => $.reset.refusal), profile);
  const set = (patch: Partial<ResetDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const input = resetInput(groupId, draft);
  const key = "field" in input ? null : JSON.stringify(input);
  const previewed = preview !== null && preview.key === key;
  const targets: { value: KafkaResetTo; label: string }[] = [
    { value: "earliest", label: t(($) => $.reset.to.earliest) },
    { value: "latest", label: t(($) => $.reset.to.latest) },
    { value: "offset", label: t(($) => $.reset.to.offset) },
    { value: "time", label: t(($) => $.reset.to.time) },
    { value: "shiftBy", label: t(($) => $.reset.to.shiftBy) },
  ];
  const run = async (mode: "preview" | "apply") => {
    if ("field" in input) {
      setProblem(input);
      return;
    }
    setProblem(null);
    setError(null);
    setBusy(mode);
    try {
      if (mode === "preview") {
        setPreview({ key: key!, rows: await client.kafka.groups.previewReset({ connId, ...input }) });
      } else {
        const rows = await client.kafka.groups.resetOffsets({ connId, ...input });
        onApplied(rows);
        onOpenChange(false);
      }
    } catch (e) {
      // Cancel in the typed confirmation ends here too, with nothing committed.
      setError(note(e));
    } finally {
      setBusy(null);
    }
  };
  const fieldError = (field: keyof ResetDraft) => (problem?.field === field ? <FieldError match>{problem.message}</FieldError> : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.reset.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.reset.lead, { group: groupId })}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          <div className="grid grid-cols-2 gap-inline-lg">
            <Field invalid={problem?.field === "topic"}>
              <FieldLabel>{t(($) => $.reset.topic)}</FieldLabel>
              <Input value={draft.topic} onValueChange={(topic) => set({ topic })} className="font-mono" list={`reset-topics-${groupId}`} />
              <datalist id={`reset-topics-${groupId}`}>
                {topics.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
              {fieldError("topic")}
            </Field>
            <Field invalid={problem?.field === "partitions"}>
              <FieldLabel>{t(($) => $.reset.partitions)}</FieldLabel>
              <Input value={draft.partitions} onValueChange={(partitions) => set({ partitions })} placeholder={t(($) => $.reset.allPartitions)} className="font-mono" />
              {fieldError("partitions")}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.reset.target)}</FieldLabel>
              <Select<KafkaResetTo> items={targets} value={draft.to} onValueChange={(to) => set({ to: to ?? "earliest" })}>
                {targets.map((x) => (
                  <SelectItem key={x.value} value={x.value}>
                    {x.label}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            {draft.to === "offset" ? (
              <Field invalid={problem?.field === "offset"}>
                <FieldLabel>{t(($) => $.reset.to.offset)}</FieldLabel>
                <Input value={draft.offset} onValueChange={(offset) => set({ offset })} inputMode="numeric" className="font-mono" />
                {fieldError("offset")}
              </Field>
            ) : null}
            {draft.to === "time" ? (
              <Field invalid={problem?.field === "time"}>
                <FieldLabel>{t(($) => $.reset.to.time)}</FieldLabel>
                <Input type="datetime-local" step={1} value={draft.time} onValueChange={(time) => set({ time })} />
                {fieldError("time")}
              </Field>
            ) : null}
            {draft.to === "shiftBy" ? (
              <Field invalid={problem?.field === "shiftBy"}>
                <FieldLabel>{t(($) => $.reset.to.shiftBy)}</FieldLabel>
                <Input value={draft.shiftBy} onValueChange={(shiftBy) => set({ shiftBy })} placeholder="-100" className="font-mono" />
                {fieldError("shiftBy")}
              </Field>
            ) : null}
          </div>
          {error ? <ErrorState error={error} /> : null}
          {previewed ? (
            <Table aria-label={t(($) => $.reset.preview)} className={gutterTable}>
              <TableHeader>
                <TableRow>
                  <TableHead align="end">{t(($) => $.partitions.partition)}</TableHead>
                  <TableHead align="end">{t(($) => $.reset.current)}</TableHead>
                  <TableHead align="end">{t(($) => $.reset.next)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.rows.map((r) => (
                  <TableRow key={r.partition}>
                    <TableCell align="end" className="tabular-nums">
                      {r.partition}
                    </TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {r.current ?? <span className="text-fg-muted">{t(($) => $.value.none)}</span>}
                    </TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {r.next ?? <span className="text-fg-muted">{t(($) => $.reset.unchanged)}</span>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-caption-1 text-fg-muted">{t(($) => $.reset.previewFirst)}</p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Button appearance="secondary" loading={busy === "preview"} onClick={() => void run("preview")}>
            {t(($) => $.reset.preview)}
          </Button>
          <Gated refusal={gate}>
            <Button appearance="primary" loading={busy === "apply"} disabled={!previewed} onClick={() => void run("apply")}>
              {t(($) => $.reset.apply)}
            </Button>
          </Gated>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
