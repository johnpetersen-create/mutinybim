/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { setImmediate as nextTurn } from "node:timers/promises";
import { asRevision, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, SyncHub } from "../src";

async function openHub() {
  const store = new InMemoryCommitStore({
    modelId: "room", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  });
  return new SyncHub(await Sequencer.start(store));
}

async function connect(hub: SyncHub, id: string, { guest = false, yieldAfterWalkJoin = false } = {}) {
  const actor = { kind: "human", name: id, id: "person-" + id };
  const heard: unknown[] = [];
  const conn = { id, ...(yieldAfterWalkJoin && { yieldAfterWalkJoin }), send(text: string) { heard.push(JSON.parse(text)); } };
  hub.join(conn, { actorId: actor.id, displayName: actor.name, canWrite: false, guest: guest || undefined });
  // A legacy client advertises no protocol features.
  await hub.handle(conn, JSON.stringify({ type: "hello", actor, lastRevision: -1 }));
  expect(heard).not.toContainEqual(expect.objectContaining({
    type: "presence", presence: expect.objectContaining({ activity: expect.objectContaining({ walk: expect.anything() }) }),
  }));
  heard.length = 0;
  const frame = (seq?: number) => {
    const walk = seq === undefined ? undefined : { x: seq, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.6,
      action: { id: "entry", kind: "door", value: seq % 2, seq } };
    return { type: "presence", presence: { actor, activity: { kind: "idle", ...(walk && { walk }) } } };
  };
  const notice = (seq?: number) => ({ ...frame(seq), connectionId: id, ...(guest && { guest }) });
  return { conn, heard, notice, say: (seq?: number) => hub.handle(conn, JSON.stringify(frame(seq))) };
}

test.each([false, true])("one busy line leaves others a turn to register (guest sender %s)", async guest => {
  const hub = await openHub();
  if (guest) await hub.openToGuests({ startViewId: null, endsInMs: () => 60_000, removed() {}, closed() {} });
  const sender = await connect(hub, "sender", { guest, yieldAfterWalkJoin: true });
  const present = await connect(hub, "present");
  await present.say(0);
  const arriving = await connect(hub, "arriving");
  const editor = await connect(hub, "editor");
  // As in each host, one TCP read can enqueue several messages before
  // Node polls the socket beside it. Preserve their order on that line.
  const burst = sender.say(0).then(() => sender.say(1)).then(() => sender.say(2));
  const roster = guest ? [] : [sender.notice()];
  expect(present.heard).toEqual([...roster, sender.notice(0)]);
  await nextTurn();
  await Promise.all([arriving.say(0), burst]);
  expect(arriving.heard).toEqual([...roster, sender.notice(1), sender.notice(2)]);
  expect(editor.heard).toEqual([...roster, arriving.notice()]);
  expect(present.heard).toEqual([...roster, sender.notice(0), arriving.notice(), arriving.notice(0), sender.notice(1), sender.notice(2)]);
  const late = await connect(hub, "late");
  await late.say(0);
  expect(late.heard).toEqual([]);
  if (guest) hub.closeToGuests("ended");
});

test.each([false, true])("by default actions drain before next-turn leave (guest sender %s)", async guest => {
  const hub = await openHub();
  if (guest) await hub.openToGuests({ startViewId: null, endsInMs: () => 60_000, removed() {}, closed() {} });
  const sender = await connect(hub, "sender", { guest });
  const present = await connect(hub, "present");
  await present.say(0);
  const burst = sender.say(0).then(() => sender.say(1)).then(() => sender.say(2));
  await nextTurn();
  hub.leave(sender.conn);
  await burst;
  expect(present.heard).toEqual([
    ...(guest ? [] : [sender.notice()]), sender.notice(0), sender.notice(1), sender.notice(2),
    { type: "left", connectionId: sender.conn.id },
  ]);
  if (guest) hub.closeToGuests("ended");
});

test.each(["leave", "revoke"])("a queued action still needs permission after %s during registration", async how => {
  const hub = await openHub();
  const sender = await connect(hub, "sender", { yieldAfterWalkJoin: true });
  const present = await connect(hub, "present");
  await present.say(0);
  const burst = sender.say(0).then(() => sender.say(1));
  await nextTurn();
  if (how === "leave") hub.leave(sender.conn);
  else hub.revoke(sender.conn.id, "No longer a member");
  await burst;
  expect(present.heard).toEqual([sender.notice(), sender.notice(0),
    ...(how === "leave" ? [{ type: "left", connectionId: sender.conn.id }] : [])]);
});
