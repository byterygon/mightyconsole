// The API's own scripts and rules (DOC-39 §3.2; mockup s-api): they run around every request of
// everyone, so the API's editors write them and the others read them.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLeaveGuard } from "@/app/leave-guard";
import { PageRegion } from "@/app/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { ApiAfterRule, ApiScripts } from "@/gen/api";
import { Save } from "@/lib/icons";
import { mayEditProfile } from "../nats/monitor/HealthRulesSheet";
import type { DescribedError, TabProps } from "../types";
import { PartBar } from "./page-parts";
import { afterOf } from "./profile";
import { ScriptsPanel } from "./ScriptsPanel";
import { scriptsOf } from "./scripts";

export function ScriptsTab({ profile, note, updateProfile }: TabProps) {
  const { t } = useTranslation("api");
  const kept = { scripts: scriptsOf(profile.fields), after: afterOf(profile.fields) };
  /** What was changed here and not saved yet. */
  const [typed, setTyped] = useState<{ scripts?: ApiScripts | undefined; after: ApiAfterRule[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const now = typed ?? kept;
  const dirty = typed !== null && JSON.stringify([typed.scripts, typed.after]) !== JSON.stringify([kept.scripts, kept.after]);
  useLeaveGuard(dirty);
  const mayEdit = mayEditProfile(profile) && updateProfile !== undefined;
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // Without any, the field goes: the server takes no null for them.
      await updateProfile!((record) => {
        const { scripts: _scripts, after: _after, ...fields } = record.fields;
        return { ...record, fields: { ...fields, ...(now.scripts ? { scripts: now.scripts } : {}), ...(now.after.length > 0 ? { after: now.after } : {}) } };
      });
      // What was typed while it saved stays.
      setTyped((latest) => (latest === typed ? null : latest));
    } catch (e) {
      setError(note(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      {mayEdit ? (
        <PartBar>
          <Button appearance="secondary" loading={saving} disabled={!dirty} onClick={() => void save()}>
            <Icon icon={Save} /> {t(($) => $.request.save)}
          </Button>
        </PartBar>
      ) : null}
      <PageRegion className="flex flex-col gap-stack-md overflow-auto p-inset-lg">
        {error ? (
          <Alert intent="danger" data-testid="save-error">
            <AlertTitle>{t(($) => $.request.notSavedTitle)}</AlertTitle>
            <AlertDescription>{error.title}</AlertDescription>
          </Alert>
        ) : null}
        <ScriptsPanel of="api" name={profile.name} api={profile.name} scripts={now.scripts} rules={now.after} onScripts={(scripts) => setTyped({ ...now, scripts })} onRules={(after) => setTyped({ ...now, after })} disabled={!mayEdit} />
      </PageRegion>
    </>
  );
}
