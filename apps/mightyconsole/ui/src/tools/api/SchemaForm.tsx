// A JSON body as a form built from its schema (DOC-30 §3.17.3; mockup r-form): required marks,
// enums as pickers, arrays with add and remove, nested objects indented. It edits the same value as
// the text editor; a part it cannot show as a form (a oneOf, an unknown type) stays a line of JSON
// to edit as text. A value that is a `{{variable}}` is kept as the text typed.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Add, Delete } from "@/lib/icons";
import { deref, obj, typeOf } from "./operation";
import { exampleFromSchema } from "./spec";

type Refs = Record<string, unknown>;
const MAX_DEPTH = 4;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** How a schema is drawn. */
export type FieldKind = "object" | "array" | "enum" | "boolean" | "number" | "string" | "other";

export function fieldKind(schema: unknown, refs: Refs): FieldKind {
  const s = deref(schema, refs);
  if (Array.isArray(s["oneOf"]) || Array.isArray(s["anyOf"]) || Array.isArray(s["allOf"])) return "other";
  if (Array.isArray(s["enum"])) return "enum";
  switch (s["type"]) {
    case "object":
      return "object";
    case "array":
      return "array";
    case "boolean":
      return "boolean";
    case "integer":
    case "number":
      return "number";
    case "string":
      return "string";
    default:
      return isObject(s["properties"]) ? "object" : "other";
  }
}

/** The text of a variable stays text; a number typed into a number field becomes one. */
function fromInput(kind: FieldKind, text: string): unknown {
  if (kind === "number" && text.trim() !== "" && !Number.isNaN(Number(text))) return Number(text);
  return text;
}

function Field({ name, required, schema, refs, value, onChange, depth }: { name: string; required: boolean; schema: unknown; refs: Refs; value: unknown; onChange: (v: unknown) => void; depth: number }) {
  const { t } = useTranslation("api");
  const s = deref(schema, refs);
  // A schema that contains itself stops at a few levels: the rest is edited as text.
  const shape = fieldKind(schema, refs);
  const kind = depth >= MAX_DEPTH && (shape === "object" || shape === "array") ? "other" : shape;
  const label = (
    <span className="font-mono text-body-1">
      {name}
      {required ? (
        <span className="text-danger-fg" title={t(($) => $.request.required)}>
          *
        </span>
      ) : null}
    </span>
  );
  const type = <span className="font-mono text-caption-1 text-fg-muted">{typeOf(s)}</span>;
  const row = (control: ReactNode) => (
    <div className="flex items-center gap-inline-md" style={{ paddingInlineStart: `${depth * 16}px` }} data-field={name}>
      <span className="w-field shrink-0">{label}</span>
      <div className="min-w-0 flex-1">{control}</div>
      {type}
    </div>
  );
  if (kind === "object") {
    const props = obj(s["properties"]);
    const required = Array.isArray(s["required"]) ? (s["required"] as unknown[]).map(String) : [];
    const current = isObject(value) ? value : {};
    return (
      <>
        {row(<span className="text-body-1 text-fg-muted">{t(($) => $.schemaForm.object)}</span>)}
        {Object.entries(props).map(([key, prop]) => (
          <Field key={key} name={key} required={required.includes(key)} schema={prop} refs={refs} value={current[key]} depth={depth + 1} onChange={(v) => onChange({ ...current, [key]: v })} />
        ))}
      </>
    );
  }
  if (kind === "array") {
    const items = Array.isArray(value) ? value : [];
    const itemSchema = s["items"];
    return (
      <>
        {row(<span className="text-body-1 text-fg-muted">{t(($) => $.schemaForm.items, { count: items.length })}</span>)}
        {items.map((item, i) => (
          <div key={i} className="flex items-start gap-inline-sm">
            <div className="min-w-0 flex-1 grid gap-stack-xs">
              <Field name={`[${i}]`} required={false} schema={itemSchema} refs={refs} value={item} depth={depth + 1} onChange={(v) => onChange(items.map((x, j) => (j === i ? v : x)))} />
            </div>
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.schemaForm.removeItem, { name, n: i + 1 })} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              <Icon icon={Delete} />
            </IconButton>
          </div>
        ))}
        <div style={{ paddingInlineStart: `${(depth + 1) * 16}px` }}>
          <Button size="small" appearance="subtle" onClick={() => onChange([...items, exampleFromSchema(itemSchema, refs, "required")])}>
            <Icon icon={Add} /> {t(($) => $.schemaForm.addItem)}
          </Button>
        </div>
      </>
    );
  }
  if (kind === "enum") {
    const options = (s["enum"] as unknown[]).map((o) => String(o));
    return row(
      <Select size="small" aria-label={name} items={options.map((o) => ({ value: o, label: o }))} value={value === undefined || value === null ? "" : String(value)} onValueChange={(v) => onChange(String(v))}>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </Select>,
    );
  }
  if (kind === "boolean") return row(<Checkbox aria-label={name} checked={value === true} onCheckedChange={(v) => onChange(v === true)} />);
  if (kind === "other")
    return row(<span className="text-caption-1 text-fg-muted">{t(($) => $.schemaForm.asText)}</span>);
  return row(<Input size="small" aria-label={name} className="font-mono" value={value === undefined || value === null ? "" : typeof value === "string" ? value : String(value)} onValueChange={(text) => onChange(fromInput(kind, text))} />);
}

/** The body's value as a form. `value` is the parsed body; `onChange` gets the next value. */
export function SchemaForm({ schema, refs, value, onChange }: { schema: unknown; refs: Refs; value: unknown; onChange: (v: unknown) => void }) {
  const { t } = useTranslation("api");
  const s = deref(schema, refs);
  if (fieldKind(schema, refs) !== "object") return <p className="text-body-1 text-fg-muted">{t(($) => $.schemaForm.notObject)}</p>;
  const props = obj(s["properties"]);
  const required = Array.isArray(s["required"]) ? (s["required"] as unknown[]).map(String) : [];
  const current = isObject(value) ? value : {};
  return (
    <div className="flex flex-col gap-stack-sm" data-testid="schema-form">
      {Object.entries(props).map(([key, prop]) => (
        <Field key={key} name={key} required={required.includes(key)} schema={prop} refs={refs} value={current[key]} depth={0} onChange={(v) => onChange({ ...current, [key]: v })} />
      ))}
    </div>
  );
}
