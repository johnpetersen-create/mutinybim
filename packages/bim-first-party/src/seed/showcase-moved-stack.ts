// SPDX-License-Identifier: Apache-2.0
import { collectRiserElements, type Command, type ElementId, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of the P-001 short takeoff.
const X0 = 270_000;
const Y0 = 262_000;

export const MOVED_STACK_SYSTEM = "sys-p104-moved-stack";
export const MOVED_STACK_DRAIN = "p104-drain";
/** The stack left as drawn, and the one moved 1 ft along the drain. */
export const MOVED_STACK_AS_DRAWN = "p104-stack-a";
export const MOVED_STACK_MOVED = "p104-stack-b";
export const MOVED_STACK_SHEET = "sheet-p104";
export const MOVED_STACK_VIEW = "view-p104-moved-stack";
export const MOVED_STACK_VIEWPORT = "vp-p104-moved-stack";
/** The stacks from the southwest with their floors marked, and from the southeast with the ceiling marked too. */
export const MOVED_STACK_ISO_VIEW = "view-p104-iso-sw";
export const MOVED_STACK_ISO_CEILING_VIEW = "view-p104-iso-se";
export const MOVED_STACK_VIEW_L2 = "view-p104-moved-stack-l2";
/** How far stack B was moved along the drain. */
export const MOVED_STACK_BY_MM = FT;
/** A third stack whose lateral has two pitched legs (north off its wye, then east), moved diagonally (#1266). */
export const MOVED_STACK_LEGS = "p104-stack-c";
/** Stack C's move: 1 ft east and 1 ft north, so both legs of its lateral change length. */
export const MOVED_STACK_LEGS_BY_MM = { x: FT, y: FT } as const;
/** Where stack C's wye leaves the drain, how far north its first leg runs and how far east its second, as drawn (ft). */
export const MOVED_STACK_LEGS_WYE_FT = 26;
export const MOVED_STACK_LEGS_NORTH_FT = 3;
export const MOVED_STACK_LEGS_EAST_FT = 4;

const SYSTEM = { id: MOVED_STACK_SYSTEM, kind: "sanitary" as const, name: "Moved stack demo" };
const pipe = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
const BASE = { type: "route_run" as const, domain: "pipe" as const, system: SYSTEM };
const STATIONS_FT: readonly (readonly [string, number])[] = [[MOVED_STACK_AS_DRAWN, 8], [MOVED_STACK_MOVED, 20]];
const stackAt = (stationFt: number) => pt(X0 + stationFt * FT, Y0 + 6 * FT);
const legsStackAt = pt(X0 + (MOVED_STACK_LEGS_WYE_FT + MOVED_STACK_LEGS_EAST_FT) * FT, Y0 + MOVED_STACK_LEGS_NORTH_FT * FT);

/**
 * P-104: two identical sanitary stacks on one building drain that falls 1/4 in.
 * per foot. Each stands 6 ft off the drain on a lateral that joins it through a
 * combination wye, rises through Level 1 and Level 2 with a one-foot stub on
 * each floor, and ends in a vent above the roof. Synthetic, on its own system,
 * far outside the campus and hidden in every other view. This first step draws
 * the drain and each stack's Level 1 part, up to Level 2's floor.
 */
export function showcaseMovedStackRuns(level2ElevationMm: number): readonly Command[] {
  return [
    { ...BASE, idPrefix: MOVED_STACK_DRAIN, levelId: "L1", size: pipe(4), elevationMm: -3 * FT, slopeInPerFt: 0.25, flow: "with_points", points: [pt(X0, Y0), pt(X0 + 32 * FT, Y0)] },
    ...STATIONS_FT.map(([prefix, station]): Command => ({ ...BASE, idPrefix: `${prefix}-l1`, levelId: "L1", size: pipe(3), elevationMm: -2 * FT, points: [stackAt(station), { ...stackAt(station), elevationMm: level2ElevationMm }] })),
    { ...BASE, idPrefix: `${MOVED_STACK_LEGS}-l1`, levelId: "L1", size: pipe(3), elevationMm: -2 * FT, points: [legsStackAt, { ...legsStackAt, elevationMm: level2ElevationMm }] },
  ];
}

/**
 * The rest of each stack: its Level 2 part, the vent, a stub on each floor and
 * the lateral to the drain. The kernel cuts a vertical run at every level it
 * passes, so the pieces to continue from and to branch off are read from the
 * model. Run after `showcaseMovedStackRuns`.
 */
export function showcaseMovedStackBranches(model: ModelState): readonly Command[] {
  const pieces = (prefix: string) =>
    Object.values(model.elements)
      .filter((el) => el.kind === "run_segment" && el.id.startsWith(`${prefix}-s`))
      .flatMap((el) => (el.kind === "run_segment" ? [el] : []))
      .sort((a, b) => a.start.z - b.start.z);
  const legs = pieces(`${MOVED_STACK_LEGS}-l1`);
  const legsFoot = legs[0];
  const legsTop = legs[legs.length - 1];
  if (!legsFoot || !legsTop) throw new Error(`showcase: ${MOVED_STACK_LEGS} has no Level 1 pieces to continue`);
  const wyeAt = pt(X0 + MOVED_STACK_LEGS_WYE_FT * FT, Y0);
  // Stack C: up to Level 2 with a stub there, on a lateral that leaves its wye north, turns east, and turns up into the stack.
  const stackC: Command[] = [
    { ...BASE, idPrefix: `${MOVED_STACK_LEGS}-l2`, levelId: "L2", size: pipe(3), elevationMm: 8 * FT, points: [{ ...legsStackAt, elevationMm: 8 * FT }], from: { kind: "run_end", elementId: legsTop.id, port: "end" } },
    { ...BASE, idPrefix: `${MOVED_STACK_LEGS}-stub2`, levelId: "L2", size: pipe(3), elevationMm: 1 * FT, points: [legsStackAt, pt(legsStackAt.x + FT, legsStackAt.y)], from: { kind: "run_branch", segmentId: `${MOVED_STACK_LEGS}-l2-s1` } },
    { ...BASE, idPrefix: `${MOVED_STACK_LEGS}-lateral`, levelId: "L1", size: pipe(3), slopeInPerFt: 0.25, points: [wyeAt, pt(wyeAt.x, legsStackAt.y), legsStackAt], from: { kind: "run_branch", segmentId: `${MOVED_STACK_DRAIN}-s1` }, to: { kind: "run_end", elementId: legsFoot.id, port: "start" } },
    // One cleanout on the east leg, 2 ft past the turn: it serves the turn and the base of the stack, and rides along when the leg stretches.
    { type: "place_run_accessory", accessoryId: `${MOVED_STACK_LEGS}-co`, segmentId: `${MOVED_STACK_LEGS}-lateral-s2`, atMm: 2 * FT, family: "dwv.cleanout_wye" },
  ];
  return [...STATIONS_FT.flatMap(([prefix, station]): Command[] => {
    const at = stackAt(station);
    const stub = pt(at.x + FT, at.y);
    const lower = pieces(`${prefix}-l1`);
    const foot = lower[0];
    const top = lower[lower.length - 1];
    // The Level 1 stub leaves 1 ft above the floor: the piece that passes that height.
    const atStub = lower.find((g) => g.start.z < 1 * FT && g.end.z > 1 * FT);
    if (!foot || !top || !atStub) throw new Error(`showcase: ${prefix} has no Level 1 pieces to continue`);
    return [
      { ...BASE, idPrefix: `${prefix}-l2`, levelId: "L2", size: pipe(3), elevationMm: 8 * FT, points: [{ ...at, elevationMm: 8 * FT }], from: { kind: "run_end", elementId: top.id, port: "end" } },
      { ...BASE, idPrefix: `${prefix}-vent`, levelId: "L2", size: pipe(3), elevationMm: 12 * FT, points: [{ ...at, elevationMm: 12 * FT }], from: { kind: "run_end", elementId: `${prefix}-l2-s1`, port: "end" } },
      { ...BASE, idPrefix: `${prefix}-stub1`, levelId: "L1", size: pipe(3), elevationMm: 1 * FT, points: [at, stub], from: { kind: "run_branch", segmentId: atStub.id } },
      { ...BASE, idPrefix: `${prefix}-stub2`, levelId: "L2", size: pipe(3), elevationMm: 1 * FT, points: [at, stub], from: { kind: "run_branch", segmentId: `${prefix}-l2-s1` } },
      { ...BASE, idPrefix: `${prefix}-lateral`, levelId: "L1", size: pipe(3), slopeInPerFt: 0.25, points: [pt(at.x, Y0), at], from: { kind: "run_branch", segmentId: `${MOVED_STACK_DRAIN}-s1` }, to: { kind: "run_end", elementId: foot.id, port: "start" } },
      // Place the stack cleanout on the sloped lateral 18 in. from the foot, before the east stack moves.
      { type: "place_run_accessory", accessoryId: `${prefix}-co`, segmentId: `${prefix}-lateral-s1`, atMm: 4.5 * FT, family: "dwv.cleanout_wye" },
    ];
  }), ...stackC];
}

/**
 * The redline: stack B moves 1 ft along the drain. One `move_elements` naming
 * what `collectRiserElements` finds from one stub (what `plumbing.moveStack`
 * sends): the wye slides along the drain and follows its fall, the lateral
 * keeps its slope and the plumb piece at the foot takes up the 1/4 in.
 * Stack C, on a lateral of two pitched legs, moves 1 ft east and 1 ft north:
 * each leg stretches 1 ft on its slope and its wye stays where it was.
 * Run after `showcaseMovedStackBranches`.
 */
export function showcaseMovedStackMove(model: ModelState): readonly Command[] {
  const riser = collectRiserElements(model.elements, `${MOVED_STACK_MOVED}-stub2-s1` as ElementId);
  // Stack C moves across both legs of its lateral: each leg that runs that way gets longer on its slope, and its wye stays.
  const legs = collectRiserElements(model.elements, `${MOVED_STACK_LEGS}-stub2-s1` as ElementId);
  return [
    { type: "move_elements", ids: [...riser.elementIds], delta: pt(MOVED_STACK_BY_MM, 0) },
    { type: "move_elements", ids: [...legs.elementIds], delta: pt(MOVED_STACK_LEGS_BY_MM.x, MOVED_STACK_LEGS_BY_MM.y) },
  ];
}

/** The sheet, its plan and its note, with every piece kept to that one view. Run after `showcaseMovedStackMove`. */
export function showcaseMovedStackSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p104-moved-stack";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && /^p104-/.test(el.id))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-104 Moved Stack", description: "Two stacks on a sloped building drain, one moved with its lateral; shown only on P-104.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: MOVED_STACK_VIEW,
      name: "Moved stack on a sloped drain",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 2 * FT, Y0 - 3 * FT), max: pt(X0 + 34 * FT, Y0 + 9 * FT) },
      props: { level: "Level 1", discipline: "plumbing", scale: 24, viewBottomMm: Math.round(-4 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    // Level 2 over the same ground: the stacks passing through and the stub each leaves on that floor.
    {
      type: "create_view",
      viewId: MOVED_STACK_VIEW_L2,
      name: "Moved stack at Level 2",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 2 * FT, Y0 - 3 * FT), max: pt(X0 + 34 * FT, Y0 + 9 * FT) },
      props: { level: "Level 2", discipline: "plumbing", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    // Size, slope and fall direction read from the pipes: the drain, then each lateral.
    ...[
      { id: "drain", element: `${MOVED_STACK_DRAIN}-s1`, at: pt(X0 + 14 * FT, Y0 - 1.6 * FT), t: 0.45 },
      { id: "lateral-a", element: `${MOVED_STACK_AS_DRAWN}-lateral-s1`, at: pt(X0 + 4.2 * FT, Y0 + 3 * FT), t: 0.5 },
      { id: "lateral-b", element: `${MOVED_STACK_MOVED}-lateral-s1`, at: pt(X0 + 25 * FT, Y0 + 3 * FT), t: 0.5 },
      { id: "lateral-c-north", element: `${MOVED_STACK_LEGS}-lateral-s1`, at: pt(X0 + 27.8 * FT, Y0 + 1.5 * FT), t: 0.5 },
      { id: "lateral-c-east", element: `${MOVED_STACK_LEGS}-lateral-s2`, at: pt(X0 + 29 * FT, Y0 + 6.5 * FT), t: 0.5 },
    ].map(({ id, element, at, t }): Command => ({
      type: "add_drawing_item", itemId: `tag-p104-${id}`, ownerId: MOVED_STACK_VIEW, shape: "tag", points: [at],
      tag: { elementId: element, template: "fields", fields: ["pipe.size", "pipe.slope"], leader: true, anchorT: t, mask: true },
    })),
    ...[MOVED_STACK_AS_DRAWN, MOVED_STACK_MOVED].map((prefix, i): Command => ({
      type: "add_drawing_item", itemId: `tag-p104-stub-${i === 0 ? "a" : "b"}`, ownerId: MOVED_STACK_VIEW_L2, shape: "tag", points: [pt(X0 + (i === 0 ? 11 : 24) * FT, Y0 + 4.2 * FT)],
      tag: { elementId: `${prefix}-stub2-s1`, template: "fields", fields: ["pipe.size", "pipe.slope"], leader: true, anchorT: 0.6, mask: true },
    })),
    { type: "create_sheet", sheetId: MOVED_STACK_SHEET, number: "P-104", name: "MOVING A STACK WITH ITS LATERAL", discipline: "plumbing", group: "Plumbing", sortOrder: 604 },
    { type: "place_viewport", viewportId: MOVED_STACK_VIEWPORT, sheetId: MOVED_STACK_SHEET, viewId: MOVED_STACK_VIEW, center: { x: 330, y: 220 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-p104-moved-stack-l2", sheetId: MOVED_STACK_SHEET, viewId: MOVED_STACK_VIEW_L2, center: { x: 330, y: 430 }, scale: 24 },
    {
      type: "create_text_note",
      itemId: "note-p104-moved-stack",
      ownerId: MOVED_STACK_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: MOVING A STACK WITH ITS LATERAL (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Two identical 3\" stacks (A and B) stand 6 ft off a 4\" building drain that falls 1/4\" per foot to the east. Each has a lateral on a combination wye, a stub on each floor and a vent above the roof." }] },
        { runs: [{ text: "The west stack is as drawn, 8 ft along the drain. The east stack was drawn 20 ft along and then moved 1 ft east as one edit (plumbing.moveStack, named by one stub). Its wye slid along the drain and dropped 1/4\" with it, its lateral kept 1/4\" per foot, and the vertical piece at its foot is 1/4\" longer." }] },
        { runs: [{ text: "READ IT ON THE PLANS", bold: true }] },
        { runs: [{ text: "1. The drain and both laterals are tagged with size and slope, read from the pipes: the move changed neither." }] },
        { runs: [{ text: "2. The east wye is 13 ft downstream of the west one (12 ft as drawn, plus the 1 ft move), so it sits 3 1/4\" lower on the drain." }] },
        { runs: [{ text: "3. On Level 2 each stack passes through with its open stub: the stub moved with its stack." }] },
        { runs: [{ text: "4. Stack C's lateral has two legs: north 3 ft off its wye, then east 4 ft to the stack. It was moved 1 ft east and 1 ft north as one edit. The leg that runs each way got 1 ft longer on its 1/4\" per foot slope, its wye stayed where it was on the drain, and the vertical piece at its foot is 1/2\" shorter for the 2 ft of rise the legs gained." }] },
        { runs: [{ text: "The move-stack and move-stack-legs scripts do the same in a demo copy. Moving the lateral and its wye whole off the drain is still refused, and a branch that ends on a fixture is refused when the move would drag the fixture." }] },
      ],
    },
  ];
}

/**
 * The same stacks as two live isometrics beside the plans. Each floor is
 * marked where a stack passes it, since an isometric has no one height for a
 * floor across the sheet. Run last among the sanitary examples: a piping
 * diagram draws every system of its kinds but those it names.
 */
export function showcaseMovedStackIsometrics(model: ModelState): readonly Command[] {
  const others = Object.values(model.elements)
    .flatMap((el) => (el.kind === "mep_system" && el.systemKind === SYSTEM.kind && el.id !== MOVED_STACK_SYSTEM ? [el.id] : []))
    .sort();
  const hints = { systemKinds: [SYSTEM.kind], hidden: others, maxWidthMm: 240, showFloorDatums: true };
  const views = [
    { viewId: MOVED_STACK_ISO_VIEW, name: "Moved stacks from the southwest", hints, center: { x: 665, y: 160 } },
    { viewId: MOVED_STACK_ISO_CEILING_VIEW, name: "Moved stacks from the southeast", hints: { ...hints, azimuth: "se" as const, showCeilingLevels: true }, center: { x: 665, y: 400 } },
  ];
  return [
    ...views.flatMap(({ viewId, name, hints: drawn, center }): Command[] => [
      { type: "create_view", viewId, name, viewType: "detail", props: { discipline: "plumbing", diagram: { kind: "plumbing_isometric", hints: drawn } } },
      { type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId: MOVED_STACK_SHEET, viewId, center },
    ]),
    {
      type: "create_text_note",
      itemId: "note-p104-isometrics",
      ownerId: MOVED_STACK_SHEET,
      at: { x: 565, y: 520 },
      width: 200,
      paragraphs: [
        { runs: [{ text: "FLOORS ON AN ISOMETRIC", bold: true }] },
        { runs: [{ text: "Each floor is marked where a stack passes it, with its name and height. The drawing from the southeast marks the Level 1 ceiling too. All three are settings of the diagram. Seen from any corner, names and sizes keep off the pipes." }] },
      ],
    },
  ];
}
