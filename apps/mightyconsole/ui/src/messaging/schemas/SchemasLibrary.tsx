// The Schemas tab of a message connection (mockup frame codecs-library; DOC-21 §4.2, §5.2, §5.3,
// Open question 45 (p)): the profile's schemas (`extras.schemas`: Protobuf files or a descriptor
// set, Avro, JSON Schema) with their status on the connection, and its mappings (`extras.mappings`:
// where, part, codec, schema and type, wire format) in the order they apply, with what each decoded
// this session. Everything is the profile's, so it is exported and imported with it; a change is
// saved to the profile and given to the connection's codecs. Shared by NATS and Kafka: the tool
// gives its targets and its mapping test.
import { useContext, useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import type { MightyClient } from "@/app/client";
import { NoticeContext, Page, PageFooter, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { EmptyPart } from "@/app/states";
import type { LocalSchema, MappingTarget, SchemaMapping } from "@/gen/api";
import { Add, ArrowClockwise, ArrowDown, ArrowUp, ChevronDown, Code, Delete, Edit, Link, PlugConnected } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { ProfileRecord } from "@/profiles/record";
import type { TabProps } from "@/tools/types";
import { MappingSheet, type MappingTest } from "./MappingSheet";
import { SCHEMA_TYPE_LABELS, codecLabel, mappingCodec, mappingSchemaText, moveItem, newId, schemaSource, targetLabel, targetText, usesRegistry, withTargetText } from "./model";
import { RegistrySheet } from "./RegistrySheet";
import { REGISTRY_SECRETS, type RegistryFields, registryHost, registryOf } from "./registry";
import { SCHEMA_KINDS, SchemaSheet, type SchemaKind, issueText, kindOf, schemaKindLabel } from "./SchemaSheet";
import { saveDecoding, saveRegistry, useDecoding } from "./use-decoding";
import { useTranslation } from "react-i18next";
import { useFormat } from "@/i18n/format";

const KIND_VARIANT = { protobuf: "info", avro: "warning", jsonschema: "neutral" } as const;

export interface SchemasLibraryProps {
  profile: ProfileRecord;
  connId: string | null;
  client: MightyClient;
  updateProfile: TabProps["updateProfile"];
  useTabActions: TabProps["useTabActions"];
  /** The tab the schemas' sort is kept in. */
  place: SortTab;
  /** The targets a mapping has in this system, in the Where select's order. */
  targets: readonly MappingTarget["kind"][];
  /** Whether mappings choose key or value (Kafka). */
  parts: boolean;
  /** The tool's mapping test, on the connection. */
  test: MappingTest;
  /** NATS: the registry sheet lists the subjects whose messages carry the wire format. */
  wireFormatSubjects: boolean;
  /** What the tab opens with: a sheet from the palette or the tree. */
  start?: "schema" | "mapping" | "registry" | null;
}

type SchemaEdit = { kind: SchemaKind; schema: LocalSchema | null };
type MappingEdit = { mapping: SchemaMapping; isNew: boolean };

export function SchemasLibrary({ place, profile, connId, client, updateProfile, useTabActions, targets, parts, test, wireFormatSubjects, start = null }: SchemasLibraryProps) {
  const { t } = useTranslation("schemas");
  const { t: tc } = useTranslation("common");
  const fmt = useFormat();
  const notify = useContext(NoticeContext);
  const { schemas, mappings, status, reload } = useDecoding(client, connId, profile);
  const [schemaEdit, setSchemaEdit] = useState<SchemaEdit | null>(null);
  const blankMapping = (): SchemaMapping => ({ id: newId("m", mappings.map((m) => m.id)), target: withTargetText(targets[0] ?? "subject", ""), part: "value", codec: "json", schemaId: null, registry: null, messageType: null, wireFormat: null });
  const [mappingEdit, setMappingEdit] = useState<MappingEdit | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [registryOpen, setRegistryOpen] = useState(false);
  // `start` also arrives while the screen is mounted (a palette action).
  useEffect(() => {
    if (start === "schema") setSchemaEdit({ kind: "protobuf", schema: null });
    if (start === "mapping") setMappingEdit({ mapping: blankMapping(), isNew: true });
    if (start === "registry") setRegistryOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new request only
  }, [start]);
  const registry = registryOf(profile);
  useTabActions({ refresh: reload, primary: () => setSchemaEdit({ kind: "protobuf", schema: null }) });

  const save = async (nextSchemas: readonly LocalSchema[], nextMappings: readonly SchemaMapping[]) => {
    const found = await saveDecoding(updateProfile, client, connId, nextSchemas, nextMappings);
    setIssues(found.map(issueText));
  };
  const undoable = async (title: string, nextSchemas: readonly LocalSchema[], nextMappings: readonly SchemaMapping[]) => {
    const before = { schemas, mappings };
    await save(nextSchemas, nextMappings);
    notify({ title, type: "success", action: { label: t(($) => $.notice.undo), onClick: () => void save(before.schemas, before.mappings) } });
  };

  const usedBy = (id: string) => mappings.filter((m) => m.schemaId === id);
  // Only the schemas sort: the mappings' order is the order they apply in.
  const sort = useTableSort<LocalSchema>(place, "schemas", {
    name: (s) => s.name,
    kind: (s) => SCHEMA_TYPE_LABELS[s.type],
    source: (s) => schemaSource(s),
    messageTypes: (s) => (typesOf(s) === "—" ? undefined : typesOf(s)),
    status: (s) => {
      const problems = status?.issues.filter((i) => i.schemaId === s.id).length ?? 0;
      return problems > 0 ? problems : status?.schemas.some((x) => x.id === s.id) ? 0 : undefined;
    },
    mappings: (s) => usedBy(s.id).length,
  });
  const removeSchema = (s: LocalSchema) => {
    const users = usedBy(s.id);
    if (users.length > 0) {
      notify({ title: t(($) => $.notice.usedBy, { name: s.name, count: users.length }), description: t(($) => $.notice.usedByDetail), type: "warning" });
      return;
    }
    void undoable(t(($) => $.notice.deletedSchema, { name: s.name }), schemas.filter((x) => x.id !== s.id), mappings);
  };
  const removeMapping = (m: SchemaMapping) => void undoable(t(($) => $.notice.deletedMapping, { target: targetText(m.target) }), schemas, mappings.filter((x) => x.id !== m.id));
  const move = (i: number, to: number) => void save(schemas, moveItem(mappings, i, to));

  const statusOf = (s: LocalSchema) => {
    const problems = status?.issues.filter((i) => i.schemaId === s.id) ?? [];
    if (problems.length > 0)
      return (
        <Badge appearance="tint" variant="danger" title={problems.map(issueText).join("\n")}>
          {t(($) => $.status.issues, { count: problems.length })}
        </Badge>
      );
    if (status?.schemas.some((x) => x.id === s.id))
      return (
        <Badge appearance="tint" variant="success">
          {t(($) => $.status.compiled)}
        </Badge>
      );
    return <span className="text-fg-muted">{connId === null ? t(($) => $.status.notConnected) : "…"}</span>;
  };
  const typesOf = (s: LocalSchema) => {
    const types = status?.schemas.find((x) => x.id === s.id)?.messageTypes ?? s.messageTypes ?? [];
    if (s.type !== "protobuf" || types.length === 0) return "—";
    return types.length > 1 ? `${types[0]} +${types.length - 1}` : types[0];
  };
  const saveTheRegistry = async (next: RegistryFields | null, secrets: { password?: string; token?: string }) => {
    if (next === null) {
      const users = mappings.filter(usesRegistry);
      if (users.length > 0) throw new Error(t(($) => $.notice.registryUsed, { count: users.length }));
    }
    const before = registry;
    // Undo puts the secrets back too: removing the registry drops them from the profile.
    const keptSecrets: { password?: string; token?: string } = {};
    const stored = (key: string) => (typeof profile.secrets[key] === "string" ? (profile.secrets[key] as string) : "");
    if (stored(REGISTRY_SECRETS.password) !== "") keptSecrets.password = stored(REGISTRY_SECRETS.password);
    if (stored(REGISTRY_SECRETS.token) !== "") keptSecrets.token = stored(REGISTRY_SECRETS.token);
    await saveRegistry(updateProfile, client, connId, profile, next, secrets, wireFormatSubjects);
    reload();
    if (next) notify({ title: t(($) => $.notice.savedRegistry, { host: registryHost(next.url) }), type: "success" });
    else if (before) notify({ title: t(($) => $.notice.removedRegistry), type: "success", action: { label: t(($) => $.notice.undo), onClick: () => void saveRegistry(updateProfile, client, connId, profile, before, keptSecrets, wireFormatSubjects).then(reload) } });
  };
  const countOf = (m: SchemaMapping) => status?.mappings.find((x) => x.id === m.id)?.count ?? null;
  const taken = new Set(schemas.map((s) => s.id));

  return (
    <Page>
      <PageHeader
        title={t(($) => $.library.title)}
        subtitle={[profile.name, t(($) => $.library.countSchemas, { count: schemas.length }), t(($) => $.library.countMappings, { count: mappings.length }), registry ? t(($) => $.library.registryAt, { host: registryHost(registry.url) }) : t(($) => $.library.noRegistry), t(($) => $.library.keptInProfile)].join(" · ")}
        actions={
          <>
            <Button appearance="subtle" onClick={reload} disabled={connId === null}>
              <Icon icon={ArrowClockwise} /> {tc(($) => $.action.refresh)}
            </Button>
            <Button appearance="secondary" onClick={() => setRegistryOpen(true)}>
              <Icon icon={PlugConnected} /> {registry ? t(($) => $.library.registry) : t(($) => $.library.addRegistry)}
            </Button>
            <Button appearance="secondary" onClick={() => setMappingEdit({ mapping: blankMapping(), isNew: true })}>
              <Icon icon={Add} /> {t(($) => $.library.addMapping)}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button appearance="primary" />}>
                <Icon icon={Add} /> {t(($) => $.library.addSchema)} <Icon icon={ChevronDown} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label={t(($) => $.library.addSchema)}>
                {SCHEMA_KINDS.map((k) => (
                  <DropdownMenuItem key={k} onClick={() => setSchemaEdit({ kind: k, schema: null })}>
                    {schemaKindLabel(k)}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <p className="max-w-panel-xs px-inline-md py-stack-xs text-caption-1 text-fg-muted">{t(($) => $.library.noSchemaNeeded)}</p>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      <PageRegion className="overflow-auto">
        {issues.length > 0 ? (
          <Alert intent="warning" className="mx-inset-lg mt-stack-md">
            <AlertTitle>{t(($) => $.library.compileIssues)}</AlertTitle>
            <AlertDescription>{issues.join("; ")}</AlertDescription>
          </Alert>
        ) : null}
        <section aria-label={t(($) => $.library.schemas)} className="flex flex-col">
          <p className="flex items-baseline gap-inline-md px-inset-lg pt-stack-md text-body-1-strong text-fg">
            {t(($) => $.library.schemas)} <span className="text-caption-1 text-fg-muted">{t(($) => $.library.schemasHint)}</span>
          </p>
          {schemas.length === 0 ? (
            <EmptyPart icon={Code} title={t(($) => $.library.noSchemas)} className="px-inset-lg">
              <Button appearance="secondary" onClick={() => setSchemaEdit({ kind: "protobuf", schema: null })}>{t(($) => $.library.addProtobuf)}</Button>
            </EmptyPart>
          ) : (
            <Table aria-label={t(($) => $.library.schemas)} size="small" className={gutterTable} {...columnWidths("schemas")}>
              <TableHeader>
                <TableRow>
                  <TableHead {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                  <TableHead {...sort.head("kind")}>{t(($) => $.column.kind)}</TableHead>
                  <TableHead {...sort.head("source")}>{t(($) => $.column.source)}</TableHead>
                  <TableHead {...sort.head("messageTypes")}>{t(($) => $.column.messageTypes)}</TableHead>
                  <TableHead {...sort.head("status")}>{t(($) => $.column.status)}</TableHead>
                  <TableHead align="end" {...sort.head("mappings")}>{t(($) => $.column.mappings)}</TableHead>
                  <TableHead align="end" resizable={false}>
                    <span className="sr-only">{t(($) => $.column.actions)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sort.rows([...schemas]).map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="text-body-1-strong">{s.name}</TableCell>
                    <TableCell>
                      <Badge appearance="tint" variant={KIND_VARIANT[s.type]}>
                        {SCHEMA_TYPE_LABELS[s.type]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-fg-muted">{schemaSource(s)}</TableCell>
                    <TableCell className="max-w-panel-xs truncate font-mono text-fg-muted">{typesOf(s)}</TableCell>
                    <TableCell>{statusOf(s)}</TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {usedBy(s.id).length}
                    </TableCell>
                    <TableCell align="end">
                      <IconButton aria-label={t(($) => $.row.edit, { name: s.name })} size="small" onClick={() => setSchemaEdit({ kind: kindOf(s), schema: s })}>
                        <Icon icon={Edit} />
                      </IconButton>
                      <IconButton aria-label={t(($) => $.row.delete, { name: s.name })} size="small" onClick={() => removeSchema(s)}>
                        <Icon icon={Delete} />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
        <section aria-label={t(($) => $.library.mappings)} className="mt-stack-md flex flex-col border-t border-border-subtle">
          <p className="flex items-baseline gap-inline-md px-inset-lg pt-stack-md text-body-1-strong text-fg">
            {t(($) => $.library.mappings)} <span className="text-caption-1 text-fg-muted">{t(($) => $.library.mappingsHint)}</span>
          </p>
          {mappings.length === 0 ? (
            <EmptyPart icon={Link} title={t(($) => $.library.noMappings)} className="px-inset-lg">
              <Button appearance="secondary" onClick={() => setMappingEdit({ mapping: blankMapping(), isNew: true })}>{t(($) => $.library.addMapping)}</Button>
            </EmptyPart>
          ) : (
            <Table aria-label={t(($) => $.library.mappings)} size="small" className={gutterTable} {...columnWidths(parts ? "mappings.part" : "mappings")}>
              <TableHeader>
                <TableRow>
                  <TableHead resizable={false}>
                    <span className="sr-only">{t(($) => $.column.order)}</span>
                  </TableHead>
                  <TableHead>{t(($) => $.column.where)}</TableHead>
                  <TableHead>{t(($) => $.column.pattern)}</TableHead>
                  {parts ? <TableHead>{t(($) => $.column.part)}</TableHead> : null}
                  <TableHead>{t(($) => $.column.codec)}</TableHead>
                  <TableHead>{t(($) => $.column.schemaType)}</TableHead>
                  <TableHead>{t(($) => $.column.wireFormat)}</TableHead>
                  <TableHead align="end">{t(($) => $.column.decoded)}</TableHead>
                  <TableHead align="end" resizable={false}>
                    <span className="sr-only">{t(($) => $.column.actions)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mappings.map((m, i) => {
                  const codec = mappingCodec(m, schemas);
                  const count = countOf(m);
                  return (
                    <TableRow key={m.id}>
                      <TableCell>
                        <span className="flex">
                          <IconButton aria-label={t(($) => $.row.moveUp, { target: targetText(m.target) })} size="small" disabled={i === 0} onClick={() => move(i, i - 1)}>
                            <Icon icon={ArrowUp} />
                          </IconButton>
                          <IconButton aria-label={t(($) => $.row.moveDown, { target: targetText(m.target) })} size="small" disabled={i === mappings.length - 1} onClick={() => move(i, i + 1)}>
                            <Icon icon={ArrowDown} />
                          </IconButton>
                        </span>
                      </TableCell>
                      <TableCell className="text-fg-muted">{targetLabel(m.target.kind)}</TableCell>
                      <TableCell className="font-mono">{targetText(m.target)}</TableCell>
                      {parts ? <TableCell>{m.part === "key" ? t(($) => $.part.key) : t(($) => $.part.value)}</TableCell> : null}
                      <TableCell>
                        <Badge appearance="tint" variant="neutral">
                          {codec ? codecLabel(codec) : "?"}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-panel-xs truncate font-mono text-fg-muted">{mappingSchemaText(m, schemas)}</TableCell>
                      <TableCell className="font-mono text-fg-muted">{m.wireFormat === "confluent" ? t(($) => $.wire.confluent) : t(($) => $.wire.none)}</TableCell>
                      <TableCell align="end" className={cn("tabular-nums", count && count.failed > 0 ? "text-danger-fg" : "text-fg-muted")}>
                        {count ? t(($) => $.row.counts, { decoded: fmt.count(count.decoded), failed: fmt.count(count.failed) }) : "—"}
                      </TableCell>
                      <TableCell align="end">
                        <IconButton aria-label={t(($) => $.row.editMapping, { target: targetText(m.target) })} size="small" onClick={() => setMappingEdit({ mapping: m, isNew: false })}>
                          <Icon icon={Edit} />
                        </IconButton>
                        <IconButton aria-label={t(($) => $.row.deleteMapping, { target: targetText(m.target) })} size="small" onClick={() => removeMapping(m)}>
                          <Icon icon={Delete} />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </section>
      </PageRegion>
      <PageFooter>{t(($) => $.library.detection)}</PageFooter>
      {schemaEdit ? (
        <SchemaSheet
          open
          onOpenChange={(open) => !open && setSchemaEdit(null)}
          kind={schemaEdit.kind}
          schema={schemaEdit.schema}
          others={schemas}
          newId={newId("s", taken)}
          client={client}
          profileName={profile.name}
          onSave={async (s) => {
            const at = schemas.findIndex((x) => x.id === s.id);
            const next = at >= 0 ? schemas.map((x) => (x.id === s.id ? s : x)) : [...schemas, s];
            await save(next, mappings);
            notify({ title: t(($) => $.notice.savedSchema, { name: s.name }), type: "success" });
          }}
        />
      ) : null}
      {mappingEdit ? (
        <MappingSheet
          open
          onOpenChange={(open) => !open && setMappingEdit(null)}
          mapping={mappingEdit.mapping}
          isNew={mappingEdit.isNew}
          schemas={schemas}
          targets={targets}
          parts={parts}
          client={client}
          connId={connId}
          hasRegistry={registry !== null}
          profileName={profile.name}
          test={connId === null ? null : test}
          onSave={async (m) => {
            const at = mappings.findIndex((x) => x.id === m.id);
            const next = at >= 0 ? mappings.map((x) => (x.id === m.id ? m : x)) : [...mappings, m];
            await save(schemas, next);
            notify({ title: t(($) => $.notice.savedMapping, { target: targetText(m.target) }), type: "success" });
          }}
        />
      ) : null}
      {registryOpen ? <RegistrySheet open onOpenChange={setRegistryOpen} profile={profile} client={client} wireFormatSubjects={wireFormatSubjects} onSave={saveTheRegistry} /> : null}
    </Page>
  );
}
