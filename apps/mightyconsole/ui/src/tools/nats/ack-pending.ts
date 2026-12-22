// Max ack pending has three states: a number, no limit (NATS -1) and the server's default (absent).
import { parseCount } from "./stream-form";

/** A draft's text for no limit; "" is the server's default. */
export const NO_LIMIT = "unlimited";

export const ackPendingText = (n: number | undefined) => (n === undefined ? "" : n === -1 ? NO_LIMIT : String(n));

/** The draft's text as the request has it; absent: the server's default. */
export function ackPendingOf(text: string): number | undefined {
  if (text === NO_LIMIT) return -1;
  const n = parseCount(text);
  return n === null || Number.isNaN(n) ? undefined : n;
}

/** Not the default, not no limit and not a number above 0. */
export function wrongAckPending(text: string): boolean {
  const n = text === NO_LIMIT ? null : parseCount(text);
  return n !== null && (Number.isNaN(n) || n <= 0);
}
