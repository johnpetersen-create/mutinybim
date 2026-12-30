// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Plan-mitred beam ends (`Beam.startCutDeg`, `Beam.endCutDeg`, `set_beam_end_cuts`):
 * authored creation, in-place edits, validation refusals, peer feature gating, and
 * consistent geometry across `rectangularBeamPrism`, `elementSolid`, `reachesPlanBox`,
 * `buildMeshScene`, and `measureModel` (QTO).
 */
import {
  BEAMS_END_CUTS_FEATURE,
  beamPlanOutline,
  measureElement,
  reachesPlanBox,
  rectangularBeamPrism,
  signedPolygonArea,
  type Beam,
} from "../src";
import { elementSolid } from "../src/drawing/solids";
import { extractExportScene } from "../src/export/mesh-scene";
import { twoLevels, type Policy } from "./a13a-fixtures";

const OLDER: Policy = (feature) => feature !== BEAMS_END_CUTS_FEATURE;

function beamOf(m: ReturnType<typeof twoLevels>, id = "b"): Beam {
  const el = m.head.elements[id];
  if (el?.kind !== "beam") throw new Error(`missing beam ${id}`);
  return el;
}

describe("beam plan end cuts (startCutDeg / endCutDeg)", () => {
  it("creates, edits, clears, and measures mitred rectangular beams consistently across kernel consumers", () => {
    const m = twoLevels("beam-end-cuts");
    m.ok({
      type: "create_element",
      elementId: "b",
      levelId: "L1",
      kind: "beam",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3900, y: 0 } },
      size: { widthMm: 200, depthMm: 400 },
      endCutDeg: 45,
    });
    expect(beamOf(m)).toMatchObject({ widthMm: 200, depthMm: 400, endCutDeg: 45 });
    expect(beamOf(m).startCutDeg).toBeUndefined();

    const outline = beamPlanOutline(beamOf(m), m.head.elements)!;
    expect(outline).toEqual([
      { x: 0, y: 100 },
      { x: 3800, y: 100 },
      { x: 4000, y: -100 },
      { x: 0, y: -100 },
    ]);
    // Area of trapezoid equals width × centreline length identically.
    expect(Math.abs(signedPolygonArea(outline))).toBeCloseTo(3900 * 200, 6);
    expect(measureElement(m.head.elements, beamOf(m))?.values["qto.volume"]).toBeCloseTo((3900 * 200 * 400) / 1e9, 9);

    // Plan bounds include the extended right corner at x = 4000 (past end.x = 3900).
    expect(reachesPlanBox(m.head, beamOf(m), { minX: 3960, minY: -120, maxX: 4020, maxY: -50 })).toBe(true);

    // Solid and mesh scene both consume rectangularBeamPrism.
    const block = rectangularBeamPrism(beamOf(m), { elements: m.head.elements, floorMm: 0 })!;
    expect(block.outline).toEqual(outline);
    const solid = elementSolid(m.head, beamOf(m), 0, "check")!;
    expect(solid.pieces[0]?.r0.map((p) => ({ x: p.x, y: p.y }))).toEqual(outline);
    const scene = extractExportScene(m.head, { kind: "model" });
    expect(scene.nodes.length).toBeGreaterThan(0);
    expect(scene.boundsMm).toEqual({ min: [0, -100, -400], max: [4000, 100, 0] });

    // Edit both ends via set_beam_end_cuts, then clear back to square.
    m.ok({ type: "set_beam_end_cuts", elementIds: ["b"], startCutDeg: -45, endCutDeg: 30 });
    expect(beamOf(m)).toMatchObject({ startCutDeg: -45, endCutDeg: 30 });
    m.ok({ type: "set_beam_end_cuts", elementIds: ["b"], startCutDeg: null, endCutDeg: 0 });
    expect(beamOf(m).startCutDeg).toBeUndefined();
    expect(beamOf(m).endCutDeg).toBeUndefined();
  });

  it("refuses an edit that would silently square or roll a mitred beam", () => {
    const m = twoLevels("beam-end-placement");
    const line = { kind: "line" as const, start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } };
    expect(m.refused({ type: "create_element", levelId: "L1", elementId: "unknown", kind: "beam", placement: line, endCutDeg: 45 })).toMatch(/width and depth/i);
    m.ok({
      type: "create_element", levelId: "L1", elementId: "b", kind: "beam", placement: line,
      size: { widthMm: 400, depthMm: 500 }, endCutDeg: 45,
    });
    const before = beamOf(m);
    const placement = { ...line, levelId: "L1", startOffsetMm: 0, endOffsetMm: 0, lateral: "center" as const, vertical: "top" as const };
    expect(m.refused({ type: "set_element_placement", elementId: "b", placement: { ...placement, end: { x: 150, y: 0 } } })).toMatch(/overlap/);
    expect(m.refused({ type: "set_element_placement", elementId: "b", placement: { ...placement, rollDeg: 20 } })).toMatch(/rolled/);
    expect(beamOf(m)).toEqual(before);
  });

  it("refuses invalid angles, overlapping cuts, custom sections, non-beams, and older peers", () => {
    const m = twoLevels("beam-end-cuts-refusals");
    m.ok({
      type: "create_element",
      elementId: "w",
      levelId: "L1",
      kind: "wall",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } },
    });
    m.ok({
      type: "create_element",
      elementId: "short",
      levelId: "L1",
      kind: "beam",
      placement: { kind: "line", start: { x: 0, y: 1000 }, end: { x: 200, y: 1000 } },
      size: { widthMm: 400, depthMm: 250 },
    });
    m.ok({
      type: "create_element",
      elementId: "ell",
      levelId: "L1",
      kind: "beam",
      placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 4000, y: 2000 } },
      sectionOutline: [{ x: -100, y: -200 }, { x: 100, y: -200 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 200 }, { x: -100, y: 200 }],
    });

    // Non-beam refusal on create and set_beam_end_cuts.
    expect(m.refused({
      type: "create_element",
      elementId: "w2",
      levelId: "L1",
      kind: "wall",
      placement: { kind: "line", start: { x: 0, y: 500 }, end: { x: 3000, y: 500 } },
      endCutDeg: 45,
    })).toMatch(/Only a beam/);
    expect(m.refused({ type: "set_beam_end_cuts", elementIds: ["w"], endCutDeg: 45 })).toMatch(/isn't a beam/);

    // Overlapping cuts on a 200 mm long × 400 mm wide beam: tan(45°) × 200 = 200 leaves 0 mm on one side.
    expect(m.refused({ type: "set_beam_end_cuts", elementIds: ["short"], endCutDeg: 45 })).toMatch(/overlap|less than 1 mm/i);

    // Custom section outline cannot take rectangular plan end cuts.
    expect(m.refused({ type: "set_beam_end_cuts", elementIds: ["ell"], endCutDeg: 45 })).toMatch(/rectangular beams only/i);

    // Missing both arguments refused.
    expect(m.refused({ type: "set_beam_end_cuts", elementIds: ["short"] })).toMatch(/startCutDeg, endCutDeg/);

    // Older peer without BEAMS_END_CUTS_FEATURE refuses both create and edit.
    expect(m.refused({
      type: "create_element",
      elementId: "b-old",
      levelId: "L1",
      kind: "beam",
      placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 3000, y: 3000 } },
      size: { widthMm: 200, depthMm: 400 },
      endCutDeg: 45,
    }, OLDER)).toMatch(/beams:end_cuts/);
    expect(m.refused({ type: "set_beam_end_cuts", elementIds: ["short"], endCutDeg: 15 }, OLDER)).toMatch(/beams:end_cuts/);
  });
});
