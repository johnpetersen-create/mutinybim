// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  bounceSpeedMps, commandSchema, DEFAULT_SETTINGS, DEFAULT_WALKER_BODY, VIEW_WALK_COURSE_FEATURE, VIEW_WALKER_FEATURE, VIEW_WALK_BEHIND_FEATURE, VIEW_WALK_WEAR_FEATURE, asRevision, lookFor, planCommit,
  toDocumentRecord, walkerBody, walkProfileNeedsWalker, walkProfileSchema, withUpgradePolicy, type ModelState, type WalkProfile,
} from "../src";
import { element, twoLevels } from "./a13a-fixtures";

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

it.each([
  { target: "plan", profile: first },
  { target: "template", profile: first },
  { target: "plan", profile: { ...first, startBehind: true } },
  { target: "template", profile: { ...first, startBehind: true } },
])("refuses to restore a walk profile on a $target ($profile)", ({ target, profile }) => {
  const m = twoLevels("walk-restore");
  if (target === "plan") {
    m.ok({ type: "create_view", viewId: target, name: "Plan", viewType: "floor_plan", props: { level: "Level 1" } });
  } else {
    m.ok({ type: "create_view_template", viewTemplateId: target, name: "Template", viewTypes: ["three_d"], locks: ["pack_props"], props: {} });
  }
  const restore = (withProfile: boolean) => {
    const current = element(m.head, target);
    const record = toDocumentRecord(current);
    if (record?.kind !== "view" && record?.kind !== "view_template") throw new Error("Missing view or template");
    const before = { ...record, name: "Restored", props: { ...record.props, ...(withProfile ? { walkProfile: profile } : {}) } };
    return { type: "restore_document_elements", items: [{ elementId: target, expectedVersion: current.version, before }] };
  };
  // Plans reject the profile even on a current page. Templates must not bypass an older peer.
  const reads = (feature: string) => target === "plan" || feature !== VIEW_WALK_BEHIND_FEATURE;
  m.ok(restore(false), reads);
  expect(m.submit(restore(true), reads)).toMatchObject({ ok: false, message: expect.stringContaining("Only a 3D view") });
});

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

it.each([
  { feature: VIEW_WALK_BEHIND_FEATURE, says: [{ startBehind: true }, { startBehind: false }] },
  { feature: VIEW_WALK_WEAR_FEATURE, says: [{ wear: ["people.vest-man", "suit"] }, { wear: [] }] },
])("gates adding, clearing and restoring $feature independently of the body", ({ feature, says }) => {
  const create = { type: "create_3d_view", viewId: "walk", name: "Walk" };
  const decide = (head: ModelState, command: unknown, capable: boolean) => withUpgradePolicy((f) => f !== feature || capable, () => planCommit(head, [], {
    actor: { id: "a", name: "Avery", kind: "human" }, idempotencyKey: `behind-${head.revision}`, baseRevision: head.revision, command: commandSchema.parse(command),
  }, () => "2026-12-25T10:00:00.000Z"));
  for (const more of says) {
    const profile = { ...first, ...more };
    expect(decide(initial, { ...create, walkProfile: profile }, false).ok).toBe(false);
    const kept = decide(initial, { ...create, walkProfile: profile }, true);
    if (!kept.ok) throw new Error(kept.error.message);
    expect(view(kept.model).props.walkProfile).toEqual(profile);
    const aim = { type: "set_3d_view_camera", viewId: "walk", camera: { ...view(kept.model).props.camera3d, fovDeg: 70 } };
    expect(decide(kept.model, aim, false).ok).toBe(true);
    expect(decide(kept.model, { ...aim, walkProfile: first }, false).ok).toBe(false);
    expect(decide(kept.model, { ...aim, walkProfile: null }, false).ok).toBe(false);
    const cleared = decide(kept.model, { ...aim, walkProfile: null }, true);
    if (!cleared.ok) throw new Error(cleared.error.message);
    const restore = { type: "restore_document_elements", items: [{ elementId: "walk", expectedVersion: view(cleared.model).version, before: toDocumentRecord(view(kept.model)) }] };
    expect(decide(cleared.model, restore, false).ok).toBe(false);
    expect(decide(cleared.model, restore, true).ok).toBe(true);
  }
});

it("gives everyone who chose nobody one look, the same one each time, and shares the looks out", () => {
  const looks = ["a", "b", "c"];
  const people = Array.from({ length: 300 }, (_, i) => `guest-${i}`);
  const given = people.map((id) => lookFor(id, looks));
  expect(people.map((id) => lookFor(id, looks))).toEqual(given);
  for (const look of looks) expect(given.filter((g) => g === look).length).toBeGreaterThan(70);
  expect(lookFor("guest-1", [])).toBeUndefined();
});
