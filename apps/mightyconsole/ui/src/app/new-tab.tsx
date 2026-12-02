// The New tab page (DOC-21 §3.2.1, Open question 68 (n), (z)): a tab opened on purpose (the +
// button, Alt+Shift+N, the palette) shows it until a place is picked, which is a step in this tab,
// so Back returns here. It searches the loaded places of connected profiles, lists the newest
// places of the tabs, each tool's connections and the recently closed tabs. Tab sets of windows
// closed earlier wait for the tab sets per window (batch 4).
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { type IconDefinition, TabDesktop } from "@/lib/icons";
import type { TabEntry } from "@/tools/types";
import { useTranslation } from "react-i18next";
import { LinkButton } from "./page";

export { NEW_TAB_KIND, isNewTab, newTabEntry } from "./tab-history";

/** A place the page offers: a link to it (with its tool and profile) and what it is. */
export interface NewTabPlace {
  key: string;
  place: TabEntry & { tool: string; profileId: string };
  /** Its profile and tool, after the title. */
  detail: string;
  icon?: IconDefinition | undefined;
}

export interface NewTabPageProps {
  /** The loaded places of connected profiles, searched by title and detail. */
  places: readonly NewTabPlace[];
  /** The newest places of this window's tabs. */
  recent: readonly NewTabPlace[];
  /** Each tool's connections; a click shows the profile in the tree. */
  connections: readonly { tool: string; label: string; icon?: IconDefinition | undefined; profiles: readonly { id: string; name: string }[] }[];
  onShowProfile: (tool: string, profileId: string) => void;
  /** The recently closed tabs; a click reopens one where it was. */
  closed: readonly { id: string; title: string; icon?: IconDefinition | undefined }[];
  onReopen: (id: string) => void;
  /** The tab sets no open window holds (68 (i), (u)); none without tab sets per window. */
  earlier?: readonly { id: string; count: number; titles: string }[] | undefined;
  onRestoreSet?: ((id: string) => void) | undefined;
  onForgetSet?: ((id: string) => void) | undefined;
}

const SECTION = "flex flex-col gap-stack-xs";
const HEADING = "text-body-1-strong text-fg";

function PlaceList({ items }: { items: readonly NewTabPlace[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-stack-xs p-0">
      {items.map((item) => (
        <li key={item.key} className="flex min-w-0 items-center gap-inline-sm">
          {item.icon ? <Icon icon={item.icon} className="text-fg-muted" /> : null}
          <LinkButton place={item.place} className="truncate">
            {item.place.title}
          </LinkButton>
          <span className="truncate text-caption-1 text-fg-muted">{item.detail}</span>
        </li>
      ))}
    </ul>
  );
}

export function NewTabPage({ places, recent, connections, onShowProfile, closed, onReopen, earlier, onRestoreSet, onForgetSet }: NewTabPageProps) {
  const { t } = useTranslation("shell");
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length === 0 ? [] : places.filter((p) => words.every((w) => `${p.place.title} ${p.detail}`.toLowerCase().includes(w))).slice(0, 20);
  return (
    <div className="mx-auto flex w-full max-w-panel-lg flex-col gap-stack-lg overflow-auto px-inset-lg py-inset-xl" data-testid="new-tab">
      <h2 className="m-0 flex items-center gap-inline-sm text-subtitle-1 text-fg">
        <Icon icon={TabDesktop} /> {t(($) => $.newTab.title)}
      </h2>
      <section className={SECTION} aria-label={t(($) => $.newTab.search)}>
        <SearchInput aria-label={t(($) => $.newTab.search)} placeholder={t(($) => $.newTab.searchPlaceholder)} value={query} onValueChange={setQuery} autoFocus />
        {words.length > 0 ? found.length > 0 ? <PlaceList items={found} /> : <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.newTab.noMatch)}</p> : null}
      </section>
      <section className={SECTION} aria-labelledby="new-tab-recent">
        <h3 id="new-tab-recent" className={HEADING}>
          {t(($) => $.newTab.recent)}
        </h3>
        {recent.length > 0 ? <PlaceList items={recent} /> : <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.newTab.none)}</p>}
      </section>
      <section className={SECTION} aria-labelledby="new-tab-connections">
        <h3 id="new-tab-connections" className={HEADING}>
          {t(($) => $.newTab.connections)}
        </h3>
        {connections.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-stack-xs p-0">
            {connections.map((c) => (
              <li key={c.tool} className="flex flex-wrap items-center gap-inline-sm">
                {c.icon ? <Icon icon={c.icon} className="text-fg-muted" /> : null}
                <span className="text-body-1 text-fg-muted">{c.label}</span>
                {c.profiles.map((p) => (
                  <Button key={p.id} size="small" appearance="subtle" onClick={() => onShowProfile(c.tool, p.id)}>
                    {p.name}
                  </Button>
                ))}
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.newTab.none)}</p>
        )}
      </section>
      <section className={SECTION} aria-labelledby="new-tab-closed">
        <h3 id="new-tab-closed" className={HEADING}>
          {t(($) => $.newTab.closed)}
        </h3>
        {closed.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-stack-xs p-0">
            {closed.map((c) => (
              <li key={c.id}>
                <Button size="small" appearance="subtle" onClick={() => onReopen(c.id)}>
                  {c.icon ? <Icon icon={c.icon} /> : null}
                  {c.title}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.newTab.none)}</p>
        )}
      </section>
      {earlier ? (
        <section className={SECTION} aria-labelledby="new-tab-earlier">
          <h3 id="new-tab-earlier" className={HEADING}>
            {t(($) => $.newTab.earlier)}
          </h3>
          {earlier.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-stack-xs p-0">
              {earlier.map((w) => (
                <li key={w.id} className="flex min-w-0 items-center gap-inline-sm" data-set={w.id}>
                  <span className="min-w-0 flex-1 truncate text-body-1 text-fg">{t(($) => $.newTab.earlierTabs, { count: w.count, titles: w.titles })}</span>
                  <Button size="small" appearance="secondary" onClick={() => onRestoreSet?.(w.id)}>
                    {t(($) => $.newTab.restoreHere)}
                  </Button>
                  <Button size="small" appearance="subtle" onClick={() => onForgetSet?.(w.id)}>
                    {t(($) => $.newTab.forget)}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-body-1 text-fg-muted">{t(($) => $.newTab.none)}</p>
          )}
        </section>
      ) : null}
    </div>
  );
}
