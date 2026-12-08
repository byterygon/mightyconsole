// What uses an SSH host: a profile of a tool, or another thing reached from it (DOC-29).
import type { TFunction } from "i18next";
import { TOOLS, toolById } from "@/tools/registry";

export const isProfile = (tool: string): boolean => tool !== "sshHost" && tool !== "proxy";

/** "SSH host", "Proxy", the tool's registry label (brands, not translated), or the id of a tool this build does not know. */
export function toolLabel(t: TFunction<"sshHosts">, tool: string): string {
  if (tool === "sshHost") return t(($) => $.kind.sshHost);
  if (tool === "proxy") return t(($) => $.kind.proxy);
  return toolById(TOOLS, tool)?.label ?? tool;
}
