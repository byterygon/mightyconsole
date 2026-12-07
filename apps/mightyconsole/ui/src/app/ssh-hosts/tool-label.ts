// What uses an SSH host: a profile of a tool, or another thing reached from it (DOC-29).
import type { TFunction } from "i18next";

export const isProfile = (tool: string): boolean => tool !== "sshHost" && tool !== "proxy";

/** "Docker", "SSH host", "Proxy", or the tool's id. */
export function toolLabel(t: TFunction<"sshHosts">, tool: string): string {
  if (tool === "sshHost") return t(($) => $.kind.sshHost);
  if (tool === "proxy") return t(($) => $.kind.proxy);
  return tool === "docker" ? "Docker" : tool;
}
