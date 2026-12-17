// SPDX-License-Identifier: Apache-2.0
import { frameShiftMm, levelElevationOf, type Command, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of the P-104 moved stacks.
const X0 = 270_000;
const Y0 = 274_000;

export const VENT_DEAD_LEG_SYSTEM = "sys-p106-vent-dead-leg";
export const VENT_DEAD_LEG_DRAIN_SYSTEM = "sys-p106-drain";
/** The riser trimmed back to its tee, now an elbow. */
export const VENT_DEAD_LEG_TRIMMED = "p106-vtr";
/** The second riser, whose header is a size smaller: trimmed back, its tee becomes a 3" elbow with a 3x2 reducer on the header. */
export const VENT_DEAD_LEG_REDUCED = "p106-vtr2";
export const VENT_DEAD_LEG_SHEET = "sheet-p106";
export const VENT_DEAD_LEG_PLAN = "view-p106-vent-dead-leg";
export const VENT_DEAD_LEG_ELEVATION = "view-p106-vent-dead-leg-elev";
/** Heights above Level 2: the header tee, the capped foot of the dead leg and the drain the header vents. */
export const VENT_DEAD_LEG_TEE_MM = 5 * FT;
export const VENT_DEAD_LEG_FOOT_MM = 2 * FT;
const DRAIN_MM = -1 * FT;

const VENT = { id: VENT_DEAD_LEG_SYSTEM, kind: "vent" as const, name: "Vent dead leg demo" };
const DRAIN = { id: VENT_DEAD_LEG_DRAIN_SYSTEM, kind: "sanitary" as const, name: "Vent dead leg demo drain" };
const pipe = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
/** Each riser: its id prefix, its station east of the first (ft) and its header's size (in.). */
const RISERS: readonly (readonly [string, number, number])[] = [
  [VENT_DEAD_LEG_TRIMMED, 0, 3],
  [VENT_DEAD_LEG_REDUCED, 14, 2],
];
const riserAt = (stationFt: number) => pt(X0 + stationFt * FT, Y0);

/**
 * P-106: two 3" PVC vent-through-roof risers on Level 2, each with a header
 * tee 5 ft up; each header runs 6 ft east and drops to the 3" drain under the
 * floor it vents. The first header is 3", the second 2" (a reducing tee). As
 * drawn, each riser runs on below its tee as a capped dead leg down to 2 ft
 * with nothing under it. Synthetic, on its own systems, far outside
 * the campus and hidden in every other view. This step draws it as found;
 * `showcaseVentDeadLegTrim` fixes it in the next edit, so the Showcase only
 * ever shows the trimmed result (the as-found leg lives in the example and
 * the kernel tests).
 */
export function showcaseVentDeadLegRuns(model: ModelState): readonly Command[] {
  const top = frameShiftMm(model.elements, "ROOF", "L2") + FT;
  return RISERS.flatMap(([prefix, station, headerIn]): Command[] => {
    const at = riserAt(station);
    const drainX = at.x + 6 * FT;
    return [
      { type: "route_run", idPrefix: `${prefix}-riser`, levelId: "L2", domain: "pipe", size: pipe(3), system: VENT, elevationMm: top, points: [{ ...at, elevationMm: top }, { ...at, elevationMm: VENT_DEAD_LEG_FOOT_MM }], capEnd: true },
      { type: "route_run", idPrefix: `${prefix}-drain`, levelId: "L2", domain: "pipe", size: pipe(3), system: DRAIN, elevationMm: DRAIN_MM, slopeInPerFt: 0.25, flow: "with_points", points: [pt(drainX, at.y + 3 * FT), pt(drainX, at.y - 3 * FT)] },
      // The header: up off the drain's top, then west into the riser, where it takes a tee.
      { type: "route_run", idPrefix: `${prefix}-header`, levelId: "L2", domain: "pipe", size: pipe(headerIn), system: VENT, elevationMm: VENT_DEAD_LEG_TEE_MM, from: { kind: "run_branch", segmentId: `${prefix}-drain-s1`, face: "top" }, points: [pt(drainX, at.y), at], to: { kind: "run_branch", segmentId: `${prefix}-riser-s1` } },
    ];
  });
}

/**
 * The fix, with the kernel's own command (what `routes.trimExtend` with
 * `mode: "axis"` and `toFitting` sends): each riser is trimmed back to its
 * tee, which becomes an elbow, and the leg's cap goes. Below the 2" header
 * the elbow is 3" with a 3x2 reducer on the header, in the same edit. Run
 * after `showcaseVentDeadLegRuns`.
 */
export function showcaseVentDeadLegTrim(model: ModelState): readonly Command[] {
  return RISERS.map(([prefix]): Command => {
    const riser = model.elements[`${prefix}-riser-s1`];
    const tee = riser?.kind === "run_segment" ? riser.branches[0] : undefined;
    if (!tee) throw new Error(`showcase: ${prefix} has no header tee to trim back to`);
    return { type: "trim_extend_runs", mode: "axis", primaryId: `${prefix}-riser-s1`, toFittingId: tee, idPrefix: `${prefix}-trim` };
  });
}

/** The sheet, its plan, its elevation and its note, with every piece kept to those views. Run after `showcaseVentDeadLegTrim`. */
export function showcaseVentDeadLegSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p106-vent-dead-leg";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && /^p106-/.test(el.id))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-106 Vent Dead Leg", description: "A VTR riser whose capped dead leg was trimmed back to its header tee; shown only on P-106.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: VENT_DEAD_LEG_PLAN,
      name: "Vent riser, header and drain",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 3 * FT, Y0 - 5 * FT), max: pt(X0 + 23 * FT, Y0 + 5 * FT) },
      props: { level: "Level 2", discipline: "plumbing", scale: 24, viewBottomMm: Math.round(-2 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    // Looking north at the riser: the elbow that replaced the tee, with no leg below it, reads in elevation.
    {
      type: "create_view",
      viewId: VENT_DEAD_LEG_ELEVATION,
      name: "Vent riser, looking north",
      viewType: "elevation",
      // Include the lower datum so its line clears the printed view title.
      crop: { min: pt(FT, levelElevationOf(model.elements, "L1_CLG") - FT), max: pt(27 * FT, levelElevationOf(model.elements, "ROOF") + 2 * FT) },
      props: {
        scale: 24,
        discipline: "plumbing",
        groupDisplay: { [groupId]: "show" },
        section: { start: pt(X0 - 4 * FT, Y0 - 4 * FT), end: pt(X0 + 24 * FT, Y0 - 4 * FT), depthMm: Math.round(8 * FT), direction: 1 },
      },
    },
    // Size (and the drain's slope) read from the pipes.
    ...[
      { id: "header", element: `${VENT_DEAD_LEG_TRIMMED}-header-s3`, at: pt(X0 + 3 * FT, Y0 + 2.5 * FT), t: 0.5, fields: ["pipe.size"] },
      { id: "drain", element: `${VENT_DEAD_LEG_TRIMMED}-drain-s1`, at: pt(X0 + 8 * FT, Y0 - 3.5 * FT), t: 0.25, fields: ["pipe.size", "pipe.slope"] },
      { id: "header2", element: `${VENT_DEAD_LEG_REDUCED}-header-s3`, at: pt(X0 + 17 * FT, Y0 + 2.5 * FT), t: 0.4, fields: ["pipe.size"] },
    ].map(({ id, element, at, t, fields }): Command => ({
      type: "add_drawing_item", itemId: `tag-p106-${id}`, ownerId: VENT_DEAD_LEG_PLAN, shape: "tag", points: [at],
      tag: { elementId: element, template: "fields", fields, leader: true, anchorT: t, mask: true },
    })),
    { type: "create_sheet", sheetId: VENT_DEAD_LEG_SHEET, number: "P-106", name: "VENT DEAD LEGS TRIMMED BACK TO THEIR TEES", discipline: "plumbing", group: "Plumbing", sortOrder: 606 },
    { type: "place_viewport", viewportId: "vp-p106-vent-dead-leg-elev", sheetId: VENT_DEAD_LEG_SHEET, viewId: VENT_DEAD_LEG_ELEVATION, center: { x: 330, y: 250 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-p106-vent-dead-leg", sheetId: VENT_DEAD_LEG_SHEET, viewId: VENT_DEAD_LEG_PLAN, center: { x: 330, y: 450 }, scale: 24 },
    {
      type: "create_text_note",
      itemId: "note-p106-vent-dead-leg",
      ownerId: VENT_DEAD_LEG_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: VENT DEAD LEGS TRIMMED BACK TO THEIR TEES (ELEVATION AND PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Two 3\" PVC vent-through-roof risers on Level 2. Each header tee is 5 ft up; each header runs 6 ft east and drops to the 3\" drain it vents. The left header is 3\"; the right header is 2\", on a reducing tee. As drawn, each riser ran on below its tee as a capped dead leg down to 2 ft with nothing under it, where water would stand; a vent has to drain back by gravity (IPC 905.2)." }] },
        { runs: [{ text: "Each was trimmed back to its tee in one edit along the riser's own axis (routes.trimExtend, mode \"axis\", toFitting). The legs and their caps are gone. The left tee is now a 90° elbow into its header. The right tee is now a 3\" 90° elbow with a 3x2 reducer on the header just past it, placed by the same edit, so no capped pocket is left below the header. The venting check finds nothing on either riser." }] },
        { runs: [{ text: "The terminals are shown 12\" above the Roof datum. The vent-dead-leg-trim script demonstrates the edits. A trim that would cut through another takeoff, pass the riser's other end, or move an end joined to an elbow is refused and says why." }] },
      ],
    },
  ];
}
