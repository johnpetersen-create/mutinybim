/** @jest-environment node */
/**
 * What somebody with only a link can reach on a model's hub. They are not
 * signed in, so every message type, theirs and ours, is refused until this
 * file and guests/protocol.ts say otherwise.
 */
import { gunzipSync } from "node:zlib";
import { asElementId, GuestViewUnavailable, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { GUEST_MAY_DO, GUEST_MAY_SEND, GUEST_OUT, KNOWN_CLIENT_TYPES, MEETING_MAX_GUESTS, MEETINGS_FEATURE, clientMessageSchema, meetingActSchema, serverProtocol, type GuestServerMessage, type MeetingAct, type PlayCopyText, type ServerMessage, type SyncHub } from "../src";
import { GuestClient } from "../src/guests/client";
import { GuestsClosed, PlayCopies } from "../src/guests/play-copies";
import { avery, jordan, settle, startHost } from "./support/b8-branch-host";

type Heard = GuestServerMessage | ServerMessage;
const protocol = { ...serverProtocol(), features: [...serverProtocol().features, MEETINGS_FEATURE] };
const pose = (more: object = {}) => ({ x: 1, y: 0, z: 2, yaw: 0, pitch: 0, eyeHeight: 1.6, ...more });
const walking = (actor: Actor, more: object = {}) => ({ type: "presence", presence: { actor, activity: { kind: "idle", walk: pose(more) } } });
const idle = (actor: Actor) => ({ type: "presence", presence: { actor, activity: { kind: "idle" } } });

function connect(hub: SyncHub, id: string) {
  const heard: Heard[] = [];
  /** What their line holds that they haven't taken yet. */
  const slow = { bytes: 0 };
  const conn = { id, send: (data: string) => { heard.push(JSON.parse(data) as Heard); }, waitingBytes: () => slow.bytes };
  return {
    id, conn, heard, slow,
    say: async (message: unknown) => { await hub.handle(conn, JSON.stringify(message)); await settle(); },
    of: <T extends Heard["type"]>(type: T) => heard.filter((m): m is Extract<Heard, { type: T }> => m.type === type),
    forget: () => { heard.length = 0; },
  };
}

async function member(hub: SyncHub, actor: Actor, id: string, name = actor.name) {
  const one = connect(hub, id);
  hub.join(one.conn, { actorId: actor.id, displayName: name, canWrite: true, canManage: true });
  await one.say({ type: "hello", actor, lastRevision: -1, protocol });
  return one;
}

const claimed: Actor = { id: avery.id, name: "Avery", kind: "human" };
async function guest(hub: SyncHub, id: string, name = "Sam") {
  const one = connect(hub, id);
  hub.join(one.conn, { actorId: `guest:${id}`, displayName: name, canWrite: false, guest: true });
  await one.say({ type: "hello", actor: claimed, lastRevision: -1, protocol });
  await building();
  return one;
}
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** The copy is made and packed off to the side. */
const building = async () => { for (let i = 0; i < 40; i += 1) await new Promise((r) => setTimeout(r, 5)); };

function copyOf(one: ReturnType<typeof connect>): PlayCopyText {
  const pieces = one.of("play_copy");
  expect(pieces.length).toBeGreaterThan(0);
  return JSON.parse(gunzipSync(Buffer.concat(pieces.map((p) => Buffer.from(p.data, "base64")))).toString()) as PlayCopyText;
}

const link = { startViewId: null, removed: () => {}, closed: () => {}, endsInMs: () => 60_000 };
async function start(open = true) {
  const host = await startHost();
  const hub = host.main.hub;
  if (open) await hub.openToGuests(link);
  const a = await member(hub, avery, "a");
  return { host, hub, a, head: () => host.main.store.head() };
}

test("a guest may send four kinds of message, and every other kind there is does nothing", async () => {
  const { hub, a, head } = await start();
  const g = await guest(hub, "g");
  expect([...GUEST_MAY_SEND].sort()).toEqual(["heartbeat", "hello", "meeting", "presence"]);
  const before = await head();
  const refused = [...KNOWN_CLIENT_TYPES].filter((type) => !(GUEST_MAY_SEND as readonly string[]).includes(type));
  expect(refused.length).toBeGreaterThan(20);
  const edit: Command = { type: "delete_elements", ids: [asElementId(Object.keys(before.elements)[0] ?? "")], policy: "cascade" };
  // Well-formed where the shape is short enough to write here: it is the gate that must refuse them, not a typo.
  const real: Record<string, object> = {
    command: { request: { command: edit, actor: claimed, baseRevision: before.revision, idempotencyKey: "guest-edit-1" } },
    sync: { fromRevision: 0 },
    interest: { interest: { areas: [{ level: "*" }] } },
    schedule_open: { subscriptionId: "s1", target: { viewId: "v1" }, window: { from: 0, to: 10 } },
    undo_history: { requestId: "r1", revision: 1 },
    branch_list: { requestId: "r6" },
    state_at: { requestId: "r2", model: "main", revision: 0, ids: [] },
    read_save_receipt: { idempotencyKey: "guest-1", commandDigest: "0".repeat(16) },
    asks_listen: { requestId: "r3", waitMs: 0 },
    ask_report: { requestId: "r4", id: "ask-1", state: "ready", change: "Mine" },
    ask_approval: { requestId: "r5", result: "0".repeat(16), at: "/approve/1" },
  };
  for (const type of refused) {
    g.forget();
    a.forget();
    // The gate counts messages too, so a guest who tries them all at once is cut short. Not what this is about.
    await g.say({ type, ...real[type] });
    expect([type, g.heard.map((m) => m.type)]).toEqual([type, ["error"]]);
    expect(a.heard).toEqual([]);
  }
  expect(clientMessageSchema.safeParse({ type: "command", ...real.command }).success).toBe(true);
  for (const type of ["sync", "branch_list", "asks_listen", "ask_report", "ask_approval"]) expect([type, clientMessageSchema.safeParse({ type, ...real[type] }).success]).toEqual([type, true]);
  expect(await head()).toBe(before);
});

test("in the meeting a guest can talk, and only members run it", async () => {
  const { hub, a } = await start();
  await a.say({ type: "meeting", act: { kind: "join", start: true } });
  const g = await guest(hub, "g");
  await g.say({ type: "meeting", act: { kind: "join", start: false } });
  const acts = meetingActSchema.options.map((option) => option.shape.kind.value);
  const hosts = acts.filter((kind) => !(GUEST_MAY_DO as readonly string[]).includes(kind));
  expect(hosts.sort()).toEqual(["ask", "end", "estimate", "gather", "mute", "remove", "withdraw"]);
  for (const kind of hosts) {
    g.forget();
    a.forget();
    await g.say({ type: "meeting", act: kind === "estimate" ? { kind, estimate: null } : { kind, id: "a", text: "a door here" } });
    expect(g.heard.map((m) => m.type)).toEqual(["error"]);
    expect(a.heard).toEqual([]);
  }
  expect(hub.meetingPeople()).toBe(2);
});

test("a guest can view a shared price but cannot publish or clear one", async () => {
  const { hub, a } = await start();
  await a.say({ type: "meeting", act: { kind: "join", start: true } });
  const g = await guest(hub, "g");
  await g.say({ type: "meeting", act: { kind: "join", start: false } });
  const estimate = {
    basis: "allowances" as const, currency: "USD", warnings: 0, missing: 1,
    rows: [{ name: "Mechanical", labor: 2000, material: 5000, other: 0, unsplit: 0 }],
  };
  g.forget();
  await a.say({ type: "meeting", act: { kind: "estimate", estimate } });
  expect(g.of("meeting")).toEqual([{ type: "meeting", event: { kind: "estimate", estimate } }]);
  for (const value of [estimate, null]) {
    g.forget();
    a.forget();
    await g.say({ type: "meeting", act: { kind: "estimate", estimate: value } });
    expect(g.heard.map((m) => m.type)).toEqual(["error"]);
    expect(a.heard).toEqual([]);
  }
});

test("a guest hears nothing of what members ask their assistants for", async () => {
  const { hub, a } = await start();
  await a.say({ type: "meeting", act: { kind: "join", start: true } });
  const g = await guest(hub, "g");
  await g.say({ type: "meeting", act: { kind: "join", start: false } });
  g.forget();
  a.forget();
  await a.say({ type: "meeting", act: { kind: "ask", text: "Hide the safe" } });
  expect(a.of("meeting")).toMatchObject([{ event: { kind: "asks", asks: [{ text: "Hide the safe" }] } }]);
  expect(g.heard).toEqual([]);
});

test("only a walk goes in a guest's position, under the name and id the server gave them, and never into the model", async () => {
  const { hub, a, host, head } = await start();
  const submit = jest.spyOn(host.main.sequencer, "submit");
  await a.say(walking(avery));
  const g = await guest(hub, "g");
  a.forget();
  const before = await head();
  await g.say({ type: "presence", presence: { actor: claimed, activity: { kind: "working", note: "Selling this building" } } });
  await g.say({ type: "presence", presence: { actor: claimed, activity: { kind: "editing_note", itemId: "x", ownerId: "y", ttlMs: 1000 } } });
  expect(a.heard).toEqual([]);
  const states = Array.from({ length: 200 }, (_, i) => ({ id: `d${i}`, use: "door", value: 1 }));
  await g.say(walking(claimed, { action: { id: "d1", use: "door", value: 1, seq: 1, reached: states }, states }));
  const [told] = a.of("presence");
  expect(told).toMatchObject({ connectionId: "g", guest: true, presence: { actor: { id: "guest:g", name: "Sam", kind: "human" } } });
  const activity = told?.presence.activity;
  if (activity?.kind !== "idle") throw new Error("not a walk");
  expect(activity.walk?.action).toEqual({ id: "d1", use: "door", value: 1, seq: 1 });
  expect(activity.walk?.states).toHaveLength(64);
  expect(submit).not.toHaveBeenCalled();
  expect(await head()).toBe(before);
  // They got off: members see them gone, and hear it once.
  a.forget();
  await g.say(idle(claimed));
  await g.say(idle(claimed));
  expect(a.heard).toEqual([{ type: "left", connectionId: "g" }]);
});

test("members and guests see where each other looks inside something, and only from a spot and a way to look that can be", async () => {
  const { hub, a } = await start();
  await a.say(walking(avery));
  const g = await guest(hub, "g");
  const inside = { x: 1, y: 1.5, z: -4, dx: 0, dy: 0, dz: -1 };
  const heard = (one: typeof a) => { const activity = one.of("presence").at(-1)?.presence.activity; return activity?.kind === "idle" ? activity.walk?.inside : undefined; };
  await g.say(walking(claimed, { inside: { ...inside, wall: "the one behind the bar" } }));
  expect(heard(a)).toEqual(inside);
  await a.say(walking(avery, { inside }));
  expect(heard(g)).toEqual(inside);
  // One that can't be costs the window, never the position.
  for (const wrong of [{ ...inside, x: 1e9 }, { ...inside, dz: -3 }, { ...inside, dz: -0.2 }, { x: 1, y: 2, z: 3 }]) {
    await g.say(walking(claimed, { inside: wrong }));
    expect(heard(a)).toBeUndefined();
    expect(a.of("presence").at(-1)?.presence.activity).toMatchObject({ kind: "idle", walk: { x: expect.any(Number) } });
  }
});

test("members and guests see where each other's hands hold on while they climb, and nothing else said with it", async () => {
  const { hub, a } = await start();
  await a.say(walking(avery));
  const g = await guest(hub, "g");
  const hands = [{ x: 1, y: 2.5, z: 3 }, null];
  const climb = (one: typeof a) => { const activity = one.of("presence").at(-1)?.presence.activity; return activity?.kind === "idle" ? activity.walk?.climb : undefined; };
  await g.say(walking(claimed, { climb: { hands: [{ ...hands[0], note: "behind the bar" }, null], more: "and a thing nobody asked for" } }));
  expect(climb(a)).toEqual({ hands });
  await a.say(walking(avery, { climb: { hands } }));
  expect(climb(g)).toEqual({ hands });
  // Off the ladder.
  await g.say(walking(claimed, { climb: null }));
  expect(climb(a)).toBeNull();
});

test("a guest runs a round of a game only while no member is in the walk, and can always ask", async () => {
  const { hub, a } = await start();
  const g = await guest(hub, "g");
  const h = await guest(hub, "h");
  const ask = { id: "game", said: "may I play" };
  const run = (said: string) => ({ id: "game", runs: true, said });
  /** What the last one heard of the round. */
  const round = (one: typeof a) => { const activity = one.of("presence").at(-1)?.presence.activity; return activity?.kind === "idle" ? activity.walk?.round : undefined; };
  await h.say(walking(claimed));
  await g.say(walking(claimed, { round: { ...run("one"), more: "and a thing nobody asked for" } }));
  expect(round(h)).toEqual(run("one"));
  // A member who comes in hears how it stands, and takes it over.
  await a.say(walking(avery));
  await g.say(walking(claimed, { round: run("two") }));
  expect(round(a)).toEqual(run("two"));
  await a.say(walking(avery, { round: run("mine now") }));
  expect([round(g), round(h)]).toEqual([run("mine now"), run("mine now")]);
  await g.say(walking(claimed, { round: run("no, mine") }));
  expect([round(a), a.of("presence").at(-1)?.connectionId]).toEqual([undefined, "g"]);
  await g.say(walking(claimed, { round: ask }));
  expect(round(a)).toEqual(ask);
  // Their page says nothing of the round for a while, or lets go of it. They are still there, so it stays a member's.
  const clock = jest.spyOn(Date, "now");
  const now = Date.now();
  clock.mockImplementation(() => now + 2000);
  await g.say(walking(claimed, { round: ask }));
  await g.say(walking(claimed, { round: run("now, then") }));
  expect(round(a)).toBeUndefined();
  await a.say(walking(avery, { round: { id: "game", said: "on" } }));
  await g.say(walking(claimed, { round: run("now, then") }));
  expect(round(a)).toBeUndefined();
  // Not heard from at all for so long that nobody draws them.
  clock.mockImplementation(() => now + 7000);
  await g.say(walking(claimed, { round: run("four") }));
  expect(round(h)).toEqual(run("four"));
  await a.say(walking(avery, { round: run("back") }));
  expect(round(h)).toEqual(run("back"));
  await a.say(idle(avery));
  await g.say(walking(claimed, { round: run("three") }));
  expect(round(h)).toEqual(run("three"));
  clock.mockRestore();
});

test.each<[string, (hub: SyncHub, conn: ReturnType<typeof connect>["conn"]) => void | Promise<void>]>([
  ["leaves", (hub, conn) => hub.leave(conn)],
  ["is removed", (hub) => hub.putOut("g", "removed")],
  ["is out because the link ended", async (hub) => { hub.closeToGuests("ended"); await hub.openToGuests(link); }],
])("the round a guest ran is free as soon as that guest %s", async (_how, out) => {
  const { hub } = await start();
  const g = await guest(hub, "g");
  const round = { id: "game", runs: true, said: "mine" };
  // Not a moment passes, so it is not because they went quiet.
  const now = Date.now();
  const clock = jest.spyOn(Date, "now").mockReturnValue(now);
  try {
    await g.say(walking(claimed, { round }));
    await out(hub, g.conn);
    const [h, w] = [await guest(hub, "h"), await guest(hub, "w")];
    await w.say(walking(claimed));
    await h.say(walking(claimed, { round }));
    const activity = w.of("presence").at(-1)?.presence.activity;
    expect(activity?.kind === "idle" && activity.walk?.round).toEqual(round);
  } finally {
    clock.mockRestore();
  }
});

test("what a guest says of a round is counted, and too much of it isn't passed on", async () => {
  const { hub } = await start();
  const [g, h] = [await guest(hub, "g"), await guest(hub, "h")];
  await h.say(walking(claimed));
  h.forget();
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    for (let i = 0; i < 6; i += 1) await g.say(walking(claimed, { round: { id: "game", runs: true, said: "x".repeat(32 * 1024) } }));
  } finally {
    clock.mockRestore();
  }
  const rounds = h.of("presence").map(({ presence: { activity } }) => activity.kind === "idle" && activity.walk?.round !== undefined);
  expect(rounds).toEqual([true, true, true, false, false, false]);
});

test("a guest sees people in the walk and the meeting, never who is only looking, an account's id or an email address", async () => {
  const { hub, a } = await start();
  const b = await member(hub, jordan, "b", "jordan@example.com");
  const g = await guest(hub, "g");
  g.forget();
  await a.say({ type: "presence", presence: { actor: avery, activity: { kind: "working", note: "Private client meeting" } } });
  await b.say(idle(jordan));
  expect(g.heard).toEqual([]);
  await b.say(walking(jordan));
  // Not walking themselves, so nobody's position either.
  expect(g.heard).toEqual([]);
  await g.say(walking(claimed));
  await b.say(walking({ ...jordan, name: "jordan@example.com" }));
  expect(g.of("presence").map((m) => m.presence.actor)).toEqual([{ id: "b", kind: "human", name: "jordan" }]);
  await b.say(idle(jordan));
  expect(g.of("left")).toEqual([{ type: "left", connectionId: "b" }]);
  await b.say({ type: "meeting", act: { kind: "join", start: true } });
  await g.say({ type: "meeting", act: { kind: "join", start: false } });
  await a.say({ type: "meeting", act: { kind: "join", start: false } });
  const said = JSON.stringify(g.heard);
  for (const secret of [avery.id, jordan.id, "example.com"]) expect(said).not.toContain(secret);
  // The room's key is what lets them hear and be heard.
  const state = g.of("meeting").map((m) => m.event).find((e) => e.kind === "state");
  expect(state).toMatchObject({ canEnd: false, voiceKey: { epoch: 1 }, people: [{ id: "b", name: "jordan", actorId: "b" }, { id: "g", name: "Sam", guest: true }] });
});

test("nothing else the hub tells everyone reaches a guest, whatever members do", async () => {
  const { hub, a, head } = await start();
  const g = await guest(hub, "g");
  await a.say({ type: "command", request: { command: { type: "create_level", levelId: "loft", name: "Loft", elevationMm: 9000 }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: "member-edit-0" } });
  const level = (await head()).elements.loft;
  await building();
  g.forget();
  a.forget();
  if (!level) throw new Error("no level");
  await a.say({ type: "command", request: { command: { type: "update_level", levelId: level.id, name: "Vault behind the bar" }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: "member-edit-1" } });
  expect(a.of("outcome")[0]?.outcome).toMatchObject({ status: "committed" });
  await building();
  // The level's name is nothing to them, so not even that something happened.
  expect(g.heard).toEqual([]);
});

test("a guest gets the building once, then what changes in it", async () => {
  const { hub, a, head } = await start();
  const g = await guest(hub, "g");
  const { model } = copyOf(g);
  const full = await head();
  expect(model.modelId).toBe("play");
  expect(model.connections).toEqual([]);
  const terminal = Object.values(full.elements).find((el) => el.kind === "terminal");
  if (!terminal) throw new Error("no terminal");
  expect(model.elements[terminal.id]).toMatchObject({ kind: "terminal" });
  g.forget();
  await a.say({ type: "command", request: { command: { type: "delete_elements", ids: [terminal.id], policy: "cascade" }, actor: avery, baseRevision: full.revision, idempotencyKey: "member-edit-2" } });
  expect(JSON.stringify(a.of("outcome")[0]?.outcome)).toContain('"status":"committed"');
  await building();
  expect(g.of("play_change").flatMap((m) => m.removed)).toContain(terminal.id);
  // Someone who comes in now gets the building without it, and nothing says it was ever there.
  const late = await guest(hub, "late");
  expect(late.of("play_copy")).toHaveLength(1);
  expect(late.of("play_change")).toEqual([]);
  expect(JSON.stringify(copyOf(late))).not.toContain(terminal.id);
});

test("whoever comes in after an edit gets nothing of how it was before, and they all share one copy", async () => {
  const { hub, a, head } = await start();
  await guest(hub, "early");
  let zips = 0;
  const Zip = globalThis.CompressionStream;
  globalThis.CompressionStream = class extends Zip {
    constructor(format: CompressionFormat) {
      super(format);
      zips += 1;
    }
  };
  const edit = async (command: object) => {
    await a.say({ type: "command", request: { command, actor: avery, baseRevision: (await head()).revision, idempotencyKey: `member-edit-at-${(await head()).revision}` } });
    expect(a.of("outcome").at(-1)?.outcome).toMatchObject({ status: "committed" });
    await building();
  };
  try {
    await edit({ type: "create_level", levelId: "loft", name: "Loft", elevationMm: 91234 });
    await edit({ type: "update_level", levelId: "loft", elevationMm: 95678 });
    const [one, two] = [await guest(hub, "one"), await guest(hub, "two")];
    for (const late of [one, two]) {
      expect(late.of("play_change")).toEqual([]);
      const said = JSON.stringify(copyOf(late));
      expect(said).toContain("95678");
      expect(said).not.toContain("91234");
    }
    expect(zips).toBe(1);
  } finally {
    globalThis.CompressionStream = Zip;
  }
});

test("what the view guests start in hides goes nowhere: not in the copy, not in a change, not when a member uses it", async () => {
  const { hub, a, head } = await start(false);
  const part = { id: "folding-screen" };
  const edit = async (command: object) => {
    await a.say({ type: "command", request: { command, actor: avery, baseRevision: (await head()).revision, idempotencyKey: `member-edit-at-${(await head()).revision}` } });
    const { outcome } = a.of("outcome").at(-1) ?? {};
    if (outcome?.status !== "committed") throw new Error(JSON.stringify(outcome));
    await building();
  };
  const hide = (hiddenElementIds: string[]) => edit({ type: "set_view_properties", viewId: "walk", props: { hiddenElementIds } });
  await edit({ type: "create_level", levelId: "loft", name: "Loft", elevationMm: 9000 });
  await edit({ type: "create_element", elementId: part.id, kind: "wall", levelId: "loft", size: { thicknessMm: 100 }, placement: { kind: "line", start: { x: 90_000, y: 0 }, end: { x: 92_000, y: 0 } } });
  await edit({ type: "create_view", viewId: "walk", name: "Walk", viewType: "three_d", props: { cropView: false } });
  await hub.openToGuests({ ...link, startViewId: "walk" });
  const early = await guest(hub, "early");
  const use = walking(avery, { action: { id: part.id, use: "door", value: 1, seq: 1, reached: [{ id: part.id, use: "door", value: 1 }] }, states: [{ id: part.id, use: "door", value: 1 }] });
  // Only someone who is walking hears others walk.
  await early.say(walking(claimed));
  await a.say(use);
  expect(JSON.stringify(early.of("presence"))).toContain(part.id);
  await hide([part.id]);
  expect(early.of("play_change").flatMap((m) => m.removed)).toEqual([part.id]);
  // They have been told it is gone. From here on there is nothing to say about it.
  early.forget();
  const late = await guest(hub, "late");
  expect(JSON.stringify(copyOf(late))).not.toContain(part.id);
  await late.say(walking(claimed));
  early.forget();
  await a.say(use);
  await edit({ type: "move_elements", ids: [part.id], delta: { x: 300, y: 0 } });
  for (const one of [early, late]) {
    expect(one.of("presence").length).toBeGreaterThan(0);
    expect(JSON.stringify(one.heard)).not.toContain(part.id);
  }
  await hide([]);
  for (const one of [early, late]) expect(one.of("play_change").flatMap((m) => m.put.map((el) => el.id))).toContain(part.id);
});

test("a game saved while guests are in brings them what its view shows, and takes it along when it goes", async () => {
  const { hub, a, head } = await start(false);
  const edit = async (command: object) => {
    await a.say({ type: "command", request: { command, actor: avery, baseRevision: (await head()).revision, idempotencyKey: `member-edit-at-${(await head()).revision}` } });
    const { outcome } = a.of("outcome").at(-1) ?? {};
    if (outcome?.status !== "committed") throw new Error(JSON.stringify(outcome));
    await building();
  };
  const wall = (elementId: string, x: number) => edit({ type: "create_element", elementId, kind: "wall", levelId: "loft", size: { thicknessMm: 100 }, placement: { kind: "line", start: { x, y: 0 }, end: { x: x + 2000, y: 0 } } });
  await edit({ type: "create_level", levelId: "loft", name: "Loft", elevationMm: 9000 });
  await wall("maze-wall", 90_000);
  await wall("vault-wall", 95_000);
  const props = (hiddenElementIds: string[]) => ({ cropView: false, hiddenElementIds });
  await edit({ type: "create_view", viewId: "walk", name: "Walk", viewType: "three_d", props: props(["maze-wall", "vault-wall"]) });
  await edit({ type: "create_view", viewId: "maze", name: "Maze", viewType: "three_d", props: props(["vault-wall"]) });
  await hub.openToGuests({ ...link, startViewId: "walk" });
  const early = await guest(hub, "early");
  await early.say(walking(claimed));
  expect(JSON.stringify(copyOf(early))).not.toMatch(/maze-wall|vault-wall/);
  early.forget();
  await edit({ type: "set_view_properties", viewId: "maze", props: { walkGame: { version: 1, title: "Find the way out", bindings: { places: { door: { x: 1000, y: 1000, z: 0 } } }, roles: [{ id: "lost", name: "Lost", start: "door" }] } } });
  expect(Object.keys(copyOf(early).model.elements)).toEqual(expect.arrayContaining(["maze", "maze-wall"]));
  // Hidden in every view they have: not in the copy, not in a change, and not when somebody uses it.
  await a.say(walking(avery, { action: { id: "vault-wall", use: "door", value: 1, seq: 1, reached: [] }, states: [{ id: "vault-wall", use: "door", value: 1 }] }));
  await edit({ type: "move_elements", ids: ["vault-wall"], delta: { x: 300, y: 0 } });
  expect(JSON.stringify(copyOf(early))).not.toContain("vault-wall");
  expect(JSON.stringify(early.heard)).not.toContain("vault-wall");
  early.forget();
  await edit({ type: "set_view_properties", viewId: "maze", props: { walkGame: null } });
  expect(Object.keys(copyOf(early).model.elements)).toContain("walk");
  expect(JSON.stringify(copyOf(early))).not.toMatch(/maze/);
});

test("ten people coming in while the building never stops changing share a few packed copies, made one at a time", async () => {
  const { hub, a, head } = await start();
  const now = { packing: 0, most: 0, all: 0 };
  const Zip = globalThis.CompressionStream;
  globalThis.CompressionStream = class extends Zip {
    constructor(format: CompressionFormat) {
      super(format);
      now.all += 1;
      now.packing += 1;
      now.most = Math.max(now.most, now.packing);
      const { writable } = this;
      const writer = writable.getWriter();
      // Every pack takes a while, as a big building's does.
      const slow = new WritableStream({
        write: async (chunk: Uint8Array) => { await wait(120); await writer.write(chunk as Uint8Array<ArrayBuffer>); },
        close: async () => { await writer.close(); now.packing -= 1; },
        abort: async () => { await writer.abort(); now.packing -= 1; },
      });
      Object.defineProperty(this, "writable", { value: slow });
    }
  };
  let editing = true;
  const height = { now: 0 };
  const edits = (async () => {
    await a.say({ type: "command", request: { command: { type: "create_level", levelId: "loft", name: "Loft", elevationMm: 90_000 }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: "busy-edit-0" } });
    while (editing) {
      height.now += 1;
      await a.say({ type: "command", request: { command: { type: "update_level", levelId: "loft", elevationMm: 90_000 + height.now }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: `busy-edit-${height.now}` } });
      await wait(15);
    }
  })();
  try {
    await wait(300);
    const came = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
      await wait(30 * i);
      const one = connect(hub, `busy-${i}`);
      hub.join(one.conn, { actorId: `guest:busy-${i}`, displayName: "Sam", canWrite: false, guest: true });
      const from = height.now;
      await one.say({ type: "hello", actor: claimed, lastRevision: -1, protocol });
      return { one, from };
    }));
    for (let i = 0; i < 400 && came.some(({ one }) => one.of("play_copy").length === 0); i += 1) await wait(10);
    for (const { one, from } of came) {
      const loft = copyOf(one).model.elements[asElementId("loft")];
      // Never how it was before they came.
      expect(loft?.kind === "level" ? loft.elevationMm - 90_000 : -1).toBeGreaterThanOrEqual(from);
    }
    expect(now.most).toBe(1);
    // What was under way when the first came, and one for all who came during it. The rest came during that one.
    expect(now.all).toBeLessThanOrEqual(4);
  } finally {
    editing = false;
    await edits;
    globalThis.CompressionStream = Zip;
  }
});

test("32 people coming in at once make one copy", async () => {
  const { hub, host } = await start(false);
  const reads = jest.spyOn(host.main.sequencer, "head");
  void hub.openToGuests(link);
  let zips = 0;
  const Zip = globalThis.CompressionStream;
  globalThis.CompressionStream = class extends Zip {
    constructor(format: CompressionFormat) {
      super(format);
      zips += 1;
    }
  };
  const all = Array.from({ length: 32 }, (_, i) => {
    const one = connect(hub, `g${i}`);
    hub.join(one.conn, { actorId: `guest:${i}`, displayName: "Sam", canWrite: false, guest: true });
    void one.say({ type: "hello", actor: claimed, lastRevision: -1, protocol });
    return one;
  });
  try { await building(); } finally { globalThis.CompressionStream = Zip; }
  for (const one of all) expect(one.of("play_copy")).toEqual(all[0]?.of("play_copy"));
  expect(copyOf(all[31] ?? connect(hub, "none")).model.modelId).toBe("play");
  expect(reads).toHaveBeenCalledTimes(1);
  expect(zips).toBe(1);
});

test("guests never fill the team's meeting, hear only what is said while they are in it, and stay out once removed", async () => {
  const removed: string[] = [];
  const host = await startHost();
  const { hub } = host.main;
  await hub.openToGuests({ ...link, removed: (id) => { removed.push(id); } });
  expect(await hub.leftOutForGuests()).toEqual({ kinds: {}, fileParts: 0, pictures: 0, sounds: 0, lamps: 0 });
  const a = await member(hub, avery, "a");
  const say = (one: ReturnType<typeof connect>, act: MeetingAct) => one.say({ type: "meeting", act });
  await say(a, { kind: "join", start: true });
  await say(a, { kind: "chat", text: "Before anyone came" });
  const guests = [];
  for (let i = 0; i <= MEETING_MAX_GUESTS; i += 1) {
    const g = await guest(hub, `g${i}`);
    await say(g, { kind: "join", start: false });
    guests.push(g);
  }
  expect(hub.meetingPeople()).toBe(MEETING_MAX_GUESTS + 1);
  const [first, second] = guests;
  const last = guests.at(-1);
  if (!first || !second || !last) throw new Error("no guests");
  expect(last.of("meeting").at(-1)?.event).toMatchObject({ kind: "refused", act: "join", message: expect.stringMatching(/6 places for guests are taken/) });
  expect(JSON.stringify(guests.map((g) => g.heard))).not.toContain("Before anyone came");
  expect(hub.inMeeting("g0")).toBe(true);
  expect(hub.inMeeting(last.id)).toBe(false);
  // A member still gets in, and a guest's freed place goes to whoever asks.
  const b = await member(hub, jordan, "b");
  await say(b, { kind: "join", start: false });
  expect(hub.inMeeting("b")).toBe(true);
  await say(a, { kind: "remove", id: "g0" });
  expect(removed).toEqual(["g0"]);
  await say(last, { kind: "join", start: false });
  expect(hub.inMeeting(last.id)).toBe(true);
  const epochs = second.of("meeting").flatMap((m) => (m.event.kind === "key" ? [m.event.voiceKey.epoch] : []));
  expect(epochs).toEqual([2]);
  hub.closeToGuests("ended");
  expect(hub.meetingPeople()).toBe(2);
  expect(second.heard.at(-1)).toEqual({ type: "denied", reason: GUEST_OUT.ended });
  second.forget();
  await second.say({ type: "heartbeat", lastRevision: 0 });
  await say(a, { kind: "chat", text: "Now we are alone" });
  expect(second.heard.map((m) => m.type)).not.toContain("meeting");
  expect(JSON.stringify(second.heard)).not.toContain("alone");
});

test("a guest's page has the building, every change and everyone in it, and keeps what didn't change through a dropped line", async () => {
  const { hub, a, head } = await start();
  const models: { model: ModelState; start: string | null }[] = [];
  const heard: string[] = [];
  const walkers = new Set<string>();
  const inMeeting = new Set<string>();
  let conn: ReturnType<typeof lineTo> | undefined;
  const page = new GuestClient((text) => { void conn?.say(text); return conn !== undefined; }, {
    onWelcome: (me) => heard.push(`in as ${me.name}`),
    onModel: (model, start) => models.push({ model, start }),
    onPresence: (id, presence) => { walkers.add(id); heard.push(presence ? `${presence.actor.name} walks` : `${id} left`); },
    onMeeting: (message) => {
      if (message.type !== "meeting" || message.event.kind !== "state") return;
      for (const { id } of message.event.people) inMeeting.add(id);
      heard.push(`meeting of ${message.event.people.length}`);
    },
    onProblem: (message) => heard.push(message),
    onOut: (reason) => heard.push(reason),
  });
  function lineTo(id: string) {
    const line = { id, send: (data: string) => page.receive(data) };
    hub.join(line, { actorId: "guest:sam", displayName: "Sam", canWrite: false, guest: true });
    return { line, say: (text: string) => hub.handle(line, text) };
  }
  conn = lineTo("one");
  page.connected();
  await building();
  expect(heard).toEqual(["in as Sam"]);
  const [first] = models;
  if (!first) throw new Error("no building");
  expect(Object.keys(first.model.elements).length).toBeGreaterThan(5);
  const gone = Object.values(first.model.elements).find((el) => el.kind === "terminal");
  if (!gone) throw new Error("no terminal");
  await a.say({ type: "command", request: { command: { type: "delete_elements", ids: [gone.id], policy: "cascade" }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: "member-edit-3" } });
  await building();
  const changed = models.at(-1)?.model;
  expect(changed?.elements[gone.id]).toBeUndefined();
  expect(first.model.elements[gone.id]).toBeDefined();
  await a.say({ type: "meeting", act: { kind: "join", start: true } });
  page.publishPresence({ kind: "idle", walk: pose() });
  expect(page.meet({ kind: "join", start: false })).toBe(true);
  await a.say(walking(avery));
  await settle();
  expect(heard.slice(1)).toEqual(["meeting of 2", "Avery walks"]);
  // The same id in both, or a voice couldn't come from where its person stands.
  expect([...walkers].filter((id) => inMeeting.has(id))).toHaveLength(1);
  // The line drops. The next one sends it all again, and only what differs is new.
  await hub.leave(conn.line);
  page.disconnected();
  conn = lineTo("two");
  page.connected();
  await building();
  const back = models.at(-1)?.model;
  // Once, with the change in it: what was deleted never comes back for a moment.
  expect(models).toHaveLength(3);
  expect(Object.values(back?.elements ?? {}).every((el) => changed?.elements[el.id] === el)).toBe(true);
  hub.closeToGuests("ended");
  expect(heard.at(-1)).toBe(GUEST_OUT.ended);
  expect(page.meet({ kind: "leave" })).toBe(false);
});

test("somebody put out stays out: nothing more on that line is read, as a guest or as a member", async () => {
  // This host lets anyone in as a member who isn't told apart, which is what must not happen to them.
  const host = await startHost();
  const { hub } = host.main;
  const a = await member(hub, avery, "a");
  const g = await guest(hub, "g");
  await g.say(walking(claimed));
  hub.putOut("g", "removed");
  expect(g.heard.at(-1)).toEqual({ type: "denied", reason: GUEST_OUT.removed });
  g.forget();
  a.forget();
  const submit = jest.spyOn(host.main.sequencer, "submit");
  const head = await host.main.store.head();
  await g.say({ type: "hello", actor: claimed, lastRevision: -1, protocol });
  await g.say({ type: "command", request: { command: { type: "create_level", levelId: "loft", name: "Loft", elevationMm: 9000 }, actor: claimed, baseRevision: head.revision, idempotencyKey: "put-out-1" } });
  await g.say(walking(claimed));
  await g.say({ type: "meeting", act: { kind: "join", start: true } });
  // Its line closing says nothing either: everyone heard they left.
  await hub.leave(g.conn);
  await settle();
  expect([g.heard, a.heard]).toEqual([[], []]);
  expect(submit).not.toHaveBeenCalled();
  expect(hub.connectionCount()).toBe(1);
});

test("a guest whose line falls behind gets the building afresh once it catches up, never a part of what changed", async () => {
  const { hub, a, head } = await start();
  const g = await guest(hub, "g");
  g.forget();
  const taken = Object.values((await head()).elements).filter((el) => el.kind === "terminal");
  const remove = async (id: string, key: string) => {
    await a.say({ type: "command", request: { command: { type: "delete_elements", ids: [asElementId(id)], policy: "cascade" }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: key } });
    await building();
  };
  const [first, second] = taken;
  if (!first || !second) throw new Error("two terminals, please");
  g.slow.bytes = 8 * 1024 * 1024;
  await remove(first.id, "behind-1");
  await g.say({ type: "heartbeat", lastRevision: 0 });
  await building();
  expect(g.heard.map((m) => m.type)).toEqual(["head"]);
  g.slow.bytes = 0;
  await remove(second.id, "behind-2");
  // Still not told of one change without the other.
  expect(g.of("play_change")).toEqual([]);
  await g.say({ type: "heartbeat", lastRevision: 0 });
  await building();
  const last = new Set(Object.keys(copyOf(g).model.elements));
  for (const change of g.of("play_change")) for (const id of change.removed) last.delete(id);
  expect([last.has(first.id), last.has(second.id)]).toEqual([false, false]);
  expect(last.size).toBeGreaterThan(5);
});

test("guests hear how long the link has left as they come in, and again when it is kept open", async () => {
  const { hub } = await startHost().then((host) => host.main);
  let left = 60_000;
  await hub.openToGuests({ ...link, endsInMs: () => left });
  expect(hub.membersHere()).toBe(false);
  await member(hub, avery, "a");
  expect(hub.membersHere()).toBe(true);
  const g = await guest(hub, "g");
  left = 7_200_000;
  hub.guestsKept();
  expect(g.of("guest_link").map((m) => m.endsInMs)).toEqual([60_000, 7_200_000]);
});

test("nothing is worked out for guests while nobody may come in", async () => {
  const { hub, a, head, host } = await start(false);
  const reads = jest.spyOn(host.main.sequencer, "head");
  const edit = async (key: string) => {
    await a.say({ type: "command", request: { command: { type: "create_level", levelId: key, name: key, elevationMm: 9000 + 100 * Number(key.at(-1)) }, actor: avery, baseRevision: (await head()).revision, idempotencyKey: `edit-${key}` } });
    expect(a.of("outcome").at(-1)?.outcome).toMatchObject({ status: "committed" });
    reads.mockClear();
    await building();
    return reads.mock.calls.length;
  };
  expect(await edit("loft-1")).toBe(0);
  await hub.openToGuests(link);
  expect(await edit("loft-2")).toBeGreaterThan(0);
  hub.closeToGuests("ended");
  expect(await edit("loft-3")).toBe(0);
});

test("a link that closes while the building is being made leaves nothing behind, and one opened again meanwhile makes it once", async () => {
  const { host } = await start(false);
  const model = await host.main.store.head();
  const reads: (() => void)[] = [];
  const head = () => new Promise<ModelState>((resolve) => { reads.push(() => resolve(model)); });
  const copies = new PlayCopies({ head, changed: () => {}, replaced: () => {} });
  const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
  /** What became of it, without waiting for one that never ends. */
  const ending = (work: Promise<unknown>) => {
    const end = { is: "waiting" };
    work.then(() => { end.is = "done"; }, (err: unknown) => { end.is = err instanceof GuestsClosed ? "closed" : String(err); });
    return end;
  };

  const waiting = [ending(copies.open(null)), ending(copies.current()), ending(copies.leftOut())];
  expect(reads).toHaveLength(1);
  copies.close();
  reads[0]?.();
  await building();
  expect(waiting.map((w) => w.is)).toEqual(["closed", "closed", "closed"]);
  copies.edited([Object.keys(model.elements)[0] ?? ""], 0);
  await building();
  expect(reads).toHaveLength(1);
  expect(ending(copies.current())).toEqual({ is: "waiting" });
  expect(reads).toHaveLength(1);

  // Closed and opened again before the first read answers: the old one ends, and everyone gets the new one.
  const before = ending(copies.open(null));
  copies.close();
  const after = [ending(copies.open(null)), ending(copies.current())];
  expect(reads).toHaveLength(3);
  reads[1]?.();
  await building();
  expect([before.is, ...after.map((w) => w.is)]).toEqual(["waiting", "waiting", "waiting"]);
  reads[2]?.();
  await building();
  expect([before.is, ...after.map((w) => w.is)]).toEqual(["done", "done", "done"]);
  expect(reads).toHaveLength(3);

  // Closed while it is being packed.
  copies.restart();
  const packing = ending(copies.current());
  reads[3]?.();
  await copies.leftOut();
  copies.close();
  await building();
  expect(packing.is).toBe("closed");
  expect(reads).toHaveLength(4);
  expect(quiet).not.toHaveBeenCalled();
  quiet.mockRestore();
});

test("losing the saved arrival view on a branch replacement cannot expose a default copy", async () => {
  const { a, head } = await start(false);
  const original = await head();
  const command = { type: "create_view", viewId: "guest-start", name: "Guest", viewType: "three_d", props: { cropView: false } };
  await a.say({ type: "command", request: { command, actor: avery, baseRevision: original.revision, idempotencyKey: "save-guest-start" } });
  expect(a.of("outcome").at(-1)?.outcome.status).toBe("committed");
  let model = await head();
  const copies = new PlayCopies({ head: () => Promise.resolve(model), changed: () => {}, replaced: () => {} });
  // The one the model has for guests, which the link is then for.
  expect(await copies.open(null)).toBe("guest-start");
  expect(copies.has("guest-start")).toBe(true);
  model = original;
  copies.restart();
  await expect(copies.current()).rejects.toBeInstanceOf(GuestViewUnavailable);
  await expect(copies.names("unavailable")).resolves.toBe(false);
  copies.close();
  await copies.open(null);
  expect((await copies.current()).pieces.length).toBeGreaterThan(0);
  copies.close();
});

test("closing after a cached read cannot pack the old building for a reopened link", async () => {
  const { host } = await start(false);
  let model = await host.main.store.head();
  const copies = new PlayCopies({ head: () => Promise.resolve(model), changed: () => {}, replaced: () => {} });
  await copies.open(null);
  const pending = copies.current();
  copies.close();
  await expect(pending).rejects.toBeInstanceOf(GuestsClosed);

  model = { ...model, revision: (model.revision + 1) as ModelState["revision"] };
  await copies.open(null);
  const { pieces } = await copies.current();
  expect(pieces.length).toBeGreaterThan(0);
  for (const text of pieces) expect(JSON.parse(text)).toMatchObject({ revision: model.revision });
  copies.close();
});

test("edits while the copy is being packed, and one that can't be followed, still leave a guest with the building as it is", async () => {
  const { host } = await start();
  const read = await host.main.store.head();
  const level: Extract<ModelState["elements"][string], { kind: "level" }> = { id: asElementId("attic"), kind: "level", name: "Attic", elevationMm: 9000, version: 1, authoredRev: {} };
  let model: ModelState = { ...read, elements: { ...read.elements, [level.id]: level } };
  const put = (next: object) => { model = { ...model, revision: (model.revision + 1) as ModelState["revision"], elements: { ...model.elements, [level.id]: { ...level, ...next } } }; };
  const told: string[] = [];
  let replaced = 0;
  const copies = new PlayCopies({ head: () => Promise.resolve(model), changed: (text) => told.push(text), replaced: () => { replaced += 1; } });
  /** What someone who comes in now ends up with. */
  const levelNow = async (): Promise<unknown> => {
    const { pieces, since } = await copies.current();
    const bytes = pieces.map((text) => Buffer.from((JSON.parse(text) as { data: string }).data, "base64"));
    const { elements } = (JSON.parse(gunzipSync(Buffer.concat(bytes)).toString()) as PlayCopyText).model as { elements: Record<string, unknown> };
    for (const text of since) for (const el of (JSON.parse(text) as { put: { id: string }[] }).put) elements[el.id] = el;
    return elements[level.id];
  };
  await copies.open(null);

  const packing = levelNow();
  put({ elevationMm: 9211 });
  copies.edited([level.id], 0);
  await packing;
  await building();
  expect(await levelNow()).toMatchObject({ elevationMm: 9211 });
  expect(told).toHaveLength(1);
  expect(replaced).toBe(0);

  const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
  let fails = 1;
  put({});
  Object.defineProperty(model.elements[level.id]!, "elevationMm", { enumerable: true, get() { if (fails-- > 0) throw new Error("not this time"); return 9222; } });
  copies.edited([level.id], 0);
  await building();
  expect(replaced).toBe(1);
  expect(await levelNow()).toMatchObject({ elevationMm: 9222 });
  expect(quiet).toHaveBeenCalledTimes(1);
  quiet.mockRestore();
  copies.close();
});
