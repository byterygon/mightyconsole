// The blocks with their components: what the Theme Studio's preview and the component site render.
// `<block.component {...block.preview} contained long={…} />` fills its container.
import type { ComponentType } from "react";
import { BlockDelete } from "@/blocks/block-delete";
import { BlockDetail } from "@/blocks/block-detail";
import { BlockForm, sampleNewService } from "@/blocks/block-form";
import { BlockLogs } from "@/blocks/block-logs";
import { BlockSettings } from "@/blocks/block-settings";
import type { BlockProps } from "@/blocks/block-shell";
import { BlockSql } from "@/blocks/block-sql";
import { BlockStates } from "@/blocks/block-states";
import { BlockTable } from "@/blocks/block-table";
import { blockList, type BlockId, type BlockInfo } from "@/blocks/blocks";

export type { BlockId, BlockInfo, BlockPlace } from "@/blocks/blocks";
export type { BlockProps } from "@/blocks/block-shell";

export interface Block extends BlockInfo {
  component: ComponentType<BlockProps>;
  /** The props that show the block as designed: the sheet and the dialog start open, with their sample input. */
  preview: Record<string, unknown>;
}

const components: Record<BlockId, ComponentType<BlockProps>> = {
  "block-table": BlockTable,
  "block-detail": BlockDetail,
  "block-sql": BlockSql,
  "block-logs": BlockLogs,
  "block-settings": BlockSettings,
  "block-form": BlockForm,
  "block-delete": BlockDelete,
  "block-states": BlockStates,
};

const previews: Partial<Record<BlockId, Record<string, unknown>>> = {
  "block-form": { defaultOpen: true, defaultValues: sampleNewService, checked: true },
  "block-delete": { defaultOpen: true, typed: true },
};

/** The eight blocks, in the order they are shown. */
export const blocks: readonly Block[] = blockList.map((info) => ({ ...info, component: components[info.id], preview: previews[info.id] ?? {} }));
