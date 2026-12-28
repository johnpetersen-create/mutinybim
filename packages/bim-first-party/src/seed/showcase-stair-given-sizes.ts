// SPDX-License-Identifier: Apache-2.0
import { SHOWCASE_DOWNLIGHT_6 } from "./showcase-parts";
import type { Command, ModelState, Vec2 } from "@permitzip/bim-kernel";
import { asStair, BUILDING_CODE_CHECKS, reviewBuildingCode, stairGeometry, stairLayout } from "@permitzip/bim-pack-architecture";

/**
 * A-1118: a made-up existing stair drawn at its measured sizes. 9 + 15 risers,
 * 10 in. treads, 4'-0" flights and landing, 8'-4" between the walls. Its treads
 * are under today's 11 in. minimum: the stair keeps them, and the sheet prints
 * what the stair checks report. The kit example is `stair-given-sizes`.
 */
const IN = 25.4;
export const GIVEN_STAIR = "a1118-existing-stair";
export const GIVEN_STAIR_GROUP = "group-a1118-existing-stair";
const VIEW = "view-a1118-existing-stair";
const SHEET = "sheet-a1118-existing-stair";

// Clear of the campus and south of A-1080's garage. In inches from the foot of Flight 1.
const placed = (xIn: number, yIn: number): Vec2 => ({ x: Math.round((300_000 + xIn * IN) * 10) / 10, y: Math.round((-340_000 + yIn * IN) * 10) / 10 });

const dimension = (id: string, a: Vec2, b: Vec2, offsetMm: number): Command => ({
  type: "add_drawing_item", itemId: `a1118-dim-${id}`, ownerId: VIEW, shape: "dimension", points: [a, b],
  dim: { kind: "aligned", offsetMm },
});

// A hidden study is still a real stair to the emergency lighting calculation. Use the same
// battery downlights as the campus stair. Keep them in this study and out of campus quantities.
const lights = [
  { id: "a1118-lower-light", position: placed(62, 0) },
  { id: "a1118-upper-light", position: placed(10, 52) },
];

export function showcaseGivenStair(): readonly Command[] {
  return [
    { type: "create_group", groupId: GIVEN_STAIR_GROUP, name: "A-1118 Existing Stair", description: "A stair drawn at its measured sizes, shown only on A-1118.", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: GIVEN_STAIR, kind: "architecture.stair", levelId: "L1",
      placement: { kind: "line", start: placed(0, 0), end: placed(80, 0) },
      size: { widthMm: 48 * IN },
      values: {
        mark: "EXISTING STAIR",
        "architecture.top_level": "L2",
        "architecture.stair_form": "u_shape",
        "architecture.stair_turn": "left",
        "architecture.risers": 24,
        "architecture.flight1_risers": 9,
        "architecture.tread_depth_mm": 10 * IN,
        "architecture.landing_depth_mm": 48 * IN,
        // 8'-4" between the walls, less two 4'-0" flights.
        "architecture.well_gap_mm": 4 * IN,
      },
    },
    ...lights.map(({ id, position }, i): Command => ({
      type: "place_part", partId: id, typeId: SHOWCASE_DOWNLIGHT_6.id, levelId: "L2", position,
      offsetMm: 108 * IN, mark: `A1118-EM-${i + 1}`,
      values: {
        emergency: true, emergency_mode: "unswitched", type_mark: "F1E",
        "electrical.photometric_profile": "downlight_6_led", "electrical.emergency_mode": "battery_pack",
        "electrical.emergency_runtime_min": 90, "electrical.emergency_end_factor": 0.6, "electrical.emergency_lumens": 1400,
        "electrical.egress_fixture": true, "electrical.lld": 0.9, "electrical.ldd": 0.92,
      },
    })),
    { type: "assign_elements_to_group", groupId: GIVEN_STAIR_GROUP, ids: [GIVEN_STAIR, ...lights.map(l => l.id)] },
    {
      type: "create_view", viewId: VIEW, name: "Existing stair at its measured sizes", viewType: "floor_plan",
      crop: { min: placed(-90, -60), max: placed(160, 112) },
      props: { level: "Level 1", discipline: "architecture", scale: 24, groupDisplay: { [GIVEN_STAIR_GROUP]: "show" } },
    },
    // Dimension offsets are in paper mm. Positive is below a rightward line and to the right of an upward one.
    dimension("flight-1", placed(0, -24), placed(80, -24), 13),
    dimension("landing", placed(80, -24), placed(128, -24), 13),
    dimension("flight-2", placed(-60, 76), placed(80, 76), -13),
    dimension("walls", placed(128, -24), placed(128, 76), 13),
  ];
}

const inches = (mm: number): string => `${Math.round((mm / IN) * 8) / 8} in.`;
const feet = (mm: number): string => `${Math.floor(Math.round(mm / IN) / 12)}'-${Math.round(mm / IN) % 12}"`;

/** The sheet: its note states the flights as the stair is drawn, and the stair checks' failures. */
export function showcaseGivenStairSheet(model: ModelState): readonly Command[] {
  const element = model.elements[GIVEN_STAIR];
  const stair = element && asStair(element);
  const geometry = stair && stairGeometry(stair, model.elements);
  if (!stair || !geometry) throw new Error("showcase: the A-1118 stair has no levels to rise between");
  const { flights } = stairLayout(stair, geometry, 0);
  const defaults = new Map(BUILDING_CODE_CHECKS.map((c) => [c.id, Object.fromEntries(Object.entries(c.params).map(([k, p]) => [k, p.default]))]));
  const failed = reviewBuildingCode(model, { params: (id) => defaults.get(id) ?? {}, ids: [GIVEN_STAIR] }).filter((i) => i.status === "fail");
  return [
    {
      type: "create_sheet", sheetId: SHEET, number: "A-1118", name: "EXISTING STAIR AS MEASURED", discipline: "architecture",
      group: "Architectural", sortOrder: 1118, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1118-existing-stair", ownerId: SHEET, at: { x: 19, y: 20 },
      width: 150, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "EXISTING STAIR DRAWN AT ITS MEASURED SIZES", bold: true }] },
        { runs: [{ text: "A stair given its tread, landing, width and gap is drawn at exactly those sizes (building.stair, example stair-given-sizes). Code minimums are checked, never drawn in." }] },
        ...flights.map((f, i) => ({ runs: [{ text: `FLIGHT ${i + 1}: ${f.risers} risers at ${inches(f.riserMm)}, ${f.treads} treads at ${inches(f.treadMm)}, run ${feet(f.runMm)}, ${feet(f.widthMm)} wide` }] })),
        ...failed.map((i) => ({ runs: [{ text: `FAIL ${i.message}` }] })),
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1118-existing-stair", sheetId: SHEET, viewId: VIEW, center: { x: 181, y: 151 }, scale: 24, title: "none", northArrowOffsetMm: { x: 0, y: -12 } },
  ];
}
