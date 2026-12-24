// `docker.image { id }` (mockup docker-guidelines i-one): one image. A page opened by a tag follows
// the tag; one opened by an image ID stays on that image.
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { CopyButton } from "@/app/page";
import { EmptyPart } from "@/app/states";
import type { ImageRow } from "@/gen/api";
import { Image } from "@/lib/icons";
import { Section, SectionRow } from "../nats/parts";
import type { TabProps } from "../types";
import { Facts, Labels } from "./detail";
import { commandLine, formatBytes, imageTitle } from "./format";
import { ImageCopyItems, type ImageLine, imageLines, imageRefusal } from "./ImagesTab";
import { FullText, When } from "./parts";
import { FactColumns, ResourcePage, UnusedBadge, Users } from "./ResourcePage";
import { RemoveImageDialog } from "./remove-dialogs";

/** What the page reads of `docker image inspect`. */
interface ImageInspect {
  Id: string;
  RepoTags?: string[] | null;
  RepoDigests?: string[] | null;
  Created?: string;
  Os?: string;
  Architecture?: string;
  Variant?: string;
  Size?: number;
  RootFS?: { Layers?: string[] | null };
  Config?: {
    Entrypoint?: string[] | null;
    Cmd?: string[] | null;
    WorkingDir?: string;
    User?: string;
    ExposedPorts?: Record<string, unknown> | null;
    Healthcheck?: { Test?: string[] | null } | null;
    Labels?: Record<string, string> | null;
  } | null;
}

interface ImageData {
  row: ImageRow;
  inspect: ImageInspect;
}

async function loadImage(client: MightyClient, connId: string, id: string): Promise<{ thing: ImageData; total: number }> {
  const [out, images] = await Promise.all([client.docker.images.inspect({ connId, id }), client.docker.images.list({ connId })]);
  const inspect = out.inspect as unknown as ImageInspect;
  let row = images.find((i) => i.id === inspect.Id);
  if (!row) {
    // Docker's list leaves out an untagged image that another image is built on.
    const containers = await client.docker.containers.list({ connId, all: true });
    row = {
      id: inspect.Id,
      repoTags: inspect.RepoTags ?? [],
      repoDigests: inspect.RepoDigests ?? [],
      created: Date.parse(inspect.Created ?? "") / 1000,
      size: inspect.Size ?? 0,
      dangling: false,
      labels: inspect.Config?.Labels ?? {},
      usedBy: containers.filter((c) => c.imageId === inspect.Id).map(({ name, state }) => ({ name, state })),
    };
  }
  return { thing: { row, inspect }, total: images.length };
}

/** The image as its page's Remove… and Copy name it: the tag the page follows, else the whole image. */
function lineOf(row: ImageRow, id: string): ImageLine {
  const lines = imageLines([row]);
  return lines.find((l) => l.ref === id) ?? { ...lines[0]!, ref: row.id };
}

/** Another image in the same tab starts afresh. */
export function ImageTab(props: TabProps) {
  return <ImagePage key={`${props.profile.id}/${String(props.tab.params["id"])}`} {...props} />;
}

function ImagePage(props: TabProps) {
  const { t } = useTranslation("docker");
  const { client, profile } = props;
  const id = String(props.tab.params["id"]);
  const removeGate = useGateFor("docker.images.remove", t(($) => $.refusal.removeImage), profile);
  const facts = t(($) => $.overview.facts);
  return (
    <ResourcePage<ImageData, ImageLine>
      page={props}
      kind="image"
      name={imageTitle(id)}
      load={(connId) => loadImage(client, connId, id)}
      inspect={(connId) => client.docker.images.inspect({ connId, id })}
      removeGate={removeGate}
      RemoveDialog={RemoveImageDialog}
      view={({ row, inspect }, go) => {
        const line = lineOf(row, id);
        const full = row.repoTags.length === 0 ? (row.repoDigests[0] ?? row.id) : id;
        const c = inspect.Config ?? {};
        const none = t(($) => $.container.none);
        const command = (parts: string[] | null | undefined) => (parts?.length ? { value: commandLine(parts), mono: true } : { value: none });
        const check = (c.Healthcheck?.Test ?? []).filter((x) => x !== "CMD" && x !== "CMD-SHELL" && x !== "NONE");
        const digests = row.repoDigests.length > 0 ? row.repoDigests : [""];
        return {
          title: { text: imageTitle(full), full },
          target: line,
          identity: row.id,
          refusal: imageRefusal(row),
          badges: row.usedBy.length === 0 ? <UnusedBadge /> : null,
          menu: <ImageCopyItems line={line} />,
          body: (
            <>
              <div>
                <FactColumns>
                  <Facts
                    label={facts}
                    items={[
                      { term: t(($) => $.images.idTitle), value: `${row.id.slice(0, 19)}…`, full: row.id, mono: true, copy: t(($) => $.images.imageId) },
                      { term: t(($) => $.images.platform), value: [inspect.Os, inspect.Architecture, inspect.Variant].filter(Boolean).join("/") },
                      { term: t(($) => $.images.layers), value: String(inspect.RootFS?.Layers?.length ?? "") },
                    ]}
                  />
                  <Facts
                    label={facts}
                    items={[
                      { term: t(($) => $.column.size), value: formatBytes(row.size) },
                      { term: t(($) => $.column.created), value: <When ms={row.created * 1000} /> },
                    ]}
                  />
                </FactColumns>
                {digests.map((d) => (
                  <Facts key={d} label={t(($) => $.images.digest)} items={[{ term: t(($) => $.images.digest), value: imageTitle(d), full: d, mono: true, copy: t(($) => $.images.digestCopy) }]} />
                ))}
              </div>
              <Users list={row.usedBy} empty={t(($) => $.resources.unused)} go={go} />
              <Section title={t(($) => $.images.tags)} note={row.repoTags.length > 0 ? String(row.repoTags.length) : undefined}>
                {row.repoTags.length === 0 ? (
                  <EmptyPart icon={Image} title={t(($) => $.images.noTag)} className="px-[var(--by-border-width-0)]" />
                ) : (
                  <ul className="flex flex-col">
                    {row.repoTags.map((tag) => (
                      <SectionRow key={tag}>
                        <FullText text={tag} className="flex-1 font-mono text-code" />
                        <CopyButton value={tag} what={t(($) => $.images.pullName)} className="shrink-0" />
                      </SectionRow>
                    ))}
                  </ul>
                )}
              </Section>
              <Section title={t(($) => $.images.defaults)}>
                <FactColumns>
                  <Facts
                    label={t(($) => $.overview.process)}
                    items={[
                      { term: t(($) => $.overview.entrypoint), ...command(c.Entrypoint) },
                      { term: t(($) => $.overview.command), ...command(c.Cmd) },
                      { term: t(($) => $.overview.workingDir), value: c.WorkingDir || "/", mono: true },
                    ]}
                  />
                  <Facts
                    label={t(($) => $.overview.connections)}
                    items={[
                      { term: t(($) => $.overview.user), value: c.User ?? "", mono: true },
                      { term: t(($) => $.overview.ports), value: Object.keys(c.ExposedPorts ?? {}).join(", "), mono: true },
                      { term: t(($) => $.overview.healthCheck), ...(check.length > 0 ? { value: check.join(" "), mono: true } : { value: none }) },
                    ]}
                  />
                </FactColumns>
              </Section>
              <Labels labels={row.labels} />
            </>
          ),
        };
      }}
    />
  );
}
