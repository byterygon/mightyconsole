// The design rules: the text is docs/design/guidelines.md, section by section, with the drawn rules
// and the blocks that follow a pattern beside the words.
import { blockPath, blocks } from "../blocks.ts";
import { DATA, RULES, type RuleSection } from "../data.ts";
import { DRAWN_RULES } from "../drawn-rules.tsx";
import { Drawn, Page } from "../parts.tsx";
import { BlockPicture } from "../stage.tsx";
import { NotFoundPage } from "./not-found.tsx";

/** The first chapters say how to choose and draw, the others how the rules are kept. */
const DRAWING = 6;

function Side({ id }: { id: string | undefined }) {
  const open = id === undefined ? undefined : RULES.get(id)?.chapter;
  const link = (href: string, label: string, on: boolean, deep = false) => (
    <a key={href} href={href} aria-current={on ? "page" : undefined} className={deep ? "ms-inline-xl" : undefined}>
      {label}
    </a>
  );
  const list = (chapters: typeof DATA.rules) =>
    chapters.flatMap((chapter) => [
      link(`#/rules/${chapter.id}`, chapter.title, id === chapter.id),
      ...(open === chapter ? chapter.subs.slice(1).map((sub) => link(`#/rules/${sub.id}`, `${sub.id} ${sub.title}`, id === sub.id, true)) : []),
    ]);
  return (
    <nav className="s-side" aria-label="Rules">
      <section>{link("#/rules", "Right and wrong", id === undefined)}</section>
      <section>
        <h2>Choosing and drawing</h2>
        {list(DATA.rules.slice(0, DRAWING))}
      </section>
      <section>
        <h2>Keeping the rules</h2>
        {list(DATA.rules.slice(DRAWING))}
      </section>
    </nav>
  );
}

function Rule({ of, first }: { of: RuleSection; first: boolean }) {
  const block = blocks.find((item) => item.guidelines[0] === of.id);
  // The sketch in letters gives way to the block that follows the pattern.
  const html = block ? of.html.replace(/<pre>[\s\S]*?<\/pre>/, "") : of.html;
  return (
    <section className="s-sec" id={`r-${of.id}`}>
      {first ? null : (
        <h2 className="s-h2">
          {of.id} {of.title}
        </h2>
      )}
      {block ? (
        <div className="s-card w-full max-w-panel-lg">
          <BlockPicture block={block} height={240} />
          <div className="s-meta">
            <a className="text-body-1-strong" href={`#${blockPath(block.id)}`}>
              See it at real size: {block.title}
            </a>
          </div>
        </div>
      ) : null}
      {DRAWN_RULES.filter((rule) => rule.rule === of.id).map((rule) => (
        <Drawn key={rule.title} of={rule} />
      ))}
      {/* The repository's own guidelines, turned into HTML by generate/data.ts at build time. */}
      <div className="s-md" dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

export function RulesPage({ id }: { id: string | undefined }) {
  const side = <Side id={id} />;
  if (id === undefined) {
    return (
      <Page side={side}>
        <div className="flex flex-col gap-stack-xs">
          <h1 className="s-h1">Rules</h1>
          <span className="s-mute">{NUMBERS[DRAWN_RULES.length] ?? DRAWN_RULES.length} rules in pictures. The list on the left has all of them.</span>
        </div>
        {DRAWN_RULES.map((rule) => (
          <Drawn key={rule.title} of={rule} />
        ))}
      </Page>
    );
  }
  const chapter = RULES.get(id)?.chapter;
  if (!chapter) return <NotFoundPage path={`/rules/${id}`} side={side} title={`No rule ${id}`} help="Its number may have changed. The list on the left has every rule." back={["/rules", "All rules"]} />;
  return (
    <Page side={side}>
      <h1 className="s-h1">{chapter.title}</h1>
      {chapter.subs.map((sub, i) => (
        <Rule key={sub.id} of={sub} first={i === 0} />
      ))}
    </Page>
  );
}
