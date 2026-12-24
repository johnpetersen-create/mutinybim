// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  bounceSpeedMps, commandSchema, DEFAULT_SETTINGS, DEFAULT_WALKER_BODY, VIEW_WALK_COURSE_FEATURE, VIEW_WALKER_FEATURE, asRevision, planCommit,
  toDocumentRecord, walkerBody, walkProfileNeedsWalker, walkProfileSchema, withUpgradePolicy, type ModelState, type WalkProfile,
} from "../src";

const first: WalkProfile = { eyeHeightMm: 1200, bandsMm: [50, 740], maxStepMm: 13 };
const initial: ModelState = { modelId: "walk", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function save(head: ModelState, command: unknown, supports = true): ModelState {
  const decision = withUpgradePolicy((f) => f === VIEW_WALK_COURSE_FEATURE || (supports && f === VIEW_WALKER_FEATURE), () => planCommit(head, [], {
    actor: { id: "a", name: "Avery", kind: "human" }, idempotencyKey: `walker-${head.revision}`, baseRevision: head.revision, command: commandSchema.parse(command),
  }, () => "2026-12-23T10:00:00.000Z"));
  if (!decision.ok) throw new Error(decision.error.message);
  return decision.model;
}
function view(model: ModelState) {
  const v = model.elements.walk;
  if (v?.kind !== "view" || !v.props?.camera3d) throw new Error("Missing view");
  return { ...v, props: { ...v.props, camera3d: v.props.camera3d } };
}

it("fills in a standing adult for what a view leaves out", () => {
  expect(walkerBody()).toEqual(DEFAULT_WALKER_BODY);
  expect(walkerBody(first)).toEqual({ ...DEFAULT_WALKER_BODY, eyeHeightMm: 1200, maxStepMm: 13 });
  expect(walkerBody({ gravityMmPerSec2: 1620, abilities: { climb: false } })).toEqual({
    ...DEFAULT_WALKER_BODY, gravityMmPerSec2: 1620, abilities: { ...DEFAULT_WALKER_BODY.abilities, climb: false },
  });
});

it("throws a bounce to the same height whatever the gravity", () => {
  for (const g of [undefined, 1620, 24_790]) {
    const v = bounceSpeedMps(2400, g);
    expect((v * v) / (2 * ((g ?? DEFAULT_WALKER_BODY.gravityMmPerSec2) / 1000))).toBeCloseTo(2.4, 6);
  }
});

it("stays bounded and closed", () => {
  for (const bad of [{ gravityMmPerSec2: 0 }, { walkMmPerSec: Infinity }, { sprintMmPerSec: 1e6 }, { radiusMm: 0 }, { abilities: { swim: true } }, { mood: "brisk" }, { bandsMm: [100] }, { bandsMm: [50], maxStepMm: 50 }]) {
    expect(walkProfileSchema.safeParse(bad).success).toBe(false);
  }
  expect(walkProfileSchema.safeParse({ bandsMm: [100, 460] }).success).toBe(true);
});

it("saves what every peer reads as before, and holds the rest back until they all read it", () => {
  expect(walkProfileNeedsWalker(first)).toBe(false);
  for (const more of [{ ...first, walkMmPerSec: 1500 }, { gravityMmPerSec2: 1620 }, { eyeHeightMm: 1200 }]) expect(walkProfileNeedsWalker(more)).toBe(true);
  const create = { type: "create_3d_view", viewId: "walk", name: "Walk" };
  const made = save(initial, { ...create, walkProfile: first }, false);
  const body = { ...first, walkMmPerSec: 1500, abilities: { fly: false } };
  expect(() => save(initial, { ...create, walkProfile: body }, false)).toThrow(/how people walk/);
  const aim = { type: "set_3d_view_camera", viewId: "walk", camera: view(made).props.camera3d };
  expect(() => save(made, { ...aim, walkProfile: body }, false)).toThrow(/how people walk/);
  const kept = save(made, { ...aim, walkProfile: body });
  expect(view(kept).props.walkProfile).toEqual(body);
  // Aiming the camera leaves the body as it is, so an older page may.
  const aimed = save(kept, { ...aim, camera: { ...aim.camera, fovDeg: 70 } }, false);
  expect(view(aimed).props.walkProfile).toEqual(body);
  const cleared = save(aimed, { ...aim, walkProfile: null }, false);
  const restore = { type: "restore_document_elements", items: [{ elementId: "walk", expectedVersion: view(cleared).version, before: toDocumentRecord(view(aimed)) }] };
  expect(() => save(cleared, restore, false)).toThrow(/how people walk/);
  expect(view(save(cleared, restore)).props.walkProfile).toEqual(body);
});

it("holds back what a course's guide wears the same way", () => {
  const checkpoints = [{ label: "In", x: 0, y: 0, z: 0 }, { label: "Out", x: 5000, y: 0, z: 0 }];
  const command = (avatar?: string) => ({ type: "create_3d_view", viewId: "walk", name: "Walk", walkCourse: { version: 1, radiusMm: 500, checkpoints, guide: { name: "Scout", speedMmPerSec: 1000, ...(avatar ? { avatar } : {}) } } });
  expect(() => save(initial, command("robot"), false)).toThrow(/how people walk/);
  expect(() => save(initial, command(), false)).not.toThrow();
  expect(view(save(initial, command("robot"))).props.walkCourse?.guide?.avatar).toBe("robot");
});
