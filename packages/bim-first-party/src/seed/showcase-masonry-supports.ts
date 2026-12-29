// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { MASONRY_SHEET_ID, MASONRY_WALL_CATEGORY, MASONRY_WALL_CLASS, masonryWallValues, type MasonryWallSettingsInput } from "@permitzip/bim-pack-structural";
import { MASONRY_GROUP, MASONRY_IDS } from "./showcase-masonry";

/**
 * S-633: what masonry walls stand on and what holds their tops. A wall whose
 * base steps up on two strip footings has bolts and a connection along its top.
 * Beside it one masonry wall stands on another. The lower has brick with edge
 * ties, flashing, end dams and weeps, the upper a plain opening under a lintel
 * with stirrups. Footings, dowels, laps, bolts and connections are worked out from
 * stated loads and strengths, all synthetic. In S-632's group, 20 m from it.
 */
const IN = 25.4;
const FT = 304.8;
const X0 = 1_200_000;
const Y0 = 840_000;
const T = 7.625;
const LONG = 287.625;
const STEP = 120;
const STACK = 191.625;
/** The stacked walls' near face. */
const APART = 120;
const Y = APART + T / 2;
const SYN = "Synthetic, stated for this sheet";

export const MASONRY_SUPPORTS_SHEET = "sheet-s633-masonry-supports";
export const MASONRY_SUPPORTS_IDS = {
  walls: ["s633-w-stepped", "s633-w-lower", "s633-w-upper"],
  footings: ["s633-f1", "s633-f2", "s633-f3"],
  openings: ["s633-opening", "s633-window"],
  masonry: ["s633-cmu-stepped", "s633-cmu-lower", "s633-cmu-upper"],
  plan: "view-s633-plan",
  stepped: "view-s633-stepped",
  stacked: "view-s633-stacked",
  lintel: "view-s633-lintel",
  stack: "view-s633-stack",
} as const;
const ids = MASONRY_SUPPORTS_IDS;
const at = (xIn: number, yIn: number) => ({ x: X0 + xIn * IN, y: Y0 + yIn * IN });
const values = (s: MasonryWallSettingsInput): Record<string, string | number> => {
  const r = masonryWallValues(s);
  if ("refused" in r) throw new Error(`S-633: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
const component = (elementId: string, category: string, classId: string, x: number, y: number, v: Readonly<Record<string, string | number>>, size = { widthMm: 300, depthMm: 300 }, baseIn = 0): Command =>
  ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, classId, placement: { kind: "point", position: at(x, y), rotationDeg: 0 }, size, values: v, ...(baseIn ? { baseOffsetMm: baseIn * IN } : {}) } as Command);

/** The strips: from, to, the middle across, and the top, inches. */
const STRIPS = [[-12, STEP, T / 2, 0], [STEP, LONG + 12, T / 2, 16], [-12, STACK + 12, Y, 0]] as const;
const bars = STRIPS.flatMap(([from, to, y, top], k) => [-25, -15, -5, 5, 15, 25].map((v, i) => ({ id: `s633-f${k + 1}-bar-${i + 1}`, x: (from + to) / 2, y: y + v, long: to - from - 6, base: top - 10.6875, mark: `S633-F${k + 1}-${i + 1}` })));

/** The walls, their footings and their masonry. The Code of Record is S-632's. */
export function showcaseMasonrySupports(): readonly Command[] {
  const [stepped, lower, upper] = ids.walls, [f1, f2, f3] = ids.footings, [gap, window] = ids.openings;
  const wall = (elementId: string, y: number, long: number, heightIn: number, baseIn = 0): Command => ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(0, y), end: at(long, y) }, size: { thicknessMm: T * IN, heightMm: heightIn * IN }, ...(baseIn ? { baseOffsetMm: baseIn * IN } : {}) } as Command);
  const layout: MasonryWallSettingsInput["layout"] = {
    unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "Synthetic: unit as stated for this sheet", status: "unverified" },
    bearing: "bearing", grout: "partial", vertical: { size: 5, spacingIn: 32 }, jambCells: 1, bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true }, lapIn: 24, longestBarFt: 20, groutPcf: 140,
  };
  const loads = (axialPlf: number) => ({ axialPlf, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: axialPlf + 250, service: { axialPlf: axialPlf - 200, wallPsf: 46, transversePsf: 15 }, ends: "pinned" as const });
  const separately = { movement_joints: "Synthetic: note 4 on S-501", lateral: "Synthetic: lateral calculation L-1" };
  const design: MasonryWallSettingsInput["design"] = {
    method: "strength", combination: "0.9D + 1.0W with 1.2D + 1.0W + L", loadSource: SYN, material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "Synthetic: strengths as stated" },
    strips: { widthIn: 48, source: SYN }, seismic: { category: "B", resists: false, source: "Synthetic design criteria" }, separately,
  };
  const lintels = { "*": { uniformPlf: 1100, service: { uniformPlf: 800, spanOver: 600 } } };
  const base = (deadPlf: number) => ({ concrete: "ACI 318-19" as const, fcPsi: 4000, coverIn: 3, source: SYN, footing: { deadPlf, livePlf: 300, allowableBearingPsf: 2000, fyPsi: 60_000, transverse: { size: 5, spacingIn: 10 }, longitudinal: { size: 5, count: 6 }, source: "Synthetic soils report" } });
  const top = { upliftPlf: 200, alongPlf: 100, acrossPlf: 160, source: SYN, strength: { upliftPlf: 700, alongPlf: 500, acrossPlf: 560, source: "Synthetic connector report" } };
  const masonry = (elementId: string, x: number, y: number, s: MasonryWallSettingsInput) => component(elementId, MASONRY_WALL_CATEGORY, MASONRY_WALL_CLASS, x, y, values(s));
  return [
    ...STRIPS.map(([from, to, y, topIn], i) => component(ids.footings[i] ?? "", "footing", "struct.footing_pad", (from + to) / 2, y, { "struct.footing_thickness_mm": 14 * IN, mark: `S633-F${i + 1}` }, { widthMm: (to - from) * IN, depthMm: 60 * IN }, topIn)),
    ...bars.map((b) => component(b.id, "rebar", "struct.rebar", b.x, b.y, { mark: b.mark }, { widthMm: b.long * IN, depthMm: 0.625 * IN }, b.base)),
    wall(stepped, T / 2, LONG, 120), wall(lower, Y, STACK, 96), wall(upper, Y, STACK, 64, 96),
    { type: "create_hosted", elementId: gap, kind: "opening", openingType: "opening", hostId: upper, s: 83.8125 * IN, side: 1, mark: "S633-O1", size: { widthMm: 24.375 * IN, heightMm: 24 * IN }, values: { "opening.sill_mm": 16 * IN } } as Command,
    // Between two bars, so every dowel above stands on a bar and in grout.
    { type: "create_hosted", elementId: window, kind: "opening", openingType: "window", hostId: lower, s: 83.8125 * IN, side: 1, mark: "S633-N1", size: { widthMm: 24.375 * IN, heightMm: 40 * IN }, values: { "opening.sill_mm": 32 * IN } } as Command,
    masonry(ids.masonry[0], LONG / 2, T / 2, {
      wallId: stepped,
      layout: {
        ...layout, supportId: f1, steps: [{ atIn: STEP, riseIn: 16, supportId: f2 }], anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, for: "plate", source: SYN },
      },
      design: { ...design, wall: loads(900), base: base(1200), anchors: { type: "headed", fyPsi: 36_000, upliftPlf: 200, alongPlf: 100, acrossPlf: 160, source: SYN }, top: { ...top, plate: { upliftLb: 2400, alongLb: 1500, acrossLb: 2000, source: "Synthetic plate calculation" } } },
    }),
    masonry(ids.masonry[1], STACK / 2, Y, {
      wallId: lower,
      layout: {
        ...layout, supportId: f3, aboveId: upper, openings: { [window]: { lintelMark: "L5", lintel: { type: "masonry", courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5, hooked: true } } },
        // Three courses of brick to a course of block, so the ties meet a bed joint of each.
        veneer: {
          side: "right", unit: { thicknessIn: 3.625, highIn: 2.25, lengthIn: 7.625, weightPsf: 40, source: SYN }, jointIn: 5 / 12, cavityIn: 2, support: "Synthetic: stands on the footing", overOpenings: "Synthetic: a loose steel angle",
          ties: { product: "Synthetic adjustable tie", acrossIn: 24, upIn: 16, attachment: "bed_joint", edges: { withinIn: 12, apartIn: 24, source: "Synthetic veneer rule" }, source: SYN },
          flashing: { detail: "Synthetic: detail 5 on S-501", weepIn: 24, at: ["base", "heads", "sills"], pastIn: 8, damIn: 2, upIn: 8 },
        },
      },
      design: { ...design, lintels, wall: loads(1250), base: base(1400), separately: { ...separately, top: "Synthetic: the upper wall's dowels are checked with it" } },
    }),
    masonry(ids.masonry[2], STACK / 2, Y, {
      wallId: upper,
      layout: {
        ...layout, supportId: lower, dowels: { size: 5, embedIn: 22, projectIn: 24 },
        openings: { [gap]: { lintelMark: "L4", lintel: { type: "masonry", courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5, hooked: true, stirrups: { size: 3, spacingIn: 8, topBars: { size: 4, count: 1 } } } } },
      },
      design: { ...design, lintels, wall: loads(900), base: { masonry: true, source: SYN }, top },
    }),
  ];
}

/** The plan, both walls from outside, a cut at the lintel and one through the stack, the lintels and each wall's checks. */
export function showcaseMasonrySupportsSheet(): readonly Command[] {
  const show = { groupDisplay: { [MASONRY_GROUP]: "show" as const }, categoryOverrides: { "arch.plain_opening": { halftone: false }, "arch.window": { halftone: false } } };
  // The walls are hidden, so their units show.
  const hidden = ["L1_CLG", ...ids.walls, ...ids.openings];
  const cut = (viewId: string, name: string, viewType: "section" | "elevation", crop: readonly [number, number, number, number], scale: number, from: readonly [number, number], to: readonly [number, number], hide: readonly string[] = [], depthMm = 2 * FT): Command => ({
    type: "create_view", viewId, name, viewType, crop: { min: { x: crop[0] * IN, y: crop[1] * IN }, max: { x: crop[2] * IN, y: crop[3] * IN } },
    props: { ...show, discipline: "structure", scale, hiddenElementIds: [...hidden, ...hide], section: { start: at(...from), end: at(...to), depthMm, direction: 1, referencingViewId: ids.plan } },
  } as Command);
  const vp = (name: string, viewId: string, x: number, y: number): Command => ({ type: "place_viewport", viewportId: `vp-s633-${name}`, sheetId: MASONRY_SUPPORTS_SHEET, viewId, center: { x, y } });
  const calc = (name: string, subjectId: string, title: string, x: number, y: number): Command => ({ type: "add_field_block", itemId: `calc-s633-${name}`, sheetId: MASONRY_SUPPORTS_SHEET, at: { x, y }, textSize: 1.4, block: { graphics: { cellPaddingMm: 0.8 }, template: "Masonry wall schedule and checks", subjectId, title, calc: { template: MASONRY_SHEET_ID } } } as Command);
  const lintelTag = (view: string, opening: string, x: number, up: number, scale: number): Command => ({
    type: "add_drawing_item", itemId: `${view}-tag-${opening}`, ownerId: view, shape: "tag", points: [{ x: x * IN, y: up * IN - 14 * scale }],
    tag: { elementId: opening, template: "auto", leader: true, styleId: MASONRY_IDS.lintelTag, anchorPoint: { x: x * IN, y: up * IN } },
  } as Command);
  return [
    { type: "assign_elements_to_group", groupId: MASONRY_GROUP, ids: [...ids.footings, ...bars.map((b) => b.id), ...ids.walls, ...ids.openings, ...ids.masonry] },
    { type: "create_view", viewId: ids.plan, name: "Stepped and Stacked Masonry Walls", viewType: "floor_plan", crop: { min: at(-30, -36), max: at(LONG + 30, APART + 48) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 48, detailLevel: "medium" } } as Command,
    cut(ids.stepped, "Wall on a Stepped Footing", "section", [-18, -20, LONG + 18, 128], 32, [0, -6], [LONG, -6]),
    cut(ids.stacked, "Masonry on Masonry, from Inside", "section", [-14, -20, STACK + 14, 168], 32, [STACK, Y + 12], [0, Y + 12]),
    cut(ids.lintel, "Lintel with Stirrups", "section", [5, 124, 43, 164], 12, [83.8, Y + 24], [83.8, Y - 24], [], FT),
    cut(ids.stack, "Dowels into the Wall Below", "section", [0, 64, 48, 128], 12, [36.4, Y + 24], [36.4, Y - 24], [], FT),
    lintelTag(ids.stacked, ids.openings[0], STACK - 83.8, 136, 32), lintelTag(ids.stacked, ids.openings[1], STACK - 83.8, 72, 32),
    { type: "create_sheet", sheetId: MASONRY_SUPPORTS_SHEET, number: "S-633", name: "MASONRY WALL SUPPORTS", discipline: "structure", group: "Structural", sortOrder: 367.9970703125 },
    vp("plan", ids.plan, 122, 95), vp("stepped", ids.stepped, 150, 240), vp("stacked", ids.stacked, 109, 400), vp("lintel", ids.lintel, 257, 95), vp("stack", ids.stack, 248, 400),
    calc("stepped", ids.masonry[0], "STEPPED WALL (SYNTHETIC)", 300, 16), calc("lower", ids.masonry[1], "LOWER WALL (SYNTHETIC)", 460, 16), calc("upper", ids.masonry[2], "UPPER WALL (SYNTHETIC)", 620, 16),
    {
      type: "create_text_note", itemId: "note-s633-basis", ownerId: MASONRY_SUPPORTS_SHEET, at: { x: 620, y: 540 }, width: 160, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "WHAT THE WALLS STAND ON", bold: true }] }, ...[
        "1. EACH LENGTH OF THE STEPPED WALL IS CHECKED AT ITS OWN HEIGHT, AND ITS DOWELS IN ITS OWN FOOTING, CLEAR OF THE BARS THERE.",
        "2. THE STRIPS' BENDING, SHEAR AND SOIL BEARING ARE WORKED OUT FOR AN EVEN LOAD ONLY.",
        "3. THE UPPER WALL'S DOWELS ARE DEVELOPED AND LAPPED IN THE LOWER WALL, WHICH IS CHECKED FOR THE LOAD IT RECEIVES.",
        "4. CONNECTOR AND PLATE STRENGTHS ARE THEIR SOURCES' OWN. NONE IS WORKED OUT HERE.",
        "5. L4 AND L5 ARE IN THE LINTEL SCHEDULE ON S-632, WHICH LISTS EVERY MASONRY LINTEL.",
        "6. EDGE TIES, FLASHING, END DAMS AND WEEPS FOLLOW THE RULE STATED. TIE STRENGTH IS NOT CHECKED.",
        "SYNTHETIC LOADS AND STRENGTHS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
