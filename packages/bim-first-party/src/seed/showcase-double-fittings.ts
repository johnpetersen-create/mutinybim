// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, frameShiftMm, type Command, type LibraryEntry, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, east of the P-001 fitting rules.
const X0 = 300_000;
const Y0 = 250_000;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });

export const DOUBLE_FITTINGS_SYSTEM = "sys-p105-double-fittings";
export const DOUBLE_FITTINGS_VENT_SYSTEM = "sys-p105-double-fittings-vent";
export const DOUBLE_FITTINGS_SHEET = "sheet-p105";
export const DOUBLE_FITTINGS_VIEW = "view-p105-double-fittings";
export const DOUBLE_FITTINGS_VIEWPORT = "vp-p105-double-fittings";
export const DOUBLE_FITTINGS_GROUP = "group-p105-double-fittings";
/** The 2" stack the back-to-back lavatory arms share, the 4" stack the back-to-back water closet arms share, the level drain with two laterals, and the 2" stack where a pumped clothes washer and a lavatory share a double fixture fitting (#1193). */
export const DOUBLE_LAV_STACK = "p105-lav-stack";
export const DOUBLE_WC_STACK = "p105-wc-stack";
export const DOUBLE_DRAIN = "p105-drain";
export const DOUBLE_PUMPED_STACK = "p105-pumped-stack";
export const DOUBLE_PUMPED_WASHER = "p105-cw";
export const DOUBLE_PUMPED_LAV = "p105-lav";

const SYSTEM = { id: DOUBLE_FITTINGS_SYSTEM, kind: "sanitary" as const, name: "Double fittings demo" };
const VENT_SYSTEM = { id: DOUBLE_FITTINGS_VENT_SYSTEM, kind: "vent" as const, name: "Double fittings demo vent" };
const BASE = { type: "route_run" as const, levelId: "L1", domain: "pipe" as const, system: SYSTEM };
const LAV_AT = pt(X0, Y0);
const WC_AT = pt(X0 + 10 * FT, Y0);
const PUMPED_STACK_IN = 3;
const PUMPED_AT = pt(X0 + 11 * FT, Y0 - 8 * FT);

/**
 * P-105: back-to-back fixtures sharing one point on a run (#1176, #1193), made
 * with the commands a script sends (`routes.branch` twice, from opposite sides
 * at the same point). Two 1-1/4" lavatory arms meet a 2" stack at one height
 * and share a double sanitary tee; two 3" water closet arms share a 4" stack
 * through the long-turn double fixture fitting the second route asks for; two
 * 2" laterals meet a sloped 4" drain at one point through a double wye; and a
 * pumped-discharge clothes washer opposite a lavatory on a vented 3" stack
 * receives a long-turn double fixture fitting automatically by default (IPC
 * 706.3). Synthetic, on its own systems, far outside the campus and hidden in
 * every other view.
 */
export function showcaseDoubleFittingRuns(model: ModelState): readonly Command[] {
  // The stack vent rises to 1 ft above the roof level, so it does not end inside.
  const ventTop = frameShiftMm(model.elements, "ROOF", "L1") + Math.round(FT);
  const lavStarter = builtinPartType("builtin:plumbing-lavatory@1");
  if (!lavStarter) throw new Error("The starter library has no lavatory");
  const washerType: LibraryEntry = {
    id: "showcase:p105-clothes-washer@1",
    definition: {
      familyName: "Clothes washer",
      typeName: "Standpipe",
      category: "plumbing_fixture",
      description: "Synthetic showcase fixture with pumping-action discharge (IPC 706.3).",
      typeParams: [
        { name: "width", label: "Width", kind: "length", unit: "mm", min: 0 },
        { name: "depth", label: "Depth", kind: "length", unit: "mm", min: 0 },
        { name: "height", label: "Height", kind: "length", unit: "mm", min: 0 },
        { name: "connection_size", label: "Connection size", kind: "length", unit: "mm", min: 0 },
        { name: "pumped_discharge", label: "Pumped discharge", kind: "boolean" },
      ],
      typeValues: {
        width: 27 * IN,
        depth: 28 * IN,
        height: 38 * IN,
        connection_size: 2 * IN,
        pumped_discharge: true,
      },
      instanceParams: [{ name: "room", label: "Room", kind: "text" }],
      connectors: [
        {
          id: "w",
          label: "Waste",
          domain: "pipe",
          systemKind: "sanitary",
          position: [0, 0, 0],
          direction: [0, 0, -1],
          shape: "round",
          diameter: { param: "connection_size" },
          endType: "plumbing_gas.no_hub",
          flowDirection: "out",
        },
      ],
      geometry: [{ kind: "box", center: [0, 0, { param: "height", scale: 0.5 }], size: [{ param: "width" }, { param: "depth" }, { param: "height" }] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [{ param: "width" }, { param: "depth" }] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "showcase" },
    },
  };
  const stack = (idPrefix: string, at: { x: number; y: number }, inches: number): Command => ({
    ...BASE,
    idPrefix,
    size: pvc(inches),
    elevationMm: -4 * FT,
    points: [{ ...at, elevationMm: -4 * FT }, { ...at, elevationMm: 3 * FT }],
  });
  // An arm `armFt` east (+) or west (-) of a stack, falling 1/4" per ft into it so both arms of a pair reach it at the same height.
  const arm = (idPrefix: string, stackId: string, at: { x: number; y: number }, inches: number, armFt: number, extra: Partial<Extract<Command, { type: "route_run" }>> = {}): Command => ({
    ...BASE,
    idPrefix,
    size: pvc(inches),
    elevationMm: -1 * FT + Math.abs(armFt) * 0.25 * IN,
    slopeInPerFt: 0.25,
    from: { kind: "run_branch", segmentId: `${stackId}-s1` },
    points: [at, pt(at.x + armFt * FT, at.y)],
    capEnd: true,
    ...extra,
  });
  const lateral = (idPrefix: string, side: 1 | -1): Command => ({
    ...BASE,
    idPrefix,
    size: pvc(2),
    from: { kind: "run_branch", segmentId: `${DOUBLE_DRAIN}-s1`, angleDeg: 45 },
    points: [pt(X0 + 4 * FT, Y0 - 8 * FT), pt(X0 + 4 * FT - 3 * FT, Y0 - 8 * FT + side * 3 * FT)],
    capEnd: true,
  });
  const trap = { family: "dwv.fixture_p_trap", params: { seal_mm: 63.5 } };
  return [
    stack(DOUBLE_LAV_STACK, LAV_AT, 2),
    arm("p105-lav-e", DOUBLE_LAV_STACK, LAV_AT, 1.25, 2),
    // Opposite the first at the same height: the sanitary tee becomes a double sanitary tee.
    arm("p105-lav-w", DOUBLE_LAV_STACK, LAV_AT, 1.25, -2),
    stack(DOUBLE_WC_STACK, WC_AT, 4),
    arm("p105-wc-e", DOUBLE_WC_STACK, WC_AT, 3, 2),
    // Back-to-back water closets: the long-turn double fixture fitting, selected explicitly.
    arm("p105-wc-w", DOUBLE_WC_STACK, WC_AT, 3, -2, { fittings: { drain_branch_hv: { family: "dwv.double_fixture_fitting" } } }),
    { ...BASE, idPrefix: DOUBLE_DRAIN, size: pvc(4), elevationMm: -2 * FT, slopeInPerFt: 0.25, flow: "with_points", points: [pt(X0 - 2 * FT, Y0 - 8 * FT), pt(X0 + 7 * FT, Y0 - 8 * FT)] },
    lateral("p105-lat-n", 1),
    // Opposite the first at the same point, also at 45°: a double wye.
    lateral("p105-lat-s", -1),
    // Pumped discharge (#1193): a clothes washer (pumped_discharge: true) opposite a lavatory on a vented 3" stack.
    // Neither branch names a double fitting; plumbingDoubleFor picks the long-turn double fixture fitting automatically.
    // The two arms contribute 3 DFU in one interval. Keep the stack vent full size.
    stack(DOUBLE_PUMPED_STACK, PUMPED_AT, PUMPED_STACK_IN),
    {
      type: "route_run",
      idPrefix: "p105-pumped-vtr",
      levelId: "L1",
      domain: "pipe",
      size: pvc(PUMPED_STACK_IN),
      system: VENT_SYSTEM,
      elevationMm: ventTop,
      from: { kind: "run_end", elementId: `${DOUBLE_PUMPED_STACK}-s1`, port: "end" },
      points: [{ ...PUMPED_AT, elevationMm: ventTop }],
    },
    { type: "place_part", partId: DOUBLE_PUMPED_WASHER, typeId: washerType.id, partType: washerType.definition, levelId: "L1", position: pt(PUMPED_AT.x + 2 * FT, PUMPED_AT.y), offsetMm: 0, rotationDeg: 0, mark: "CW-P105" },
    // The starter lavatory's waste is 20 mm behind its centre; offset it +20 mm at 180° so its waste aligns with PUMPED_AT.y.
    { type: "place_part", partId: DOUBLE_PUMPED_LAV, typeId: lavStarter.id, partType: lavStarter.definition, levelId: "L1", position: pt(PUMPED_AT.x - 2 * FT, PUMPED_AT.y + 20), offsetMm: 0, rotationDeg: 180, mark: "LAV-P105" },
    {
      ...BASE,
      idPrefix: "p105-pumped-cw",
      size: pvc(2),
      elevationMm: -1 * FT + 2 * 0.25 * IN,
      from: { kind: "run_branch", segmentId: `${DOUBLE_PUMPED_STACK}-s1` },
      points: [PUMPED_AT],
      to: { kind: "part", partId: DOUBLE_PUMPED_WASHER, connectorId: "w" },
      fittings: { drain_turn_vh: trap },
    },
    {
      ...BASE,
      idPrefix: "p105-pumped-lav",
      size: pvc(1.25),
      elevationMm: -1 * FT + 2 * 0.25 * IN,
      from: { kind: "run_branch", segmentId: `${DOUBLE_PUMPED_STACK}-s1` },
      points: [PUMPED_AT],
      to: { kind: "part", partId: DOUBLE_PUMPED_LAV, connectorId: "w" },
      fittings: { drain_turn_vh: trap },
    },
  ];
}

/** The note, the view and its viewport on P-105, with every element kept to that one view. Run after `showcaseDoubleFittingRuns`. */
export function showcaseDoubleFittingSheet(model: ModelState): readonly Command[] {
  const ids = [
    DOUBLE_PUMPED_WASHER,
    DOUBLE_PUMPED_LAV,
    ...Object.values(model.elements)
      .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && /^p105-/.test(el.id))
      .map((el) => el.id),
    "p105-lav-stack-co",
    "p105-wc-stack-co",
    "p105-pumped-stack-co",
  ];
  return [
    // Optional service access near the base of each stack, 1 ft up, below the double fitting.
    { type: "place_run_accessory", accessoryId: "p105-lav-stack-co", segmentId: `${DOUBLE_LAV_STACK}-s1`, atMm: Math.round(1 * FT), family: "dwv.cleanout_tee" },
    { type: "place_run_accessory", accessoryId: "p105-wc-stack-co", segmentId: `${DOUBLE_WC_STACK}-s1`, atMm: Math.round(1 * FT), family: "dwv.cleanout_tee" },
    { type: "place_run_accessory", accessoryId: "p105-pumped-stack-co", segmentId: `${DOUBLE_PUMPED_STACK}-s1`, atMm: Math.round(1 * FT), family: "dwv.cleanout_tee" },
    { type: "create_group", groupId: DOUBLE_FITTINGS_GROUP, name: "P-105 Double Fittings", description: "Back-to-back branches on one double fitting, shown only on P-105.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: DOUBLE_FITTINGS_GROUP },
    { type: "create_sheet", sheetId: DOUBLE_FITTINGS_SHEET, number: "P-105", name: "BACK-TO-BACK FIXTURES ON DOUBLE FITTINGS", discipline: "plumbing", group: "Plumbing", sortOrder: 604 },
    {
      type: "create_view",
      viewId: DOUBLE_FITTINGS_VIEW,
      name: "Double fittings",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 4 * FT, Y0 - 13 * FT), max: pt(X0 + 15.5 * FT, Y0 + 3 * FT) },
      props: { level: "Level 1", discipline: "plumbing", scale: 24, viewBottomMm: Math.round(-5 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [DOUBLE_FITTINGS_GROUP]: "show" } },
    },
    // Size and slope on every arm and lateral, read from the pipes.
    ...[
      // East tags sit out past the arm, mirroring the west ones, clear of the stack's "PVC UP" label.
      { id: "lav-e", element: "p105-lav-e-s1", at: pt(X0 + 2.8 * FT, Y0 + 1.6 * FT), t: 0.85 },
      { id: "lav-w", element: "p105-lav-w-s1", at: pt(X0 - 2.8 * FT, Y0 + 1.6 * FT) },
      { id: "wc-e", element: "p105-wc-e-s1", at: pt(X0 + 12.8 * FT, Y0 + 1.6 * FT), t: 0.85 },
      { id: "wc-w", element: "p105-wc-w-s1", at: pt(X0 + 7.2 * FT, Y0 + 1.6 * FT) },
      { id: "lat-n", element: "p105-lat-n-s1", at: pt(X0 + 0.5 * FT, Y0 - 4.5 * FT) },
      { id: "lat-s", element: "p105-lat-s-s1", at: pt(X0 + 0.5 * FT, Y0 - 11.5 * FT) },
      { id: "drain", element: `${DOUBLE_DRAIN}-s1`, at: pt(X0 + 5.5 * FT, Y0 - 10 * FT) },
      { id: "pumped-cw", element: "p105-pumped-cw-s1", at: pt(PUMPED_AT.x + 2.6 * FT, PUMPED_AT.y - 2.4 * FT), t: 0.7 },
      { id: "pumped-lav", element: "p105-pumped-lav-s1", at: pt(PUMPED_AT.x - 2.4 * FT, PUMPED_AT.y - 2.4 * FT), t: 0.7 },
    ].map(({ id, element, at, t }: { id: string; element: string; at: { x: number; y: number }; t?: number }): Command => ({
      type: "add_drawing_item", itemId: `tag-p105-${id}`, ownerId: DOUBLE_FITTINGS_VIEW, shape: "tag", points: [at],
      tag: { elementId: element, template: "fields", fields: ["pipe.size", "pipe.slope"], leader: true, anchorT: t ?? 0.6, mask: true },
    })),
    // The vent and drain project onto the same point. Put their service tags
    // on opposite sides, leaving the double fitting and its branches visible.
    ...[
      { id: "drain-stack", element: `${DOUBLE_PUMPED_STACK}-s1`, at: pt(PUMPED_AT.x, PUMPED_AT.y - 2.4 * FT) },
      { id: "vent-stack", element: "p105-pumped-vtr-s1", at: pt(PUMPED_AT.x, PUMPED_AT.y + 2.2 * FT) },
    ].map(({ id, element, at }): Command => ({
      type: "add_drawing_item", itemId: `tag-p105-${id}`, ownerId: DOUBLE_FITTINGS_VIEW, shape: "tag", points: [at],
      tag: { elementId: element, template: "fields", fields: ["pipe.size", "pipe.system_code"], leader: true, mask: true },
    })),
    ...[
      { id: "mark-cw", element: DOUBLE_PUMPED_WASHER, at: pt(PUMPED_AT.x + 3.2 * FT, PUMPED_AT.y + 2.2 * FT) },
      { id: "mark-lav", element: DOUBLE_PUMPED_LAV, at: pt(PUMPED_AT.x - 3.0 * FT, PUMPED_AT.y + 2.2 * FT) },
    ].map(({ id, element, at }): Command => ({
      type: "add_drawing_item", itemId: `tag-p105-${id}`, ownerId: DOUBLE_FITTINGS_VIEW, shape: "tag", points: [at],
      tag: { elementId: element, template: "mark", leader: true, mask: true },
    })),
    { type: "place_viewport", viewportId: DOUBLE_FITTINGS_VIEWPORT, sheetId: DOUBLE_FITTINGS_SHEET, viewId: DOUBLE_FITTINGS_VIEW, center: { x: 330, y: 335 }, scale: 24 },
    // The lavatory pair close up: the double sanitary tee on its stack, both arms and their caps.
    {
      type: "create_view",
      viewId: `${DOUBLE_FITTINGS_VIEW}-lav`,
      name: "Double sanitary tee, enlarged",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 2.6 * FT, Y0 - 1.4 * FT), max: pt(X0 + 2.6 * FT, Y0 + 1.4 * FT) },
      props: { level: "Level 1", discipline: "plumbing", scale: 6, viewBottomMm: Math.round(-5 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [DOUBLE_FITTINGS_GROUP]: "show" } },
    },
    { type: "place_viewport", viewportId: `${DOUBLE_FITTINGS_VIEWPORT}-lav`, sheetId: DOUBLE_FITTINGS_SHEET, viewId: `${DOUBLE_FITTINGS_VIEW}-lav`, center: { x: 625, y: 335 }, scale: 6 },
    {
      type: "create_text_note",
      itemId: "note-p105-double-fittings",
      ownerId: DOUBLE_FITTINGS_SHEET,
      at: { x: 45, y: 45 },
      width: 540,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: BACK-TO-BACK FIXTURES ON DOUBLE FITTINGS (PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Each arm is routed with routes.branch. The second leaves the opposite side at the same point, so one fitting has an opening on each side." }] },
        { runs: [{ text: "1. LAVATORIES (TOP LEFT). Two 1-1/4\" capped arms reach the 2\" stack 2 ft either side at the same height and share a double sanitary tee. The dwv-fitting-rules example adds lavatories and a shared vent for trap measurements (IPC 911.2, Table 909.1)." }] },
        { runs: [{ text: "2. WATER CLOSETS (TOP RIGHT). Two 3\" capped arms reach the 4\" stack through a double fixture fitting, the long-turn pattern asked for with fittings. The short-pattern double sanitary tee exception requires at least 18 in. of horizontal developed length from each closet outlet (IPC 706.3)." }] },
        { runs: [{ text: "3. DOUBLE WYE (BOTTOM LEFT). Two 2\" laterals join the sloped 4\" drain at one point from opposite sides, both at 45° in the direction of flow." }] },
        { runs: [{ text: "4. PUMPED DISCHARGE (BOTTOM RIGHT). Clothes washer CW-P105 (pumped_discharge: true) joins opposite lavatory LAV-P105 on a vented 3\" stack. Without any fitting override, routing picks a long-turn double fixture fitting by default; forcing a short-pattern double sanitary tee raises a common-vent finding (IPC 706.3). See pumped-discharge-double-fitting." }] },
        { runs: [{ text: "For service access this example places a cleanout tee 1 ft above each stack base." }] },
      ],
    },
  ];
}
