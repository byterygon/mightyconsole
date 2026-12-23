import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { SearchInput } from "@/components/search-input/search-input";
import { Switch } from "@/components/switch/switch";
import { type ReactNode, useMemo } from "react";
import { blocks } from "../blocks.ts";
import { DATA } from "../data.ts";
import { DRAWN_RULES } from "../drawn-rules.tsx";
import { DrawnSide, Page } from "../parts.tsx";
import { BlockPicture, Stage } from "../stage.tsx";
import { PRESETS, presetTheme } from "../studio-adapter.tsx";
import { opensDark, scopedCss } from "../theme.ts";

/** One theme beside others, whatever the chosen one is. */
function Look({ name }: { name: string }) {
  const preset = PRESETS.find((item) => item.name === name)!;
  const css = useMemo(() => scopedCss(presetTheme(preset), `data-look-${name}`), [preset, name]);
  return (
    <div {...{ [`data-look-${name}`]: "" }} data-theme={opensDark(preset.theme) ? "dark" : "light"} data-density="comfortable" className="bg-canvas font-sans text-body-1 text-fg">
      <style>{css}</style>
      <span className="text-body-1-strong">{preset.label}</span>
      <Button appearance="primary" size="small">
        Save
      </Button>
      <span className="text-caption-1 text-fg-muted">12 min ago</span>
    </div>
  );
}

const Card = ({ id, title, line, children }: { id: string; title: string; line: string; children: ReactNode }) => (
  <div className="s-card">
    {children}
    <div className="s-meta">
      <h2 className="s-h2">
        <a href={`#/${id}`}>{title}</a>
      </h2>
      <span className="s-mute">{line}</span>
    </div>
  </div>
);

export function HomePage() {
  return (
    <Page wide>
      <div className="flex flex-col gap-stack-xs">
        <h1 className="s-h1">Everything to build a Byterygon screen, in one place</h1>
        <span className="s-mute">Works without internet</span>
      </div>
      <div className="s-home">
        <Card id="components" title="Components" line={`${DATA.components.length} parts, grouped by what they are for`}>
          <Stage className="s-pic" aria-hidden="true" inert>
            <div className="s-mix">
              <span className="flex gap-inline-md">
                <Button appearance="primary">Save</Button>
                <Button appearance="secondary">Cancel</Button>
              </span>
              <span className="flex items-center gap-inline-md">
                <Switch defaultChecked aria-label="Sound on failure" />
                Sound on failure
              </span>
              <SearchInput aria-label="Search services" placeholder="Search services" />
              <span className="flex gap-inline-sm">
                <Badge variant="success">Running</Badge>
                <Badge variant="warning">Degraded</Badge>
                <Badge variant="danger">Failed</Badge>
              </span>
            </div>
          </Stage>
        </Card>
        <Card id="themes" title="Themes" line="Change the look and see it on whole screens">
          <div className="s-pic" aria-hidden="true" inert>
            <div className="s-looks">
              {["default", "paper", "midnight", "terminal"].map((name) => (
                <Look key={name} name={name} />
              ))}
            </div>
          </div>
        </Card>
        <Card id="blocks" title="Blocks" line={`${blocks.length} whole screens to look at and copy`}>
          <BlockPicture block={blocks[0]!} />
        </Card>
        <Card id="rules" title="Rules" line="Which layout and which part, with right and wrong drawn">
          <div className="s-pic" aria-hidden="true" inert>
            <div className="s-rw">
              <DrawnSide of={DRAWN_RULES[0]!} good />
              <DrawnSide of={DRAWN_RULES[0]!} good={false} />
            </div>
          </div>
        </Card>
      </div>
    </Page>
  );
}
