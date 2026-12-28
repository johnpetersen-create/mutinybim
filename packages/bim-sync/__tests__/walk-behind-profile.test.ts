/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, VIEW_WALK_BEHIND_FEATURE, VIEW_WALK_WEAR_FEATURE, asRevision, lowerWalkBehindForOlderPeer, lowerWalkWearForOlderPeer, toDocumentRecord, walkProfileSchema, type Actor, type Command, type ViewElement, type Changeset } from "@permitzip/bim-kernel";
import { clientProtocol, InMemoryBranchHost, PROTOCOL_FEATURES, serverProtocol, type ServerMessage } from "../src";

const a: Actor = { id: "avery", name: "Avery", kind: "human" };
const b: Actor = { id: "jordan", name: "Jordan", kind: "human" };
const legacyProfile = { eyeHeightMm: 1200, bandsMm: [50, 740], maxStepMm: 13 };
const walk = { x: 4, y: 0, z: -8, yaw: 1.6, pitch: -.2, eyeHeight: 1.2 };

function profile(el: unknown) {
  return (el as ViewElement | null | undefined)?.props?.walkProfile;
}

it("leaves an older page no walk profile when the entry camera was all it said", () => {
  const props = { level: "Level 1", walkProfile: { startBehind: true } };
  const view = { id: "v", kind: "view", props } as unknown as ViewElement;
  expect(lowerWalkBehindForOlderPeer(view)).toEqual({ ...view, props: { level: "Level 1" } });
  expect(profile(lowerWalkBehindForOlderPeer({ ...view, props: { ...props, walkProfile: { ...legacyProfile, startBehind: true } } } as ViewElement))).toEqual(legacyProfile);
});

it("leaves an older page no walk profile when who people look like was all it said", () => {
  const view = { id: "v", kind: "view", props: { level: "Level 1", walkProfile: { wear: ["people.vest-man"] } } } as unknown as ViewElement;
  expect(lowerWalkWearForOlderPeer(view)).toEqual({ ...view, props: { level: "Level 1" } });
});

it.each([
  { field: "startBehind", value: true, bad: "true", feature: VIEW_WALK_BEHIND_FEATURE, listed: PROTOCOL_FEATURES.viewsWalkBehind },
  { field: "wear", value: ["people.vest-man"], bad: "people.vest-man", feature: VIEW_WALK_WEAR_FEATURE, listed: PROTOCOL_FEATURES.viewsWalkWear },
])("holds back a new $field while older pages are present, lowers the saved one for a late old page and keeps both walking", async ({ field, value, bad, feature, listed }) => {
  const host = await InMemoryBranchHost.start({ modelId: "walk", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const { store, hub, sequencer } = host.main;
  expect(listed).toBe(feature);
  expect(clientProtocol().features).toContain(feature);
  expect(serverProtocol().features).toContain(feature);
  const fresh = clientProtocol();
  const old = { ...fresh, features: fresh.features.filter((f) => f !== feature) };
  const ka: ServerMessage[] = [], kb: ServerMessage[] = [];
  const ca = { id: "new-page", send: (data: string) => ka.push(JSON.parse(data) as ServerMessage) };
  const cb = { id: "old-page", send: (data: string) => kb.push(JSON.parse(data) as ServerMessage) };
  const hello = (conn: typeof ca, actor: Actor, protocol: typeof fresh) => hub.handle(conn, JSON.stringify({ type: "hello", actor, lastRevision: -1, protocol }));
  const send = async (command: Command, idempotencyKey: string) => sequencer.submit({ actor: a, command, idempotencyKey, baseRevision: (await store.head()).revision });
  const saved = { ...legacyProfile, [field]: value };
  const create: Command = { type: "create_3d_view", viewId: "walk-view", name: "Walk", walkProfile: saved };
  hub.join(ca, { actorId: a.id, canWrite: true });
  await hello(ca, a, fresh);
  hub.join(cb, { actorId: b.id, canWrite: true });
  await hello(cb, b, old);
  try {
    expect(await send(create, "early")).toMatchObject({ status: "rejected" });
    hub.leave(cb);
    expect(await send(create, "saved")).toMatchObject({ status: "committed" });
    expect(profile((await store.head()).elements["walk-view"])).toEqual(saved);
    hub.join(cb, { actorId: b.id, canWrite: true });
    await hello(cb, b, old);
    const welcome = kb.filter((m): m is Extract<ServerMessage, { type: "welcome" }> => m.type === "welcome").at(-1);
    expect(profile(welcome?.model.elements["walk-view"])).toEqual(legacyProfile);
    expect(walkProfileSchema.safeParse({ ...legacyProfile, [field]: bad }).success).toBe(false);
    const camera = ((await store.head()).elements["walk-view"] as ViewElement).props!.camera3d!;
    const aim: Command = { type: "set_3d_view_camera", viewId: "walk-view", camera: { ...camera, fovDeg: 70 } };
    expect(await send({ ...aim, walkProfile: legacyProfile }, "lost-flag")).toMatchObject({ status: "rejected" });
    expect(await send(aim, "unrelated")).toMatchObject({ status: "committed" });
    expect(profile((await store.head()).elements["walk-view"])).toEqual(saved);
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    const latest = (messages: ServerMessage[]): Changeset | undefined => messages.filter((m): m is Extract<ServerMessage, { type: "changeset" }> => m.type === "changeset").at(-1)?.changeset;
    expect(profile(latest(kb)?.elements.find((e) => e.id === "walk-view"))).toEqual(legacyProfile);
    expect(profile(latest(kb)?.before?.["walk-view"])).toEqual(legacyProfile);
    expect(profile(latest(ka)?.elements.find((e) => e.id === "walk-view"))).toEqual(saved);

    const revision = (await store.head()).revision;
    for (const conn of [ca, cb]) {
      await hub.handle(conn, JSON.stringify({ type: "undo_history", requestId: "read", revision }));
      await hub.handle(conn, JSON.stringify({ type: "state_at", requestId: "at", model: "main", ids: ["walk-view", "absent"], revision }));
    }
    for (const messages of [ka, kb]) {
      const history = messages.find((m) => m.type === "undo_history_result");
      const at = messages.find((m) => m.type === "state_at_result");
      if (history?.type !== "undo_history_result" || at?.type !== "state_at_result") throw Error("Missing history");
      expect(at.elements["absent"]).toBeNull();
      const got = [profile(history.changesets[0]?.before?.["walk-view"]),
        profile(history.changesets[0]?.elements.find((el) => el.id === "walk-view")),
        profile(at.elements["walk-view"])];
      const wanted = messages === ka ? saved : legacyProfile;
      expect(profile((await store.head()).elements["walk-view"])).toEqual(saved);
      expect(got).toEqual([wanted, wanted, wanted]);
    }
    const presence = (actor: Actor, x: number) => JSON.stringify({ type: "presence", presence: { actor, activity: { kind: "idle", walk: { ...walk, x } } } });
    await hub.handle(ca, presence(a, 4));
    await hub.handle(cb, presence(b, 6));
    await hub.handle(ca, presence(a, 8));
    expect(ka).toContainEqual({ type: "presence", connectionId: cb.id, presence: { actor: b, activity: { kind: "idle", walk: { ...walk, x: 6 } } } });
    expect(kb).toContainEqual({ type: "presence", connectionId: ca.id, presence: { actor: a, activity: { kind: "idle", walk: { ...walk, x: 8 } } } });
    expect((await store.head()).revision).toBe(revision);

    // Either page renames the view, then undoes it from the copy it was sent, as the editor does.
    const view = async () => (await store.head()).elements["walk-view"] as ViewElement;
    const renameAndUndo = async (conn: typeof ca, actor: Actor, messages: ServerMessage[]) => {
      const command = async (command: Command, idempotencyKey: string) =>
        hub.handle(conn, JSON.stringify({ type: "command", request: { actor, command, idempotencyKey, baseRevision: (await store.head()).revision } }));
      const before = toDocumentRecord(latest(messages)!.elements.find((e) => e.id === "walk-view")!);
      await command({ type: "rename_view", viewId: "walk-view", name: `${actor.name}'s walk` }, `${actor.id}-rename`);
      expect(await view()).toMatchObject({ name: `${actor.name}'s walk`, props: { walkProfile: saved } });
      await command({ type: "restore_document_elements", items: [{ elementId: "walk-view", before, expectedVersion: (await view()).version }] }, `${actor.id}-undo`);
      for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
      expect(profile(await view())).toEqual(saved);
      return messages.find((m) => m.type === "outcome" && m.idempotencyKey === `${actor.id}-undo`);
    };
    expect(await renameAndUndo(ca, a, ka)).toMatchObject({ outcome: { status: "committed" } });
    expect((await view()).name).toBe("Walk");
    // The older page's copy has no entry camera, so its undo would take the setting away: refused, in words.
    expect(await renameAndUndo(cb, b, kb)).toMatchObject({ outcome: { status: "rejected", error: { message: expect.stringContaining("Update") } } });
  } finally {
    hub.leave(cb);
    hub.leave(ca);
  }
});
