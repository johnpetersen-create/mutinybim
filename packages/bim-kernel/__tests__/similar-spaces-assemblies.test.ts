/**
 * @jest-environment node
 *
 * #2265 assemblies slice: rooms compared by the layer sets of the walls along
 * their edges, the slab under them and the slab or roof over them. Offices A
 * and C are the same; E has another wall build-up; F has a wall that names no
 * layer set; G is drawn as an outline (no walls); H stands where no slab runs
 * under or over it. A part a room can't give is named with the element and
 * counts 0, and a build-up edit moves the score while undo puts it back.
 */
import { asElementId, type BimElement, type ModelState } from "../src";
import { layerSetCloseness, partCloseness, spaceAssemblies, type SpaceAssembly } from "../src/spaces/space-assemblies";
import { boundaryFactsIn } from "../src/spaces/boundary-facts";
import { similarSpaces, similarSpaceWeightsProblem, type SimilarSpaces } from "../src/spaces/similar-spaces";
import { Log } from "./a13a-fixtures";
import { modelWith, wall } from "./a13b-fixtures";

const OFFICE = { libraryId: "test", useId: "office", name: "Office" };
const SET = "material.layer_set";

const layers = (...ls: [string, number][]) => ls.map(([word, thicknessMm]) => ({ materialId: `project.${word}`, thicknessMm }));
const MATERIALS = ["gypsum", "stud", "cmu", "topping", "concrete", "membrane", "insulation"];
const SETS = {
  stud: { id: "project.stud_wall", name: "Stud wall", layers: layers(["gypsum", 16], ["stud", 168], ["gypsum", 16]) },
  cmu: { id: "project.cmu_wall", name: "CMU wall", layers: layers(["cmu", 184], ["gypsum", 16]) },
  slab: { id: "project.slab", name: "Slab", layers: layers(["topping", 50], ["concrete", 150]) },
  roof: { id: "project.roof", name: "Roof deck", layers: layers(["membrane", 5], ["insulation", 100], ["concrete", 145]) },
};

/** Four walls around (x0, 0)–(x0 + 6000, 4000), each naming `set` (the north wall `north`; null names none). */
function office(p: string, x0: number, set: string | undefined, north: string | null | undefined = set): BimElement[] {
  const v = (s: string | null | undefined) => (s == null ? {} : { values: { [SET]: s } });
  return [
    wall(`${p}-s`, { x: x0, y: 0 }, { x: x0 + 6000, y: 0 }, v(set)),
    wall(`${p}-e`, { x: x0 + 6000, y: 0 }, { x: x0 + 6000, y: 4000 }, v(set)),
    wall(`${p}-n`, { x: x0 + 6000, y: 4000 }, { x: x0, y: 4000 }, v(north)),
    wall(`${p}-w`, { x: x0, y: 4000 }, { x: x0, y: 0 }, v(set)),
  ];
}

function build(): Log {
  const m = new Log(
    modelWith(
      [
        ...office("A", 0, SETS.stud.id),
        ...office("C", 20000, SETS.stud.id),
        ...office("E", 40000, SETS.cmu.id),
        ...office("F", 60000, SETS.stud.id, null),
        ...office("H", 100000, SETS.stud.id),
        { id: asElementId("s-g"), kind: "space", version: 1, authoredRev: {}, number: "107", name: "Office G", levelId: asElementId("L1"), origin: { kind: "drawn" }, use: OFFICE, ceilingHeightMm: 3000,
          bounds: { kind: "outline", outline: [{ x: 80100, y: 100 }, { x: 85900, y: 100 }, { x: 85900, y: 3900 }, { x: 80100, y: 3900 }] } } as unknown as BimElement,
      ],
      "similar-assemblies",
    ),
  );
  for (const word of MATERIALS) m.ok({ type: "save_catalog_entry", entry: { type: "material", id: `project.${word}`, name: word, color: "#808080" } });
  for (const s of Object.values(SETS)) m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", ...s } });
  // One slab under, and one over, everything from x -1000 to 90000; H at 100000 stands clear of both.
  const strip = [{ x: -1000, y: -1000 }, { x: 90000, y: -1000 }, { x: 90000, y: 5000 }, { x: -1000, y: 5000 }];
  m.ok({ type: "create_element", elementId: "slab-1", levelId: "L1", kind: "slab", placement: { kind: "area", outline: strip }, size: { thicknessMm: 200 }, values: { [SET]: SETS.slab.id } });
  m.ok({ type: "create_element", elementId: "slab-2", levelId: "L2", kind: "slab", placement: { kind: "area", outline: strip }, size: { thicknessMm: 250 }, values: { [SET]: SETS.roof.id } });
  const rooms: [string, string, number][] = [["s-a", "101", 0], ["s-c", "103", 20000], ["s-e", "105", 40000], ["s-f", "106", 60000], ["s-h", "108", 100000]];
  for (const [spaceId, number, x0] of rooms) {
    m.ok({ type: "place_space_in_walls", spaceId, levelId: "L1", seed: { x: x0 + 3000, y: 2000 }, number, name: `Office ${number}`, use: OFFICE });
    m.ok({ type: "edit_space", spaceId, ceilingHeightMm: 3000 });
  }
  return m;
}

function read(model: ModelState, to: string, weights: Record<string, number>, limit = 50): SimilarSpaces {
  const r = similarSpaces(model.elements, asElementId(to), { weights, limit });
  if ("refused" in r) throw new Error(r.refused);
  return r;
}
const match = (r: SimilarSpaces, id: string) => r.results.find((m) => m.spaceId === id);
const assemblies = (r: SimilarSpaces, id: string) => match(r, id)?.properties.find((p) => p.name === "assemblies");

describe("similar spaces by assemblies (#2265)", () => {
  let log: Log;
  let model: ModelState;
  beforeAll(() => {
    log = build();
    model = log.head;
  });

  it("reads each room's walls, the slab under it and the slab over it, with the elements and shares", () => {
    const a = model.elements["s-a"];
    if (a?.kind !== "space") throw new Error("no s-a");
    const read = spaceAssemblies(model.elements, a, boundaryFactsIn(model.elements, a));
    expect(read.walls.assemblies).toEqual([{ layerSetId: SETS.stud.id, name: "Stud wall", thicknessMm: 200, layers: SETS.stud.layers, elementIds: ["A-e", "A-n", "A-s", "A-w"], share: 1 }]);
    expect(read.floor.assemblies?.map((x) => [x.layerSetId, x.elementIds])).toEqual([[SETS.slab.id, ["slab-1"]]]);
    expect(read.above.assemblies?.map((x) => [x.layerSetId, x.elementIds])).toEqual([[SETS.roof.id, ["slab-2"]]]);
  });

  it("probes the floor and roof at the followed room's floor height", () => {
    const a = model.elements["s-a"];
    const slab = model.elements["slab-1"];
    if (a?.kind !== "space" || a.bounds.kind !== "bounded" || !a.levelId || slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("fixture");
    const id = asElementId("raised");
    const outline = a.bounds.outline;
    const room: BimElement = { id, kind: "room", version: 1, authoredRev: {}, partition: a.partition, number: "101", name: "Raised", areaSqM: 24, outline, placement: { ...slab.placement, outline, levelId: a.levelId, offsetMm: 450 } };
    const space = { ...a, bounds: { kind: "rooms" as const, roomIds: [id] } };
    const elements = { ...model.elements, [id]: room, "slab-1": { ...slab, placement: { ...slab.placement, offsetMm: 450 } } };
    const result = spaceAssemblies(elements, space, []);
    expect(result.floor.assemblies?.[0]?.elementIds).toEqual(["slab-1"]);
    expect(result.above.assemblies?.[0]?.elementIds).toEqual(["slab-2"]);
  });

  it("does not let equal-score catalog order change the ranking", () => {
    const x = (id: string, names: string[]): SpaceAssembly => ({ layerSetId: id, name: id, thicknessMm: 100, share: 0.5, elementIds: [], layers: names.map((materialId) => ({ materialId, thicknessMm: 100 / names.length })) });
    const a = [x("a", ["X"]), x("b", ["Y"])];
    const b = [x("c", ["X","Y"]), x("d", ["X","Z"])];
    const score = partCloseness(a, b);
    expect(partCloseness(a, [...b].reverse())).toBeCloseTo(score, 9);
    expect(partCloseness(b, [...a].reverse())).toBeCloseTo(score, 9);
  });

  it("ranks the room with the same build-ups first, every part at 1", () => {
    const r = read(model, "s-a", { assemblies: 1 });
    expect(r.results[0]?.spaceId).toBe("s-c");
    expect(r.results[0]?.weighted).toBe(1);
    expect(assemblies(r, "s-c")?.parts?.map((p) => [p.part, p.close])).toEqual([["walls", 1], ["floor", 1], ["above", 1]]);
    expect(r.query.traits.assemblies).toEqual({ value: "walls: Stud wall; floor: Slab; slab or roof above: Roof deck" });
  });

  it("compares two layer sets by layer order, thickness and materials", () => {
    // stud: gypsum 16 | stud 168 | gypsum 16; cmu: cmu 184 | gypsum 16.
    // Order: they share one layer in order (gypsum) of 3: 1/3. Thickness 200 / 200. Materials: gypsum min(32, 16) over 32 + 168 + 184.
    expect(layerSetCloseness(SETS.stud, SETS.cmu)).toEqual({ layers: 0.333, thickness: 1, materials: round(16 / 384), close: round((1 / 3 + 1 + 16 / 384) / 3) });
    expect(layerSetCloseness(SETS.stud, SETS.stud).close).toBe(1);
    const r = read(model, "s-a", { assemblies: 1 });
    const e = assemblies(r, "s-e");
    expect(e?.parts?.find((p) => p.part === "walls")?.close).toBe(round((1 / 3 + 1 + 16 / 384) / 3));
    expect(e?.close).toBe(round((layerSetCloseness(SETS.stud, SETS.cmu).close + 2) / 3));
    expect(r.results.map((m) => m.spaceId).indexOf(asElementId("s-e"))).toBeGreaterThan(0);
  });

  it("matches share with share: the same build-ups in other shares are not the same", () => {
    const x = (id: string, share: number, set: { layers: SpaceAssembly["layers"] }): SpaceAssembly => ({ layerSetId: id, name: id, thicknessMm: 200, layers: set.layers, elementIds: [], share });
    const mostlyStud = [x("stud", 0.75, SETS.stud), x("cmu", 0.25, SETS.cmu)];
    const mostlyCmu = [x("cmu", 0.75, SETS.cmu), x("stud", 0.25, SETS.stud)];
    expect(partCloseness(mostlyStud, mostlyStud)).toBe(1);
    // A quarter each matches its twin; the other half is stud against CMU.
    const cross = layerSetCloseness(SETS.stud, SETS.cmu).close;
    expect(partCloseness(mostlyStud, mostlyCmu)).toBeCloseTo(0.5 + 0.5 * cross, 2);
    expect(partCloseness(mostlyCmu, mostlyStud)).toBeCloseTo(partCloseness(mostlyStud, mostlyCmu), 9);
  });

  it("names a wall with no layer set, counts that part 0, and never compares the room on its other walls alone", () => {
    const r = read(model, "s-a", { assemblies: 1 });
    const f = assemblies(r, "s-f");
    expect(f?.parts?.find((p) => p.part === "walls")).toMatchObject({ close: null, match: null, missing: { side: "match", reason: "wall F-n names no layer set" } });
    expect(f?.close).toBe(round(2 / 3));
    expect(match(r, "s-f")?.missing).toEqual([]);
    // From F's side, the query is the one missing it.
    const back = read(model, "s-f", { assemblies: 1 });
    expect(assemblies(back, "s-a")?.parts?.find((p) => p.part === "walls")?.missing?.side).toBe("query");
  });

  it("an outline room gives no walls but is compared on its floor and the slab over it", () => {
    const g = assemblies(read(model, "s-a", { assemblies: 1 }), "s-g");
    expect(g?.parts?.map((p) => [p.part, p.close])).toEqual([["walls", null], ["floor", 1], ["above", 1]]);
    expect(g?.parts?.[0]?.missing?.reason).toMatch(/not bounded by walls/);
  });

  it("a room with no slab under or over it says so", () => {
    const r = read(model, "s-a", { assemblies: 1 });
    const h = assemblies(r, "s-h");
    expect(h?.parts?.find((p) => p.part === "floor")?.missing).toEqual({ side: "match", reason: "no slab under it, only its level" });
    expect(h?.parts?.find((p) => p.part === "above")?.missing).toEqual({ side: "match", reason: "no slab or roof over it" });
    expect(h?.close).toBe(round(1 / 3));
  });

  it("with no part on both sides the property is missing, on the side that gives none", () => {
    // G gives no walls; H gives only walls: no part on both sides.
    const r = read(model, "s-g", { assemblies: 1 });
    const h = assemblies(r, "s-h");
    expect(h).toMatchObject({ close: null, missing: { side: "both" } });
    expect(match(r, "s-h")?.missing).toEqual(["assemblies"]);
    expect(match(r, "s-h")?.weighted).toBe(0);
  });

  it("names a layer set the model doesn't have, and a type that is gone", () => {
    const l = new Log(model);
    l.ok({ type: "set_element_values", elementIds: ["C-s"], values: { [SET]: "project.nowhere" } });
    let r = read(l.head, "s-a", { assemblies: 1 });
    expect(assemblies(r, "s-c")?.parts?.[0]?.missing?.reason).toBe("wall C-s names layer set project.nowhere, which neither the model nor its add-ons have");
    l.ok({ type: "set_element_values", elementIds: ["slab-1"], values: { [SET]: null } });
    r = read(l.head, "s-a", { assemblies: 1 });
    expect(r.query.assemblies.floor).toEqual({ assemblies: null, missing: "slab slab-1 names no layer set" });
    // Every room stands on slab-1: the floor is missing on both sides, and the reason says so for each.
    expect(assemblies(r, "s-c")?.parts?.find((p) => p.part === "floor")?.missing?.side).toBe("both");
    // A wall that takes its build-up from a type that is no longer in the model.
    const cs = model.elements["C-s"];
    const orphan = { ...model, elements: { ...model.elements, "C-s": { ...cs, typeId: "type-gone", values: {} } as unknown as BimElement } };
    expect(assemblies(read(orphan, "s-a", { assemblies: 1 }), "s-c")?.parts?.[0]?.missing?.reason).toBe("wall C-s names type type-gone, which is gone");
  });

  it("is read from the model each time: a build-up edit moves the score, undo restores it exactly", () => {
    const before = read(model, "s-a", { use: 1, assemblies: 1 });
    const l = new Log(model);
    const edit = l.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", ...SETS.cmu, layers: SETS.stud.layers } });
    const after = read(l.head, "s-a", { use: 1, assemblies: 1 });
    expect(match(after, "s-e")?.weighted).toBe(1);
    expect(match(after, "s-e")?.weighted).not.toBe(match(before, "s-e")?.weighted);
    l.ok({ type: "undo", revision: edit.revision });
    expect(read(l.head, "s-a", { use: 1, assemblies: 1 })).toEqual(before);
  });

  it("takes assemblies as a weight like the others, with the same refusals", () => {
    expect(similarSpaceWeightsProblem({ assemblies: 1 })).toBeNull();
    expect(similarSpaceWeightsProblem({ assemblies: -1 })).toMatch(/0 or above/);
    expect(similarSpaceWeightsProblem({ assemblies: Number.NaN })).toMatch(/0 or above/);
    expect(similarSpaceWeightsProblem({ assembly: 1 })).toMatch(/no property "assembly"/);
    expect(similarSpaceWeightsProblem({ assemblies: 0 })).toMatch(/at least one weight above 0/);
    // Weight 0 leaves it out: no assemblies entry on any match.
    const r = read(model, "s-a", { use: 1, assemblies: 0 });
    expect(r.results[0]?.properties.map((p) => p.name)).toEqual(["use"]);
  });

  it("includes drawn ceilings as the fourth assembly part, explains mismatches, and leaves ceilingless rooms honest", () => {
    const l = new Log(model);
    l.ok({ type: "save_catalog_entry", entry: { type: "material", id: "project.act", name: "ACT", color: "#cccccc" } });
    l.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.act_ceiling", name: "ACT Ceiling", layers: layers(["act", 19]) } });
    l.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.gwb_ceiling", name: "GWB Ceiling", layers: layers(["gypsum", 16]) } });

    const rectAt = (x0: number, w = 6000) => [{ x: x0, y: 0 }, { x: x0 + w, y: 0 }, { x: x0 + w, y: 4000 }, { x: x0, y: 4000 }];
    // Office A (x=0): full ACT ceiling. Office C (x=20000): full ACT ceiling.
    // Office E (x=40000): 75% ACT + 25% GWB soffit. Office F (x=60000): drawn ceiling with NO layer set.
    // Office G (x=80000): open_to_structure ceiling (no ceiling assembly). Office H (x=100000): no ceiling at all.
    l.ok({
      type: "create_ceiling",
      ceilings: [
        { ceilingId: "ceil-a", levelId: "L1", heightMm: 2700, form: "flat", outline: rectAt(0) },
        { ceilingId: "ceil-c", levelId: "L1", heightMm: 2700, form: "flat", outline: rectAt(20000) },
        { ceilingId: "ceil-e1", levelId: "L1", heightMm: 2700, form: "flat", outline: rectAt(40000, 4500) },
        { ceilingId: "ceil-e2", levelId: "L1", heightMm: 2500, form: "soffit", outline: rectAt(44500, 1500) },
        { ceilingId: "ceil-f", levelId: "L1", heightMm: 2700, form: "flat", outline: rectAt(60000) },
        { ceilingId: "ceil-g", levelId: "L1", heightMm: 3000, form: "open_to_structure", outline: rectAt(80000) },
      ],
    });
    l.ok({ type: "set_element_values", elementIds: ["ceil-a", "ceil-c", "ceil-e1"], values: { [SET]: "project.act_ceiling" } });
    l.ok({ type: "set_element_values", elementIds: ["ceil-e2"], values: { [SET]: "project.gwb_ceiling" } });

    const r = read(l.head, "s-a", { assemblies: 1 });
    expect(r.query.traits.assemblies.value).toContain("ceiling: ACT Ceiling");
    // Office C matches all 4 parts at 1.000.
    expect(assemblies(r, "s-c")?.parts?.map((p) => [p.part, p.close])).toEqual([["walls", 1], ["floor", 1], ["above", 1], ["ceiling", 1]]);
    expect(match(r, "s-c")?.weighted).toBe(1);

    // Office E has interior width 5800 mm (40100..45900), split at 44500 -> 4400/5800 = 0.759 ACT + 0.241 GWB.
    const eCeiling = assemblies(r, "s-e")?.parts?.find((p) => p.part === "ceiling");
    expect(eCeiling?.close).toBeGreaterThan(0.75);
    expect(eCeiling?.close).toBeLessThan(1);
    expect(eCeiling?.match?.map((x) => [x.layerSetId, x.share])).toEqual([["project.act_ceiling", 0.759], ["project.gwb_ceiling", 0.241]]);

    // Office F has a drawn ceiling with no layer set: named cleanly and counted 0 in the 4-part mean.
    const fCeiling = assemblies(r, "s-f")?.parts?.find((p) => p.part === "ceiling");
    expect(fCeiling).toMatchObject({ close: null, match: null, missing: { side: "match", reason: "ceiling ceil-f names no layer set" } });

    // Office H has no ceiling over it: reported honestly as missing on match side, 4-part denominator.
    const hCeiling = assemblies(r, "s-h")?.parts?.find((p) => p.part === "ceiling");
    expect(hCeiling).toMatchObject({ close: null, match: null, missing: { side: "match", reason: "no ceiling over it" } });
    expect(assemblies(r, "s-h")?.close).toBe(round(1 / 4));

    // Office G is open_to_structure: no ceiling assembly over it either.
    const gCeiling = assemblies(r, "s-g")?.parts?.find((p) => p.part === "ceiling");
    expect(gCeiling).toMatchObject({ close: null, match: null, missing: { side: "match", reason: "open to structure (no ceiling)" } });

    // Two rooms with no ceiling (G vs H): neither has a ceiling assembly, so ceiling is omitted rather than penalizing them.
    const gh = read(l.head, "s-g", { assemblies: 1 });
    expect(assemblies(gh, "s-h")?.parts?.map((p) => p.part)).toEqual(["walls", "floor", "above"]);

    // Editing ceiling layer set moves score; undo restores identically.
    const edit = l.ok({ type: "set_element_values", elementIds: ["ceil-c"], values: { [SET]: "project.gwb_ceiling" } });
    const after = read(l.head, "s-a", { assemblies: 1 });
    expect(match(after, "s-c")?.weighted).toBeLessThan(1);
    l.ok({ type: "undo", revision: edit.revision });
    expect(read(l.head, "s-a", { assemblies: 1 })).toEqual(r);
  });
});

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}
