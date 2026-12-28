// Where a variable's value comes from, in words and as an icon, and what one name stands for (DOC-40
// §4.1; mockup api-auth v-tab, v-hint): its value, its place, and the values it hides.
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { BookOpen, BoxMultiple, Document, Flash, Folder, type IconDefinition, LockClosed, Person } from "@/lib/icons";
import { type Given, type Scope, type ValueType, valueText } from "./variables";

const ICONS: Record<Scope | "dynamic", IconDefinition> = { secret: LockClosed, mine: Person, mineBase: Person, every: Person, request: Document, folder: Folder, shared: BoxMultiple, base: BoxMultiple, api: BookOpen, allApis: Person, dynamic: Flash };
export const iconOf = (from: Given["from"]): IconDefinition => ICONS[from];

/** Where a variable's value comes from, in words. */
export function useFromWord() {
  const { t } = useTranslation("api");
  return ({ from, of }: { from: Given["from"]; of?: string | undefined }): string => {
    switch (from) {
      case "secret":
        return t(($) => $.vars.mySecret);
      case "mine":
        return t(($) => $.vars.mine);
      case "mineBase":
        return t(($) => $.vars.mineBase, { env: of ?? "" });
      case "every":
        return t(($) => $.vars.every);
      case "request":
        return t(($) => $.vars.request);
      case "folder":
        return of ? t(($) => $.vars.folderNamed, { name: of }) : t(($) => $.vars.folder);
      case "shared":
        return t(($) => $.vars.shared);
      case "base":
        return t(($) => $.vars.base, { env: of ?? "" });
      case "api":
        return t(($) => $.vars.api);
      case "allApis":
        return t(($) => $.vars.allApis);
      case "dynamic":
        return t(($) => $.vars.dynamic);
    }
  };
}

/** What a value is, in words. */
export function useTypeWord() {
  const { t } = useTranslation("api");
  return (type: ValueType): string => {
    switch (type) {
      case "text":
        return t(($) => $.vars.types.text);
      case "number":
        return t(($) => $.vars.types.number);
      case "boolean":
        return t(($) => $.vars.types.boolean);
      case "json":
        return t(($) => $.vars.types.json);
    }
  };
}

/** What to type for a value that is not of its type; any text is a text. */
export function useWrongType() {
  const { t } = useTranslation("api");
  return (type: ValueType): string => (type === "number" ? t(($) => $.vars.notThatType.number) : type === "boolean" ? t(($) => $.vars.notThatType.boolean) : t(($) => $.vars.notThatType.json));
}

/** The value of a name, and every place that has one: those that do not count are struck through. */
export function VariableChain({ given }: { given: Given }) {
  const from = useFromWord();
  return (
    <div className="flex flex-col gap-stack-xs" data-testid="variable-chain">
      <div className="flex min-w-0 items-baseline justify-between gap-inline-lg">
        <code className="shrink-0 font-mono">{given.name}</code>
        <span className="min-w-0 truncate font-mono text-body-1-strong">{given.from === "secret" ? "•••" : given.value}</span>
      </div>
      {given.places.length === 0 ? <span className="text-caption-1 text-fg-muted">{from(given)}</span> : null}
      {given.places.map((p, n) => (
        <div key={n} className={`flex min-w-0 items-center gap-inline-sm text-caption-1 text-fg-muted ${n > 0 ? "line-through" : ""}`}>
          <Icon icon={iconOf(p.from)} size="sm" />
          <span className="shrink-0">{from(p)}</span>
          <span className="ms-auto min-w-0 truncate font-mono">{p.from === "secret" ? "•••" : valueText(p.value)}</span>
        </div>
      ))}
    </div>
  );
}
