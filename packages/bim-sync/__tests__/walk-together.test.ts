/** @jest-environment node */
import type { Actor } from "@permitzip/bim-kernel";
import { presenceSchema, SyncClient, type Presence, type SyncHub } from "../src";
import { attach, avery, expectAnswer, jordan, settle, startHost } from "./support/b8-branch-host";

const walk = { x: 4, y: 0, z: -8, yaw: 1.6, pitch: -.2, eyeHeight: 1.65 };
const walking = { kind: "idle" as const, walk };

function watch(hub: SyncHub, modelId: string, actor: Actor) {
  const people = new Map<string, Presence>();
  const conn = { id: actor.id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: data => void hub.handle(conn, data), close: () => hub.leave(conn) },
    actor,
    { onPresence: (id, p) => { if (p) people.set(id, p); else people.delete(id); } },
    60_000, { modelId, meter: null },
  );
  hub.join(conn, { actorId: actor.id, canonicalActor: actor, canWrite: false });
  client.opened();
  return { client, people };
}

it("shares motion only between walkers on one branch, clears on exit and disconnect, and never commits", async () => {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "author", { modelId: "site-1" });
  const elsewhere = watch(host.main.hub, "site-1", jordan);
  await settle();
  const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: "Gym" }), "branch_saved");
  const copy = await host.open(branch.modelId);
  if (!copy) throw new Error("missing branch");
  const before = await copy.store.head();
  const a = watch(copy.hub, branch.modelId, avery);
  const b = watch(copy.hub, branch.modelId, jordan);
  await settle();
  elsewhere.client.publishPresence(walking);
  a.client.publishPresence(walking);
  await settle();
  expect(b.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  const late = watch(copy.hub, branch.modelId, { ...avery, id: "late" });
  await settle();
  expect(late.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  b.client.publishPresence(walking);
  const action = { id: "door-1", kind: "door" as const, value: 1, seq: 0 };
  a.client.publishPresence({ ...walking, walk: { ...walk, x: 6, action } });
  await settle();
  expect(a.people.get(jordan.id)).toEqual({ actor: jordan, activity: walking });
  expect(b.people.get(avery.id)?.activity).toMatchObject({ walk: { x: 6, action } });
  expect(a.people.has(avery.id)).toBe(false);
  expect(elsewhere.people.has(avery.id)).toBe(false);
  expect(late.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  const arrival = watch(copy.hub, branch.modelId, { ...avery, id: "new-arrival" });
  await settle();
  expect(arrival.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  a.client.publishPresence(walking);
  await settle();
  expect(b.people.get(avery.id)?.activity).toEqual(walking);
  a.client.publishPresence({ kind: "idle" });
  await settle();
  expect(b.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  b.client.dispose();
  await settle();
  expect(a.people.has(jordan.id)).toBe(false);
  expect((await copy.store.head()).revision).toBe(before.revision);
  for (const c of [main, elsewhere, a, late, arrival]) c.client.dispose();
});

it("rejects malformed positions and implausible orientations", () => {
  for (const patch of [{ x: Infinity }, { z: "north" }, { pitch: 2 }, { eyeHeight: -1 }]) {
    expect(presenceSchema.safeParse({ actor: avery, activity: { ...walking, walk: { ...walk, ...patch } } }).success).toBe(false);
  }
});

it("bounds transient actions and accepts the existing pose without an action", () => {
  const parse = (action?: unknown) => presenceSchema.safeParse({ actor: avery, activity: { ...walking, walk: { ...walk, action } } }).success;
  const door = { id: "a", kind: "door", value: 0, seq: 0 };
  const thermostat = { ...door, kind: "thermostat", value: 72 };
  expect(parse()).toBe(true);
  expect(parse(door)).toBe(true);
  expect(parse(thermostat)).toBe(true);
  for (const patch of [{ kind: "unknown" }, { seq: -1 }, { seq: 1.2 }, { seq: Infinity }, { id: " " }, { id: "a".repeat(201) }, { value: .5 }, { value: 2 }]) {
    expect(parse({ ...door, ...patch })).toBe(false);
  }
  for (const value of [0, 121, Infinity, "72"]) expect(parse({ ...thermostat, value })).toBe(false);
  const part = { ...door, kind: "part", use: "breaker_4", value: 1 };
  expect(parse(part)).toBe(true);
  for (const patch of [{ use: undefined }, { use: "" }, { use: "a".repeat(65) }, { value: 1.5 }, { value: -1 }, { value: 128 }]) expect(parse({ ...part, ...patch })).toBe(false);
});

it("passes on the spot someone points at, only so often, and keeps them walking past that or with a bad one", async () => {
  const { main: { hub } } = await startHost();
  const a = watch(hub, "site-1", avery), b = watch(hub, "site-1", jordan);
  a.client.publishPresence(walking);
  b.client.publishPresence(walking);
  await settle();
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.now());
  const seen = async (seq: number) => {
    const point = { x: 1, y: 2, z: 3, seq };
    a.client.publishPresence({ ...walking, walk: { ...walk, x: seq, point } });
    await settle();
    const got = b.people.get(avery.id)?.activity;
    if (got?.kind !== "idle") throw new Error("not walking");
    expect(got.walk?.x).toBe(seq);
    return got.walk?.point?.seq;
  };
  expect([await seen(1), await seen(2), await seen(3), await seen(4)]).toEqual([1, 2, 3, undefined]);
  now.mockReturnValue(Date.now() + 1000);
  expect([await seen(5), await seen(6)]).toEqual([5, undefined]);
  now.mockRestore();
  for (const point of [{ x: Infinity, y: 0, z: 0, seq: 1 }, { x: 1, y: 0, z: 0 }, "there"]) {
    expect(presenceSchema.parse({ actor: avery, activity: { ...walking, walk: { ...walk, point } } }).activity).toEqual(walking);
  }
  a.client.dispose();
  b.client.dispose();
});
