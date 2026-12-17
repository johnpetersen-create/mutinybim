// SPDX-License-Identifier: Apache-2.0
import { frameShiftMm, levelElevationOf, type Command, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of P-106's vent riser.
const X0 = 270_000;
const Y0 = 290_000;

export const VENT_HEADER_SLOPE_SYSTEM = "sys-p110-vent";
export const VENT_HEADER_SLOPE_DRAIN_SYSTEM = "sys-p110-drain";
export const VENT_HEADER_SLOPE_SHEET = "sheet-p110";
export const VENT_HEADER_SLOPE_PLAN = "view-p110-vent-header-slope";
export const VENT_HEADER_SLOPE_ELEVATION = "view-p110-vent-header-slope-elev";
/** The stack, the header routed graded, and the header drawn level then re-graded in place. */
export const VENT_HEADER_SLOPE_STACK = "p110-stack";
export const VENT_HEADER_SLOPE_ROUTED = "p110-routed";
export const VENT_HEADER_SLOPE_REGRADED = "p110-regraded";
/** The two branch vents off the level header's double vent tee (#1358): north and south. */
export const VENT_HEADER_SLOPE_BRANCHES = ["p110-branch-n", "p110-branch-s"] as const;
/** Where the double vent tee sits on the level header, east of the stack. */
export const VENT_HEADER_SLOPE_TEE_FT = 6;
/** 1/8 in. per ft. */
export const VENT_HEADER_SLOPE_IN_PER_FT = 0.125;
/** Heights above Level 2: the routed header's far end, the level header as drawn, and the drain under the floor. */
export const VENT_HEADER_SLOPE_ROUTED_MM = 6 * FT;
export const VENT_HEADER_SLOPE_LEVEL_MM = 7 * FT;
const DRAIN_MM = -1 * FT;

const VENT = { id: VENT_HEADER_SLOPE_SYSTEM, kind: "vent" as const, name: "Graded vent header demo" };
const DRAIN = { id: VENT_HEADER_SLOPE_DRAIN_SYSTEM, kind: "sanitary" as const, name: "Graded vent header demo drain" };
const pipe = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });

/**
 * P-110: a 3" PVC drain under Level 2 with a 3" vent stack up off its top
 * through the roof. Two 2" dry-vent headers leave the stack; each drops at its
 * far end into the drain it vents, so it is held at both ends. The west one is
 * routed graded (`slopeInPerFt` on a vent route); the east one is drawn level,
 * as found on a hosted model, and `showcaseVentHeaderRegrade` grades it in the
 * next edit. Synthetic, on its own systems, far outside the campus and hidden
 * in every other view.
 */
/** Where each branch vent's fixture drain leaves the 3" drain: under the tee (north), 2 ft east of it (south). */
const branchDrainX = (i: number) => X0 + (VENT_HEADER_SLOPE_TEE_FT + (i === 0 ? 0 : 2)) * FT;

export function showcaseVentHeaderRuns(model: ModelState): readonly Command[] {
  const top = frameShiftMm(model.elements, "ROOF", "L2") + FT;
  const stack = pt(X0, Y0);
  const west = pt(X0 - 10 * FT, Y0);
  const east = pt(X0 + 10 * FT, Y0);
  return [
    { type: "route_run", idPrefix: `${VENT_HEADER_SLOPE_STACK}-drain`, levelId: "L2", domain: "pipe", size: pipe(3), system: DRAIN, elevationMm: DRAIN_MM, slopeInPerFt: 0.25, flow: "with_points", points: [pt(west.x - 2 * FT, Y0), pt(east.x + 2 * FT, Y0)] },
    // The stack: straight up off the drain's top, through the roof.
    { type: "route_run", idPrefix: VENT_HEADER_SLOPE_STACK, levelId: "L2", domain: "pipe", size: pipe(3), system: VENT, elevationMm: top, from: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_STACK}-drain-s1`, face: "top" }, points: [stack, { ...stack, elevationMm: top }] },
    // West: routed graded. It leaves the stack and rises 1/8" per ft to its far end, then drops into the drain.
    { type: "route_run", idPrefix: VENT_HEADER_SLOPE_ROUTED, levelId: "L2", domain: "pipe", size: pipe(2), system: VENT, elevationMm: VENT_HEADER_SLOPE_ROUTED_MM, slopeInPerFt: VENT_HEADER_SLOPE_IN_PER_FT, from: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_STACK}-s2` }, points: [stack, west], to: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_STACK}-drain-s1`, face: "top" } },
    // East: drawn level, as found.
    { type: "route_run", idPrefix: VENT_HEADER_SLOPE_REGRADED, levelId: "L2", domain: "pipe", size: pipe(2), system: VENT, elevationMm: VENT_HEADER_SLOPE_LEVEL_MM, from: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_STACK}-s2` }, points: [stack, east], to: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_STACK}-drain-s1`, face: "top" } },
    // Two 2" fixture drains off the 3" drain, capped at their fixture ends: one north under the tee, one south 2 ft east of it.
    ...VENT_HEADER_SLOPE_BRANCHES.map((idPrefix, i): Command => {
      const x = branchDrainX(i);
      return { type: "route_run", idPrefix: `${idPrefix}-drain`, levelId: "L2", domain: "pipe", size: pipe(2), system: DRAIN, elevationMm: DRAIN_MM, from: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_STACK}-drain-s1` }, points: [pt(x, Y0), pt(x, Y0 + (i === 0 ? 4 : -4) * FT)], capEnd: true };
    }),
    // Two 1 1/2" branch vents leave the east header from opposite sides at one point (a double vent tee) and
    // run level (the south one turning east) to drop onto the fixture drain each one vents (#1358).
    ...VENT_HEADER_SLOPE_BRANCHES.map((idPrefix, i): Command => {
      const tee = pt(X0 + VENT_HEADER_SLOPE_TEE_FT * FT, Y0);
      const y = Y0 + (i === 0 ? 3 : -3) * FT;
      const points = i === 0 ? [tee, pt(tee.x, y)] : [tee, pt(tee.x, y), pt(branchDrainX(i), y)];
      return { type: "route_run", idPrefix, levelId: "L2", domain: "pipe", size: pipe(1.5), system: VENT, elevationMm: VENT_HEADER_SLOPE_LEVEL_MM, from: { kind: "run_branch", segmentId: `${VENT_HEADER_SLOPE_REGRADED}-s1` }, points, to: { kind: "run_branch", segmentId: `${idPrefix}-drain-s1`, face: "top" } };
    }),
  ];
}

/**
 * The fix for the level header, with the kernel's own command (what
 * `routes.slope` sends): the end at the stack holds, the far end rises 1/8" per
 * ft and the riser down to the drain stretches. The double vent tee keeps its
 * station on the graded centreline; its two branch vents rise with it and
 * their drops stretch (#1358). Run after `showcaseVentHeaderRuns`.
 */
export function showcaseVentHeaderRegrade(model: ModelState): readonly Command[] {
  const header = model.elements[`${VENT_HEADER_SLOPE_REGRADED}-s1`];
  if (header?.kind !== "run_segment" || Math.abs(header.start.z - header.end.z) > 0.01) throw new Error(`showcase: ${VENT_HEADER_SLOPE_REGRADED}-s1 should be drawn level before it is graded`);
  // Moving the tee carries both arms without changing their pitch. Grade each
  // arm explicitly from the tee outwards, including the south arm's return.
  const [north, south] = VENT_HEADER_SLOPE_BRANCHES;
  return [`${VENT_HEADER_SLOPE_REGRADED}-s1`, `${north}-s1`, `${south}-s1`, `${south}-s2`].map((segmentId): Command => ({
    type: "set_slope", segmentId, inPerFt: VENT_HEADER_SLOPE_IN_PER_FT, flow: "toward_start", keep: "downstream",
  }));
}

/** The sheet, its plan, its elevation and its note, with every piece kept to those views. Run after `showcaseVentHeaderRegrade`. */
export function showcaseVentHeaderSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p110-vent-header-slope";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && (el.systemId === VENT_HEADER_SLOPE_SYSTEM || el.systemId === VENT_HEADER_SLOPE_DRAIN_SYSTEM))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-110 Graded Vent Headers", description: "Two dry-vent headers graded back to their stack; shown only on P-110.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: VENT_HEADER_SLOPE_PLAN,
      name: "Vent stack, headers and drain",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 14 * FT, Y0 - 5 * FT), max: pt(X0 + 14 * FT, Y0 + 4 * FT) },
      props: { level: "Level 2", discipline: "plumbing", scale: 48, viewBottomMm: Math.round(-2 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    // Looking north at the headers: each falls back toward the stack.
    {
      type: "create_view",
      viewId: VENT_HEADER_SLOPE_ELEVATION,
      name: "Vent headers, looking north",
      viewType: "elevation",
      crop: { min: pt(FT, levelElevationOf(model.elements, "L1_CLG") - FT), max: pt(29 * FT, levelElevationOf(model.elements, "ROOF") + 2 * FT) },
      props: {
        scale: 48,
        discipline: "plumbing",
        groupDisplay: { [groupId]: "show" },
        section: { start: pt(X0 - 15 * FT, Y0 - 6 * FT), end: pt(X0 + 15 * FT, Y0 - 6 * FT), depthMm: Math.round(10 * FT), direction: 1 },
      },
    },
    // Size and slope read from the headers.
    ...[
      { id: "routed", element: `${VENT_HEADER_SLOPE_ROUTED}-s1`, at: pt(X0 - 5 * FT, Y0 + 2.5 * FT) },
      { id: "regraded", element: `${VENT_HEADER_SLOPE_REGRADED}-s1`, at: pt(X0 + 3.5 * FT, Y0 + 2.5 * FT) },
    ].map(({ id, element, at }): Command => ({
      type: "add_drawing_item", itemId: `tag-p110-${id}`, ownerId: VENT_HEADER_SLOPE_PLAN, shape: "tag", points: [at],
      tag: { elementId: element, template: "fields", fields: ["pipe.size", "pipe.slope"], leader: true, anchorT: 0.5, mask: true },
    })),
    { type: "create_sheet", sheetId: VENT_HEADER_SLOPE_SHEET, number: "P-110", name: "GRADED VENT HEADERS", discipline: "plumbing", group: "Plumbing", sortOrder: 610 },
    { type: "place_viewport", viewportId: "vp-p110-vent-header-slope-elev", sheetId: VENT_HEADER_SLOPE_SHEET, viewId: VENT_HEADER_SLOPE_ELEVATION, center: { x: 330, y: 250 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p110-vent-header-slope", sheetId: VENT_HEADER_SLOPE_SHEET, viewId: VENT_HEADER_SLOPE_PLAN, center: { x: 330, y: 450 }, scale: 48 },
    {
      type: "create_text_note",
      itemId: "note-p110-vent-header-slope",
      ownerId: VENT_HEADER_SLOPE_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: VENT HEADERS GRADED BACK TO THEIR STACK (ELEVATION AND PLAN BELOW)", bold: true }] },
        { runs: [{ text: "The PVC vent stack rises from the drain below Level 2 through the roof. Each header drops into the drain at its far end. Both branches off the east header drop to their own fixture drains. IPC 905.2 calls for gravity drainage. The tags show the sizes and example grade used here." }] },
        { runs: [{ text: "West: routed graded, with slope on the vent route (routes.branch or routes.along with slope). East: drawn level, then graded in place in one edit (routes.slope): the end at the stack held, the far end rose and the riser down to the drain stretched. The double vent tee carried both branches up with it. Each branch was then graded back to the tee at the same fall." }] },
        { runs: [{ text: "A vent route given no slope stays level. New water, gas and duct routes reject a slope option. drag_run with a grip moves one end together with everything joined there, so it is not how a header is graded. The vent-header-slope script demonstrates both." }] },
      ],
    },
  ];
}
