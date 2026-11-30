// The filter bar of a message view (Mightyconsole spec §5.4, §5.6): text in the value and a jq
// program in one row, and behind More filters the other quick fields (key or subject, a header, a
// time range, a position range), as the mockup draws it (docs/mockups/mightyconsole/shell-and-tools
// §9, TSK-186). Checked by the server as you type (messaging.filter.check) and applied with Enter
// or Apply. The filter runs on the server.
// The jq program is a one-line Monaco editor (TSK-93): jq highlighting, the message's fields and
// jq's builtins as suggestions (Ctrl+Space), and the checker's error marked where it points.
import { useEffect, useMemo, useState } from "react";
import { useKeepTab } from "@/app/leave-guard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeEditor, type CodeCompletion, type CodeCompletionItem, type CodeMarker } from "@/components/ui/code-editor";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import type { Filter, FilterCheckOutput } from "@/gen/api";
import { ChevronDown, ErrorCircle, Filter as FilterIcon } from "@/lib/icons";
import { JQ_BUILTINS } from "@/lib/monaco";
import type { MessageSystem } from "./columns";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

/** The fields as typed; empty strings are left out of the filter. */
export interface FilterDraft {
  key: string;
  subject: string;
  header: string;
  text: string;
  from: string;
  to: string;
  positionFrom: string;
  positionTo: string;
  jq: string;
}

export const EMPTY_DRAFT: FilterDraft = { key: "", subject: "", header: "", text: "", from: "", to: "", positionFrom: "", positionTo: "", jq: "" };

/** The draft as the API's Filter: a key contains, `name=value` header, ranges, jq. */
export function toFilter(d: FilterDraft): Filter {
  const f: Filter = {};
  if (d.key.trim()) f.key = { op: "contains", value: d.key.trim(), caseSensitive: false };
  if (d.subject.trim()) f.subject = d.subject.trim();
  if (d.header.trim()) {
    const [name, ...rest] = d.header.split("=");
    const value = rest.join("=");
    f.headers = [{ name: name!.trim(), ...(rest.length ? { match: { op: "equals" as const, value } } : {}) }];
  }
  if (d.text.trim()) f.text = d.text.trim();
  if (d.from.trim() || d.to.trim()) f.time = { from: d.from.trim() || null, to: d.to.trim() || null };
  if (d.positionFrom.trim() || d.positionTo.trim()) f.position = { from: d.positionFrom.trim() || null, to: d.positionTo.trim() || null };
  if (d.jq.trim()) f.jq = d.jq;
  return f;
}

/** The fields of the message object jq runs on (spec §5.4). */
const MESSAGE_FIELDS = ["value", "key", "headers", "subject", "source", "partition", "offset", "sequence", "timestamp"] as const;

/** What a field holds, in the UI's language when the editor asks. */
function fieldDetail(field: (typeof MESSAGE_FIELDS)[number]): string {
  switch (field) {
    case "value":
      return i18n.t(($) => $.filter.field.value, { ns: "messaging" });
    case "key":
      return i18n.t(($) => $.filter.field.key, { ns: "messaging" });
    case "headers":
      return i18n.t(($) => $.filter.field.headers, { ns: "messaging" });
    case "subject":
      return i18n.t(($) => $.filter.field.subject, { ns: "messaging" });
    case "source":
      return i18n.t(($) => $.filter.field.source, { ns: "messaging" });
    case "partition":
      return i18n.t(($) => $.filter.field.partition, { ns: "messaging" });
    case "offset":
      return i18n.t(($) => $.filter.field.offset, { ns: "messaging" });
    case "sequence":
      return i18n.t(($) => $.filter.field.sequence, { ns: "messaging" });
    case "timestamp":
      return i18n.t(($) => $.filter.field.timestamp, { ns: "messaging" });
  }
}

const JQ_KEYWORDS = ["and", "or", "not", "if", "then", "elif", "else", "end", "as", "reduce", "foreach", "try", "catch", "def"];

/** jq suggestions: the message's fields after a leading dot, else builtins, keywords and fields. */
export const jqCompletion: CodeCompletion = {
  triggerCharacters: ["."],
  provide({ text, word }) {
    const before = text.slice(0, word.start);
    const fields = MESSAGE_FIELDS.map((name): CodeCompletionItem => ({ label: name, kind: "field", detail: fieldDetail(name), sortText: `0${name}` }));
    // Right after a dot at the start of a path (".", "| .", "(.") the top-level fields; deeper
    // paths (".value.") have no schema here, so nothing is offered.
    if (before.endsWith(".")) return /(^|[\s|(,=<>!+\-*/])\.$/.test(before) ? fields : [];
    return [
      ...fields.map((f) => ({ ...f, insertText: `.${f.label}`, label: `.${f.label}` })),
      ...JQ_BUILTINS.map((name): CodeCompletionItem => ({ label: name, kind: "function", sortText: `1${name}` })),
      ...JQ_KEYWORDS.map((name): CodeCompletionItem => ({ label: name, kind: "keyword", sortText: `2${name}` })),
    ];
  },
};

export interface FilterBarProps {
  system: MessageSystem;
  /** The filter in use (the stream's). */
  applied: Filter;
  onApply(filter: Filter): void;
  /** `messaging.filter.check`. */
  check(filter: Filter): Promise<FilterCheckOutput>;
  /** How long to wait after typing before checking. */
  debounceMs?: number;
}

/** Text and jq in one row, the other quick fields behind More filters; errors under the field they are about. */
export function FilterBar({ system, applied, onApply, check, debounceMs = 300 }: FilterBarProps) {
  const { t } = useTranslation("messaging");
  const [draft, setDraft] = useState<FilterDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [jqMarkers, setJqMarkers] = useState<CodeMarker[]>([]);
  const filter = useMemo(() => toFilter(draft), [draft]);
  const subjectSystem = system === "nats" || system === "jetstream";
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      check(filter).then(
        (out) => {
          if (stale) return;
          const next: Record<string, string> = {};
          const markers: CodeMarker[] = [];
          for (const e of out.errors) {
            const field = e.part.split(".")[0]!;
            next[field] = e.line ? t(($) => $.filter.errorAt, { message: e.message, line: e.line, column: e.column ?? 1 }) : e.message;
            if (field === "jq" && e.line && e.column) markers.push({ line: e.line, column: e.column, message: e.message, severity: "error" });
          }
          setErrors(next);
          setJqMarkers(markers);
        },
        () => {},
      );
    }, debounceMs);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [filter, check, debounceMs]);
  const set = (k: keyof FilterDraft) => (v: string) => setDraft((d) => ({ ...d, [k]: v }));
  const ok = Object.keys(errors).length === 0;
  const changed = JSON.stringify(filter) !== JSON.stringify(applied);
  // An applied filter is state to lose: a preview tab is kept (DOC-21 §3.2.1).
  useKeepTab(Object.values(applied).some((v) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0)));
  const apply = () => {
    if (ok) onApply(filter);
  };
  const [moreOpen, setMoreOpen] = useState(false);
  // The parts behind More filters: how many are set, and whether one has an error (Apply is off
  // then, so the button says why without opening the popover).
  const firstPart = subjectSystem ? "subject" : "key";
  const moreParts: [boolean, string][] = [
    [draft[firstPart].trim() !== "", firstPart],
    [draft.header.trim() !== "", "headers"],
    [draft.from.trim() !== "" || draft.to.trim() !== "", "time"],
    [draft.positionFrom.trim() !== "" || draft.positionTo.trim() !== "", "position"],
  ];
  const moreSet = moreParts.filter(([set]) => set).length;
  const moreErrors = moreParts.filter(([, part]) => errors[part] !== undefined).length;
  const onEnter = (e: { key: string }) => {
    if (e.key === "Enter") apply();
  };
  // A field in the More filters popover: label above, kept on one line, never narrower than it or
  // than size.field (TSK-106), the error under it. Enter applies: the popover is portalled out of
  // the form, so Enter there does not submit it.
  const field = (name: keyof FilterDraft, label: string, error: string | undefined, placeholder?: string, wide = false) => (
    <Field invalid={error !== undefined} className={wide ? "col-span-2 min-w-min" : "min-w-min"}>
      <FieldLabel className="whitespace-nowrap">{label}</FieldLabel>
      <Input
        size="small"
        className="min-w-field"
        value={draft[name]}
        {...(placeholder ? { placeholder } : {})}
        onValueChange={set(name)}
        onKeyDown={onEnter}
        spellCheck={false}
        autoComplete="off"
      />
      {error ? <FieldError match>{error}</FieldError> : null}
    </Field>
  );
  return (
    <form
      data-slot="filter-bar"
      aria-label={t(($) => $.filter.label)}
      className="flex flex-wrap items-start gap-inline-sm border-b border-border-subtle px-inset-sm py-inset-xs"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      {/* One row as the mockup draws it (shell-and-tools §9): text, jq, More filters, Apply, Reset. */}
      <Field invalid={errors["text"] !== undefined} className="min-w-field max-w-panel-xs grow basis-field">
        <SearchInput
          size="small"
          aria-label={t(($) => $.filter.text)}
          placeholder={t(($) => $.filter.textPlaceholder)}
          clearLabel={t(($) => $.filter.clearText)}
          value={draft.text}
          onValueChange={set("text")}
          onKeyDown={onEnter}
          spellCheck={false}
          autoComplete="off"
        />
        {errors["text"] ? <FieldError match>{errors["text"]}</FieldError> : null}
      </Field>
      <Field invalid={errors["jq"] !== undefined} className="min-w-panel-xs flex-1 basis-panel-xs">
        <CodeEditor
          singleLine
          size="small"
          language="jq"
          aria-label="jq"
          value={draft.jq}
          onValueChange={set("jq")}
          onSubmit={apply}
          completion={jqCompletion}
          markers={jqMarkers}
          invalid={errors["jq"] !== undefined}
          placeholder={t(($) => $.filter.jqPlaceholder)}
        />
        {errors["jq"] ? <FieldError match>{errors["jq"]}</FieldError> : null}
      </Field>
      <div className="flex items-center gap-inline-sm">
        <Popover open={moreOpen} onOpenChange={setMoreOpen}>
          <PopoverTrigger
            data-slot="filter-bar-more"
            render={<Button type="button" size="small" appearance="subtle" />}
          >
            <Icon icon={FilterIcon} />
            {t(($) => $.filter.more)}
            {moreSet > 0 ? (
              <>
                <Badge variant="accent" aria-hidden>
                  {moreSet}
                </Badge>
                <span className="sr-only">{t(($) => $.filter.moreSet, { count: moreSet })}</span>
              </>
            ) : null}
            {moreErrors > 0 ? <Icon icon={ErrorCircle} tone="danger" label={t(($) => $.filter.moreErrors, { count: moreErrors })} /> : null}
            <Icon icon={ChevronDown} />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-panel-md max-w-panel-md">
            <PopoverTitle>{t(($) => $.filter.more)}</PopoverTitle>
            <div className="grid grid-cols-2 gap-x-inline-sm gap-y-stack-sm">
              {subjectSystem ? field("subject", t(($) => $.filter.subject), errors["subject"], "orders.*.created", true) : field("key", t(($) => $.filter.keyContains), errors["key"], undefined, true)}
              {field("header", t(($) => $.filter.header), errors["headers"], t(($) => $.filter.headerPlaceholder), true)}
              {field("from", t(($) => $.filter.from), errors["time"], "2026-11-18T00:00:00Z")}
              {field("to", t(($) => $.filter.to), undefined)}
              {field("positionFrom", system === "kafka" ? t(($) => $.filter.offsetFrom) : t(($) => $.filter.sequenceFrom), errors["position"])}
              {field("positionTo", system === "kafka" ? t(($) => $.filter.offsetTo) : t(($) => $.filter.sequenceTo), undefined)}
            </div>
            <div className="flex justify-end gap-inline-sm">
              <Button
                type="button"
                size="small"
                appearance="primary"
                disabled={!ok}
                onClick={() => {
                  apply();
                  setMoreOpen(false);
                }}
              >
                {t(($) => $.action.apply, { ns: "common" })}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        <Button type="submit" size="small" appearance={changed ? "primary" : "secondary"} disabled={!ok}>
          {t(($) => $.action.apply, { ns: "common" })}
        </Button>
        <Button
          type="button"
          size="small"
          appearance="subtle"
          onClick={() => {
            setDraft(EMPTY_DRAFT);
            onApply({});
          }}
        >
          {t(($) => $.action.reset, { ns: "common" })}
        </Button>
      </div>
    </form>
  );
}
