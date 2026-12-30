/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Live 3D camera pose presence (`activity.kind === "camera"`):
 * - protocol schema & BCF-aligned bounds;
 * - server-side latest-wins slot coalesced on a 10 Hz tick;
 * - authoritative actor stamping, guest exclusion, older-peer lowering & filtering;
 * - 30 s ghost expiry on welcome replay and clean timer teardown on leave;
 * - client-side CameraPosePublisher rate limiting, deadband, and keepalive.
 */
import type { Actor } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import {
  CAMERA_POSE_FLUSH_MS,
  CAMERA_POSE_HEARTBEAT_MS,
  CameraPosePublisher,
  InMemoryCommitStore,
  PROTOCOL_FEATURES,
  Sequencer,
  SyncClient,
  SyncHub,
  cameraPoseChanged,
  cameraPresenceActivitySchema,
  clientProtocol,
  presenceSchema,
  type CameraPresenceActivity,
  type ServerMessage,
  type Transport,
} from "../src";

const priya: Actor = { id: "priya", name: "Priya", kind: "human" };
const avery: Actor = { id: "avery", name: "Avery", kind: "human" };
const agent: Actor = { id: "agent-1", name: "Layout Agent", kind: "agent" };

function pose(x: number, extra: Partial<CameraPresenceActivity> = {}): CameraPresenceActivity {
  return {
    kind: "camera",
    position: { x, y: -12000, z: 6000 },
    target: { x: 0, y: 0, z: 2000 },
    fov: 45,
    up: { x: 0, y: 0, z: 1 },
    level: "Level 1",
    ...extra,
  };
}

function makeConn(id: string) {
  const received: ServerMessage[] = [];
  return {
    received,
    conn: { id, send: (data: string) => void received.push(JSON.parse(data) as ServerMessage) },
  };
}

describe("camera pose presence schema (#1521)", () => {
  it("accepts a full 3D camera pose with BCF fields and optional agent intent", () => {
    const parsed = presenceSchema.safeParse({
      actor: agent,
      activity: pose(5000, {
        near: 150,
        far: 3_000_000,
        ttlMs: 30_000,
        intent: { phase: "routing", summary: "Checking mechanical clearance above Level 1" },
        pendingTargets: ["run-1", "equip-2"],
      }),
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses coincident position and target or invalid clip planes", () => {
    expect(cameraPresenceActivitySchema.safeParse({
      kind: "camera",
      position: { x: 100, y: 200, z: 300 },
      target: { x: 100, y: 200, z: 300 },
      fov: 45,
    }).success).toBe(false);

    expect(cameraPresenceActivitySchema.safeParse(pose(1000, { near: 500, far: 400 })).success).toBe(false);
    expect(cameraPresenceActivitySchema.safeParse(pose(1000, { fov: 200 })).success).toBe(false);
  });
});

describe("SyncHub camera pose coalescing, permissions, expiry and compatibility (#1521)", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("coalesces bursts in a latest-wins slot flushed on a 10 Hz tick and stamps canonical actor", async () => {
    jest.useFakeTimers();
    const hub = new SyncHub(await Sequencer.start(new InMemoryCommitStore(createDemoModel())));
    const c1 = makeConn("c1");
    const c2 = makeConn("c2");
    const cOld = makeConn("cOld");
    const modern = clientProtocol();
    const older = { version: modern.version, features: modern.features.filter((f) => f !== PROTOCOL_FEATURES.cameraPose) };

    hub.join(c1.conn, { actorId: priya.id, canWrite: true, canonicalActor: priya });
    hub.join(c2.conn, { actorId: avery.id, canWrite: true, canonicalActor: avery });
    hub.join(cOld.conn, { actorId: "legacy", canWrite: true });

    await hub.handle(c1.conn, JSON.stringify({ type: "hello", actor: priya, lastRevision: -1, protocol: modern }));
    await hub.handle(c2.conn, JSON.stringify({ type: "hello", actor: avery, lastRevision: -1, protocol: modern }));
    await hub.handle(cOld.conn, JSON.stringify({ type: "hello", actor: { id: "legacy", name: "Legacy", kind: "human" }, lastRevision: -1, protocol: older }));
    c2.received.length = 0;
    cOld.received.length = 0;

    // Rapid burst of 20 camera poses from c1 (spoofed actor name must be overwritten by hub's canonicalActor).
    for (let i = 1; i <= 20; i += 1) {
      await hub.handle(c1.conn, JSON.stringify({
        type: "presence",
        presence: { actor: { id: "spoof", name: "Spoofer", kind: "human" }, activity: pose(i * 100) },
      }));
    }

    // Nothing fan-outs synchronously before the 10 Hz tick.
    expect(c2.received).toHaveLength(0);
    expect(cOld.received).toHaveLength(0);

    jest.advanceTimersByTime(CAMERA_POSE_FLUSH_MS);

    // Exactly ONE coalesced frame with the latest pose and canonical actor reaches modern peer c2; older peer gets nothing.
    expect(c2.received).toHaveLength(1);
    expect(c2.received[0]).toEqual({
      type: "presence",
      connectionId: "c1",
      presence: { actor: priya, activity: pose(2000) },
    });
    expect(cOld.received).toHaveLength(0);

    // A non-camera transition clears any queued camera pose so stale camera never overwrites idle.
    await hub.handle(c1.conn, JSON.stringify({ type: "presence", presence: { actor: priya, activity: pose(3000) } }));
    await hub.handle(c1.conn, JSON.stringify({ type: "presence", presence: { actor: priya, activity: { kind: "idle" } } }));
    c2.received.length = 0;
    jest.advanceTimersByTime(CAMERA_POSE_FLUSH_MS);
    expect(c2.received).toHaveLength(0);

    hub.leave(c1.conn);
    hub.leave(c2.conn);
    hub.leave(cOld.conn);
  });

  it("lowers camera poses to idle for older joining peers and expires stale ghosts past ttlMs", async () => {
    jest.useFakeTimers();
    const hub = new SyncHub(await Sequencer.start(new InMemoryCommitStore(createDemoModel())));
    const c1 = makeConn("c1");
    const cOld = makeConn("cOld");
    const cLate = makeConn("cLate");
    const modern = clientProtocol();
    const older = { version: modern.version, features: modern.features.filter((f) => f !== PROTOCOL_FEATURES.cameraPose) };

    hub.join(c1.conn);
    await hub.handle(c1.conn, JSON.stringify({ type: "hello", actor: priya, lastRevision: -1, protocol: modern }));
    await hub.handle(c1.conn, JSON.stringify({ type: "presence", presence: { actor: priya, activity: pose(1200, { ttlMs: 5000 }) } }));
    hub.flushCameraPoses();

    // Older peer joining while pose is fresh receives lowered idle presence (never invalid camera frame).
    hub.join(cOld.conn);
    await hub.handle(cOld.conn, JSON.stringify({ type: "hello", actor: avery, lastRevision: -1, protocol: older }));
    expect(cOld.received.filter((m) => m.type === "presence")).toEqual([
      { type: "presence", connectionId: "c1", presence: { actor: priya, activity: { kind: "idle" } } },
    ]);

    // Advance past ttlMs (5000 ms): late-joining modern peer does not receive the expired ghost pose.
    jest.advanceTimersByTime(6000);
    hub.join(cLate.conn);
    await hub.handle(cLate.conn, JSON.stringify({ type: "hello", actor: { id: "late", name: "Late", kind: "human" }, lastRevision: -1, protocol: modern }));
    expect(cLate.received.filter((m) => m.type === "presence")).toEqual([]);

    hub.leave(c1.conn);
    hub.leave(cOld.conn);
    hub.leave(cLate.conn);
  });

  it("downgrades outgoing camera poses to idle in SyncClient when connected to an older server", () => {
    const sent: unknown[] = [];
    const transport: Transport = {
      send: (raw: string) => void sent.push(JSON.parse(raw)),
      close: () => {},
    };
    const model = createDemoModel();
    const client = new SyncClient(transport, priya, {});
    const olderServer = { version: 1, features: [] };
    client.receive(JSON.stringify({
      type: "welcome",
      model,
      protocol: olderServer,
    }));
    sent.length = 0;
    client.publishPresence(pose(4000));
    expect(sent).toEqual([{ type: "presence", presence: { actor: priya, activity: { kind: "idle" } } }]);
    client.dispose();
  });
});

describe("CameraPosePublisher rate limit, deadband and keepalive (#1521)", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("throttles to 10 Hz with trailing resting pose, suppresses sub-deadband jitter, and sends 15 s keepalives", () => {
    jest.useFakeTimers();
    const emitted: CameraPresenceActivity[] = [];
    const pub = new CameraPosePublisher((a) => emitted.push(a));

    // First pose sends immediately.
    pub.update(pose(1000));
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.position.x).toBe(1000);

    // Sub-deadband jitter (< 1 mm, < 0.5 deg) is ignored.
    expect(cameraPoseChanged(pose(1000), pose(1000.4))).toBe(false);
    pub.update(pose(1000.4));
    jest.advanceTimersByTime(CAMERA_POSE_FLUSH_MS);
    expect(emitted).toHaveLength(1);

    // Multiple rapid moves within 100 ms coalesce to one trailing pose.
    pub.update(pose(2000));
    jest.advanceTimersByTime(20);
    pub.update(pose(2500));
    jest.advanceTimersByTime(20);
    pub.update(pose(3000));
    expect(emitted).toHaveLength(2); // 2000 sent immediately after prior 100ms window elapsed
    jest.advanceTimersByTime(CAMERA_POSE_FLUSH_MS);
    expect(emitted).toHaveLength(3);
    expect(emitted[2]!.position.x).toBe(3000);

    // Still camera emits a keepalive after 15 s so receivers don't expire at 30 s.
    jest.advanceTimersByTime(CAMERA_POSE_HEARTBEAT_MS);
    expect(emitted).toHaveLength(4);
    expect(emitted[3]!.position.x).toBe(3000);

    pub.dispose();
  });
});
