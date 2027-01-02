// Upload a GraphQL schema (DOC-41 §5.1): one file, SDL or the JSON of an introspection, for everyone who
// uses the API. Only its editors come here; the server checks that again and says what is wrong in the file.
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { upload } from "./BodyPanel";
import { schemaChanged } from "./graphql-schema";

const TYPES = [".graphql", ".graphqls", ".gql", ".json", ".txt"];
/** The server's `schema::MAX_BYTES`. */
const MAX_MIB = 32;

export function GraphqlUpload({ client, connId, onClose, onUploaded }: { client: MightyClient; connId: string; onClose(): void; onUploaded?: () => void }) {
  const { t } = useTranslation("api");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!file || busy) return;
    setBusy(true);
    setFailed(null);
    let uploadId: string | undefined;
    try {
      uploadId = (await upload(client, connId, file)).uploadId ?? undefined;
      const { refused, sync } = await client.api.schema.upload({ connId, kind: "graphql", files: [{ uploadId: uploadId!, path: file.name }], importPaths: null });
      if (!sync) return setFailed([refused?.line ? t(($) => $.graphql.line, { line: refused.line, message: refused.message }) : (refused?.message ?? ""), refused?.file && refused.file !== file.name ? refused.file : ""].filter(Boolean).join(" · "));
      schemaChanged(connId);
      onUploaded?.();
      onClose();
    } catch (err) {
      setFailed(describeError(err).title);
    } finally {
      if (uploadId) void client.api.uploads.abort({ connId, uploadId }).catch(() => undefined);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form className="contents" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>{t(($) => $.graphql.uploadTitle)}</DialogTitle>
            <DialogDescription>{t(($) => $.graphql.uploadLine)}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-stack-md">
            <Field>
              <FieldLabel>{t(($) => $.graphql.uploadFile)}</FieldLabel>
              <FileInput disabled={busy} accept={TYPES.join(",")} onFilesChange={([next]) => (setFile(next ?? null), setFailed(null))} />
              <FieldDescription>{t(($) => $.graphql.uploadTypes, { types: TYPES.join(", "), size: MAX_MIB })}</FieldDescription>
            </Field>
            {failed ? (
              <Alert intent="danger" data-testid="upload-failed">
                <AlertTitle>{t(($) => $.graphql.uploadFailed)}</AlertTitle>
                <AlertDescription className="wrap-anywhere">{failed}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <DialogFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy} disabled={!file}>
              {t(($) => $.graphql.uploadDo)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
