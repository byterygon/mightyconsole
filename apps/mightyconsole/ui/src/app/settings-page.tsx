// Settings (Mightyconsole spec §3.6, TSK-304): a full page in a tab of its own (guidelines §3,
// §4.1), not a dialog. The sections are a list on the left, the selected one marked by the accent
// bar; the section is the tab's `view` (`/settings/<section>`). Each setting is a SettingsCard in a
// SettingsGroup and applies at once: no Save, no Close. The network map (DOC-23 §10, TSK-165) takes
// the full width; the other sections stop at the reading width. "Forget everything in this browser"
// deletes the IndexedDB database after the person types FORGET. Narrow (the page itself, not the
// window, under NARROW_REM: §4.1, TSK-308) the list folds away: the list alone, or a section under
// the breadcrumb "Settings › <Section>" whose "Settings" goes back to the list.
import { browserOwner } from "./browser-data";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { ReadingFrame } from "@/components/ui/reading-frame";
import { SettingsCard } from "@/components/ui/settings-card";
import { SettingsExpander } from "@/components/ui/settings-expander";
import { SettingsGroup } from "@/components/ui/settings-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArrowExport, ArrowImport, Delete, Filter, Flash, type IconDefinition, List, Server, Star, TextT, Window } from "@/lib/icons";
import { Gated, type Refusal } from "./access-ui";
import { PRESETS, type Preset } from "./presets";
import { BiToolsSettings } from "./bi-tools-settings";
import { VaultsSettings } from "./vaults-settings";
import type { TFunction } from "i18next";
import type { MightyClient } from "./client";
import { ErrorBoundary } from "./error-boundary";
import { useLeaveGuard } from "./leave-guard";
import { NetworkSection } from "./network/NetworkSection";
import type { ProfileRecord } from "@/profiles/record";
import type { TabProps } from "@/tools/types";
import { DiscardChangesDialog } from "./dialogs/ProfileDialogs";
import type { Settings } from "./store";
import { useTabView } from "./tab-view";
import { cn } from "@/lib/cn";
import { useTranslation } from "react-i18next";
import { chooseLanguage } from "@/i18n/account";
import { useFormat } from "@/i18n/format";
import { i18n } from "@/i18n/i18n";
import { LANGUAGE_NAMES, type LanguagePreference, readPreference, systemLanguage } from "@/i18n/language";
import { Globe } from "@/lib/icons";

/** The sections, in the order of the list; each is the last segment of the page's URL. */
export const SETTINGS_SECTIONS = ["appearance", "live", "profiles", "network", "databases", "vaults", "browser"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsPageProps {
  /** The Settings tab: its `params.view` is the section shown. */
  tab: TabProps["tab"];
  /** Whether the tab is the one shown: the stored size is read again when it is (default: yes). */
  active?: boolean;
  /** Moves the tab to another section (a replace: the URL follows, no step in its history). */
  navigate?: TabProps["navigate"] | undefined;
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  serverAddress: string;
  storageKind: "indexeddb" | "memory";
  profileCount: number;
  storageUsed: () => Promise<number | null>;
  onExportAll: () => void;
  onImport: () => void;
  /** Why the person cannot import profiles (TSK-173): Import… stays, off, and says why. */
  importRefusal?: Refusal | null;
  onForgetEverything: () => Promise<void>;
  /** The server, for Settings → SSH hosts. */
  client?: MightyClient;
  /** The profiles, for the network map's targets and the routes they name. */
  profiles?: readonly ProfileRecord[];
  tools?: readonly import("@/tools/types").ToolModule[];
  /** Opens Add connection from the map. */
  onAddProfile?: (tool: string, owner?: string) => void;
  /** Reads the profiles again after the map changed one. */
  onProfilesChanged?: () => void;
  /** Opens a profile that uses an SSH host. */
  onOpenProfile?: (profileId: string, tool: string) => void;
  /** The language applied here but the account refused or could not be reached: the shell says so. */
  onLanguageNotSaved?: () => void;
}

/** A theme's name in the UI's language (DOC-26 §3.10: a typed map over the known presets). */
function presetLabel(t: TFunction<"settings">, preset: Preset): string {
  switch (preset) {
    case "default":
      return t(($) => $.theme.preset.default);
    case "aurora":
      return t(($) => $.theme.preset.aurora);
    case "classic":
      return t(($) => $.theme.preset.classic);
    case "high-contrast":
      return t(($) => $.theme.preset.highContrast);
    case "midnight":
      return t(($) => $.theme.preset.midnight);
    case "paper":
      return t(($) => $.theme.preset.paper);
    case "slate":
      return t(($) => $.theme.preset.slate);
    case "terminal":
      return t(($) => $.theme.preset.terminal);
  }
}

/** The one control width of the Appearance group (guidelines §2.4): its Selects, toggle groups and number. */
const APPEARANCE_WIDTH = "w-panel-xs";

/** A setting row of a dialog (the workspace's settings); the Settings page uses SettingsCard. */
export function SettingRow({ icon, label, description, children }: { icon: IconDefinition; label: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Field orientation="horizontal" className="gap-inline-lg rounded-md border border-border-subtle bg-layer-alt px-inset-md py-inset-sm">
      <Icon icon={icon} size="lg" tone="muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
        <FieldLabel>{label}</FieldLabel>
        {description ? <FieldDescription>{description}</FieldDescription> : null}
      </div>
      {children}
    </Field>
  );
}

/**
 * Settings → Appearance → Language (DOC-26 §3.6): applies at once, in this browser and on the
 * account; when the account cannot be written the choice stays here and a toast says so.
 */
function LanguageRow({ client, onNotSaved }: { client: MightyClient | undefined; onNotSaved: (() => void) | undefined }) {
  const { t } = useTranslation("settings");
  const [choice, setChoice] = useState<LanguagePreference>(readPreference);
  const system = LANGUAGE_NAMES[systemLanguage()];
  const items: { value: LanguagePreference; label: string }[] = [
    { value: "system", label: t(($) => $.language.system, { language: system }) },
    { value: "en", label: LANGUAGE_NAMES.en },
    { value: "vi", label: LANGUAGE_NAMES.vi },
  ];
  const change = async (next: LanguagePreference) => {
    setChoice(next);
    const saved = await chooseLanguage(i18n, next, client ? (locale) => client.app.preferences.set({ locale }) : undefined);
    if (!saved) onNotSaved?.();
  };
  return (
    <SettingsCard
      icon={Globe}
      label={t(($) => $.language.label)}
      description={t(($) => $.language.description)}
      control={
        <Select<LanguagePreference> aria-label={t(($) => $.language.label)} items={items} value={choice} onValueChange={(v) => v && void change(v)} className={APPEARANCE_WIDTH}>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value} {...(item.value === "system" ? {} : { lang: item.value })}>
              {item.label}
            </SelectItem>
          ))}
        </Select>
      }
    />
  );
}

/** The name of a section in the list and the title. */
function sectionLabel(t: TFunction<"settings">, section: SettingsSection): string {
  switch (section) {
    case "appearance":
      return t(($) => $.section.appearance);
    case "live":
      return t(($) => $.section.live);
    case "profiles":
      return t(($) => $.section.profiles);
    case "network":
      return t(($) => $.section.networkMap);
    case "databases":
      return t(($) => $.section.databases);
    case "vaults":
      return t(($) => $.section.vaults);
    case "browser":
      return t(($) => $.section.browser);
  }
}

/** The page is narrow under this width (rem, the page's own width, not the window's): at 1280 × 720 with the connection pane open the page is about 48 rem and the map needs all of it. */
export const NARROW_REM = 56;

/** Whether the element is narrower than NARROW_REM. A width of 0 is a hidden tab: it keeps what it showed. */
function useNarrow(): [(element: HTMLDivElement | null) => void, boolean] {
  const [narrow, setNarrow] = useState(false);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 0) setNarrow(element.clientWidth < NARROW_REM * Number.parseFloat(getComputedStyle(document.documentElement).fontSize || "16"));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow];
}

export function SettingsPage(props: SettingsPageProps) {
  const { settings, onChange } = props;
  const { t } = useTranslation("settings");
  const fmt = useFormat();
  const [used, setUsed] = useState<number | null>(null);
  const [confirm, setConfirm] = useState("");
  const [forgetting, setForgetting] = useState(false);
  const sections = SETTINGS_SECTIONS.filter((s) => (s !== "network" && s !== "databases" && s !== "vaults") || props.client);
  const [section, setSection] = useTabView(props, sections, "appearance");
  // A Reached from on the network map with changes not saved: another section asks first (TSK-165),
  // and the shell asks before the tab is closed or moved.
  const [mapUnsaved, setMapUnsaved] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => (mapUnsaved ? setLeaving(() => go) : go());
  useLeaveGuard(mapUnsaved);
  // The tab stays mounted: the stored size is read again when the profiles change and whenever the tab is shown.
  const shown = props.active ?? true;
  useEffect(() => {
    if (shown) void props.storageUsed().then(setUsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.profileCount, shown]);
  // Narrow: the list alone, or one section with the breadcrumb back (TSK-308).
  const [measure, narrow] = useNarrow();
  const root = useRef<HTMLDivElement | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const showList = narrow && listOpen;
  const focusNext = useRef<"heading" | "item" | null>(null);
  useEffect(() => {
    const what = focusNext.current;
    focusNext.current = null;
    if (what) root.current?.querySelector<HTMLElement>(what === "heading" ? "[role=tabpanel]:not([hidden]) h1" : "[role=tab][aria-selected=true]")?.focus();
  }, [showList]);
  // A section shown by the URL (or picked) leaves the list.
  useEffect(() => setListOpen(false), [section]);
  // Widened: the list is not asked for any more, so narrowing again shows the section, not the list.
  useEffect(() => {
    if (!narrow) setListOpen(false);
  }, [narrow]);
  const rootRef = useCallback(
    (element: HTMLDivElement | null) => {
      root.current = element;
      return measure(element);
    },
    [measure],
  );
  /** The list's item on narrow: opens the section (the same one included, which is no change for the tabs). */
  const open = (id: SettingsSection) => {
    // The focus is asked for only once the section opens: Keep in the prompt leaves nothing behind.
    if (id === section) {
      focusNext.current = "heading";
      setListOpen(false);
    } else
      leave(() => {
        focusNext.current = "heading";
        setSection(id);
      });
  };
  const back = () => {
    focusNext.current = "item";
    setListOpen(true);
  };
  // One control width per group (guidelines §2.4): Appearance's names of themes need w-panel-xs for all of its controls; the others use w-field.
  const number = (label: string, value: number, min: number, max: number, step: number, set: (v: number) => void, width = "w-field") => <NumberInput aria-label={label} value={value} min={min} max={max} step={step} onValueChange={(v) => v !== null && set(v)} className={width} />;
  const content = (id: SettingsSection): ReactNode => {
    switch (id) {
      case "appearance":
        return (
          <SettingsGroup>
            <LanguageRow client={props.client} onNotSaved={props.onLanguageNotSaved} />
            <SettingsCard
              icon={Star}
              label={t(($) => $.theme.label)}
              control={
                <Select aria-label={t(($) => $.theme.label)} items={PRESETS.map((p) => ({ value: p, label: presetLabel(t, p) }))} value={settings.preset} onValueChange={(v) => onChange({ preset: v as Preset })} className={APPEARANCE_WIDTH}>
                  {PRESETS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {presetLabel(t, p)}
                    </SelectItem>
                  ))}
                </Select>
              }
            />
            <SettingsCard
              icon={Window}
              label={t(($) => $.scheme.label)}
              control={
                <ToggleGroup aria-label={t(($) => $.scheme.label)} className={cn(APPEARANCE_WIDTH, "*:flex-1")} value={[settings.colorScheme]} onValueChange={(v) => v[0] && onChange({ colorScheme: v[0] as Settings["colorScheme"] })}>
                  <ToggleGroupItem value="system">{t(($) => $.scheme.system)}</ToggleGroupItem>
                  <ToggleGroupItem value="light">{t(($) => $.scheme.light)}</ToggleGroupItem>
                  <ToggleGroupItem value="dark">{t(($) => $.scheme.dark)}</ToggleGroupItem>
                </ToggleGroup>
              }
            />
            <SettingsCard
              icon={List}
              label={t(($) => $.density.label)}
              description={t(($) => $.density.description)}
              control={
                <ToggleGroup aria-label={t(($) => $.density.label)} className={cn(APPEARANCE_WIDTH, "*:flex-1")} value={[settings.density]} onValueChange={(v) => v[0] && onChange({ density: v[0] as Settings["density"] })}>
                  <ToggleGroupItem value="comfortable">{t(($) => $.density.comfortable)}</ToggleGroupItem>
                  <ToggleGroupItem value="compact">{t(($) => $.density.compact)}</ToggleGroupItem>
                </ToggleGroup>
              }
            />
            <SettingsCard icon={TextT} label={t(($) => $.editorFontSize)} control={number(t(($) => $.editorFontSize), settings.editorFontSize, 9, 32, 1, (v) => onChange({ editorFontSize: v }), APPEARANCE_WIDTH)} />
          </SettingsGroup>
        );
      case "live":
        return (
          <>
            <SettingsGroup label={t(($) => $.group.amounts)}>
              <SettingsCard icon={Flash} label={t(($) => $.live.buffer)} description={t(($) => $.live.bufferDescription)} control={number(t(($) => $.live.buffer), settings.liveBuffer, 100, 1_000_000, 1000, (v) => onChange({ liveBuffer: v }))} />
              <SettingsCard icon={List} label={t(($) => $.live.logBuffer)} control={number(t(($) => $.live.logBuffer), settings.logBuffer, 1000, 1_000_000, 1000, (v) => onChange({ logBuffer: v }))} />
              <SettingsCard icon={ArrowImport} label={t(($) => $.live.consumeLimit)} control={number(t(($) => $.live.consumeLimit), settings.consumeLimit, 1, 100_000, 1, (v) => onChange({ consumeLimit: v }))} />
            </SettingsGroup>
            <SettingsGroup label={t(($) => $.group.timeLimits)}>
              <SettingsCard icon={Server} label={t(($) => $.live.jqTimeout)} description={t(($) => $.live.jqTimeoutDescription)} control={number(t(($) => $.live.jqTimeout), settings.jqTimeoutMs / 1000, 0.5, 30, 0.5, (v) => onChange({ jqTimeoutMs: Math.round(Math.min(30, Math.max(0.5, v)) * 1000) }))} />
              <SettingsCard icon={Filter} label={t(($) => $.live.filterTimeout)} description={t(($) => $.live.filterTimeoutDescription)} control={number(t(($) => $.live.filterTimeout), settings.jqFilterTimeoutMs / 1000, 0.5, 30, 0.5, (v) => onChange({ jqFilterTimeoutMs: Math.round(Math.min(30, Math.max(0.5, v)) * 1000) }))} />
            </SettingsGroup>
          </>
        );
      case "profiles":
        return (
          <SettingsGroup>
            <SettingsCard
              icon={ArrowExport}
              label={t(($) => $.profiles.exportAll)}
              description={used === null ? t(($) => $.profiles.kept, { count: props.profileCount }) : t(($) => $.profiles.keptStored, { count: props.profileCount, size: fmt.bytes(used) })}
              control={
                <Button appearance="secondary" onClick={props.onExportAll} disabled={props.profileCount === 0}>
                  {t(($) => $.profiles.export)}
                </Button>
              }
            />
            <SettingsCard
              icon={ArrowImport}
              label={t(($) => $.profiles.import)}
              description={t(($) => $.profiles.importFrom)}
              control={
                <Gated refusal={props.importRefusal ?? null}>
                  <Button appearance="secondary" onClick={props.onImport}>
                    {t(($) => $.profiles.importButton)}
                  </Button>
                </Gated>
              }
            />
          </SettingsGroup>
        );
      case "network":
        return props.client ? (
          <ErrorBoundary what={t(($) => $.map.name)}>
            <NetworkSection client={props.client} {...(props.tools ? { tools: props.tools } : {})} {...(props.onAddProfile ? { onAddProfile: props.onAddProfile } : {})} profiles={props.profiles ?? []} onUnsavedChange={setMapUnsaved} {...(props.onOpenProfile ? { onOpenProfile: props.onOpenProfile } : {})} {...(props.onProfilesChanged ? { onProfilesChanged: props.onProfilesChanged } : {})} />
          </ErrorBoundary>
        ) : null;
      case "databases":
        return props.client ? <BiToolsSettings client={props.client} /> : null;
      case "vaults":
        return props.client ? <VaultsSettings client={props.client} /> : null;
      case "browser":
        return (
          <SettingsGroup>
            {/* A Fragment: the address is text, not a control the card names. */}
            <SettingsCard icon={Server} label={t(($) => $.browser.server)} description={props.storageKind === "memory" ? t(($) => $.browser.inMemory) : t(($) => $.browser.inIndexedDb)} control={<>{props.serverAddress}</>} />
            <SettingsExpander icon={Delete} label={t(($) => $.browser.forget)} description={browserOwner() === null ? t(($) => $.browser.forgetNobody) : t(($) => $.browser.forgetDescription)} onOpenChange={(open) => !open && setConfirm("")}>
              <div className="flex items-center gap-inline-sm">
                <Input aria-label={t(($) => $.browser.typeForget)} placeholder={t(($) => $.browser.typeForget)} value={confirm} onValueChange={setConfirm} autoComplete="off" className="w-field" />
                <Button
                  appearance="danger"
                  disabled={confirm !== "FORGET" || browserOwner() === null}
                  loading={forgetting}
                  onClick={() => {
                    setForgetting(true);
                    void props.onForgetEverything().finally(() => setForgetting(false));
                  }}
                >
                  {t(($) => $.browser.forgetButton)}
                </Button>
              </div>
            </SettingsExpander>
          </SettingsGroup>
        );
    }
  };
  const list = (
    <TabsList activateOnFocus={!narrow} aria-label={t(($) => $.sections)} moreLabel={t(($) => $.moreSections)} className={narrow ? "w-panel-xs max-w-full data-[orientation=vertical]:border-e-0" : "w-field shrink-0 py-inset-lg ps-inset-sm"}>
      {sections.map((id) => (
        <TabsTrigger key={id} value={id} {...(narrow ? { onClick: () => id === section && open(id) } : {})}>
          {sectionLabel(t, id)}
        </TabsTrigger>
      ))}
    </TabsList>
  );
  return (
    <Tabs ref={rootRef} value={section} onValueChange={(v) => (narrow ? open(v as SettingsSection) : leave(() => setSection(v as SettingsSection)))} orientation="vertical" className="h-full min-h-0 flex-1 gap-0" data-testid="settings-page">
      {!narrow ? (
        list
      ) : showList ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-stack-xl overflow-auto p-inset-lg">
          <h1 className="m-0 text-title-3">{t(($) => $.title)}</h1>
          {list}
        </div>
      ) : null}
      {sections.map((id) => (
        <TabsContent key={id} value={id} data-testid={`settings-${id}`} aria-label={sectionLabel(t, id)} className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-stack-xl overflow-auto p-inset-lg", showList && "hidden")}>
          <Breadcrumb>
            <BreadcrumbList className="text-title-3">
              <BreadcrumbItem>{narrow ? <BreadcrumbLink render={<button type="button" onClick={back} />}>{t(($) => $.title)}</BreadcrumbLink> : t(($) => $.title)}</BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <h1 tabIndex={-1} className="m-0 min-w-0 outline-none">
                  <BreadcrumbPage className="text-title-3">{sectionLabel(t, id)}</BreadcrumbPage>
                </h1>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          {/* The map uses the full width (guidelines §2.4); every other section stops at the reading width. */}
          {id === "network" ? <div className="flex min-h-0 min-w-0 flex-1 flex-col">{content(id)}</div> : <ReadingFrame>{content(id)}</ReadingFrame>}
        </TabsContent>
      ))}
      <DiscardChangesDialog
        open={leaving !== null}
        description={t(($) => $.map.unsaved)}
        onKeep={() => setLeaving(null)}
        onDiscard={() => {
          const go = leaving;
          setLeaving(null);
          setMapUnsaved(false);
          go?.();
        }}
      />
    </Tabs>
  );
}
