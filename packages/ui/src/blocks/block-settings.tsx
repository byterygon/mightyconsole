import { useState } from "react";
import { BlockFrame, BlockHeading, BlockShell, LONG_NAME, useNarrow, useRegionLabel, type BlockProps } from "@/blocks/block-shell";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbSeparator } from "@/components/breadcrumb/breadcrumb";
import { Button } from "@/components/button/button";
import { Select, SelectItem } from "@/components/select/select";
import { SettingsCard } from "@/components/settings-card/settings-card";
import { SettingsGroup } from "@/components/settings-group/settings-group";
import { Switch } from "@/components/switch/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/tabs/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/toggle-group/toggle-group";
import { Flash, History, List, LockClosed, Star, Window } from "@/lib/icons";

export interface SettingsValues {
  theme: string;
  scheme: "System" | "Light" | "Dark";
  density: "Comfortable" | "Compact";
  sound: boolean;
  summary: boolean;
}

/** The sample values. */
export const sampleSettings: SettingsValues = { theme: "Byterygon", scheme: "Light", density: "Comfortable", sound: true, summary: false };

const sections = ["Appearance", "Notifications", "Network", "This browser"];

export interface BlockSettingsProps extends BlockProps {
  defaultValues?: SettingsValues | undefined;
  /** The names the Theme setting offers. */
  themes?: readonly string[] | undefined;
  /** Called with every change: a settings page applies each one at once and has no Save. */
  onChange?: ((values: SettingsValues) => void) | undefined;
  /** Called with the name of the chosen section. */
  onSectionChange?: ((section: string) => void) | undefined;
}

/** Settings that apply at once (guidelines 4.1): sections on the left, one card per setting, the control on the right. */
export function BlockSettings({ long = false, contained, className, defaultValues = long ? { ...sampleSettings, theme: LONG_NAME } : sampleSettings, themes = [defaultValues.theme, "High contrast", "Warm"], onChange, onSectionChange }: BlockSettingsProps) {
  return (
    <BlockFrame name="Settings" contained={contained} className={className}>
      <BlockShell page="settings" tabs={["Settings", "Services"]}>
        <SettingsPage key={defaultValues.theme} defaultValues={defaultValues} themes={themes} onChange={onChange} onSectionChange={onSectionChange} />
      </BlockShell>
    </BlockFrame>
  );
}

function SettingsPage({ defaultValues, themes, onChange, onSectionChange }: Omit<BlockSettingsProps, keyof BlockProps> & { defaultValues: SettingsValues; themes: readonly string[] }) {
  const narrow = useNarrow();
  const label = useRegionLabel();
  // Narrow, the sections are a page of their own, one step back from the section.
  const [listing, setListing] = useState(false);
  const [values, setValues] = useState(defaultValues);
  const set = (change: Partial<SettingsValues>) => {
    const next = { ...values, ...change };
    setValues(next);
    onChange?.(next);
  };
  const section = "Appearance";
  const groups = (
    <>
      <SettingsGroup label="Look">
        <SettingsCard
          data-part="setting"
          icon={Star}
          label="Theme"
          control={
            <Select items={themes.map((theme) => ({ value: theme, label: theme }))} value={values.theme} title={values.theme} onValueChange={(theme) => theme !== null && set({ theme })} className="w-panel-xs">
              {themes.map((theme) => (
                <SelectItem key={theme} value={theme}>
                  {theme}
                </SelectItem>
              ))}
            </Select>
          }
        />
        <SettingsCard data-part="setting" icon={Window} label="Colour scheme" control={<Choice options={["System", "Light", "Dark"]} value={values.scheme} onChange={(scheme) => set({ scheme })} />} />
        <SettingsCard
          data-part="setting"
          icon={List}
          label="Density"
          description={<span data-part="help">Compact fits more rows</span>}
          control={<Choice options={["Comfortable", "Compact"]} value={values.density} onChange={(density) => set({ density })} />}
        />
      </SettingsGroup>
      <SettingsGroup label="Notifications">
        <SettingsCard data-part="setting" icon={Flash} label="Sound on failure" control={<Switch checked={values.sound} onCheckedChange={(sound) => set({ sound })} />} />
        <SettingsCard
          data-part="setting"
          icon={History}
          label="Daily summary"
          description={<span data-part="help">Sent at 08:00</span>}
          control={<Switch checked={values.summary} onCheckedChange={(summary) => set({ summary })} />}
        />
        <SettingsCard data-part="setting" icon={LockClosed} label="Send to email" disabled disabledReason={<span data-part="reason">Managed by the administrator</span>} control={<Switch disabled />} />
      </SettingsGroup>
    </>
  );
  if (narrow) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-stack-xl overflow-y-auto p-inset-lg">
        {listing ? (
          <>
            <BlockHeading className="text-title-3">Settings</BlockHeading>
            <ul aria-label={label("Settings sections")} className="flex flex-col gap-stack-xs">
              {sections.map((name) => (
                <li key={name}>
                  <Button
                    appearance="subtle"
                    className="w-full justify-start"
                    onClick={() => {
                      setListing(false);
                      onSectionChange?.(name);
                    }}
                  >
                    {name}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <Breadcrumb aria-label={label("Settings path")}>
              <BreadcrumbList className="text-title-3">
                <BreadcrumbItem>
                  <BreadcrumbLink render={<button type="button" />} onClick={() => setListing(true)}>
                    Settings
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BlockHeading data-part="title" aria-current="page" className="text-fg">
                    {section}
                  </BlockHeading>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            {groups}
          </>
        )}
      </div>
    );
  }
  return (
    <Tabs orientation="vertical" value={section} onValueChange={(value) => onSectionChange?.(String(value))} className="flex min-h-0 flex-1 gap-gap-lg overflow-y-auto p-inset-lg">
      <TabsList aria-label={label("Settings sections")} className="shrink-0 self-start">
        {sections.map((name) => (
          <TabsTrigger key={name} value={name} data-part={name === section ? "section-active" : undefined}>
            {name}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={section} className="flex min-w-0 max-w-reading flex-1 flex-col gap-stack-xl">
        <BlockHeading data-part="title" className="text-title-3">
          Settings › {section}
        </BlockHeading>
        {groups}
      </TabsContent>
    </Tabs>
  );
}

/** Two or three short options side by side; one is always chosen. SettingsCard names the group. */
function Choice<T extends string>({ options, value, onChange, ...props }: { options: readonly T[]; value: T; onChange: (value: T) => void }) {
  return (
    <ToggleGroup {...props} value={[value]} onValueChange={([next]) => next && onChange(next as T)}>
      {options.map((option) => (
        <ToggleGroupItem key={option} value={option}>
          {option}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
