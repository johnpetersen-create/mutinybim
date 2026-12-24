/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, VIEW_WALK_GAME_FEATURE, asRevision, type Command, type WalkGame } from "@permitzip/bim-kernel";
import { clientProtocol, InMemoryBranchHost, PROTOCOL_FEATURES, serverProtocol } from "../src";

test("a page from before walk games holds back saving one until it leaves", async () => {
  const host = await InMemoryBranchHost.start({ modelId: "game", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const { store, hub, sequencer } = host.main;
  const actor = { id: "a", name: "Avery", kind: "human" as const };
  const send = async (command: Command, idempotencyKey: string) => sequencer.submit({ actor, command, idempotencyKey, baseRevision: (await store.head()).revision });
  const walkGame: WalkGame = {
    version: 1, title: "Round", roles: [{ id: "installer", name: "Installer", start: "door" }],
    bindings: { places: { door: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } },
    objectives: [{ id: "there", label: "Get there", role: "installer", kind: "reach", at: "end" }],
  };
  expect(PROTOCOL_FEATURES.viewsWalkGame).toBe(VIEW_WALK_GAME_FEATURE);
  const protocol = clientProtocol();
  expect(protocol.features).toContain(VIEW_WALK_GAME_FEATURE);
  expect(serverProtocol().features).toContain(VIEW_WALK_GAME_FEATURE);
  const viewId = "game-view";
  expect(await send({ type: "create_3d_view", viewId, name: "Hall" }, "view")).toMatchObject({ status: "committed" });
  const old = { id: "older-page", send: () => undefined };
  hub.join(old, { actorId: "reader", canWrite: false });
  const save: Command = { type: "set_view_properties", viewId, props: { walkGame } };
  try {
    await hub.handle(old, JSON.stringify({ type: "hello", actor: { ...actor, id: "reader" }, lastRevision: -1, protocol: { ...protocol, features: protocol.features.filter((f) => f !== VIEW_WALK_GAME_FEATURE) } }));
    expect(await send(save, "too-early")).toMatchObject({ status: "rejected" });
  } finally {
    hub.leave(old);
  }
  expect(await send(save, "saved")).toMatchObject({ status: "committed" });
  expect((await store.head()).elements[viewId]).toMatchObject({ props: { walkGame } });
});
