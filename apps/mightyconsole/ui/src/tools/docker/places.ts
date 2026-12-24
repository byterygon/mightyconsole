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

/** A network's page: by its name, or by its ID when another has the same name (`twin`) or the server takes no such name (`name_ref`). */
export const networkPlace = ({ name, id }: { name: string; id: string | undefined }, twin = false): TabPlace => ({ kind: "docker.network", params: { id: id && (twin || !/^[A-Za-z0-9][\w.-]*$/.test(name)) ? id : name }, title: name });
