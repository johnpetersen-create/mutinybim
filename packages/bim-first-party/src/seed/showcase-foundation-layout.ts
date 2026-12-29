// SPDX-License-Identifier: Apache-2.0
import { pathPieces, type Command, type ModelState } from "@permitzip/bim-kernel";
import { checkFoundation, checkJunctions, checkStems, foundationInputs, junctionOf, stemPieces, FOOTING_CHECK_SCHEDULE, STEM_WALL_CHECK_SCHEDULE, FOOTING_OUTLINE_KEY, footingInItsFrame, FOUNDATION_ALSO_KEY, FOUNDATION_PART_KEY, FOUNDATION_WITH_KEY, foundationCheckValues, foundationDesignSchema, outlineCornersText, buttsText, CONCRETE_QUANTITY_SUMMARY, FOOTING_BUTTS_KEY, CONTINUOUS_FOOTING_SCHEDULE, FOUNDATION_FOR_KEY, planFoundation, STRUCT_STEM_WALL_CLASS, WALL_MARK_KEY, WALL_MATERIAL_ID, WALL_SUPPORT_KEY, WALL_SUPPORT_MODE_KEY, type FoundationPlanInputs } from "@permitzip/bim-pack-structural";

/**
 * S-629: a house's foundation laid out from the walls and posts named as
 * bearing (structural.layFoundation), and checked under synthetic soil and
 * loads. Strips that butt at corners and tees, 8 in stem walls, a wing wall at
 * 34 degrees, a curved bay, a step down in a garden wall's straight run, a
 * porch wall whose higher strip steps down on a leg at a tee, a pad under one
 * post and one pad under two. The closet partition isn't named, so nothing is
 * under it. The house's stem walls hold back stated fill and have stated bars.
 * The lower garden wall is left failing on purpose: 2.5 ft of fill pushes its
 * strip along, and its step has no concrete for bars to turn down through.
 * The schedules read the elements themselves.
 *
 * 36 ft x 24 ft, far from the campus. Every size is synthetic.
 * Its elements' ids keep the number the sheet first had, 617.
 */
const IN = 25.4;
const FT = 304.8;
const X0 = 970_000;
const Y0 = 820_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });

export const FOUNDATION_LAYOUT_SHEET = "sheet-s617-foundation";
export const FOUNDATION_LAYOUT_GROUP = "group-s617-foundation";
export const FOUNDATION_LAYOUT_VIEWS = { plan: "view-s617-plan", section: "view-s617-section", threeD: "view-s617-3d", footings: "view-s617-footings", concrete: "view-s617-concrete", checks: "view-s617-checks", stemChecks: "view-s617-stem-checks" } as const;

type P = readonly [number, number];
/** The walls named as bearing, with each footing's top below Level 1, in inches. */
const BEARING: readonly { readonly key: string; readonly from: P; readonly to: P; readonly topIn: number; /** A quarter circle, turning right. */ readonly bulge?: number; readonly leg?: boolean }[] = [
  { key: "south", from: [0, 0], to: [36, 0], topIn: -24 },
  { key: "east", from: [36, 0], to: [36, 24], topIn: -24 },
  { key: "north", from: [36, 24], to: [0, 24], topIn: -24 },
  { key: "west", from: [0, 24], to: [0, 0], topIn: -24 },
  { key: "middle", from: [20, 0], to: [20, 24], topIn: -24 },
  { key: "garden", from: [36, 0], to: [40, 0], topIn: -24 },
  { key: "lower", from: [40, 0], to: [46, 0], topIn: -30 },
  { key: "wing", from: [36, 24], to: [42, 28], topIn: -24 },
  { key: "bay", from: [0, 24], to: [-8, 32], topIn: -24, bulge: -Math.tan(Math.PI / 8) },
  { key: "porch-side", from: [30, 0], to: [30, -8], topIn: -12, leg: true },
];
const POSTS: readonly { readonly key: string; readonly at: P }[] = [{ key: "inner", at: [28, 12] }, { key: "porch", at: [10, -8] }, { key: "porch-east", at: [17, -8] }];
const wallId = (key: string) => `s617-w-${key}`;
const postId = (key: string) => `s617-p-${key}`;

const BAY_PIECES = 12;

export const FOUNDATION_LAYOUT_IDS = {
  walls: BEARING.map((w) => wallId(w.key)),
  partition: wallId("closet"),
  posts: POSTS.map((p) => postId(p.key)),
  strips: BEARING.map((w) => `s617-f-${w.key}`),
  /** The bay's stem wall is straight pieces along its curve, the first under this id and the rest numbered on from it. */
  stems: BEARING.map((w) => `s617-s-${w.key}`),
  bayStems: Array.from({ length: BAY_PIECES - 1 }, (_, i) => `s617-s-bay-${i + 2}`),
  pads: ["inner", "porch"].map((k) => `s617-f-${k}`),
  legs: ["leg", "infill"].map((k) => `s617-f-porch-side-${k}`),
  pedestals: POSTS.map((p) => `s617-d-${p.key}`),
  get footings(): readonly string[] { return [...this.strips, ...this.legs, ...this.pads]; },
} as const;
const ids = FOUNDATION_LAYOUT_IDS;

const columnOf = (key: string) => { const p = POSTS.find((x) => x.key === key); if (!p) throw new Error(`S-629: no ${key} post`); return { column: { id: postId(key), label: `${key} post`, at: at(...p.at), rotationDeg: 0, baseMm: 0 }, pedestal: { widthMm: 12 * IN, depthMm: 12 * IN } }; };
const arcOf = (from: P, to: P, bulge: number) => { const piece = pathPieces({ start: at(...from), segments: [{ kind: "arc", to: at(...to), bulge }] })[0]; if (piece?.kind !== "arc") throw new Error("S-629: the bay isn't an arc"); return { center: piece.center, radiusMm: piece.radiusMm, a0: piece.startAngle, sweep: piece.sweep }; };
/** What the layout is asked for: every size and elevation stated. */
export const FOUNDATION_LAYOUT_INPUTS: FoundationPlanInputs = {
  walls: BEARING.map((w) => ({
    wall: { id: wallId(w.key), label: `${w.key} wall`, start: at(...w.from), end: at(...w.to), ...(w.bulge ? { arc: arcOf(w.from, w.to, w.bulge) } : {}), thicknessMm: 5.5 * IN, baseMm: 0 },
    strip: { widthMm: 16 * IN, thicknessMm: 10 * IN, topMm: w.topIn * IN, ...(w.leg ? { legMm: 10 * IN } : {}) },
    stem: { thicknessMm: 8 * IN },
  })),
  columns: [{ ...columnOf("inner"), pad: { widthMm: 48 * IN, depthMm: 48 * IN, thicknessMm: 12 * IN, topMm: -24 * IN } }],
  combined: [{ columns: [columnOf("porch"), columnOf("porch-east")], pad: { widthMm: 132 * IN, depthMm: 48 * IN, thicknessMm: 14 * IN, topMm: -24 * IN } }],
};
const line = (dead: number, live = 0) => ({ dead, live });
/** Fill outside each wall over its footing and inside it, ft, on the wall's right. The middle, bay and porch walls state none, so they aren't checked as walls. */
const FILL: Readonly<Record<string, readonly [number, number]>> = { south: [1.5, 0.5], east: [1.5, 0.5], north: [1.5, 0.5], west: [1.5, 0.5], garden: [1.5, 0.5], lower: [2.5, 0.5] };
const lengthFt = (key: string) => { const w = BEARING.find((x) => x.key === key); return w ? Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1]) : 0; };
/** Synthetic soil, bars and service loads, on top of each stem wall and pedestal's footing. */
export const FOUNDATION_LAYOUT_DESIGN = foundationDesignSchema.parse({
  allowableBearingPsf: 2000, soilSource: "Synthetic soil", loadSource: "Synthetic loads", soilDepthFt: 1, fcPsi: 3000, fyPsi: 60000, plain: { seismicCategory: "B" }, strip: { longitudinal: { size: "#4", count: 2 } },
  subgrade: { pci: 100, source: "Synthetic soil" }, stability: { friction: 0.35, factor: 1.5, source: "Synthetic soil" },
  retained: { source: "Synthetic soil", unitWeightPcf: 110, pressure: { kind: "fluid", pcf: 45 }, state: "active", justification: "Synthetic: each wall's top is free to move", surchargePsf: 0, water: "none", seismicCategory: "B" },
  stems: Object.fromEntries(Object.entries(FILL).map(([k, [highFt, lowFt]]) => [wallId(k), {
    side: "right" as const, backfill: [{ fromFt: 0, toFt: lengthFt(k), highFt, lowFt }], support: { kind: "cantilever" as const },
    bars: { vertical: { size: "#4" as const, spacingIn: 10 }, face: "soil" as const, coverIn: 2, horizontal: { size: "#4" as const, spacingIn: 12 }, dowels: { size: "#4" as const, spacingIn: 10, lapIn: 18 }, intoFooting: "hook" as const, roughened: true },
  }])),
  junctions: { corner: { size: "#4", count: 2, legIn: 45 }, tee: { size: "#4", count: 2, legIn: 45 }, step: { size: "#4", count: 2, lapIn: 18 }, inLine: { lapIn: 18 }, wall: { size: "#4", spacingIn: 12, legIn: 30 } },
  pad: { size: "#4", count: 6 },
  combined: { bottom: { size: "#4", count: 5 }, top: { size: "#4", count: 5 }, across: { size: "#4", spacingIn: 8 } },
  loads: {
    ...Object.fromEntries(Object.entries({ south: line(1100, 600), north: line(1100, 600), east: line(900), west: line(900), middle: line(1000, 900), garden: line(500), lower: line(550), wing: line(500), bay: line(900, 200), "porch-side": line(400, 200) }).map(([k, v]) => [wallId(k), v])),
    [postId("inner")]: line(3000, 4000), [postId("porch")]: line(1500, 1800), [postId("porch-east")]: line(1500, 1800),
  },
});

const PLAN = () => { const plan = planFoundation(FOUNDATION_LAYOUT_INPUTS); if (!plan.complete) throw new Error(`S-629: ${plan.findings.map((f) => f.message).join(" ")}`); return plan; };
const made = (host: string) => host.replace(/^s617-[wp]-/, "s617-f-");

/** The walls and posts, and the foundation planned under them, as ordinary elements. */
export function showcaseFoundationLayout(): readonly Command[] {
  const plan = PLAN();
  const mark = (host: string, letter: string, hosts: readonly string[]) => `S629-${letter}${hosts.indexOf(host) + 1}`;
  const bend = (elementId: string, a: { x: number; y: number }, b: { x: number; y: number }, bulge: number, offsetMm: number): Command => ({ type: "set_element_placement", elementId, placement: { kind: "path", levelId: "L1", start: a, segments: [{ kind: "arc", to: b, bulge }], offsetMm, lateral: "center" } } as Command);
  const wall = (elementId: string, a: P, b: P, bulge = 0): Command[] => [{ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...a), end: at(...b) }, size: { thicknessMm: 5.5 * IN, heightMm: 9 * FT } } as Command, ...(bulge ? [bend(elementId, at(...a), at(...b), bulge, 0)] : [])];
  const component = (elementId: string, category: string, classId: string, position: { x: number; y: number }, rotationDeg: number, widthMm: number, depthMm: number, baseOffsetMm: number, values: Record<string, string | number>): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, classId, placement: { kind: "point", position, rotationDeg }, size: { widthMm, depthMm }, baseOffsetMm, values } as Command);
  const legId = (l: { readonly hostId: string; readonly kind: string }) => `${made(l.hostId)}-${l.kind}`;
  /** What a strip's end was cut to, and the pieces of its steps. */
  const meets = (host: string) => [...new Set([...plan.joints.flatMap((j) => (j.between[0] === host ? [made(j.between[1])] : j.between[1] === host ? [made(j.between[0])] : [])), ...plan.legs.flatMap((l) => (l.hostId === host || l.lowerId === host ? [legId(l)] : []))])];
  return [
    ...BEARING.flatMap((w) => wall(wallId(w.key), w.from, w.to, w.bulge)), ...wall(ids.partition, [0, 10], [8, 10]),
    ...POSTS.map((p): Command => ({ type: "create_element", elementId: postId(p.key), levelId: "L1", kind: "column", material: "wood", placement: { kind: "point", position: at(...p.at) }, size: { widthMm: 5.5 * IN, depthMm: 5.5 * IN, heightMm: 9 * FT } } as Command)),
    ...plan.pads.map((p) => component(made(p.hostId), "footing", "struct.footing_pad", p.at, p.rotationDeg, p.widthMm, p.depthMm, p.topMm, { "struct.footing_thickness_mm": p.thicknessMm, [FOUNDATION_FOR_KEY]: p.hostId, ...(p.carries.length > 1 ? { [FOUNDATION_ALSO_KEY]: JSON.stringify({ ids: p.carries.slice(1) }) } : {}), mark: mark(made(p.hostId), "P", ids.pads) })),
    ...plan.strips.map((s) => {
      const center = { x: (s.start.x + s.end.x) / 2, y: (s.start.y + s.end.y) / 2 }, own = footingInItsFrame({ ...s, at: center }), links = s.shaped || plan.legs.some((l) => l.hostId === s.hostId || l.lowerId === s.hostId) ? meets(s.hostId) : [];
      return component(made(s.hostId), "footing", "struct.footing", center, s.rotationDeg, s.shaped ? own.widthMm : s.lengthMm, s.shaped ? own.depthMm : s.widthMm, s.topMm, {
        "struct.footing_thickness_mm": s.thicknessMm, [FOUNDATION_FOR_KEY]: s.hostId, mark: mark(s.hostId, "F", ids.walls),
        ...(s.shaped ? { [FOOTING_OUTLINE_KEY]: outlineCornersText(own.corners) } : {}), ...(links.length ? { [FOUNDATION_WITH_KEY]: JSON.stringify({ ids: links }) } : {}), ...(s.buttsTo.length ? { [FOOTING_BUTTS_KEY]: buttsText({ pads: s.buttsTo.map(made), tolMm: 1 }) } : {}),
      });
    }),
    ...plan.legs.map((l) => component(legId(l), "footing", "struct.footing", l.at, l.rotationDeg, l.widthMm, l.depthMm, l.topMm, { "struct.footing_thickness_mm": l.thicknessMm, [FOUNDATION_FOR_KEY]: l.hostId, [FOUNDATION_PART_KEY]: l.kind, mark: mark(legId(l), "L", ids.legs) })),
    ...plan.stems.flatMap((s) => stemPieces(s).map(([start, end], i) => {
      const id = `${s.hostId.replace("s617-w-", "s617-s-")}${i ? `-${i + 1}` : ""}`;
      return {
        type: "create_element", elementId: id, levelId: "L1", kind: "wall", classId: STRUCT_STEM_WALL_CLASS, placement: { kind: "line", start, end }, size: { thicknessMm: s.thicknessMm, heightMm: s.heightMm },
        baseSurface: { to: "floor", elementId: made(s.hostId), face: "top" }, values: { "material.id": WALL_MATERIAL_ID, [WALL_SUPPORT_KEY]: made(s.hostId), [WALL_SUPPORT_MODE_KEY]: "associative", [WALL_MARK_KEY]: mark(s.hostId, "S", ids.walls) },
      } as Command;
    })),
    ...plan.pedestals.map((p) => component(p.hostId.replace("s617-p-", "s617-d-"), "pedestal", "struct.pedestal", p.at, p.rotationDeg, p.widthMm, p.depthMm, p.baseMm, { "struct.pedestal_height_mm": p.heightMm, [FOUNDATION_FOR_KEY]: p.hostId, mark: mark(p.hostId, "D", ids.posts) })),
  ];
}

/** Each footing's and stated stem wall's check, kept on it with what it was made from. */
export function showcaseFoundationChecks(model: ModelState): readonly Command[] {
  const plan = PLAN(), design = FOUNDATION_LAYOUT_DESIGN, junctions = checkJunctions(plan, design);
  const keep = (id: string, c: Parameters<typeof foundationCheckValues>[2], more: Parameters<typeof foundationCheckValues>[4]): Command[] => { const el = model.elements[id]; return el ? [{ type: "set_element_values", elementIds: [el.id], values: foundationCheckValues(model, el, c, null, more) } as Command] : []; };
  const stemOf = (host: string) => host.replace(/^s617-w-/, "s617-s-");
  return [
    ...checkFoundation(plan, design, () => null).flatMap((c) => {
      const carries = plan.pads.find((p) => p.hostId === c.hostId)?.carries ?? [c.hostId];
      const parts = c.kind === "strip" ? [stemOf(c.hostId), ...(c.hostId === wallId("bay") ? ids.bayStems : [])] : carries.map((id) => id.replace("s617-p-", "s617-d-"));
      return keep(made(c.hostId), c, { inputs: foundationInputs(design, carries, c.kind), parts, ...(c.kind === "strip" ? { junction: junctionOf(junctions, c.hostId) } : {}) });
    }),
    ...checkStems(plan, design).filter((c) => design.stems?.[c.hostId]).flatMap((c) => keep(stemOf(c.hostId), c, { inputs: foundationInputs(design, [c.hostId], "stem") })),
  ];
}

/** Marks set clear of the strips that run into another, where the plan's own label would land on a wall. Sizes are in the schedule. */
export const foundationMarkTags = (viewId: string, prefix: string): readonly Command[] => ([
  ["s617-f-east", 38.4, 14], ["s617-f-west", -2.4, 14], ["s617-f-middle", 22.4, 17], ["s617-f-north", 10, 22.2], ["s617-f-wing", 41.5, 24.6],
  ["s617-f-porch-side", 32.6, -5.5], ["s617-f-porch-side-leg", 32.6, -1.4], ["s617-f-porch-side-infill", 32.6, -2.9],
] as const).map(([elementId, x, y]) => ({
  type: "add_drawing_item", itemId: `${prefix}-${elementId}`, ownerId: viewId, shape: "tag", points: [at(x, y)],
  tag: { elementId, template: "fields", fields: ["mark"], styleId: "tag-s617-mark", leader: false },
} as Command));

export function showcaseFoundationLayoutSheet(): readonly Command[] {
  const V = FOUNDATION_LAYOUT_VIEWS;
  const show = { groupDisplay: { [FOUNDATION_LAYOUT_GROUP]: "show" as const } };
  const above = [...ids.walls, ids.partition, ...ids.posts];
  const only = { path: "group_id", op: "equals", value: FOUNDATION_LAYOUT_GROUP } as const;
  const vp = (id: string, viewId: string, x: number, y: number): Command => ({ type: "place_viewport", viewportId: `vp-s617-${id}`, sheetId: FOUNDATION_LAYOUT_SHEET, viewId, center: { x, y } });
  return [
    { type: "create_group", groupId: FOUNDATION_LAYOUT_GROUP, name: "S-629 House Foundation", description: "A synthetic house and the foundation laid out under its named bearing walls and posts; shown only on S-629.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: FOUNDATION_LAYOUT_GROUP, ids: [...above, ...ids.footings, ...ids.stems, ...ids.bayStems, ...ids.pedestals] },
    { type: "create_view", viewId: V.plan, name: "House Foundation Plan", viewType: "floor_plan", crop: { min: at(-12, -13), max: at(49, 35) }, props: { ...show, hiddenElementIds: above.filter((id) => id !== ids.partition), discipline: "structure", level: "Level 1", scale: 48, detailLevel: "medium" } } as Command,
    { type: "create_tag_style", styleId: "tag-s617-mark", name: "Footing mark, plain", lines: ["{mark}"], textSizeMm: 1.9, leader: false, box: "none", appliesTo: [] } as Command,
    ...foundationMarkTags(V.plan, "tag-s617"),
    {
      type: "create_view", viewId: V.section, name: "Along the South and Garden Walls", viewType: "section", crop: { min: { x: 0, y: -4 * FT }, max: { x: 50 * FT, y: 2 * FT } },
      props: { ...show, discipline: "structure", scale: 48, section: { start: at(-2, -2), end: at(48, -2), depthMm: 3 * FT, direction: 1, referencingViewId: V.plan, showInDisciplines: ["structure"] } },
    } as Command,
    { type: "create_view", viewId: V.threeD, name: "House Foundation, 3D", viewType: "three_d", crop: { min: at(-14, -14), max: at(48, 36) }, props: { ...show, scale: 96, hiddenElementIds: above } } as Command,
    { type: "set_3d_crop_box", viewId: V.threeD, box: { center: { ...at(17, 11), z: -1 * FT }, halfSize: { x: 33 * FT, y: 26 * FT, z: 4 * FT }, rotationDeg: 0 } },
    { type: "create_view", viewId: V.footings, name: "House Footing Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...CONTINUOUS_FOOTING_SCHEDULE, name: "HOUSE CONTINUOUS FOOTINGS", filters: [...CONTINUOUS_FOOTING_SCHEDULE.filters, { path: "fnd.groups", op: "equals", value: FOUNDATION_LAYOUT_GROUP }] } } } as Command,
    { type: "create_view", viewId: V.concrete, name: "House Foundation Concrete", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...CONCRETE_QUANTITY_SUMMARY, filters: [...CONCRETE_QUANTITY_SUMMARY.filters, only] } } } as Command,
    { type: "create_view", viewId: V.checks, name: "House Footing Checks", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...FOOTING_CHECK_SCHEDULE, display: { ...FOOTING_CHECK_SCHEDULE.display, textSizeMm: 2.1 }, name: "HOUSE FOOTING CHECKS", filters: [only] } } } as Command,
    { type: "create_view", viewId: V.stemChecks, name: "House Stem Wall Checks", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...STEM_WALL_CHECK_SCHEDULE, display: { ...STEM_WALL_CHECK_SCHEDULE.display, textSizeMm: 2.1 }, name: "HOUSE STEM WALL CHECKS", filters: [only, { path: "struct.foundation_governs", op: "present" }] } } } as Command,
    { type: "create_sheet", sheetId: FOUNDATION_LAYOUT_SHEET, number: "S-629", name: "HOUSE FOUNDATION LAYOUT", discipline: "structure", group: "Structural", sortOrder: 367.998046875 },
    vp("plan", V.plan, 215, 185), vp("section", V.section, 185, 440), vp("3d", V.threeD, 540, 450), vp("footings", V.footings, 515, 95), vp("concrete", V.concrete, 491, 230), vp("checks", V.checks, 672, 270), vp("stem-checks", V.stemChecks, 745, 400),
    {
      type: "create_text_note", itemId: "note-s617-basis", ownerId: FOUNDATION_LAYOUT_SHEET, at: { x: 620, y: 24 }, width: 160, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "FOUNDATION LAID OUT FROM NAMED WALLS AND POSTS", bold: true }] }, ...[
        "1. ONLY THE WALLS AND POSTS THE ENGINEER NAMES AS BEARING GET A FOOTING. THE CLOSET PARTITION SHOWN ON THE PLAN ISN'T NAMED, SO NOTHING IS UNDER IT.",
        "2. AT EACH CORNER AND TEE ONE STRIP RUNS THROUGH AND THE OTHERS BUTT TO IT OR ARE CUT TO IT, SO CONCRETE IS COUNTED ONCE. THE BAY'S FOOTING IS CURVED; ITS STEM WALL IS DRAWN IN STRAIGHT PIECES ALONG THE CURVE.",
        "3. STEM WALLS STAND ON THEIR STRIPS AND FOLLOW THEM. THE PORCH WALL'S HIGHER STRIP STEPS DOWN TO THE SOUTH STRIP ON A LEG. THE LOWER GARDEN WALL IS LEFT FAILING ON PURPOSE: ITS FOOTING STEPS DOWN 6 IN WITH NO CONCRETE FOR BARS TO TURN DOWN THROUGH, AND 2.5 FT OF FILL LEAVES IT TOO NEAR SLIDING.",
        "4. STRIPS ARE CHECKED AS PLAIN CONCRETE ACROSS, PADS AND STEM WALLS WITH THEIR BARS, TO ACI 318-19 UNDER SYNTHETIC SOIL, FILL AND LOADS. THE PORCH POSTS SHARE ONE PAD, WORKED OUT ON SOIL SPRINGS. A CHECK READS OUT OF DATE WHEN ITS FOOTING, WALL, POST, SOIL, FILL OR BARS CHANGE.",
        "5. NOT CHECKED: FROST DEPTH, SETTLEMENT, AND THE MIDDLE, WING, BAY AND PORCH STEM WALLS, WHOSE FILL ISN'T STATED. ENGINEERING REVIEW STATUS: NONE RECORDED.",
        "SYNTHETIC SIZES. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
