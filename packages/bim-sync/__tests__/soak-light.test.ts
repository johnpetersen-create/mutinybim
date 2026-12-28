/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, planCommit, type ModelState } from "@permitzip/bim-kernel";
import { SyncClient, type ServerMessage } from "../src";
import { checkSends, mixedGroups, PositionClock, WalkLedger } from "../scripts/soak-light";
import { ModelReplay, ScriptedPeer } from "../scripts/soak-replay";
import { digest, PresenceLedger, schedule, timeline } from "../scripts/soak-workload";

const profile = { peers: 500, people: 50, ticks: 120, positionHz: 12, seed: 1, freezeMs: 0 };

test("the light driver schedules every walker, including both registrations, with a strict 1% cutoff", () => {
  const groups = mixedGroups(profile.peers, profile.people);
  expect(groups[0]).toEqual(Array.from({ length: 50 }, (_, i) => i));
  expect(groups.flat().sort((a, b) => a - b)).toEqual(Array.from({ length: 500 }, (_, i) => i));
  const positions = timeline(profile).filter(m => m.kind === "position");
  expect(positions.filter(m => m.warmup).map(m => m.index)).toEqual([0, 372]);
  const trace = positions.map(({ index }, i) => ({ index, sent: 50, late: i < 6 ? 50 : i === 6 ? 47 : 0, maxMs: i < 7 ? 90 : 1 }));
  const result = () => checkSends(50, positions, trace, 34800, trace.reduce((n, s) => n + s.late, 0));
  expect(result()).toMatchObject({ plannedSends: 34800, complete: true, withinSendBudget: true });
  trace[6]!.late++;
  expect(result()).toMatchObject({ complete: true, withinSendBudget: false });
  trace[6]!.late--;
  trace[0]!.sent--;
  expect(result()).toMatchObject({ complete: false, withinSendBudget: false });
  trace[0]!.sent++;
  trace[0]!.index++;
  expect(result()).toMatchObject({ complete: false, withinSendBudget: false });
  expect(checkSends(50, positions, [], 0, 0).complete).toBe(false);
});

test("the compact ledger keeps independent recipient, order, duplicate, dropout and registration checks", () => {
  const positions = [0, 1, 2, 7, 8].map(index => ({ index, warmup: index === 0 || index === 7 }));
  const full = new PresenceLedger(3);
  const compact = new WalkLedger(3, 3, positions);
  for (const { index, warmup } of positions) {
    if (warmup) full.warmups.add(index);
    else for (let to = 0; to < 3; to++) for (let from = 0; from < 3; from++)
      if (to !== from) full.expect(to, from + "/" + index);
  }
  for (const ledger of [full, compact]) {
    ledger.record(0, "1/0", 0, 1, "peer-1", false);
    ledger.record(0, "1/0", 0, 2, "peer-1", false);
    ledger.record(0, "1/2", 2, 3, "peer-1", false);
    ledger.record(0, "1/1", 1, 4, "peer-1", false);
    ledger.record(2, "1/2", 2, 5, "peer-1", false);
    ledger.record(1, "1/7", 7, 6, "peer-1", true);
    ledger.record(0, "2/0", 0, 7, "peer-2", true);
    ledger.record(3, "2/8", 8, 8, "peer-2", true);
    ledger.record(2, "1/8", 8, 9, "peer-1", true);
  }
  expect(compact.result()).toEqual(full.result());
  expect(compact.result()).toEqual({ latency: [3, 4, 5, 9], drops: 14, duplicates: 1, orderingViolations: 1, unexpected: 3 });
  const pose = JSON.stringify({ connectionId: "1", walk: { x: 1, y: 0, z: -2 } });
  compact.remember(pose, "1/2", 2, "peer-1");
  expect(compact.lookup(pose)?.bytes).toBe(Buffer.byteLength(pose));
  expect(compact.lookup(pose.replace("-2", "-3"))).toBeUndefined();
  expect(compact.lookup(pose.replace('"1"', '"2"'))).toBeUndefined();
});

test("an editor sends SyncClient's exact hello, edit and reconnect while another socket's bad frame fails", () => {
  const model: ModelState = { modelId: "local-soak", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const { key, edit, author } = schedule(profile).commands[0]!;
  const actor = { kind: "agent" as const, name: "peer-" + author, id: "peer-" + author };
  const clientSessionId = "session-" + actor.id;
  const fullWire: string[] = [], lightWire: string[] = [], faults: string[] = [];
  const transport = (sent: string[]) => ({ send(data: string) { sent.push(data); }, close() {} });
  const replay = new ModelReplay();
  const full = new SyncClient(transport(fullWire), actor, {}, 10000, { modelId: model.modelId, clientSessionId });
  const agent = new ScriptedPeer(replay, transport(lightWire), actor, clientSessionId, reason => faults.push(reason));
  const other = new ScriptedPeer(replay, transport([]), actor, clientSessionId, reason => faults.push(reason));
  const welcome = { type: "welcome", model } satisfies ServerMessage;
  const deliver = (msg: ServerMessage) => {
    const raw = JSON.stringify(msg);
    full.receive(raw);
    agent.receive(raw, msg);
  };
  try {
    full.opened();
    agent.opened();
    deliver(welcome);
    const request = full.submit(edit, { idempotencyKey: key });
    if (!request.ok) throw Error(request.error.message);
    agent.submit(edit, { idempotencyKey: key });
    full.closed();
    agent.closed();
    full.opened();
    agent.opened();
    deliver(welcome);
    expect(lightWire).toHaveLength(4);
    expect(lightWire).toEqual(fullWire);
    const commit = planCommit(model, [], request.request);
    if (!commit.ok) throw Error(commit.error.message);
    deliver({ type: "changeset", changeset: commit.changeset });
    expect(agent.pendingCount()).toBe(0);
    expect(faults).toEqual([]);
    expect(digest(agent.confirmedModel()!)).toBe(digest(full.confirmedModel()!));
    other.receive(JSON.stringify(welcome), welcome);
    other.closed();
    other.receive(JSON.stringify(welcome), welcome);
    expect(other.confirmedModel()).toBeNull();
    const changed = { type: "changeset", changeset: { ...commit.changeset, elements: [] } } satisfies ServerMessage;
    other.receive(JSON.stringify(changed), changed);
    expect(other.confirmedModel()).toBeNull();
    expect(faults).toHaveLength(1);
  } finally {
    full.dispose();
    agent.dispose();
    other.dispose();
  }
});


test("the position clock keeps every absolute deadline through busy reads and reopening a socket", () => {
  const poses = [
    { offsetMs: 0, index: 0, warmup: true }, { offsetMs: 100, index: 1, warmup: false },
    { offsetMs: 200, index: 2, warmup: false }, { offsetMs: 2300, index: 23, warmup: true },
    { offsetMs: 2400, index: 24, warmup: false },
  ];
  let at = 876, ready = true;
  const sends: number[][] = [];
  const clock = new PositionClock(1000, poses, () => at, (pose, due) => {
    if (!ready) return false;
    sends.push([pose.index, due, at - due]);
    return true;
  });
  try {
    clock.start();
    clock.onRead(at = 999);
    expect(sends).toEqual([]);
    clock.onRead(at = 1000);
    // No registration or acknowledgement arrives. A busy callback spans two deadlines.
    clock.onRead(at = 1267);
    expect(sends).toEqual([[0, 1000, 0], [1, 1100, 167], [2, 1200, 67]]);
    ready = false;
    clock.onRead(at = 3300);
    expect(sends).toHaveLength(3);
    ready = true;
    clock.onRead(at = 3327);
    clock.onRead(at = 3399);
    expect(sends).toHaveLength(4);
    clock.onRead(at = 3400);
    clock.onRead(at = 3401);
    expect(sends.slice(3)).toEqual([[23, 3300, 27], [24, 3400, 0]]);
    expect(clock.stop()).toBe(0);
  } finally {
    clock.stop();
  }
});
