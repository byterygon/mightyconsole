// The Kubernetes connection form (DOC-21 §8.1, mockup p-sheet and p-edit): the kubeconfig in the
// code editor or from a file, write-only once saved (Open question 87); then its contexts as the
// server reads them (`k8s.kubeconfig.inspect`, as you type, from the draft or the saved
// kubeconfig), the ones the tree shows and the default; and the exec plugin switch.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { HintLabel } from "@/app/form-parts";
import { SecretControl } from "@/app/secret-control";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { ToggleButton } from "@/components/ui/toggle-button";
import { Eye } from "@/lib/icons";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import type { KubeconfigInfo } from "@/gen/api";
import { describeError } from "@/app/messages";
import type { ConnectionFormProps } from "../types";
import { MAX_KUBECONFIG, authLabel, credentialRanges } from "./profile";
import { shownContexts } from "./contexts";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function ConnectionForm({ fields, secrets, storedSecrets, errors, onFields, onSecrets, disabled, client, draft, profileId }: ConnectionFormProps) {
  const { t } = useTranslation("k8s");
  const typed = str(secrets["kubeconfig"]);
  const stored = storedSecrets.has("kubeconfig");
  const [info, setInfo] = useState<KubeconfigInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const allowExec = fields["allowExecPlugins"] === true;
  const [showCredentials, setShowCredentials] = useState(false);
  const credentials = useMemo(() => credentialRanges(typed), [typed]);

  // The contexts, as the server reads the kubeconfig: debounced while it is typed.
  useEffect(() => {
    if (!client || !draft || (typed.trim() === "" && !(stored && profileId))) {
      setInfo(null);
      setProblem(null);
      return undefined;
    }
    let live = true;
    const timer = setTimeout(() => {
      const d = draft();
      client.k8s.kubeconfig
        .inspect({
          draft: { name: d.name, fields: { allowExecPlugins: allowExec }, extras: null, secrets: typed.trim() === "" ? {} : { kubeconfig: typed }, line: null },
          basedOn: typed.trim() === "" ? (profileId ?? null) : null,
          context: null,
        })
        .then(
          (out) => {
            if (!live) return;
            setInfo(out);
            setProblem(null);
          },
          (e: unknown) => {
            if (!live) return;
            setInfo(null);
            setProblem(describeError(e).title);
          },
        );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, draft, typed, stored, profileId, allowExec]);

  const readFile = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    if (file.size > MAX_KUBECONFIG) {
      setFileProblem(t(($) => $.form.tooBig, { kib: MAX_KUBECONFIG / 1024 }));
      return;
    }
    setFileProblem(null);
    onSecrets({ kubeconfig: await file.text() });
  };

  const all = info?.contexts.map((c) => c.name) ?? [];
  const chosen = Array.isArray(fields["contexts"]) ? (fields["contexts"] as unknown[]).filter((c): c is string => typeof c === "string") : [];
  const shown = shownContexts(all, chosen);
  const toggle = (name: string, on: boolean) => {
    const next = on ? [...new Set([...shown, name])] : shown.filter((c) => c !== name);
    // Every context chosen is the same as none chosen: the tree then follows the kubeconfig.
    onFields({ contexts: next.length === all.length ? [] : all.filter((c) => next.includes(c)) });
  };
  const defaultContext = str(fields["defaultContext"]) || info?.currentContext || all[0] || "";

  return (
    <>
      <Field invalid={errors["kubeconfig"] !== undefined || fileProblem !== null}>
        <HintLabel hint={t(($) => $.form.kubeconfigHint)}>{t(($) => $.form.kubeconfig)}</HintLabel>
        <SecretControl secretKey="kubeconfig" noun={t(($) => $.form.kubeconfigNoun)} multiline language="yaml" rows={12} concealed={showCredentials ? undefined : credentials} value={typed} onValueChange={(v) => onSecrets({ kubeconfig: v })} placeholder="apiVersion: v1&#10;kind: Config&#10;…" disabled={disabled} />
        <div className="flex flex-wrap items-center gap-inline-sm">
          <FileInput className="min-w-0 flex-1" aria-label={t(($) => $.form.upload)} onFilesChange={(files) => void readFile(files)} chooseLabel={t(($) => $.form.upload)} emptyLabel={t(($) => $.form.uploadEmpty)} disabled={disabled} />
          {credentials.length > 0 ? (
            <ToggleButton size="small" pressed={showCredentials} onPressedChange={setShowCredentials}>
              <Icon icon={Eye} />
              {t(($) => $.form.showCredentials)}
            </ToggleButton>
          ) : null}
        </div>
        <FieldDescription>{t(($) => $.form.kubeconfigLine)}</FieldDescription>
        {errors["kubeconfig"] ? <FieldError match>{errors["kubeconfig"]}</FieldError> : null}
        {fileProblem ? <FieldError match>{fileProblem}</FieldError> : null}
      </Field>

      <Field>
        <FieldLabel>{t(($) => $.form.contexts)}</FieldLabel>
        {problem ? <p className="text-body-1 text-danger-fg">{problem}</p> : null}
        {info === null && problem === null ? <p className="text-body-1 text-fg-muted">{t(($) => $.form.contextsEmpty)}</p> : null}
        {info !== null ? (
          <RadioGroup aria-label={t(($) => $.form.defaultContext)} value={defaultContext} onValueChange={(v) => onFields({ defaultContext: String(v) })} disabled={disabled} className="gap-stack-sm">
            {info.contexts.map((c) => (
              <div key={c.name} className="flex items-start gap-inline-md">
                <Checkbox aria-label={t(($) => $.form.showContext, { name: c.name })} checked={shown.includes(c.name)} onCheckedChange={(on) => toggle(c.name, on === true)} disabled={disabled} />
                <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
                  <span className="flex flex-wrap items-center gap-inline-sm">
                    <span className="font-mono text-body-1-strong">{c.name}</span>
                    <Badge appearance="tint" variant="neutral">{authLabel(c.authKind)}</Badge>
                    {c.namespace ? <span className="text-caption-1 text-fg-muted">{t(($) => $.form.namespaceIs, { namespace: c.namespace })}</span> : null}
                  </span>
                  <span className="truncate font-mono text-caption-1 text-fg-muted">{c.server}</span>
                  {c.refused ? <span className="text-caption-1 text-danger-fg">{c.refused}</span> : null}
                </div>
                <RadioGroupItem value={c.name} aria-label={t(($) => $.form.makeDefault, { name: c.name })} disabled={disabled || c.refused !== undefined} />
              </div>
            ))}
          </RadioGroup>
        ) : null}
        {info?.warnings.map((w) => (
          <p key={w} className="text-caption-1 text-warning-fg">
            {w}
          </p>
        ))}
        <FieldDescription>{t(($) => $.form.contextsLine)}</FieldDescription>
      </Field>

      <Field>
        <label className="flex items-center gap-inline-md text-body-1">
          <Switch checked={allowExec} onCheckedChange={(on) => onFields({ allowExecPlugins: on })} disabled={disabled} /> {t(($) => $.form.allowExec)}
        </label>
        <FieldDescription>{t(($) => $.form.allowExecLine)}</FieldDescription>
      </Field>
    </>
  );
}
