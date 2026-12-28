// The SSH host editor (DOC-23 §4.3, §10, TSK-114 frame routes-host-editor; TSK-144): name, host and
// port, user, authentication (a private key with its passphrase, a password, or the server's
// ssh-agent), keepalive and the trusted host key with Forget, then the profiles that use the host.
// Secrets are write-only: the form shows whether one is stored and takes a new value to replace it.
// Test logs in on the server; an unknown key asks to be trusted, and Save keeps it.
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { DockerAuth, ImpactOutput, SshHostView } from "@/gen/api";
import { directDraft } from "@/profiles/tree";
import { ImpactDialog } from "../network/ImpactDialog";
import { ReachedFromSection } from "../network/ReachedFrom";
import { draftSteps, storedSteps, useHopTree, useHostAccess } from "../network/useHopTree";
import { PlugConnected } from "@/lib/icons";
import { changesBelow, authLabel, DEFAULT_KEEPALIVE_SEC, DEFAULT_SSH_PORT, type HostErrors, type SavedHost, type SshHostDraft, type SshHostSecret, addressOf, draftOf, emptyDraft, fieldsOf, saveHost, testHost, validateHost } from "@/profiles/ssh-hosts";
import type { MightyClient } from "../client";
import { HostKeyDialog, keyTypeLabel } from "../dialogs/HostKeyDialog";
import { describeError } from "../messages";
import { ErrorState } from "../states";
import type { DescribedError } from "@/tools/types";
import { HintLabel } from "@/app/form-parts";
import { InfoHint } from "@/components/ui/info-hint";
import { isProfile, toolLabel } from "./tool-label";
import { useAccess } from "../access-ui";
import { OwnerChoice } from "../workspaces/OwnerChoice";
import { type OwnerKey, PERSONAL, creatableOwners } from "../workspaces/owners";

/** Private keys are small; anything bigger is not one. */
const MAX_KEY_FILE = 64 * 1024;

const AUTHS: readonly DockerAuth[] = ["privateKey", "password", "agent"];

export interface HostEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: MightyClient;
  /** The host to edit; none adds one. */
  host?: SshHostView | undefined;
  /** A new host's owner by default (a profile's own when made from its form). */
  ownerByDefault?: OwnerKey;
  onSaved?: (saved: SavedHost) => void;
  /** Opens a profile that uses the host. */
  onOpenUser?: (profileId: string) => void;
}

type TestState = { status: "idle" } | { status: "running" } | { status: "ok"; ms: number } | { status: "failed"; error: DescribedError };

export function HostEditor({ open, onOpenChange, client, host, ownerByDefault = PERSONAL, onSaved, onOpenUser }: HostEditorProps) {
  const { t } = useTranslation("sshHosts");
  const [draft, setDraft] = useState<SshHostDraft>(() => (host ? draftOf(host) : { ...emptyDraft(), owner: ownerByDefault }));
  const [errors, setErrors] = useState<HostErrors>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<DescribedError | null>(null);
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [trusting, setTrusting] = useState(false);
  const [impact, setImpact] = useState<ImpactOutput | null>(null);
  // Bumped when the sheet opens: the form remounts, so its sections start from the new draft.
  const [opened, setOpened] = useState(0);
  const tree = useHopTree();
  const hostAccess = useHostAccess();
  useEffect(() => {
    if (!open) return;
    setDraft(host ? draftOf(host) : { ...emptyDraft(), owner: ownerByDefault });
    setOpened((n) => n + 1);
    setErrors({});
    setSaveError(null);
    setTest({ status: "idle" });
    setImpact(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, host?.id]);

  const stored = new Set(host?.secrets.filter((s) => s.set).map((s) => s.field) ?? []);
  const readOnly = host !== undefined && host.access !== "owner" && host.access !== "edit";
  const owners = creatableOwners(useAccess().me);
  const set = (patch: Partial<SshHostDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setSecret = (key: SshHostSecret, value: string) => setDraft((d) => ({ ...d, secrets: { ...d.secrets, [key]: value } }));
  const isStored = (key: SshHostSecret) => stored.has(key) && !draft.remove.includes(key);
  const placeholder = (key: SshHostSecret, unset: string) => (isStored(key) ? t(($) => $.editor.setReplace) : unset);
  const toggleRemove = (key: SshHostSecret) => setDraft((d) => ({ ...d, remove: d.remove.includes(key) ? d.remove.filter((k) => k !== key) : [...d.remove, key] }));

  const readKeyFile = async (files: File[]) => {
    const file = files[0];
    if (!file || file.size > MAX_KEY_FILE) return;
    setSecret("privateKey", await file.text());
  };

  const save = async (impactSeen?: number) => {
    const next = validateHost(t, draft, stored);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (host && impactSeen === undefined && changesBelow(draft, host)) {
        const below = await client.lines.impact({ thing: { kind: "sshHost", id: host.id } });
        if (below.total > 0) {
          setImpact(below);
          return;
        }
      }
      const saved = await saveHost(client, draft, host, impactSeen);
      onSaved?.(saved);
      onOpenChange(false);
    } catch (e) {
      setSaveError(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const runTest = async (d: SshHostDraft = draft) => {
    const next = validateHost(t, d, stored);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setTest({ status: "running" });
    try {
      const out = await testHost(client, d, host);
      setTest({ status: "ok", ms: out.ms });
    } catch (e) {
      const error = describeError(e);
      setTest({ status: "failed", error });
      if (error.hostKey) setTrusting(true);
    }
  };
  const failedKey = test.status === "failed" ? test.error.hostKey : undefined;

  const title = host ? t(($) => $.editName, { name: host.name }) : t(($) => $.new);
  const users = host ? host.usedBy.length + host.usedByHidden : 0;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="md">
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            {!host ? t(($) => $.editor.newDescription) : users === 0 ? t(($) => $.editor.summaryUnused, { name: host.name }) : t(($) => $.editor.summaryUsed, { name: host.name, count: users })}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            key={opened}
            id="ssh-host-form"
            className="flex flex-col gap-stack-md"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field invalid={errors.name !== undefined}>
              <FieldLabel>{t(($) => $.column.name)}</FieldLabel>
              <Input value={draft.name} onValueChange={(name) => set({ name })} placeholder="bastion-prod" disabled={readOnly} required autoComplete="off" />
              <FieldDescription>{t(($) => $.editor.nameHint)}</FieldDescription>
              {errors.name ? <FieldError match>{errors.name}</FieldError> : null}
            </Field>
            <div className="flex items-start gap-inline-md">
              <Field invalid={errors.host !== undefined} className="min-w-0 flex-1">
                <FieldLabel>{t(($) => $.editor.host)}</FieldLabel>
                <Input value={draft.host} onValueChange={(v) => set({ host: v })} placeholder={t(($) => $.editor.hostPlaceholder)} disabled={readOnly} autoComplete="off" spellCheck={false} required />
                {errors.host ? <FieldError match>{errors.host}</FieldError> : null}
              </Field>
              <Field invalid={errors.port !== undefined} className="w-24">
                <FieldLabel>{t(($) => $.editor.port)}</FieldLabel>
                <Input inputMode="numeric" value={draft.port} onValueChange={(v) => set({ port: v })} placeholder={String(DEFAULT_SSH_PORT)} disabled={readOnly} />
                {errors.port ? <FieldError match>{errors.port}</FieldError> : null}
              </Field>
            </div>
            <Field invalid={errors.username !== undefined}>
              <HintLabel hint={t(($) => $.editor.usernameHint)}>{t(($) => $.editor.username)}</HintLabel>
              <Input value={draft.username} onValueChange={(v) => set({ username: v })} placeholder="deploy" disabled={readOnly} autoComplete="off" spellCheck={false} required />
              <FieldDescription>{t(($) => $.editor.usernameDocker)}</FieldDescription>
              {errors.username ? <FieldError match>{errors.username}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.column.auth)}</FieldLabel>
              <RadioGroup aria-label={t(($) => $.column.auth)} value={draft.auth} onValueChange={(v) => set({ auth: v as DockerAuth })} className="flex-row gap-inline-lg" disabled={readOnly}>
                {AUTHS.map((a) => (
                  <label key={a} className="flex items-center gap-inline-xs text-body-1">
                    <RadioGroupItem value={a} />
                    {authLabel(t, a)}
                  </label>
                ))}
              </RadioGroup>
            </Field>
            {draft.auth === "privateKey" ? (
              <>
                <Field invalid={errors.privateKey !== undefined}>
                  <HintLabel hint={t(($) => $.editor.keyShared)}>{t(($) => $.auth.privateKey)}</HintLabel>
                  <Textarea value={draft.secrets.privateKey ?? ""} onValueChange={(v) => setSecret("privateKey", v)} rows={4} spellCheck={false} placeholder={placeholder("privateKey", "-----BEGIN OPENSSH PRIVATE KEY-----")} disabled={readOnly} />
                  <FieldDescription>{t(($) => $.editor.keySecret)}</FieldDescription>
                  {errors.privateKey ? <FieldError match>{errors.privateKey}</FieldError> : null}
                </Field>
                {/* Outside the Field: a Field labels one control, and the key's text area is the one to name. */}
                <FileInput aria-label={t(($) => $.editor.keyFile)} onFilesChange={(files) => void readKeyFile(files)} chooseLabel={t(($) => $.editor.chooseKey)} emptyLabel={t(($) => $.editor.orPaste)} disabled={readOnly} />
                <Field>
                  <FieldLabel>{t(($) => $.editor.passphrase)}</FieldLabel>
                  <PasswordInput value={draft.secrets.passphrase ?? ""} onValueChange={(v) => setSecret("passphrase", v)} placeholder={placeholder("passphrase", t(($) => $.editor.passphrasePlaceholder))} autoComplete="off" disabled={readOnly} />
                </Field>
              </>
            ) : draft.auth === "password" ? (
              <Field invalid={errors.password !== undefined}>
                <FieldLabel>{t(($) => $.auth.password)}</FieldLabel>
                <PasswordInput value={draft.secrets.password ?? ""} onValueChange={(v) => setSecret("password", v)} placeholder={placeholder("password", t(($) => $.editor.notSet))} autoComplete="off" disabled={readOnly} />
                {errors.password ? <FieldError match>{errors.password}</FieldError> : null}
              </Field>
            ) : (
              <p className="text-body-1 text-fg-muted">
                {t(($) => $.editor.agent)}{" "}
                <InfoHint label={t(($) => $.editor.agentAbout)}>
                  <Trans t={t} i18nKey={($) => $.editor.agentDetail} components={{ code: <Code /> }} />
                </InfoHint>
              </p>
            )}
            {host && stored.size > 0 ? (
              <Field>
                <FieldLabel>{t(($) => $.editor.stored)}</FieldLabel>
                <FieldDescription>{t(($) => $.editor.storedHint)}</FieldDescription>
                <ul className="flex flex-col gap-stack-xs">
                  {[...stored].map((key) => (
                    <li key={key} className="flex items-center gap-inline-sm">
                      <span className="text-body-1">{key}</span>
                      <span className="text-caption-1 text-fg-muted">{draft.remove.includes(key as SshHostSecret) ? t(($) => $.editor.removedOnSave) : t(($) => $.editor.set)}</span>
                      <Button appearance="secondary" size="small" className="ms-auto" disabled={readOnly} onClick={() => toggleRemove(key as SshHostSecret)}>
                        {draft.remove.includes(key as SshHostSecret) ? t(($) => $.editor.keep) : t(($) => $.editor.remove)}
                      </Button>
                    </li>
                  ))}
                </ul>
              </Field>
            ) : null}
            <Field invalid={errors.keepaliveSec !== undefined}>
              <FieldLabel>{t(($) => $.editor.keepalive)}</FieldLabel>
              <Input inputMode="numeric" value={draft.keepaliveSec} onValueChange={(v) => set({ keepaliveSec: v })} placeholder={String(DEFAULT_KEEPALIVE_SEC)} disabled={readOnly} />
              <FieldDescription>{t(($) => $.editor.keepaliveHint)}</FieldDescription>
              {errors.keepaliveSec ? <FieldError match>{errors.keepaliveSec}</FieldError> : null}
            </Field>
            <Field>
              {draft.hostKey ? <HintLabel hint={t(($) => $.editor.hostKeyHint)}>{t(($) => $.column.hostKey)}</HintLabel> : <FieldLabel>{t(($) => $.column.hostKey)}</FieldLabel>}
              {draft.hostKey ? (
                <div className="flex items-center gap-inline-md">
                  <Code className="min-w-0 break-all">
                    {keyTypeLabel(draft.hostKey.algorithm)} · {draft.hostKey.fingerprintSha256}
                  </Code>
                  <Button size="small" appearance="subtle" onClick={() => set({ hostKey: null })} disabled={readOnly}>
                    {t(($) => $.editor.forget)}
                  </Button>
                </div>
              ) : null}
              <FieldDescription>
                {draft.hostKey
                  ? t(($) => $.editor.forgetNote)
                  : t(($) => $.editor.untrustedNote)}
              </FieldDescription>
            </Field>
            {!host ? (
              <OwnerChoice what="sshHost" owners={[...new Set([ownerByDefault, ...owners])]} value={draft.owner} onChange={(owner) => set({ owner, line: directDraft() })} />
            ) : null}
            {/* One owner to choose: say how a team gets a host, as the choice would have. */}
            {!host && new Set([ownerByDefault, ...owners]).size < 2 ? <p className="text-caption-1 text-fg-muted">{t(($) => $.editor.personalOnly)}</p> : null}
            <ReachedFromSection
              tree={tree}
              owner={draft.owner}
              selfKey={host ? `sshHost/${host.id}` : undefined}
              name={draft.name.trim() || t(($) => $.editor.fallbackName)}
              kind={{ kind: "sshHost" }}
              draft={draft.line}
              stored={host?.line?.env}
              thing={host ? { kind: "sshHost", id: host.id } : undefined}
              hostAccess={hostAccess}
              disabled={readOnly}
              onChange={(line) => set({ line })}
            />
            {host && host.usedBy.length > 0 ? (
              <Field>
                <FieldLabel>{t(($) => $.column.usedBy)}</FieldLabel>
                <FieldDescription>{t(($) => $.editor.usedByHint)}</FieldDescription>
                <ul className="flex flex-col gap-stack-xs">
                  {host.usedBy.map((u) => (
                    <li key={u.id} className="flex items-center gap-inline-sm text-body-1">
                      <span>
                        {toolLabel(t, u.tool)} <b>{u.name}</b>
                      </span>
                      {onOpenUser && isProfile(u.tool) ? (
                        <Button size="small" appearance="subtle" className="ms-auto" onClick={() => onOpenUser(u.id)}>
                          {t(($) => $.inUse.open)}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                  {host.usedByHidden > 0 ? <li className="text-caption-1 text-fg-muted">{t(($) => $.andHidden, { count: host.usedByHidden })}</li> : null}
                </ul>
              </Field>
            ) : null}
            {test.status === "ok" ? (
              <Alert intent="success">
                <AlertTitle>{t(($) => $.editor.ok)}</AlertTitle>
                <AlertDescription>
                  {t(($) => $.editor.okDetail, { address: addressOf(fieldsOf(draft)), user: draft.username.trim(), ms: test.ms })}
                </AlertDescription>
              </Alert>
            ) : test.status === "failed" ? (
              <ErrorState error={test.error} {...(failedKey ? { onTrust: () => setTrusting(true) } : {})} />
            ) : null}
            {saveError ? <ErrorState error={saveError} /> : null}
          </form>
        </SheetBody>
        <ImpactDialog
          impact={impact}
          name={host?.name ?? ""}
          now={host ? storedSteps(tree, `sshHost/${host.id}`) : []}
          after={draftSteps(tree, draft.name.trim(), draft.line)}
          onCancel={() => setImpact(null)}
          onConfirm={() => {
            const seen = impact?.total;
            setImpact(null);
            void save(seen);
          }}
        />
        <HostKeyDialog
          open={trusting && failedKey !== undefined}
          name={draft.name.trim() || t(($) => $.editor.fallbackName)}
          target={addressOf(fieldsOf(draft))}
          details={failedKey ?? null}
          onCancel={() => setTrusting(false)}
          onTrust={(key) => {
            setTrusting(false);
            const next = { ...draft, hostKey: { algorithm: key.algorithm, fingerprintSha256: key.fingerprintSha256 } };
            setDraft(next);
            void runTest(next);
          }}
        />
        <SheetFooter>
          <Button appearance="secondary" className="me-auto" loading={test.status === "running"} disabled={readOnly} onClick={() => void runTest()}>
            <Icon icon={PlugConnected} /> {t(($) => $.editor.test)}
          </Button>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          <Button appearance="primary" loading={saving} disabled={readOnly} onClick={() => void save()}>
            {t(($) => $.editor.save)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
