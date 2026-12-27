// SPDX-License-Identifier: Apache-2.0
// The host runs in a separate process so the latency ledger and N clients
// cannot inflate the hub's RSS. Only lifecycle and measurements use IPC.
import { fork, type ChildProcess } from "node:child_process";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, SyncHub } from "../src";
import { checkOutcomeRevisions, countWrongAuthors, digest, generator, names, now, percentiles, phase, schedule, tickMs, validateLoad, type Profile, type Shard } from "./soak-workload";
import { controlLink, hubReady, message, mismatch, type Sample, type Snapshot } from "./soak-link";

async function serve(split?: { port: number; profile: Profile }) {
  const modelId = "local-soak";
  const initial: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const sequencer = await Sequencer.start(new InMemoryCommitStore(initial));
  const hub = new SyncHub(sequencer);
  const wss = new WebSocketServer({ host: "127.0.0.1", port: split?.port ?? 0 });
  let next = 0, linked = false;
  let found!: (socket: WebSocket) => void;
  const driver = new Promise<WebSocket>(resolve => { found = resolve; });
  wss.on("connection", (socket, request) => {
    if (split && !linked && request.url === "/measure") {
      linked = true;
      socket.on("error", () => socket.terminate());
      return found(socket);
    }
    if (request.url !== "/sync") return socket.terminate();
    const conn = { id: String(++next), send: (data: string) => socket.send(data) };
    hub.join(conn);
    let queue = Promise.resolve();
    socket.on("message", bytes => {
      queue = queue.then(() => hub.handle(conn, bytes.toString()));
    });
    socket.on("close", () => void queue.then(() => hub.leave(conn)));
  });
  await once(wss, "listening");
  const addr = wss.address();
  if (!addr || typeof addr === "string") throw Error("No loopback port");
  let start = 0, peakBufferedBytes = 0;
  const memory: Sample[] = [];
  const buffered = () => Array.from(wss.clients).reduce((sum, socket) => sum + socket.bufferedAmount, 0);
  const sample = () => {
    const { heapUsed, rss } = process.memoryUsage();
    memory.push({ elapsedMs: Math.round(now() - start), heapUsed, rss, bufferedBytes: buffered() });
  };
  let control: WebSocket | undefined;
  let at: number, profile: Profile;
  if (split) {
    console.log("Soak hub listening on 127.0.0.1:" + addr.port);
    control = await driver;
    profile = split.profile;
    if (await message(control, 10000) !== JSON.stringify(profile)) {
      await new Promise(sent => control!.send("mismatch", sent));
      throw Error(mismatch);
    }
    control.send(hubReady(profile));
    if (await message(control, 180000) !== "start") throw Error("Expected the start marker.");
    at = now() + 1000;
  } else {
    process.send!(addr.port);
    [{ at, profile }] = await once(process, "message") as [{ at: number; profile: Profile }];
  }
  start = at;
  const timers: NodeJS.Timeout[] = [];
  const later = (action: () => void, ms: number) => timers.push(setTimeout(action, ms + at - now()));
  later(() => {
    sample();
    timers.push(setInterval(sample, 10000), setInterval(() => {
      peakBufferedBytes = Math.max(peakBufferedBytes, buffered());
    }, 100));
  }, 0);
  const phases = phase(profile.ticks);
  for (const i of [phases.slow, phases.recovery]) later(sample, i * tickMs);
  // Inject the stall in the hub process alone. Start just before a scheduled send.
  if (profile.freezeMs) later(() => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, profile.freezeMs);
  }, Math.floor(profile.ticks / 8) * tickMs - 25);
  if (!control) await once(process, "message");
  else if (await message(control, profile.ticks * tickMs + 90000) !== "end") throw Error("Expected the end marker.");
  for (const timer of timers) clearTimeout(timer);
  sample();
  const head = await sequencer.head();
  const changes = await sequencer.changesSince(0);
  const keysByRevision = changes.map(cs => cs.idempotencyKey);
  const authorsByRevision = changes.map(cs => cs.actor.id);
  const result = { revision: head.revision, digest: digest(head), memory, keysByRevision, authorsByRevision, peakBufferedBytes };
  if (control) {
    control.send(JSON.stringify(result));
    control.close();
    wss.close();
  } else process.send!(result);
}

async function worker() {
  const [{ profile, port, ids }] = await once(process, "message") as [{ profile: Profile; port: number; ids: number[] }];
  const run = await generator(profile, port, ids);
  process.send!("ready");
  const [at] = await once(process, "message");
  process.send!(await run(at));
}

function receive<T>(child: ChildProcess, timeoutMs = 120000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => fail(Error("Child timed out")), timeoutMs);
    function clean() {
      clearTimeout(timeout);
      child.off("message", message);
      child.off("exit", fail);
      child.off("error", fail);
    }
    function message(value: T) { clean(); resolve(value); }
    function fail(reason: unknown) { clean(); reject(Error("Soak child stopped: " + String(reason))); }
    child.once("message", message);
    child.once("exit", fail);
    child.once("error", fail);
  });
}

function report(profile: Profile, shards: Shard[], hub: Snapshot) {
  const { ticks, peers } = profile;
  const plan = schedule(profile);
  const total = plan.commands.length;
  const reconnects = profile.people === undefined ? Math.floor(peers / 2) : peers;
  const keys = new Set(hub.keysByRevision);
  const missing = plan.commands.filter(row => !keys.has(row.key)).length;
  const duplicates = hub.keysByRevision.length - keys.size;
  const differences = hub.keysByRevision.filter((key, i) => plan.commands[i]?.key !== key).length;
  const wrongAuthor = countWrongAuthors(plan.commands, hub.keysByRevision, hub.authorsByRevision);
  const outcomeRevisions = checkOutcomeRevisions(hub.keysByRevision, shards.flatMap(s => s.receipts));
  const clients = shards.flatMap(s => s.peersDone);
  let mismatches = 0, recovered = 0;
  for (const c of clients) {
    c.keys.forEach((key, i) => {
      if (key === null) recovered++;
      else if (key !== hub.keysByRevision[i]) mismatches++;
    });
  }
  const catchUp = shards.flatMap(s => s.catchUp);
  const storm = { samples: catchUp, ...percentiles(catchUp.map(c => c.ms)), recovered, missing, duplicates, mismatches };
  const converged = new Set(clients.map(c => c.id)).size === peers && hub.revision === total &&
    hub.keysByRevision.length === total && shards.every(s => s.hash === plan.hash) &&
    clients.every(c => c.live && c.pending === 0 && c.revision === total && c.keys.length === total && c.digest === hub.digest);
  function merge(kind: typeof names[number]) {
    const rows = shards.map(s => s[kind]);
    const sum = (key: "drops" | "duplicates" | "orderingViolations" | "unexpected") => rows.reduce((n, r) => n + r[key], 0);
    // Raw samples cross IPC after the last tick. Never average shard quantiles.
    const latency = rows.flatMap(r => r.latency);
    return { ...percentiles(latency), expected: latency.length + sum("drops"), drops: sum("drops"), duplicates: sum("duplicates"),
      orderingViolations: sum("orderingViolations"), unexpected: sum("unexpected") };
  }
  const latencyMs = { command: merge("command"), outcome: merge("outcome"), presence: merge("presence") };
  const eventLoopLagMs = percentiles(shards.flatMap(s => s.lag));
  const schedulingLagMs = percentiles(shards.flatMap(s => s.scheduleLag));
  const flagged = shards.some(s => (percentiles(s.lag).p99 ?? Infinity) > 50 || (percentiles(s.scheduleLag).max ?? Infinity) > 250);
  const period = (key: keyof Shard["otherPeers"]) => percentiles(shards.flatMap(s => s.otherPeers[key]));
  const slowConsumer = {
    peer: 0, pauseMs: 500, pauses: shards.reduce((n, s) => n + s.pauses, 0),
    otherPeerCommandMs: { baseline: period("baseline"), slow: period("slow"), recovery: period("recovery") },
    rssDeltaBytes: hub.memory.at(-1)!.rss - hub.memory[0]!.rss,
    heapDeltaBytes: hub.memory.at(-1)!.heapUsed - hub.memory[0]!.heapUsed,
    limitation: "Finite observations only. Inspect hub.memory and buffered bytes. Unbounded growth cannot be inferred from a finite peak.",
  };
  const ok = converged && !wrongAuthor && outcomeRevisions.ok && slowConsumer.pauses > 0 && !missing && !duplicates && !mismatches &&
    new Set(catchUp.map(c => c.peer)).size === reconnects && catchUp.length === reconnects &&
    names.every(k => {
      const m = latencyMs[k];
      return !(m.drops || m.duplicates || m.orderingViolations || m.unexpected);
    });
  return {
    ok, ...profile, elapsedMs: Math.round(Math.max(...shards.map(s => s.elapsedMs))), commandStreamSha256: plan.hash,
    machine: { cpu: cpus()[0]?.model, ramBytes: totalmem(), platform: platform(), release: release(), arch: arch(), node: process.version,
      peersPerProcess: shards.map(s => s.ids.length) },
    mix: { tickMs, ...(profile.people === undefined ? { editsPerTick: 1, presencePerActivePeer: 1 }
      : { walkers: profile.people, agents: peers - profile.people, agentsWithCommits: new Set(hub.authorsByRevision).size }),
      wrongAuthor, ...phase(ticks) },
    latencyMs, outcomeRevisions, scheduleDifferences: differences, schedulingLagMs, eventLoopLagMs, flagged,
    generators: shards.map(s => ({ ids: s.ids, lagMs: percentiles(s.lag), scheduleMs: percentiles(s.scheduleLag) })),
    slowConsumer, storm, converged, hub,
  };
}

async function main() {
  const { values } = parseArgs({ options: { peers: { type: "string", default: "8" }, minutes: { type: "string", default: "5" },
    seed: { type: "string", default: "1" }, out: { type: "string", default: "tmp/soak" },
    "freeze-ms": { type: "string", default: "0" }, people: { type: "string" },
    "hub-only": { type: "string" }, "driver-only": { type: "string" } } });
  const peers = Number(values.peers), ticks = Math.round(Number(values.minutes) * 120), seed = Number(values.seed);
  const freezeMs = Number(values["freeze-ms"]);
  const people = values.people === undefined ? undefined : Number(values.people);
  const profile = { peers, ticks, seed, freezeMs, people };
  validateLoad(profile);
  const spawn = (role: string) => fork(process.argv[1]!, [role], { serialization: "advanced" });
  const hubOnly = values["hub-only"], driverOnly = values["driver-only"];
  const splitPort = Number(hubOnly ?? driverOnly ?? 1024);
  if (!Number.isInteger(splitPort) || splitPort < 1024 || splitPort > 65535 || (hubOnly !== undefined && driverOnly !== undefined))
    throw Error("Use either --hub-only or --driver-only, with a port from 1024 to 65535.");
  if (freezeMs && (hubOnly ?? driverOnly) !== undefined) throw Error("--freeze-ms needs the hub and driver in one command.");
  if (hubOnly !== undefined) return serve({ port: splitPort, profile });
  // There is no address option. Nothing connects to /sync until a soak hub answers here.
  const link = driverOnly === undefined ? undefined : await controlLink(splitPort, profile);
  const host = link ? undefined : spawn("--host");
  const workers: ChildProcess[] = [];
  try {
    const port = host ? await receive<number>(host) : splitPort;
    const count = Math.min(8, Math.max(2, Math.ceil(peers / 8)));
    await Promise.all(Array.from({ length: count }, async (_, i) => {
      const child = spawn("--generator");
      workers.push(child);
      const ready = receive<string>(child);
      child.send({ profile, port, ids: Array.from({ length: peers }, (_, id) => id).filter(id => id % count === i) });
      if (await ready !== "ready") throw Error("Generator not ready");
    }));
    const at = now() + 1000;
    if (link) link.start();
    else host!.send({ profile, at });
    const shards = await Promise.all(workers.map(child => {
      const result = receive<Shard>(child, ticks * tickMs + 60000);
      child.send(at);
      return result;
    }));
    const head = link ? link.finish() : receive<Snapshot>(host!);
    host?.send("end");
    const r = { ...report(profile, shards, await head), separateHub: Boolean(link) };
    const md = ["| Message | n | p50 ms | p95 ms | p99 ms | max ms | order | dup | drop | unexpected |",
      "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
      ...names.map(kind => {
        const m = r.latencyMs[kind];
        return "| " + [kind,m.n,m.p50,m.p95,m.p99,m.max,m.orderingViolations,m.duplicates,m.drops,m.unexpected].join(" | ") + " |";
      }),
      "", `${peers} peers, ${r.elapsedMs} ms, seed ${seed}, revision ${r.hub.revision}, converged ${r.converged}.`,
      ...(people === undefined ? [] : [`${people} walkers and ${peers - people} agents. ${new Set(r.hub.authorsByRevision).size} agents committed edits.`]),
      ...(link ? ["The hub ran in its own process. Machine details describe the driver."] : []),
      `Outcome revisions checked: ${r.outcomeRevisions.checked}. Mismatches: ${r.outcomeRevisions.mismatches}.`,
      `Generator lag p99 ${r.eventLoopLagMs.p99} ms. ${r.flagged ? "HIGH GENERATOR LAG." : "Within lag thresholds."}`,
      `Rejoins p50/p95 ${r.storm.p50}/${r.storm.p95} ms. Peak sampled hub RSS ${(Math.max(...r.hub.memory.map(m => m.rss))/1048576).toFixed(1)} MiB.`,
      `Other peers' command p95 before/during/after slow reads (ms) ${Object.values(r.slowConsumer.otherPeerCommandMs).map(x => x.p95).join(" / ")}.`, ""].join("\n");
    await mkdir(values.out, { recursive: true });
    await writeFile(join(values.out, "soak.json"), JSON.stringify(r, null, 2) + "\n");
    await writeFile(join(values.out, "soak.md"), md);
    console.log(md);
    if (!r.ok) process.exitCode = 1;
  } finally {
    link?.close();
    host?.kill();
    for (const child of workers) child.kill();
  }
}
if (process.send) process.on("disconnect", () => process.exit(0));
const role = process.send && process.argv[2];
(role === "--host" ? serve() : role === "--generator" ? worker() : main()).catch(err => {
  console.error(err);
  process.exitCode = 1;
  if (process.send) process.disconnect();
  // A separate hub still has its port open.
  else process.exit();
});
