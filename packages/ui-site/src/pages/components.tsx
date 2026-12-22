// The list of components: cards grouped by need, in the order of the guidelines' component table.
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { SearchInput } from "@/components/search-input/search-input";
import { Search } from "@/lib/icons";
import { useMemo, useRef } from "react";
import { type ComponentDoc, DATA } from "../data.ts";
import { Line, Page } from "../parts.tsx";
import { componentEntries, find } from "../search.ts";
import { useSite } from "../site.ts";
import { Picture } from "../stage.tsx";

const ComponentCard = ({ of }: { of: ComponentDoc }) => (
  <div className="s-card">
    <Picture of={of} />
    <div className="s-meta">
      <a href={`#/components/${of.name}`} className="text-body-1-strong">
        {of.title}
      </a>
      <span className="s-mute s-two text-caption-1" title={(of.use ?? of.description).replace(/`|\*\*/g, "")}>
        <Line text={of.use ?? of.description} links={false} />
      </span>
    </div>
  </div>
);

export function ComponentsPage() {
  const { query, group, set } = useSite();
  const field = useRef<HTMLInputElement>(null);
  const listed = useMemo(() => {
    const found = query.trim() ? new Set(find(query, componentEntries()).map((entry) => entry.title)) : null;
    return DATA.components.filter((c) => (!group || c.group === group) && (!found || found.has(c.title)));
  }, [query, group]);
  const side = (
    <nav className="s-side" aria-label="Groups">
      <section>
        {["", ...DATA.groups].map((name) => (
          <button key={name} type="button" aria-pressed={group === name} onClick={() => set({ group: name })}>
            <span>{name || "All"}</span>
            <span className="s-n">{name ? DATA.components.filter((c) => c.group === name).length : DATA.components.length}</span>
          </button>
        ))}
      </section>
    </nav>
  );
  return (
    <Page side={side} wide>
      <div className="flex items-center gap-inline-xl">
        <h1 className="s-h1">Components</h1>
        <SearchInput ref={field} className="ms-auto w-panel-xs" aria-label="Search components" placeholder="Search components" value={query} onValueChange={(next: string) => set({ query: next })} />
        <span className="s-mute w-16 text-end tabular-nums" role="status">
          {listed.length} of {DATA.components.length}
        </span>
      </div>
      {listed.length === 0 ? (
        <div className="s-none">
          <Icon icon={Search} size="xl" tone="subtle" />
          <span className="text-body-1-strong">No components match {query}</span>
          <Button
            appearance="secondary"
            onClick={() => {
              set({ query: "", group: "" });
              field.current?.focus();
            }}
          >
            Clear filters
          </Button>
        </div>
      ) : null}
      {DATA.groups
        .map((name) => ({ name, components: listed.filter((c) => c.group === name) }))
        .filter(({ components }) => components.length > 0)
        .map(({ name, components }) => (
          <section key={name} className="s-sec">
            <h2 className="s-h3">{name}</h2>
            <div className="s-cards">
              {components.map((c) => (
                <ComponentCard key={c.name} of={c} />
              ))}
            </div>
          </section>
        ))}
    </Page>
  );
}
