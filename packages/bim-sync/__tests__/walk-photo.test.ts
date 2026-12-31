// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asRevision, commandSchema, DEFAULT_SETTINGS, playCopy, VIEW_WALK_PHOTO_FEATURE, type WalkPhoto } from "@permitzip/bim-kernel";
import { clientProtocol, InMemoryBranchHost, serverProtocol } from "../src";

const pose = {
  feetMm: { x: 250, y: 110, z: 3000 }, eyeHeightMm: 1650, yawRad: 0, pitchRad: 0,
  fovDeg: 52, flying: false, behind: false, crouched: false,
};
const photo: WalkPhoto = { pose, image: { fileId: "project-image", name: "Framing.png", mime: "image/png" } };
const create = { type: "create_3d_view", viewId: "return", name: "Framing", walkPhoto: photo } as const;

test("the project keeps a photo and a camera together, with no file reference in the guest copy", async () => {
  const host = await InMemoryBranchHost.start({
    modelId: "photo", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  });
  const { store, hub, sequencer } = host.main;
  const actor = { id: "a", name: "Alex", kind: "human" as const };
  const save = (idempotencyKey: string) => sequencer.submit({ actor, command: create, idempotencyKey, baseRevision: asRevision(0) });
  const protocol = clientProtocol();
  expect(protocol.features).toContain(VIEW_WALK_PHOTO_FEATURE);
  expect(serverProtocol().features).toContain(VIEW_WALK_PHOTO_FEATURE);
  const old = { id: "older-page", send: () => undefined };
  hub.join(old, { actorId: "reader", canWrite: false });
  try {
    await hub.handle(old, JSON.stringify({ type: "hello", actor: { ...actor, id: "reader" }, lastRevision: -1,
      protocol: { ...protocol, features: protocol.features.filter(f => f !== VIEW_WALK_PHOTO_FEATURE) } }));
    expect(await save("unsupported")).toMatchObject({ status: "rejected" });
  } finally { hub.leave(old); }
  expect(await save("saved")).toMatchObject({ status: "committed" });
  const model = await store.head();
  expect(model.elements[create.viewId]).toMatchObject({ props: {
    walkPhoto: photo, projection: "perspective", camera3d: {
      eye: { x: 250, y: 110, z: 4650 }, target: { x: 250, y: 4110, z: 4650 }, fovDeg: 52,
    },
  } });
  expect(JSON.stringify(playCopy(model, create.viewId).model)).not.toContain("project-image");
});

test("a photo needs a valid pose and an actual project image or bounded inline picture", () => {
  expect(commandSchema.safeParse(create).success).toBe(true);
  for (const change of [{ pose: { ...pose, pitchRad: 2 } }, { image: { ...photo.image, fileId: undefined, uri: "https://example.org/photo" } },
    { image: { ...photo.image, fileId: undefined } }, { image: { ...photo.image, uri: "data:image/png;base64,Zg==" } }]) {
    expect(commandSchema.safeParse({ ...create, walkPhoto: { ...photo, ...change } }).success).toBe(false);
  }
});
