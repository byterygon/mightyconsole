// The empty states of the lists (guidelines §4.10, TSK-365): a list its filters emptied names the
// filter and offers Clear filters, which brings the rows back; a list empty for another reason
// keeps its own words and its own action.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { EmptyPart, NoMatch } from "@/app/states";
import { Toast } from "@/components/ui/toast";
import { List } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { ContainersTab } from "@/tools/docker/ContainersTab";
import { ImagesTab } from "@/tools/docker/ImagesTab";
import { profile as dockerProfile } from "@/tools/docker/profile";
import { ListTab } from "@/tools/k8s/ListTab";
import { TopicsTab } from "@/tools/kafka/TopicsTab";
import { StoreTab } from "@/tools/langgraph/store";
import { ThreadsTab } from "@/tools/langgraph/threads";
import type { TabProps } from "@/tools/types";
import { fakeClient, tabProps } from "./support/fake-langgraph";
import { createFakeServices } from "./support/fake-services";
import { axeViolations, blur, byRole, byText, cleanup, click, editorArea, render, type, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

const clear = () => byRole("button", "Clear filters");
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

function props(tool: string, client: unknown, kind: string, params: Record<string, unknown> = {}, connId = "conn-1"): TabProps {
  const profile = { id: "01P", tool, version: 1, name: "lab", createdAt: "x", updatedAt: "x", fields: {}, secrets: {}, extras: {}, ...(tool === "docker" ? dockerProfile.defaults() : {}) } as unknown as ProfileRecord;
  return { tab: { id: "t", tool, profileId: "01P", title: "t", pinned: false, kind, params }, profile, connId, client: client as MightyClient, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab: vi.fn(), go: vi.fn(), navigate: vi.fn() };
}

test("the parts: an icon, a one-line title and the action, with no axe violations; the button is translated", async () => {
  const onClear = vi.fn();
  await useLanguage("vi");
  const { container } = render(
    <>
      <EmptyPart icon={List} title="Nothing here" />
      <NoMatch title="No things match “x”" onClear={onClear} />
    </>,
  );
  expect(container.querySelectorAll("[data-slot=empty-state][data-variant=inline] svg")).toHaveLength(2);
  await click(byRole("button", "Xoá bộ lọc"));
  expect(onClear).toHaveBeenCalledOnce();
  expect(await axeViolations(container)).toEqual([]);
});

describe("Docker", () => {
  async function docker(kind: string) {
    const fake = createFakeServices();
    const profileId = await fake.storeProfile("docker", "lab", { host: "h", username: "u", hostKey: { algorithm: "ssh-ed25519", fingerprintSha256: "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E" } });
    const { connId } = await fake.services.client.docker.connect({ profileId });
    return props("docker", fake.services.client, kind, {}, connId);
  }

  test("containers: the search is named, and Clear filters drops it", async () => {
    render(<ContainersTab {...(await docker("docker.containers"))} />);
    await waitFor(() => byText("shop-web-1") !== null, "the containers");
    await type(input("Filter containers"), " zzz ");
    await waitFor(() => byText("No containers match “zzz”") !== null, "the empty state");
    await click(clear());
    await waitFor(() => byText("shop-web-1") !== null, "the containers again");
    expect(clear()).toBeNull();
  });

  test("images: Clear filters also drops Only unused, and leaves Show dangling", async () => {
    const { container } = render(<ImagesTab {...(await docker("docker.images"))} />);
    const boxes = () => Array.from(container.querySelectorAll("[role=checkbox]")).map((b) => b.getAttribute("aria-checked"));
    await waitFor(() => container.querySelector("tbody tr") !== null, "the images");
    for (const box of container.querySelectorAll("[role=checkbox]")) await click(box);
    expect(boxes()).toEqual(["true", "true"]);
    await type(input("Filter images"), "zzz");
    await waitFor(() => byText("No images match “zzz”") !== null, "the empty state");
    await click(clear());
    await waitFor(() => container.querySelector("tbody tr") !== null, "the images again");
    expect(boxes()).toEqual(["true", "false"]);
  });
});

test("Kubernetes: a label selector is named and cleared; without a filter the words stay", async () => {
  const list = vi.fn(async (i: { gvr: { resource: string }; labelSelector: string | null }) => ({
    columns: [{ name: "Name", type: "string", format: "name", description: "", priority: 0 }],
    rows: i.gvr.resource === "pods" && !i.labelSelector ? [{ name: "web-0", namespace: "shop", uid: "u1", cells: ["web-0"] }] : [],
    resourceVersion: "1",
  }));
  const watch = () => ({ result: new Promise(() => {}), cancel: () => {}, chunks: async function* () { await new Promise(() => {}); } });
  const pods = { group: "", version: "v1", resource: "pods", kind: "Pod", namespaced: true, namespace: "shop" };
  const discovery = async () => ({ groups: [], resources: [] });
  const connect = async () => ({ connId: "conn-ctx", context: "", namespace: "shop", server: "", version: "" });
  const client = { k8s: { connect, discovery, resources: { list, watch } } };
  const view = render(<ListTab {...props("k8s", client, "k8s.list", { ...pods, labelSelector: "app=none" })} />);
  await waitFor(() => byText("No Pod here matches “app=none”") !== null, "the label selector, named");
  await click(clear());
  await waitFor(() => byText("web-0") !== null, "the pods");
  await type(input("Find by name"), "zzz");
  await waitFor(() => byText("Nothing named like “zzz”.") !== null, "the name, named");
  await click(clear());
  await waitFor(() => byText("web-0") !== null, "the pods again");
  view.unmount();
  render(<ListTab {...props("k8s", client, "k8s.list", { ...pods, resource: "jobs", kind: "Job" })} />);
  await waitFor(() => byText("No Job here.") !== null, "none of the kind");
  expect(clear()).toBeNull();
});

test("Kafka topics: a search offers Clear filters, never Create topic; no topics offers Create topic", async () => {
  let topics = [{ name: "orders", internal: false, partitions: 3, replicationFactor: 1 }];
  const client = { kafka: { topics: { list: async () => topics } } };
  const empty = () => document.querySelector<HTMLElement>("[data-slot=empty-state]");
  const view = render(<TopicsTab {...props("kafka", client, "kafka.topics")} />);
  await waitFor(() => byText("orders") !== null, "the topics");
  await type(document.querySelector<HTMLInputElement>("input")!, "zzz");
  await waitFor(() => byText("No topics match “zzz”") !== null, "the empty state");
  expect(byRole("button", "Create topic", empty()!)).toBeNull();
  await click(clear());
  await waitFor(() => byText("orders") !== null, "the topics again");
  view.unmount();
  topics = [];
  render(<TopicsTab {...props("kafka", client, "kafka.topics")} />);
  await waitFor(() => byText("No topics yet.") !== null, "no topics");
  expect(byRole("button", "Create topic", empty()!)).not.toBeNull();
  expect(clear()).toBeNull();
});

describe("LangGraph", () => {
  test("threads: the metadata searched for is named; Clear filters searches without it", async () => {
    const fake = fakeClient();
    fake.state.threads = [];
    render(
      <Toast>
        <ThreadsTab {...tabProps(fake.client, "langgraph.threads", {})} />
      </Toast>,
    );
    await waitFor(() => byText("No threads.") !== null, "no threads");
    expect(clear()).toBeNull();
    await type(editorArea("Metadata (JSON)")!, '{"user": "ana"}');
    await click(byRole("button", "Search"));
    await waitFor(() => byText('No threads match “{"user":"ana"}”') !== null, "the filter, named");
    await click(clear());
    await waitFor(() => byText("No threads.") !== null, "no threads again");
    expect(fake.last("threads.search")).toMatchObject({ metadata: null, status: null });
  });

  test("the Store: the query is named; Clear filters searches without it", async () => {
    const fake = fakeClient();
    const search = vi.fn(async (_i: { query: string | null }) => []);
    (fake.client.langgraph.store as unknown as Record<string, unknown>)["search"] = search;
    render(
      <Toast>
        <StoreTab {...tabProps(fake.client, "langgraph.store", {})} />
      </Toast>,
    );
    await waitFor(() => byText("No items.") !== null, "no items");
    const query = document.querySelector<HTMLInputElement>("form input")!;
    await type(query, "gold");
    await blur(query);
    await click(byRole("button", "Search"));
    await waitFor(() => byText("No items match “gold”") !== null, "the query, named");
    await click(clear());
    await waitFor(() => byText("No items.") !== null, "no items again");
    expect(query.value).toBe("");
    expect(search.mock.lastCall![0].query).toBeNull();
  });
});
