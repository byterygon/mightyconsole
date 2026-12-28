// The list of variables under any text input inside it, while a `{{` is open at the caret (TSK-397;
// mockup api-request r-vars). It listens to the inputs as their events bubble, so the URL, the params,
// the headers and the forms need nothing of their own.
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { menuClasses } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/cn";
import { Braces, Key } from "@/lib/icons";
import { usePopupContainer } from "@/lib/theme-scope";
import { iconOf, useFromWord, VariableChain } from "./from-word";
import { type Given, matching, typedVariable, variableAt, variableNamed } from "./variables";

/** The choice that opens the vault picker: it has no name of its own. */
const VAULT: Given = { name: "vault:", from: "dynamic", places: [] };

export function VariableSuggest({ variables, onVault, children }: { variables: readonly Given[]; /** Asks for a vault reference and gives it, without braces. */ onVault?: ((give: (reference: string) => void) => void) | undefined; children: ReactNode }) {
  const { t } = useTranslation("api");
  const word = useFromWord();
  const id = useId();
  const container = usePopupContainer();
  const [open, setOpen] = useState<{ input: HTMLInputElement; start: number; typed: string } | null>(null);
  const [at, setAt] = useState(0);
  const [about, setAbout] = useState<{ input: HTMLInputElement; given: Given } | null>(null);
  const found = open ? [...matching(variables, open.typed), ...(onVault && open.typed !== "" && VAULT.name.startsWith(open.typed.toLowerCase()) ? [VAULT] : [])] : [];
  const input = found.length > 0 ? open!.input : null;
  const active = Math.min(at, found.length - 1);

  const look = (e: SyntheticEvent) => {
    const field = e.target;
    if (!(field instanceof HTMLInputElement) || field.type !== "text" || field.readOnly) return;
    const caret = field.selectionStart;
    const typed = caret === null || caret !== field.selectionEnd ? null : typedVariable(field.value, caret);
    if (typed?.typed !== open?.typed) setAt(0);
    setOpen(typed && { input: field, ...typed });
    const inside = typed || caret === null || caret !== field.selectionEnd ? null : variableAt(field.value, caret);
    const given = inside && variableNamed(variables, inside.name);
    setAbout(given ? { input: field, given } : null);
  };
  const take = (g: Given) => {
    if (!open) return;
    const { input: field, start, typed } = open;
    const end = start + 2 + typed.length;
    const closed = field.value.startsWith("}}", end) ? 2 : 0;
    const put = (name: string) => {
      field.setRangeText(`{{${name}}}`, start, end + closed, "end");
      // The input is controlled: its owner hears of the change as of any typing.
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    setOpen(null);
    if (g === VAULT) onVault!(put);
    else put(g.name);
  };
  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (!input || e.target !== input || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((active + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) take(found[active]!);
    else if (e.key === "Escape") setOpen(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // The input keeps the focus, so it is what says which option is active.
  useEffect(() => {
    if (!input) return;
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", id);
    input.setAttribute("aria-activedescendant", `${id}-${active}`);
    document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: "nearest" });
    return () => ["aria-autocomplete", "aria-controls", "aria-activedescendant"].forEach((a) => input.removeAttribute(a));
  }, [input, id, active]);

  useEffect(() => {
    const field = about?.input;
    if (!field || input) return;
    field.setAttribute("aria-describedby", `${id}-about`);
    return () => field.removeAttribute("aria-describedby");
  }, [about, input, id]);

  return (
    <div
      className="contents"
      onInput={look}
      onClick={look}
      onKeyUp={(e) => (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") && look(e)}
      onKeyDownCapture={onKeyDownCapture}
      onBlur={() => (setOpen(null), setAbout(null))}
    >
      {children}
      <PopoverPrimitive.Root open={input !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <PopoverPrimitive.Portal container={container}>
          <PopoverPrimitive.Positioner anchor={input} side="bottom" align="start" sideOffset={4} className={menuClasses.positioner}>
            <PopoverPrimitive.Popup id={id} role="listbox" aria-label={t(($) => $.request.variables)} initialFocus={false} finalFocus={false} tabIndex={-1} data-testid="variable-suggest" className={cn(menuClasses.popup, "max-h-panel-xs max-w-panel-lg")} onPointerDown={(e) => e.preventDefault()}>
              {found.map((g, n) => (
                <div key={g.name} id={`${id}-${n}`} role="option" aria-selected={n === active} data-highlighted={n === active ? "" : undefined} className={cn(menuClasses.item)} onPointerMove={() => n !== active && setAt(n)} onClick={() => take(g)}>
                  <Icon icon={g === VAULT ? Key : g.from === "mine" ? Braces : iconOf(g.from)} />
                  <span className="font-mono">{g.name}</span>
                  <span className="ms-auto flex min-w-0 gap-inline-sm ps-inline-lg text-caption-1 text-fg-muted">
                    {g.value === undefined ? null : <span className="max-w-panel-xs truncate font-mono">{g.value}</span>}
                    <span className="shrink-0">{g === VAULT ? t(($) => $.vars.fromVault) : word(g)}</span>
                  </span>
                </div>
              ))}
            </PopoverPrimitive.Popup>
          </PopoverPrimitive.Positioner>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
      <PopoverPrimitive.Root open={about !== null && input === null} onOpenChange={(next) => !next && setAbout(null)}>
        <PopoverPrimitive.Portal container={container}>
          <PopoverPrimitive.Positioner anchor={about?.input ?? null} side="bottom" align="start" sideOffset={4} className={menuClasses.positioner}>
            <PopoverPrimitive.Popup id={`${id}-about`} role="note" aria-label={t(($) => $.vars.about)} initialFocus={false} finalFocus={false} tabIndex={-1} className={cn(menuClasses.popup, "w-panel-sm max-w-panel-lg p-inset-sm")} onPointerDown={(e) => e.preventDefault()}>
              {about ? <VariableChain given={about.given} /> : null}
            </PopoverPrimitive.Popup>
          </PopoverPrimitive.Positioner>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
