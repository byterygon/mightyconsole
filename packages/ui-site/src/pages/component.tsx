// One component's page, the same for every component and generated from its manifest, its example and
// the guidelines: nothing here names a component.
import { Fragment, type ReactNode, useCallback, useState } from "react";
import { blockPath, blocks, blocksUsing } from "../blocks.ts";
import { BY_TITLE, COMPONENTS, type ComponentDoc, DATA, type PropDoc, type StateDoc, patternName } from "../data.ts";
import { DRAWN_RULES } from "../drawn-rules.tsx";
import { Chip, Choice, CodeBox, ComponentLink, CopyInstall, Details, Drawn, Line, Page, Section, StageChoices } from "../parts.tsx";
import { useSite } from "../site.ts";
import { BlockPicture, LiveExample, Stage, useSeen } from "../stage.tsx";
import { NotFoundPage } from "./not-found.tsx";

/** What to run to have the component: a registry item, or a package of its own. */
export const installCommand = (c: ComponentDoc) => (c.items === null ? `pnpm add @byterygon/${c.name}` : `shadcn add @byterygon/${c.name}`);

function ExampleBox({ of }: { of: ComponentDoc }) {
  const { example, set } = useSite();
  return (
    <div className="s-ex">
      <div className="s-bar">
        <Choice label="Example" value={example} options={[["realistic", "In use"], ["minimal", "Smallest"]]} onChange={(next) => set({ example: next })} />
        <span className="ms-auto" />
        <StageChoices what="Example" />
      </div>
      <Stage className="s-live" data-example={of.examples[example].id}>
        <LiveExample of={of} kind={example} />
      </Stage>
      <CodeBox key={`${of.name}-${example}`} name={`${of.name}.example.tsx`} code={of.examples[example].code} />
    </div>
  );
}

/** The rules of the guidelines' row, one per line, and the manifest's own first sentence. */
function WhenToUse({ of, instead }: { of: ComponentDoc; instead: readonly Instead[] }) {
  const rules = of.rules ? of.rules.split(/(?<=[.)])\s+(?=[A-Z"“])/) : [];
  return (
    <>
      <ul className="s-list s-inline">
        {rules.map((rule) => {
          const only = /^§([\d.]+?)\.?$/.exec(rule.trim())?.[1];
          return (
            <li key={rule}>
              {only ? (
                <>
                  Follow the rules for{" "}
                  <a href={`#/rules/${only}`}>
                    {patternName(only)} ({only})
                  </a>
                </>
              ) : (
                <Line text={rule} />
              )}
            </li>
          );
        })}
        {of.usage[0] ? <li>{of.usage[0]}</li> : null}
      </ul>
      {instead.length > 0 ? (
        <>
          <h3 className="s-h3">Use something else</h3>
          <div className="s-swap s-inline">
            {instead.map(({ need, use }, i) => (
              <Fragment key={i}>
                <div>{need}</div>
                <div>{use}</div>
              </Fragment>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}

interface Instead {
  readonly need: ReactNode;
  readonly use: ReactNode;
}
/** When to take another component. The guidelines first, each row in its own words; the manifest adds what they do not say. */
function insteadOf(c: ComponentDoc): { rows: Instead[]; named: Set<string> } {
  const rows: Instead[] = [];
  const named = new Set<string>();
  for (const { need, use, not } of c.choices.map((i) => DATA.choices[i]!)) {
    if (!not.includes(`\`${c.title}\``)) continue;
    rows.push({ need: <Line text={need} links={false} />, use: <Line text={use} /> });
    for (const [, title = ""] of use.matchAll(/`(\w+)`/g)) named.add(title);
  }
  for (const { need, use } of c.others) {
    if (named.has(use)) continue;
    rows.push({ need, use: <ComponentLink title={use} /> });
    named.add(use);
  }
  return { rows, named };
}

/** "(320, 448, 576, 768 px)" in a property's text: one width for each of its values. */
function widthOf(c: ComponentDoc, prop: string, value: string): string {
  const values = c.variants[prop]!;
  const widths = /\(([\d, ]+) px\)/.exec(c.props.find((p) => p.name === prop)?.description ?? "")?.[1]?.split(", ");
  return widths?.length === values.length ? `, ${widths[values.indexOf(value)]} px wide` : "";
}

function Variant({ of, prop, value }: { of: ComponentDoc; prop: string; value: string }) {
  const [wide, setWide] = useState(false);
  // A component that is a block, not a word in a line, takes a wide cell.
  const measure = useCallback((element: HTMLDivElement | null) => {
    const first = element?.firstElementChild;
    if (first) setWide(!getComputedStyle(first).display.startsWith("inline"));
  }, []);
  return (
    <figure className={wide ? "wide" : undefined}>
      <div ref={measure}>
        <LiveExample of={of} kind="minimal" props={{ [prop]: value }} />
      </div>
      <figcaption>
        {value}
        {widthOf(of, prop, value)}
      </figcaption>
    </figure>
  );
}

const Variants = ({ of }: { of: ComponentDoc }) =>
  Object.entries(of.variants).map(([prop, values]) => (
    <Fragment key={prop}>
      <h3 className="s-h3 font-mono">{prop}</h3>
      {of.vary ? (
        <>
          <Stage className="s-spec">
            {values.map((value) => (
              <Variant key={value} of={of} prop={prop} value={value} />
            ))}
          </Stage>
          {of.popup ? <span className="s-mute text-caption-1">Open each one to see the difference</span> : null}
        </>
      ) : (
        <div className="s-chips">
          {values.map((value) => (
            <span key={value} className="s-chip font-mono text-caption-1">
              {value}
            </span>
          ))}
        </div>
      )}
    </Fragment>
  ));

/** A state's name as a person says it, and how to see it. */
const STATE_WORDS: Readonly<Record<string, readonly [string, string?]>> = {
  hover: ["Pointer over it", "Point at it"],
  active: ["Pressed", "Press and hold it"],
  "focus-visible": ["Keyboard focus", "Press Tab until it is reached"],
  open: ["Open", "Open it in the example"],
};
const BY_HAND = ["hover", "active", "focus-visible"];
const sentence = (name: string) => name.replace(/^./, (letter) => letter.toUpperCase()).replaceAll("-", " ");

function StateRow({ of, state }: { of: ComponentDoc; state: StateDoc }) {
  const [label, hint] = STATE_WORDS[state.name] ?? [sentence(state.name)];
  const opens = Object.keys(state.props ?? {}).some((prop) => /open/i.test(prop));
  const drawn = of.vary && !opens && (state.props !== undefined || BY_HAND.includes(state.name));
  return (
    <>
      <div>
        <span className="text-body-1-strong">{label}</span>
        {hint && !state.props ? <div className="s-mute text-caption-1">{hint}</div> : null}
      </div>
      <div>
        {state.description}
        {drawn ? (
          <Stage className="s-state">
            <LiveExample of={of} kind="minimal" props={{ ...state.props }} />
          </Stage>
        ) : null}
      </div>
    </>
  );
}

const Properties = ({ list }: { list: readonly PropDoc[] }) => (
  <div className="s-rows">
    {list.map((prop) => (
      <Fragment key={prop.name}>
        <div>
          <span className="font-mono text-body-1-strong">{prop.name}</span>
          {prop.default === undefined ? null : <div className="s-mute text-caption-1">Default {String(prop.default)}</div>}
        </div>
        <div>
          {prop.description}
          <div className="s-type">{prop.type}</div>
        </div>
      </Fragment>
    ))}
  </div>
);

const TextList = ({ list }: { list: readonly string[] }) => (
  <ul className="s-list">
    {list.map((text) => (
      <li key={text}>{text}</li>
    ))}
  </ul>
);

function Install({ of }: { of: ComponentDoc }) {
  const { chosen } = useSite();
  const needs = of.deps.map((name, i) => (
    <Fragment key={name}>
      {i > 0 ? ", " : null}
      <span className="s-code1">{name}</span>
    </Fragment>
  ));
  if (of.items === null) {
    return (
      <>
        <CodeBox name="Terminal" code={installCommand(of)} />
        <span className="s-mute">
          A package of its own, not a registry item. Load <span className="s-code1">@byterygon/{of.name}/styles.css</span> once, after the theme. {needs.length > 0 ? <>Needs {needs}.</> : null}
        </span>
      </>
    );
  }
  return (
    <>
      <CodeBox name="Terminal" code={installCommand(of)} />
      <span className="s-mute">
        {of.items.length > 0 ? (
          <>
            Brings{" "}
            {of.items.map((name, i) => (
              <Fragment key={name}>
                {i > 0 ? ", " : null}
                {COMPONENTS.has(name) ? <ComponentLink title={COMPONENTS.get(name)!.title} /> : <span className="s-code1">{name}</span>}
              </Fragment>
            ))}
            .{" "}
          </>
        ) : null}
        {needs.length > 0 ? <>Needs {needs} from npm or a mirror.</> : "Needs no other package."}
      </span>
      <Details summary="The first time in a project">
        <CodeBox name="components.json" code={'"registries": { "@byterygon": "<registry folder or address>/{name}.json" }'} />
        <CodeBox name="Terminal, theme" code={`shadcn add <registry folder>/theme-${chosen.preset ?? "default"}.json`} />
        <span className="s-mute">Both read the registry from a folder or a server of your own. Nothing is fetched from the internet.</span>
      </Details>
    </>
  );
}

function Related({ of, named }: { of: ComponentDoc; named: ReadonlySet<string> }) {
  const [seen, seenRef] = useSeen<HTMLDivElement>();
  const used = blocksUsing(of.name);
  const brings = (of.items ?? []).flatMap((name) => COMPONENTS.get(name)?.title ?? []);
  const usedBy = DATA.components.filter((c) => c.items?.includes(of.name)).map((c) => c.title);
  const near = [...new Set([...named, ...brings, ...usedBy])].filter((title) => title !== of.title && BY_TITLE.has(title));
  return (
    <>
      {used.length > 0 ? (
        <>
          <h3 className="s-h3">Blocks that use it</h3>
          <div className="s-cards" ref={seenRef}>
            {used.map((block) => (
              <div key={block.id} className="s-card">
                {seen ? <BlockPicture block={block} /> : <Stage className="s-pic" />}
                <div className="s-meta">
                  <a className="text-body-1-strong" href={`#${blockPath(block.id)}`}>
                    {block.title}
                  </a>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}
      {near.length > 0 ? (
        <>
          <h3 className="s-h3">Components</h3>
          <div className="s-chips">
            {near.map((title) => (
              <Chip key={title} href={`#/components/${BY_TITLE.get(title)!.name}`}>
                {title}
              </Chip>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}

/** The sections of a component's page; one with nothing to say is left out. */
function sectionsOf(c: ComponentDoc): [id: string, title: string, body: ReactNode][] {
  const { rows, named } = insteadOf(c);
  const drawn = DRAWN_RULES.filter((rule) => rule.components.includes(c.name));
  const old = c.props.filter((prop) => prop.deprecated !== undefined);
  const related = blocks.some((block) => block.components.includes(c.name)) || named.size > 0 || (c.items ?? []).some((name) => COMPONENTS.has(name)) || DATA.components.some((x) => x.items?.includes(c.name));
  const sections: [string, string, ReactNode][] = [
    ["example", "Example", <ExampleBox of={c} />],
    ["when", "When to use it", <WhenToUse of={c} instead={rows} />],
    ["rules", "Right and wrong", drawn.length > 0 ? drawn.map((rule) => <Drawn key={rule.title} of={rule} />) : null],
    ["variants", "Variants", Object.keys(c.variants).length > 0 ? <Variants of={c} /> : null],
    [
      "states",
      "States",
      c.states.length > 0 ? (
        <div className="s-rows">
          {c.states.map((state) => (
            <StateRow key={state.name} of={c} state={state} />
          ))}
        </div>
      ) : null,
    ],
    [
      "props",
      "Properties",
      c.props.length > 0 ? (
        <>
          <Properties list={c.props.filter((prop) => prop.deprecated === undefined)} />
          {old.length > 0 ? (
            <Details summary={`${old.length} old ${old.length === 1 ? "name" : "names"}, kept for one release`}>
              <Properties list={old} />
            </Details>
          ) : null}
        </>
      ) : null,
    ],
    [
      "parts",
      "Parts",
      c.parts.length > 0 ? (
        <div className="s-rows">
          {c.parts.map((part) => (
            <Fragment key={part.name}>
              <div className="font-mono">{part.name}</div>
              <div>{part.description}</div>
            </Fragment>
          ))}
        </div>
      ) : null,
    ],
    [
      "access",
      "Keyboard and accessibility",
      <>
        {c.keyboard.length > 0 ? <TextList list={c.keyboard} /> : null}
        {c.access.length > 0 ? (
          <Details summary="For screen readers and contrast" open={c.keyboard.length === 0}>
            <TextList list={c.access} />
          </Details>
        ) : null}
      </>,
    ],
    ["install", "Install", <Install of={c} />],
    ["related", "Related", related ? <Related of={c} named={named} /> : null],
    [
      "dev",
      "Notes for developers",
      <Details summary="The whole text of the manifest">
        <p className="s-read">{c.description}</p>
        {c.usage.map((text) => (
          <p key={text} className="s-read">
            {text}
          </p>
        ))}
        {c.base ? (
          <span className="s-mute">
            Built on <span className="s-code1">{c.base}</span>
          </span>
        ) : null}
      </Details>,
    ],
  ];
  return sections.filter(([, , body]) => body !== null);
}

export function ComponentPage({ name }: { name: string }) {
  const c = COMPONENTS.get(name);
  if (!c) return <NotFoundPage path={`/components/${name}`} />;
  const sections = sectionsOf(c);
  const side = (
    <nav className="s-side" aria-label="Components">
      {DATA.groups.map((group) => (
        <section key={group}>
          <h2>{group}</h2>
          {DATA.components
            .filter((x) => x.group === group)
            .map((x) => (
              <a key={x.name} href={`#/components/${x.name}`} aria-current={x === c ? "page" : undefined}>
                {x.title}
              </a>
            ))}
        </section>
      ))}
    </nav>
  );
  const toc = (
    <nav className="s-toc" aria-label="On this page">
      <span className="text-caption-1-strong">On this page</span>
      {sections.map(([id, title]) => (
        <a key={id} href={`#/components/${name}/${id}`}>
          {title}
        </a>
      ))}
    </nav>
  );
  return (
    <Page side={side} toc={toc}>
      <div className="flex items-start gap-inline-xl">
        <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
          <h1 className="s-h1">{c.title}</h1>
          <span className="s-mute s-inline text-body-2">{c.use ? <Line text={c.use} /> : c.description}</span>
        </div>
        <CopyInstall command={installCommand(c)} />
      </div>
      {sections.map(([id, title, body]) => (
        <Section key={id} id={id} title={title}>
          {body}
        </Section>
      ))}
    </Page>
  );
}
