// The page of an API's GraphQL schema (DOC-41 §5.1; mockup api-protocols g-schema): where the copy came
// from, its versions, what each changed since the one before it, breaking first, and which of my saved
// queries that touches. Its editors upload one, or take it from another environment.
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import { LinkButton, Page, PageBar, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiSchemaChange, ApiSchemaChanges } from "@/gen/api";
import { ArrowClockwise, ArrowUpload, BookOpen, ChevronDown } from "@/lib/icons";
import { mayEditProfile } from "../nats/monitor/HealthRulesSheet";
import type { TabProps } from "../types";
import { schemaSource, syncSchema } from "./graphql-schema";
import { GraphqlUpload } from "./GraphqlUpload";
import { type Environment, environmentsOf } from "./profile";
import { useApiState } from "./state";
import { openRequest } from "./tree";

const DEPRECATED = " @deprecated";
/** Rows drawn at once; the server lists 2,000 at most. */
const STEP = 200;

function partName(t: TFunction<"api">, part: ApiSchemaChange["part"]): string {
  switch (part) {
    case "field":
      return t(($) => $.graphql.partField);
    case "value":
      return t(($) => $.graphql.partValue);
    case "operation":
      return t(($) => $.graphql.partOperation);
    case "argument":
      return t(($) => $.graphql.partArgument);
    case "member":
      return t(($) => $.graphql.partMember);
    case "directive":
      return t(($) => $.graphql.partDirective);
    default:
      return t(($) => $.graphql.partType);
  }
}

/** What a change is, in words. */
export function what(t: TFunction<"api">, c: ApiSchemaChange): string {
  if (c.kind === "removed") return t(($) => $.graphql.removed);
  if (c.kind === "added") return c.breaking ? t(($) => $.graphql.addedRequired) : partName(t, c.part);
  if (c.after === `${c.before ?? ""}${DEPRECATED}`) return t(($) => $.graphql.nowDeprecated);
  if (!c.before) return t(($) => $.graphql.became, { after: c.after ?? "" });
  if (!c.after) return t(($) => $.graphql.noLonger, { before: c.before });
  return t(($) => $.graphql.changedTo, { before: c.before, after: c.after });
}

export function GraphqlSchemaTab({ profile, connId, client, tab, note, navigate, openTab, updateProfile }: TabProps) {
  const { t } = useTranslation("api");
  const { graphql, items } = useApiState(connId);
  const { versions, misfits, syncing, error } = graphql;
  const [got, setGot] = useState<{ version: number; changes: ApiSchemaChanges } | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [most, setMost] = useState(STEP);
  const [uploading, setUploading] = useState(false);
  /** The environment that takes the place of an upload, while that is asked. */
  const [taking, setTaking] = useState<Environment | null>(null);
  const uploadGate = useGateFor("api.schema.upload", "", profile);

  const all = [...(versions?.versions ?? [])].sort((a, b) => b.version - a.version);
  const current = versions?.current;
  const asked = typeof tab.params["version"] === "number" ? all.find((v) => v.version === tab.params["version"]) : undefined;
  const shown = asked ?? all.find((v) => v.version === current);
  const version = shown?.version;
  const before = all.find((v) => version !== undefined && v.version < version)?.version;
  useEffect(() => {
    if (connId === null || version === undefined || before === undefined) return;
    let gone = false;
    setFailed(null);
    setMost(STEP);
    client.api.schema.changes({ connId, kind: "graphql", from: before, to: version }).then(
      (changes) => !gone && setGot({ version, changes }),
      (e: unknown) => !gone && setFailed(e),
    );
    return () => {
      gone = true;
    };
  }, [client, connId, version, before]);

  // Only the current version says what no longer fits.
  const touched = (c: ApiSchemaChange) => (version !== current ? [] : (misfits?.requests ?? []).filter((m) => m.places.some((p) => p.name === c.name)).flatMap((m) => items.find((i) => i.id === m.request) ?? []));
  const sort = useTableSort<ApiSchemaChange>({ tab, navigate }, "graphqlChanges", {
    change: (c) => (c.breaking ? 0 : c.kind === "added" ? 1 : 2),
    where: (c) => c.name,
    what: (c) => what(t, c),
    requests: (c) => touched(c).length,
  });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  /** Off an older version: what the person brings in now is what they want to see. */
  const toCurrent = () => {
    const { version: _, ...rest } = tab.params;
    if (asked) navigate?.({ kind: tab.kind, params: rest, title: tab.title }, { replace: true });
  };
  const take = (from: Environment) => {
    toCurrent();
    void syncSchema(client, connId, true, from.id);
  };
  const envs = environmentsOf(profile.fields);
  const source = schemaSource(versions, envs);
  const editor = mayEditProfile(profile) && updateProfile !== undefined && uploadGate === null;
  const others = editor && current !== undefined ? envs.filter((e) => e.graphqlUrl && e.id !== versions?.environment) : [];
  const attempt = versions?.lastAttempt;
  // A version can be kept although something of the answer was left out.
  const why = error?.title ?? attempt?.error;
  const changes = got && got.version === version ? got.changes : null;
  const rows = changes ? sort.rows([...changes.changes].sort((a, b) => Number(b.breaking) - Number(a.breaking))) : [];
  const from = shown === undefined ? undefined : shown.source === "upload" ? t(($) => $.graphql.fromUpload, { count: shown.methods }) : version === current && source.environment ? t(($) => $.graphql.fromEnvironment, { name: source.environment.name, count: shown.methods }) : t(($) => $.graphql.fromIntrospection, { count: shown.methods });
  const label = (v: number) => {
    const older = all.find((x) => x.version < v)?.version;
    return older === undefined ? t(($) => $.graphql.firstVersion, { version: v }) : t(($) => $.graphql.against, { version: v, before: older });
  };

  return (
    <Page>
      <PageHeader
        wrapActions
        title={t(($) => $.graphql.page)}
        subtitle={from}
        actions={
          <>
            {others.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button appearance="subtle" disabled={syncing} />}>
                  {t(($) => $.graphql.takeFrom)} <Icon icon={ChevronDown} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" aria-label={t(($) => $.graphql.takeFrom)}>
                  {others.map((e) => (
                    <DropdownMenuItem key={e.id} onClick={() => (versions?.environment === undefined ? setTaking(e) : take(e))}>
                      {e.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {editor ? (
              <Button appearance="secondary" onClick={() => setUploading(true)}>
                <Icon icon={ArrowUpload} /> {t(($) => $.graphql.upload)}
              </Button>
            ) : null}
            {source.mayAsk ? (
              <Button appearance="secondary" loading={syncing} onClick={() => void syncSchema(client, connId)}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.spec.syncNow)}
              </Button>
            ) : null}
          </>
        }
      />
      {why ? (
        <div className="px-inset-lg pt-inset-lg">
          <Alert intent="warning" data-testid="schema-failed">
            <AlertTitle>{error || attempt?.outcome === "failed" ? t(($) => $.spec.failedTitle) : t(($) => $.graphql.partlyRead)}</AlertTitle>
            <AlertDescription className="wrap-anywhere">
              <span className="block">{why}</span>
              {current !== undefined && attempt?.outcome === "failed" ? <span className="block">{t(($) => $.graphql.kept, { version: current })}</span> : null}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {version !== undefined ? (
        <PageBar>
          <Select size="small" className="w-auto" aria-label={t(($) => $.graphql.versionOf)} items={all.map((v) => ({ value: String(v.version), label: label(v.version) }))} value={String(version)} onValueChange={(v) => navigate?.({ kind: tab.kind, params: { ...tab.params, version: Number(v) }, title: tab.title }, { replace: true })}>
            {all.map((v) => (
              <SelectItem key={v.version} value={String(v.version)}>
                {label(v.version)}
              </SelectItem>
            ))}
          </Select>
          <span className="text-body-1 text-fg-muted">
            <RelativeTime date={shown!.fetchedAt} />
          </span>
          {changes ? (
            <span className="ms-auto text-body-1" data-testid="change-count">
              {t(($) => $.graphql.changeCount, { breaking: changes.breaking, count: changes.added + changes.removed + changes.changed })}
            </span>
          ) : null}
        </PageBar>
      ) : null}
      <PageRegion className="overflow-auto">
        {failed ? <ErrorState error={note(failed)} /> : null}
        {versions === null && !error ? <LoadingRows label={t(($) => $.spec.loading)} /> : null}
        {versions && version === undefined && !syncing ? (
          <EmptyPart icon={BookOpen} title={t(($) => $.graphql.noSchema)}>
            {!source.mayAsk ? t(($) => $.graphql.noAddressPage) : !why ? t(($) => $.graphql.noSchemaPage) : editor ? t(($) => $.graphql.mayUpload) : t(($) => $.graphql.editorsUpload)}
          </EmptyPart>
        ) : null}
        {version !== undefined && before === undefined ? <p className="p-inset-lg text-body-1 text-fg-muted">{t(($) => $.changes.first)}</p> : null}
        {before !== undefined && !changes && !failed ? <LoadingRows label={t(($) => $.spec.loading)} /> : null}
        {changes && rows.length === 0 ? <p className="p-inset-lg text-body-1 text-fg-muted">{t(($) => $.changes.nothing)}</p> : null}
        {rows.length > 0 ? (
          <Table aria-label={t(($) => $.graphql.changesTable)} tableClassName="table-fixed" {...columnWidths("api.graphqlChanges")}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-field" {...sort.head("change")}>
                  {t(($) => $.graphql.change)}
                </TableHead>
                <TableHead {...sort.head("where")}>{t(($) => $.graphql.where)}</TableHead>
                <TableHead {...sort.head("what")}>{t(($) => $.graphql.what)}</TableHead>
                <TableHead {...sort.head("requests")}>{t(($) => $.graphql.myRequests)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, most).map((c, n) => {
                const mine = touched(c);
                return (
                  <TableRow key={`${c.name} ${c.kind} ${n}`}>
                    <TableCell>
                      <Badge variant={c.breaking ? "danger" : "neutral"} appearance="tint">
                        {c.breaking ? t(($) => $.changes.breaking) : c.kind === "added" ? t(($) => $.graphql.kindAdded) : c.kind === "removed" ? t(($) => $.graphql.removed) : t(($) => $.graphql.kindChanged)}
                      </Badge>
                    </TableCell>
                    <TableCell className="truncate font-mono text-caption-1" title={c.name}>
                      {c.name}
                    </TableCell>
                    <TableCell className="truncate" title={what(t, c)}>
                      {what(t, c)}
                    </TableCell>
                    <TableCell>
                      {mine[0] ? (
                        <LinkButton className="block" title={mine[0].name} onOpen={() => openTab(openRequest(mine[0]!))}>
                          {mine[0].name}
                        </LinkButton>
                      ) : (
                        "—"
                      )}
                      {mine.length > 1 ? (
                        <span className="text-caption-1 text-fg-muted" title={mine.slice(1).map((r) => r.name).join("\n")}>
                          {t(($) => $.graphql.moreRequests, { count: mine.length - 1 })}
                        </span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}
        {rows.length > most ? (
          <div className="p-inset-lg">
            <Button appearance="secondary" onClick={() => setMost(most + STEP)}>
              {t(($) => $.graphql.showMore)}
            </Button>
          </div>
        ) : null}
        {changes?.more && most >= rows.length ? <p className="p-inset-lg text-body-1 text-fg-muted">{t(($) => $.graphql.notAllListed, { count: rows.length })}</p> : null}
      </PageRegion>
      <AlertDialog open={taking !== null} onOpenChange={(open) => !open && setTaking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.graphql.replaceTitle)}</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">{t(($) => $.graphql.replaceLine, { name: taking?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-body-1">{t(($) => $.graphql.replaceBack)}</p>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" onClick={() => (take(taking!), setTaking(null))}>
              {t(($) => $.graphql.replaceDo, { name: taking?.name ?? "" })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {uploading ? <GraphqlUpload client={client} connId={connId} onClose={() => setUploading(false)} onUploaded={toCurrent} /> : null}
    </Page>
  );
}
