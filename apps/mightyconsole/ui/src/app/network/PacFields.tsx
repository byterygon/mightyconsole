// The PAC file of a line (DOC-29, TSK-416): typed, dropped, or fetched from its link by the server,
// which shows it before it is saved. A stored file is read when the form shows it; the draft holds
// a text only when it is another one, so an unchanged form changes nothing.
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ServicesContext } from "@/app/client";
import { HintLabel } from "@/app/form-parts";
import { describeError } from "@/app/messages";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Textarea } from "@/components/ui/textarea";
import type { Thing } from "@/gen/api";
import { type LineDraft, type PacDraft, pacChanged } from "@/profiles/tree";

/** The server's limit of a file. */
const MAX_FILE = 1024 * 1024;

export function PacFields({ draft, thing, copy = false, disabled, onChange }: { draft: LineDraft; thing?: Thing | undefined; copy?: boolean | undefined; disabled: boolean; onChange: (d: LineDraft) => void }) {
  const { t } = useTranslation("network");
  const client = useContext(ServicesContext)?.client;
  const pac = draft.pac;
  const [saved, setSaved] = useState<string | null>(null);
  const [link, setLink] = useState(pac.url);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // An answer that comes late joins what was typed meanwhile.
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  });
  const set = (patch: Partial<PacDraft>) => onChange({ ...latest.current, pac: { ...latest.current.pac, ...patch } });
  // Another file by hand did not come from the link.
  const typed = (text: string) => set(text === saved && !copy ? { text: null, url: pac.stored?.url ?? "" } : { text, url: "" });

  const key = thing ? `${thing.kind}/${thing.id}` : null;
  const wanted = pac.stored !== null && pac.text === null && saved === null;
  useEffect(() => {
    if (!wanted || !thing || !client) return;
    let live = true;
    client.lines.pac({ thing }).then(
      ({ text }) => {
        if (!live) return;
        setSaved(text);
        // A copy is another thing: it has no stored file to keep.
        if (copy) set({ text });
      },
      (e: unknown) => live && setFailed(describeError(e).title),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, key, client]);

  const fetchFile = async () => {
    if (!client) return;
    setBusy(true);
    setFailed(null);
    try {
      const url = link.trim();
      const { text } = await client.lines.fetchPac({ url });
      set({ text: text === saved && !copy ? null : text, url });
    } catch (e) {
      setFailed(describeError(e).title);
    } finally {
      setBusy(false);
    }
  };
  const take = async (file: File | undefined) => {
    setFailed(null);
    if (!file) return;
    if (file.size > MAX_FILE) return setFailed(t(($) => $.pac.tooLarge));
    typed(await file.text());
  };
  const keptPassword = pac.stored?.user !== undefined && !copy && !pacChanged({ ...pac, password: "" });

  return (
    <>
      <Field>
        <FieldLabel>{t(($) => $.pac.link)}</FieldLabel>
        <div className="flex items-center gap-inline-xs">
          <Input value={link} onValueChange={setLink} placeholder="http://wpad.example.com/proxy.pac" className="font-mono" spellCheck={false} disabled={disabled} />
          <Button appearance="secondary" onClick={() => void fetchFile()} disabled={disabled || busy || link.trim() === ""}>
            {t(($) => $.pac.fetch)}
          </Button>
        </div>
        <FieldDescription>{t(($) => $.pac.linkHint)}</FieldDescription>
      </Field>
      {failed ? (
        <Alert intent="danger">
          <AlertDescription>{failed}</AlertDescription>
        </Alert>
      ) : null}
      <Field>
        <HintLabel hint={t(($) => $.pac.fileHint)}>{t(($) => $.pac.file)}</HintLabel>
        <Textarea value={pac.text ?? saved ?? ""} onValueChange={typed} rows={6} className="font-mono" spellCheck={false} disabled={disabled} />
        {pac.url ? <FieldDescription>{t(($) => $.pac.fetched, { url: pac.url })}</FieldDescription> : null}
      </Field>
      <Field>
        <FieldLabel>{t(($) => $.pac.choose)}</FieldLabel>
        <FileInput accept=".pac,.dat,.js,.txt" onFilesChange={(files) => void take(files[0])} disabled={disabled} />
      </Field>
      <div className="grid grid-cols-2 items-start gap-inline-md">
        <Field>
          <FieldLabel>{t(($) => $.proxy.username)}</FieldLabel>
          <Input value={pac.user} onValueChange={(user) => set({ user })} placeholder={t(($) => $.proxy.noLogin)} autoComplete="off" spellCheck={false} disabled={disabled} />
        </Field>
        <Field>
          <HintLabel hint={t(($) => $.pac.passwordHint)}>{t(($) => $.proxy.password)}</HintLabel>
          <PasswordInput value={pac.password} onValueChange={(password) => set({ password })} placeholder={keptPassword ? t(($) => $.field.envSet) : t(($) => $.field.envUnset)} autoComplete="off" disabled={disabled} />
        </Field>
      </div>
    </>
  );
}
