// Put a key through the messaging core's Composer (§6.3 "Put through the Composer"): the key, an
// optional expected revision (only if the key is still at it; 0: only if it does not exist yet),
// and the value with its codec and schema. KV entries have no headers. A wrong revision is
// Conflict: the sheet says so and keeps the draft.
import { useSheetGuard } from "@/app/leave-guard";
import { useCallback, useEffect, useState } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { MightyClient } from "@/app/client";
import type * as api from "@/gen/api";
import { Composer, type ComposerDraft, EMPTY_DRAFT } from "@/messaging/Composer";
import { describeError, schemaChoices } from "@/messaging/compose-helpers";
import type { ProfileRecord } from "@/profiles/record";
import { parseCount } from "./stream-form";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { formatCount, formatDuration } from "./format";
import { TtlField, TtlOff } from "./TtlField";
import { EMPTY_TTL, type TtlDraft, ttlOf, ttlProblem } from "./ttl";

const KEY = /^[-/_=A-Za-z0-9]+(\.[-/_=A-Za-z0-9]+)*$/;

/** Why a key cannot be put, or null. */
export function validateKey(key: string): string | null {
  const k = key.trim();
  if (k === "") return i18n.t(($) => $.invalid.keyRequired, { ns: "nats" });
  if (!KEY.test(k)) return i18n.t(($) => $.invalid.keyCharacters, { ns: "nats" });
  return null;
}

export interface KvPutSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  bucket: string;
  /** The key and its current revision when putting a new value of an existing key. */
  initial?: { key: string; revision?: number; draft?: ComposerDraft };
  profile: ProfileRecord;
  connId: string;
  client: MightyClient;
  /** The bucket allows a TTL per key (limit markers) and how long an expired key's delete marker stays. */
  perKeyTtl?: { allowed: boolean; markerMs?: number | undefined };
  /** Opens Edit bucket, where a TTL on each key can be turned on. */
  onEditBucket?: () => void;
  onPut(key: string, revision: number): void;
}

export function KvPutSheet({ open, onOpenChange, bucket, initial, profile, connId, client, perKeyTtl, onEditBucket, onPut }: KvPutSheetProps) {
  const { t } = useTranslation("nats");
  const [key, setKey] = useState("");
  const [expect, setExpect] = useState("");
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const [ttl, setTtl] = useState<TtlDraft>(EMPTY_TTL);
  const releaseGuard = useSheetGuard(open, { key, expect, draft, ttl });
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    setKey(initial?.key ?? "");
    setExpect(initial?.revision !== undefined ? String(initial.revision) : "");
    setDraft(initial?.draft ?? EMPTY_DRAFT);
    setTtl(EMPTY_TTL);
    setFieldError(null);
  }, [open, initial]);
  const encode = useCallback((payload: api.ComposePayload) => client.messaging.encode({ connId, target: { kind: "kvBucket", bucket }, part: "value", payload }), [client, connId, bucket]);
  const inspect = useCallback((schema: api.SchemaRef, messageType: string | null) => client.messaging.schemas.inspect({ connId, schema, messageType }), [client, connId]);
  const expectN = parseCount(expect);
  const send = async (d: ComposerDraft) => {
    const problem = validateKey(key);
    if (problem) {
      setFieldError({ field: "key", message: problem });
      throw new Error(problem);
    }
    if (expectN !== null && Number.isNaN(expectN)) {
      setFieldError({ field: "expectRevision", message: t(($) => $.invalid.revision) });
      throw new Error(t(($) => $.invalid.revision));
    }
    const ttlText = perKeyTtl?.allowed ? ttlProblem(ttl) : null;
    if (ttlText) throw new Error(ttlText);
    setFieldError(null);
    try {
      const out = await client.nats.kv.put({ connId, bucket, key: key.trim(), payload: d.value, expectRevision: expectN, ttl: perKeyTtl?.allowed ? ttlOf(ttl) : null });
      releaseGuard();
      onPut(key.trim(), out.revision);
      return t(($) => $.kvPut.written, { key: key.trim(), revision: String(out.revision), bytes: formatCount(out.bytes) });
    } catch (e) {
      const err = describeError(e);
      if (err.field === "key" || err.field === "expectRevision") setFieldError({ field: err.field, message: err.title });
      throw e;
    }
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t(($) => $.kvPut.title, { bucket })}</SheetTitle>
          <SheetDescription>{t(($) => $.kvPut.subtitle, { profile: profile.name })}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex min-h-0 flex-col">
          <Composer
            withHeaders={false}
            target={
              <>
                <Field className="min-w-0 flex-1" invalid={fieldError?.field === "key"}>
                  <FieldLabel>{t(($) => $.term.keyTitle)}</FieldLabel>
                  <Input value={key} onValueChange={setKey} placeholder="feature.checkout" className="font-mono" spellCheck={false} autoComplete="off" />
                  {fieldError?.field === "key" ? <FieldError match>{fieldError.message}</FieldError> : null}
                </Field>
                <Field className="w-auto" invalid={fieldError?.field === "expectRevision"}>
                  <FieldLabel>{t(($) => $.kvPut.onlyIf)}</FieldLabel>
                  <Input value={expect} onValueChange={setExpect} inputMode="numeric" placeholder={t(($) => $.kvPut.any)} className="font-mono" />
                  <FieldDescription>{t(($) => $.kvPut.onlyIfDescription)}</FieldDescription>
                  {fieldError?.field === "expectRevision" ? <FieldError match>{fieldError.message}</FieldError> : null}
                </Field>
                {perKeyTtl?.allowed ? (
                  <TtlField value={ttl} onChange={setTtl} description={perKeyTtl.markerMs !== undefined ? t(($) => $.kvPut.ttlDescription, { marker: formatDuration(perKeyTtl.markerMs) }) : t(($) => $.kvPut.ttlDescriptionNoMarker)} />
                ) : perKeyTtl ? (
                  <TtlOff reason={t(($) => $.kvPut.ttlOff, { bucket })} {...(onEditBucket ? { action: { label: t(($) => $.kv.editBucket), onClick: onEditBucket } } : {})} />
                ) : null}
              </>
            }
            schemas={schemaChoices(profile)}
            draft={draft}
            onDraftChange={setDraft}
            encode={encode}
            inspect={inspect}
            onSend={send}
            describe={(e) => {
              const d = describeError(e);
              return d.field === "payload" ? { ...d, field: "value" } : d;
            }}
          />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
