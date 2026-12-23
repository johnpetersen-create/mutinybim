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
  a.client.publishPresence({ ...walking, walk: { ...walk, x: 6 } });
  await settle();
  expect(a.people.get(jordan.id)).toEqual({ actor: jordan, activity: walking });
  expect(b.people.get(avery.id)?.activity).toMatchObject({ walk: { x: 6 } });
  expect(a.people.has(avery.id)).toBe(false);
  expect(elsewhere.people.has(avery.id)).toBe(false);
  expect(late.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  a.client.publishPresence({ kind: "idle" });
  await settle();
  expect(b.people.get(avery.id)?.activity).toEqual({ kind: "idle" });
  b.client.dispose();
  await settle();
  expect(a.people.has(jordan.id)).toBe(false);
  expect((await copy.store.head()).revision).toBe(before.revision);
  for (const c of [main, elsewhere, a, late]) c.client.dispose();
});

it("rejects malformed positions and implausible orientations", () => {
  for (const patch of [{ x: Infinity }, { z: "north" }, { pitch: 2 }, { eyeHeight: -1 }]) {
    expect(presenceSchema.safeParse({ actor: avery, activity: { ...walking, walk: { ...walk, ...patch } } }).success).toBe(false);
  }
});
