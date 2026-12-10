import type { NatsConsumerInfo, NatsRetention, NatsStreamState } from "@/gen/api";

/** Shares of the messages the stream holds, in percent. */
export interface Position {
  acked: number;
  delivered: number;
  rest: number;
}

/**
 * Where a consumer is in its stream, counted in messages: sequences have gaps after a delete or a
 * purge, so only the server's counts say what is left. Only a consumer that starts at the first
 * message of a limits stream has a share: "not pending" is not "acknowledged" for one that starts
 * later, or on a stream that drops acknowledged messages (Open question 112 (c)). A filtered one
 * needs the messages its filter takes, `filtered` (Open question 136); null without it.
 */
export function positionOf(state: Pick<NatsStreamState, "messages">, c: Pick<NatsConsumerInfo, "config" | "numPending" | "numAckPending">, retention: NatsRetention, filtered?: number | null): Position | null {
  if (c.config.deliver !== "all" || retention !== "limits") return null;
  const total = c.config.filterSubjects.length > 0 ? filtered : state.messages;
  if (total === undefined || total === null) return null;
  if (total === 0) return { acked: 100, delivered: 0, rest: 0 };
  // The consumer and the stream are two reads, so the counts can pass the total for a moment.
  const rest = Math.min(total, c.numPending);
  const delivered = Math.min(total - rest, c.numAckPending);
  const pct = (n: number) => (n / total) * 100;
  return { acked: pct(total - rest - delivered), delivered: pct(delivered), rest: pct(rest) };
}
