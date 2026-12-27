/**
 * @jest-environment node
 *
 * One driver at a time in a shared walk, and what everyone else hears of it.
 */
import type { Actor } from "@permitzip/bim-kernel";
import { presenceSchema, PROTOCOL_FEATURES, SERVER_FEATURES, SyncClient, WALKER_GONE_MS, type ClientMessage, type Presence, type SyncHub, type WalkState } from "../src";
import { walkOnly } from "../src/guests/protocol";
import { WalkDrivers } from "../src/walk-drivers";
import { avery, jordan, settle, startHost } from "./support/b8-branch-host";

const pose = { x: 4, y: 0, z: -8, yaw: 1.6, pitch: -0.2, eyeHeight: 1.65 };
const truck = (value: 0 | 1, xMm = 0, id = "truck-1"): WalkState => ({ id, use: "drive", value, drive: { pose: { xMm, yMm: 0, headingDeg: 0 }, floor: { backMm: 0, frontMm: 0 }, controls: { lift: 300 }, steer: -1 } });
const door: WalkState = { id: "door-1", use: "door", value: 1 };

describe("who has the wheel", () => {
  it("is the first to say so, until they get off, leave or go quiet", () => {
    const drivers = new WalkDrivers();
    expect(drivers.admit("a", [truck(1)], 0)).toHaveLength(1);
    expect(drivers.admit("b", [truck(1), door], 10)).toEqual([door]);
    // Nor can anyone else say where it was left while it is driven.
    expect(drivers.admit("b", [truck(0, 900)], 20)).toEqual([]);
    drivers.admit("a", [truck(0, 500)], 30);
    expect(drivers.admit("b", [truck(1)], 40)).toHaveLength(1);
    expect(drivers.admit("a", [truck(1)], 50)).toEqual([]);
    drivers.leave("b");
    expect(drivers.admit("a", [truck(1)], 60)).toHaveLength(1);
    expect(drivers.admit("b", [truck(1)], 60 + WALKER_GONE_MS - 1)).toEqual([]);
    expect(drivers.admit("b", [truck(1)], 60 + WALKER_GONE_MS)).toHaveLength(1);
    expect(drivers.admit("a", [truck(1)], 61 + WALKER_GONE_MS)).toEqual([]);
  });

  it("is one thing a person: getting on another frees the first, and two at once is one", () => {
    const drivers = new WalkDrivers();
    drivers.admit("a", [truck(1)], 0);
    expect(drivers.admit("a", [truck(1, 0, "truck-2"), truck(1, 0, "truck-3")], 1).map((s) => s.id)).toEqual(["truck-2"]);
    expect(drivers.admit("b", [truck(1)], 2)).toHaveLength(1);
  });
});

it("passes on where a part someone else drives set loads down, and nothing else of it", () => {
  const drivers = new WalkDrivers();
  const load = (id: string, on?: true) => ({ id, ...(on ? { on } : {}), at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], when: 5 });
  const says = (value: 0 | 1, ...loads: ReturnType<typeof load>[]): WalkState => { const state = truck(value); return { ...state, ...(state.drive ? { drive: { ...state.drive, loads } } : {}) }; };
  drivers.admit("a", [says(1, load("mine", true))], 0);
  expect(drivers.admit("b", [says(0, load("down"), load("ghost", true)), door], 10)).toEqual([says(0, load("down")), door]);
  expect(drivers.admit("b", [says(0, load("ghost", true))], 20)).toEqual([]);
  expect(drivers.admit("b", [says(0)], 20)).toEqual([]);
  expect(drivers.admit("b", [says(1, load("down"))], 20)).toEqual([]);
  // The seat stays with who has it.
  expect(drivers.admit("a", [says(1, load("mine", true))], 30)).toHaveLength(1);
});

function walker(hub: SyncHub, actor: Actor) {
  const heard: WalkState[][] = [];
  const conn = { id: actor.id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient({ send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) }, actor, {
    onPresence: (_id, p) => { if (p?.activity.kind === "idle" && p.activity.walk) heard.push(p.activity.walk.states ?? []); },
  }, 60_000, { modelId: "site-1", meter: null });
  hub.join(conn, { actorId: actor.id, canonicalActor: actor, canWrite: false });
  client.opened();
  return { heard, client, say: async (...states: WalkState[]) => { client.publishPresence({ kind: "idle", walk: { ...pose, ...(states.length > 0 ? { states } : {}) } }); await settle(); } };
}

it("tells guests all a driver says of what they drive, with how they steer", () => {
  expect(walkOnly({ actor: avery, activity: { kind: "idle", walk: { ...pose, states: [truck(1, 100)] } } })).toEqual({ kind: "idle", walk: { ...pose, states: [truck(1, 100)] } });
});

it("passes on only the driver, frees the seat when they stop walking or disconnect, and saves nothing", async () => {
  const { hub, store } = (await startHost()).main;
  const before = (await store.head()).revision;
  const a = walker(hub, avery);
  const b = walker(hub, jordan);
  await settle();
  await a.say();
  await b.say();
  await a.say(truck(1, 100));
  expect(b.heard.at(-1)).toEqual([truck(1, 100)]);
  // Too late: their place in the walk still goes out, and their claim doesn't.
  await b.say(truck(1, 0), door);
  expect(a.heard.at(-1)).toEqual([door]);
  a.client.publishPresence({ kind: "idle" });
  await settle();
  await b.say(truck(1, 0));
  await a.say();
  await b.say(truck(1, 50));
  expect(a.heard.at(-1)).toEqual([truck(1, 50)]);
  b.client.dispose();
  await settle();
  const c = walker(hub, { ...avery, id: "casey", name: "Casey" });
  await settle();
  await c.say();
  await a.say(truck(1, 60));
  expect(c.heard.at(-1)).toEqual([truck(1, 60)]);
  expect((await store.head()).revision).toBe(before);
  a.client.dispose();
  c.client.dispose();
});

function sentTo(features: readonly string[], states: WalkState[]): Presence["activity"] {
  const sent: ClientMessage[] = [];
  const client = new SyncClient({ send: (data) => void sent.push(JSON.parse(data)), close: () => {} }, avery, {}, 60_000, { modelId: "m", meter: null });
  client.opened();
  client.receive(JSON.stringify({ type: "welcome", protocol: { version: 2, features }, model: { modelId: "m", revision: 0, elements: {}, connections: [], settings: {} } }));
  client.publishPresence({ kind: "idle", walk: { ...pose, states } });
  client.dispose();
  const last = sent.findLast((m) => m.type === "presence");
  if (last?.type !== "presence") throw new Error("nothing was sent");
  return last.presence.activity;
}

it("says nothing of driving to a server that would let two people drive", () => {
  const old = SERVER_FEATURES.filter((f) => f !== PROTOCOL_FEATURES.walkDrive);
  expect(sentTo(SERVER_FEATURES, [truck(1), door])).toEqual({ kind: "idle", walk: { ...pose, states: [truck(1), door] } });
  expect(sentTo(old, [truck(1), door])).toEqual({ kind: "idle", walk: { ...pose, states: [door] } });
  expect(sentTo(old, [truck(1)])).toEqual({ kind: "idle", walk: pose });
});

it("bounds what a driver says", () => {
  const read = (drive: object) => presenceSchema.safeParse({ actor: avery, activity: { kind: "idle", walk: { ...pose, states: [{ id: "truck-1", use: "drive", value: 1, drive }] } } }).success;
  const at = { xMm: 1, yMm: 2, headingDeg: 3 };
  const floor = { backMm: 0, frontMm: 100 };
  expect(read({ pose: at, floor })).toBe(true);
  expect(read({ pose: at })).toBe(false);
  expect(read({ pose: at, floor: { ...floor, frontMm: 1e12 } })).toBe(false);
  expect(read({ pose: { ...at, xMm: 1e12 }, floor })).toBe(false);
  expect(read({ pose: at, floor, controls: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`c${i}`, 1])) })).toBe(false);
});
