// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import {
  FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, floorSettingValues, FRAMING_CUTS_SHEET_ID, FRAMING_KEYS, holeRuleValues, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS,
} from "@permitzip/bim-pack-structural";

/**
 * S-649: two trades past one floor, moved together. A branched water main with
 * its risers and a sloped drain are drawn twice: as laid out, cutting the
 * 2x10 joists, and after the steps of one way `structural.suggestNetworkRoutes`
 * gives for both, which are the kernel's own moves, so every joint and the
 * drain's fall are kept.
 *
 * S-650: services measured by their real shape. I-joists with their flange and
 * web stated, a conduit in the recess beside a web, a duct through the webs and
 * a pipe through the flanges; and a wall drawn as one solid beside its own
 * studs, where a pipe is listed for the studs alone.
 *
 * The product, its hole row and the layouts are invented.
 */
const IN = 25.4;
const X0 = 1_150_000;
const Y0 = 820_000;
/** Each bay is 16 ft along x and 12 ft deep, 22 ft from the next. */
const W = 192;
const D = 144;
const BAY = 264;
const at = (xIn: number, yIn: number) => ({ x: Math.round((X0 + xIn * IN) * 10) / 10, y: Math.round((Y0 + yIn * IN) * 10) / 10 });
const mm = (v: number) => Math.round(v * IN * 10) / 10;

export const SERVICE_NETWORKS_SHEET = "sheet-s649-service-networks";
export const SERVICE_SHAPES_SHEET = "sheet-s650-service-shapes";
export const SERVICE_NETWORKS_GROUP = "group-s649-service-networks";
export const SERVICE_NETWORKS_IDS = {
  walls: ["s649-w1", "s649-w2", "s649-w3", "s649-w4", "s649-w5", "s649-w6"], decks: ["s649-deck-1", "s649-deck-2", "s649-deck-3"], floors: ["s649-floor-1", "s649-floor-2", "s649-floor-3"],
  studWall: "s650-wall", studs: "s650-studs",
  /** Water and drain as laid out, then as moved. */
  drawn: { water: "s649-water", branch: "s649-branch", drain: "s649-drain" }, moved: { water: "s649-water-b", branch: "s649-branch-b", drain: "s649-drain-b" },
  shapes: { conduit: "s650-conduit", duct: "s650-duct", flange: "s650-flange", small: "s650-small", large: "s650-large" },
  views: { plan: "view-s649-plan", drawn: "view-s649-drawn", moved: "view-s649-moved", joists: "view-s650-joists", wall: "view-s650-wall" },
} as const;
const ids = SERVICE_NETWORKS_IDS;
export const SERVICE_NETWORKS_AIR = [`sys-${ids.shapes.duct}`] as const;
export const SERVICE_NETWORKS_WATER = [`sys-${ids.drawn.water}`, `sys-${ids.moved.water}`, ...[ids.shapes.flange, ids.shapes.small, ids.shapes.large].map((id) => `sys-${id}`)] as const;
export const SERVICE_NETWORKS_DRAINS = [`sys-${ids.drawn.drain}`, `sys-${ids.moved.drain}`] as const;
/** The clearance the ways were asked to keep, and the sheets compare with. */
export const S649_CLEARANCE_IN = 0.5;
export const S650_JOIST = "SAMPLE 9-1/2 I-JOIST";

/** The steps of the way used, as the search gives them (the test compares): the water main with its fittings and branch down to clear the joists, its risers shortening, and the drain up to holes in their middles. */
export const S649_STEPS = [
  { type: "move_elements", ids: [`${ids.moved.water}-s2`, `${ids.moved.water}-f1`, `${ids.moved.water}-f2`, `${ids.moved.branch}-f1`, `${ids.moved.branch}-s1`], delta: { x: 0, y: 0 }, dzMm: -41.7 },
  { type: "move_elements", ids: [`${ids.moved.drain}-s1`], delta: { x: 0, y: 0 }, dzMm: 86.1 },
] as const;

export function showcaseServiceNetworks(): readonly Command[] {
  const values = (r: { readonly values: Readonly<Record<string, string | number | null>> } | { readonly refused: string }) => {
    if ("refused" in r) throw new Error(`S-649: ${r.refused}`);
    return Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null));
  };
  const bay = (i: 0 | 1 | 2, depthIn: number, joist: object, more: Record<string, unknown> = {}): Command[] => {
    const x = i * BAY, deck = ids.decks[i], walls = [ids.walls[i * 2] ?? "", ids.walls[i * 2 + 1] ?? ""];
    const wall = (elementId: string, y: number): Command =>
      ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(x, y), end: at(x + W, y) }, size: { thicknessMm: 5.5 * IN }, topSurface: { to: "structure", elementId: deck, offsetMm: -mm(depthIn) } } as Command);
    return [
      { type: "create_element", elementId: deck, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [at(x, 0), at(x + W, 0), at(x + W, D), at(x, D)] }, size: { thicknessMm: 0.75 * IN }, values: { mark: `S649 DECK ${i + 1}` } } as Command,
      wall(walls[0] ?? "", 2.75), wall(walls[1] ?? "", D - 2.75),
      {
        type: "create_element", elementId: ids.floors[i], levelId: "L2", kind: "component", category: FLOOR_FRAMING_CATEGORY, classId: FLOOR_FRAMING_CLASS, placement: { kind: "point", position: at(x + W / 2, D / 2), rotationDeg: 0 }, size: { widthMm: Math.round(W * IN), depthMm: Math.round(D * IN) },
        values: { ...values(floorSettingValues({ floorId: deck, spacingMm: 16 * IN, directionDeg: 90, supports: walls, ...joist })), ...more },
      } as Command,
    ];
  };
  // A drain is given its first height, and falls from there at its system's own slope.
  const run = (idPrefix: string, systemId: string, name: string, domain: "pipe" | "duct" | "conduit", size: object, points: readonly (readonly [number, number, number])[], kind = "domestic_cold_water", more: object = {}): Command =>
    ({ type: "route_run", idPrefix, levelId: "L1", domain, size, elevationMm: mm(points[0]?.[2] ?? 0), system: { id: `sys-${systemId}`, kind, name }, points: points.map(([px, py, z]) => ({ ...at(px, py), ...(kind === "sanitary" ? {} : { elevationMm: mm(z) }) })), ...more } as Command);
  const copper = (nominalIn: number) => ({ shape: "pipe", nominalMm: nominalIn * IN, material: "copper" });
  // 2x10 joists run from 134 to 143.25 in. above Level 1, the I-joists from 133.75.
  const both = (x: number, own: { readonly water: string; readonly branch: string; readonly drain: string }, tag: string): Command[] => [
    run(own.water, own.water, `S649 W${tag}`, "pipe", copper(1), [[x + 24, 72, 94], [x + 24, 72, 134.5], [x + 150, 72, 134.5], [x + 150, 72, 94]]),
    run(own.branch, own.water, `S649 W${tag}`, "pipe", copper(0.75), [[x + 88, 72, 134.5], [x + 88, 108, 134.5]], "domestic_cold_water", { from: { kind: "run_branch", segmentId: `${own.water}-s2` } }),
    run(own.drain, own.drain, `S649 D${tag}`, "pipe", { shape: "pipe", nominalMm: 2 * IN, material: "pvc" }, [[x + 40, 36, 136.5], [x + 160, 36, 134]], "sanitary"),
  ];
  const rows = holeRuleValues([{ members: [S650_JOIST], shape: "round", max_mm: 6 * IN, from_support_mm: 12 * IN, spacing_mm: 8 * IN, flange_mm: 1.5 * IN, web_mm: 0.375 * IN, source: "Synthetic hole chart", revision: "A" }]);
  const wallY = -60, x = 2 * BAY;
  return [
    ...bay(0, 9.25, { joistSize: "2x10" }), ...bay(1, 9.25, { joistSize: "2x10" }),
    ...bay(2, 9.5, { joistProduct: { kind: "i_joist", label: S650_JOIST, manufacturer: "Example Wood Co.", series: "SAMPLE", widthMm: 2.5 * IN, depthMm: 9.5 * IN } }, values(rows)),
    ...both(0, ids.drawn, "1"), ...both(BAY, ids.moved, "2"),
    ...S649_STEPS.map((s) => ({ ...s, ids: [...s.ids] }) as Command),
    { type: "create_element", elementId: ids.studWall, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(x, wallY), end: at(x + W, wallY) }, size: { thicknessMm: 5.5 * IN, heightMm: 109 * IN } } as Command,
    {
      type: "create_element", elementId: ids.studs, levelId: "L1", kind: "component", category: WALL_FRAMING_CATEGORY, classId: WALL_FRAMING_CLASS, placement: { kind: "point", position: at(x + W / 2, wallY), rotationDeg: 0 }, size: { widthMm: Math.round(W * IN), depthMm: Math.round(5.5 * IN) },
      values: { [FRAMING_KEYS.wall]: ids.studWall, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "bearing" },
    } as Command,
    run(ids.shapes.conduit, ids.shapes.conduit, "S650 E1", "conduit", { shape: "conduit", tradeSizeMm: 0.5 * IN, conduitType: "emt" }, [[x + 64.65, 20, 138.5], [x + 64.65, 96, 138.5]], "power"),
    run(ids.shapes.duct, ids.shapes.duct, "S650 EA", "duct", { shape: "round", diameter: 4 * IN }, [[x + 24, 110, 138.5], [x + 168, 110, 138.5]], "exhaust_air"),
    run(ids.shapes.flange, ids.shapes.flange, "S650 W1", "pipe", copper(1), [[x + 24, 48, 134.5], [x + 168, 48, 134.5]]),
    run(ids.shapes.small, ids.shapes.small, "S650 W2", "pipe", copper(1), [[x + 24, wallY, 60], [x + 168, wallY, 60]]),
    run(ids.shapes.large, ids.shapes.large, "S650 W3", "pipe", copper(4), [[x + 24, wallY, 30], [x + 168, wallY, 30]]),
  ];
}

export function showcaseServiceNetworksSheets(): readonly Command[] {
  // No discipline: the views are about the services as much as the framing.
  const show = { groupDisplay: { [SERVICE_NETWORKS_GROUP]: "show" as const } }, { views } = ids;
  const block = (itemId: string, sheetId: string, y: number, subjectId: string, title: string): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x: 400, y }, textSize: 2, block: { template: title, subjectId, title, calc: { template: FRAMING_CUTS_SHEET_ID, options: { clearance_mm: S649_CLEARANCE_IN * IN } } } } as Command);
  const section = (viewId: string, name: string, xIn: number, yIn: number, crop: readonly [number, number, number, number], scale: number): Command => ({
    type: "create_view", viewId, name, viewType: "section", crop: { min: { x: crop[0] * IN, y: crop[1] * IN }, max: { x: crop[2] * IN, y: crop[3] * IN } },
    props: { ...show, scale, detailLevel: "medium", section: { start: at(xIn - 12, yIn), end: at(xIn + W + 12, yIn), depthMm: 120 * IN, direction: 1, ...(viewId === views.drawn || viewId === views.moved ? { referencingViewId: views.plan } : {}) } },
  } as Command);
  const note = (itemId: string, ownerId: string, y: number, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId, at: { x: 30, y }, width: 340, textSize: 2.1,
    paragraphs: [{ runs: [{ text: "HOW TO READ THIS", bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  } as Command);
  const runs = [
    ...[ids.drawn, ids.moved].flatMap((o) => [`${o.water}-s1`, `${o.water}-s2`, `${o.water}-s3`, `${o.water}-f1`, `${o.water}-f2`, `${o.branch}-f1`, `${o.branch}-s1`, `${o.drain}-s1`]),
    ...Object.values(ids.shapes).map((id) => `${id}-s1`),
  ];
  return [
    { type: "create_group", groupId: SERVICE_NETWORKS_GROUP, name: "S-649 Whole Services Past Framing", description: "Synthetic bays of wood framing with whole services past them; shown only on S-649 and S-650.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: SERVICE_NETWORKS_GROUP, ids: [...ids.walls, ...ids.decks, ...ids.floors, ids.studWall, ids.studs, ...runs] },
    { type: "create_view", viewId: views.plan, name: "Whole Services Past Framing, Level 1", viewType: "floor_plan", crop: { min: at(-12, -12), max: at(BAY + W + 12, D + 12) }, props: { ...show, level: "Level 1", scale: 48, detailLevel: "medium" } } as Command,
    section(views.drawn, "As Laid Out", 0, 20, [0, 104, W + 24, 150], 16), section(views.moved, "After One Suggested Way", BAY, 20, [0, 104, W + 24, 150], 16),
    section(views.joists, "I-Joists by Their Real Outline", 2 * BAY + 40, 30, [0, 104, 72, 150], 8),
    { type: "create_view", viewId: views.wall, name: "A Wall by Its Studs, Level 1", viewType: "floor_plan", crop: { min: at(2 * BAY - 12, -72), max: at(2 * BAY + W + 12, -48) }, props: { ...show, level: "Level 1", scale: 16, detailLevel: "medium" } } as Command,
    { type: "create_sheet", sheetId: SERVICE_NETWORKS_SHEET, number: "S-649", name: "WHOLE SERVICES PAST WOOD FRAMING", discipline: "structure", group: "Structural", sortOrder: 367.99999930 },
    { type: "place_viewport", viewportId: "vp-s649-plan", sheetId: SERVICE_NETWORKS_SHEET, viewId: views.plan, center: { x: 195, y: 90 } },
    { type: "place_viewport", viewportId: "vp-s649-drawn", sheetId: SERVICE_NETWORKS_SHEET, viewId: views.drawn, center: { x: 195, y: 225 } },
    { type: "place_viewport", viewportId: "vp-s649-moved", sheetId: SERVICE_NETWORKS_SHEET, viewId: views.moved, center: { x: 195, y: 325 } },
    block("calc-s649-drawn", SERVICE_NETWORKS_SHEET, 24, ids.floors[0], "AS LAID OUT: SERVICES THROUGH 2x10 JOISTS"),
    block("calc-s649-moved", SERVICE_NETWORKS_SHEET, 190, ids.floors[1], "AFTER ONE SUGGESTED WAY"),
    note("note-s649-basis", SERVICE_NETWORKS_SHEET, 400, [
      "1. LEFT: WATER W1, WITH TWO RISERS AND A BRANCH, AND DRAIN D1 BOTH CUT THE JOISTS' BOTTOM EDGE.",
      "2. RIGHT: THE SAME TWO, MOVED TOGETHER BY A WAY THE SCRIPT SUGGESTS FOR BOTH. W2 IS LOWERED WITH ITS BRANCH AND ITS RISERS SHORTEN. D2 IS RAISED TO HOLES THE CODE ALLOWS, AT THE FALL IT HAD.",
      "3. EVERY JOINT IS KEPT AND NO MEMBER IS CUT OR MOVED. THE FRAMER BORES THE HOLES. A SEARCH LIKE THIS FINDS A CLEAR WAY, NOT THE BEST ONE.",
      "SYNTHETIC. NOT FOR CONSTRUCTION.",
    ]),
    { type: "create_sheet", sheetId: SERVICE_SHAPES_SHEET, number: "S-650", name: "SERVICES BY THEIR REAL SHAPE", discipline: "structure", group: "Structural", sortOrder: 367.99999935 },
    { type: "place_viewport", viewportId: "vp-s650-joists", sheetId: SERVICE_SHAPES_SHEET, viewId: views.joists, center: { x: 195, y: 100 } },
    { type: "place_viewport", viewportId: "vp-s650-wall", sheetId: SERVICE_SHAPES_SHEET, viewId: views.wall, center: { x: 195, y: 235 } },
    block("calc-s650-joists", SERVICE_SHAPES_SHEET, 24, ids.floors[2], "SERVICES THROUGH I-JOISTS (SYNTHETIC HOLE ROW)"),
    block("calc-s650-studs", SERVICE_SHAPES_SHEET, 190, ids.studs, "SERVICES IN THE STUD WALL"),
    note("note-s650-basis", SERVICE_SHAPES_SHEET, 290, [
      "1. THE JOISTS' FLANGE AND WEB ARE STATED, SO EACH IS MEASURED AS AN I. CONDUIT E1 LIES IN THE RECESS BESIDE A WEB AND TOUCHES NOTHING. DUCT EA IS IN HOLES THE SYNTHETIC CHART ALLOWS. PIPE W1 CUTS THE FLANGES.",
      "2. THE WALL IS ALSO MODELED AS ONE SOLID. ITS STUDS SPEAK FOR IT, SO W2 IN PERMITTED HOLES IS NO CLASH AND W3 IS LISTED ONCE. THE PLAN DRAWS BOTH BESIDE THE WALL SO THEY CAN BE READ; THEY RUN THROUGH ITS MIDDLE.",
      "3. THE SAME WORDS ARE USED FOR A LINKED IFC FILE'S STRAIGHT PIPES AND DUCTS. NONE IS LINKED HERE.",
      "SYNTHETIC. NOT FOR CONSTRUCTION.",
    ]),
  ];
}
