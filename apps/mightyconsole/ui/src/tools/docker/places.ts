// The places the Docker screens link to, built in one spot so a link's href and the tab it opens
// are the same place (DOC-21 §3.2.1).
import type { TabPlace } from "@/tools/types";
import { imageTitle } from "./format";

/** A container's overview. */
export const containerPlace = (name: string): TabPlace => ({ kind: "docker.container", params: { id: name, view: "overview" }, title: name });

/** A Compose project's merged logs. */
export const projectPlace = (project: string): TabPlace => ({ kind: "docker.project", params: { project, view: "logs" }, title: project });

/** An image's page: `id` is a tag (`postgres:17.2`), which the page follows, or a whole image ID. */
export const imagePlace = (id: string, title = imageTitle(id)): TabPlace => ({ kind: "docker.image", params: { id }, title });

/** A volume's page. */
export const volumePlace = (name: string): TabPlace => ({ kind: "docker.volume", params: { id: name }, title: name });

/** A network's page: `id` is its name, or its ID when another network of the host has the same name. */
export const networkPlace = (name: string, id = name): TabPlace => ({ kind: "docker.network", params: { id }, title: name });
