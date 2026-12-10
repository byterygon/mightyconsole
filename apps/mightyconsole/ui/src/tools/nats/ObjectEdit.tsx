// Object Store: edit one object's metadata (name, description, headers) and add a link (TSK-261,
// DOC-21 §6.3). Rename keeps the data; a link is an entry that points, `get` follows it.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import { useSheetGuard } from "@/app/leave-guard";
import type * as api from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Add, Checkmark, Dismiss, Link } from "@/lib/icons";
import type { DescribedError } from "../types";
import { ConfirmDialog, useAction } from "./JetStreamDialogs";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

/** Why an object name cannot be used, or null. */
export function validateObjectName(name: string): string | null {
  if (name.trim() === "") return i18n.t(($) => $.invalid.objectNameRequired, { ns: "nats" });
  if (name.trim() !== name) return i18n.t(($) => $.invalid.edgeSpaces, { ns: "nats" });
  if ([...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return i18n.t(($) => $.invalid.controlCharacters, { ns: "nats" });
  return null;
}

export function MetadataSheet({ open, onOpenChange, bucket, object, profileName, connId, client, onSaved }: { open: boolean; onOpenChange(open: boolean): void; bucket: string; object: api.NatsObjectInfo; profileName: string; connId: string; client: MightyClient; onSaved(info: api.NatsObjectInfo): void }) {
  const { t } = useTranslation("nats");
  const [name, setName] = useState(object.name);
  const [description, setDescription] = useState(object.description ?? "");
  const [headers, setHeaders] = useState<api.NatsObjectHeader[]>(object.headers);
  const releaseGuard = useSheetGuard(open, { name, description, headers });
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: string | null } | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(object.name);
    setDescription(object.description ?? "");
    setHeaders(object.headers);
    setServer(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the draft is taken when the sheet opens
  }, [open]);
  const nameProblem = validateObjectName(name);
  const setHeader = (i: number, patch: Partial<api.NatsObjectHeader>) => setHeaders((h) => h.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = async () => {
    if (nameProblem) return;
    setBusy(true);
    try {
      const info = await client.nats.obj.updateMetadata({ connId, bucket, name: object.name, newName: name !== object.name ? name : null, description: description.trim() || null, headers: headers.filter((h) => h.name.trim() !== "") });
      releaseGuard();
      onSaved(info);
      onOpenChange(false);
    } catch (e) {
      const err = describeError(e);
      setServer({ title: err.title, field: err.field ?? null });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="md">
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t(($) => $.metadata.title, { name: object.name })}</SheetTitle>
          <SheetDescription>{t(($) => $.metadata.subtitle, { bucket, profile: profileName })}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="object-metadata-form"
            aria-label={t(($) => $.metadata.title, { name: object.name })}
            className="flex flex-col gap-stack-md"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field invalid={nameProblem !== null || server?.field === "newName"}>
              <FieldLabel>{t(($) => $.field.name)}</FieldLabel>
              <Input value={name} onValueChange={(v) => { setName(v); setServer(null); }} className="font-mono" autoComplete="off" spellCheck={false} />
              <FieldDescription>{t(($) => $.metadata.renameDescription)}</FieldDescription>
              {nameProblem ? <FieldError match>{nameProblem}</FieldError> : null}
              {server?.field === "newName" ? <FieldError match>{server.title}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.field.description)}</FieldLabel>
              <Input value={description} onValueChange={setDescription} autoComplete="off" />
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.field.headers)}</FieldLabel>
              <div className="flex flex-col gap-stack-xs">
                {headers.map((h, i) => (
                  <div key={i} className="flex items-center gap-inline-xs">
                    <Input aria-label={t(($) => $.metadata.headerName)} value={h.name} onValueChange={(v) => setHeader(i, { name: v })} className="font-mono" autoComplete="off" spellCheck={false} />
                    <Input aria-label={t(($) => $.metadata.headerValue)} value={h.value} onValueChange={(v) => setHeader(i, { value: v })} className="font-mono" autoComplete="off" spellCheck={false} />
                    <IconButton appearance="subtle" aria-label={t(($) => $.metadata.removeHeader)} onClick={() => setHeaders((x) => x.filter((_, j) => j !== i))}>
                      <Icon icon={Dismiss} />
                    </IconButton>
                  </div>
                ))}
                <Button appearance="subtle" size="small" className="self-start" onClick={() => setHeaders((x) => [...x, { name: "", value: "" }])}>
                  <Icon icon={Add} /> {t(($) => $.metadata.addHeader)}
                </Button>
              </div>
              {server?.field === "headers" ? <FieldError match>{server.title}</FieldError> : null}
            </Field>
          </form>
          {server && server.field !== "newName" && server.field !== "headers" ? (
            <Alert intent="danger" className="mt-stack-md">
              <AlertDescription>
                {server.field ? <strong className="font-mono">{server.field}: </strong> : null}
                <span lang="en">{server.title}</span>
              </AlertDescription>
            </Alert>
          ) : null}
        </SheetBody>
        <SheetFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          <Button appearance="primary" type="submit" form="object-metadata-form" loading={busy} disabled={nameProblem !== null}>
            <Icon icon={Checkmark} /> {t(($) => $.metadata.save)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** Add a link in `bucket`: to an object (of this bucket or another) or to a whole bucket. */
export function LinkDialog({ open, onOpenChange, bucket, target, connId, client, note, onAdded }: { open: boolean; onOpenChange(open: boolean): void; bucket: string; target: string | null; connId: string; client: MightyClient; note(e: unknown): DescribedError; onAdded(info: api.NatsObjectInfo): void }) {
  const { t } = useTranslation("nats");
  const action = useAction(note);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"object" | "bucket">("object");
  const [targetBucket, setTargetBucket] = useState(bucket);
  const [targetName, setTargetName] = useState("");
  useEffect(() => {
    if (!open) return;
    setName("");
    setKind("object");
    setTargetBucket(bucket);
    setTargetName(target ?? "");
    action.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);
  const problem = validateObjectName(name) ?? (kind === "object" ? validateObjectName(targetName) : null);
  const invalid = problem !== null || targetBucket.trim() === "";
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.link.title, { bucket })}
      description={t(($) => $.link.description)}
      confirm={t(($) => $.link.add)}
      danger={false}
      disabled={invalid}
      busy={action.busy}
      error={action.error}
      onConfirm={() =>
        void action.run(
          async () => {
            const info = await client.nats.obj.addLink({ connId, bucket, name, targetBucket: targetBucket.trim(), targetName: kind === "object" ? targetName : null });
            onAdded(info);
          },
          () => onOpenChange(false),
        )
      }
    >
      <Field>
        <FieldLabel>{t(($) => $.link.name)}</FieldLabel>
        <Input value={name} onValueChange={setName} className="font-mono" autoComplete="off" spellCheck={false} placeholder="latest.pdf" />
      </Field>
      <Field>
        <FieldLabel>{t(($) => $.link.pointsTo)}</FieldLabel>
        <ToggleGroup aria-label={t(($) => $.link.pointsTo)} value={[kind]} onValueChange={(v) => v[0] && setKind(v[0] as "object" | "bucket")}>
          <ToggleGroupItem value="object">{t(($) => $.link.anObject)}</ToggleGroupItem>
          <ToggleGroupItem value="bucket">{t(($) => $.link.wholeBucket)}</ToggleGroupItem>
        </ToggleGroup>
      </Field>
      <div className="grid grid-cols-2 gap-inline-md">
        <Field>
          <FieldLabel>{t(($) => $.term.bucketTitle)}</FieldLabel>
          <Input value={targetBucket} onValueChange={setTargetBucket} className="font-mono" autoComplete="off" spellCheck={false} />
        </Field>
        {kind === "object" ? (
          <Field>
            <FieldLabel>{t(($) => $.link.object)}</FieldLabel>
            <Input value={targetName} onValueChange={setTargetName} className="font-mono" autoComplete="off" spellCheck={false} />
          </Field>
        ) : null}
      </div>
      <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
        <Icon icon={Link} size="sm" aria-hidden /> {t(($) => $.link.nothingCopied)}
      </p>
    </ConfirmDialog>
  );
}
