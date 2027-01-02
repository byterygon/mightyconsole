// The query builder (DOC-41 §5.2; mockup api-protocols g-builder): the schema's fields to tick, in the
// place of the variables. It works both ways: a tick changes the text, and what is typed is ticked. While
// the text has a syntax error the fields are grey, since nobody can say what is ticked.
import { type GraphQLArgument, type GraphQLNamedType, type GraphQLSchema, isCompositeType } from "graphql";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChevronDown, ChevronRight } from "@/lib/icons";
import type { OperationKind } from "./graphql";
import { type Path, argumentOf, find, opened, rootOf, search, setArgument, stepsOf, tick, under } from "./graphql-build";

const MAX_ROWS = 200;
const MAX_FOUND = 50;
const KINDS: OperationKind[] = ["query", "mutation", "subscription"];

/** An argument as text: written into the query when the field is left or on Enter, since half a value would be a syntax error. */
function Argument({ arg, label, value, onValue }: { arg: GraphQLArgument; label: string; value: string; onValue(value: string): boolean }) {
  const { t } = useTranslation("api");
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const keep = () => {
    if (typed === null) return;
    const kept = typed.trim() === value || onValue(typed);
    setWrong(!kept);
    if (kept) setTyped(null);
  };
  return (
    <label className="flex min-w-0 items-center gap-inline-sm" title={arg.description ?? undefined}>
      <span className="font-mono text-body-1">{arg.name}</span>
      <span className="truncate font-mono text-caption-1 text-fg-muted">{String(arg.type)}</span>
      <Input size="small" className="min-w-0 flex-1 font-mono" aria-label={label} value={typed ?? value} aria-invalid={wrong || undefined} title={wrong ? t(($) => $.graphql.notValue) : undefined} onValueChange={(v) => (setTyped(v), setWrong(false))} onBlur={keep} onKeyDown={(e) => e.key === "Enter" && !e.ctrlKey && !e.metaKey && keep()} />
      {wrong ? <span className="shrink-0 text-caption-1 text-danger-fg">{t(($) => $.graphql.notValue)}</span> : null}
    </label>
  );
}

export default function GraphqlBuilder({ schema, text, operation: name, several, onText }: { schema: GraphQLSchema; text: string; /** The chosen operation, by name; null for the only one. */ operation: string | null; /** The document has several and none is chosen. */ several: boolean; onText(text: string): void }) {
  const { t } = useTranslation("api");
  const [starts, setStarts] = useState<OperationKind>("query");
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [typed, setTyped] = useState("");
  const needle = useDeferredValue(typed).trim().toLowerCase();
  const now = useMemo(() => opened(text, name), [text, name]);
  const last = useRef(text);
  if (now) last.current = text;
  // Grey, but as it was before the error.
  const written = now ? text : last.current;
  const operation = useMemo(() => (now ?? opened(written, name))?.operation ?? null, [now, written, name]);
  const kind = operation?.operation ?? starts;
  const place = { schema, operation: name, kind };
  const root = rootOf(schema, kind);
  const found = useMemo(() => (needle === "" ? [] : search(schema, kind, needle, MAX_FOUND)), [schema, kind, needle]);

  /** One field: its tick, what it is, and what it takes when it is ticked. */
  const row = (path: Path, type: GraphQLNamedType, whole = false) => {
    const step = path.at(-1)!;
    const { field, type: of } = under(schema, type, step);
    const node = find(operation, path);
    const key = path.join("/");
    const holds = of !== undefined && isCompositeType(of);
    const isOpen = holds && !whole && (toggled.get(key) ?? node !== null);
    return (
      <li key={key}>
        <div className="flex min-h-control-sm items-center gap-inline-xs">
          {holds && !whole ? (
            <IconButton size="small" appearance="subtle" aria-expanded={isOpen} aria-label={t(($) => $.graphql.open, { name: step })} onClick={() => setToggled(new Map(toggled).set(key, !isOpen))}>
              <Icon icon={isOpen ? ChevronDown : ChevronRight} />
            </IconButton>
          ) : whole ? null : (
            <span className="w-control-sm shrink-0" />
          )}
          <label className="flex min-w-0 items-center gap-inline-sm" title={field?.deprecationReason ?? field?.description ?? undefined}>
            <Checkbox checked={node !== null} onCheckedChange={(on) => onText(tick(text, place, path, on === true))} />
            <span className={`min-w-0 font-mono text-body-1 wrap-anywhere ${field?.deprecationReason != null ? "text-fg-muted" : ""}`}>
              {whole ? path.join(" › ") : step}
              {field ? <span className="ms-inline-sm text-caption-1 text-fg-muted">{String(field.type)}</span> : null}
            </span>
          </label>
          {field?.deprecationReason != null ? <Badge appearance="tint">{t(($) => $.graphql.old)}</Badge> : null}
        </div>
        {node && field && field.args.length > 0 ? (
          <ul className="flex flex-col gap-stack-xs ps-control-md">
            {field.args.map((arg) => (
              <li key={arg.name}>
                <Argument
                  arg={arg}
                  label={t(($) => $.graphql.argumentOf, { name: arg.name, field: step })}
                  value={argumentOf(written, node, arg.name)}
                  onValue={(value) => {
                    const next = setArgument(text, place, path, arg, value);
                    if (next !== null) onText(next);
                    return next !== null;
                  }}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {isOpen ? <div className="ps-inset-lg">{fields(path, of)}</div> : null}
      </li>
    );
  };
  const fields = (path: Path, type: GraphQLNamedType) => {
    const steps = stepsOf(schema, type);
    return (
      <ul className="flex flex-col">
        {steps.slice(0, MAX_ROWS).map((step) => row([...path, step], type))}
        {steps.length > MAX_ROWS ? <li className="text-caption-1 text-fg-muted">{t(($) => $.graphql.firstFields, { count: MAX_ROWS })}</li> : null}
      </ul>
    );
  };
  const typeOver = (path: Path) => path.slice(0, -1).reduce<GraphQLNamedType | null | undefined>((type, step) => under(schema, type, step).type, root);

  return (
    <section aria-label={t(($) => $.graphql.fields)} className="flex max-h-panel-lg min-h-0 flex-col gap-stack-sm overflow-auto p-inline-xs" data-testid="query-builder">
      <SearchInput size="small" className="shrink-0" aria-label={t(($) => $.graphql.searchFields)} placeholder={t(($) => $.graphql.searchFields)} value={typed} onValueChange={setTyped} />
      {!now ? (
        <p role="status" className="text-caption-1 text-warning-fg">
          {t(($) => $.graphql.locked)}
        </p>
      ) : several ? (
        <p role="status" className="text-caption-1 text-fg-muted">
          {t(($) => $.graphql.builderChoose)}
        </p>
      ) : !operation ? (
        <ToggleGroup aria-label={t(($) => $.graphql.start)} size="small" value={[starts]} onValueChange={(v) => v[0] && setStarts(v[0] as OperationKind)}>
          {KINDS.map((k) => (
            <ToggleGroupItem key={k} value={k} disabled={!rootOf(schema, k)}>
              {k}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
      <div inert={!now || several} className={!now || several ? "opacity-50" : ""}>
        {!root ? (
          <p className="text-caption-1 text-fg-muted">{t(($) => $.graphql.noRoot, { kind })}</p>
        ) : needle === "" ? (
          fields([], root)
        ) : (
          <ul className="flex flex-col">
            {found.map((path) => row(path, typeOver(path)!, true))}
            {found.length === 0 ? <li className="text-body-1 text-fg-muted">{t(($) => $.graphql.noneFound)}</li> : null}
            {found.length >= MAX_FOUND ? <li className="text-caption-1 text-fg-muted">{t(($) => $.graphql.firstFound, { count: MAX_FOUND })}</li> : null}
          </ul>
        )}
      </div>
    </section>
  );
}
