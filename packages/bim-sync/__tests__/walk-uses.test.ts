/**
 * @jest-environment node
 *
 * People on different versions in one walk: what each still sees of what the other uses.
 */
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { z } from "zod";
import { MAX_WALK_STATES, presenceSchema, PROTOCOL_FEATURES, PROTOCOL_VERSION, SERVER_FEATURES, SyncClient, walkUseMessage, type ClientMessage, type Presence, type WalkInteraction, type WalkRoundMessage } from "../src";
import { avery } from "./support/b8-branch-host";

/** The form as version 1.25 read it, copied so a change here can't move it. */
const oldAction = z.object({
  id: z.string().trim().min(1).max(200),
  kind: z.enum(["door", "thermostat", "part"]),
  use: z.string().min(1).max(64).optional(),
  value: z.number().finite(),
  seq: z.number().int().nonnegative(),
}).refine(a => a.kind === "part" ? a.use !== undefined && Number.isInteger(a.value) && a.value >= 0 && a.value < 128
  : a.kind === "door" ? a.value === 0 || a.value === 1 : a.value >= 32 && a.value <= 120);
const oldWalk = z.object({ x: z.number(), y: z.number(), z: z.number(), yaw: z.number(), pitch: z.number(), eyeHeight: z.number(), action: oldAction.optional() });

const pose = { x: 4, y: 0, z: -8, yaw: 1.6, pitch: -.2, eyeHeight: 1.65 };
const presence = (walk: object) => presenceSchema.safeParse({ actor: avery, activity: { kind: "idle", walk: { ...pose, ...walk } } });
const states = [{ id: "door-1", use: "door", value: 1 }];

it("says what the old form had room for in that form, and anything else by element, use and value", () => {
  const door = walkUseMessage({ id: "d", use: "door", value: 1, seq: 1 }, false);
  const dial = walkUseMessage({ id: "t", use: "thermostat", value: 73, seq: 2 }, false);
  const part = walkUseMessage({ id: "p", use: "leaf", value: 0, seq: 3 }, true);
  for (const action of [door, dial, part]) {
    expect(oldAction.parse(action)).toMatchObject({ id: action.id, value: action.value });
    expect(presence({ action }).success).toBe(true);
  }
  expect([door.kind, dial.kind, part.kind]).toEqual(["door", "thermostat", "part"]);
  // A part's own use named "door" is still a part's.
  expect(walkUseMessage({ id: "p", use: "door", value: 1, seq: 4 }, true).kind).toBe("part");
  const newer = [
    walkUseMessage({ id: "b", use: "elec.breaker", value: 1, seq: 5 }, false),
    walkUseMessage({ id: "t", use: "thermostat", value: 20.5, seq: 6 }, false),
    walkUseMessage({ id: "d", use: "door", value: 2, seq: 7 }, false),
    walkUseMessage({ id: "p", use: "dial", value: -4.5, seq: 8 }, true),
  ];
  for (const action of newer) {
    expect(action.kind).toBeUndefined();
    expect(oldAction.safeParse(action).success).toBe(false);
    expect(presence({ action }).success).toBe(true);
  }
  expect(presence({ action: { id: "b", value: 1, seq: 1 } }).success).toBe(false);
});

it("still reads what an older version sends", () => {
  for (const action of [{ id: "d", kind: "door", value: 1, seq: 0 }, { id: "t", kind: "thermostat", value: 72, seq: 0 }, { id: "p", kind: "part", use: "leaf", value: 2, seq: 0 }]) {
    expect(presence({ action }).data?.activity).toMatchObject({ walk: { action } });
  }
});

it("bounds what a joiner is told, and an older hub passes the walker on without it", () => {
  expect(presence({ states }).data?.activity).toMatchObject({ walk: { states } });
  expect(presence({ states: Array.from({ length: MAX_WALK_STATES + 1 }, () => states[0]) }).success).toBe(false);
  expect(presence({ states: [{ id: "d", value: 1 }] }).success).toBe(false);
  expect(oldWalk.parse({ ...pose, states })).toEqual(pose);
});

it("says where a use left the things it reaches, within what one message holds, and never to an older server", () => {
  const press = { id: "button", use: "press", value: 1, seq: 9 };
  const action = walkUseMessage(press, true, states);
  expect(action).toEqual({ kind: "part", ...press, reached: states });
  expect(presence({ action }).data?.activity).toMatchObject({ walk: { action } });
  expect(walkUseMessage(press, true)).not.toHaveProperty("reached");
  expect(walkUseMessage(press, true, Array.from({ length: MAX_WALK_STATES + 1 }, () => ({ id: "d", use: "door", value: 1 })))).not.toHaveProperty("reached");
  expect(sentTo(SERVER_FEATURES, { action })).toEqual({ kind: "idle", walk: { ...pose, action } });
  expect(sentTo(SERVER_FEATURES.filter((f) => f !== PROTOCOL_FEATURES.walkUses), { action })).toEqual({ kind: "idle", walk: { ...pose, action: { kind: "part", ...press } } });
});

function sentTo(features: readonly string[], walk: { action?: WalkInteraction; states?: typeof states; round?: WalkRoundMessage; orderedWalk?: true; history?: WalkInteraction[] }): Presence["activity"] {
  const sent: ClientMessage[] = [];
  const client = new SyncClient({ send: data => void sent.push(JSON.parse(data)), close: () => {} }, avery, {}, 60_000, { modelId: "m", meter: null });
  client.opened();
  client.receive(JSON.stringify({ type: "welcome", protocol: { version: PROTOCOL_VERSION, features }, model: { modelId: "m", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS } }));
  client.publishPresence({ kind: "idle", walk: { ...pose, ...walk } });
  client.dispose();
  const last = sent.findLast(m => m.type === "presence");
  if (last?.type !== "presence") throw new Error("nothing was sent");
  return last.presence.activity;
}

it("sends an older hub nothing it would refuse, so the walker is never lost over an action", () => {
  const breaker = { id: "b", use: "elec.breaker", value: 1, seq: 1 };
  const door = { id: "d", kind: "door" as const, use: "door", value: 1, seq: 2 };
  const old = SERVER_FEATURES.filter(f => f !== PROTOCOL_FEATURES.walkUses);
  expect(sentTo(SERVER_FEATURES, { action: breaker, states })).toEqual({ kind: "idle", walk: { ...pose, action: breaker, states } });
  expect(sentTo(old, { action: breaker, states })).toEqual({ kind: "idle", walk: pose });
  const round = { id: "view", said: "may I come in" };
  expect(sentTo(SERVER_FEATURES, { round })).toEqual({ kind: "idle", walk: { ...pose, round } });
  expect(sentTo(SERVER_FEATURES.filter(f => f !== PROTOCOL_FEATURES.walkRound), { action: breaker, round })).toEqual({ kind: "idle", walk: { ...pose, action: breaker } });
  expect(sentTo([], { round })).toEqual({ kind: "idle", walk: pose });
  expect(sentTo(old, { action: door, states })).toEqual({ kind: "idle", walk: { ...pose, action: door } });
});

it("keeps ordered history and stamp in the new wire, but not an older hub", () => {
  const action = { ...walkUseMessage({id:"p",use:"key",value:1,seq:2}, true), order: {at:1000,origin:"one",seq:2} };
  const walk = { orderedWalk: true as const, action, history: [action], states: [{id:"p",use:"key",value:1,ordered:true as const}] };
  const parsed = presence(walk);
  expect(parsed.data?.activity).toMatchObject({walk});
  expect(presence({action: {...action,order:{...action.order,seq:1}}}).success).toBe(false);
  expect(presence({history: Array.from({length:5},()=>action)}).data?.activity).not.toMatchObject({walk:{history:expect.anything()}});
  expect(sentTo(SERVER_FEATURES, walk)).toMatchObject({walk});
  const old = sentTo(SERVER_FEATURES.filter((f) => f !== PROTOCOL_FEATURES.walkOrderedUses), walk);
  expect(old).not.toMatchObject({walk:{history:expect.anything()}});
  expect(old).toMatchObject({walk:{action:{id:"p",use:"key",value:1,seq:2},states:[{id:"p",use:"key",value:1}]}});
  expect(old).not.toMatchObject({walk:{action:{order:expect.anything()}}});
});


it("retains bounded elapsed time only in ordered greetings and still accepts old greetings", () => {
  const action = { id: "p", use: "press", value: 1, seq: 1, order: { at: 1000, origin: "first", seq: 1 } };
  const aged = { ...action, elapsedMs: 10000 };
  const history = [action, aged];
  expect(presence({ history }).data?.activity).toMatchObject({ walk: { history } });
  expect(presence({ action: aged }).success).toBe(false);
  for (const elapsedMs of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
    expect(presence({ history: [{ ...action, elapsedMs }] }).data?.activity).not.toMatchObject({ walk: { history: expect.anything() } });
  }
});

it("keeps the capability marker on a pose even without a greeting, and strips it on older hubs", () => {
  expect(presence({ orderedWalk:true }).data?.activity).toMatchObject({walk:{orderedWalk:true}});
  expect(sentTo(SERVER_FEATURES, { orderedWalk:true })).toMatchObject({walk:{orderedWalk:true}});
  expect(sentTo(SERVER_FEATURES.filter(f => f !== PROTOCOL_FEATURES.walkOrderedUses), { orderedWalk:true })).toEqual({kind:"idle",walk:pose});
});
