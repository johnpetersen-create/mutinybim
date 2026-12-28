// SPDX-License-Identifier: Apache-2.0
import { planAutoTags, type Command, type ModelState } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import { doubleTeeOfWidth, PRECAST_SCHEDULE, precastSectionById } from "@permitzip/bim-pack-structural";

/**
 * S-501: one bay of a precast parking structure drawn from the Structural
 * pack's precast catalogue (#1209), with the same commands
 * `building.column` / `building.beam` send for `section: "PC24X24"`,
 * `"L42/24"`, `"IT42/24"`, `"12DT30"` and `"SP72/8"` (the
 * `precast-parking-bay` example). Four columns on pad footings, an L-beam and
 * an inverted tee 62 ft apart, three double tees spanning 60 ft on their
 * ledges with their tops flush, and two spandrels at barrier height. The
 * plan shows the tees' stems dashed under the flange, the cross section cuts
 * the real tee and ledger outlines, and the schedule reads each member's
 * designation, concrete volume and weight from the takeoff.
 *
 * Synthetic, far outside the campus, in its own group shown only on S-501.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 330_000;
const Y0 = 330_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });

const BAY = 36;
const SPAN = 62;
const PRECAST = "struct.precast_concrete";

export const PRECAST_GROUP = "group-s501-precast";
export const PRECAST_SHEET = "sheet-s501";
export const PRECAST_PLAN_VIEW = "view-s501-plan";
export const PRECAST_CROSS_SECTION_VIEW = "view-s501-cross";
export const PRECAST_LONG_SECTION_VIEW = "view-s501-long";
export const PRECAST_SCHEDULE_VIEW = "view-s501-schedule";
/** Every member's id: the four footings, four columns and seven beams. */
export const PRECAST_ELEMENT_IDS: readonly string[] = [
  ...["c1", "c2", "c3", "c4"].flatMap((c) => [`s501-ftg-${c}`, `s501-col-${c}`]),
  "s501-lb1", "s501-it1", "s501-dt1", "s501-dt2", "s501-dt3", "s501-sp1", "s501-sp2",
];

function precastSize(section: string, flangeWidthMm?: number) {
  const base = precastSectionById(section);
  if (!base) throw new Error(`Missing precast catalogue section ${section}`);
  const row = flangeWidthMm === undefined ? base : doubleTeeOfWidth(base, flangeWidthMm);
  if (typeof row === "string") throw new Error(row);
  return { widthMm: to(row.width, "mm"), depthMm: to(row.depth, "mm") };
}

/** A precast beam as `building.beam` draws it; `flangeWidthMm` sizes a double tee's flange as `width` does there. */
export function showcasePrecastBeam(id: string, section: string, mark: string, from: { x: number; y: number }, to: { x: number; y: number }, baseOffsetMm?: number, levelId = "L2", endOffsetMm?: number, flangeWidthMm?: number): Command {
  return {
    type: "create_element",
    elementId: id,
    levelId,
    kind: "beam",
    classId: "struct.beam_precast",
    label: section,
    placement: { kind: "line", start: from, end: to },
    ...(baseOffsetMm !== undefined ? { baseOffsetMm } : {}),
    ...(endOffsetMm !== undefined ? { endOffsetMm } : {}),
    size: precastSize(section, flangeWidthMm),
    values: { "struct.section": section, ...(flangeWidthMm !== undefined ? { "struct.flange_width": flangeWidthMm } : {}), "material.id": PRECAST, mark },
  };
}

/** The bay's members, in the order the example draws them. */
export function showcasePrecastBay(): readonly Command[] {
  const out: Command[] = [];
  for (const [x, y, c] of [[0, 0, "c1"], [BAY, 0, "c2"], [0, SPAN, "c3"], [BAY, SPAN, "c4"]] as const) {
    const mark = c.toUpperCase();
    out.push(
      { type: "create_element", elementId: `s501-ftg-${c}`, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: at(x, y) }, size: { widthMm: 8 * FT, depthMm: 8 * FT }, values: { "struct.footing_thickness_mm": 30 * IN, mark: `F${mark.slice(1)}` } },
      { type: "create_element", elementId: `s501-col-${c}`, levelId: "L1", kind: "column", classId: "struct.column_precast", material: "concrete", placement: { kind: "point", position: at(x, y) }, size: precastSize("PC24X24"), topLevelId: "L2", topOffsetMm: -42 * IN, values: { "struct.section": "PC24X24", "material.id": PRECAST, mark } },
    );
  }
  out.push(
    // West to east, so the L-beam's ledge is on its north side, under the tees.
    showcasePrecastBeam("s501-lb1", "L42/24", "LB-1", at(0, 0), at(BAY, 0)),
    showcasePrecastBeam("s501-it1", "IT42/24", "IT-1", at(0, SPAN), at(BAY, SPAN)),
    showcasePrecastBeam("s501-dt1", "12DT30", "DT-1", at(6, 1), at(6, SPAN - 1)),
    showcasePrecastBeam("s501-dt2", "12DT30", "DT-2", at(18, 1), at(18, SPAN - 1)),
    showcasePrecastBeam("s501-dt3", "12DT30", "DT-3", at(30, 1), at(30, SPAN - 1)),
    showcasePrecastBeam("s501-sp1", "SP72/8", "SP-1", at(-16 / 12, 0), at(-16 / 12, SPAN), 42 * IN),
    showcasePrecastBeam("s501-sp2", "SP72/8", "SP-2", at(BAY + 16 / 12, 0), at(BAY + 16 / 12, SPAN), 42 * IN),
  );
  return out;
}

/** The group, the views and sheet S-501. Run after `showcasePrecastBay`. */
export function showcasePrecastSheet(model: ModelState): readonly Command[] {
  const ids = PRECAST_ELEMENT_IDS.filter((id) => model.elements[id] !== undefined);
  const show = { [PRECAST_GROUP]: "show" as const };
  return [
    { type: "create_group", groupId: PRECAST_GROUP, name: "S-501 Precast parking bay", description: "A precast bay drawn from the precast catalogue, shown only on S-501.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: PRECAST_GROUP },
    {
      type: "create_view",
      viewId: PRECAST_PLAN_VIEW,
      name: "Precast bay framing plan",
      viewType: "floor_plan",
      crop: { min: at(-8, -14), max: at(BAY + 12, SPAN + 14) },
      // 3/16 in. to the foot separates the two section heads and leaves
      // room for DT-2's mark outside the dashed stem lines.
      props: { level: "Level 2", scale: 64, discipline: "structure", detailLevel: "fine", groupDisplay: show },
    },
    {
      type: "create_view",
      viewId: PRECAST_CROSS_SECTION_VIEW,
      name: "Precast bay section across the tees",
      viewType: "section",
      crop: { min: { x: 0, y: -1 * FT }, max: { x: 52 * FT, y: 22 * FT } },
      props: {
        scale: 64,
        discipline: "structure",
        groupDisplay: show,
        section: { start: at(-6, SPAN / 3), end: at(BAY + 10, SPAN / 3), depthMm: 2 * FT, direction: 1, referencingViewId: PRECAST_PLAN_VIEW, showInDisciplines: ["structure"] },
      },
    },
    {
      type: "create_view",
      viewId: PRECAST_LONG_SECTION_VIEW,
      name: "Precast bay section along a tee stem",
      viewType: "section",
      crop: { min: { x: 2 * FT, y: -1 * FT }, max: { x: 82 * FT, y: 22 * FT } },
      props: {
        scale: 96,
        discipline: "structure",
        groupDisplay: show,
        // Along the west stem of DT-2 (3 ft west of its centreline), looking east.
        // Stagger the head from the parallel S-503 cut on both plans.
        section: { start: at(15, -10), end: at(15, SPAN + 12), depthMm: 1 * FT, direction: -1, referencingViewId: PRECAST_PLAN_VIEW, showInDisciplines: ["structure"] },
      },
    },
    { type: "create_view", viewId: PRECAST_SCHEDULE_VIEW, name: "Precast Concrete Member Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: PRECAST_SCHEDULE } },
    { type: "create_sheet", sheetId: PRECAST_SHEET, number: "S-501", name: "PRECAST PARKING BAY", discipline: "structure", group: "Structural", sortOrder: 355 },
    { type: "place_viewport", viewportId: "vp-s501-plan", sheetId: PRECAST_SHEET, viewId: PRECAST_PLAN_VIEW, center: { x: 170, y: 255 } },
    { type: "place_viewport", viewportId: "vp-s501-cross", sheetId: PRECAST_SHEET, viewId: PRECAST_CROSS_SECTION_VIEW, center: { x: 520, y: 130 } },
    { type: "place_viewport", viewportId: "vp-s501-long", sheetId: PRECAST_SHEET, viewId: PRECAST_LONG_SECTION_VIEW, center: { x: 520, y: 270 } },
    { type: "place_viewport", viewportId: "vp-s501-schedule", sheetId: PRECAST_SHEET, viewId: PRECAST_SCHEDULE_VIEW, center: { x: 560, y: 430 } },
    {
      type: "create_text_note",
      itemId: "note-s501-basis",
      ownerId: PRECAST_SHEET,
      at: { x: 60, y: 520 },
      width: 230,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "PRECAST CATALOGUE BASIS", bold: true }] },
        { runs: [{ text: "1. SECTIONS FROM THE STRUCTURAL PACK'S PRECAST CATALOGUE: TYPICAL PCI DESIGN HANDBOOK (8TH ED.) PROPORTIONS, NOT CHECKED AGAINST THE HANDBOOK. THE PRODUCER'S SHOP DRAWINGS GOVERN." }] },
        { runs: [{ text: "2. 12DT30 DOUBLE TEES BEAR ON THE 6 × 12 IN. LEDGES OF L42/24 AND IT42/24 WITH TOPS FLUSH. STEMS ARE DASHED IN PLAN." }] },
        { runs: [{ text: "3. SCHEDULE INCLUDES THE S-202 RAMP. BEAM VOLUME USES PROFILE AREA × PLAN LENGTH FOR PLUMB ENDS. WEIGHT ASSUMES 150 PCF CONCRETE." }] },
      ],
    },
  ];
}

/** The style of a tag that prints a member's own piece mark, for erection plans. */
export const PIECE_MARK_TAG_STYLE = "ts-piece-mark";

/**
 * S-501's piece marks: the same automatic placement as documents.autoTag on the
 * bay's framing plan. Each double tee is one beam as wide as its flange and its
 * neighbours abut it, so its mark sits on the tee itself at midspan. Narrower
 * members may carry their marks beside them. Run after `showcasePrecastSheet`.
 */
export function showcasePrecastTags(model: ModelState): readonly Command[] {
  const plan = planAutoTags(model, PRECAST_PLAN_VIEW, { categories: ["beam"], idPrefix: "tag-s501", onlyElementIds: new Set(PRECAST_ELEMENT_IDS), leader: "never", styleId: PIECE_MARK_TAG_STYLE });
  if (plan.skipped.length > 0) throw new Error(`showcase: S-501 piece marks left untagged: ${plan.skipped.map((s) => `${s.elementId} (${s.reason})`).join("; ")}`);
  const crossing = plan.items.flatMap((i) => i.crosses === undefined ? [] : [`${i.elementId} (${i.crosses.join(", ")})`]);
  if (crossing.length > 0) throw new Error(`showcase: S-501 piece marks across a grid line or section cut: ${crossing.join("; ")}`);
  return [{
    type: "batch_documents",
    label: "Tag S-501 piece marks",
    commands: plan.items.map((item) => ({ type: "add_drawing_item", itemId: item.itemId, ownerId: PRECAST_PLAN_VIEW, shape: "tag", points: [item.at], tag: item.tag })),
  }];
}
