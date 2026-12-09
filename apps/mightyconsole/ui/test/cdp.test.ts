// @vitest-environment node
// TSK-248: a CDP endpoint that never answers makes send() reject, and a closing socket rejects
// the calls still waiting, so a stuck page fails a check instead of hanging it.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { afterEach, expect, test } from "vitest";
import { Cdp } from "../scripts/cdp.ts";

const open: { server: Server; sockets: Socket[] }[] = [];
afterEach(() => {
  for (const { server, sockets } of open.splice(0)) {
    for (const s of sockets) s.destroy();
    server.close();
  }
});

/** A WebSocket endpoint that completes the handshake and then says nothing. */
async function silentEndpoint(): Promise<{ url: string; sockets: Socket[] }> {
  const sockets: Socket[] = [];
  const server = createServer();
  server.on("upgrade", (req, socket: Socket) => {
    sockets.push(socket);
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push({ server, sockets });
  return { url: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, sockets };
}

test("a call the page never answers rejects with the method's name within the limit", async () => {
  const cdp = await Cdp.connect((await silentEndpoint()).url);
  const start = Date.now();
  await expect(cdp.send("Page.captureScreenshot", {}, undefined, 200)).rejects.toThrow("CDP Page.captureScreenshot did not answer in 0.2 s");
  expect(Date.now() - start).toBeLessThan(2_000);
  cdp.close();
});

test("a socket that closes rejects every call still waiting", async () => {
  const { url, sockets } = await silentEndpoint();
  const cdp = await Cdp.connect(url);
  const waiting = cdp.send("Runtime.evaluate", {}, undefined, 30_000);
  const rejected = expect(waiting).rejects.toThrow("CDP socket closed");
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const s of sockets) s.destroy();
  await rejected;
});
