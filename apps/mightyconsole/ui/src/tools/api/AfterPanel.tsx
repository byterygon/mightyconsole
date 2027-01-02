// After the response (DOC-30 §3.16 "Chaining without code"; mockup r-after): rules run on the answer
// without code. **Set a variable** takes a value from the response with a jq expression over
// `.status`, `.headers`, `.cookies` and `.body` (a secret variable goes to my store);
// **Assert** checks an expression against a value. The API's editors set rules on the API, a folder
// holds its own, and a request its own; they run in that order. Results show beside the response.
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiAfterRule, ApiAssertOp } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Add, Delete } from "@/lib/icons";

export const OPS: readonly ApiAssertOp[] = ["equals", "notEquals", "contains", "matches", "exists", "isType", "lessThan", "greaterThan"];
/** At most this many rules on one request, folder or API (the server's limit is checked on save). */
export const MAX_RULES = 50;

export const newRule = (kind: ApiAfterRule["kind"]): ApiAfterRule => (kind === "noGraphqlErrors" ? { kind } : kind === "setVariable" ? { kind, name: "", expression: ".body", secret: false } : { kind, expression: ".status", op: "equals", value: "" });

/** An assertion's operator in words. */
export const opLabel = (op: ApiAssertOp): string => {
  switch (op) {
    case "equals":
      return i18n.t(($) => $.after.ops.equals, { ns: "api" });
    case "notEquals":
      return i18n.t(($) => $.after.ops.notEquals, { ns: "api" });
    case "contains":
      return i18n.t(($) => $.after.ops.contains, { ns: "api" });
    case "matches":
      return i18n.t(($) => $.after.ops.matches, { ns: "api" });
    case "exists":
      return i18n.t(($) => $.after.ops.exists, { ns: "api" });
    case "isType":
      return i18n.t(($) => $.after.ops.isType, { ns: "api" });
    case "lessThan":
      return i18n.t(($) => $.after.ops.lessThan, { ns: "api" });
    case "greaterThan":
      return i18n.t(($) => $.after.ops.greaterThan, { ns: "api" });
  }
};

export function AfterPanel({ rules, onChange, inherited = 0, disabled }: { rules: readonly ApiAfterRule[]; onChange: (rules: ApiAfterRule[]) => void; inherited?: number; disabled?: boolean | undefined }) {
  const { t } = useTranslation("api");
  const set = (n: number, rule: ApiAfterRule) => onChange(rules.map((r, i) => (i === n ? rule : r)));
  const kinds = [
    { value: "setVariable", label: t(($) => $.after.set) },
    { value: "assert", label: t(($) => $.after.assert) },
    { value: "noGraphqlErrors", label: t(($) => $.after.noGraphqlErrors) },
  ];
  return (
    <div className="flex flex-col gap-stack-sm" data-testid="after-rules">
      <p className="text-caption-1 text-fg-muted">{t(($) => $.after.line)}</p>
      <ul className="flex flex-col gap-stack-xs">
        {rules.map((r, n) => (
          <li key={n} className="flex items-center gap-inline-sm" data-rule={r.kind}>
            <Select
              size="small"
              className="w-field shrink-0"
              aria-label={t(($) => $.after.kind, { n: n + 1 })}
              items={kinds}
              value={r.kind}
              disabled={disabled}
              onValueChange={(v) => v !== r.kind && set(n, newRule(v as ApiAfterRule["kind"]))}
            >
              {kinds.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </Select>
            {r.kind === "setVariable" ? (
              <>
                <Input size="small" aria-label={t(($) => $.after.name, { n: n + 1 })} className="min-w-0 flex-1 font-mono" placeholder={t(($) => $.after.namePlaceholder)} value={r.name} disabled={disabled} onValueChange={(name) => set(n, { ...r, name })} />
                <span className="text-body-1 text-fg-muted">{t(($) => $.after.from)}</span>
                <Input size="small" aria-label={t(($) => $.after.expression, { n: n + 1 })} className="min-w-0 flex-1 font-mono" value={r.expression} disabled={disabled} onValueChange={(expression) => set(n, { ...r, expression })} />
                <label className="flex items-center gap-inline-xs text-caption-1">
                  <Checkbox aria-label={t(($) => $.after.secret, { n: n + 1 })} checked={r.secret} disabled={disabled} onCheckedChange={(v) => set(n, { ...r, secret: v === true })} />
                  {t(($) => $.after.secretShort)}
                </label>
              </>
            ) : r.kind === "noGraphqlErrors" ? (
              <span className="min-w-0 flex-1 text-caption-1 text-fg-muted">{t(($) => $.after.noGraphqlErrorsLine)}</span>
            ) : (
              <>
                <Input size="small" aria-label={t(($) => $.after.expression, { n: n + 1 })} className="min-w-0 flex-1 font-mono" value={r.expression} disabled={disabled} onValueChange={(expression) => set(n, { ...r, expression })} />
                <Select size="small" className="w-field shrink-0" aria-label={t(($) => $.after.op, { n: n + 1 })} items={OPS.map((op) => ({ value: op, label: opLabel(op) }))} value={r.op} disabled={disabled} onValueChange={(op) => set(n, { ...r, op: op as ApiAssertOp })}>
                  {OPS.map((op) => (
                    <SelectItem key={op} value={op}>
                      {opLabel(op)}
                    </SelectItem>
                  ))}
                </Select>
                {r.op === "exists" ? <span className="text-fg-muted">—</span> : <Input size="small" aria-label={t(($) => $.after.value, { n: n + 1 })} className="min-w-0 flex-1 font-mono" value={r.value} disabled={disabled} onValueChange={(value) => set(n, { ...r, value })} />}
                <span />
              </>
            )}
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.after.remove, { n: n + 1 })} disabled={disabled} onClick={() => onChange(rules.filter((_, i) => i !== n))}>
              <Icon icon={Delete} />
            </IconButton>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-inline-md">
        <Button appearance="subtle" disabled={disabled || rules.length >= MAX_RULES} onClick={() => onChange([...rules, newRule("assert")])}>
          <Icon icon={Add} /> {t(($) => $.after.add)}
        </Button>
        {inherited > 0 ? <span className="text-caption-1 text-fg-muted">{t(($) => $.after.inherited, { count: inherited })}</span> : null}
      </div>
    </div>
  );
}
