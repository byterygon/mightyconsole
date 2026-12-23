// The search over the whole site. The results come ranked and in kinds (search.ts), which the
// CommandPalette cannot show: it filters its own list. So this is a Dialog with a listbox.
import { Button } from "@/components/button/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/dialog/dialog";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { Kbd } from "@/components/kbd/kbd";
import { Dismiss, Search } from "@/lib/icons";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type Entry, find, grouped } from "./search.ts";

const PER_KIND = 6;

export function SearchDialog({ open, onOpenChange, onTake }: { open: boolean; onOpenChange: (open: boolean) => void; onTake: (entry: Entry) => void }) {
  return (
    <Dialog size="lg" open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
      <DialogContent showClose={false} className="gap-0 self-start p-0">
        <DialogTitle className="sr-only">Search the site</DialogTitle>
        <Results onTake={onTake} />
      </DialogContent>
    </Dialog>
  );
}

function Results({ onTake }: { onTake: (entry: Entry) => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const found = find(query);
  const kinds = grouped(found);
  const shown = kinds.flatMap((kind) => kind.found.slice(0, PER_KIND));
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [at, query]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (shown.length > 0) setAt((at + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (shown[at]) onTake(shown[at]);
    }
  };
  const change = (next: string) => {
    setQuery(next);
    setAt(0);
  };
  let row = -1;
  return (
    <>
      <div className="s-in">
        <Icon icon={Search} size="lg" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={shown.length > 0 ? "s-results" : undefined}
          aria-autocomplete="list"
          aria-activedescendant={shown.length > 0 ? `s-result-${at}` : undefined}
          aria-label="Search the site"
          placeholder="Components, themes, blocks and rules"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => change(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <DialogClose render={<IconButton aria-label="Close" size="small" />}>
          <Icon icon={Dismiss} />
        </DialogClose>
      </div>
      <div className="s-res" ref={list}>
        {!query.trim() ? (
          <div className="s-none">
            <span className="s-mute">A name or a need: “button”, “delete”, “long names”</span>
          </div>
        ) : shown.length === 0 ? (
          <div className="s-none">
            <span className="text-body-1-strong">No pages match {query}</span>
            <Button
              appearance="secondary"
              onClick={() => {
                change("");
                input.current?.focus();
              }}
            >
              Clear search
            </Button>
          </div>
        ) : (
          <div role="listbox" id="s-results" aria-label="Results">
            {kinds.map(({ kind, found: all }) => (
              <div key={kind} role="group" aria-label={kind}>
                <h3 aria-hidden="true">
                  {kind}
                  {all.length > PER_KIND ? `, ${PER_KIND} of ${all.length}` : ""}
                </h3>
                {all.slice(0, PER_KIND).map((entry) => {
                  row += 1;
                  return (
                    // The keyboard is the input's (aria-activedescendant); a click takes the result too.
                    <div key={`${entry.title} ${entry.href ?? entry.preset}`} role="option" id={`s-result-${row}`} aria-selected={row === at} className="s-opt" onClick={() => onTake(entry)}>
                      <span className="truncate">{entry.title}</span>
                      <span className="truncate text-caption-1 text-fg-muted">{entry.sub}</span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="s-keys">
        <span>
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> Choose
        </span>
        <span>
          <Kbd>Enter</Kbd> Open
        </span>
        <span>
          <Kbd>Esc</Kbd> Close
        </span>
        <span className="ms-auto" role="status">
          {query.trim() ? `${found.length} ${found.length === 1 ? "result" : "results"}` : ""}
        </span>
      </div>
    </>
  );
}
