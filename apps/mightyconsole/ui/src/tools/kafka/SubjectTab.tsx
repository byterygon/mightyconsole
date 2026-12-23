// `kafka.subject { subject }` (DOC-21 §7.3 "Subject"): the subject's versions; the chosen one's
// schema (read-only editor with Protobuf or JSON highlighting), id and references (each opens its
// subject); the compatibility level (the subject's own, or the global one it follows; set here);
// the topics its name points to; and Register new version: the editor, the type, the references
// (as JSON), normalize, Check compatibility first. Register is on only after a check of exactly
// this text said it is compatible.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import { LinkButton, NoticeContext, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { KafkaCheckOutput, KafkaRegistrySchema, KafkaSubjectTopic, SchemaReference, SchemaType } from "@/gen/api";
import { ArrowClockwise, BookOpen } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { LevelSelect, subjectPlace } from "./RegistryTab";
import { topicPlace } from "./TopicsTab";

export const subjectTitle = (params: Record<string, unknown>) => (typeof params["subject"] === "string" ? params["subject"] : "");

const TYPES: readonly SchemaType[] = ["avro", "protobuf", "jsonschema"];
const languageOf = (type: SchemaType) => (type === "protobuf" ? "protobuf" : "json");

/** The references as typed (a JSON array of `{ name, subject, version }`), or why not. */
export function parseReferences(text: string): SchemaReference[] | { error: string } {
  if (text.trim() === "") return [];
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v) || !v.every((r) => typeof r === "object" && r !== null && typeof r.name === "string" && typeof r.subject === "string" && Number.isInteger(r.version))) throw new Error("shape");
    return v as SchemaReference[];
  } catch {
    return { error: "references" };
  }
}

export function SubjectTab({ tab, profile, connId, client, useTabActions, note, openTab, go: goProp }: TabProps) {
  const { t } = useTranslation("kafka");
  const notify = useContext(NoticeContext);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const subject = subjectTitle(tab.params);
  const [versions, setVersions] = useState<number[] | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [schema, setSchema] = useState<KafkaRegistrySchema | null>(null);
  const [level, setLevel] = useState<{ own: string | null; global: string | null } | null>(null);
  const [topics, setTopics] = useState<KafkaSubjectTopic[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  // Register new version.
  const [draft, setDraft] = useState<{ text: string; type: SchemaType; references: string; normalize: boolean } | null>(null);
  const [check, setCheck] = useState<{ key: string; out: KafkaCheckOutput } | null>(null);
  const [busy, setBusy] = useState<"check" | "register" | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const registerGate = useGateFor("kafka.registry.register", t(($) => $.registry.refusalRegister), profile);
  const levelGate = useGateFor("kafka.registry.setCompatibility", t(($) => $.registry.refusalLevel), profile);
  const generation = useRef(0);

  const load = useCallback(
    async (at: number | null = null) => {
      if (connId === null || subject === "") return;
      const mine = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const [list, s, info, subjects, found] = await Promise.all([
          client.kafka.registry.versions({ connId, subject }),
          client.kafka.registry.schema({ connId, subject, version: at ?? "latest", id: null }),
          client.kafka.registry.info({ connId }),
          client.kafka.registry.subjects({ connId }),
          client.kafka.registry.topicsForSubject({ connId, subject }),
        ]);
        if (mine !== generation.current) return;
        setVersions(list);
        setSchema(s);
        setVersion(s.version ?? null);
        setLevel({ own: subjects.find((x) => x.subject === subject)?.compatibility ?? null, global: info.compatibility ?? null });
        setTopics(found);
      } catch (e) {
        if (mine === generation.current) setError(note(e));
      } finally {
        if (mine === generation.current) setLoading(false);
      }
    },
    [client, connId, subject, note],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load(version) });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const show = async (v: number) => {
    setVersion(v);
    try {
      setSchema(await client.kafka.registry.schema({ connId, subject, version: v, id: null }));
    } catch (e) {
      setError(note(e));
    }
  };
  const setOwnLevel = async (l: string) => {
    try {
      await client.kafka.registry.setCompatibility({ connId, subject, level: l });
      notify({ title: t(($) => $.registry.subjectLevelSet, { subject, level: l }), type: "success" });
      void load(version);
    } catch (e) {
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
    }
  };
  const references = draft ? parseReferences(draft.references) : [];
  const key = draft && !("error" in references) ? JSON.stringify({ text: draft.text, type: draft.type, references }) : null;
  const checked = check !== null && check.key === key ? check.out : null;
  const runCheck = async () => {
    if (!draft || "error" in references) {
      setDraftError(t(($) => $.registry.invalidReferences));
      return;
    }
    setDraftError(null);
    setBusy("check");
    try {
      setCheck({ key: key!, out: await client.kafka.registry.check({ connId, subject, schema: draft.text, schemaType: draft.type, references, against: null }) });
    } catch (e) {
      setDraftError(note(e).title);
    } finally {
      setBusy(null);
    }
  };
  const register = async () => {
    if (!draft || !checked?.compatible || "error" in references) return;
    setBusy("register");
    try {
      const out = await client.kafka.registry.register({ connId, subject, schema: draft.text, schemaType: draft.type, references, normalize: draft.normalize });
      notify({ title: t(($) => $.registry.registered, { subject, version: out.version, id: out.id }), type: "success" });
      setDraft(null);
      setCheck(null);
      void load(out.version);
    } catch (e) {
      setDraftError(note(e).title);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Page>
      <PageHeader
        title={<span className="font-mono">{subject}</span>}
        adornment={
          schema ? (
            <Badge appearance="tint" variant="neutral">
              {schema.schemaType}
            </Badge>
          ) : null
        }
        subtitle={[profile.name, schema ? t(($) => $.registry.versionAndId, { version: schema.version ?? "", id: schema.id }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button appearance="subtle" onClick={() => void load(version)} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Gated refusal={registerGate}>
              <Button appearance="primary" onClick={() => setDraft({ text: schema?.schema ?? "", type: schema?.schemaType ?? "avro", references: schema && schema.references.length > 0 ? JSON.stringify(schema.references, null, 2) : "", normalize: false })} disabled={schema === null || draft !== null}>
                {t(($) => $.registry.registerNew)}
              </Button>
            </Gated>
          </>
        }
      />
      <PageRegion className="mt-stack-md flex flex-col gap-stack-lg overflow-auto px-inset-lg pb-stack-lg">
        {error ? <ErrorState error={error} onRetry={() => void load(version)} /> : null}
        {schema === null && loading ? <LoadingRows label={t(($) => $.registry.loadingSubject)} /> : null}
        {schema ? (
          <>
            <div className="flex flex-wrap items-end gap-inline-lg">
              <Field className="w-auto">
                <FieldLabel>{t(($) => $.registry.version)}</FieldLabel>
                <Select<number> size="small" items={(versions ?? []).map((v) => ({ value: v, label: String(v) }))} value={version} onValueChange={(v) => v !== null && void show(v)}>
                  {(versions ?? []).map((v) => (
                    <SelectItem key={v} value={v}>
                      {String(v)}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <Field className="w-auto">
                <FieldLabel>{t(($) => $.registry.level)}</FieldLabel>
                <Gated refusal={levelGate}>
                  <LevelSelect label={t(($) => $.registry.level)} value={level?.own ?? level?.global ?? null} onChange={(l) => void setOwnLevel(l)} />
                </Gated>
                <FieldDescription>{level?.own ? t(($) => $.registry.ownLevel) : t(($) => $.registry.globalFollowed)}</FieldDescription>
              </Field>
              <div className="flex flex-col gap-stack-xs">
                <span className="text-body-1-strong">{t(($) => $.registry.topics)}</span>
                {topics && topics.length > 0 ? (
                  <span className="flex flex-wrap gap-inline-sm">
                    {topics.map((x) => (
                      <LinkButton key={x.topic} className="font-mono" place={topicPlace(x.topic)} onOpen={(e) => go(topicPlace(x.topic), e)}>
                        {x.part ? `${x.topic} (${x.part})` : x.topic}
                      </LinkButton>
                    ))}
                  </span>
                ) : (
                  <span className="text-caption-1 text-fg-muted">{t(($) => $.registry.noTopics)}</span>
                )}
              </div>
            </div>
            {schema.references.length > 0 ? (
              <div className="flex flex-col gap-stack-xs">
                <span className="text-body-1-strong">{t(($) => $.registry.references)}</span>
                {schema.references.map((r) => (
                  <span key={r.name} className="flex items-center gap-inline-sm text-caption-1">
                    <span className="font-mono">{r.name}</span> →
                    <LinkButton className="font-mono" place={subjectPlace(r.subject)} onOpen={(e) => go(subjectPlace(r.subject), e)}>
                      {r.subject}
                    </LinkButton>
                    {t(($) => $.registry.versionN, { version: r.version })}
                  </span>
                ))}
              </div>
            ) : null}
            <CodeEditor aria-label={t(($) => $.registry.schema)} language={languageOf(schema.schemaType)} value={schema.schemaType === "protobuf" ? schema.schema : prettyJson(schema.schema)} readOnly className="h-panel-sm" />
          </>
        ) : null}
        {draft ? (
          <section aria-label={t(($) => $.registry.registerNew)} className="flex flex-col gap-stack-md border-t border-border-subtle pt-stack-md">
            <h3 className="text-subtitle-2 text-fg">{t(($) => $.registry.registerNew)}</h3>
            <div className="flex flex-wrap items-end gap-inline-lg">
              <Field className="w-auto">
                <FieldLabel>{t(($) => $.registry.type)}</FieldLabel>
                <Select<SchemaType> size="small" items={TYPES.map((x) => ({ value: x, label: x }))} value={draft.type} onValueChange={(type) => type && setDraft({ ...draft, type })}>
                  {TYPES.map((x) => (
                    <SelectItem key={x} value={x}>
                      {x}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <Field className="h-control-md w-auto justify-end">
                <FieldLabel>
                  <Switch checked={draft.normalize} onCheckedChange={(normalize) => setDraft({ ...draft, normalize })} /> {t(($) => $.registry.normalize)}
                </FieldLabel>
              </Field>
            </div>
            <CodeEditor aria-label={t(($) => $.registry.newSchema)} language={languageOf(draft.type)} value={draft.text} onValueChange={(text) => setDraft({ ...draft, text })} className="h-panel-sm" />
            <Field invalid={"error" in references}>
              <FieldLabel>{t(($) => $.registry.references)}</FieldLabel>
              <Textarea value={draft.references} onValueChange={(text) => setDraft({ ...draft, references: text })} rows={3} spellCheck={false} className="font-mono" />
              <FieldDescription>{t(($) => $.registry.referencesHint)}</FieldDescription>
            </Field>
            {draftError ? <FieldError match>{draftError}</FieldError> : null}
            {checked ? (
              checked.compatible ? (
                <p role="status" className="text-body-1 text-success-fg">
                  {t(($) => $.registry.compatible)}
                </p>
              ) : (
                <div role="alert" className="flex flex-col gap-stack-xs text-body-1 text-danger-fg">
                  <span>{t(($) => $.registry.incompatible)}</span>
                  <ul className="list-disc ps-inset-lg font-mono text-caption-1">
                    {checked.messages.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </div>
              )
            ) : (
              <p className="text-caption-1 text-fg-muted">{t(($) => $.registry.checkFirst)}</p>
            )}
            <div className="flex gap-inline-sm">
              <Button appearance="secondary" onClick={() => setDraft(null)}>
                {t(($) => $.action.cancel, { ns: "common" })}
              </Button>
              <Button appearance="secondary" loading={busy === "check"} onClick={() => void runCheck()}>
                {t(($) => $.registry.check)}
              </Button>
              <Gated refusal={registerGate}>
                <Button appearance="primary" loading={busy === "register"} disabled={!checked?.compatible} onClick={() => void register()}>
                  {t(($) => $.registry.register)}
                </Button>
              </Gated>
            </div>
          </section>
        ) : null}
        {schema === null && !loading && !error ? <EmptyPart icon={BookOpen} title={t(($) => $.registry.noVersion)} className="px-inset-lg" /> : null}
      </PageRegion>
    </Page>
  );
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
