/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase E-105 rings and lists the anchor points the kernel finds for RS-1,
 * the HP-1 feeder saddle on E-104: one per rod, at the Level 2 slab underside.
 * Nothing on the sheet is typed in: move RS-1 and the rings and the list move
 * with it at the next print.
 */
import { buildSheetSceneFor, executeCommand, renderFieldBlock, frameForViewport, sheetViewports, supportAnchorPoints, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { ANCHOR_POINTS_PLAN, ANCHOR_POINTS_SHEET } from "../src/seed/showcase-anchor-points";

const ANCHOR_POINTS_BLOCK = "block-e105-anchor-points";
const showcase = createShowcaseDemoModel("showcase-e105-anchor-points");

function edit(m: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

/** E-105 as it prints: the block's text, the A1/A2 labels and the ring beside each label, on paper. */
function printed(m: ModelState) {
  const scene = buildSheetSceneFor(m, ANCHOR_POINTS_SHEET, { projectName: "Showcase" });
  const block = (scene.textBlocks ?? []).find((b) => b.itemId === ANCHOR_POINTS_BLOCK);
  if (!block) throw new Error("The anchor block does not print on E-105");
  const text = block.layout.lines.map((l) => l.pieces.map((p) => p.text).join("").trim()).join(" ");
  const prims = scene.primitives;
  const labels = prims.flatMap((p) => (p.kind === "text" && /^A\d$/.test(p.text) ? [p] : []));
  const rings = labels.map((l) => {
    const near = prims.flatMap((p) => (p.kind === "circle" && Math.hypot(p.at.x - l.at.x, p.at.y - l.at.y) < 4 ? [p.at] : []));
    if (near.length !== 1) throw new Error(`Label ${l.text} should sit by one ring, not ${near.length}`);
    return near[0]!;
  });
  return { text, labels: labels.map((l) => l.text), rings, block };
}

it("finds RS-1's two rods under the Level 2 slab, clear of its edge and beams", () => {
  const set = supportAnchorPoints(showcase, { supportIds: ["hp1-saddle"] });
  expect(set.unhosted).toEqual([]);
  expect(set.siteDefined).toBe(true);
  expect(set.points.map((p) => [p.id, p.source, p.runId, p.hostSlabId, p.beamId, p.at, p.flags])).toEqual([
    ["hp1-saddle#1", "rod", "hp1-raceway-s1", "slab-l2-main", null, { x: 261, y: 1722, z: 3455 }, []],
    ["hp1-saddle#2", "rod", "hp1-raceway-s1", "slab-l2-main", null, { x: 349, y: 1722, z: 3455 }, []],
  ]);
});

it("E-105 rings each hole on a reflected ceiling plan and lists it in a live block beside the plan, with no typed rows or drawn rings", () => {
  const sheet = showcase.elements[ANCHOR_POINTS_SHEET];
  if (sheet?.kind !== "sheet") throw new Error("Missing sheet E-105");
  expect(sheet.number).toBe("E-105");
  expect(showcase.elements[ANCHOR_POINTS_PLAN]).toMatchObject({ kind: "view", viewType: "ceiling_plan", props: { anchorPoints: { supportIds: ["hp1-saddle"] } } });
  // Only the live tag is drawn by hand on the plan: no circles or text standing in for the holes.
  const drawn = Object.values(showcase.elements).flatMap((e) => (e.kind === "drawing_item" && e.ownerId === ANCHOR_POINTS_PLAN ? [e.shape] : []));
  expect(drawn).toEqual(["tag"]);
  expect(showcase.elements[ANCHOR_POINTS_BLOCK]).toMatchObject({ block: { subjectId: "hp1-saddle", template: expect.stringContaining("{anchor_points}") } });

  const { text, labels, rings, block } = printed(showcase);
  expect(text).toContain("hp1-saddle#1: drill 11'-4\" el. into slab-l2-main");
  expect(text).toContain("hp1-saddle#2");
  expect(text).not.toContain("—");
  expect(labels).toEqual(["A1", "A2"]);
  expect(rings[1]!.x).toBeGreaterThan(rings[0]!.x);
  const [vp] = sheetViewports(showcase, sheet);
  if (!vp) throw new Error("E-105 has no viewport");
  const f = frameForViewport(showcase, vp.viewport, vp.view);
  expect(f.center.x + f.size.x / 2).toBeLessThan(block.origin.x);
});

it("moving RS-1 moves its rings and rewrites its list; moving it back restores both", () => {
  const before = printed(showcase);
  const moved = edit(showcase, { type: "move_elements", ids: ["hp1-saddle"], delta: { x: 300, y: 0 } });
  const [a1, a2] = supportAnchorPoints(moved, { supportIds: ["hp1-saddle"] }).points;
  expect([a1?.at.x, a2?.at.x]).toEqual([561, 649]);
  const after = printed(moved);
  expect(after.text).not.toEqual(before.text);
  expect(after.text).toContain(`site E `);
  expect(after.labels).toEqual(["A1", "A2"]);
  // The plan keeps its crop, so the rings shift right on paper.
  expect(after.rings[0]!.x).toBeGreaterThan(before.rings[0]!.x);
  expect(after.rings[0]!.y).toBeCloseTo(before.rings[0]!.y, 3);
  const back = printed(edit(moved, { type: "move_elements", ids: ["hp1-saddle"], delta: { x: -300, y: 0 } }));
  expect(back.text).toEqual(before.text);
  expect(back.rings).toEqual(before.rings);
});

it("the list says it reads the slab and beams above RS-1, so editing them redraws E-105", () => {
  const item = showcase.elements[ANCHOR_POINTS_BLOCK];
  if (item?.kind !== "drawing_item" || !item.block) throw new Error("E-105 has no field block");
  const deps = renderFieldBlock(showcase, item.block).dependsOn;
  expect(deps).toEqual(expect.arrayContaining(["hp1-saddle", "slab-l2-main"]));
});
