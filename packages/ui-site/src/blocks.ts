// Blocks by their short name: `block-table` is `#/blocks/table`.
import { type Block, type BlockId, blocks } from "@/blocks";

export { type Block, blocks };
export const shortName = (id: BlockId) => id.replace(/^block-/, "");
export const blockPath = (id: BlockId) => `/blocks/${shortName(id)}`;
export const blockByName = (name: string) => blocks.find((block) => shortName(block.id) === name);
export const blocksUsing = (component: string) => blocks.filter((block) => block.components.includes(component));
