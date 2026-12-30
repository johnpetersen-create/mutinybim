/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, rotatePlanVector, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkJointPathMove, type JointPathAnswer, type JointPathMove } from "@permitzip/bim-moves";
import { checks, defineScript, parts, runScript, searchReference, sliceModel, units } from "../src";

const { mm } = units;
type XY = readonly [number, number];
const row = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, ...data }) as BimElement;
function model([px, py]: XY, { bucket = false, fixed = false, rotationDeg = 0, turned = false, dx = 0, dy = 0 } = {}): ModelState {
  const arm = parts.part("Joint check", { type: "Arm", category: "generic" });
  const links = [
    { id: "boom", x: 0, width: 3000, parent: "ground" }, { id: "stick", x: 3000, width: 2000, parent: "boom" },
    ...(bucket ? [{ id: "bucket", x: 5000, width: 1000, parent: "stick" }] : []),
  ];
  for (const { id, x, width } of links) {
    arm.instanceParam(id, { label: id, kind: "angle", default: 0 });
    arm.extrude(parts.rect(mm(width), mm(100), { center: [mm(x + width / 2), mm(0)] }), { to: mm(100), id });
  }
  if (fixed) arm.extrude(parts.rect(mm(100), mm(100), { center: [mm(1000), mm(1000)] }), { to: mm(100), id: "stop" });
  arm.mechanism({
    bodies: links.map(({ id }) => ({ id, name: id, features: [id] })),
    // A child can precede its parent in the stored list.
    joints: links.map(({ id, x, parent }) => ({
      id, kind: "revolute" as const, parent, child: id, name: id, value: { param: id },
      axis: { at: { x, y: 0, z: 0 }, along: "z" as const },
    })).reverse(),
    closures: [],
  });
  const post = parts.part("Joint check", { type: "Post", category: "generic" });
  post.box({ length: mm(20), width: mm(20), height: mm(100) });
  const at = rotatePlanVector({ x: px + 10, y: (turned ? -1 : 1) * (py + 10) }, rotationDeg);
  const common = { levelId: "L", rotationDeg, ...(turned ? { mount: "turned_over" } : {}), offsetMm: 100 };
  const rows = [
    row("L", "level", { name: "Yard", elevationMm: 2400 }),
    row("type1", "part_type", { definition: arm.build() }),
    row("type2", "part_type", { definition: post.build() }),
    row("arm", "part", { ...common, typeId: "type1", position: { x: dx, y: dy }, values: { boom: 32, stick: -12 }, mark: "ARM" }),
    row("post", "part", { ...common, typeId: "type2", position: { x: dx + at.x, y: dy + at.y }, values: {}, mark: "POST" }),
  ];
  return { modelId: "yard", revision: 1 as ModelState["revision"], settings: DEFAULT_SETTINGS, connections: [],
    elements: Object.fromEntries(rows.map(e => [e.id, e])) };
}

const frame = (boom: number, stick: number) => ({ boom, stick });
const path = (...frames: JointPathMove["frames"]): JointPathMove => ({ partId: "arm", kind: "joint-path", frames });
const run = async (scene: ModelState, spec: JointPathMove, complete = true) => {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
    const frames = spec.frames.map(f => Object.fromEntries(Object.entries(f).map(([k, a]) => [k, units.of("angle", a, "deg")])));
    ctx.report("path", await checks.move(ctx, { ...spec, frames }));
  } });
  const result = await runScript(script, { slice: sliceModel(scene, { all: true }, [], [], {}, complete ? { moveLinkInventoryComplete: true } : {}),
    scriptHash: "sha256:joint-check", values: {} });
  expect(result).toMatchObject({ kind: "edits", steps: 0 });
  return result.report?.[0]?.value as unknown as JointPathAnswer;
};
const radians = 37 * Math.PI / 180;
const corner = (r: number): XY => [2000 + r * Math.cos(radians), 50 + r * Math.sin(radians)];
const d: XY = [2113.101, 4147.193];
const start = frame(0, 0), end = frame(90, 90);
const opposite = path(start, frame(90, -90));

it.each<[string, XY, JointPathMove, number]>([
  ["A", corner(3005), opposite, 5],
  ["D", d, path(start, end), 4.953],
  ["F stick first", d, path(start, frame(0, 90), end), 5],
])("proves a positive lower bound on %s", async (_name, post, motion, upper) => {
  const a = await run(model(post), motion);
  expect(a).toMatchObject({ state: "clear", contacts: [], unresolved: [], pins: [{ parent: "boom", child: "stick", endLengthMm: 100 }] });
  expect(a.minimumClearance?.lowerMm).toBeGreaterThan(0);
  expect(a.minimumClearance?.lowerMm).toBeLessThanOrEqual(upper);
});

it.each<[string, XY, JointPathMove, number, number]>([
  ["B", corner(2995), opposite, 0.41031, 0.41253],
  ["E", [2110.377, 4141.847], path(start, end), 0.50601, 0.50634],
  ["F boom first", d, path(start, frame(90, 0), end), 0.345, 0.36],
])("finds strict stick contact on %s", async (_name, post, motion, lo, hi) => {
  const answer = await run(model(post), motion);
  expect(answer).toMatchObject({ state: "blocked", minimumClearance: null, contacts: [{ bodyId: "stick", obstacleId: "post" }] });
  expect(answer.contacts[0]?.atS).toBeGreaterThan(lo);
  expect(answer.contacts[0]?.atS).toBeLessThan(hi);
});

it("spends a single leaf on C, refuses mere touch and keeps the inventory in scope", async () => {
  expect(await run(model(corner(3005)), { ...opposite, maxPoses: 1 })).toMatchObject({ state: "not-proven", leaves: 1 });
  expect(await run(model([5000, 0]), path(start, start))).toMatchObject({ state: "not-proven", minimumClearance: null, contacts: [] });
  expect(await run(model([5100, 0]), path(start, start), false)).toMatchObject({ state: "not-proven", unresolved: ["$linked-inventory"] });
});

it("keeps the moving elbow and the third link, including a far translated, turned-over mount", async () => {
  const m = model(corner(2995), { dx: 1e10, dy: -1e10, rotationDeg: 37, turned: true });
  const reverse = await run(m, path(frame(90, -90), start));
  expect(reverse.state).toBe("blocked");
  expect(reverse.contacts[0]?.atS).toBeCloseTo(0.589, 2);
  const elbow = checkJointPathMove(model([2990, -10]), path(frame(-3, 7.5), frame(3, -7.5)), []);
  expect(elbow.state).toBe("blocked");
  const bucket = checkJointPathMove(model([5590, 590], { bucket: true }), path({ ...start, bucket: 0 }, { ...start, bucket: 90 }), []);
  expect(bucket.contacts[0]).toMatchObject({ bodyId: "bucket", obstacleId: "post" });
});

it("keeps the second revolution when another joint turns at a different rate", () => {
  // At 540 degrees the stick is 22.5 degrees off the boom. In the first
  // revolution it is at least 45 degrees off and cannot reach this radius.
  const t = Math.PI / 8;
  const m = model([-3010 - 1950 * Math.cos(t), -10 - 1950 * Math.sin(t)]);
  const a = checkJointPathMove(m, path(frame(0, 90), frame(720, 0)), []);
  expect(a.contacts[0]?.atS).toBeGreaterThan(0.5);
  expect(a.contacts[0]).toMatchObject({ bodyId: "stick", obstacleId: "post" });
});

it("checks folded links beyond the pin and the fixed part of the same assembly", () => {
  const far: XY = [8000, 8000];
  const fold = checkJointPathMove(model(far), path(start, frame(0, 180)), []);
  expect(fold.contacts[0]).toMatchObject({ bodyId: "stick", obstacleId: "arm", obstacleBodyId: "boom" });
  const fixed = checkJointPathMove(model(far, { fixed: true }), opposite, []);
  expect(fixed.contacts[0]).toMatchObject({ bodyId: "boom", obstacleId: "arm", obstacleBodyId: "ground" });
});

it("refuses unknown geometry, overlapping link envelopes, partial frames and wrong units", async () => {
  const m = model([8000, 8000]);
  const still = path(start, start);
  const unknown = { ...m, elements: { ...m.elements, mystery: row("mystery", "unreadable-fixture", {}) } };
  expect(checkJointPathMove(unknown, still, [])).toMatchObject({ state: "not-proven", unresolved: ["mystery"] });
  const bound = { min: { x: 1, y: -10, z: 2501 }, max: { x: 20, y: 10, z: 2550 } };
  expect(checkJointPathMove(m, { ...still, maxPoses: 1 }, [{ id: "outer", bound }])).toMatchObject({ state: "not-proven", contacts: [] });
  for (const bad of [path(start), path(start, { boom: 30 }), path(start, { ...end, third: 0 }), path(start, frame(NaN, 1)), { ...still, maxPoses: 0 }])
    expect(checkJointPathMove(m, bad, []).state).toBe("not-proven");
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
    const bad = { boom: mm(0), stick: units.of("angle", 0, "deg") };
    await checks.move(ctx, { kind: "joint-path", partId: "arm", frames: [bad, bad] });
  } });
  await expect(runScript(script, { slice: sliceModel(m, { all: true }), values: {}, scriptHash: "sha256:angle" })).rejects.toThrow(/finite angle/);
});

it.each(["check joint path", "move arm joints together", "boom and stick collision"])("finds checks.move for %s", query => {
  expect(searchReference(query, 3).map(hit => hit.name)).toContain("checks.move");
});

it.each(["duplicate angle declaration", "saved angle below minimum"])("refuses a %s even when the path itself fits", reason => {
  const m = model([9000, 9000]);
  const { type1, arm } = m.elements;
  if (type1?.kind !== "part_type" || arm?.kind !== "part") throw Error("missing arm fixture");
  const params = type1.definition.instanceParams;
  const stick = params.find(p => p.name === "stick");
  if (!stick) throw Error("missing stick parameter");
  const duplicate = reason === "duplicate angle declaration";
  const instanceParams = duplicate ? [...params, { ...stick, max: 60 }] : params.map(p => p.name === "boom" ? { ...p, min: 0 } : p);
  const bad = { ...m, elements: {
    ...m.elements,
    type1: { ...type1, definition: { ...type1.definition, instanceParams } },
    arm: { ...arm, values: { ...arm.values, boom: duplicate ? 0 : -5 } },
  } };
  expect(checkJointPathMove(bad, opposite, [])).toMatchObject({
    state: "not-proven", contacts: [], minimumClearance: null, unresolved: ["arm"],
    unresolvedEvidence: [{ obstacleId: "arm", reason: expect.any(String) }],
  });
});

it.each([100, 2e10, 1e12])("an arm %d mm up isn't proven clear of furniture whose height nobody stated", (offsetMm) => {
  const m = model([-20_000, 0]);
  const chair = row("chair", "component", { partition: { level: "Yard" }, category: "furniture", levelId: "L", position: { x: 2000, y: 1500 }, rotationDeg: 0, size: { x: 600, y: 600 } });
  const swing = (more: object) => checkJointPathMove({ ...m, elements: { ...m.elements, arm: { ...m.elements.arm, offsetMm } as BimElement, ...more } }, path(start, frame(90, 0)), []);
  const a = swing({ chair });
  expect([swing({}).state, a.state, a.coverage.find(c => c.id === "chair")?.reason]).toEqual(["clear", "not-proven", expect.stringContaining("furniture-height-not-stated")]);
});
