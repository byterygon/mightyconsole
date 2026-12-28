// The shared variables of an environment in the API's form (DOC-40 §4.1; mockup api-auth v-base):
// its own rows, then those it takes from the environments it builds on, greyed until one is typed
// over; clearing it takes the other environment's value again.
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BoxMultiple } from "@/lib/icons";
import { useFromWord } from "./from-word";
import type { Environment } from "./profile";
import { type Values, chainOf, fromRows, typeOf, valueFrom, valueRows, valueText } from "./variables";

export function SharedVariables({ env, envs, onChange, disabled }: { env: Environment; envs: readonly Environment[]; onChange(variables: Values): void; disabled: boolean }) {
  const { t } = useTranslation("api");
  const from = useFromWord();
  const title = useId();
  const own = env.variables ?? {};
  const taken = new Map<string, { value: Values[string]; of: string }>();
  for (const base of chainOf(envs, env.id).slice(1)) for (const [name, value] of Object.entries(base.variables ?? {})) if (!taken.has(name)) taken.set(name, { value, of: base.name });
  const over = Object.fromEntries(Object.entries(own).filter(([name]) => taken.has(name)));
  const apart = Object.fromEntries(Object.entries(own).filter(([name]) => !taken.has(name)));
  const set = (name: string, text: string, before: Values[string]) => {
    const { [name]: _gone, ...rest } = own;
    onChange(text === "" ? rest : { ...rest, [name]: valueFrom(text, typeOf(before)) ?? text });
  };
  return (
    <>
      <KeyValueEditor aria-label={t(($) => $.form.sharedOf, { name: env.name })} size="small" keyLabel={t(($) => $.form.variable)} valueLabel={t(($) => $.form.value)} addLabel={t(($) => $.form.addVariable)} value={valueRows(apart)} onChange={(rows) => onChange({ ...over, ...fromRows(apart, rows) })} readOnly={disabled} />
      {taken.size > 0 ? (
        <>
          <p id={title} className="text-caption-1 text-fg-muted">
            {t(($) => $.form.takenOver)}
          </p>
          <Table aria-labelledby={title} size="small" tableClassName="table-fixed" resizable={false}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.request.colName)}</TableHead>
                <TableHead>{t(($) => $.request.colValue)}</TableHead>
                <TableHead>{t(($) => $.vars.from)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...taken].map(([name, { value, of }]) => {
                const mine = own[name] !== undefined;
                const place = mine ? env.name : from({ from: "base", of });
                return (
                  <TableRow key={name} data-taken={name}>
                    <TableCell className="font-mono" title={name}>
                      {name}
                    </TableCell>
                    <TableCell>
                      <Input size="small" className="font-mono" aria-label={t(($) => $.vars.valueOf, { name })} title={valueText(own[name] ?? value)} placeholder={valueText(value)} value={valueText(own[name])} disabled={disabled} onValueChange={(text) => set(name, text, value)} />
                    </TableCell>
                    <TableCell title={place}>
                      <span className="flex min-w-0 items-center gap-inline-xs">
                        <Icon icon={BoxMultiple} size="sm" /> <span className="truncate">{place}</span>
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </>
      ) : null}
    </>
  );
}
