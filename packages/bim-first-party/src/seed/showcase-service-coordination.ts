// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import {
  dressedLumber, FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, floorSettingValues, FRAMING_CUTS_SHEET_ID, holeRuleValues, woodTrussLayout, woodTrussPartType,
} from "@permitzip/bim-pack-structural";

/**
 * S-627: services through wood framing, sorted by what each contact is
 * (structural.serviceContacts), in three small bays. 2x10 joists: a pipe in
 * permitted holes, one that cuts the joists' bottom edge, and the same pipe on
 * the way round structural.suggestServiceRoutes gives. I-joists under one
 * stated hole row. A truss with a pipe in its open web and one through its
 * post. The product, its hole row and the truss are invented.
 */
const IN = 25.4;
const FT = 304.8;
const X0 = 1_120_000;
const Y0 = 820_000;
/** Each bay is 16 ft along x and 12 ft deep, 20 ft from the next. */
const W = 192;
const D = 144;
const BAY = 240;
const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });
const mm = (v: number) => Math.round(v * IN * 10) / 10;

export const SERVICE_COORDINATION_SHEET = "sheet-s627-service-coordination";
export const SERVICE_COORDINATION_GROUP = "group-s627-service-coordination";
export const SERVICE_COORDINATION_IDS = {
  walls: ["s627-w1", "s627-w2", "s627-w3", "s627-w4", "s627-w5", "s627-w6"], decks: ["s627-deck-1", "s627-deck-2"], floors: ["s627-floor-1", "s627-floor-2"], truss: "s627-truss",
  runs: { hole: "s627-hole", low: "s627-low", around: "s627-around", vent: "s627-vent", flange: "s627-flange", square: "s627-square", open: "s627-open", post: "s627-post" },
  plan: "view-s627-plan", sections: ["view-s627-sec-1", "view-s627-sec-2", "view-s627-sec-3"],
} as const;
/** Its two loose ducts, which the building's air schematics leave out. */
export const SERVICE_COORDINATION_AIR = [`sys-${SERVICE_COORDINATION_IDS.runs.vent}`, `sys-${SERVICE_COORDINATION_IDS.runs.square}`] as const;
/** Its loose water pipes, which the building's riser diagram leaves out. */
export const SERVICE_COORDINATION_WATER = ["sys-s627-water"] as const;
/** The six water runs share one system, kept outside the building's riser and legend. */
const WATER_SYSTEM = { id: SERVICE_COORDINATION_WATER[0], name: "S627 W" };
const ids = SERVICE_COORDINATION_IDS;
export const I_JOIST = "SAMPLE 9-1/2 I-JOIST";
/** The truss's seat above Level 1. */
const SEAT = 109;
/** The clearance the sheet compares with, and the routes were asked to keep. */
export const S627_CLEARANCE_IN = 0.5;

function truss() {
  const layout = woodTrussLayout({ configuration: "king_post", spanMm: W * IN, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 0, overhangRightMm: 0, bottomChordDepthMm: 5.5 * IN });
  if ("problem" in layout) throw new Error(`S-627: ${layout.problem}`);
  const size = (s: string) => ({ size: s, depthMm: dressedLumber(s)?.widthMm ?? 0, grade: "SAMPLE" });
  const made = woodTrussPartType({
    schema: 1, mark: "T2", configuration: "king_post", plies: 1, plyThicknessMm: 1.5 * IN, spanMm: W * IN, pitch: "6/12", slope: 0.5, heelMm: 9 * IN, points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, ...size("2x6") })), webs: layout.webs.map((w) => ({ ...w, ...size("2x4") })), plates: [],
    bearings: [0, W - 5.5].map((from, i) => ({ id: `B${i + 1}`, fromMm: from * IN, widthMm: 5.5 * IN, elevationMm: 0 })),
    supplier: { name: "Example Truss Co.", job: "S-627", drawing: "T2", revision: "A" }, source: "Synthetic: Example Truss Co. drawing T2, revision A",
  });
  if (!made.ok) throw new Error(`S-627: ${made.problems.join(" ")}`);
  return made.definition;
}

export function showcaseServiceCoordination(): readonly Command[] {
  const values = (r: { readonly values: Readonly<Record<string, string | number | null>> } | { readonly refused: string }) => {
    if ("refused" in r) throw new Error(`S-627: ${r.refused}`);
    return Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null));
  };
  const wall = (elementId: string, x0: number, y0: number, x1: number, y1: number, top: Record<string, unknown>): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(x0, y0), end: at(x1, y1) }, size: { thicknessMm: 5.5 * IN, ...(top.heightMm ? { heightMm: top.heightMm } : {}) }, ...(top.topSurface ? { topSurface: top.topSurface } : {}) } as Command);
  const bay = (i: 0 | 1, depthIn: number, joist: object, holes: Record<string, unknown> = {}): Command[] => {
    const x = i * BAY, deck = ids.decks[i], walls = [ids.walls[i * 2] ?? "", ids.walls[i * 2 + 1] ?? ""];
    const top = { topSurface: { to: "structure", elementId: deck, offsetMm: -mm(depthIn) } };
    return [
      { type: "create_element", elementId: deck, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [at(x, 0), at(x + W, 0), at(x + W, D), at(x, D)] }, size: { thicknessMm: 0.75 * IN }, values: { mark: `S627 DECK ${i + 1}` } } as Command,
      wall(walls[0] ?? "", x, 2.75, x + W, 2.75, top), wall(walls[1] ?? "", x, D - 2.75, x + W, D - 2.75, top),
      {
        type: "create_element", elementId: ids.floors[i], levelId: "L2", kind: "component", category: FLOOR_FRAMING_CATEGORY, classId: FLOOR_FRAMING_CLASS, placement: { kind: "point", position: at(x + W / 2, D / 2), rotationDeg: 0 }, size: { widthMm: Math.round(W * IN), depthMm: Math.round(D * IN) },
        values: { ...values(floorSettingValues({ floorId: deck, spacingMm: 16 * IN, directionDeg: 90, supports: walls, ...joist })), ...holes },
      } as Command,
    ];
  };
  const run = (idPrefix: string, name: string, domain: "pipe" | "duct", size: object, x: number, points: readonly (readonly [number, number, number])[], kind = "domestic_cold_water"): Command =>
    ({ type: "route_run", idPrefix, levelId: "L1", domain, size, elevationMm: mm(points[0]?.[2] ?? 0), system: domain === "pipe" ? { ...WATER_SYSTEM, kind } : { id: `sys-${idPrefix}`, kind, name }, points: points.map(([px, py, z]) => ({ ...at(x + px, py), elevationMm: mm(z) })) } as Command);
  const copper = (nominalIn: number) => ({ shape: "pipe", nominalMm: nominalIn * IN, material: "copper" });
  const rules = holeRuleValues([{ members: [I_JOIST], shape: "round", max_mm: 6 * IN, from_support_mm: 12 * IN, spacing_mm: 8 * IN, flange_mm: 1.5 * IN, source: "Synthetic hole chart", revision: "A" }]);
  // 2x10 joists run from 134 to 143.25 in. above Level 1, the I-joists from 133.75: the deck's underside is at 143.25.
  const mid = 138.6;
  return [
    ...bay(0, 9.25, { joistSize: "2x10" }),
    ...bay(1, 9.5, { joistProduct: { kind: "i_joist", label: I_JOIST, manufacturer: "Example Wood Co.", series: "SAMPLE", widthMm: 2.5 * IN, depthMm: 9.5 * IN } }, values(rules)),
    wall(ids.walls[4], 2 * BAY + 2.75, 0, 2 * BAY + 2.75, D, { heightMm: SEAT * IN }), wall(ids.walls[5], 2 * BAY + W - 2.75, 0, 2 * BAY + W - 2.75, D, { heightMm: SEAT * IN }),
    { type: "save_part_types", label: "S-627 truss", types: [{ typeId: "s627-t2", definition: truss() }] } as Command,
    { type: "place_part", partId: ids.truss, typeId: "s627-t2", levelId: "L1", position: at(2 * BAY, D / 2), rotationDeg: 0, offsetMm: SEAT * IN } as Command,
    { type: "set_element_class", elementIds: [ids.truss], classId: "struct.wood_truss" } as Command,
    run(ids.runs.hole, "S627 W1", "pipe", copper(1), 0, [[24, 30, mid], [168, 30, mid]]),
    run(ids.runs.low, "S627 W2", "pipe", copper(1), 0, [[24, 72, 134.5], [168, 72, 134.5]]),
    run(ids.runs.around, "S627 W3", "pipe", copper(1), 0, [[24, 108, 134.5], [24, 108, mid], [168, 108, mid], [168, 108, 134.5]]),
    run(ids.runs.vent, "S627 EA", "duct", { shape: "round", diameter: 4 * IN }, BAY, [[24, 72, 138.5], [168, 72, 138.5]], "exhaust_air"),
    run(ids.runs.flange, "S627 W4", "pipe", copper(1), BAY, [[24, 48, 134.5], [168, 48, 134.5]]),
    run(ids.runs.square, "S627 SA", "duct", { shape: "rect", width: 4 * IN, height: 4 * IN }, BAY, [[24, 100, 138.5], [168, 100, 138.5]], "supply_air"),
    // The truss section cuts these just in front of the truss, so they show at their size.
    run(ids.runs.open, "S627 W5", "pipe", copper(2), 2 * BAY, [[60, 48, SEAT + 12], [60, 80, SEAT + 12]]),
    run(ids.runs.post, "S627 W6", "pipe", copper(2), 2 * BAY, [[96, 48, SEAT + 24], [96, 80, SEAT + 24]]),
  ];
}

export function showcaseServiceCoordinationSheet(): readonly Command[] {
  const sheetId = SERVICE_COORDINATION_SHEET;
  // No discipline: the views are about the services as much as the framing.
  const show = { groupDisplay: { [SERVICE_COORDINATION_GROUP]: "show" as const } };
  const block = (itemId: string, y: number, subjectId: string, title: string): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x: 400, y }, textSize: 2, block: { template: title, subjectId, title, calc: { template: FRAMING_CUTS_SHEET_ID, options: { clearance_mm: S627_CLEARANCE_IN * IN } } } } as Command);
  const section = (i: 0 | 1 | 2, name: string, yIn: number): Command => ({
    type: "create_view", viewId: ids.sections[i], name, viewType: "section", crop: { min: { x: -FT, y: 8 * FT }, max: { x: 18 * FT, y: (i === 2 ? 15 : 12.5) * FT } },
    props: { ...show, scale: 24, section: { start: at(i * BAY - 12, yIn), end: at(i * BAY + W + 12, yIn), depthMm: 10 * FT, direction: 1, referencingViewId: ids.plan } },
  } as Command);
  return [
    { type: "create_group", groupId: SERVICE_COORDINATION_GROUP, name: "S-627 Services Through Framing", description: "Three synthetic bays of wood framing with services through them; shown only on S-627.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: SERVICE_COORDINATION_GROUP, ids: [...ids.walls, ...ids.decks, ...ids.floors, ids.truss, ...Object.values(ids.runs).map((r) => `${r}-s1`)] },
    { type: "create_view", viewId: ids.plan, name: "Services Through Framing, Level 1", viewType: "floor_plan", crop: { min: at(-12, -12), max: at(2 * BAY + W + 12, D + 12) }, props: { ...show, level: "Level 1", scale: 64, detailLevel: "medium" } } as Command,
    section(0, "2x10 Joists", 20), section(1, "I-Joists", 20), section(2, "Truss T2", 66),
    { type: "create_sheet", sheetId, number: "S-627", name: "SERVICES THROUGH WOOD FRAMING", discipline: "structure", group: "Structural", sortOrder: 367.999992 },
    { type: "place_viewport", viewportId: "vp-s627-plan", sheetId, viewId: ids.plan, center: { x: 195, y: 85 } },
    { type: "place_viewport", viewportId: "vp-s627-1", sheetId, viewId: ids.sections[0], center: { x: 195, y: 195 } },
    { type: "place_viewport", viewportId: "vp-s627-2", sheetId, viewId: ids.sections[1], center: { x: 195, y: 290 } },
    { type: "place_viewport", viewportId: "vp-s627-3", sheetId, viewId: ids.sections[2], center: { x: 195, y: 390 } },
    block("calc-s627-joists", 24, ids.floors[0], "SERVICES THROUGH 2x10 JOISTS"),
    block("calc-s627-ijoists", 180, ids.floors[1], "SERVICES THROUGH I-JOISTS (SYNTHETIC HOLE ROW)"),
    block("calc-s627-truss", 360, ids.truss, "SERVICES THROUGH TRUSS T2"),
    {
      type: "create_text_note", itemId: "note-s627-basis", ownerId: sheetId, at: { x: 30, y: 480 }, width: 330, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "HOW TO READ THIS", bold: true }] }, ...[
        "1. W1 IS THROUGH PERMITTED HOLES. W2 CUTS THE JOISTS' BOTTOM EDGE.",
        "2. W3 HAS W2'S ENDS AND TAKES A WAY SUGGESTED BY SCRIPT: UP, THROUGH THE MIDDLE, AND BACK DOWN.",
        "3. COMPARE SUPPLY DUCT DETOURS WITH duct-route-options. NO MEMBER IS CUT OR MOVED HERE. S-643 WORKS OUT ONE JOIST'S STRENGTH AT ITS PIPES.",
        "SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
