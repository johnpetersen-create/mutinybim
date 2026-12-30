// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { projectLayerSetRecordId, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { WET_AREA_SHEET, wetAreas, type WetArea, type WetAreaSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());

type Raw = { readonly type: string } & Readonly<Record<string, unknown>>;
const material = (id: string): Raw => ({ type: "save_catalog_entry", entry: { type: "material", id: `project.${id}`, name: id, category: "sample", color: "#999999" } });
const set = (id: string, layers: readonly (readonly [string, number, string])[]): Raw => ({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: `project.${id}`, name: id, layers: layers.map(([m, thicknessMm, fn]) => ({ materialId: `project.${m}`, thicknessMm, function: fn })) } });
const SETS: readonly Raw[] = [
  ...["tile", "sheet", "board", "stud", "mortar", "deck"].map(material),
  // Exterior first: board, stud, board, membrane, tile.
  set("wet", [["board", 12, "substrate"], ["stud", 90, "structure"], ["board", 12, "substrate"], ["sheet", 1, "membrane"], ["tile", 10, "finish"]]),
  set("dry", [["board", 12, "substrate"], ["stud", 90, "structure"], ["board", 12, "substrate"], ["tile", 11, "finish"]]),
  set("distinct", [["sheet", 1, "membrane"], ["stud", 90, "structure"], ["board", 1, "membrane"]]),
  set("both", [["sheet", 1, "membrane"], ["stud", 90, "structure"], ["sheet", 1, "membrane"]]),
  set("wetfloor", [["tile", 10, "finish"], ["mortar", 30, "substrate"], ["sheet", 1, "membrane"], ["deck", 60, "structure"]]),
  set("dryfloor", [["tile", 10, "finish"], ["deck", 60, "structure"]]),
];
/** A 1500 by 1000 mm shower in a corner: walls on its west and north, open on the other two edges. */
const W = 1500, H = 1000, T = 125, HIGH = 2000;
const wall = (elementId: string, start: readonly [number, number], end: readonly [number, number], layers: string | null = "wet", side = "left", heightMm = 2700): Raw[] => [
  { type: "create_element", kind: "wall", elementId, levelId: "L1", size: { thicknessMm: T, heightMm }, placement: { kind: "line", start: { x: start[0], y: start[1] }, end: { x: end[0], y: end[1] } } },
  ...(layers ? [{ type: "set_element_values", elementIds: [elementId], values: { "material.layer_set": `project.${layers}`, ...(side ? { "material.exterior_side": side } : {}) } }] : []),
];
/** Drawn west to east, so the shower to its south is on its right and its exterior is its left. */
const north = (layers?: string | null, side?: string, height?: number) => wall("north", [-T, H + T / 2], [4000, H + T / 2], layers, side, height);
/** Drawn south to north, so the shower to its east is on its right. */
const west = (layers?: string | null, side?: string, height?: number) => wall("west", [-T / 2, -3000], [-T / 2, H], layers, side, height);
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const zone = (outline = rect(0, 0, W, H)): Raw => ({ type: "create_zone", zoneId: "shower", name: "Shower 1", purpose: "code_clearance", outline: { levelId: "L1", outline } });
const floor = (elementId: string, outline: object[], layers: string | null = "wetfloor", more: object = {}): Raw[] => [
  { type: "create_element", kind: "slab", elementId, levelId: "L1", size: { thicknessMm: 101 }, placement: { kind: "area", outline, ...more } },
  ...(layers ? [{ type: "set_element_values", elementIds: [elementId], values: { "material.layer_set": `project.${layers}` } }] : []),
];
const FLOOR = floor("floor", rect(-100, -3000, 4000, H + 100));
const SPEC: WetAreaSpec = { id: "shower", heightMm: HIGH, source: "Test brief, 2027", assembly: "Detail 5/A-501" };

function model(...commands: Raw[]): ModelState {
  return withUpgradePolicy(() => true, () => { const m = twoLevels("wet-areas"); for (const c of [...SETS, ...commands]) m.ok(c); return m.head; });
}
function read(m: ModelState, spec: Partial<WetAreaSpec> = {}): WetArea {
  const out = wetAreas(m, [{ ...SPEC, ...spec }]);
  if ("refused" in out) throw new Error(out.refused);
  const [one] = out.areas;
  if (!one) throw new Error("no area");
  return one;
}
const wallOf = (a: WetArea, id: string) => a.walls.find((w) => w.wallId === id);
const kinds = (a: WetArea) => a.review.map((r) => r.kind);

describe("wetAreas", () => {
  it("reads a complete area as covered, and still lists the joints and open edges", () => {
    const a = read(model(...north(), ...west(), ...FLOOR, zone()));
    expect(a).toMatchObject({ name: "Shower 1", status: "covered", assembly: "Detail 5/A-501", floor: { status: "covered", reason: "membrane", floorIds: ["floor"], uncoveredM2: 0 } });
    expect(a.walls.map((w) => [w.wallId, w.status, Math.round(w.lengthMm), w.membrane])).toEqual([["north", "covered", W, "project.sheet"], ["west", "covered", H, "project.sheet"]]);
    expect(a.walls.map((w) => w.neededM2)).toEqual([3, 2]);
    // Two turn-ups and one corner. The south and east edges are open.
    expect(kinds(a).filter((k) => k === "joint")).toHaveLength(3);
    expect(a.review.filter((r) => r.kind === "open_edge").map((r) => r.lengthMm)).toEqual([W, H]);
  });

  it("tells a wall with no membrane from one that says nothing about its layers", () => {
    const bare = read(model(...north("dry"), ...west(), ...FLOOR, zone()));
    expect(bare.status).toBe("uncovered");
    expect(wallOf(bare, "north")).toMatchObject({ status: "uncovered", reason: "no_membrane", uncoveredM2: 3 });
    const silent = read(model(...north(null), ...west(), ...FLOOR, zone()));
    expect(silent.status).toBe("not_known");
    expect(wallOf(silent, "north")).toMatchObject({ status: "not_known", reason: "no_layers", uncoveredM2: null });
  });

  it("reads which side the membrane is on", () => {
    expect(wallOf(read(model(...north("wet", "right"), zone())), "north")).toMatchObject({ status: "not_known", reason: "behind_structure" });
    expect(wallOf(read(model(...north("wet", ""), zone())), "north")).toMatchObject({ status: "not_known", reason: "side_not_stated" });
    expect(wallOf(read(model(...north("both", ""), zone())), "north")).toMatchObject({ status: "covered" });
  });

  it("names the membrane on the shower side of a wall with two different membranes", () => {
    expect(wallOf(read(model(...north("distinct"), zone())), "north")?.membrane).toBe("project.board");
    expect(wallOf(read(model(...north("distinct", "right"), zone())), "north")?.membrane).toBe("project.sheet");
  });

  it("measures what a window cuts out, up to the height that matters", () => {
    const window = (sill: number): Raw => ({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "opening", hostId: "north", side: 1, s: T + 700, size: { widthMm: 600, heightMm: 500 }, values: { "opening.sill_mm": sill } });
    const low = wallOf(read(model(...north(), ...FLOOR, zone(), window(1200))), "north");
    expect(low).toMatchObject({ status: "uncovered", reason: "gap", openingIds: ["win"] });
    expect(low?.uncoveredM2).toBeCloseTo(0.3, 6);
    // 1800 to 2300 mm: only the lowest 200 mm is under 2000 mm.
    expect(wallOf(read(model(...north(), zone(), window(1800))), "north")?.uncoveredM2).toBeCloseTo(0.12, 6);
    expect(wallOf(read(model(...north(), zone(), window(2000))), "north")).toMatchObject({ status: "covered", openingIds: [] });
  });

  it("measures a wall that stops short, and follows a changed host", () => {
    const short = wallOf(read(model(...north("wet", "left", 1500), zone())), "north");
    expect(short?.uncoveredM2).toBeCloseTo(0.75, 6);
    const before = model(...north(), ...west(), ...FLOOR, zone());
    const after = model(...north(), ...west(), ...FLOOR, zone(), { type: "set_element_values", elementIds: ["west"], values: { "material.layer_set": "project.dry" } });
    expect([read(before).status, read(after).status]).toEqual(["covered", "uncovered"]);
  });

  it("measures a hole and a short membrane in the floor", () => {
    const hole = read(model(...north(), ...west(), ...floor("floor", rect(-100, -3000, 4000, H + 100), "wetfloor", { holes: [rect(600, 400, 800, 600)] }), zone()));
    expect(hole.floor).toMatchObject({ status: "uncovered", reason: "gap" });
    expect(hole.floor.uncoveredM2).toBeCloseTo(0.04, 6);
    const half = read(model(...floor("a", rect(0, 0, 1000, H)), ...floor("b", rect(1000, 0, W, H), "dryfloor"), zone())).floor;
    expect(half).toMatchObject({ status: "uncovered", floorIds: ["a"] });
    expect(half.uncoveredM2).toBeCloseTo(0.5, 6);
    // The rest might be in a floor that says nothing about its layers.
    expect(read(model(...floor("a", rect(0, 0, 1000, H)), ...floor("b", rect(1000, 0, W, H), null), zone())).floor).toMatchObject({ status: "not_known", reason: "no_layers" });
    expect(read(model(zone())).floor).toMatchObject({ status: "not_known", reason: "no_floor" });
    expect(read(model(...floor("f", rect(0, 0, W, H), "dryfloor"), zone())).floor).toMatchObject({ status: "uncovered", reason: "no_membrane", uncoveredM2: 1.5 });
  });

  it("keeps a measured gap when the only unknown floor is under an existing membrane", () => {
    const a = read(model(...floor("wet", rect(0, 0, 1000, H)), ...floor("bare", rect(1000, 0, W, H), "dryfloor"), ...floor("other", rect(0, 0, 500, H), null), zone()));
    expect(a.floor).toMatchObject({ status: "uncovered", reason: "gap", uncoveredM2: 0.5 });
  });

  it("doesn't guess which wall is meant when an edge is off its face, or two walls share one", () => {
    const off = read(model(...north(), ...west(), ...FLOOR, zone(rect(0, 0, W, H - 100))));
    expect(off.status).toBe("not_known");
    expect(off.review.find((r) => r.kind === "unclear_edge")).toMatchObject({ ids: ["north"], lengthMm: W });
    const two = read(model(...north(), ...wall("lining", [-T, H + T / 2 + 5], [4000, H + T / 2 + 5]), ...west(), ...FLOOR, zone()));
    expect(two.review.find((r) => r.kind === "unclear_edge")?.ids).toEqual(expect.arrayContaining(["north", "lining"]));
    expect(two.status).toBe("not_known");
  });

  it("names pipes through the wet part of a wall and the floor, and not those above it", () => {
    const pipe = (idPrefix: string, a: readonly [number, number, number], b: readonly [number, number, number]): Raw => ({
      type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 12.7, material: "copper" }, elevationMm: a[2],
      system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, points: [a, b].map(([x, y, elevationMm]) => ({ x, y, elevationMm })),
    });
    const a = read(model(...north(), ...west(), ...FLOOR, zone(), pipe("arm", [700, 500, 1900], [700, 2000, 1900]), pipe("high", [700, 500, 2300], [700, 2000, 2300]), pipe("drain", [400, 400, 100], [400, 400, -900]), pipe("away", [3000, -500, 100], [3000, -500, -900])));
    const hit = a.review.filter((r) => r.kind === "penetration").map((r) => [r.ids[0]?.split("-")[0], r.ids[1]]);
    expect(hit).toEqual([["arm", "north"], ["drain", "floor"]]);
  });

  it("only lists fittings fixed to the shower face within the wet height", () => {
    const partType = {
      familyName: "Indicator", typeName: "Flush", category: "generic", hosting: "wall_face",
      typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, -20, 0], size: [80, 40, 100] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [80, 40], pen: "medium" }], tagFields: ["mark"], source: { kind: "script" },
    };
    const fixture = (partId: string, x: number, side: number, offsetMm: number): Raw => ({
      type: "place_part", partId, typeId: "indicator", levelId: "L1", position: { x, y: H + (1 + side) * T / 2 }, mark: partId, offsetMm,
      host: { kind: "wall_face", elementId: "north", stationMm: x + T, side }, ...(partId === "wet-side" ? { partType } : {}),
    });
    const a = read(model(...north(), zone(), fixture("wet-side", 400, -1, 1200), fixture("outside", 800, 1, 1200), fixture("high", 1200, -1, 2300)));
    expect(a.review.filter((r) => r.kind === "penetration").map((r) => r.ids)).toEqual([["wet-side", "north"]]);
  });

  it("asks for a document when none is named", () => {
    const m = model(...north(), zone());
    const { assembly: _, ...bare } = SPEC, out = wetAreas(m, [bare]);
    expect(read(m, { assembly: "   " })).toMatchObject({ assembly: null, review: expect.arrayContaining([expect.objectContaining({ kind: "no_document" })]) });
    expect("areas" in out && out.areas[0]?.review.at(-1)).toMatchObject({ kind: "no_document" });
  });

  it.each([
    [[], /None is guessed/], [[{ ...SPEC, id: "nothing" }], /isn't a zone, room or space/], [[{ ...SPEC, id: "north" }], /isn't a zone/],
    [[{ ...SPEC, heightMm: 0 }], /how high/], [[{ ...SPEC, source: " " }], /comes from/], [[SPEC, SPEC], /named twice/],
  ] as const)("refuses %#", (specs, words) => {
    const out = wetAreas(model(...north(), zone()), specs);
    expect("refused" in out ? out.refused : "").toMatch(words);
  });

  it("watches the layer set when a membrane changes without a host edit", () => {
    const m = model(...north(), ...west(), ...FLOOR, zone());
    const options = { areas: "shower", heightMm: HIGH, source: SPEC.source };
    const layer = m.elements[projectLayerSetRecordId("project.wet")];
    expect(layer && WET_AREA_SHEET.additionalReads?.(m, { options })(layer)).toBe(true);
  });

  it("gives the same answer on a sheet, and draws again when a wall changes", () => {
    const m = model(...north("dry"), ...west(), ...FLOOR, zone()), options = { areas: "shower", heightMm: HIGH, source: SPEC.source, assembly: "Detail 5/A-501" };
    const sheet = WET_AREA_SHEET.build(m, { options });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.sections?.[0]?.rows).toEqual([
      ["Shower 1", "Wall north", "Uncovered", "32 sq ft", "Its layers hold no membrane."], ["Shower 1", "Wall west", "Covered", "", ""], ["Shower 1", "Floor", "Covered", "", ""],
    ]);
    expect(sheet.reads).toEqual(expect.arrayContaining(["shower", "north", "west", "floor"]));
    const el = m.elements.north;
    expect(el && WET_AREA_SHEET.additionalReads?.(m, { options })(el)).toBe(true);
    expect(WET_AREA_SHEET.build(m, { options: { ...options, heightMm: "tall" } })).toHaveProperty("refused");
  });
});
