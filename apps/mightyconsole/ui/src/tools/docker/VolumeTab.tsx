// `docker.volume { id }` (mockup docker-guidelines v-one): one volume, by its name. A driver option
// may hold a password under any name (`o`, `device`), so every value is hidden until shown.
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import type { VolumeRow } from "@/gen/api";
import type { TabProps } from "../types";
import { Facts, HiddenValues, Labels } from "./detail";
import { formatBytes } from "./format";
import { When } from "./parts";
import { FactColumns, ProjectFact, ResourcePage, UnusedBadge, Users } from "./ResourcePage";
import { RemoveVolumeDialog } from "./remove-dialogs";
import { volumeRefusal } from "./VolumesTab";

interface VolumeData {
  row: VolumeRow;
  options: { name: string; value: string }[];
}

/** Another volume in the same tab starts afresh. */
export function VolumeTab(props: TabProps) {
  return <VolumePage key={`${props.profile.id}/${String(props.tab.params["id"])}`} {...props} />;
}

function VolumePage(props: TabProps) {
  const { t } = useTranslation("docker");
  const { client, connId, profile } = props;
  const name = String(props.tab.params["id"]);
  const removeGate = useGateFor("docker.volumes.remove", t(($) => $.refusal.removeVolume), profile);
  const facts = t(($) => $.overview.facts);
  return (
    <ResourcePage<VolumeData, VolumeRow>
      page={props}
      kind="volume"
      name={name}
      load={async (id) => {
        const [{ inspect }, { volumes }] = await Promise.all([client.docker.volumes.inspect({ connId: id, name }), client.docker.volumes.list({ connId: id })]);
        const row = volumes.find((v) => v.name === name);
        const options = Object.entries((inspect["Options"] ?? {}) as Record<string, unknown>).map(([key, value]) => ({ name: key, value: String(value) }));
        return { thing: row ? { row, options: options.sort((a, b) => a.name.localeCompare(b.name)) } : null, total: volumes.length };
      }}
      inspect={(id) => client.docker.volumes.inspect({ connId: id, name })}
      removeGate={removeGate}
      RemoveDialog={RemoveVolumeDialog}
      view={({ row, options }, go) => ({
        target: row,
        identity: `${row.name} ${row.createdAt ?? ""}`,
        refusal: volumeRefusal(row),
        badges: row.usedBy.length === 0 ? <UnusedBadge /> : null,
        body: (
          <>
            <div>
              <FactColumns>
                <Facts
                  label={facts}
                  items={[
                    { term: t(($) => $.column.driver), value: row.driver },
                    { term: t(($) => $.resources.scope), value: row.scope },
                  ]}
                />
                <Facts
                  label={facts}
                  items={[
                    { term: t(($) => $.column.size), value: row.size === undefined ? "" : formatBytes(row.size) },
                    { term: t(($) => $.column.created), value: <When ms={Date.parse(row.createdAt ?? "")} /> },
                    { term: t(($) => $.nav.project), value: <ProjectFact project={row.project} go={go} /> },
                  ]}
                />
              </FactColumns>
              <Facts label={t(($) => $.volumes.mountpoint)} items={[{ term: t(($) => $.volumes.mountpoint), value: row.mountpoint, mono: true, copy: t(($) => $.volumes.mountpointCopy) }]} />
            </div>
            <Users list={row.usedBy} empty={t(($) => $.resources.unused)} go={go} />
            {options.length > 0 ? <HiddenValues key={`${connId}/${name}`} title={t(($) => $.volumes.options)} count={t(($) => $.volumes.optionCount, { count: options.length })} values={options} /> : null}
            <Labels labels={row.labels} />
          </>
        ),
      })}
    />
  );
}
