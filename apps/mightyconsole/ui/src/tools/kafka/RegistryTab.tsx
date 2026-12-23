// `kafka.registry {}` (DOC-21 §7.3 "Registry"): the profile's Schema Registry, its global
// compatibility level (set here, Write) and mode, and its subjects (subject, latest version, type,
// the subject's own level). Without a registry the profile says how to add one.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import { LinkButton, NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { PlaceRowButton } from "@/app/place-link";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaRegistryInfo, KafkaSubjectSummary } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { ArrowClockwise, BookOpen } from "@/lib/icons";
import { cn } from "@/lib/cn";
import { registryOf } from "@/messaging/schemas/registry";
import type { DescribedError, TabProps } from "../types";
import { schemasTitle } from "./SchemasTab";

export const registryTitle = () => i18n.t(($) => $.registry.title, { ns: "kafka" });
export const subjectPlace = (subject: string) => ({ kind: "kafka.subject", params: { subject }, title: subject });

/** The levels a registry takes (`kafka.registry.setCompatibility`). */
export const LEVELS = ["BACKWARD", "BACKWARD_TRANSITIVE", "FORWARD", "FORWARD_TRANSITIVE", "FULL", "FULL_TRANSITIVE", "NONE"] as const;

/** A level select that sets it on change; `subject: null` is the global level. */
export function LevelSelect({ value, label, onChange, disabled }: { value: string | null; label: string; onChange(level: string): void; disabled?: boolean }) {
  return (
    <Select<string> aria-label={label} size="small" items={LEVELS.map((l) => ({ value: l, label: l }))} value={value} onValueChange={(l) => l && l !== value && onChange(l)} disabled={disabled ?? false}>
      {LEVELS.map((l) => (
        <SelectItem key={l} value={l}>
          {l}
        </SelectItem>
      ))}
    </Select>
  );
}

export function RegistryTab({ profile, connId, client, useTabActions, note, openTab, go: goProp }: TabProps) {
  const { t } = useTranslation("kafka");
  const notify = useContext(NoticeContext);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const [info, setInfo] = useState<KafkaRegistryInfo | null>(null);
  const [subjects, setSubjects] = useState<KafkaSubjectSummary[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [find, setFind] = useState("");
  const gate = useGateFor("kafka.registry.setCompatibility", t(($) => $.registry.refusalLevel), profile);
  const generation = useRef(0);
  const hasRegistry = registryOf(profile) !== null;
  const load = useCallback(async () => {
    if (connId === null || !hasRegistry) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const [i, s] = await Promise.all([client.kafka.registry.info({ connId }), client.kafka.registry.subjects({ connId })]);
      if (mine !== generation.current) return;
      setInfo(i);
      setSubjects(s);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, hasRegistry, note]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (!hasRegistry) {
    return (
      <Page>
        <PageHeader title={registryTitle()} subtitle={profile.name} />
        <EmptyPart icon={BookOpen} title={t(($) => $.registry.none)} className="px-inset-lg">
          <Button appearance="secondary" onClick={() => openTab({ kind: "kafka.schemas", params: { create: "registry" }, title: schemasTitle() })}>
            {t(($) => $.registry.add)}
          </Button>
        </EmptyPart>
      </Page>
    );
  }
  const setGlobal = async (level: string) => {
    try {
      await client.kafka.registry.setCompatibility({ connId, subject: null, level });
      notify({ title: t(($) => $.registry.levelSet, { level }), type: "success" });
      void load();
    } catch (e) {
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
    }
  };
  const shown = (subjects ?? []).filter((s) => s.subject.includes(find.trim()));
  return (
    <Page>
      <PageHeader
        title={registryTitle()}
        subtitle={[profile.name, info?.url, info ? t(($) => $.registry.mode, { mode: info.mode }) : null].filter(Boolean).join(" · ")}
        actions={
          <Button appearance="subtle" onClick={() => void load()} loading={loading}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
          </Button>
        }
      />
      <PageRegion className="mt-stack-md">
        <div className="flex flex-wrap items-end gap-inline-lg px-inset-lg pb-stack-sm">
          <SearchInput aria-label={t(($) => $.registry.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.registry.findPlaceholder)} className="max-w-panel-md font-mono" />
          <span className="flex-1" />
          <Field className="w-auto">
            <FieldLabel>{t(($) => $.registry.globalLevel)}</FieldLabel>
            <Gated refusal={gate}>
              <LevelSelect label={t(($) => $.registry.globalLevel)} value={info?.compatibility ?? null} onChange={(l) => void setGlobal(l)} disabled={info === null} />
            </Gated>
          </Field>
        </div>
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {subjects === null && loading ? <LoadingRows label={t(($) => $.registry.loading)} /> : null}
        {subjects !== null && shown.length === 0 && !error ? (
          find.trim() ? (
            <NoMatch title={t(($) => $.registry.noneMatching, { text: find.trim() })} onClear={() => setFind("")} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={BookOpen} title={t(($) => $.registry.noSubjects)} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.registry.subjects)} className={cn("min-h-0 flex-1", gutterTable)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.registry.subject)}</TableHead>
                <TableHead align="end">{t(($) => $.registry.latest)}</TableHead>
                <TableHead>{t(($) => $.registry.type)}</TableHead>
                <TableHead>{t(($) => $.registry.level)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((s) => (
                <TableRow key={s.subject}>
                  <TableCell>
                    <span className="flex items-center gap-inline-sm">
                      <LinkButton className="font-mono" place={subjectPlace(s.subject)} onOpen={(e) => go(subjectPlace(s.subject), e)}>
                        {s.subject}
                      </LinkButton>
                      <PlaceRowButton place={subjectPlace(s.subject)} />
                    </span>
                    {s.error ? <span className="block text-caption-1 text-danger-fg">{s.error}</span> : null}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {s.latestVersion ?? <span className="text-fg-muted">{t(($) => $.value.unknown)}</span>}
                  </TableCell>
                  <TableCell>{s.schemaType ?? ""}</TableCell>
                  <TableCell>
                    {s.compatibility ? (
                      <Badge appearance="tint" variant="info">
                        {s.compatibility}
                      </Badge>
                    ) : (
                      <span className="text-fg-muted">{t(($) => $.registry.followsGlobal)}</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
    </Page>
  );
}
