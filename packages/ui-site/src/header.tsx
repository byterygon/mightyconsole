// The header stays on every page: the four parts, the search, the chosen theme, light or dark.
import { Button } from "@/components/button/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/icon/icon";
import { Kbd } from "@/components/kbd/kbd";
import { ChevronDown, Edit, Search } from "@/lib/icons";
import { useState } from "react";
import { Choice } from "./parts.tsx";
import { useSite } from "./site.ts";
import { PRESETS, type ThemeDoc, savedThemes } from "./studio-adapter.tsx";
import { type ChosenTheme, mainColour, opensDark, presetChoice } from "./theme.ts";

const PARTS = [
  ["components", "Components"],
  ["themes", "Themes"],
  ["blocks", "Blocks"],
  ["rules", "Rules"],
] as const;

export interface HeaderProps {
  readonly onChoose: (theme: ChosenTheme) => void;
  readonly onEditTheme: () => void;
  readonly onChrome: (chrome: "light" | "dark") => void;
}

const Dot = ({ theme }: { theme: ThemeDoc }) => <i className="s-dot" style={{ background: mainColour(theme) }} />;

export function Header(props: HeaderProps) {
  const { path, chrome, openSearch } = useSite();
  const part = path.split("/")[1];
  return (
    <header className="s-top">
      <a className="s-brand" href="#/" aria-current={part === "" ? "page" : undefined}>
        <i />
        Byterygon UI
      </a>
      <nav className="s-main-nav" aria-label="Site">
        {PARTS.map(([id, label]) => (
          <a key={id} href={`#/${id}`} aria-current={part === id ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      <Button appearance="outline" className="ms-auto w-panel-xs min-w-0 shrink justify-start font-normal text-fg-subtle" aria-haspopup="dialog" aria-keyshortcuts="Control+K" onClick={openSearch}>
        <Icon icon={Search} />
        <span className="flex-1 text-start">Search</span>
        <Kbd>Ctrl K</Kbd>
      </Button>
      <ThemeMenu {...props} />
      <Choice label="Light or dark" value={chrome} options={[["light", "Light"], ["dark", "Dark"]]} onChange={props.onChrome} />
    </header>
  );
}

function ThemeMenu({ onChoose, onEditTheme }: HeaderProps) {
  const { chosen } = useSite();
  const [saved, setSaved] = useState<ChosenTheme[]>([]);
  const value = chosen.preset ?? (saved.some((item) => item.name === chosen.name) ? `saved:${chosen.name}` : "own");
  const item = (key: string, theme: ChosenTheme) => (
    <DropdownMenuRadioItem key={key} value={key} title={theme.name}>
      <Dot theme={theme.theme} />
      <span className="min-w-0 flex-1 truncate">{theme.name}</span>
      {opensDark(theme.theme) ? <span className="text-caption-1 text-fg-muted">dark</span> : null}
    </DropdownMenuRadioItem>
  );
  return (
    <DropdownMenu onOpenChange={(open: boolean) => open && setSaved(savedThemes().map(({ name, theme }) => ({ preset: null, name, theme })))}>
      <DropdownMenuTrigger render={<Button appearance="secondary" className="max-w-panel-xs min-w-0 shrink font-normal" aria-label={`Theme: ${chosen.name}`} title={chosen.name} />}>
        <Dot theme={chosen.theme} />
        <span className="min-w-0 truncate">{chosen.name}</span>
        <Icon icon={ChevronDown} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-panel-xs">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Used on every example and block</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next: unknown) => {
              const key = String(next);
              const theme = key.startsWith("saved:") ? saved.find((x) => `saved:${x.name}` === key) : key === "own" ? undefined : presetChoice(key);
              if (theme) onChoose(theme);
            }}
          >
            {value === "own" ? item("own", chosen) : null}
            {saved.map((theme) => item(`saved:${theme.name}`, theme))}
            {value === "own" || saved.length > 0 ? <DropdownMenuSeparator /> : null}
            {PRESETS.map((preset) => item(preset.name, presetChoice(preset.name)))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onEditTheme}>
          <Icon icon={Edit} />
          Change this theme…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
