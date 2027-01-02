// The schema's docs beside the query (DOC-41 §5.2; mockup api-protocols g-docs): a type at a time, each
// type a link, the way there above it, and a search over types and fields. The API's words are text.
import { type GraphQLArgument, type GraphQLNamedType, type GraphQLSchema, getNamedType, isEnumType, isInterfaceType, isObjectType, isUnionType } from "graphql";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LinkButton } from "@/app/page";
import { SearchInput } from "@/components/ui/search-input";
import { focusRing } from "@/lib/control";

/** One step of the way: the field that led to the type. */
interface Step {
  via: string | null;
  type: string;
}
const MAX_FOUND = 100;
/** SDL's own word. */
const SDL_IMPLEMENTS = "implements";

export default function GraphqlDocs({ schema }: { schema: GraphQLSchema }) {
  const { t } = useTranslation("api");
  const [way, setWay] = useState<Step[]>([]);
  const [search, setSearch] = useState("");
  const needle = useDeferredValue(search).trim().toLowerCase();
  const roots = [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()].filter((x) => x != null);
  // A sync may have taken the type away.
  const type = way.length > 0 ? schema.getType(way.at(-1)!.type) : undefined;
  const found = useMemo(() => {
    if (needle === "") return [];
    const out: { type: string; field?: string }[] = [];
    for (const of of Object.values(schema.getTypeMap())) {
      if (of.name.startsWith("__")) continue;
      if (of.name.toLowerCase().includes(needle)) out.push({ type: of.name });
      if ("getFields" in of) for (const field of Object.keys(of.getFields())) if (field.toLowerCase().includes(needle)) out.push({ type: of.name, field });
      if (out.length > MAX_FOUND) break;
    }
    return out;
  }, [schema, needle]);

  // The link that was followed is gone, so the focus goes to what it led to.
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  const go = (next: Step[]) => {
    moved.current = true;
    setWay(next);
    setSearch("");
  };
  useEffect(() => {
    if (!moved.current || needle !== "") return;
    moved.current = false;
    (heading.current ?? field.current)?.focus();
  }, [way, needle]);
  const typeLink = (of: { toString(): string }, via: string | null) => {
    const text = String(of);
    const name = getNamedType(of as GraphQLNamedType).name;
    const [before, after] = text.split(name) as [string, string];
    return (
      <>
        {before}
        <LinkButton onClick={() => go([...way, { via, type: name }])}>
          {name}
        </LinkButton>
        {after}
      </>
    );
  };
  const words = (text: string | null | undefined) => (text ? <p className="text-caption-1 whitespace-pre-line text-fg-muted">{text}</p> : null);
  const old = (reason: string | null | undefined) => (reason != null ? <p className="text-caption-1 text-warning-fg">{t(($) => $.graphql.deprecated, { reason })}</p> : null);
  const args = (all: readonly GraphQLArgument[]) =>
    all.length === 0 ? null : (
      <>
        (
        {all.map((a, n) => (
          <span key={a.name} title={a.description ?? undefined}>
            {n > 0 ? ", " : ""}
            {a.name}: {typeLink(a.type, a.name)}
          </span>
        ))}
        )
      </>
    );
  const body = (of: GraphQLNamedType) => (
    <>
      <h4 ref={heading} tabIndex={-1} className={`rounded-sm text-body-1-strong wrap-anywhere ${focusRing}`}>{of.name}</h4>
      {words(of.description)}
      {isObjectType(of) || isInterfaceType(of)
        ? of.getInterfaces().map((i) => (
            <p key={i.name} className="font-mono text-caption-1">
              {SDL_IMPLEMENTS} {typeLink(i, null)}
            </p>
          ))
        : null}
      <ul className="flex flex-col gap-stack-sm">
        {"getFields" in of
          ? Object.values(of.getFields()).map((f) => (
              <li key={f.name}>
                <p className="font-mono text-body-1 wrap-anywhere">
                  <span className={f.deprecationReason != null ? "line-through" : ""}>{f.name}</span>
                  {"args" in f ? args(f.args) : null}: {typeLink(f.type, f.name)}
                </p>
                {words(f.description)}
                {old(f.deprecationReason)}
              </li>
            ))
          : null}
        {isEnumType(of)
          ? of.getValues().map((v) => (
              <li key={v.name}>
                <p className={`font-mono text-body-1 ${v.deprecationReason != null ? "line-through" : ""}`}>{v.name}</p>
                {words(v.description)}
                {old(v.deprecationReason)}
              </li>
            ))
          : null}
        {isUnionType(of) || isInterfaceType(of)
          ? schema.getPossibleTypes(of).map((p) => (
              <li key={p.name} className="font-mono text-body-1">
                {typeLink(p, null)}
              </li>
            ))
          : null}
      </ul>
      {!("getFields" in of) && !isEnumType(of) && !isUnionType(of) ? <p className="text-caption-1 text-fg-muted">{t(($) => $.graphql.scalar)}</p> : null}
    </>
  );

  return (
    <section aria-label={t(($) => $.graphql.docs)} className="flex max-h-panel-lg min-h-0 flex-col gap-stack-sm overflow-auto p-inline-xs" data-testid="schema-docs">
      <SearchInput ref={field} size="small" className="shrink-0" aria-label={t(($) => $.graphql.searchDocs)} placeholder={t(($) => $.graphql.searchDocs)} value={search} onValueChange={setSearch} />
      {needle !== "" ? (
        <ul className="flex flex-col gap-stack-xs font-mono text-body-1">
          {found.slice(0, MAX_FOUND).map((f) => (
            <li key={`${f.type}.${f.field ?? ""}`}>
              <LinkButton className="whitespace-normal wrap-anywhere" onClick={() => go([{ via: null, type: f.type }])}>
                {f.field ? `${f.type}.${f.field}` : f.type}
              </LinkButton>
            </li>
          ))}
          {found.length === 0 ? <li className="font-sans text-fg-muted">{t(($) => $.graphql.noneFound)}</li> : null}
          {found.length > MAX_FOUND ? <li className="font-sans text-caption-1 text-fg-muted">{t(($) => $.graphql.firstFound, { count: MAX_FOUND })}</li> : null}
        </ul>
      ) : (
        <>
          {way.length > 0 ? (
            <nav aria-label={t(($) => $.graphql.way)} className="flex flex-wrap items-center gap-inline-xs text-caption-1 text-fg-muted">
              <LinkButton className="text-caption-1" onClick={() => go([])}>
                {t(($) => $.graphql.schema)}
              </LinkButton>
              {way.map((s, n) => (
                <span key={n} className="flex items-center gap-inline-xs">
                  <span aria-hidden="true">›</span>
                  {s.via ? <span>{s.via} ›</span> : null}
                  {n < way.length - 1 ? (
                    <LinkButton className="text-caption-1" onClick={() => go(way.slice(0, n + 1))}>
                      {s.type}
                    </LinkButton>
                  ) : (
                    <span aria-current="location">{s.type}</span>
                  )}
                </span>
              ))}
            </nav>
          ) : null}
          {type ? (
            body(type)
          ) : (
            <>
              {words(schema.description)}
              <ul className="flex flex-col gap-stack-xs font-mono text-body-1">
                {roots.map((r) => (
                  <li key={r.name}>{typeLink(r, null)}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
