// What the Kafka tree shows once a profile connects (DOC-21 §7.2): the brokers `kafka.connect`
// answered with, and the topics, internal ones included (the tree puts them under "Internal").
// Loaded once per connection through the shell's `sidebarData` contract, and again when a screen
// creates or deletes a topic (`reloadTopics`).
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { KafkaConnectOutput, KafkaTopicSummary } from "@/gen/api";
import type { SidebarData } from "../types";

export interface TreeData {
  /** What `kafka.connect` answered: the cluster id, the controller and the brokers. */
  cluster?: KafkaConnectOutput;
  /** The topics in name order, absent until listed. */
  topics?: KafkaTopicSummary[];
  /** Why the topics could not be listed. */
  error?: string;
}

const data = new Map<string, TreeData>();
const clients = new Map<string, MightyClient>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const l of listeners) l();
};

export function treeDataOf(connId: string): TreeData {
  return data.get(connId) ?? {};
}

/** The profile's handle, for the tree that follows a tab (`isInternal`). */
const handles = new Map<string, string>();

/** Keeps what `kafka.connect` answered for the profile (the shell's `connect`). */
export function connected(profileId: string, out: KafkaConnectOutput): void {
  handles.set(profileId, out.connId);
  data.set(out.connId, { ...data.get(out.connId), cluster: out });
  changed();
}

/** Forgets a connection (the shell's `disconnect`). */
export function released(connId: string): void {
  for (const [profileId, handle] of handles) if (handle === connId) handles.delete(profileId);
  data.delete(connId);
  clients.delete(connId);
  changed();
}

/** Whether the profile's tree lists `topic` as internal (under "Internal"). */
export function isInternal(profileId: string, topic: string): boolean {
  const connId = handles.get(profileId);
  return connId !== undefined && (data.get(connId)?.topics?.some((x) => x.name === topic && x.internal) ?? false);
}

async function load(connId: string, client: MightyClient): Promise<void> {
  try {
    const topics = await client.kafka.topics.list({ connId, includeInternal: true });
    const { error: _, ...rest } = data.get(connId) ?? {};
    data.set(connId, { ...rest, topics: [...topics].sort((a, b) => a.name.localeCompare(b.name)) });
  } catch (e) {
    data.set(connId, { ...data.get(connId), error: describeError(e).title });
  }
  changed();
}

export const kafkaTreeData: SidebarData = {
  load({ connId, client }) {
    if (clients.has(connId)) return;
    clients.set(connId, client);
    void load(connId, client);
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
};

/** Lists the topics again (after a create or a delete). */
export function reloadTopics(connId: string, client?: MightyClient): Promise<void> {
  const c = client ?? clients.get(connId);
  if (!c) return Promise.resolve();
  clients.set(connId, c);
  return load(connId, c);
}
