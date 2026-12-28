// One variable's value in an editor, with its type (DOC-40 §4.3; mockup api-auth v-long: "Edit
// value…"); a secret is replaced without being shown.
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/app/messages";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectItem } from "@/components/ui/select";
import type { JsonValue } from "@/gen/api";
import { useTypeWord, useWrongType } from "./from-word";
import { VALUE_TYPES, type ValueType, typeOf, valueFrom, valueText } from "./variables";

export function ValueDialog({ name, value, secret, onClose, onSave }: { name: string; value: JsonValue | undefined; secret: boolean; onClose(): void; onSave(value: JsonValue): Promise<void> }) {
  const { t } = useTranslation("api");
  const typeWord = useTypeWord();
  const wrongType = useWrongType();
  const [type, setType] = useState<ValueType>(typeOf(value));
  const [text, setText] = useState(() => (secret ? "" : typeOf(value) === "json" ? JSON.stringify(value, null, 2) : valueText(value)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = (next: string) => (setText(next), setError(null));
  const save = async (e?: FormEvent) => {
    e?.stopPropagation();
    e?.preventDefault();
    const read = secret ? text : valueFrom(text, type);
    if (read === undefined || (secret && text === "")) return setError(secret ? t(($) => $.vars.enterValue) : wrongType(type));
    setBusy(true);
    try {
      await onSave(read);
      onClose();
    } catch (err) {
      setError(describeError(err).title);
      setBusy(false);
    }
  };
  const label = secret ? t(($) => $.vars.newSecret) : t(($) => $.request.colValue);
  return (
    <Dialog open size={secret ? "sm" : "lg"} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form className="contents" onSubmit={(e) => void save(e)}>
          <DialogHeader>
            <DialogTitle className="truncate" title={name}>
              {t(($) => $.vars.valueOf, { name })}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            {secret ? null : (
              <Field>
                <FieldLabel>{t(($) => $.request.colType)}</FieldLabel>
                <Select className="w-field" items={VALUE_TYPES.map((v) => ({ value: v, label: typeWord(v) }))} value={type} onValueChange={(v) => (setType(v as ValueType), setError(null))}>
                  {VALUE_TYPES.map((v) => (
                    <SelectItem key={v} value={v}>
                      {typeWord(v)}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            )}
            <Field invalid={error !== null}>
              <FieldLabel>{label}</FieldLabel>
              {secret ? <PasswordInput autoComplete="off" value={text} onValueChange={change} /> : <CodeEditor aria-label={t(($) => $.vars.valueOf, { name })} language={type === "json" ? "json" : "plaintext"} rows={7} maxRows={18} lineNumbers={false} invalid={error !== null} value={text} onValueChange={change} onSubmit={() => void save()} />}
              {secret ? <FieldDescription>{t(($) => $.vaults.writeOnly)}</FieldDescription> : null}
              {error ? <FieldError match>{error}</FieldError> : null}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy}>
              {t(($) => $.request.save)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
