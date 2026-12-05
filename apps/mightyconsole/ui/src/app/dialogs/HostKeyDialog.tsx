// The SSH host key dialog (Mightyconsole spec §10.2, TSK-81 mockup frames docker-hostkey and
// docker-hostkey-changed). A connect that fails with `HostKey` names the key the host presented;
// nothing was sent to the host. First use: the algorithm and the SHA-256 fingerprint to compare
// with the host owner's, then "Trust and connect". A changed key: a danger message, the trusted
// and the presented keys side by side, and "Replace the trusted key". There is no "connect once
// anyway": Cancel leaves the profile as it was and the connection closed.
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Code } from "@/components/ui/code";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import type { HostKeyDetails, HostKeyFingerprint } from "@/gen/api";
import { LockClosed, Warning } from "@/lib/icons";
import { CopyButton } from "../page";
import { InfoHint } from "@/components/ui/info-hint";
import { Trans, useTranslation } from "react-i18next";

/** "ED25519", "ECDSA-P256", "RSA" for an SSH algorithm name. */
export function keyTypeLabel(algorithm: string): string {
  switch (algorithm) {
    case "ssh-ed25519":
      return "ED25519";
    case "ecdsa-sha2-nistp256":
      return "ECDSA-P256";
    case "ecdsa-sha2-nistp384":
      return "ECDSA-P384";
    case "ecdsa-sha2-nistp521":
      return "ECDSA-P521";
    case "ssh-rsa":
      return "RSA";
    default:
      return algorithm;
  }
}

/** The host key file `ssh-keygen -lf` reads on the host for this algorithm. */
export function hostKeyFile(algorithm: string): string {
  const type = algorithm === "ssh-ed25519" ? "ed25519" : algorithm.startsWith("ecdsa-") ? "ecdsa" : algorithm === "ssh-rsa" ? "rsa" : "*";
  return `/etc/ssh/ssh_host_${type}_key.pub`;
}

/** The key the profile stores when the person trusts what the host presented. */
export function presentedKey(details: HostKeyDetails): HostKeyFingerprint {
  return { algorithm: details.algorithm, fingerprintSha256: details.fingerprintSha256 };
}

export interface HostKeyDialogProps {
  open: boolean;
  /** The profile's name, "build-host". */
  name: string;
  /** `host:port` the key came from. */
  target: string;
  details: HostKeyDetails | null;
  onCancel: () => void;
  onTrust: (key: HostKeyFingerprint) => void;
}

export function HostKeyDialog({ open, name, target, details, onCancel, onTrust }: HostKeyDialogProps) {
  const { t } = useTranslation("dialogs");
  const changed = details?.state === "changed";
  const fingerprint = details?.fingerprintSha256 ?? "";
  const algorithm = details?.algorithm ?? "";
  return (
    <AlertDialog open={open && details !== null} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {changed ? (
              <span className="flex items-center gap-inline-sm">
                <Icon icon={Warning} className="text-danger-fg" /> {t(($) => $.hostKey.changedTitle, { name })}
              </span>
            ) : (
              t(($) => $.hostKey.trustTitle, { name })
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {changed
              ? t(($) => $.hostKey.changedLine, { target })
              : (
                <>
                  {t(($) => $.hostKey.firstLine, { target })}{" "}
                  <InfoHint label={t(($) => $.hostKey.aboutLabel)}>{t(($) => $.hostKey.about)}</InfoHint>
                </>
              )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogBody className="flex flex-col gap-stack-md">
          {changed ? (
            <Alert intent="danger">
              <AlertDescription>{t(($) => $.hostKey.warning)}</AlertDescription>
            </Alert>
          ) : null}
          <DescriptionList>
            {changed && details?.expected ? (
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.hostKey.trusted)}</DescriptionListTerm>
                <DescriptionListDetails>
                  <Code>
                    {keyTypeLabel(details.expected.algorithm)} · {details.expected.fingerprintSha256}
                  </Code>
                </DescriptionListDetails>
              </DescriptionListItem>
            ) : (
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.hostKey.algorithm)}</DescriptionListTerm>
                <DescriptionListDetails>{keyTypeLabel(algorithm)}</DescriptionListDetails>
              </DescriptionListItem>
            )}
            <DescriptionListItem>
              <DescriptionListTerm>{changed ? t(($) => $.hostKey.presented) : t(($) => $.hostKey.fingerprint)}</DescriptionListTerm>
              <DescriptionListDetails>
                <span className="flex min-w-0 items-center gap-inline-xs">
                  <Code className={changed ? "break-all text-danger-fg" : "break-all"}>{changed ? `${keyTypeLabel(algorithm)} · ${fingerprint}` : fingerprint}</Code>
                  <CopyButton value={fingerprint} what={t(($) => $.hostKey.fingerprintNoun)} />
                </span>
              </DescriptionListDetails>
            </DescriptionListItem>
          </DescriptionList>
          <p className="text-body-1 text-fg-muted">
            {changed ? (
              <Trans t={t} i18nKey={($) => $.hostKey.checkChanged} values={{ file: hostKeyFile(algorithm) }} components={{ code: <Code /> }} />
            ) : (
              <Trans t={t} i18nKey={($) => $.hostKey.checkFirst} values={{ file: hostKeyFile(algorithm) }} components={{ code: <Code /> }} />
            )}
          </p>
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
          {changed ? (
            <AlertDialogAction appearance="danger" onClick={() => details && onTrust(presentedKey(details))}>
              {t(($) => $.hostKey.replace)}
            </AlertDialogAction>
          ) : (
            <AlertDialogAction appearance="primary" onClick={() => details && onTrust(presentedKey(details))}>
              <Icon icon={LockClosed} /> {t(($) => $.hostKey.trust)}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
