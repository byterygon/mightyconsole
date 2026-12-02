// The places the Docker screens link to, built in one spot so a link's href and the tab it opens
// are the same place (DOC-21 §3.2.1).
import type { TabPlace } from "@/tools/types";

/** A container's overview. */
export const containerPlace = (name: string): TabPlace => ({ kind: "docker.container", params: { id: name, view: "overview" }, title: name });

/** A Compose project's merged logs. */
export const projectPlace = (project: string): TabPlace => ({ kind: "docker.project", params: { project, view: "logs" }, title: project });
