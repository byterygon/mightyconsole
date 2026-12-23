// The start screen: every built-in look drawn by its own theme, in the light or dark it opens in, and
// above them the themes this browser keeps.
import { PRESET_SUMMARIES } from "@byterygon/design-tokens";
import { Button } from "@/components/button/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { RelativeTime } from "@/components/relative-time/relative-time";
import { ArrowDownload, Copy, Delete, MoreHorizontal } from "@/lib/icons";
import type { ReactNode } from "react";
import { type SavedTheme, savedLabel, themeName } from "../state/library.ts";
import { PRESETS, type Preset } from "../state/presets.ts";
import type { ThemeDoc } from "../state/theme-edit.ts";
import { Thumbnail } from "./stage.tsx";

export interface StartProps {
  readonly kept: readonly SavedTheme[];
  /** Themes of this visit that this browser refused to keep. */
  readonly loose: readonly SavedTheme[];
  readonly onLoose: (saved: SavedTheme) => void;
  readonly onDropLoose: (saved: SavedTheme) => void;
  readonly onPreset: (preset: Preset) => void;
  readonly onKept: (saved: SavedTheme) => void;
  readonly onDuplicate: (saved: SavedTheme) => void;
  readonly onDownload: (saved: SavedTheme) => void;
  readonly onDelete: (saved: SavedTheme) => void;
}

function LookCard({ look, theme, title, line, children }: { look: string; theme: ThemeDoc; title: string; line: ReactNode; children: ReactNode }) {
  return (
    <article aria-label={title} data-look-card={look} className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface hover:border-border-strong">
      <Thumbnail look={look} theme={theme} />
      <div className="flex items-center gap-inline-sm px-inset-sm py-inset-xs">
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-body-1-strong text-fg" title={title}>
            {title}
          </h3>
          <span className="truncate text-caption-1 text-fg-muted" title={typeof line === "string" ? line : undefined}>
            {line}
          </span>
        </div>
        {children}
      </div>
    </article>
  );
}

const Grid = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-gap-md lg:grid-cols-4">{children}</div>;

export function Start({ kept, loose, onLoose, onDropLoose, onPreset, onKept, onDuplicate, onDownload, onDelete }: StartProps) {
  const mine = [...loose.map((saved) => ({ saved, isKept: false })), ...kept.map((saved) => ({ saved, isKept: true }))];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full flex-col gap-stack-lg px-inset-lg py-inset-md" style={{ maxWidth: 1680 }}>
        <div className="flex flex-col">
          <h2 className="text-subtitle-1 text-fg">Choose a look to start from</h2>
          <span className="text-body-1 text-fg-muted">Everything can be changed later</span>
        </div>
        {mine.length > 0 ? (
          <section aria-label="My themes" className="flex flex-col gap-stack-sm">
            <h2 className="text-body-1-strong text-fg">My themes</h2>
            <Grid>
              {mine.map(({ saved, isKept }, index) => {
                const title = savedLabel(saved);
                const id = isKept ? `kept-${themeName(saved.theme)}` : `loose-${index}`;
                return (
                  <LookCard key={id} look={id} theme={saved.theme} title={title} line={!isKept ? "Not kept. Download its file" : saved.savedAt && !Number.isNaN(Date.parse(saved.savedAt)) ? <>Changed <RelativeTime date={saved.savedAt} tooltip={false} /></> : "Kept in this browser"}>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <IconButton aria-label={`More actions for ${title}`} size="small">
                            <Icon icon={MoreHorizontal} />
                          </IconButton>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => onDuplicate(saved)}>
                          <Icon icon={Copy} />
                          Duplicate
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onDownload(saved)}>
                          <Icon icon={ArrowDownload} />
                          Download theme file
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem danger onClick={() => (isKept ? onDelete : onDropLoose)(saved)}>
                          <Icon icon={Delete} />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <Button appearance="secondary" size="small" aria-label={`Open ${title}`} onClick={() => (isKept ? onKept : onLoose)(saved)}>
                      Open
                    </Button>
                  </LookCard>
                );
              })}
            </Grid>
          </section>
        ) : null}
        <section aria-label="Built-in looks" className="flex flex-col gap-stack-sm">
          {mine.length > 0 ? <h2 className="text-body-1-strong text-fg">Built-in looks</h2> : null}
          <Grid>
            {PRESETS.map((preset) => (
              <LookCard key={preset.name} look={preset.name} theme={preset.theme} title={preset.label} line={PRESET_SUMMARIES[preset.name] ?? preset.description}>
                <Button appearance="secondary" size="small" aria-label={`Use this one: ${preset.label}`} onClick={() => onPreset(preset)}>
                  Use this one
                </Button>
              </LookCard>
            ))}
          </Grid>
        </section>
      </div>
    </div>
  );
}
