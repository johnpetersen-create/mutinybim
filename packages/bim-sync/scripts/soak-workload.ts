// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { canonicalJson, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SyncClient, type ServerMessage, type SyncClientEvents, type Transport } from "../src";
import { PositionClock, WalkLedger, type ScheduledPosition, type SendSample } from "./soak-light";
import { ModelReplay, ScriptedPeer } from "./soak-replay";

export type Profile = { ticks: number; seed: number; peers: number; freezeMs: number; people?: number; positionHz?: number };
export const defaultPositionHz = 2;
export const now = () => Number(process.hrtime.bigint()) / 1e6;
export const digest = (model: ModelState) => createHash("sha256").update(canonicalJson(model)).digest("hex");
export const tickMs = 500;
export const names = ["command", "outcome", "presence"] as const;
export const phase = (ticks: number) => ({
  leave: Math.floor(ticks / 2) - 2, rejoin: Math.floor(ticks / 2) + 2,
  slow: Math.floor(ticks * 2 / 3), recovery: Math.floor(ticks * 5 / 6),
});

export function validateLoad({ peers, ticks, seed, freezeMs, people, positionHz }: Profile) {
  if (positionHz !== undefined && (people === undefined || !Number.isInteger(positionHz) || positionHz < 1 || positionHz > 12))
    throw Error("Use --position-hz with --people and a whole number from 1 to 12.");
  // Every editor hears every other editor. Walkers only hear walkers, so a mixed run can have
  // more peers for the same deliveries: up to 64 in each of eight processes.
  const maxPeers = people === undefined ? 64 : 512;
  const positions = Math.ceil(ticks * tickMs * (positionHz ?? defaultPositionHz) / 1000);
  const deliveries = people === undefined ? ticks * peers ** 2 : positions * people * (people - 1) + ticks * 4 * (peers + 1);
  if (!Number.isInteger(peers) || peers < 4 || peers > maxPeers || !Number.isInteger(ticks) || ticks < 24 || ticks > 3600 ||
      !Number.isInteger(freezeMs) || freezeMs < 0 || freezeMs > 2000 ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || deliveries > 3000000)
    throw Error(`Use 4–${maxPeers} peers, 12 s–30 min, uint32 seed, 0–2000 ms stall and at most 3M planned deliveries.`);
  if (people !== undefined && (!Number.isInteger(people) || people < 2 || people >= peers))
    throw Error("Use at least two people, and fewer people than peers.");
}

type Moment = { offsetMs: number } & (
  | { kind: "tick"; index: number }
  | { kind: "position"; index: number; warmup: boolean }
  | { kind: "leave" | "rejoin" }
);

/** Absolute deadlines keep odd rates and delayed sends on the same clock as the edits. */
export function timeline({ ticks, people, positionHz = defaultPositionHz }: Profile) {
  const { leave, rejoin } = phase(ticks);
  const moments: Moment[] = [
    // The old 250 ms lead for leaving would cut off the last three positions at 12 Hz.
    { kind: "leave", offsetMs: leave * tickMs - (people === undefined ? 250 : 0) },
    { kind: "rejoin", offsetMs: rejoin * tickMs - 250 },
  ];
  for (let i = 0; i < ticks; i++) moments.push({ kind: "tick", index: i, offsetMs: i * tickMs });
  if (people !== undefined) {
    const firstBack = Math.ceil(rejoin * tickMs * positionHz / 1000);
    for (let i = 0; i * 1000 < ticks * tickMs * positionHz; i++) {
      const offsetMs = i * 1000 / positionHz;
      if (offsetMs < leave * tickMs || i >= firstBack)
        moments.push({ kind: "position", index: i, offsetMs, warmup: i === 0 || i === firstBack });
    }
  }
  return moments.sort((a, b) => a.offsetMs - b.offsetMs);
}

export function schedule({ ticks, seed, peers, people }: Profile) {
  const p = phase(ticks);
  const ids = Array.from({ length: peers }, (_, i) => i);
  const created = new Set<number>();
  const hash = createHash("sha256");
  let state = seed;
  const commands: { key: string; author: number; edit: Command; tick: number }[] = [];
  function issue(author: number, tick: number) {
    const i = commands.length;
    const viewId = "v-" + author;
    const edit: Command = i === 0 ? { type: "create_level", levelId: "l1", name: "Soak", elevationMm: 0 }
      : created.has(author) ? { type: "set_view_properties", viewId, props: { scale: 1000 + i } }
      : { type: "create_view", viewId, name: "Plan " + author, viewType: "floor_plan", props: { level: "Soak" } };
    if (i) created.add(author);
    const key = "c-" + String(i).padStart(8, "0");
    hash.update(JSON.stringify([key, author, edit]));
    const record = { key, author, edit, tick };
    commands.push(record);
    return record;
  }
  const rows = Array.from({ length: ticks }, (_, i) => {
    const away = i >= p.leave && i < p.rejoin;
    if (people !== undefined) {
      const active = away ? [] : ids;
      const agents = peers - people;
      // Each agent edits its own view at most once in a burst.
      const count = away || i % 2 ? 0 : i === 0 ? 1 : Math.min(8, agents);
      const edits = Array.from({ length: count }, () => issue(people + ((seed + commands.length) % agents), i));
      return { active, edits };
    }
    const active = away ? ids.slice(0, Math.ceil(peers / 2)) : ids;
    // Peer zero keeps sending presence while it reads slowly. Avoid making
    // its stale local view a precondition for another command in that phase.
    const authors = i >= p.slow && i < p.recovery + 4 ? active.slice(1) : active;
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return { active, edits: [issue(authors[state % authors.length]!, i)] };
  });
  return { rows, commands, hash: hash.digest("hex") };
}

export function percentiles(ms: number[]) {
  ms.sort((a, b) => a - b);
  const q = (p: number) => ms.length ? +ms[Math.ceil(p * ms.length) - 1]!.toFixed(3) : null;
  return { n: ms.length, p50: q(.5), p95: q(.95), p99: q(.99), max: q(1) };
}

type Receipt = { key: string; revision: number };

export function checkOutcomeRevisions(keysByRevision: readonly string[], receipts: readonly Receipt[]) {
  // The hub starts at revision zero. Different authors may commit in a different order from the schedule.
  // A complete set is a one-to-one match, even when receipts arrive out of order.
  const seen = new Set<string>();
  let mismatches = 0;
  for (const { key, revision } of receipts) {
    if (!Number.isInteger(revision) || keysByRevision[revision - 1] !== key || seen.has(key)) mismatches++;
    seen.add(key);
  }
  return { checked: receipts.length, mismatches, ok: receipts.length === keysByRevision.length && mismatches === 0 };
}

/** Commits the hub credits to someone other than the peer that was due to send them. */
export function countWrongAuthors(commands: readonly { key: string; author: number }[], keysByRevision: readonly string[], authorsByRevision: readonly string[]) {
  const due = new Map(commands.map(({ key, author }) => [key, "peer-" + author]));
  return keysByRevision.filter((key, i) => due.get(key) !== authorsByRevision[i]).length;
}

class Ledger {
  readonly pending = new Set<string>();
  readonly seen = new Set<string>();
  readonly latency: number[] = [];
  private readonly last = new Map<string, number>();
  duplicates = 0;
  orderingViolations = 0;
  unexpected = 0;
  expect(peer: number, key: string) { this.pending.add(peer + "/" + key); }
  receive(peer: number, key: string, seq: number, elapsed: number, stream = "", registration = false) {
    const id = peer + "/" + key;
    if (this.seen.has(id)) { this.duplicates++; return false; }
    if (!registration && !this.pending.delete(id)) { this.unexpected++; return false; }
    this.seen.add(id);
    const channel = peer + "/" + stream;
    const last = this.last.get(channel) ?? -1;
    if (seq <= last) this.orderingViolations++;
    this.last.set(channel, Math.max(last, seq));
    if (!registration) this.latency.push(elapsed);
    return true;
  }
  result() {
    return { latency: this.latency, duplicates: this.duplicates, unexpected: this.unexpected,
      orderingViolations: this.orderingViolations, drops: this.pending.size };
  }
}

/** Registration is optional per recipient. It still participates in duplicate and order checks. */
export class PresenceLedger extends Ledger {
  readonly warmups = new Set<number>();
  constructor(private readonly people?: number) { super(); }
  record(peer: number, key: string, index: number, elapsed: number, actor: string, rejoining: boolean) {
    const registration = this.people !== undefined && this.warmups.has(index) &&
      peer < this.people && actor !== "peer-" + peer && (index > 0) === rejoining;
    this.receive(peer, key, index, elapsed, actor, registration);
  }
}

/** Count only presence accepted by SyncClient. A walker must also match the sender and exact pose. */
export function observePresence(people: number | undefined, record: (key: string, tick: number, actor: string) => void,
  unexpected: () => void, positionHz = defaultPositionHz): NonNullable<SyncClientEvents["onPresence"]> {
  return (_, presence) => {
    if (!presence) return;
    const { actor, activity } = presence;
    if (activity.kind === "working") {
      if (people !== undefined) return unexpected();
      record(activity.note, Number(activity.note.split("/")[1]), actor.id);
    } else if (activity.kind === "idle" && activity.walk) {
      const { x, y, z, yaw, pitch, eyeHeight } = activity.walk;
      if (people === undefined || !Number.isInteger(x) || x < 0 || x >= people || actor.kind !== "human" ||
          actor.id !== "peer-" + x || y !== 0 || yaw !== 0 || pitch !== 0 || eyeHeight !== 1.65) return unexpected();
      // At one metre per second, some valid coordinates don't multiply back to an exact integer.
      const index = Math.round(-z * positionHz);
      if (z !== -index / positionHz) return unexpected();
      record(x + "/" + index, index, actor.id);
    }
  };
}

export async function generator(profile: Profile, port: number, ids: number[], light = false) {
  const { rows, commands, hash } = schedule(profile);
  const { peers, ticks, people, positionHz = defaultPositionHz } = profile;
  const phases = phase(ticks);
  const moments = timeline(profile);
  const sendLag: number[] = [];
  const command = new Ledger(), outcome = new Ledger(), presence = new PresenceLedger(people);
  const positions = moments.filter(m => m.kind === "position");
  const compact = light && people !== undefined
    ? new WalkLedger(people, ids.filter(id => id < people).length, positions) : undefined;
  const replay = compact ? new ModelReplay() : undefined;
  let clock: PositionClock | undefined;
  const frames = new Map<string, ServerMessage>();
  const sendTrace: SendSample[] = [];
  const registrations: { index: number; received: number; expected: number; ms: number }[] = [];
  const receipts: Receipt[] = [];
  const otherPeers = { baseline: [] as number[], slow: [] as number[], recovery: [] as number[] };
  const catchUp: { peer: number; from: number; to: number; ms: number }[] = [];
  const lag: number[] = [], scheduleLag: number[] = [];
  let start = Infinity, pauses = 0, fault = "";
  const fail = (reason: unknown) => { fault ||= String(reason); };
  for (const [i, { active, edits }] of rows.entries()) {
    for (const id of ids) if (active.includes(id)) {
      for (const { author, key } of edits) {
        command.expect(id, key);
        if (id === author) outcome.expect(id, key);
      }
      if (people === undefined) for (const sender of active) if (sender !== id) presence.expect(id, sender + "/" + i);
    }
  }
  if (people !== undefined && !compact) for (const moment of moments) {
    if (moment.kind !== "position") continue;
    if (moment.warmup) { presence.warmups.add(moment.index); continue; }
    for (const id of ids) if (id < people) {
      for (let sender = 0; sender < people; sender++) if (sender !== id) presence.expect(id, sender + "/" + moment.index);
    }
  }
  const waitFor = async (ok: () => boolean) => {
    const deadline = now() + 10000;
    while (!ok() && !fault && now() < deadline) await sleep(5);
    return ok();
  };
  const clients = ids.map(id => {
    const name = "peer-" + id;
    const storm = people !== undefined || id >= Math.ceil(peers / 2);
    const keys: (string | null)[] = [];
    const traffic = { peer: id, messages: 0, bytes: 0 };
    let joined = new Set<string>();
    let releaseHello: (() => void) | undefined;
    let helloSent = false;
    let socket: WebSocket;
    let live = false, rejoining = false, arrived = 0;
    let observing = "", lastSend = 0;
    const record = (key: string, i: number, actor: string) => {
      // The editor welcome repeats old notes.
      if (people === undefined && rejoining && i < phases.rejoin) return;
      const offsetMs = people === undefined ? i * tickMs : i * 1000 / positionHz;
      (compact ?? presence).record(id, key, i, arrived - (start + offsetMs), actor, rejoining);
    };
    const observe = observePresence(people, (key, i, actor) => {
      if (observing) compact?.remember(observing, key, i, actor);
      record(key, i, actor);
    }, () => { (compact ?? presence).unexpected++; }, positionHz);
    const onPresence: NonNullable<SyncClientEvents["onPresence"]> = (connectionId, p) => {
      if (compact && people !== undefined && id < people && p?.activity.kind === "idle" && !p.activity.walk) {
        const sender = Number(p.actor.id.slice(5));
        if (p.actor.kind !== "human" || !Number.isInteger(sender) || sender < 0 || sender >= people ||
            sender === id || p.actor.id !== "peer-" + sender) fail("Unexpected walker registration for " + name);
        else joined.add(p.actor.id);
      }
      observe(connectionId, p);
    };
    const transport: Transport = {
      send(data) { if (compact) lastSend = now(); socket.send(data); },
      close: () => socket?.close(),
    };
    const actor = { kind: id < (people ?? peers) ? "human" as const : "agent" as const, name, id: name };
    const auth = { modelId: "local-soak", clientSessionId: "session-" + name };
    const client = new SyncClient(transport, actor, { onDenied: fail, onPresence }, 10000, auth);
    const scripted = replay && new ScriptedPeer(replay, transport, actor, auth.clientSessionId, fail);
    const peer = scripted ?? client;
    function connect(rejoin: boolean, holdHello = false) {
      rejoining = rejoin;
      joined = new Set();
      helloSent = false;
      const from = peer.confirmedRevision();
      const opened = now();
      const ws = socket = new WebSocket("ws://127.0.0.1:" + port + "/sync");
      ws.on("error", fail);
      const announce = () => {
        if (ws !== socket || holdHello || helloSent || ws.readyState !== WebSocket.OPEN) return;
        peer.opened();
        helloSent = true;
      };
      if (holdHello) releaseHello = () => { holdHello = false; announce(); };
      ws.on("open", announce);
      ws.on("close", () => { if (socket === ws && live) fail("Unexpected disconnect " + name); });
      function read(raw: string) {
        const pose = compact?.lookup(raw);
        if (pose) {
          traffic.messages++;
          traffic.bytes += pose.bytes;
          record(pose.key, pose.index, pose.actor);
          return;
        }
        const msg = (replay && frames.get(raw)) ?? JSON.parse(raw) as ServerMessage;
        if (replay && (msg.type === "changeset" || msg.type === "welcome")) frames.set(raw, msg);
        if (msg.type === "presence" && msg.presence?.activity?.kind === "idle") {
          // Include first positions and bad or duplicate traffic, independently of the receipt ledger.
          if (msg.presence.activity.walk) {
            traffic.messages++;
            traffic.bytes += Buffer.byteLength(raw);
            if (compact) observing = raw;
          } else if (!compact && msg.presence.actor?.kind === "human") joined.add(msg.presence.actor.id);
        } else if (msg.type === "changeset") {
          const cs = msg.changeset;
          const i = commands[Number(cs.idempotencyKey.slice(2))]?.tick ?? -1;
          const ms = arrived - (start + i * tickMs);
          if (cs.revision !== keys.length + 1) command.orderingViolations++;
          keys.push(cs.idempotencyKey);
          if (command.receive(id, cs.idempotencyKey, i, ms, cs.actor.id) && id !== 0) {
            const bucket = i < phases.slow ? "baseline" : i < phases.recovery ? "slow" : "recovery";
            otherPeers[bucket].push(ms);
          }
        } else if (msg.type === "outcome") {
          const i = commands[Number(msg.idempotencyKey.slice(2))]?.tick ?? -1;
          outcome.receive(id, msg.idempotencyKey, i, arrived - (start + i * tickMs));
          if (msg.outcome.status === "committed") receipts.push({ key: msg.idempotencyKey, revision: msg.outcome.revision });
          else fail(JSON.stringify(msg.outcome));
        } else if (msg.type === "error" || msg.type === "denied") fail(raw);
        if (scripted && msg.type !== "presence") scripted.receive(raw, msg);
        else client.receive(raw);
        observing = "";
        if (msg.type === "welcome") {
          live = true;
          const to = peer.confirmedRevision();
          if (rejoin) {
            catchUp.push({ peer: id, from, to, ms: now() - opened });
            // Snapshot coverage is distinct from individual changeset deliveries.
            if (from !== keys.length || to < from) command.orderingViolations++;
            while (keys.length < to) keys.push(null);
          }
        }
      }
      ws.on("message", data => {
        if (socket !== ws) return;
        arrived = now();
        clock?.onRead(arrived);
        read(data.toString());
        if (id === 0 && arrived >= start + phases.slow * tickMs &&
            arrived < start + phases.recovery * tickMs && !ws.isPaused) {
          pauses++;
          ws.pause();
          setTimeout(() => ws.resume(), 500);
        }
      });
    }
    connect(false);
    return {
      id, storm, client, peer, keys, traffic, get joined() { return joined; },
      ready: () => live && socket.readyState === WebSocket.OPEN,
      canOffer: () => helloSent && socket.readyState === WebSocket.OPEN,
      position(index: number) {
        lastSend = 0;
        client.publishPresence({ kind: "idle", walk: {
          x: id, y: 0, z: -index / positionHz, yaw: 0, pitch: 0, eyeHeight: 1.65,
        } });
        return lastSend;
      },
      leave() { live = false; peer.closed(); socket.terminate(); },
      prepare() { connect(true, true); },
      rejoin() {
        if (releaseHello) { releaseHello(); releaseHello = undefined; }
        else connect(true);
      },
      dispose() { live = false; peer.dispose(); socket.terminate(); },
    };
  });
  const allReady = () => clients.every(c => c.ready());
  if (!await waitFor(allReady) || fault) throw Error(fault || "Initial welcome timed out");
  const walkers = clients.filter(c => people !== undefined && c.id < people);
  return async (at: number, rejoined?: () => Promise<void>) => {
    start = at;
    const registrationChecks: Promise<void>[] = [];
    const offer = (moment: ScheduledPosition, due: number) => {
      // Hello and all subsequent messages on a socket are ordered. Wait only for
      // the transports, then send one whole cohort, even if welcomes are in flight.
      if (!walkers.every(c => c.canOffer())) return false;
      const sample = { index: moment.index, sent: 0, late: 0, maxMs: 0 };
      for (const c of walkers) {
        const sentAt = c.position(moment.index);
        if (!sentAt) continue;
        const ms = sentAt - due;
        if (ms < 0) fail("Early send at position " + moment.index);
        sendLag.push(ms);
        sample.sent++;
        if (ms > 1000 / positionHz) sample.late++;
        sample.maxMs = Math.max(sample.maxMs, ms);
      }
      sendTrace.push(sample);
      if (sample.sent !== walkers.length) fail("Missing position send at index " + moment.index);
      if (moment.warmup && people !== undefined) {
        // Retain this connection's sets even if another registration starts before timeout.
        const rosters = walkers.map(c => c.joined);
        const check = waitFor(() => rosters.every(r => r.size === people - 1)).then(ok => {
          const received = rosters.reduce((n, r) => n + r.size, 0);
          registrations.push({ index: moment.index, received, expected: people * (people - 1), ms: now() - due });
          if (!ok) fail("Walk registration timed out at index " + moment.index);
        });
        registrationChecks.push(check);
      }
      return true;
    };
    if (compact && walkers.length) {
      clock = new PositionClock(start, positions, now, offer);
      clock.start();
    }
    let last = now();
    const interval = setInterval(() => {
      const t = now();
      if (t >= start && t <= start + ticks * tickMs) lag.push(Math.max(0, t - last - 20));
      last = t;
    }, 20);
    try {
      for (const moment of moments) {
        if (compact && moment.kind === "position") continue;
        const due = start + moment.offsetMs;
        while (now() < due) await sleep(Math.max(1, due - now()));
        if (moment.kind === "leave") {
          clock?.onRead(now());
          for (const c of clients) if (c.storm) c.leave();
          continue;
        }
        if (moment.kind === "rejoin") {
          for (const c of clients) if (c.storm) c.rejoin();
          // Edits wait for every welcome. The independent light position clock
          // continues throughout the barrier, with the original absolute deadlines.
          if (people !== undefined) {
            if (!await waitFor(allReady)) fail("Rejoin timed out");
            await rejoined?.();
          }
          continue;
        }
        if (moment.kind === "position") {
          for (const c of walkers) if (c.ready()) {
            sendLag.push(Math.max(0, now() - due));
            c.position(moment.index);
          }
          // The first pose announces each walker via an idle roster notice. Don't
          // send overdue second poses before the other walkers have registered.
          if (moment.warmup && people !== undefined && !await waitFor(() => walkers.every(c => c.joined.size === people - 1)))
            fail("Walk registration timed out");
          continue;
        }
        if (moment.kind !== "tick") continue;
        scheduleLag.push(now() - due);
        // In the away window open only the walkers' WebSockets 250 ms ahead
        // of rejoin. Hello stays on its original deadline. The reconnect timer
        // starts at the transport handshake, so the lead time is visible.
        if (clock && moment.index === phases.rejoin - 1) for (const c of walkers) c.prepare();
        const { active, edits } = rows[moment.index]!;
        for (const c of clients) if (active.includes(c.id) && c.ready()) {
          for (const { author, edit, key } of edits) if (author === c.id) {
            const r = c.peer.submit(edit, { idempotencyKey: key });
            if (!r.ok) fail(r.error.message);
          }
          if (people === undefined) c.client.publishPresence({ kind: "working", note: c.id + "/" + moment.index });
        }
      }
      await sleep(Math.max(0, start + ticks * tickMs - now()));
      clock?.onRead(now());
      if (clock?.stop()) fail("Position clock ended with unsent poses");
      await Promise.all(registrationChecks);
      await waitFor(() => !(command.pending.size || (compact?.pending ?? presence.pending.size) || outcome.pending.size));
      const elapsedMs = now() - start;
      const digests = new Map<ModelState, string>();
      const peersDone = clients.map(c => {
        const model = c.peer.confirmedModel();
        if (model && !digests.has(model)) digests.set(model, digest(model));
        return { id: c.id, keys: c.keys, revision: c.peer.confirmedRevision(),
          digest: model ? digests.get(model)! : "", pending: c.peer.pendingCount(), live: c.ready() };
      });
      return { ids, hash, elapsedMs, peersDone, receipts, lag, scheduleLag, catchUp, pauses, otherPeers, fault,
        sendLag, sendTrace, registrations, traffic: clients.map(c => c.traffic),
        command: command.result(), outcome: outcome.result(), presence: (compact ?? presence).result() };
    } finally {
      clock?.stop();
      clearInterval(interval);
      for (const c of clients) c.dispose();
    }
  };
}

export type Shard = Awaited<ReturnType<Awaited<ReturnType<typeof generator>>>>;
