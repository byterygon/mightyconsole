// The smallest example of every component as HTML, for the pictures of the list: see generate.mjs.
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const examples = import.meta.glob<Record<string, ComponentType>>("@ui/components/*/*.example.tsx", { eager: true });

export function picture(name: string, example: string) {
  const Example = Object.entries(examples).find(([path]) => path.split("/").at(-2) === name)?.[1][example];
  if (!Example) throw new Error(`${name}: no example ${example}`);
  // Ids stay different between pictures, which share one page. A picture sits inside a link, and a
  // link inside a link is not HTML.
  return renderToStaticMarkup(<Example />, { identifierPrefix: `${name}-` })
    .replace(/<a(?=[\s>])/g, "<span")
    .replace(/<\/a>/g, "</span>")
    .replace(/ href="[^"]*"/g, "");
}
