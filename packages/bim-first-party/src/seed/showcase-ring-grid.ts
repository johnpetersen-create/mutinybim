// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";

/**
 * S-539: ring and radial grid lines of a round building, with a footing at each crossing of the middle ring.
 *
 * A grid line can be a circular arc (`create_element` kind `grid` with an `arc` placement; `building.grid` with an
 * `arc` in a script): RA is a full circle with one bubble, RB is open 20 degrees at the entrance and RC runs 200
 * degrees, each with a bubble at both ends. R1 to R6 are straight. The footings are anchored to the crossings
 * (`building.anchor`), so redrawing RB carries them. Synthetic, in its own group, shown only on S-539.
 */

const FT = 304.8;
const PLAN_SCALE = 96;
// Clear of every other fixture and of the section cuts that run between them.
const X0 = 880_000;
const Y0 = 430_000;
const RINGS_FT = { "x-ring-a": 16, "x-ring-b": 28, "x-ring-c": 40 } as const;
const RADIALS = [0, 60, 120, 180, 240, 300] as const;
const polar = (radiusFt: number, deg: number) => ({ x: X0 + radiusFt * FT * Math.cos((deg * Math.PI) / 180), y: Y0 + radiusFt * FT * Math.sin((deg * Math.PI) / 180) });

export const RING_GRID_GROUP = "group-s539-ring-grid";
export const RING_GRID_SHEET = "sheet-s539";
export const RING_GRID_PLAN_VIEW = "view-s539-plan";
export const RING_GRID_CENTER = { x: X0, y: Y0 } as const;
export const RING_GRID_IDS = {
  rings: ["x-ring-a", "x-ring-b", "x-ring-c"],
  radials: RADIALS.map((_, i) => `x-radial-${i + 1}`),
  footings: RADIALS.map((_, i) => `x-ring-footing-${i + 1}`),
} as const;

/** Three rings, six radials and a footing anchored to each crossing of ring RB. */
export function showcaseRingGrid(): readonly Command[] {
  const ring = (elementId: keyof typeof RINGS_FT, label: string, startAngleDeg: number, sweepDeg: number): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "grid", label, placement: { kind: "arc", center: RING_GRID_CENTER, radiusMm: RINGS_FT[elementId] * FT, startAngleDeg, sweepDeg },
  });
  return [
    ring("x-ring-a", "RA", 30, 360),
    ring("x-ring-b", "RB", 280, 340),
    ring("x-ring-c", "RC", -10, 200),
    ...RADIALS.map((deg, i): Command => ({ type: "create_element", elementId: `x-radial-${i + 1}`, levelId: "L1", kind: "grid", label: `R${i + 1}`, placement: { kind: "line", start: polar(8, deg), end: polar(48, deg) } })),
    ...RADIALS.flatMap((deg, i): Command[] => {
      const elementId = `x-ring-footing-${i + 1}`;
      return [
        { type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: polar(RINGS_FT["x-ring-b"], deg) }, baseOffsetMm: -200, size: { widthMm: 1200, depthMm: 1200 }, values: { mark: `X-RF${i + 1}`, "material.id": "architecture.concrete_slab", "struct.footing_thickness_mm": 450 } },
        { type: "set_element_anchor", elementId, anchor: { kind: "grid_intersection", gridIds: ["x-ring-b", `x-radial-${i + 1}`] } },
      ];
    }),
  ];
}

/** The plan and sheet S-539. Run after `showcaseRingGrid`. */
export function showcaseRingGridSheet(model: ModelState): readonly Command[] {
  const ids = [...RING_GRID_IDS.rings, ...RING_GRID_IDS.radials, ...RING_GRID_IDS.footings].filter((id) => model.elements[id] !== undefined);
  const half = 56 * FT;
  return [
    { type: "create_group", groupId: RING_GRID_GROUP, name: "S-539 Ring grid", description: "Ring and radial grid lines, shown only on S-539.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: RING_GRID_GROUP },
    {
      type: "create_view",
      viewId: RING_GRID_PLAN_VIEW,
      name: "Ring grid plan",
      viewType: "floor_plan",
      crop: { min: { x: X0 - half, y: Y0 - half }, max: { x: X0 + half, y: Y0 + half } },
      props: { level: "Level 1", scale: PLAN_SCALE, discipline: "structure", groupDisplay: { [RING_GRID_GROUP]: "show" as const } },
    },
    { type: "create_sheet", sheetId: RING_GRID_SHEET, number: "S-539", name: "RING AND RADIAL GRID LINES", discipline: "structure", group: "Structural", sortOrder: 539 },
    { type: "place_viewport", viewportId: "vp-s539-plan", sheetId: RING_GRID_SHEET, viewId: RING_GRID_PLAN_VIEW, center: { x: 480, y: 270 } },
    {
      type: "create_text_note",
      itemId: "note-s539-basis",
      ownerId: RING_GRID_SHEET,
      at: { x: 40, y: 400 },
      width: 230,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "RING GRID BASIS", bold: true }] },
        { runs: [{ text: "1. RINGS RA, RB AND RC ARE TRUE ARCS ABOUT ONE CENTRE, OF 16, 28 AND 40 FT RADIUS. RA IS A FULL CIRCLE, RB STOPS 20 DEGREES SHORT OF ONE AND RC RUNS 200 DEGREES." }] },
        { runs: [{ text: "2. RADIALS R1 TO R6 ARE STRAIGHT GRID LINES DRAWN OUT FROM THE CENTRE. EACH MEETS RA AND RB ONCE." }] },
        { runs: [{ text: "3. EACH FOOTING IS ANCHORED WHERE ITS RADIAL CROSSES RB. REDRAW RB OR A RADIAL AND THE FOOTINGS GO WITH IT." }] },
        { runs: [{ text: "4. SYNTHETIC DEMONSTRATION GRID, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
