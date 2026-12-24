// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, VIEW_WALK_COURSE_FEATURE, asRevision, type Command } from "@permitzip/bim-kernel";
import { clientProtocol, InMemoryBranchHost, PROTOCOL_FEATURES, serverProtocol } from "../src";

test("a page missing only walk courses gates edits and history undo until it disconnects", async () => {
  const host = await InMemoryBranchHost.start({
    modelId: "course", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  });
  const { store, hub, sequencer } = host.main;
  const actor = { id: "a", name: "Avery", kind: "human" as const };
  const send = async (command: Command, idempotencyKey: string) =>
    sequencer.submit({ actor, command, idempotencyKey, baseRevision: (await store.head()).revision });
  const course = {
    version: 1, radiusMm: 900, checkpoints: [
      { x: 0, y: 0, z: 0, label: "Start" }, { x: 4000, y: 0, z: 0, label: "Finish" },
    ],
  } as const;
  expect(PROTOCOL_FEATURES.viewsWalkCourse).toBe(VIEW_WALK_COURSE_FEATURE);
  const protocol = clientProtocol();
  expect(protocol.features).toContain(VIEW_WALK_COURSE_FEATURE);
  expect(serverProtocol().features).toContain(VIEW_WALK_COURSE_FEATURE);
  const viewId = "course-view";
  expect(await send({ type: "create_3d_view", viewId, name: "Hall", walkCourse: course }, "create-course")).toMatchObject({ status: "committed" });
  const view = (await store.head()).elements[viewId];
  if (view?.kind !== "view" || !view.props?.camera3d) throw new Error("Missing camera");
  const edit = { type: "set_3d_view_camera", viewId, camera: view.props.camera3d } as const;
  expect(await send({ ...edit, walkCourse: null }, "clear-course")).toMatchObject({ status: "committed" });
  const undo = { type: "undo", revision: (await store.head()).revision } as const;
  const old = { id: "older-page", send: () => undefined };
  const features = protocol.features.filter(f => f !== VIEW_WALK_COURSE_FEATURE);
  hub.join(old, { actorId: "reader", canWrite: false });
  try {
    await hub.handle(old, JSON.stringify({ type: "hello", actor: { ...actor, id: "reader" }, lastRevision: -1, protocol: { ...protocol, features } }));
    expect(hub.everyoneReads(VIEW_WALK_COURSE_FEATURE)).toBe(false);
    expect(hub.everyoneReads(PROTOCOL_FEATURES.viewsFlythrough)).toBe(true);
    expect(await send({ ...edit, walkCourse: course }, "reset-course")).toMatchObject({ status: "rejected" });
    expect(await send(undo, "undo-old")).toMatchObject({ status: "rejected" });
    expect((await store.head()).revision).toBe(undo.revision);
  } finally {
    hub.leave(old);
  }
  expect(await send(undo, "restore-course")).toMatchObject({ status: "committed" });
  expect((await store.head()).elements[viewId]).toMatchObject({ props: { walkCourse: course } });
});
