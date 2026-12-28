// Any value of a response, used in one click (DOC-30 §3.17.3; mockup s-use): **Use as variable** names
// it (proposed from its key) and keeps it as one of my variables for the environment the response
// came from, so `{{name}}` carries it into the next request; **Copy value** and **Copy path** are for
// everything else. "Use in a request" waits for the form view of a request to take a drop.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ToolbarButton } from "@/components/ui/toolbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Braces, ChevronDown } from "@/lib/icons";
import type { MightyClient } from "@/app/client";
import type { JsonValue } from "@/gen/api";
import { setVariables, stateOf } from "./state";
import { variableName } from "./secrets";

/** A JSON Pointer (`/items/0/id`) as a jq path (`.items[0].id`). */
export function jqPath(pointer: string): string {
  if (pointer === "" || pointer === "/") return ".";
  return pointer
    .split("/")
    .slice(1)
    .map((raw) => raw.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((k) => (/^\d+$/.test(k) ? `[${k}]` : /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`))
    .join("");
}

/** The name a value's key suggests: `paymentId` stays, `user-id` becomes `user_id`; an array index asks for the key above it. */
export function proposedName(pointer: string): string {
  const keys = pointer.split("/").slice(1).filter((k) => !/^\d+$/.test(k));
  return keys.length > 0 ? variableName(keys.at(-1)!).replace(/^_+/, "") || "value" : "value";
}

const textOf = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export function UseValue({ active, client, connId, env }: { active: { pointer: string; value: unknown } | null; client: MightyClient; connId: string; env: string }) {
  const { t } = useTranslation("api");
  const [naming, setNaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const usable = active !== null && (typeof active.value !== "object" || active.value === null);
  const save = async () => {
    if (!naming || !active) return;
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(naming)) return setError(t(($) => $.use.invalid));
    try {
      const mine = stateOf(connId).prefs?.variables ?? {};
      await setVariables(client, connId, { ...mine, [env]: { ...(mine[env] ?? {}), [naming]: active.value === null ? "null" : (active.value as JsonValue) } }, { [env]: [naming] });
      setDone(naming);
      setNaming(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<ToolbarButton disabled={active === null} title={t(($) => $.use.title)} />}>
          <Icon icon={Braces} /> {t(($) => $.use.menu)} <Icon icon={ChevronDown} size="sm" />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={t(($) => $.use.menu)}>
          {active ? <p className="px-inset-sm py-stack-xs font-mono text-caption-1 text-fg-muted">{`${jqPath(active.pointer)} = ${textOf(active.value).slice(0, 60)}`}</p> : null}
          <DropdownMenuItem disabled={!usable} onClick={() => active && (setNaming(proposedName(active.pointer)), setError(null))}>
            {t(($) => $.use.asVariable)}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={active === null} onClick={() => active && void navigator.clipboard.writeText(textOf(active.value))}>
            {t(($) => $.use.copyValue)}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={active === null} onClick={() => active && void navigator.clipboard.writeText(jqPath(active.pointer))}>
            {t(($) => $.use.copyPath)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {done ? (
        <span role="status" className="text-caption-1 text-success-fg" data-testid="variable-set">
          {t(($) => $.use.done, { name: done, env })}
        </span>
      ) : null}
      <Dialog open={naming !== null} onOpenChange={(o) => !o && setNaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(($) => $.use.asVariable)}</DialogTitle>
            <DialogDescription>{t(($) => $.use.line, { env })}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field invalid={error !== null}>
              <FieldLabel>{t(($) => $.use.name)}</FieldLabel>
              <Input className="font-mono" value={naming ?? ""} onValueChange={setNaming} />
              {error ? <FieldError match>{error}</FieldError> : null}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button appearance="subtle" onClick={() => setNaming(null)}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button appearance="primary" disabled={!naming} onClick={() => void save()}>
              {t(($) => $.use.save)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
