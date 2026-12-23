// Settings → Databases → BI tools (DOC-33 §8, mockup a-bi-settings, a-bi-empty): each link an
// expander with its name and URL template, saved at once on the account (a field on leaving it).
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { SettingsExpander } from "@/components/ui/settings-expander";
import { SettingsGroup } from "@/components/ui/settings-group";
import { useToast } from "@/components/ui/toast";
import { Add, ChevronDown, Open } from "@/lib/icons";
import type { BiTool } from "@/gen/api";
import { isBiUrl, MAX_BI_NAME, MAX_BI_TOOLS, saveBiTools, useBiTools } from "./bi-tools";
import type { MightyClient } from "./client";
import { describeError } from "./messages";

/** A preset's host: a link to it goes nowhere, so it is not saved until the person changes it. */
const isExample = (url: string) => /^https?:\/\/([^/?#]*\.)?example\.com(:\d+)?([/?#]|$)/i.test(url);

function BiToolCard({ tool, draft, onSave, onRemove }: { tool: BiTool; draft: boolean; onSave(next: BiTool): void; onRemove(): void }) {
  const { t } = useTranslation("settings");
  const [name, setName] = useState(tool.name);
  const [url, setUrl] = useState(tool.url);
  const badName = name.trim() === "";
  const badUrl = !isBiUrl(url);
  const commit = () => {
    if (!badName && !badUrl && !(draft && isExample(url)) && (name !== tool.name || url !== tool.url)) onSave({ name, url });
  };
  return (
    <SettingsExpander icon={Open} label={tool.name} value={tool.url} defaultOpen={draft}>
      {draft ? <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.bi.draft)}</p> : null}
      <Field invalid={badName}>
        <FieldLabel>{t(($) => $.bi.name)}</FieldLabel>
        <Input value={name} onValueChange={setName} onBlur={commit} maxLength={MAX_BI_NAME} />
        {badName ? <FieldError match>{t(($) => $.bi.nameError)}</FieldError> : null}
      </Field>
      <Field invalid={badUrl}>
        <FieldLabel>{t(($) => $.bi.url)}</FieldLabel>
        <Input value={url} onValueChange={setUrl} onBlur={commit} className="font-mono" spellCheck={false} autoComplete="off" />
        <FieldDescription>{t(($) => $.bi.urlHint, { sql: "{sql}", database: "{database}", schema: "{schema}", table: "{table}" })}</FieldDescription>
        {badUrl ? <FieldError match>{t(($) => $.bi.urlError)}</FieldError> : null}
      </Field>
      <div>
        <Button size="small" appearance="secondary" onClick={onRemove}>
          {t(($) => $.bi.remove)}
        </Button>
      </div>
    </SettingsExpander>
  );
}

export function BiToolsSettings({ client }: { client: MightyClient }) {
  const { t } = useTranslation("settings");
  const toast = useToast();
  const tools = useBiTools();
  // A preset just added, kept on this page until its host is the person's own.
  const [draft, setDraft] = useState<BiTool | null>(null);
  const cards = draft ? [...tools, draft] : tools;
  // Keys that survive an edit and a draft's first save, so an open card stays open.
  const [keys, setKeys] = useState<number[]>([]);
  const keyOf = (i: number) => keys[i] ?? i;
  const save = (next: BiTool[]) => void saveBiTools(client, next).catch((e) => toast.add({ title: t(($) => $.bi.notSaved), description: describeError(e).title, type: "error" }));
  const add = (tool: BiTool) => {
    setKeys([...tools.map((_, i) => keyOf(i)), Math.max(tools.length, ...keys) + 1]);
    setDraft(tool);
  };
  // The templates to start from (DOC-19 OQ 3): the host is the person's to change.
  const presets: BiTool[] = [
    { name: t(($) => $.bi.generic), url: "https://bi.example.com/?query={sql}" },
    { name: "Superset · SQL Lab", url: "https://superset.example.com/sqllab/?sql={sql}" },
    { name: "Metabase · Search", url: "https://metabase.example.com/search?q={table}" },
  ];
  return (
    <SettingsGroup label={t(($) => $.bi.title)}>
      {cards.length === 0 ? <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.bi.empty)}</p> : null}
      {cards.map((tool, i) => (
        <BiToolCard
          key={keyOf(i)}
          tool={tool}
          draft={i === tools.length}
          onSave={(next) => {
            if (i === tools.length) setDraft(null);
            save(i === tools.length ? [...tools, next] : tools.map((x, j) => (j === i ? next : x)));
          }}
          onRemove={() => {
            setKeys(cards.map((_, j) => keyOf(j)).filter((_, j) => j !== i));
            if (i === tools.length) setDraft(null);
            else save(tools.filter((_, j) => j !== i));
          }}
        />
      ))}
      <div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button appearance="secondary" />} disabled={cards.length >= MAX_BI_TOOLS}>
            <Icon icon={Add} /> {t(($) => $.bi.add)} <Icon icon={ChevronDown} size="xs" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {presets.map((preset) => (
              <DropdownMenuItem key={preset.url} onClick={() => add(preset)}>
                {preset.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p className="m-0 text-caption-1 text-fg-muted">{t(($) => $.bi.private)}</p>
    </SettingsGroup>
  );
}
