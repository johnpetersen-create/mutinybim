// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { PRECAST_GROUP } from "./showcase-precast";

/**
 * S-503: the S-501 precast bay's beam concrete, read from the takeoff.
 *
 * Two RB24/16 tie beams join the bay's columns 3 ft above Level 1, drawn the
 * way a construction set often draws precast: plain beams (no precast class)
 * with a type that names the catalogue section and carries the 16 × 24 in.
 * size. The takeoff measures them by that section, as it does the bay's
 * classed members; a plain beam with only a size is measured as width ×
 * vertical depth × plan length, and one with neither has no volume.
 *
 * Sheet S-503 holds a Level 1 plan of the bay, a section across the tie
 * beams and the ledger beams above them, and a BEAM CONCRETE TAKEOFF
 * schedule: the project's precast beams (classed precast and plain), its
 * section, length and concrete volume (in the model's units, so a metric
 * model reads m³) with a grand total.
 *
 * One project rule on the two tie beams shows a check on single elements
 * that stand in no room (`showcaseTieBeamCheck`): TB-2 is over its limit.
 *
 * Synthetic, in the S-501 group, shown only on S-501 and S-503.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 330_000;
const Y0 = 330_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });

const BAY = 36;
const SPAN = 62;

export const TIE_BEAM_TYPE = "type-s501-rb24-16";
export const TIE_BEAM_IDS: readonly string[] = ["s501-tb1", "s501-tb2"];
export const BEAM_CONCRETE_SHEET = "sheet-s503";
export const BEAM_CONCRETE_PLAN_VIEW = "view-s503-l1-plan";
export const BEAM_CONCRETE_SCHEDULE_VIEW = "view-s503-beam-concrete";
export const BEAM_CONCRETE_SECTION_VIEW = "view-s503-section";

/** Include only members with the precast material stated on the beam or its type. */
export const BEAM_CONCRETE_SCHEDULE: ScheduleDefinitionV2 = {
  name: "BEAM CONCRETE TAKEOFF",
  source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "section", kind: "field", path: "section", heading: "SECTION" },
    { id: "level", kind: "field", path: "level", heading: "LEVEL" },
    { id: "qto.length", kind: "field", path: "qto.length", heading: "LENGTH" },
    { id: "qto.volume", kind: "field", path: "qto.volume", heading: "CONCRETE", total: true },
  ],
  filters: [{ path: "material.id", op: "equals", value: "struct.precast_concrete" }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: true,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

/** The tie beams' type and the two beams. Run after `showcasePrecastBay`. */
export function showcaseConcreteTieBeams(): readonly Command[] {
  const tie = (id: string, mark: string, y: number): Command => ({
    type: "create_element",
    elementId: id,
    levelId: "L1",
    kind: "beam",
    typeId: TIE_BEAM_TYPE,
    label: "RB24/16",
    placement: { kind: "line", start: at(0, y), end: at(BAY, y) },
    baseOffsetMm: 3 * FT,
    values: { mark },
  });
  return [
    {
      type: "create_element_type",
      typeId: TIE_BEAM_TYPE,
      name: "Precast tie beam RB24/16 (plain beam)",
      forKinds: ["beam"],
      size: { widthMm: 16 * IN, depthMm: 24 * IN },
      values: { "struct.section": "RB24/16", "material.id": "struct.precast_concrete" },
    },
    tie("s501-tb1", "TB-1", 0),
    tie("s501-tb2", "TB-2", SPAN),
  ];
}

/** The project rule on the two tie beams, and the synthetic ratio recorded on each. */
export const TIE_BEAM_RULE = "showcase.tie_beam_ratio";
export const TIE_BEAM_RATIOS: Readonly<Record<string, number>> = { "s501-tb1": 0.82, "s501-tb2": 1.14 };

/**
 * One rule on two beams, which stand in no room: TB-1 is within the limit and
 * TB-2 is over it, so the Checklist and the findings list TB-2 as not met. The
 * ratios are invented to show the check, not worked out from the bay's loads.
 */
export function showcaseTieBeamCheck(): readonly Command[] {
  return [
    {
      type: "add_local_rule",
      rule: {
        ruleId: TIE_BEAM_RULE,
        title: "Tie beam demand to capacity ratio",
        summary: "The ratio of demand to capacity recorded on a tie beam is at most one.",
        discipline: "structure",
        citation: { instrument: "Synthetic Showcase brief", edition: "1", section: "S-503" },
        applies: { classes: ["struct.beam"] },
        appliesAt: { anchors: TIE_BEAM_IDS.map((id) => ({ kind: "element", id })) },
        reads: ["determination.demand_capacity_ratio"],
        parameters: { limit: { value: 1, unit: "1" } },
        produces: [{ key: "showcase.tie_beam_ratio", anchor: "element", value: "{param.limit}", unit: "1", compare: "at_most", delivered: "determination.demand_capacity_ratio" }],
        verification: { status: "proposed" },
      },
    },
    ...TIE_BEAM_IDS.map((id): Command => ({
      type: "record_determination",
      determinationId: `det-${id}-ratio`,
      subject: { kind: "element", id },
      key: "demand_capacity_ratio",
      value: TIE_BEAM_RATIOS[id] ?? 1,
      unit: "1",
      title: "Tie beam demand to capacity ratio",
      reasoning: "Synthetic ratio that shows a check on a single beam. It is not worked out from this bay's loads.",
      publicNote: "Synthetic demonstration ratio.",
      decidedBy: "MutinyBIM Showcase",
      confidence: "low",
    })),
  ];
}

/** The Level 1 plan, the schedule and sheet S-503. Run after `showcasePrecastSheet`. */
export function showcaseBeamConcreteSheet(model: ModelState): readonly Command[] {
  const ids = TIE_BEAM_IDS.filter((id) => model.elements[id] !== undefined);
  return [
    { type: "assign_elements_to_group", ids, groupId: PRECAST_GROUP },
    {
      type: "create_view",
      viewId: BEAM_CONCRETE_PLAN_VIEW,
      name: "Precast bay Level 1 tie beam plan",
      viewType: "floor_plan",
      crop: { min: at(-8, -14), max: at(BAY + 12, SPAN + 14) },
      props: { level: "Level 1", scale: 96, discipline: "structure", groupDisplay: { [PRECAST_GROUP]: "show" } },
    },
    {
      type: "create_view",
      viewId: BEAM_CONCRETE_SECTION_VIEW,
      name: "Precast bay section across the tie beams",
      viewType: "section",
      crop: { min: { x: 6 * FT, y: -1 * FT }, max: { x: 86 * FT, y: 22 * FT } },
      props: {
        scale: 96,
        discipline: "structure",
        groupDisplay: { [PRECAST_GROUP]: "show" },
        // Midway between the columns, across TB-1 and LB-1 (south) and TB-2 and IT-1 (north), looking east.
        section: { start: at(BAY / 2, -6), end: at(BAY / 2, SPAN + 12), depthMm: 1 * FT, direction: -1, referencingViewId: BEAM_CONCRETE_PLAN_VIEW, showInDisciplines: ["structure"] },
      },
    },
    { type: "create_view", viewId: BEAM_CONCRETE_SCHEDULE_VIEW, name: "Precast Bay Beam Concrete Takeoff", viewType: "schedule", props: { discipline: "structure", scheduleV2: BEAM_CONCRETE_SCHEDULE } },
    {
      type: "create_view", viewId: "view-s503-code", name: "Tie beam reference", viewType: "schedule",
      props: { discipline: "structure", scheduleV2: {
        name: "TIE BEAM CHECK BASIS", source: { kind: "classes", classes: ["doc.code_reference"], includeSubclasses: true },
        columns: ["citation", "title", "verification"].map((path) => ({ id: path, kind: "field" as const, path })),
        filters: [{ path: "rule_id", op: "equals", value: TIE_BEAM_RULE }], sort: [], groups: [], grandTotals: false,
        itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.3, emptyText: "NONE" },
      } },
    },
    { type: "create_sheet", sheetId: BEAM_CONCRETE_SHEET, number: "S-503", name: "PRECAST BAY BEAM CONCRETE TAKEOFF", discipline: "structure", group: "Structural", sortOrder: 358 },
    { type: "place_viewport", viewportId: "vp-s503-code", sheetId: BEAM_CONCRETE_SHEET, viewId: "view-s503-code", center: { x: 498, y: 411 } },
    { type: "place_viewport", viewportId: "vp-s503-plan", sheetId: BEAM_CONCRETE_SHEET, viewId: BEAM_CONCRETE_PLAN_VIEW, center: { x: 170, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s503-section", sheetId: BEAM_CONCRETE_SHEET, viewId: BEAM_CONCRETE_SECTION_VIEW, center: { x: 520, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s503-schedule", sheetId: BEAM_CONCRETE_SHEET, viewId: BEAM_CONCRETE_SCHEDULE_VIEW, center: { x: 540, y: 300 } },
    {
      type: "create_text_note",
      itemId: "note-s503-basis",
      ownerId: BEAM_CONCRETE_SHEET,
      at: { x: 400, y: 440 },
      width: 250,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "BEAM CONCRETE TAKEOFF BASIS", bold: true }] },
        { runs: [{ text: "1. A BEAM THAT NAMES A CATALOGUE SECTION (ITS PRECAST CLASS, OR A PLAIN BEAM WHOSE TYPE NAMES ONE, AS TB-1 AND TB-2 DO): SECTION AREA × PLAN LENGTH, NOT THE BOX AROUND IT." }] },
        { runs: [{ text: "2. ANY OTHER BEAM WITH A STATED SIZE: WIDTH × VERTICAL DEPTH × PLAN LENGTH, FROM ITS OWN SIZE OR ITS TYPE'S." }] },
        { runs: [{ text: "3. A BEAM WITH NO SIZE AND NO SECTION HAS NO CONCRETE VOLUME: ITS CELL STAYS BLANK, NEVER ZERO OR A GUESS." }] },
        { runs: [{ text: "4. TOTAL INCLUDES PRECAST MATERIAL IN THE BAY AND ON RAMP S-202. SYNTHETIC DEMONSTRATION FRAMING, NOT FOR CONSTRUCTION." }] },
        { runs: [{ text: `5. ONE PROJECT RULE CHECKS EACH TIE BEAM'S RECORDED DEMAND TO CAPACITY RATIO, AT MOST 1.0. TB-1 (${TIE_BEAM_RATIOS["s501-tb1"]}) MEETS IT. TB-2 (${TIE_BEAM_RATIOS["s501-tb2"]}) DOES NOT, SO THE CHECKLIST LISTS IT AS NOT MET. THE RATIOS ARE SYNTHETIC, NOT WORKED OUT FROM THIS BAY.` }] },
      ],
    },
  ];
}
