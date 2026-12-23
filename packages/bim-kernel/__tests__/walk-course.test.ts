// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS, VIEW_WALK_COURSE_FEATURE, applyChangeset, asRevision, canonicalJson, commandSchema,
  planCommit, toDocumentRecord, walkCheckpointReached, walkCourseSchema, withUpgradePolicy,
  type ModelState, type WalkCourse,
} from "../src";

const a = { label: "Entrance", x: 1000, y: -2500, z: 3200 };
const b = { ...a, label: "Finish", x: 6000 };
const course: WalkCourse = {
  version: 1, radiusMm: 500, checkpoints: [a, b], guide: { name: "Guide", speedMmPerSec: 1200 },
};
const create = { type: "create_3d_view", viewId: "route", name: "Gallery", walkCourse: course };
const initial: ModelState = { modelId: "walk", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function save(head: ModelState, command: unknown, supports = true) {
  const decision = withUpgradePolicy(f => supports && f === VIEW_WALK_COURSE_FEATURE, () => planCommit(head, [], {
    actor: { id: "a", name: "Avery", kind: "human" }, idempotencyKey: "course-" + head.revision,
    baseRevision: head.revision, command: commandSchema.parse(command),
  }, () => "2026-12-21T10:00:00.000Z"));
  if (!decision.ok) throw new Error(decision.error.message);
  expect(canonicalJson(applyChangeset(head, decision.changeset))).toBe(canonicalJson(decision.model));
  return decision.model;
}

function view(model: ModelState, id = "route") {
  const v = model.elements[id];
  if (v?.kind !== "view") throw new Error("Missing view");
  return v;
}

test("a checkpoint measures from the foot on its own floor, including the edge", () => {
  expect(walkCheckpointReached(a, { x: 1300, y: -2100, z: 3700 }, 500)).toBe(true);
  expect(walkCheckpointReached(a, { x: 1301, y: -2100, z: 3200 }, 500)).toBe(false);
  expect(walkCheckpointReached(a, { ...a, z: 0 }, 5000)).toBe(false);
  expect(walkCheckpointReached(a, { ...a, z: 3701 }, 5000)).toBe(false);
  expect(walkCheckpointReached(a, { ...a, z: 2999 }, 200)).toBe(false);
});

test("only the bounded route definition is accepted on the wire", () => {
  for (const patch of [
    { version: 2 }, { radiusMm: 199 }, { radiusMm: 5001 }, { checkpoints: [a] },
    { checkpoints: Array.from({ length: 33 }, () => a) },
    { checkpoints: [a, { ...b, label: " " }] }, { checkpoints: [a, { ...b, label: "x".repeat(65) }] },
    { checkpoints: [a, { ...b, z: Infinity }] }, { checkpoints: [a, { ...b, score: 3 }] },
    { guide: { name: "Guide", speedMmPerSec: 99 } }, { guide: { name: "Guide", speedMmPerSec: 8001 } },
    { guide: { name: "", speedMmPerSec: 500 } }, { actor: "not a view setting" },
  ]) expect(commandSchema.safeParse({ ...create, walkCourse: { ...course, ...patch } }).success).toBe(false);
  expect(walkCourseSchema.safeParse({ version: 1, radiusMm: 200, checkpoints: [a, b] }).success).toBe(true);
  expect(commandSchema.safeParse({ ...create, walkCourse: null }).success).toBe(false);
});

test("course changes replay, aim and profile edits preserve it, and undo restores exactly", () => {
  expect(() => save(initial, create, false)).toThrow(/walk course/);
  const created = save(initial, create);
  const camera = view(created).props?.camera3d;
  if (!camera) throw new Error("Missing camera");
  const aim = { type: "set_3d_view_camera", viewId: "route", camera: { ...camera, fovDeg: 66 } };
  const walkProfile = { eyeHeightMm: 1650, bandsMm: [500], maxStepMm: 100 };
  const aimed = save(created, { ...aim, walkProfile }, false);
  expect(view(aimed).props?.walkCourse).toEqual(course);
  const change = { ...aim, walkCourse: { ...course, radiusMm: 800 } };
  expect(() => save(aimed, change, false)).toThrow(/walk course/);
  const changed = save(aimed, change);
  const copy = { type: "duplicate_view", viewId: "route", newViewId: "copy" };
  expect(() => save(changed, copy, false)).toThrow(/walk course/);
  const copied = save(changed, copy);
  const cleared = save(copied, { ...aim, walkCourse: null }, false);
  expect(view(cleared).props?.walkCourse).toBeUndefined();
  expect(view(cleared).props?.walkProfile).toEqual(walkProfile);
  expect(view(cleared, "copy").props?.walkCourse).toEqual(change.walkCourse);
  const restore = (before: unknown) => ({ type: "restore_document_elements", items: [{
    elementId: "route", expectedVersion: view(cleared).version, before,
  }] });
  const before = toDocumentRecord(view(copied));
  expect(() => save(cleared, restore({ ...before, viewType: "floor_plan" }))).toThrow(/3D view/);
  expect(() => save(cleared, restore(before), false)).toThrow(/walk course/);
  expect(view(save(cleared, restore(before))).props?.walkCourse).toEqual(change.walkCourse);
});
