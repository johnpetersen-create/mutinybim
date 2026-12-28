/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import type { Socket } from "node:net";
import { Writable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { presenceSender } from "../src/presence-sender";

const pose = (x: number) => JSON.stringify({
  type: "presence", connectionId: "a", presence: {
    actor: { id: "a", kind: "human", name: "Zoë" },
    activity: { kind: "idle", walk: { x, y: 0, z: 1, yaw: 0, pitch: 0, eyeHeight: 1.65,
      action: { id: "entry", kind: "door", value: x % 2, seq: x } } },
  },
});

async function loopback(run: (socket: WebSocket, stream: Socket) => Promise<void>, compress = false) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0,
    perMessageDeflate: compress && { threshold: 1024, serverNoContextTakeover: true } });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing loopback port.");
  const connected = new Promise<{ socket: WebSocket; stream: Socket }>(resolve => {
    server.once("connection", (socket, req) => resolve({ socket, stream: req.socket }));
  });
  const client = new WebSocket("ws://127.0.0.1:" + address.port);
  const seen: string[] = [];
  client.on("message", (data, binary) => seen.push(binary ? "binary" : data.toString()));
  try {
    await once(client, "open");
    const { socket, stream } = await connected;
    const closed = once(client, "close");
    await run(socket, stream);
    socket.close(1000);
    expect((await closed)[0]).toBe(1000);
    expect(stream.writableCorked).toBe(0);
    return seen;
  } finally {
    client.terminate();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test("one socket writev carries a burst of unmodified, individually sent text frames", async () => {
  const frames = Array.from({ length: 32 }, (_, i) => pose(i));
  const seen = await loopback(async (socket, stream) => {
    // Observe Node's Writable implementation on the actual TCP socket.
    const writes = jest.spyOn(stream, "_writev");
    for (const frame of frames) socket.send(frame);
    expect(writes).toHaveBeenCalledTimes(frames.length);
    writes.mockClear();
    const sends = jest.spyOn(socket, "send");
    const send = presenceSender(socket, stream);
    for (const frame of frames) send(frame);
    expect(sends).toHaveBeenCalledTimes(frames.length);
    expect(socket.bufferedAmount).toBeGreaterThan(0);
    await nextTurn();
    expect(writes).toHaveBeenCalledTimes(1);
    expect(stream.writableCorked).toBe(0);
  });
  expect(seen).toEqual([...frames, ...frames]);
});

test("edits flush earlier actions and closing before the next turn preserves the last pose", async () => {
  const edit = JSON.stringify({ type: "changeset", data: "a".repeat(8192) });
  const seen = await loopback(async (socket, stream) => {
    const send = presenceSender(socket, stream);
    send(pose(0));
    send(pose(1));
    send(edit);
    expect(stream.writableCorked).toBe(0);
    send(pose(2));
    await new Promise<void>(resolve => socket.ping(() => resolve()));
    send(pose(3));
    expect(stream.writableCorked).toBe(1);
  }, true);
  expect(seen).toEqual([pose(0), pose(1), edit, pose(2), pose(3)]);
});

test("a long burst flushes at both limits, including multibyte text", async () => {
  const idle = '{"type":"presence","presence":{"activity":{"kind":"idle"}}}';
  const large = JSON.stringify({ type: "presence", text: "水".repeat(1500) });
  const seen = await loopback(async (socket, stream) => {
    const send = presenceSender(socket, stream);
    for (let i = 0; i < 64; i++) send(idle);
    expect(stream.writableCorked).toBe(0);
    for (let i = 0; i < 40; i++) {
      send(large);
      expect(socket.bufferedAmount).toBeLessThanOrEqual(16 * 1024);
    }
  });
  expect(seen).toEqual([...Array<string>(64).fill(idle), ...Array<string>(40).fill(large)]);
});

test("backpressure and an existing cork are respected, and a send failure releases our cork", async () => {
  const pending: (() => void)[] = [];
  const stream = new Writable({ highWaterMark: 1024, write(_chunk, _encoding, done) { pending.push(done); } });
  const socket = {
    readyState: 1, OPEN: 1, get bufferedAmount() { return stream.writableLength; },
    send(data: string) { stream.write(data); },
  };
  const send = presenceSender(socket, stream);
  stream.write("x".repeat(1024));
  expect(stream.writableNeedDrain).toBe(true);
  send(pose(0));
  expect(stream.writableCorked).toBe(0);
  while (pending.length) pending.shift()!();
  stream.cork();
  send(pose(1));
  await nextTurn();
  expect(stream.writableCorked).toBe(1);
  stream.uncork();
  pending.shift()!();
  send(pose(2));
  expect(stream.writableCorked).toBe(1);
  socket.send = () => { throw Error("write failed"); };
  expect(() => send(pose(3))).toThrow("write failed");
  expect(stream.writableCorked).toBe(0);
  pending.shift()!();
  expect(socket.bufferedAmount).toBe(0);
  stream.end();
});
