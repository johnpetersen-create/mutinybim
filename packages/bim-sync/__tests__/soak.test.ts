/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";
import { DEFAULT_SETTINGS, type CommandRequest, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, StaleLeaseError, SyncClient } from "../src";
import { hubReady } from "../scripts/soak-link";
import { checkOutcomeRevisions, countWrongAuthors, observePresence, PresenceLedger, schedule, timeline, validateLoad } from "../scripts/soak-workload";

test("committed receipts must match the hub log even when authors commit out of tick order", () => {
  const log = ["c-00000000", "c-00000002", "c-00000001"];
  const receipts = [
    { key: "c-00000000", revision: 1 },
    { key: "c-00000001", revision: 3 },
    { key: "c-00000002", revision: 2 },
  ];
  expect(checkOutcomeRevisions(log, receipts)).toEqual({ checked: 3, mismatches: 0, ok: true });
  // Same keys, counts and hub log, but one receipt claims another command's revision.
  receipts[1]!.revision = 2;
  expect(checkOutcomeRevisions(log, receipts)).toEqual({ checked: 3, mismatches: 1, ok: false });
});

test("intended-send latency exposes a two-second hub freeze across real WebSockets", async () => {
  const out = await mkdtemp(join(tmpdir(), "sync-soak-"));
  try {
    await promisify(execFile)(process.execPath, [
      "--import", "tsx", "packages/bim-sync/scripts/soak.ts",
      "--peers", "4", "--minutes", "0.2", "--seed", "1", "--freeze-ms", "2000", "--out", out,
    ], { cwd: resolve(__dirname, "../../.."), timeout: 105000 });
    const result = JSON.parse(await readFile(join(out, "soak.json"), "utf8"));
    const clean = { drops: 0, duplicates: 0, orderingViolations: 0, unexpected: 0 };
    // Twenty full ticks and four with half the peers absent.
    expect(result).toMatchObject({
      ok: true, converged: true, ticks: 24, hub: { revision: 24 }, machine: { peersPerProcess: [2, 2] },
      latencyMs: { command: { ...clean, n: 88 }, outcome: { ...clean, n: 24 }, presence: { ...clean, n: 248 } },
      outcomeRevisions: { checked: 24, mismatches: 0, ok: true },
      storm: { n: 2, missing: 0, duplicates: 0, mismatches: 0, recovered: 8 },
    });
    expect(result.slowConsumer.pauses).toBeGreaterThan(0);
    for (const timing of Object.values(result.latencyMs) as { p99: number; max: number }[]) {
      expect(timing.p99).toBeGreaterThan(1700);
      expect(timing.max).toBeGreaterThan(1800);
    }
    expect([...result.hub.keysByRevision].sort()).toEqual(Array.from({ length: 24 }, (_, i) => "c-" + String(i).padStart(8, "0")));
    expect(result.hub.memory.length).toBeGreaterThanOrEqual(2);
    const summary = await readFile(join(out, "soak.md"), "utf8");
    expect(summary).toContain("| presence | 248 |");
    expect(summary).toContain("Outcome revisions checked: 24. Mismatches: 0.");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 120000);

test("a paused write cannot commit once the store grants a newer lease generation", async () => {
  let pause!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { pause = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  class GatedStore extends InMemoryCommitStore {
    override async transact(...args: Parameters<InMemoryCommitStore["transact"]>) {
      if (args[0] === 1) { pause(); await released; }
      return super.transact(...args);
    }
  }
  const store = new GatedStore({ modelId: "lease", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const first = await Sequencer.start(store);
  const request: CommandRequest = {
    idempotencyKey: "key-delayed-0001", baseRevision: 0, actor: { id: "review", kind: "human", name: "Review" },
    command: { type: "create_level", levelId: "l1", name: "Lease", elevationMm: 0 },
  };
  const delayed = first.submit(request);
  await entered;
  const second = await Sequencer.start(store);
  // An old writer cannot even claim a receipt for a commit made by the new owner.
  expect((await second.submit(request)).status).toBe("committed");
  resume();
  await expect(delayed).rejects.toBeInstanceOf(StaleLeaseError);
  expect((await second.submit(request)).status).toBe("committed");
  expect((await store.changesSince(0)).map(c => c.idempotencyKey)).toEqual([request.idempotencyKey]);
});

test("one duplicate receipt cannot stand in for another command's missing receipt", () => {
  const receipt = { key: "a", revision: 1 };
  expect(checkOutcomeRevisions(["a", "b"], [receipt, receipt])).toEqual({ checked: 2, mismatches: 1, ok: false });
});

test("a commit credited to another peer is counted", () => {
  const commands = [{ key: "a", author: 3 }, { key: "b", author: 4 }];
  expect(countWrongAuthors(commands, ["b", "a"], ["peer-4", "peer-3"])).toBe(0);
  expect(countWrongAuthors(commands, ["b", "a"], ["peer-3", "peer-3"])).toBe(1);
});

test("a rejected, misattributed or damaged position cannot satisfy a scheduled delivery", () => {
  const record = jest.fn(), unexpected = jest.fn();
  const client = new SyncClient({ send: jest.fn(), close: jest.fn() }, { id: "peer-0", kind: "human", name: "peer-0" },
    { onPresence: observePresence(3, record, unexpected) });
  const walk = { x: 1, y: 0, z: -2, yaw: 0, pitch: 0, eyeHeight: 1.65 };
  const receive = (pose: unknown, id = "peer-1", connectionId: string | null = "c1") => client.receive(JSON.stringify({
    type: "presence", connectionId, presence: { actor: { id, kind: "human", name: id }, activity: { kind: "idle", walk: pose } },
  }));
  try {
    receive({ ...walk, eyeHeight: undefined });
    receive(walk, "peer-1", null);
    expect(unexpected).not.toHaveBeenCalled();
    receive(walk, "peer-2");
    receive({ ...walk, y: 1 });
    receive({ ...walk, yaw: 1 });
    receive({ ...walk, pitch: 1 });
    receive({ ...walk, eyeHeight: 1.5 });
    expect(unexpected).toHaveBeenCalledTimes(5);
    expect(record).not.toHaveBeenCalled();
    receive(walk);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith("1/4", 4, "peer-1");
  } finally {
    client.dispose();
  }
});

test("a run without people keeps its limits and its commands", () => {
  const editors = { peers: 50, ticks: 1200, seed: 1, freezeMs: 0 };
  expect(() => validateLoad(editors)).not.toThrow();
  expect(() => validateLoad({ ...editors, ticks: 1201 })).toThrow(/3M/);
  expect(() => validateLoad({ ...editors, peers: 65, ticks: 24 })).toThrow("4–64 peers");
  expect(schedule({ peers: 8, ticks: 600, seed: 1, freezeMs: 0 }).hash)
    .toBe("6ca4fdcc28e2dd0bf62954ec7407eb36762e68b4dff300c5aecc660778fbde7a");
});

test("only mixed runs can select a rate and every planned position counts toward 3M", () => {
  const mixed = { peers: 500, people: 50, ticks: 120, seed: 1, freezeMs: 0 };
  expect(() => validateLoad({ ...mixed, positionHz: 12 })).not.toThrow();
  expect(() => validateLoad({ ...mixed, positionHz: 12, people: 70 })).toThrow(/3M/);
  expect(() => validateLoad({ ...mixed, positionHz: 1 })).not.toThrow();
  for (const positionHz of [0, -1, 2.5, 13, NaN, Infinity])
    expect(() => validateLoad({ ...mixed, positionHz })).toThrow(/position-hz/);
  expect(() => validateLoad({ ...mixed, peers: 8, people: undefined, positionHz: 2 })).toThrow(/people/);
  expect(schedule({ ...mixed, positionHz: 12 }).hash).toBe(schedule(mixed).hash);
});

test("odd rates keep absolute deadlines across a half-second join boundary", () => {
  const profile = { peers: 8, people: 3, ticks: 26, seed: 1, freezeMs: 0, positionHz: 7 };
  const positions = timeline(profile).filter(m => m.kind === "position");
  // At 7 Hz the two-second absence [5.5 s, 7.5 s) skips indices 39 through 52.
  expect(positions.map(m => m.offsetMs)).toEqual(Array.from({ length: 77 }, (_, i) => (i < 39 ? i : i + 14) * 1000 / 7));
  expect(positions.filter(m => m.warmup).map(m => m.index)).toEqual([0, 53]);
  const record = jest.fn(), unexpected = jest.fn();
  const observe = observePresence(3, record, unexpected, 7);
  for (const z of [-29 / 7, -29 / 7 + 1e-10]) observe("c", {
    actor: { id: "peer-1", name: "peer-1", kind: "human" },
    activity: { kind: "idle", walk: { x: 1, y: 0, z, yaw: 0, pitch: 0, eyeHeight: 1.65 } },
  });
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith("1/29", 29, "peer-1");
  expect(unexpected).toHaveBeenCalledTimes(1);
});

test("a first position can only register another walker once on its own connection", () => {
  const ledger = new PresenceLedger(3);
  for (const index of [0, 49]) ledger.warmups.add(index);
  for (const index of [0, 49]) {
    const rejoining = index > 0;
    ledger.record(0, "1/" + index, index, 1, "peer-1", rejoining);
    ledger.record(0, "1/" + index, index, 2, "peer-1", rejoining);
  }
  ledger.record(0, "2/0", 0, 3, "peer-2", true); // stale, even though never seen
  ledger.record(1, "1/49", 49, 4, "peer-1", true); // self
  ledger.record(3, "1/49", 49, 5, "peer-1", true); // agent
  ledger.expect(0, "2/50");
  ledger.record(0, "2/50", 50, 6, "peer-2", true);
  ledger.record(0, "2/49", 49, 7, "peer-2", true); // first position after the next one
  expect(ledger.result()).toEqual({ latency: [6], duplicates: 2, unexpected: 3, orderingViolations: 1, drops: 0 });
});

test("mixed agents take turns in bursts and nobody edits while everyone is away", () => {
  const profile = { peers: 23, people: 3, ticks: 40, seed: 5, freezeMs: 0 };
  expect(() => validateLoad(profile)).not.toThrow();
  const { rows, commands } = schedule(profile);
  // One level, then a burst of eight every second except in the two seconds away.
  expect(rows.map(row => row.edits.length)).toEqual(Array.from({ length: 40 }, (_, i) =>
    i === 0 ? 1 : i % 2 || (i >= 18 && i < 22) ? 0 : 8));
  expect(rows.filter(row => !row.active.length)).toHaveLength(4);
  for (const { edits } of rows) expect(new Set(edits.map(edit => edit.author)).size).toBe(edits.length);
  expect(new Set(commands.map(command => command.author))).toEqual(new Set(Array.from({ length: 20 }, (_, i) => i + 3)));
  for (const people of [1, 23, 2.5, NaN]) expect(() => validateLoad({ ...profile, people })).toThrow();
  expect(() => validateLoad({ ...profile, peers: 400, people: 399 })).toThrow(/3M/);
});

const run = promisify(execFile);
const soak = (...args: string[]) => run(process.execPath, ["--import", "tsx", "packages/bim-sync/scripts/soak.ts", ...args],
  { cwd: resolve(__dirname, "../../.."), timeout: 105000 });

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise(closed => server.close(closed));
  return port;
}

async function startHub(...args: string[]) {
  const port = String(await freePort());
  const hub = soak("--hub-only", port, ...args);
  await once(hub.child.stdout!, "data");
  return { port, hub };
}

test("walkers and agents driven from another process get every position, edit and receipt", async () => {
  const out = await mkdtemp(join(tmpdir(), "sync-mixed-"));
  const mixed = ["--peers", "8", "--people", "3", "--minutes", "0.2"];
  const { port, hub } = await startHub(...mixed);
  try {
    await Promise.all([hub, soak("--driver-only", port, ...mixed, "--out", out)]);
    // One level and nine bursts of five edits, each to eight peers. Three walkers each hear
    // two others for 18 ticks: 24, less four away and the first after each join.
    expect(JSON.parse(await readFile(join(out, "soak.json"), "utf8"))).toMatchObject({
      ok: true, converged: true, separateHub: true, hub: { revision: 46 },
      mix: { walkers: 3, agents: 5, agentsWithCommits: 5, wrongAuthor: 0 },
      latencyMs: { command: { n: 368 }, outcome: { n: 46 }, presence: { n: 108 } },
      walk: { positionHz: 2, positionAgeMs: { n: 108 }, sendLagMs: { n: 60 } },
      outcomeRevisions: { checked: 46, mismatches: 0, ok: true },
      storm: { n: 8, missing: 0, duplicates: 0, mismatches: 0 },
    });
  } finally {
    hub.child.kill();
    await rm(out, { recursive: true, force: true });
  }
}, 120000);

test("12 Hz counts first positions on the wire and checks every later position", async () => {
  const out = await mkdtemp(join(tmpdir(), "sync-walk-"));
  try {
    await soak("--peers", "8", "--people", "3", "--minutes", "0.2", "--position-hz", "12", "--out", out);
    const result = JSON.parse(await readFile(join(out, "soak.json"), "utf8"));
    expect(result).toMatchObject({
      ok: true, converged: true, hub: { revision: 46 }, storm: { n: 8 },
      latencyMs: { command: { n: 368 }, outcome: { n: 46 }, presence: { n: 708, expected: 708, drops: 0 } },
      walk: { positionHz: 12, positionAgeMs: { n: 708 }, sendLagMs: { n: 360 }, lateSends: expect.any(Number) },
    });
    expect(result.latencyMs.presence).toMatchObject(result.walk.positionAgeMs);
    const clients: { peer: number; messages: number; bytes: number }[] = result.walk.clients;
    expect(clients.map(c => c.peer)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // At each join the three walkers reach zero, one, then two prior walkers.
    expect(clients.reduce((sum, c) => sum + c.messages, 0)).toBe(708 + 2 * 3);
    for (const c of clients.slice(0, 3)) expect(c.bytes).toBeGreaterThan(c.messages);
    for (const c of clients.slice(3)) expect(c).toMatchObject({ messages: 0, bytes: 0 });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 120000);

test.each(["hello", "ready", hubReady({ peers: 8, ticks: 24, seed: 2, freezeMs: 0 })])("the driver sends no load after an unrelated reply (%s)", async reply => {
  const opened: (string | undefined)[] = [];
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", (socket, request) => {
    opened.push(request.url);
    socket.on("message", () => socket.send(reply));
  });
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    await expect(soak("--driver-only", String(port), "--minutes", "0.2")).rejects.toThrow("not a soak hub");
    expect(opened).toEqual(["/measure"]);
  } finally {
    server.close();
  }
}, 60000);

test("a hub and driver with different options both stop", async () => {
  const { port, hub } = await startHub("--minutes", "0.2");
  await Promise.all([hub, soak("--driver-only", port, "--minutes", "0.2", "--seed", "2")].map(command =>
    expect(command).rejects.toThrow("same options")));
}, 60000);

test("a split driver cannot choose another position rate", async () => {
  const mixed = ["--people", "3", "--minutes", "0.2"];
  const { port, hub } = await startHub(...mixed);
  await Promise.all([hub, soak("--driver-only", port, ...mixed, "--position-hz", "12")].map(command =>
    expect(command).rejects.toThrow("same options")));
}, 60000);
