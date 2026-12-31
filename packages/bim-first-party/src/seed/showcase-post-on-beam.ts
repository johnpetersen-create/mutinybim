// SPDX-License-Identifier: Apache-2.0
import type { Command, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";

/**
 * S-508 (#1513): what a post stands on. A 12 ft square timber frame: a post on
 * a footing at each corner, a beam along each side with its top at Level 2,
 * and five posts on Level 2. TP-5 to TP-8 stand over the corner posts. TP-9
 * stands in the middle of beam TB-1.
 *
 * The gravity load path places TP-9 at mid-span on TB-1 and transfers
 * whatever load it counts on TP-9 there as a point load. Only TP-9 triggers
 * `struct.column_on_beam`, a reminder to check the transfer beam and bearing
 * seat. Move or delete TB-1 and `struct.footing_unsupported` reports the
 * missing support instead.
 *
 * The posts are 8 x 8 (7 1/2 in. square), so each beam bears 3 3/4 in. and
 * `struct.bearing_length` has nothing to report here. That rule is for precast
 * concrete: it doesn't check a timber seat.
 *
 * The struct.wood_beam block (#2074) checks TB-1 with TP-9's load typed in. It
 * reads TB-1's span and size from the model. Its design values are sample
 * numbers, not those of a species or grade.
 *
 * The beam schedule prints each beam's own 7 1/2 x 11 1/4 in. size. The load
 * path counts no load on these beams, so their moment and reaction are blank.
 *
 * Synthetic, in its own group, shown only on S-508.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 540_000;
const Y0 = 400_000;
const BAY_FT = 12;
const POST_IN = 7.5;
const BEAM_DEPTH_IN = 11.25;
const at = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) });

/** The frame's member ids (the load-path test counts the campus without them). */
export const POST_ON_BEAM_IDS = {
  footings: ["s508-ftg-1", "s508-ftg-2", "s508-ftg-3", "s508-ftg-4"],
  groundPosts: ["s508-post-1", "s508-post-2", "s508-post-3", "s508-post-4"],
  beams: ["s508-beam-1", "s508-beam-2", "s508-beam-3", "s508-beam-4"],
  upperPosts: ["s508-post-5", "s508-post-6", "s508-post-7", "s508-post-8", "s508-post-9"],
} as const;
/** TB-1's live wood beam calculation on S-508: sample loads and design values. */
export const POST_ON_BEAM_CALC_BLOCK = "calc-s508-tb1";
const TB1_CHECK = {
  material: "sawn_lumber", dead_plf: 60, live_plf: 120,
  point_dead_lbf: 900, point_live_lbf: 1500, point_at_ft: BAY_FT / 2, point_label: "TP-9",
  fb_psi: 1000, fv_psi: 150, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  design_value_source: "SAMPLE NUMBERS, not a real species or grade",
  compression_edge: "unbraced", bearing_length_in: POST_IN / 2,
  live_deflection_limit: 360, total_deflection_limit: 240,
} as const;
/** Left out of S-101's footing schedule: it lists the campus's footings. */
export const POST_ON_BEAM_FOOTING_MARKS = ["TF-1", "TF-2", "TF-3", "TF-4"] as const;
export const POST_ON_BEAM_SHEET = "sheet-s508-post-on-beam";
export const POST_ON_BEAM_PLAN_VIEW = "view-s508-plan";
export const POST_ON_BEAM_SECTION_VIEW = "view-s508-section";
export const POST_ON_BEAM_SCHEDULE_VIEW = "view-s508-beams";
export const POST_ON_BEAM_GROUP = "group-s508-post-on-beam";

/** The stock beam schedule's fields that apply to a plain timber beam, with its width. */
export const POST_ON_BEAM_SCHEDULE: ScheduleDefinitionV2 = {
  name: "TIMBER BEAM SCHEDULE",
  source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "length", kind: "field", path: "length", heading: "SPAN" },
    { id: "width", kind: "field", path: "width", heading: "WIDTH" },
    { id: "depth", kind: "field", path: "depth", heading: "DEPTH" },
    { id: "max_moment", kind: "field", path: "max_moment", heading: "MAX MOMENT" },
    { id: "end_reaction", kind: "field", path: "end_reaction", heading: "END REACTION" },
  ],
  filters: [{ path: "group_id", op: "equals", value: POST_ON_BEAM_GROUP }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

export function showcasePostOnBeam(): readonly Command[] {
  const ids = POST_ON_BEAM_IDS;
  const show = { [POST_ON_BEAM_GROUP]: "show" as const };
  const corners = [[0, 0], [BAY_FT, 0], [BAY_FT, BAY_FT], [0, BAY_FT]] as const;
  const square = { widthMm: POST_IN * IN, depthMm: POST_IN * IN };
  const tag = (view: string, elementId: string, x: number, y: number): Command => ({
    type: "add_drawing_item", itemId: `tag-${view}-${elementId}`, ownerId: view, shape: "tag", points: [{ x: Math.round(x), y: Math.round(y) }], tag: { elementId, template: "mark", leader: false, mask: true },
  });
  const planTag = (elementId: string, x: number, y: number) => { const p = at(x, y); return tag(POST_ON_BEAM_PLAN_VIEW, elementId, p.x, p.y); };
  // Section coordinates: feet from TP-1 along TB-1, and feet above Level 1.
  const cutTag = (elementId: string, x: number, z: number) => tag(POST_ON_BEAM_SECTION_VIEW, elementId, (x + 3) * FT, z * FT);
  const upper = [...corners, [BAY_FT / 2, 0]] as const;
  return [
    { type: "create_group", groupId: POST_ON_BEAM_GROUP, name: "S-508 Posts on Beams", description: "A timber frame with one post standing on a beam, shown only on S-508.", defaultVisibility: "hide" },
    ...([[0, 1], [1, 2], [2, 3], [3, 0]] as const).flatMap(([i, next]): Command[] => {
      const [x, y] = corners[i], [x2, y2] = corners[next];
      return [
        {
          type: "create_element", elementId: ids.footings[i], levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
          placement: { kind: "point", position: at(x, y) }, baseOffsetMm: 0, size: { widthMm: Math.round(2 * FT), depthMm: Math.round(2 * FT) }, values: { mark: POST_ON_BEAM_FOOTING_MARKS[i] },
        },
        {
          type: "create_element", elementId: ids.groundPosts[i], levelId: "L1", kind: "column", material: "timber",
          placement: { kind: "point", position: at(x, y) }, size: square, topLevelId: "L2", topOffsetMm: -BEAM_DEPTH_IN * IN, values: { mark: `TP-${i + 1}` },
        },
        {
          type: "create_element", elementId: ids.beams[i], levelId: "L2", kind: "beam", label: `TB-${i + 1}`,
          placement: { kind: "line", start: at(x, y), end: at(x2, y2) }, size: { widthMm: POST_IN * IN, depthMm: BEAM_DEPTH_IN * IN }, values: { mark: `TB-${i + 1}` },
        },
      ];
    }),
    ...([0, 1, 2, 3, 4] as const).map((i): Command => {
      const [x, y] = upper[i];
      return {
        type: "create_element", elementId: ids.upperPosts[i], levelId: "L2", kind: "column", material: "timber",
        placement: { kind: "point", position: at(x, y) }, size: { ...square, heightMm: Math.round(8 * FT) }, values: { mark: `TP-${i + 5}` },
      };
    }),
    { type: "assign_elements_to_group", groupId: POST_ON_BEAM_GROUP, ids: [...ids.footings, ...ids.groundPosts, ...ids.beams, ...ids.upperPosts] },
    {
      type: "create_view", viewId: POST_ON_BEAM_PLAN_VIEW, name: "Posts On Beams Plan", viewType: "floor_plan",
      crop: { min: at(-3, -3), max: at(BAY_FT + 3, BAY_FT + 3) },
      props: { level: "Level 2", scale: 24, discipline: "structure", groupDisplay: show },
    },
    {
      type: "create_view", viewId: POST_ON_BEAM_SECTION_VIEW, name: "Section Along TB-1 Under TP-9", viewType: "section",
      crop: { min: { x: 0, y: -3 * FT }, max: { x: (BAY_FT + 11) * FT, y: 22 * FT } },
      props: {
        scale: 48, discipline: "structure", groupDisplay: show,
        section: { start: at(-3, 0), end: at(BAY_FT + 8, 0), depthMm: Math.round(2 * FT), direction: 1, referencingViewId: POST_ON_BEAM_PLAN_VIEW, showInDisciplines: ["structure"] },
      },
    },
    planTag(ids.upperPosts[0], 1.1, 0.9), planTag(ids.upperPosts[1], BAY_FT - 1.1, 0.9), planTag(ids.upperPosts[2], BAY_FT - 1.1, BAY_FT - 0.9), planTag(ids.upperPosts[3], 1.1, BAY_FT - 0.9),
    planTag(ids.upperPosts[4], BAY_FT / 2, 0.9), planTag(ids.beams[0], BAY_FT / 4, 0.9),
    cutTag(ids.groundPosts[0], 1.5, 5), cutTag(ids.groundPosts[1], BAY_FT - 1.5, 5), cutTag(ids.beams[0], BAY_FT / 2, 10.2),
    cutTag(ids.upperPosts[0], 1.5, 17), cutTag(ids.upperPosts[4], BAY_FT / 2 + 1.5, 17), cutTag(ids.upperPosts[1], BAY_FT - 1.5, 15),
    { type: "create_view", viewId: POST_ON_BEAM_SCHEDULE_VIEW, name: "Timber Beam Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: POST_ON_BEAM_SCHEDULE } },
    { type: "create_sheet", sheetId: POST_ON_BEAM_SHEET, number: "S-508", name: "POSTS ON BEAMS", discipline: "structure", group: "Structural", sortOrder: 361.75 },
    { type: "place_viewport", viewportId: "vp-s508-plan", sheetId: POST_ON_BEAM_SHEET, viewId: POST_ON_BEAM_PLAN_VIEW, center: { x: 170, y: 390 } },
    { type: "place_viewport", viewportId: "vp-s508-section", sheetId: POST_ON_BEAM_SHEET, viewId: POST_ON_BEAM_SECTION_VIEW, center: { x: 170, y: 160 } },
    { type: "place_viewport", viewportId: "vp-s508-beams", sheetId: POST_ON_BEAM_SHEET, viewId: POST_ON_BEAM_SCHEDULE_VIEW, center: { x: 490, y: 390 } },
    {
      type: "create_text_note", itemId: "note-s508-posts", ownerId: POST_ON_BEAM_SHEET, at: { x: 340, y: 120 }, width: 300, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WHAT EACH POST STANDS ON (struct.column_on_beam)", bold: true }] },
        { runs: [{ text: "1. TP-1 TO TP-4 STAND ON FOOTINGS. TP-5 TO TP-8 STAND ON TP-1 TO TP-4. NOTHING IS REPORTED FOR THEM." }] },
        { runs: [{ text: "2. TP-9 STANDS ON TB-1 AT MID-SPAN. THE LOAD PATH TRANSFERS COUNTED LOADS FROM TP-9 TO TB-1 THERE. THE WARNING REMINDS YOU TO CHECK THE TRANSFER BEAM AND BEARING SEAT." }] },
        { runs: [{ text: "3. MOVE, LOWER OR DELETE TB-1 AND AN ERROR REPLACES THE WARNING (struct.footing_unsupported): NO FOOTING BELOW TP-9." }] },
        { runs: [{ text: "4. \"STANDS ON\" IS POSITION ONLY. IT DOES NOT SAY THE BEAM IS STRONG ENOUGH. THE WOOD BEAM CHECK (struct.wood_beam) USES SAMPLE LOADS AND DESIGN VALUES." }] },
        { runs: [{ text: "5. THE timber-post-and-beam-stages EXAMPLE BUILDS A FRAME LIKE THIS IN FOUR STAGES. SYNTHETIC, NOT FOR CONSTRUCTION." }] },
        { runs: [{ text: "6. THE BEAM SCHEDULE LEAVES MOMENT AND REACTION BLANK: THE LOAD PATH COUNTS NO LOAD ON THESE BEAMS, SO IT CALCULATED NOTHING. A CALCULATED ZERO PRINTS AS 0. THE WOOD BEAM CHECK'S LOADS ARE TYPED IN." }] },
      ],
    },
    {
      type: "add_field_block", itemId: POST_ON_BEAM_CALC_BLOCK, sheetId: POST_ON_BEAM_SHEET, at: { x: 600, y: 225 }, textSize: 1.9,
      block: { template: "Wood beam (NDS 2018 or 2024)", title: "TB-1 WOOD BEAM CHECK, TP-9 AT MID-SPAN", subjectId: ids.beams[0], calc: { template: "struct.wood_beam", options: { ...TB1_CHECK } } },
    },
  ];
}
