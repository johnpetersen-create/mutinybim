/**
 * @jest-environment node
 *
 * One person at a time runs a round, and everyone in the walk hears of it.
 */
import { WALK_ROUND_BEAT_MS, WALK_ROUND_LOST_MS, type Actor } from "@permitzip/bim-kernel";
import { MAX_WALK_ROUND_ASK_CHARS, MAX_WALK_ROUND_CHARS, presenceSchema, SyncClient, WALK_ROUND_QUIET_MS, type SyncHub, type WalkRoundMessage } from "../src";
import { WalkLeases } from "../src/walk-leases";
import { avery, jordan, settle, startHost } from "./support/b8-branch-host";

const pose = { x: 4, y: 0, z: -8, yaw: 1.6, pitch: -0.2, eyeHeight: 1.65 };

describe("a lease", () => {
  it("is the first one's until they let go, leave or go quiet", () => {
    const leases = new WalkLeases(1000);
    expect([leases.hold("r", "a", 0), leases.hold("r", "b", 10), leases.hold("r", "a", 900)]).toEqual([true, false, true]);
    expect([leases.hold("r", "b", 1899), leases.hold("r", "b", 1900), leases.hold("r", "a", 1901)]).toEqual([false, true, false]);
    expect([leases.free("r", "a", 1902), leases.free("r", "b", 1903), leases.hold("r", "a", 1904)]).toEqual([false, true, true]);
    leases.leave("a");
    expect(leases.hold("r", "b", 1905)).toBe(true);
  });

  it("gives way to someone of a higher rank, and never to one of the same or a lower", () => {
    const leases = new WalkLeases(1000);
    expect([leases.hold("r", "guest", 0, 0), leases.hold("r", "other guest", 1, 0), leases.hold("r", "member", 2, 1), leases.hold("r", "guest", 3, 0), leases.hold("r", "second member", 4, 1)]).toEqual([true, false, true, false, false]);
  });

  it("outlasts several missed beats, and is over by the time another page goes on", () => {
    expect(WALK_ROUND_QUIET_MS).toBeGreaterThan(3 * WALK_ROUND_BEAT_MS);
    expect(WALK_ROUND_LOST_MS).toBeGreaterThan(WALK_ROUND_QUIET_MS);
  });
});

function walker(hub: SyncHub, actor: Actor) {
  const heard: (readonly [from: string, round: WalkRoundMessage | undefined])[] = [];
  const conn = { id: actor.id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient({ send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) }, actor, {
    onPresence: (id, p) => { if (p?.activity.kind === "idle" && p.activity.walk) heard.push([id, p.activity.walk.round]); },
  }, 60_000, { modelId: "site-1", meter: null });
  hub.join(conn, { actorId: actor.id, canonicalActor: actor, canWrite: false });
  client.opened();
  return { heard, client, say: async (round?: WalkRoundMessage) => { client.publishPresence({ kind: "idle", walk: { ...pose, ...(round ? { round } : {}) } }); await settle(); } };
}

it("passes on the updates of whoever runs it, and what everyone asks", async () => {
  const { hub, store } = (await startHost()).main;
  const before = (await store.head()).revision;
  const [a, b] = [walker(hub, avery), walker(hub, jordan)];
  await settle();
  await a.say();
  await b.say();
  await a.say({ id: "game", runs: true, said: "one" });
  expect(b.heard.at(-1)).toEqual([avery.id, { id: "game", runs: true, said: "one" }]);
  // Too late: where they stand still goes out, and their claim doesn't.
  await b.say({ id: "game", runs: true, said: "mine" });
  expect(a.heard.at(-1)).toEqual([jordan.id, undefined]);
  await b.say({ id: "game", said: "may I come in" });
  expect(a.heard.at(-1)).toEqual([jordan.id, { id: "game", said: "may I come in" }]);
  // Asking takes nothing from the one who runs it.
  await b.say({ id: "game", runs: true, said: "mine" });
  expect(a.heard.at(-1)).toEqual([jordan.id, undefined]);
  // They let go, as a page does when it is hidden.
  await a.say({ id: "game", said: "over to you" });
  await b.say({ id: "game", runs: true, said: "mine" });
  expect(a.heard.at(-1)).toEqual([jordan.id, { id: "game", runs: true, said: "mine" }]);
  b.client.dispose();
  await settle();
  const c = walker(hub, { ...avery, id: "casey", name: "Casey" });
  await settle();
  await c.say();
  await a.say({ id: "game", runs: true, said: "back" });
  expect(c.heard.at(-1)).toEqual([avery.id, { id: "game", runs: true, said: "back" }]);
  expect((await store.head()).revision).toBe(before);
  a.client.dispose();
  c.client.dispose();
});

it("stops passing on the round of someone who says far too much, and never their place", async () => {
  const { hub } = (await startHost()).main;
  const [a, b] = [walker(hub, avery), walker(hub, jordan)];
  await settle();
  await a.say();
  await b.say();
  const count = b.heard.length;
  // All at one moment, however slow the machine is: what someone may say comes back with time.
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    for (let i = 0; i < 6; i++) await a.say({ id: "game", runs: true, said: "x".repeat(MAX_WALK_ROUND_CHARS) });
  } finally {
    clock.mockRestore();
  }
  const got = b.heard.slice(count);
  expect(got).toHaveLength(6);
  expect(got.filter(([, round]) => round)).toHaveLength(3);
  a.client.dispose();
  b.client.dispose();
});

it("reads a round that is too long as none, and keeps the walker", () => {
  const read = (round: object) => presenceSchema.parse({ actor: avery, activity: { kind: "idle", walk: { ...pose, round } } }).activity;
  expect(read({ id: "game", runs: true, said: "x".repeat(MAX_WALK_ROUND_CHARS) })).toHaveProperty("walk.round.runs", true);
  for (const bad of [{ id: "game", runs: true, said: "x".repeat(MAX_WALK_ROUND_CHARS + 1) }, { id: "game", said: "x".repeat(MAX_WALK_ROUND_ASK_CHARS + 1) }, { id: "", said: "" }, { id: "game", said: 4 }]) {
    expect(read(bad)).toEqual({ kind: "idle", walk: { ...pose, round: undefined } });
  }
});
