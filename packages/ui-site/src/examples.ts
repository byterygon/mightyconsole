// The real components and their examples, bundled with the page: nothing is loaded later.
import type { ComponentType } from "react";
import * as grid from "@byterygon/data-grid";
import * as gridExamples from "../../data-grid/example/data-grid.example.tsx";
import type { ComponentDoc, ExampleKind } from "./data.ts";

type Module = Record<string, unknown>;
const byName = (files: Record<string, Module>) => new Map(Object.entries(files).map(([path, module]) => [path.split("/").at(-2)!, module]));
const examples = byName(import.meta.glob<Module>("../../ui/src/components/*/*.example.tsx", { eager: true })).set("data-grid", gridExamples);
const components = byName(import.meta.glob<Module>(["../../ui/src/components/*/*.tsx", "!../../ui/src/components/*/*.{example,test}.tsx"], { eager: true })).set("data-grid", grid);

export const exampleOf = (c: ComponentDoc, kind: ExampleKind) => examples.get(c.name)?.[c.examples[kind].id] as ComponentType | undefined;
export const componentOf = (c: ComponentDoc) => components.get(c.name)?.[c.title];
