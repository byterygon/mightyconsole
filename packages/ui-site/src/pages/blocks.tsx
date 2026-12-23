import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { ChevronLeft, Open } from "@/lib/icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Block, blockByName, blockPath, blocks, shortName } from "../blocks.ts";
import { COMPONENTS, DATA, patternName } from "../data.ts";
import { Chip, Choice, CodeBox, CopyInstall, Page, Section, StageChoices } from "../parts.tsx";
import { useSite } from "../site.ts";
import { BlockPicture, LiveBlock, Stage } from "../stage.tsx";
import { NotFoundPage } from "./not-found.tsx";

export function BlocksPage() {
  return (
    <Page wide>
      <h1 className="s-h1">Blocks</h1>
      <div className="s-cards s-blocks">
        {blocks.map((block) => (
          <div key={block.id} className="s-card">
            <BlockPicture block={block} />
            <div className="s-meta">
              <a className="text-body-1-strong" href={`#${blockPath(block.id)}`}>
                {block.title}
              </a>
              <span className="s-mute s-two text-caption-1" title={block.description}>
                {block.description}
              </span>
            </div>
          </div>
        ))}
      </div>
    </Page>
  );
}

const ContentChoice = () => {
  const { longNames, set } = useSite();
  return <Choice label="Content" value={longNames ? "long" : "typical"} options={[["typical", "Typical"], ["long", "Long names"]]} onChange={(next) => set({ longNames: next === "long" })} />;
};

/** The block at real size: as wide as the page has room for, or at a width chosen; never scaled. */
function BlockView({ block }: { block: Block }) {
  const { blockWidth, longNames } = useSite();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 960, height: 480 });
  useLayoutEffect(() => {
    const measure = () => box.current && setSize({ width: box.current.offsetWidth - 2, height: Math.max(420, Math.min(720, innerHeight - 240)) });
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const width = blockWidth || size.width;
  return (
    <div ref={box} className="s-view" role="region" aria-label={`${block.title}, ${width} pixels wide`} tabIndex={0} style={{ height: size.height + 2 }}>
      <Stage className="mx-auto" style={{ width, height: size.height - (width > size.width ? 14 : 0) }}>
        <LiveBlock key={String(longNames)} block={block} long={longNames} />
      </Stage>
    </div>
  );
}

/** Nothing but the block, and one line to go back. */
function FullBlock({ block }: { block: Block }) {
  const { longNames, mode, set } = useSite();
  const back = blockPath(block.id);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) location.hash = back;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [back]);
  return (
    <div className="s-full">
      <Stage className="min-h-0 flex-1">
        <LiveBlock key={String(longNames)} block={block} long={longNames} />
      </Stage>
      <div className="s-bar2 bg-surface">
        <Button appearance="secondary" size="small" nativeButton={false} render={<a href={`#${back}`} />}>
          <Icon icon={ChevronLeft} />
          Back to the block
        </Button>
        <h1 className="min-w-0 truncate text-caption-1-strong">{block.title}</h1>
        <span className="ms-auto" />
        <ContentChoice />
        <Choice label="Block in light or dark" value={mode} options={[["light", "Light"], ["dark", "Dark"]]} onChange={(next) => set({ mode: next })} />
      </div>
    </div>
  );
}

export function BlockPage({ name, full }: { name: string; full: boolean }) {
  const { blockWidth, set } = useSite();
  const block = blockByName(name);
  if (!block) return <NotFoundPage path={`/blocks/${name}`} back={["/blocks", "All blocks"]} />;
  if (full) return <FullBlock block={block} />;
  const command = `shadcn add @byterygon/${block.id}`;
  return (
    <Page wide>
      <div className="flex items-start gap-inline-lg">
        <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
          <span className="s-link text-caption-1">
            <a href="#/blocks">All blocks</a>
          </span>
          <h1 className="s-h1">{block.title}</h1>
          <span className="s-mute">{block.description}</span>
        </div>
        <Button appearance="secondary" nativeButton={false} render={<a href={`#/blocks/${shortName(block.id)}/full`} />}>
          <Icon icon={Open} />
          Fill the window
        </Button>
        <CopyInstall command={command} />
      </div>
      <div className="s-sec">
        <div className="flex flex-wrap items-center gap-inline-lg">
          <span className="s-mute text-caption-1">Width</span>
          <Choice label="Width in pixels" value={blockWidth} options={[[0, "Window"], [1280, "1280"], [1024, "1024"], [768, "768"]]} onChange={(next) => set({ blockWidth: next })} />
          <ContentChoice />
          <span className="ms-auto" />
          <StageChoices what="Block" />
        </div>
        <BlockView block={block} />
      </div>
      <Section id="pattern" title="Rule it follows">
        <div className="s-chips">
          {block.guidelines.map((id) => (
            <Chip key={id} href={`#/rules/${id}`}>
              {id} {patternName(id)}
            </Chip>
          ))}
        </div>
      </Section>
      <Section id="uses" title="Components in it">
        <div className="s-chips">
          {block.components.map((component) => (
            <Chip key={component} href={`#/components/${component}`}>
              {COMPONENTS.get(component)?.title ?? component}
            </Chip>
          ))}
        </div>
      </Section>
      <Section id="install" title="Install">
        <CodeBox name="Terminal" code={command} />
      </Section>
      <Section id="code" title="Code">
        <CodeBox name={`${block.id}.tsx`} code={DATA.blockCode[block.id] ?? ""} cut={20} />
      </Section>
    </Page>
  );
}
