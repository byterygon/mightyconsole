// Publish as sample (DOC-30 §3.6, §3.17.7, OQ 38; mockup sm-publish, e-refused): a copy of my saved
// request for everyone who sees the API. What goes in and what is left out is said before the
// button. The secret detector runs on the saved request: a finding is moved to a secret variable or
// kept on purpose ("Mark as not a secret", audited) before Publish works.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ApiFinding, ApiFindingWhy, ApiItemDraft } from "@/gen/api";
import { Key, LockClosed } from "@/lib/icons";
import { blocking, placeLabel, whereOf } from "./secrets";

const MAX_DESCRIPTION = 500;

export function PublishDialog({ open, onOpenChange, draft, onCheck, onMove, onPublish, canMove }: { open: boolean; onOpenChange: (open: boolean) => void; draft: ApiItemDraft; onCheck: () => Promise<readonly ApiFinding[]>; onMove: (place: string) => Promise<readonly ApiFinding[]>; onPublish: (input: { name: string; description: string; kept: string[] }) => Promise<void>; canMove: boolean }) {
  const { t } = useTranslation("api");
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState("");
  const [findings, setFindings] = useState<readonly ApiFinding[] | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(draft.name);
    setDescription("");
    setKept([]);
    setError(null);
    setFindings(null);
    onCheck().then(setFindings, (e: unknown) => (setFindings([]), setError(e instanceof Error ? e.message : String(e))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the dialog opens
  }, [open]);
  const open_ = findings ? blocking(draft, findings).filter((f) => !kept.includes(f.place)) : [];
  const why = (w: ApiFindingWhy) => {
    switch (w) {
      case "secretHeader":
        return t(($) => $.finding.secretHeader);
      case "credential":
        return t(($) => $.finding.credential);
      case "jwt":
        return t(($) => $.finding.jwt);
      case "keyPrefix":
        return t(($) => $.finding.keyPrefix);
      case "random":
        return t(($) => $.finding.random);
    }
  };
  const move = async (place: string) => {
    setBusy(true);
    setError(null);
    try {
      setFindings(await onMove(place));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      await onPublish({ name: name.trim(), description: description.trim(), kept });
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const ready = findings !== null && open_.length === 0 && name.trim() !== "" && description.length <= MAX_DESCRIPTION;
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.publish.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.publish.line)}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel>{t(($) => $.publish.name)}</FieldLabel>
            <Input value={name} onValueChange={setName} maxLength={200} />
          </Field>
          <Field invalid={description.length > MAX_DESCRIPTION}>
            <FieldLabel>{t(($) => $.publish.description)}</FieldLabel>
            <Textarea value={description} onValueChange={setDescription} rows={3} />
            <FieldDescription>{t(($) => $.publish.descriptionHint, { max: MAX_DESCRIPTION })}</FieldDescription>
          </Field>
          {open_.length > 0 ? (
            <Alert intent="danger" icon={<Icon icon={Key} />} data-testid="publish-findings">
              <AlertTitle>{t(($) => $.publish.findingsTitle, { count: open_.length })}</AlertTitle>
              <AlertDescription>
                <ul className="flex flex-col gap-stack-sm">
                  {open_.map((f) => (
                    <li key={f.place} className="flex flex-col gap-stack-xs">
                      <span>{t(($) => $.publish.finding, { place: placeLabel(draft, f), why: why(f.why) })}</span>
                      <span className="flex flex-wrap gap-inline-sm">
                        {whereOf(draft, f.place) ? (
                          <Button size="small" appearance="secondary" disabled={busy || !canMove} title={canMove ? undefined : t(($) => $.publish.noEnvironment)} onClick={() => void move(f.place)}>
                            <Icon icon={LockClosed} /> {t(($) => $.publish.move)}
                          </Button>
                        ) : null}
                        <Button size="small" appearance="subtle" onClick={() => setKept([...kept, f.place])}>
                          {t(($) => $.publish.keep)}
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <p role="alert" className="text-body-1 text-danger-fg" data-testid="publish-error">
              {error}
            </p>
          ) : null}
          <section className="flex flex-col gap-stack-xs">
            <h4 className="text-body-1-strong">{t(($) => $.publish.goesIn)}</h4>
            <p className="text-body-1">{t(($) => $.publish.goesInLine, { example: "{{cardToken}}" })}</p>
          </section>
          <section className="flex flex-col gap-stack-xs">
            <h4 className="text-body-1-strong">{t(($) => $.publish.leftOut)}</h4>
            <p className="text-body-1">{t(($) => $.publish.leftOutLine)}</p>
          </section>
        </DialogBody>
        <DialogFooter>
          <Button appearance="subtle" disabled={busy} onClick={() => onOpenChange(false)}>
            {t(($) => $.auth.cancel)}
          </Button>
          <Button appearance="primary" disabled={!ready} loading={busy} onClick={() => void publish()}>
            {t(($) => $.publish.submit)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
