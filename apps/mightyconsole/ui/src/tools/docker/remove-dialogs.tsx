// The questions before an image, a volume or a network is removed, asked by its list and by its page.
// A refusal stays in the dialog with Docker's reason (guidelines §4.9).
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { NoticeContext } from "@/app/page";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { NetworkRow, VolumeRow } from "@/gen/api";
import type { DescribedError } from "../types";
import { formatBytes, shortId, verbDone } from "./format";
import type { ImageLine } from "./ImagesTab";
import { FailureAlert, useDockerAction } from "./parts";
import { namesText } from "./resources";

export interface RemoveDialogProps<T> {
  /** What to remove; `null` closes the dialog. */
  target: T | null;
  host: string;
  connId: string;
  client: MightyClient;
  note(e: unknown): DescribedError;
  onClose(): void;
  /** Docker answered, or the call failed: read again. */
  onDone(removed: boolean): void;
}

const code = <span className="font-mono" />;

/** The dialog's frame: Cancel, the action, and a failure until the next try. */
function RemoveDialog({ open, busy, failure, initialFocus, action, onClose, children }: { open: boolean; busy: boolean; failure: ReactNode; initialFocus?: RefObject<HTMLButtonElement | null>; action: ReactNode; onClose(): void; children: ReactNode }) {
  const { t } = useTranslation("common");
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent {...(initialFocus ? { initialFocus } : {})}>
        {children}
        {failure}
        <AlertDialogFooter>
          <AlertDialogCancel {...(initialFocus ? { ref: initialFocus } : {})} disabled={busy}>
            {t(($) => $.action.cancel)}
          </AlertDialogCancel>
          {action}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Removing this row only takes a tag off: the image keeps its other tags. */
export function untagsOnly(line: ImageLine): boolean {
  return line.ref !== line.image.id && line.image.repoTags.length > 1;
}

export function RemoveImageDialog({ target, host, connId, client, note, onClose, onDone }: RemoveDialogProps<ImageLine>) {
  const { t } = useTranslation("docker");
  const notify = useContext(NoticeContext);
  const cancel = useRef<HTMLButtonElement>(null);
  const [force, setForce] = useState(false);
  const { busy, failure, run, clear } = useDockerAction(note);
  useEffect(() => {
    setForce(false);
    clear();
  }, [target, clear]);

  const remove = async (line: ImageLine) => {
    const name = line.ref === line.image.id ? shortId(line.ref) : line.ref;
    const out = await run("remove", [{ id: line.ref, name }], () => client.docker.images.remove({ connId, ids: [line.ref], force }));
    const removed = out !== null && out.failed.length === 0;
    if (removed) {
      const deleted = out.results[0]?.deleted.length ?? 0;
      notify({ title: verbDone("remove", name), description: deleted > 0 ? t(($) => $.images.deleted, { count: deleted }) : t(($) => $.images.onlyTag), type: "success" });
      onClose();
    }
    onDone(removed);
  };

  return (
    <RemoveDialog
      open={target !== null}
      busy={busy !== null}
      failure={<FailureAlert failure={failure} onClose={clear} />}
      initialFocus={cancel}
      onClose={onClose}
      action={
        target ? (
          <AlertDialogAction appearance="danger" loading={busy !== null} onClick={() => void remove(target)}>
            {untagsOnly(target) ? t(($) => $.images.removeTag) : t(($) => $.images.removeImage)}
          </AlertDialogAction>
        ) : null
      }
    >
      {target ? <RemoveImageBody line={target} host={host} force={force} onForce={setForce} /> : null}
    </RemoveDialog>
  );
}

function RemoveImageBody({ line, host, force, onForce }: { line: ImageLine; host: string; force: boolean; onForce(v: boolean): void }) {
  const name = line.ref === line.image.id ? shortId(line.image.id) : line.ref;
  const others = line.image.repoTags.filter((t) => t !== line.ref);
  const stopped = line.image.usedBy.filter((u) => u.state !== "running");
  const { t } = useTranslation("docker");
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          <Trans t={t} i18nKey={($) => $.images.removeTitle} values={{ name }} components={{ code }} />
        </AlertDialogTitle>
        <AlertDialogDescription>
          {untagsOnly(line)
            ? t(($) => $.images.tagOnly, { count: others.length, host, tags: others.join(", ") })
            : t(($) => $.images.deletedText, { size: formatBytes(line.image.size), host })}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {!untagsOnly(line) ? (
        <AlertDialogBody className="flex flex-col gap-stack-sm">
          {stopped.length > 0 ? (
            <p className="text-body-1 text-fg">
              {t(($) => $.images.stoppedUse, { names: namesText(stopped) })}
            </p>
          ) : null}
          <label className="flex items-center gap-inline-sm text-body-1 text-fg">
            <Checkbox checked={force} onCheckedChange={(c) => onForce(c === true)} /> {t(($) => $.images.force)}
            <span className="text-fg-muted">· {t(($) => $.images.forceNote)}</span>
          </label>
        </AlertDialogBody>
      ) : null}
    </>
  );
}

/** A volume goes by typing its name: its data cannot be brought back. */
export function RemoveVolumeDialog({ target, host, connId, client, note, onClose, onDone }: RemoveDialogProps<VolumeRow>) {
  const { t } = useTranslation("docker");
  const notify = useContext(NoticeContext);
  const [typed, setTyped] = useState("");
  const { busy, failure, run, clear } = useDockerAction(note);
  useEffect(() => {
    setTyped("");
    clear();
  }, [target, clear]);

  const remove = async (row: VolumeRow) => {
    const out = await run("remove", [{ id: row.name, name: row.name }], () => client.docker.volumes.remove({ connId, names: [row.name] }));
    const removed = out !== null && out.failed.length === 0;
    if (removed) {
      notify({ title: verbDone("remove", row.name), type: "success" });
      onClose();
    }
    onDone(removed);
  };

  return (
    <RemoveDialog
      open={target !== null}
      busy={busy !== null}
      failure={<FailureAlert failure={failure} onClose={clear} />}
      onClose={onClose}
      action={
        target ? (
          <AlertDialogAction appearance="danger" disabled={typed !== target.name} loading={busy !== null} onClick={() => void remove(target)}>
            {t(($) => $.volumes.removeButton)}
          </AlertDialogAction>
        ) : null
      }
    >
      {target ? (
        <>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans t={t} i18nKey={($) => $.volumes.removeTitle} values={{ name: target.name }} components={{ code }} />
            </AlertDialogTitle>
            <AlertDialogDescription>
              {target.size ? t(($) => $.volumes.textSize, { size: formatBytes(target.size), host }) : t(($) => $.volumes.text, { host })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody>
            <Field>
              <FieldLabel>
                <Trans t={t} i18nKey={($) => $.volumes.type} values={{ name: target.name }} components={{ code }} />
              </FieldLabel>
              <Input
                value={typed}
                onValueChange={setTyped}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && typed === target.name && busy === null) void remove(target);
                }}
              />
            </Field>
          </AlertDialogBody>
        </>
      ) : null}
    </RemoveDialog>
  );
}

export function RemoveNetworkDialog({ target, host, connId, client, note, onClose, onDone }: RemoveDialogProps<NetworkRow>) {
  const { t } = useTranslation("docker");
  const notify = useContext(NoticeContext);
  const { busy, failure, run, clear } = useDockerAction(note);
  useEffect(clear, [target, clear]);
  const stopped = target ? target.usedBy.filter((u) => u.state !== "running") : [];

  const remove = async (row: NetworkRow) => {
    const out = await run("remove", [{ id: row.id, name: row.name }], () => client.docker.networks.remove({ connId, ids: [row.id] }));
    const removed = out !== null && out.failed.length === 0;
    if (removed) {
      notify({ title: verbDone("remove", row.name), type: "success" });
      onClose();
    }
    onDone(removed);
  };

  return (
    <RemoveDialog
      open={target !== null}
      busy={busy !== null}
      failure={<FailureAlert failure={failure} onClose={clear} />}
      onClose={onClose}
      action={
        target ? (
          <AlertDialogAction appearance="danger" loading={busy !== null} onClick={() => void remove(target)}>
            {t(($) => $.networks.removeButton)}
          </AlertDialogAction>
        ) : null
      }
    >
      {target ? (
        <AlertDialogHeader>
          <AlertDialogTitle>
            <Trans t={t} i18nKey={($) => $.networks.removeTitle} values={{ name: target.name }} components={{ code }} />
          </AlertDialogTitle>
          <AlertDialogDescription>
            {target.subnets[0] ? t(($) => $.networks.textSubnets, { driver: target.driver, host, subnets: target.subnets.map((s) => s.subnet).join(", ") }) : t(($) => $.networks.text, { driver: target.driver, host })}{" "}
            {stopped.length > 0 ? t(($) => $.networks.stoppedAttached, { count: stopped.length, names: namesText(stopped) }) : t(($) => $.networks.noneAttached)}
          </AlertDialogDescription>
        </AlertDialogHeader>
      ) : null}
    </RemoveDialog>
  );
}
