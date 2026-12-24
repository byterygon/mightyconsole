// The list of variables under any text input inside it, while a `{{` is open at the caret (TSK-397;
// mockup api-request r-vars). It listens to the inputs as their events bubble, so the URL, the params,
// the headers and the forms need nothing of their own.
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { menuClasses } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/cn";
import { Braces, LockClosed } from "@/lib/icons";
import { usePopupContainer } from "@/lib/theme-scope";
import { type Given, matching, typedVariable } from "./variables";

/** Where a variable's value comes from, in words. */
export function useFromWord() {
  const { t } = useTranslation("api");
  return (from: Given["from"]): string => {
    switch (from) {
      case "secret":
        return t(($) => $.vars.secret);
      case "mine":
        return t(($) => $.vars.mine);
      case "folder":
        return t(($) => $.vars.folder);
      case "shared":
        return t(($) => $.vars.shared);
      case "dynamic":
        return t(($) => $.vars.dynamic);
    }
  };
}

export function VariableSuggest({ variables, children }: { variables: readonly Given[]; children: ReactNode }) {
  const { t } = useTranslation("api");
  const word = useFromWord();
  const id = useId();
  const container = usePopupContainer();
  const [open, setOpen] = useState<{ input: HTMLInputElement; start: number; typed: string } | null>(null);
  const [at, setAt] = useState(0);
  const found = open ? matching(variables, open.typed) : [];
  const input = found.length > 0 ? open!.input : null;
  const active = Math.min(at, found.length - 1);

  const look = (e: SyntheticEvent) => {
    const field = e.target;
    if (!(field instanceof HTMLInputElement) || field.type !== "text" || field.readOnly) return;
    const caret = field.selectionStart;
    const typed = caret === null || caret !== field.selectionEnd ? null : typedVariable(field.value, caret);
    if (typed?.typed !== open?.typed) setAt(0);
    setOpen(typed && { input: field, ...typed });
  };
  const take = (g: Given) => {
    if (!open) return;
    const { input: field, start, typed } = open;
    const end = start + 2 + typed.length;
    const closed = field.value.startsWith("}}", end) ? 2 : 0;
    field.setRangeText(`{{${g.name}}}`, start, end + closed, "end");
    setOpen(null);
    // The input is controlled: its owner hears of the change as of any typing.
    field.dispatchEvent(new Event("input", { bubbles: true }));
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

  return (
    <div
      className="contents"
      onInput={look}
      onClick={look}
      onKeyUp={(e) => (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") && look(e)}
      onKeyDownCapture={onKeyDownCapture}
      onBlur={() => setOpen(null)}
    >
      {children}
      <PopoverPrimitive.Root open={input !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <PopoverPrimitive.Portal container={container}>
          <PopoverPrimitive.Positioner anchor={input} side="bottom" align="start" sideOffset={4} className={menuClasses.positioner}>
            <PopoverPrimitive.Popup id={id} role="listbox" aria-label={t(($) => $.request.variables)} initialFocus={false} finalFocus={false} tabIndex={-1} data-testid="variable-suggest" className={cn(menuClasses.popup, "max-h-panel-xs max-w-panel-lg")} onPointerDown={(e) => e.preventDefault()}>
              {found.map((g, n) => (
                <div key={g.name} id={`${id}-${n}`} role="option" aria-selected={n === active} data-highlighted={n === active ? "" : undefined} className={cn(menuClasses.item)} onPointerMove={() => n !== active && setAt(n)} onClick={() => take(g)}>
                  <Icon icon={g.from === "secret" ? LockClosed : Braces} />
                  <span className="font-mono">{g.name}</span>
                  <span className="ms-auto flex min-w-0 gap-inline-sm ps-inline-lg text-caption-1 text-fg-muted">
                    {g.value === undefined ? null : <span className="max-w-panel-xs truncate font-mono">{g.value}</span>}
                    <span className="shrink-0">{word(g.from)}</span>
                  </span>
                </div>
              ))}
            </PopoverPrimitive.Popup>
          </PopoverPrimitive.Positioner>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
