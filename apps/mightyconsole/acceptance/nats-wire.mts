// A NATS client small enough to read, for the walks that need a consumer to hold or give up on
// messages while the UI watches (TSK-193): the text protocol over TCP, requests, pull requests
// whose messages are never acked, and a count of what is seen on a subject. Lab only: no TLS,
// no reconnect.
import { connect } from "node:net";

export interface NatsWire {
  /** One request; the reply as JSON. A JetStream API error throws. */
  request(subject: string, body?: unknown): Promise<Record<string, unknown>>;
  /** Asks a pull consumer for `batch` messages and never acks them. */
  pull(stream: string, consumer: string, batch: number): void;
  /** Counts the messages seen on `subject` from now on (the account's own API requests too). */
  count(subject: string): () => number;
  close(): void;
}

export async function natsWire(creds: { url: string; user: string; password: string }): Promise<NatsWire> {
  const url = new URL(creds.url);
  const socket = connect(Number(url.port), url.hostname);
  const inbox = `_INBOX.mcwalk${Date.now().toString(36)}`;
  const replies = new Map<string, (payload: string) => void>();
  const counts = new Map<string, number>();
  let buffer = Buffer.alloc(0);
  let sid = 1;
  let next = 0;
  let ready: (() => void) | undefined;
  let failed: ((e: Error) => void) | undefined;
  const send = (line: string, payload?: string) => socket.write(payload === undefined ? `${line}\r\n` : `${line} ${Buffer.byteLength(payload)}\r\n${payload}\r\n`);
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf("\r\n");
      if (end < 0) return;
      const words = buffer.subarray(0, end).toString().split(" ");
      const op = words[0];
      if (op === "MSG" || op === "HMSG") {
        const size = Number(words.at(-1));
        if (buffer.length < end + 2 + size + 2) return;
        const header = op === "HMSG" ? Number(words.at(-2)) : 0;
        const payload = buffer.subarray(end + 2 + header, end + 2 + size).toString();
        buffer = buffer.subarray(end + 2 + size + 2);
        const [, subject, from] = words as [string, string, string];
        if (from === "1") replies.get(subject)?.(payload);
        else counts.set(from, (counts.get(from) ?? 0) + 1);
        continue;
      }
      buffer = buffer.subarray(end + 2);
      if (op === "PING") send("PONG");
      else if (op === "PONG") ready?.();
      else if (op === "-ERR") failed?.(new Error(`nats: ${words.slice(1).join(" ")}`));
    }
  });
  await new Promise<void>((resolve, reject) => {
    ready = resolve;
    failed = reject;
    socket.once("error", reject);
    // A server still starting behind Docker's port: accepted, then closed.
    socket.once("close", () => reject(new Error("nats: closed before it answered")));
    send(`CONNECT ${JSON.stringify({ verbose: false, pedantic: false, headers: true, user: creds.user, pass: creds.password })}`);
    send(`SUB ${inbox}.* 1`);
    send("PING");
  });
  return {
    request(subject, body) {
      const reply = `${inbox}.${String((next += 1))}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`nats: no reply from ${subject}`)), 5_000);
        replies.set(reply, (payload) => {
          clearTimeout(timer);
          replies.delete(reply);
          const out = JSON.parse(payload) as Record<string, unknown>;
          if (out.error) reject(new Error(`nats: ${subject}: ${JSON.stringify(out.error)}`));
          else resolve(out);
        });
        send(`PUB ${subject} ${reply}`, body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
      });
    },
    pull(stream, consumer, batch) {
      send(`PUB $JS.API.CONSUMER.MSG.NEXT.${stream}.${consumer} ${inbox}.pull`, JSON.stringify({ batch, expires: 1e9 }));
    },
    count(subject) {
      const id = String((sid += 1));
      send(`SUB ${subject} ${id}`);
      return () => counts.get(id) ?? 0;
    },
    close: () => socket.destroy(),
  };
}
