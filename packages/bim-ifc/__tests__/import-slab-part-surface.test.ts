/**
 * @jest-environment node
 *
 * A slab the import brings in as a part of its exact shape is a slab to the checks that tell slabs from other things,
 * as it was while it stayed linked: what equipment stands on, the floor a stair lands on, the floor past a deck's edge,
 * and somewhere to stand beyond an open edge, never the guard along it. Each case is imported from IFC text and checked
 * twice: with the slab landed as a part, and with the same body given to the checks as a linked slab, as main has it
 * (the linked path is unchanged here). The two must give the same answers, except where the part's own body is the
 * truer answer (a sloped plate's height at a point, the open corner of an L), which each test says.
 *
 * Fails before the fix: the part was neither a surface nor a slab, so a unit on it floated, and a raised plate beside a
 * deck's open edge passed as its guard.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { builtinPartType, executeCommand, landImport, meshFileBodies, partIsSlab, PLACED_MESH_LINES_KEPT, placedMeshLinesBuilt, placedMeshLinesKept, setPartMeshProvider, withModelInForce, withUpgradePolicy, type BimElement, type Command, type ElementId, type ModelState, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { IndexState } from "../../bim-lint/src/index-state";
import { partApproximation } from "../../bim-lint/src/shapes";
import { clearanceEvidence, clearanceReadings, convexHull2, elementShape, LintEngine, verticalSpan, readLintConfig, type Finding, type LinkedModelIndex } from "../../bim-lint/src";
import { ARCHITECTURE_PACK, BUILDING_CODE_UNVERIFIED_RULE, GARAGE_OPENNESS_RULE, GARAGE_VEHICLE_BARRIER_RULE, fallHazards, GUARD_HEIGHT_RULE, modelScene, spansAt, SLAB_PART_NOT_WALKED, STAIR_LANDING_RULE, STAIR_RISER_TREAD_RULE } from "../../bim-pack-architecture/src";
import { pieceShape } from "../../bim-pack-architecture/src/barriers/shapes";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type V = readonly [number, number, number];
type P = readonly [number, number];

const IN = 25.4;
const FT = 304.8;
const packs = PackSet.create([ARCHITECTURE_PACK]);
const RTU = builtinPartType("builtin:rtu-5-ton@1")!;
const LEVELS = [{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3000 }];

/** The faces of a plate `th` thick on `outline` (counter-clockwise from above) with `holes`, its underside at `zb`; its north side leans 50 mm, so no native slab holds it. */
function plateFaces(outline: readonly P[], holes: readonly (readonly P[])[], zb: number, th: number): V[][][] {
  const north = Math.max(...outline.map(([, y]) => y));
  const lo = (ring: readonly P[]): V[] => ring.map(([x, y]) => [x, y, zb]);
  const hi = (ring: readonly P[]): V[] => ring.map(([x, y]) => [x, y === north ? y - 50 : y, zb + th]);
  const sides = (a: V[], b: V[], out: boolean): V[][][] => a.map((p, i) => {
    const j = (i + 1) % a.length;
    return [out ? [p, a[j]!, b[j]!, b[i]!] : [a[j]!, p, b[i]!, b[j]!]];
  });
  return [
    [[...lo(outline)].reverse(), ...holes.map(lo)],
    [hi(outline), ...holes.map((h) => [...hi(h)].reverse())],
    ...sides(lo(outline), hi(outline), true),
    ...holes.flatMap((h) => sides(lo(h), hi(h), false)),
  ];
}

function brep(t: IfcText, faces: readonly (readonly (readonly V[])[])[]): number {
  const ids = faces.map((loops) => t.add("IFCFACE", `(${loops.map((loop, i) => {
    const line = t.add("IFCPOLYLOOP", `(${loop.map((c) => `#${t.pt(...c)}`).join(",")})`);
    return `#${t.add(i === 0 ? "IFCFACEOUTERBOUND" : "IFCFACEBOUND", `#${line},.T.`)}`;
  }).join(",")})`));
  return t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${ids.map((i) => `#${i}`).join(",")})`)}`);
}

const rect = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

interface Plate {
  readonly outline: readonly P[];
  readonly holes?: readonly (readonly P[])[];
  readonly zb: number;
  readonly th: number;
}

/** A file of flat plates (each an IfcSlab no slab record holds) and, with `slope`, one roof plate 6 m by 4 m on the slope, 200 thick, pushed square to it, its low eave along y = 0 at 3 m. */
function file(plates: readonly Plate[], slope?: number): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  t.storey("Level 2", 3000);
  plates.forEach((p, i) => t.product("Level 1", "IFCSLAB", `Plate ${i + 1}`, [0, 0, 0], t.body([brep(t, plateFaces(p.outline, p.holes ?? [], p.zb, p.th))], "Body", "Brep"), ".FLOOR.", { tag: `PL-${i + 1}` }));
  if (slope !== undefined) {
    const [c, s] = [Math.cos(slope), Math.sin(slope)];
    t.product("Level 1", "IFCSLAB", "Roof plate", [0, 0, 3000], t.body([t.extrude(t.rect(6000, 4000, [3000, 2000]), 200, t.axis3([0, 0, 0], [0, -s, c], [1, 0, 0]))]), ".ROOF.", { tag: "RP-1" });
  }
  return t.text();
}

/** The file landed on a host with two levels, then `more` built on it: every plate is a part. */
/** The mesh files of the last file landed, to take away and give back. */
let lastMeshFiles: readonly (readonly [string, Uint8Array])[] = [];

function landed(ifc: string, more: readonly Command[] = []): ModelState {
  const host = hostModel(LEVELS);
  const plan = importIfc(ifc, { model: host, referenceId: "ref", sourceKey: "surface", sourceId: "v1", label: "Other tool", disciplines: ["architecture"], meshFiles: true });
  lastMeshFiles = [...(plan.meshFiles ?? [])];
  for (const [digest, bytes] of lastMeshFiles) meshFileBodies.add(host.modelId, digest, bytes);
  expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
  const land = withUpgradePolicy(() => true, () => landImport(host, plan.records));
  expect(land.dropped).toEqual([]);
  return more.reduce((m, command) => {
    const r = withPackSet(packs, () => withUpgradePolicy(() => true, () => executeCommand(m, command)));
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, land.model);
}

const slabParts = (model: ModelState) => Object.values(model.elements).filter((e): e is PartInstance => e?.kind === "part" && /^imp\./.test(e.id));

/** The faces of a solid of section `sec` (x, z, either winding) run along y from `y0` to `y1`: a roof plate of any pitch. */
function yPrism(sec: readonly P[], y0: number, y1: number): V[][][] {
  let area = 0;
  for (let i = 0; i < sec.length; i++) {
    const p = sec[i]!, q = sec[(i + 1) % sec.length]!;
    area += p[0] * q[1] - q[0] * p[1];
  }
  const ccw = area > 0 ? sec : [...sec].reverse();
  const at = (y: number): V[] => ccw.map(([x, z]) => [x, y, z]);
  const a = at(y0), b = at(y1);
  return [[a], [[...b].reverse()], ...a.map((p, i) => { const j = (i + 1) % a.length; return [[a[j]!, p, b[i]!, b[j]!]]; })];
}

/** A file of solids given by their faces, each an IfcSlab. */
function solidsFile(solids: readonly V[][][][]): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  t.storey("Level 2", 3000);
  solids.forEach((faces, i) => t.product("Level 1", "IFCSLAB", `Roof ${i + 1}`, [0, 0, 0], t.body([brep(t, faces)], "Body", "Brep"), ".ROOF.", { tag: `RF-${i + 1}` }));
  return t.text();
}

/** The same model with its imported plates taken out and given back as a linked model's slabs, their bodies as main reads a linked slab: plan hull, box. */
function asLinked(model: ModelState): { model: ModelState; linked: LinkedModelIndex[] } {
  const parts = slabParts(model);
  const elements = { ...model.elements };
  const linked = parts.map((part) => {
    const shape = withModelInForce(model.modelId, () => elementShape(model.elements, part, () => 0))!;
    const plan = withModelInForce(model.modelId, () => shape.pieces()).flatMap((piece) => piece.points.map((q) => ({ x: q.x, y: q.y })));
    const { min, max } = shape.box;
    delete elements[part.id];
    delete elements[part.typeId];
    return { globalId: part.id, name: part.mark ?? part.id, ifcClass: "IfcSlab", kind: "slab" as const, storey: "Level 1", box: [min.x, min.y, min.z, max.x, max.y, max.z] as const, hull: convexHull2(plan).flatMap((q) => [q.x, q.y]) };
  });
  return { model: { ...model, elements: elements as Record<string, BimElement> }, linked: [{ modelId: "arch", label: "Architecture", discipline: "architecture", storeys: LEVELS.map((l) => ({ name: l.name, elevationMm: l.elevationMm })), elements: linked }] };
}

/** Findings of `rules`, without the slab's own id (a part on one side, linked on the other). */
function check(model: ModelState, linked: LinkedModelIndex[], rules: readonly string[]): string[] {
  const ours = new Set(slabParts(model).map((p) => p.id as string));
  const found: Finding[] = withPackSet(packs, () => {
    const engine = new LintEngine();
    engine.build(model, linked);
    return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [...rules] });
  });
  return found.map((f) => `${f.rule} ${f.severity} ${f.subject ?? ""} [${f.elementIds.filter((id) => !ours.has(id)).sort().join(",")}]`).sort();
}

/** The findings with the plates as parts, and with the same plates linked. */
function both(model: ModelState, rules: readonly string[]): { part: string[]; linked: string[] } {
  const l = asLinked(model);
  return { part: check(model, [], rules), linked: check(l.model, l.linked, rules) };
}

const unit = (id: string, x: number, y: number, offsetMm: number, first: boolean): Command => ({ type: "place_part", partId: id, typeId: RTU.id, ...(first ? { partType: RTU.definition } : {}), levelId: "L1", position: { x, y }, offsetMm, mark: id.toUpperCase() });
const EQUIPMENT = ["floating-equipment", "buried-equipment", "outside-building"];

afterEach(() => {
  meshFileBodies.clear();
  setPartMeshProvider(null);
});

describe("equipment on a slab imported as a part", () => {
  const slope = Math.PI / 9; // 20°
  const c = Math.cos(slope);
  const eaveDeck: Command = { type: "create_element", kind: "slab", elementId: "eave-deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(-4000, 0, 0, 4000).map(([x, y]) => ({ x, y })) } };
  /** The roof plate's top at plan y (its eave at y = 0). */
  const top = (y: number) => 3000 + y * Math.tan(slope) + 200 / c;

  it("a unit set on the sloped roof plate at its low end, middle and high end stands on it", () => {
    const at = [600, 2000 * c, 4000 * c - 600];
    // A native deck west of the plate, at its eave, so the check has a floor nearby to judge each unit by.
    const model = landed(file([], slope), [eaveDeck, ...at.map((y, i) => unit(`u${i}`, 3000, y, top(y) - 0.5, i === 0))]);
    const got = both(model, EQUIPMENT);
    expect(got.part).toEqual([]);
    // Main reads a linked plate flat at the top of its box, so every unit below that top is in it: floating (nothing
    // holds it up) and, past the curb tolerance, buried. The part's own height at each point is the true answer.
    expect(got.linked).toEqual(expect.arrayContaining(["floating-equipment warning  [u0]", "floating-equipment warning  [u1]", "floating-equipment warning  [u2]"]));
  });

  it("a unit sunk 200 mm into the plate is buried, at each point, as on a native slab", () => {
    const at = [600, 2000 * c, 4000 * c - 600];
    const model = landed(file([], slope), at.map((y, i) => unit(`u${i}`, 3000, y, top(y) - 200, i === 0)));
    expect(both(model, ["buried-equipment"]).part.map((f) => f.split(" [")[1])).toEqual(["u0]", "u1]", "u2]"]);
  });

  it("a unit over the open corner of an L, or over a hole, has nothing under it; one whose middle is on the plate stands on it", async () => {
    // The plates are kept as mesh files: their pieces are the mesh's convex parts once the geometry engine is loaded.
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    // An L 6 m by 6 m, legs 2 m wide, at 3 m; and a plate 6 m by 4 m with a 2 m hole, at 3 m, 8 m east.
    const plates: Plate[] = [
      { outline: [[0, 0], [6000, 0], [6000, 2000], [2000, 2000], [2000, 6000], [0, 6000]], zb: 2800, th: 200 },
      { outline: rect(8000, 0, 14_000, 4000), holes: [rect(10_000, 1000, 12_000, 3000)], zb: 2800, th: 200 },
    ];
    const model = landed(file(plates), [unit("corner", 3500, 3500, 3000, true), unit("hole", 11_000, 2000, 3000, false), unit("edge", 1900, 4000, 3000, false), unit("rim", 9900, 2000, 3000, false)]);
    const got = both(model, ["floating-equipment"]);
    expect(got.part).toEqual([
      expect.stringMatching(/^floating-equipment warning .*\[corner\]$/),
      expect.stringMatching(/^floating-equipment warning .*\[hole\]$/),
    ]);
    // Main reads a linked slab by its plan hull, which covers the corner and the hole: the body is the true answer.
    expect(got.linked).toEqual([]);
    // Before the engine is loaded, the same: a mesh part's surface is read from its file's own triangles, not its hull.
    setPartMeshProvider(null);
    expect(both(model, ["floating-equipment"]).part).toEqual(got.part);
  });
});

describe("a slab imported as a part, beside an open deck edge", () => {
  /** A native deck 6 m by 4 m on Level 2 (top at 3 m), every edge open; and `beside` (a plate, or the same as a native slab) along its east edge. */
  const deck: Command = { type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 6000, 4000).map(([x, y]) => ({ x, y })) } };
  /** The deck's east edge (its second): what the checks say about it. */
  const guardFindings = (model: ModelState, linked: LinkedModelIndex[] = []) => check(model, linked, [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE]).filter((f) => f.includes("edge 2") && /\[(.*,)?deck(,.*)?\]$/.test(f));

  it("a plate level with the deck carries the floor on: no drop at that edge, as linked", () => {
    const model = landed(file([{ outline: rect(6000, 0, 9000, 4000), zb: 2800, th: 200 }]), [deck]);
    const got = both(model, [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE]);
    expect(got.part).toEqual(got.linked);
    expect(guardFindings(model)).toEqual([]);
  });

  /** A native slab of the plate's plan, `rise` above the deck on its own level, in place of the plate. */
  const raisedNative = (rise: number) => landed(file([]), [
    deck,
    { type: "create_level", levelId: "LR", name: "Raised", elevationMm: 3000 + rise },
    { type: "create_element", kind: "slab", elementId: "raised", levelId: "LR", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(6000, 0, 9000, 4000).map(([x, y]) => ({ x, y })) } },
  ]);

  it("a plate 300 mm up, its underside 100 mm over the deck all the way out, is reported as a native slab there is", () => {
    const model = landed(file([{ outline: rect(6000, 0, 9000, 4000), zb: 3100, th: 200 }]), [deck]);
    expect(guardFindings(model)).not.toEqual([]);
    expect(guardFindings(model)).toEqual(guardFindings(raisedNative(300)));
  });

  it.each([42 * IN, 2000])("a plate whose top is %d mm above the deck is never the edge's guard: the same as linked, and as a native slab there", (rise) => {
    const model = landed(file([{ outline: rect(6000, 0, 9000, 4000), zb: 2800 + rise, th: 200 }]), [deck]);
    const got = both(model, [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE]);
    expect(got.part).toEqual(got.linked);
    expect(guardFindings(model)).not.toEqual([]);
    expect(guardFindings(raisedNative(rise))).toEqual(guardFindings(model));
  });
});

describe("a stair and a garage deck with a slab imported as a part", () => {
  it("a stair landing on a plate finds its floor, as linked", () => {
    // 22 risers of 6.6 in from Level 1 up to a plate at 145.2 in, the stair as the building code tests draw it.
    const rise = 22 * 6.6 * IN;
    const treads = 10;
    const model = landed(file([{ outline: rect(treads * 11 * IN, -2 * FT, 20 * FT, 14 * FT), zb: rise - 200, th: 200 }]), [
      { type: "create_level", levelId: "LS", name: "Stair top", elevationMm: rise },
      { type: "create_element", kind: "slab", elementId: "floor-1", levelId: "L1", size: { thicknessMm: 8 * IN }, placement: { kind: "area", outline: rect(-6 * FT, -2 * FT, 20 * FT, 14 * FT).map(([x, y]) => ({ x, y })) } },
      {
        type: "create_element", kind: "architecture.stair", elementId: "st", levelId: "L1",
        placement: { kind: "line", start: { x: 0, y: 4 * FT }, end: { x: treads * 11 * IN, y: 4 * FT } }, size: { widthMm: 5 * FT },
        values: { "architecture.top_level": "LS", "architecture.risers": 22, "architecture.stair_form": "straight" },
      },
    ]);
    const got = both(model, [STAIR_RISER_TREAD_RULE, STAIR_LANDING_RULE, BUILDING_CODE_UNVERIFIED_RULE]);
    expect(got.part).toEqual(got.linked);
    expect(got.part.filter((f) => /floor/i.test(f))).toEqual([]);
  });

  it("a plate level with a garage deck past its edge is floor, not open perimeter, as linked", () => {
    const deck = (id: string, levelId: string): Command => ({ type: "create_element", kind: "slab", elementId: id, levelId, size: { thicknessMm: 10 * IN }, placement: { kind: "area", outline: rect(0, 0, 60 * FT, 40 * FT).map(([x, y]) => ({ x, y })) }, values: { mark: `PARKING DECK ${levelId}` } });
    const wall = (id: string, a: P, b: P, h: number): Command => ({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", size: { heightMm: h * IN, thicknessMm: 8 * IN }, placement: { kind: "line", start: { x: a[0] * FT, y: a[1] * FT }, end: { x: b[0] * FT, y: b[1] * FT } } });
    const model = landed(file([{ outline: rect(0, -20 * FT, 60 * FT, 0), zb: -200, th: 200 }]), [
      { type: "create_level", levelId: "P2", name: "P2", elevationMm: 10 * FT },
      deck("d1", "L1"), deck("d2", "P2"),
      wall("we", [60, 0], [60, 40], 110), wall("ww", [0, 0], [0, 40], 110), wall("wn", [0, 40], [60, 40], 42),
    ]);
    const got = both(model, [GARAGE_OPENNESS_RULE, BUILDING_CODE_UNVERIFIED_RULE]);
    expect(got.part).toEqual(got.linked);
  });
});

describe("the surface follows the part", () => {
  it("is read from the type as it stands: gone when the type stops being a slab, back on undo", () => {
    // A native deck beside the plate, so the check has a floor nearby to judge the unit by.
    const model = landed(file([{ outline: rect(0, 0, 4000, 4000), zb: 2800, th: 200 }]), [
      { type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(4000, 0, 8000, 4000).map(([x, y]) => ({ x, y })) } },
      unit("u", 2000, 2000, 3000, true),
    ]);
    expect(check(model, [], ["floating-equipment"])).toEqual([]);
    const [part] = slabParts(model);
    const type = model.elements[part!.typeId] as Extract<BimElement, { kind: "part_type" }>;
    const source = type.definition.source as Extract<typeof type.definition.source, { kind: "ifc" }>;
    const edited = withUpgradePolicy(() => true, () => executeCommand(model, { type: "save_part_types", types: [{ typeId: type.id, definition: { ...type.definition, source: { ...source, entity: "IfcBuildingElementProxy" } } }] }));
    if (!edited.ok) throw new Error(edited.error.message);
    // One engine, built once and moved on by each change, as the editor keeps it.
    const engine = new LintEngine();
    const run = (m: ModelState) => withPackSet(packs, () => {
      engine.advance(m, [type.id]);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: ["floating-equipment"] }).map((f) => f.elementIds.join(","));
    });
    withPackSet(packs, () => engine.build(model, []));
    expect(run(model)).toEqual([]);
    expect(run(edited.model)).toEqual(["u"]);
    expect(run(model)).toEqual([]);
  });

  it("a part whose type is missing is no slab", () => {
    const model = landed(file([{ outline: rect(0, 0, 4000, 4000), zb: 2800, th: 200 }]));
    const [part] = slabParts(model);
    expect(partIsSlab(model.elements, part!)).toBe(true);
    const elements = { ...model.elements };
    delete elements[part!.typeId];
    expect(partIsSlab(elements, part!)).toBe(false);
  });
});

describe("the outline of a slab part is worked out when first read, and kept until the part changes", () => {
  const westDeck: Command = { type: "create_element", kind: "slab", elementId: "west-deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(-12_000, 0, -8000, 4000).map(([x, y]) => ({ x, y })) } };
  const floating = (engine: LintEngine) => withPackSet(packs, () => engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: ["floating-equipment"] }).map((f) => f.elementIds.join(",")).sort());

  it("names the plate under a unit that floats above it: the surface read at a point keeps every field", () => {
    const model = landed(file([{ outline: rect(0, 0, 4000, 4000), zb: 2800, th: 200 }]), [unit("u", 2000, 2000, 3400, true)]);
    const found = withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: ["floating-equipment"] });
    });
    expect(found.map((f) => f.message)).toEqual([expect.stringMatching(/floats .* above slab PL-1 \(top /)]);
  });

  it("follows the plate when it moves, goes when it is deleted, and comes back on undo", () => {
    const model = landed(file([{ outline: rect(0, 0, 4000, 4000), zb: 2800, th: 200 }]), [westDeck, unit("u", 2000, 2000, 3000, true), unit("v", 12_000, 2000, 3000, false)]);
    const [part] = slabParts(model);
    const engine = new LintEngine();
    withPackSet(packs, () => engine.build(model, []));
    expect(floating(engine)).toEqual(["v"]);
    const moved = { ...model, elements: { ...model.elements, [part!.id]: { ...part!, position: { ...part!.position, x: part!.position.x + 10_000 } } } };
    engine.advance(moved, [part!.id]);
    expect(floating(engine)).toEqual(["u"]);
    const elements = { ...model.elements };
    delete elements[part!.id];
    engine.advance({ ...model, elements }, [part!.id]);
    expect(floating(engine)).toEqual(["u", "v"]);
    engine.advance(model, [part!.id]);
    expect(floating(engine)).toEqual(["v"]);
  });
});

describe("a slab part with no plan area", () => {
  afterEach(() => jest.restoreAllMocks());

  it("is no surface anywhere, as before: a unit beside it is judged as with nothing there", () => {
    const model = landed(file([{ outline: rect(0, 0, 4000, 4000), zb: 2800, th: 200 }]), [unit("u", 6000, 2000, 3000, true)]);
    const [part] = slabParts(model);
    // Its body gives no pieces: no plan area, so no outline.
    const piecesAt = IndexState.prototype.piecesAt;
    jest.spyOn(IndexState.prototype, "piecesAt").mockImplementation(function (this: IndexState, slot: number) {
      return (this as unknown as { keyOf: string[] }).keyOf[slot] === part!.id ? [] : piecesAt.call(this, slot);
    });
    expect(check(model, [], ["floating-equipment", "outside-building", "buried-equipment"])).toEqual([]);
  });
});

describe("parts' shapes arriving after the checks have read the model", () => {
  const deck: Command = { type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 6000, 4000).map(([x, y]) => ({ x, y })) } };
  /** A C-shaped plate beside the deck's east edge, open towards it: its hull would cover the edge, its body covers only the edge's two ends. */
  const ring: Plate = { outline: [[6000, -10], [12_000, -10], [12_000, 4010], [6000, 4010], [6000, 3500], [11_000, 3500], [11_000, 500], [6000, 500]], zb: 2800, th: 200 };
  const edge2 = (engine: LintEngine) => withPackSet(packs, () => engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE] }))
    .filter((f) => /edge 2/.test(f.subject ?? "") && f.elementIds.includes("deck")).map((f) => `${f.rule} ${f.subject}`);

  it("reads the C-shaped plate again when the geometry engine loads, on the same engine, as a fresh one does", async () => {
    setPartMeshProvider(null);
    const model = landed(file([ring]), [deck]);
    const kept = new LintEngine();
    withPackSet(packs, () => kept.build(model, []));
    // Before the engine loads, the plate is read from its mesh file's own triangles: the edge is open already.
    expect(edge2(kept)).not.toEqual([]);
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const fresh = new LintEngine();
    withPackSet(packs, () => fresh.build(model, []));
    expect(edge2(fresh)).not.toEqual([]);
    expect(edge2(kept)).toEqual(edge2(fresh));
  });

  it("reads a slab whose mesh file arrives after the index was built", () => {
    const model = landed(file([{ outline: [[0, 0], [6000, 0], [6000, 2000], [2000, 2000], [2000, 6000], [0, 6000]], zb: 2800, th: 200 }]), [deck, unit("u", 1000, 5000, 3000, true)]);
    const files = lastMeshFiles;
    expect(files).not.toHaveLength(0);
    meshFileBodies.clear();
    const kept = new LintEngine();
    withPackSet(packs, () => kept.build(model, []));
    const placed = () => withPackSet(packs, () => kept.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: ["floating-equipment", "outside-building"] }).map((f) => `${f.rule} ${f.elementIds.join(",")}`).sort());
    // No file: the plate has no shape, so nothing holds the unit up.
    expect(placed()).toEqual(["floating-equipment u", "outside-building u"]);
    for (const [digest, bytes] of files) meshFileBodies.add(model.modelId, digest, bytes);
    expect(placed()).toEqual([]);
  });

  it("lets a check already running finish on the shapes it started with, and reads the new ones when the next starts", () => {
    const model = landed(file([{ outline: [[0, 0], [6000, 0], [6000, 2000], [2000, 2000], [2000, 6000], [0, 6000]], zb: 2800, th: 200 }]), [deck, unit("u", 1000, 5000, 3000, true)]);
    const files = lastMeshFiles;
    expect(files).not.toHaveLength(0);
    meshFileBodies.clear();
    const kept = new LintEngine();
    withPackSet(packs, () => kept.build(model, []));
    const opts = { config: readLintConfig({ ruleset: "issue" }), onlyRules: ["floating-equipment", "outside-building"] };
    const named = (found: readonly Finding[]) => found.map((f) => `${f.rule} ${f.elementIds.join(",")}`).sort();
    const reread = jest.spyOn(IndexState.prototype, "readNewShapes");
    // A clock that moves on at each reading, so every step of the check is a turn of its own.
    let ms = 0;
    const clock = jest.spyOn(performance, "now").mockImplementation(() => (ms += 10));
    const steps = kept.checkSteps(opts);
    let step = withPackSet(packs, () => steps.next());
    expect(step.done).toBe(false);
    // The file arrives between two steps of the check.
    for (const [digest, bytes] of files) meshFileBodies.add(model.modelId, digest, bytes);
    // Other work in the pause, in this model, asks the engine what it holds, as a panel may: that reads nothing again either.
    withModelInForce(model.modelId, () => kept.unreadBodies());
    while (!step.done) step = withPackSet(packs, () => steps.next());
    clock.mockRestore();
    expect(reread).not.toHaveBeenCalled();
    expect(named(step.value)).toEqual(["floating-equipment u", "outside-building u"]);
    expect(named(withPackSet(packs, () => kept.check(opts)))).toEqual([]);
    expect(reread).toHaveBeenCalledTimes(1);
    reread.mockRestore();
  });

  it("reads the parts again only when shapes arrive, never building the index again", () => {
    const model = landed(file([{ outline: [[0, 0], [6000, 0], [6000, 2000], [2000, 2000], [2000, 6000], [0, 6000]], zb: 2800, th: 200 }]), [deck, unit("u", 1000, 5000, 3000, true)]);
    expect(lastMeshFiles).toHaveLength(1);
    const kept = new LintEngine();
    withPackSet(packs, () => kept.build(model, []));
    const build = jest.spyOn(LintEngine.prototype, "build");
    const reread = jest.spyOn(IndexState.prototype, "readNewShapes");
    edge2(kept);
    expect(reread).not.toHaveBeenCalled();
    // The file loaded again (taken away and given back): two changes, read once when next checked.
    meshFileBodies.clear();
    meshFileBodies.add(model.modelId, ...lastMeshFiles[0]!);
    edge2(kept);
    edge2(kept);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(build).not.toHaveBeenCalled();
    build.mockRestore();
    reread.mockRestore();
  });
});

describe("a mesh-file part before the geometry engine loads", () => {
  /** A hip plate, a triangle in plan: its feature box is the whole rectangle around it. */
  const hip: Plate = { outline: [[12_000, -10], [12_000, 4010], [6000, 4010]], zb: 2800, th: 200 };

  it("is one piece, the hull of the file's own points, marked as an approximation and never past the old box", () => {
    setPartMeshProvider(null);
    const model = landed(file([hip]));
    const [part] = slabParts(model);
    const shape = withModelInForce(model.modelId, () => elementShape(model.elements, part!, () => 0))!;
    // Read in the model, as the checks read it: its files are kept for it alone.
    const pieces = withModelInForce(model.modelId, () => shape.pieces());
    expect(pieces).toHaveLength(1);
    expect(partApproximation(pieces)).toBe("the mesh file's plan hull");
    const { min, max } = shape.box;
    for (const q of pieces[0]!.points) {
      expect(q.x).toBeGreaterThanOrEqual(min.x - 1e-6);
      expect(q.y).toBeGreaterThanOrEqual(min.y - 1e-6);
      expect(q.z).toBeGreaterThanOrEqual(min.z - 1e-6);
      expect(q.x).toBeLessThanOrEqual(max.x + 1e-6);
      expect(q.y).toBeLessThanOrEqual(max.y + 1e-6);
      expect(q.z).toBeLessThanOrEqual(max.z + 1e-6);
    }
    // The triangle, not the box: the box's corner the hip leaves out is not in it.
    expect(pieces[0]!.points.filter((q) => q.x < 9000 && q.y < 2000)).toEqual([]);
  });

  it("reserves measured clearance for the loaded plate, never the plan hull", async () => {
    setPartMeshProvider(null);
    const model = landed(file([hip]), [unit("u", 11_000, 3000, 3000, true)]);
    const id = slabParts(model)[0]!.id;
    const inspect = () => withModelInForce(model.modelId, () => clearanceEvidence(model.elements, id, "u"));
    expect(inspect()).toMatchObject({ status: "broad_phase_only", first: { read: "box" } });
    expect(withModelInForce(model.modelId, () => clearanceReadings(model.elements, id))).toEqual({ readings: [], unread: [id] });
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    expect(inspect()).toMatchObject({ status: "measured", first: { read: "mesh" }, gapMm: 0 });
  });

  it("finds the deck edge the hip plate leaves open, as with the engine and as linked", async () => {
    const deck: Command = { type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 6000, 4000).map(([x, y]) => ({ x, y })) } };
    const rules = [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE];
    setPartMeshProvider(null);
    const model = landed(file([hip]), [deck]);
    const before = check(model, [], rules);
    expect(before.some((f) => /edge 2/.test(f))).toBe(true);
    const l = asLinked(model);
    expect(before).toEqual(check(l.model, l.linked, rules));
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    expect(check(model, [], rules)).toEqual(before);
  });
});

describe("a roof plate imported as a part, over an open deck edge", () => {
  // The deck: 6 m by 4 m on Level 2, its top at 3 m, its east edge (edge 2) open over a drop to grade.
  const deck: Command = { type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 6000, 4000).map(([x, y]) => ({ x, y })) } };
  // The geometry engine on, as in the editor once it has loaded: plates are read as drawn.
  let engine: MeshCache;
  beforeAll(async () => {
    engine = new MeshCache(await nodeManifoldEngine());
  });
  beforeEach(() => setPartMeshProvider(engine));
  const edge2 = (model: ModelState) => check(model, [], [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE]).filter((f) => f.includes("edge 2") && /\[(.*,)?deck(,.*)?\]$/.test(f));
  /** A 45 degree roof plate falling outward, 200 thick square to it, its underside 60 mm above the deck at the edge, coming down past the floor. */
  const eave = yPrism([[4000, 5060], [6900, 2160], [6900, 2160 + 200 * Math.SQRT2], [4000, 5060 + 200 * Math.SQRT2]], -500, 4500);

  it("is not read as closing the edge: the guard check still asks for a guard there", () => {
    expect(edge2(landed(solidsFile([eave]), [deck]))).toEqual([expect.stringMatching(/guard_height slab edge 2 /)]);
  });

  it("leaves a parking deck's vehicle barrier asked for", () => {
    const park: Command = { ...deck, values: { mark: "Parking deck" } } as Command;
    const barrier = check(landed(solidsFile([eave]), [park]), [], [GARAGE_VEHICLE_BARRIER_RULE, BUILDING_CODE_UNVERIFIED_RULE]).filter((f) => f.includes("garage_vehicle_barrier deck edge 2 ") && /\[(.*,)?deck(,.*)?\]$/.test(f));
    expect(barrier).toHaveLength(1);
  });
});

describe("a site slab imported as a part", () => {
  // The building: a native deck 6 m by 4 m on Level 1. The plate: 6 m by 4 m at grade, 14 m east, with a unit on it.
  const building: Command = { type: "create_element", kind: "slab", elementId: "floor", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 6000, 4000).map(([x, y]) => ({ x, y })) } };
  const plate: Plate = { outline: rect(20_000, 0, 26_000, 4000), zb: -200, th: 200 };
  /** The plate with this name, tag and type name, as the file gives them, typed `predefined`. */
  const siteFile = (name: string, tag?: string, typeName?: string, predefined = "FLOOR"): string => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.storey("Level 2", 3000);
    const id = t.product("Level 1", "IFCSLAB", name, [0, 0, 0], t.body([brep(t, plateFaces(plate.outline, [], plate.zb, plate.th))], "Body", "Brep"), `.${predefined}.`, tag ? { tag } : {});
    if (typeName) t.type("IFCSLABTYPE", typeName, [id], predefined);
    return t.text();
  };
  const outside = (model: ModelState) => both(model, ["outside-building"]);

  it("a unit on a plate named Sidewalk, with no tag, is outside the building, as linked", () => {
    const got = outside(landed(siteFile("Sidewalk"), [building, unit("u", 23_000, 2000, 0, true)]));
    expect(got.part).toEqual([expect.stringMatching(/^outside-building .*\[u\]$/)]);
    expect(got.part).toEqual(got.linked);
  });

  it("a unit on a tagged plate of a type named Parking lot is outside the building", () => {
    const got = outside(landed(siteFile("Slab 7", "SW-1", "Parking lot"), [building, unit("u", 23_000, 2000, 0, true)]));
    expect(got.part).toEqual([expect.stringMatching(/^outside-building .*\[u\]$/)]);
  });

  it("a tagged plate with no type is named by its name: Sidewalk is the site", () => {
    const got = outside(landed(siteFile("Sidewalk", "SW-1"), [building, unit("u", 23_000, 2000, 0, true)]));
    expect(got.part).toEqual([expect.stringMatching(/^outside-building .*\[u\]$/)]);
  });

  it.each(["Asphalt shingle roof", "Gravel ballasted roof"])("a plate typed ROOF whose type is %s is the building's roof, never the site", (typeName) => {
    const got = outside(landed(siteFile("SLA-014", "RF-1", typeName, "ROOF"), [building, unit("u", 23_000, 2000, 0, true)]));
    expect(got.part).toEqual([]);
  });

  it("a plate typed ROOF named Sidewalk is still the building's roof; one typed FLOOR named Sidewalk is the site", () => {
    expect(outside(landed(siteFile("Sidewalk", undefined, undefined, "ROOF"), [building, unit("u", 23_000, 2000, 0, true)])).part).toEqual([]);
    meshFileBodies.clear();
    expect(outside(landed(siteFile("Sidewalk", "SW-1", "Sidewalk"), [building, unit("u", 23_000, 2000, 0, true)])).part).toEqual([expect.stringMatching(/^outside-building .*\[u\]$/)]);
  });

  it("a plate whose site word is only in its name, with a tag and a type of another name, counts as the building: the name isn't kept", () => {
    const got = outside(landed(siteFile("Sidewalk", "SW-1", "Floor 200"), [building, unit("u", 23_000, 2000, 0, true)]));
    expect(got.part).toEqual([]);
  });
});

describe("messages about a slab part in a metric model", () => {
  it("give lengths in the model's units", () => {
    const model = landed(file([{ outline: rect(0, 0, 4000, 4000), zb: 2800, th: 200 }]), [
      { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" } as Command,
      unit("over", 1000, 2000, 3400, true), unit("sunk", 3000, 2000, 2800, false),
    ]);
    const found = withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [...EQUIPMENT] });
    });
    expect(found.length).toBeGreaterThan(0);
    for (const f of found) expect(f.message).not.toMatch(/\d['"]|\bin\.|\bft\b/);
  });
});

describe("the fall-hazard review and a slab part", () => {
  // A plate on Level 1 brought in as a part, a native deck on Level 2, and a rooftop unit: a generic part that is no slab.
  const reviewed = () => {
    setPartMeshProvider(null);
    const deck: Command = { type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(0, 0, 6000, 4000).map(([x, y]) => ({ x, y })) } };
    const model = landed(file([{ outline: rect(8000, 0, 12_000, 4000), zb: 2800, th: 200 }]), [deck, unit("u", 1000, 1000, 3000, true)]);
    const [plate] = slabParts(model);
    const review = (spec: { levelIds?: readonly string[]; ids?: readonly string[] }) => withPackSet(packs, () => fallHazards(model, { guardHeightMm: 1067, minDropMm: 760, ...spec }));
    return { plate: plate!, review };
  };

  it("lists a slab part as not walked, with its reason, and no other part", () => {
    const { plate, review } = reviewed();
    const all = review({});
    expect(all.surfaces.map((x) => x.id)).toEqual(["deck"]);
    expect(all.skipped).toEqual([{ id: plate.id, reason: SLAB_PART_NOT_WALKED }]);
  });

  it("follows the level and id filters, and gives its own reason when it is asked for by id", () => {
    const { plate, review } = reviewed();
    expect(review({ levelIds: ["L2"] }).skipped).toEqual([]);
    expect(review({ levelIds: ["L1"] }).skipped).toEqual([{ id: plate.id, reason: SLAB_PART_NOT_WALKED }]);
    expect(review({ ids: ["deck"] }).skipped).toEqual([]);
    // Ids that can't be walked at all come first, then the records in id order, as for slabs and roofs.
    expect(review({ ids: [plate.id, "u"] }).skipped).toEqual([
      { id: "u", reason: "A part: only slabs and roofs are walked." },
      { id: plate.id, reason: SLAB_PART_NOT_WALKED },
    ]);
  });
});

describe("a slab part's openings and inside corners are read from its own triangles", () => {
  // A native floor finish 60 thick (top at 3 m) lying on a plate 240 thick brought in as a part, both with the same
  // opening, and a ground slab 3 m below. The plate's convex pieces fill the opening; its triangles don't.
  const finishOn = (outline: readonly P[], holes: readonly (readonly P[])[]): Command => ({ type: "create_element", kind: "slab", elementId: "fin", levelId: "L2", size: { thicknessMm: 60 }, placement: { kind: "area", outline: outline.map(([x, y]) => ({ x, y })), holes: holes.map((h) => h.map(([x, y]) => ({ x, y }))) } });
  const ground = (w: number, d: number): Command => ({ type: "create_element", kind: "slab", elementId: "gnd", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rect(-2000, -2000, w + 2000, d + 2000).map(([x, y]) => ({ x, y })) } });
  const holedFloor = (w: number, d: number, hole: readonly P[]) => landed(file([{ outline: rect(0, 0, w, d), holes: [hole], zb: 2700, th: 240 }]), [finishOn(rect(100, 100, w - 100, d - 100), [hole]), ground(w, d)]);
  const review = (model: ModelState) => withModelInForce(model.modelId, () => withPackSet(packs, () => fallHazards(model, { guardHeightMm: 1067, minDropMm: 760 })));
  const guardsAtFinish = (model: ModelState) => check(model, [], [GUARD_HEIGHT_RULE, BUILDING_CODE_UNVERIFIED_RULE]).filter((f) => /\[(.*,)?fin(,.*)?\]$/.test(f));
  const engine = async (on: boolean) => setPartMeshProvider(on ? new MeshCache(await nodeManifoldEngine()) : null);

  it.each([
    ["8 x 6 m, a 1 m opening, the engine loaded", 8000, 6000, rect(3500, 2500, 4500, 3500), true],
    ["8 x 6 m, a 1 m opening, before the engine loads", 8000, 6000, rect(3500, 2500, 4500, 3500), false],
    ["16 x 15 m, a 3 x 2 m opening", 16_000, 15_000, rect(6500, 6500, 9500, 8500), true],
    ["16 x 15 m, a 600 mm opening off centre", 16_000, 15_000, rect(3000, 10_000, 3600, 10_600), true],
  ] as const)("the drop through the finish's opening is found: %s", async (_, w, d, hole, on) => {
    await engine(on);
    const model = holedFloor(w, d, hole);
    const opening = review(model).openings.find((o) => o.surfaceId === "fin");
    expect(opening).toMatchObject({ hazard: true, covered: false, coverIds: [] });
    expect(opening!.dropMm).toBeGreaterThanOrEqual(2900);
    expect(guardsAtFinish(model).filter((f) => f.includes("opening"))).not.toEqual([]);
  });

  it("the finish's own outer edges, with the plate reaching 1.5 m past them, are no drop", async () => {
    await engine(true);
    const hole = rect(3500, 2500, 4500, 3500);
    const model = landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [hole], zb: 2700, th: 240 }]), [finishOn(rect(1500, 1500, 6500, 4500), [hole]), ground(8000, 6000)]);
    expect(review(model).edges.filter((e) => e.surfaceId === "fin")).toEqual([]);
    expect(guardsAtFinish(model).filter((f) => !f.includes("opening"))).toEqual([]);
  });

  it.each([true, false])("the drop at an L's inside corner is found, where the plate is L-shaped too (engine loaded: %s)", async (on) => {
    // Loaded, the engine splits a plain L into its two legs exactly; before, the plate's one hull fills the corner.
    await engine(on);
    const l: P[] = [[0, 0], [8000, 0], [8000, 3000], [3000, 3000], [3000, 8000], [0, 8000]];
    // Its outer edges 1.5 m in from the plate's, its inside corner on the plate's.
    const inset: P[] = [[1500, 1500], [6500, 1500], [6500, 3000], [3000, 3000], [3000, 6500], [1500, 6500]];
    const model = landed(file([{ outline: l, zb: 2700, th: 240 }]), [finishOn(inset, []), ground(8000, 8000)]);
    const edges = review(model).edges.filter((e) => e.surfaceId === "fin");
    // The finish's two edges along the plate's inside corner (its third and fourth) drop to the ground; its others
    // stand on the plate.
    expect(edges.map((e) => e.edge).sort()).toEqual([3, 4]);
    expect(Math.min(...edges.map((e) => e.dropMm))).toBeGreaterThanOrEqual(2900);
  });

  it("an opening over solid plate, its top level with the finish's, is covered by it", async () => {
    await engine(true);
    // The plate's own hole is elsewhere, so it is kept as a mesh file; its top is at 3 m, in the finish's walking band.
    const model = landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [rect(6000, 4000, 7000, 5000)], zb: 2760, th: 240 }]), [finishOn(rect(1500, 1500, 5500, 4500), [rect(3500, 2500, 4500, 3500)]), ground(8000, 6000)]);
    const [plate] = slabParts(model);
    expect(review(model).openings.find((o) => o.surfaceId === "fin")).toMatchObject({ hazard: false, covered: true, coverIds: [plate!.id] });
  });

  describe("in construction stages, the plate covers an opening only from its own stage", () => {
    const stage = (stageId: string, order: number): Command => ({ type: "add_construction_stage", stageId, name: `Stage ${stageId}`, order });
    const inStage = (stageId: string, ...elementIds: string[]): Command => ({ type: "set_construction_stage", elementIds, stageId });
    /** The model with the finish built in the first stage and the plate in `plateStage`. */
    const staged = (model: ModelState, plateStage: "frame" | "finish") => {
      const [plate] = slabParts(model);
      const commands = [stage("frame", 1), stage("finish", 2), inStage("frame", "fin", "gnd"), inStage(plateStage, plate!.id)];
      const out = commands.reduce((m, command) => {
        const r = withPackSet(packs, () => withUpgradePolicy(() => true, () => executeCommand(m, command)));
        if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
        return r.model;
      }, model);
      return { model: out, plate: plate!.id as string };
    };

    it.each([true, false])("an opening over solid plate laid in a later stage is open only while the finish is built (engine loaded: %s)", async (on) => {
      await engine(on);
      const at = (plateStage: "frame" | "finish") => staged(landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [rect(6000, 4000, 7000, 5000)], zb: 2760, th: 240 }]), [finishOn(rect(1500, 1500, 5500, 4500), [rect(3500, 2500, 4500, 3500)]), ground(8000, 6000)]), plateStage);
      const later = at("finish");
      const report = review(later.model);
      expect(report.basis.stages).toBe(true);
      expect(report.openings.find((o) => o.surfaceId === "fin")).toMatchObject({
        hazard: false, covered: true, coverIds: [later.plate], timing: "construction_only",
        openWhile: { from: { id: "frame" }, until: { id: "finish" }, laterIds: [later.plate] },
      });
      expect(report.summary.constructionOnlyOpenings).toBe(1);
      // Laid in the finish's own stage, it covers the opening all along.
      const same = review(at("frame").model).openings.find((o) => o.surfaceId === "fin");
      expect(same).toMatchObject({ hazard: false, covered: true });
      expect(same).not.toHaveProperty("timing");
    });

    it.each([true, false])("a plate with the same hole, laid in a later stage, covers it at no stage: the drop is there for good (engine loaded: %s)", async (on) => {
      // The plate's convex pieces, the engine's or its one hull before the engine loads, fill its hole: only its triangles show the drop.
      await engine(on);
      const hole = rect(3500, 2500, 4500, 3500);
      // A 20 mm finish on the plate: the plate's top is in the finish's walking band.
      const { model } = staged(landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [hole], zb: 2740, th: 240 }]), [{ ...finishOn(rect(100, 100, 7900, 5900), [hole]), size: { thicknessMm: 20 } } as Command, ground(8000, 6000)]), "finish");
      const report = review(model);
      expect(report.openings.find((o) => o.surfaceId === "fin")).toMatchObject({ hazard: true, covered: false, coverIds: [], timing: "permanent" });
      expect(report.summary.constructionOnlyOpenings).toBe(0);
    });
  });

  it("a unit over a small opening in the plate has nothing under it, with the engine loaded or not", async () => {
    const at = () => landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [rect(3700, 2700, 4300, 3300)], zb: 2760, th: 240 }]), [unit("over", 4000, 3000, 3000, true), unit("on", 1000, 1000, 3000, false)]);
    for (const on of [true, false]) {
      await engine(on);
      expect(check(at(), [], ["floating-equipment"])).toEqual([expect.stringMatching(/^floating-equipment warning .*\[over\]$/)]);
    }
  });

  it.each([20, 60])("a finish %d mm thick on a plate with the same opening: the opening is not covered by the plate", async (th) => {
    // The plate's top is the finish's underside: under 50 mm below the walking surface, it is in the walking band.
    await engine(true);
    const hole = rect(3500, 2500, 4500, 3500);
    const model = landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [hole], zb: 2760 - th, th: 240 }]), [{ ...finishOn(rect(100, 100, 7900, 5900), [hole]), size: { thicknessMm: th } } as Command, ground(8000, 6000)]);
    expect(review(model).openings.find((o) => o.surfaceId === "fin")).toMatchObject({ hazard: true, covered: false, coverIds: [] });
  });

  it("an opening with the plate's material under only half of it is not covered", async () => {
    await engine(true);
    const model = landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [rect(3500, 2500, 4000, 3500)], zb: 2740, th: 240 }]), [{ ...finishOn(rect(1500, 1500, 6500, 4500), [rect(3500, 2500, 4500, 3500)]), size: { thicknessMm: 20 } } as Command, ground(8000, 6000)]);
    expect(review(model).openings.find((o) => o.surfaceId === "fin")).toMatchObject({ hazard: true, covered: false });
  });

  describe("the vehicle barrier check at a parking deck, as with the same plate native", () => {
    const parking = (outline: readonly P[], holes: readonly (readonly P[])[] = [], over: Partial<Record<string, unknown>> = {}): Command => ({ type: "create_element", kind: "slab", elementId: "deck", levelId: "L2", size: { thicknessMm: 240 }, values: { mark: "PARKING DECK" }, placement: { kind: "area", outline: outline.map(([x, y]) => ({ x, y })), holes: holes.map((h) => h.map(([x, y]) => ({ x, y }))) }, ...over } as Command);
    const native = (outline: readonly P[], holes: readonly (readonly P[])[]): Command => ({ type: "create_element", kind: "slab", elementId: "PLATE", levelId: "L2", size: { thicknessMm: 240 }, placement: { kind: "area", outline: outline.map(([x, y]) => ({ x, y })), holes: holes.map((h) => h.map(([x, y]) => ({ x, y }))) } });
    /** What the barrier check says of the deck's edges, as a finding or, where it can't be sure, as unverified evidence. */
    const barriers = (model: ModelState) => withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [GARAGE_VEHICLE_BARRIER_RULE, BUILDING_CODE_UNVERIFIED_RULE] });
    }).filter((f) => f.elementIds.includes("deck") && /vehicle barrier/.test(f.message)).map((f) => `${f.rule} ${f.message}`).sort();
    const cases: readonly [string, readonly P[], readonly (readonly P[])[], readonly Command[]][] = [
      ["past an 800 x 700 notch in the plate beside the deck", [[0, 0], [8000, 0], [8000, 2600], [7300, 2600], [7300, 3400], [8000, 3400], [8000, 6000], [0, 6000]], [], [parking(rect(8000, 0, 16_000, 6000))]],
      ["at a 900 mm opening in a deck laid on the plate, over the same hole", rect(0, 0, 8000, 6000), [rect(3500, 2500, 4400, 3400)], [parking(rect(100, 100, 7900, 5900), [rect(3500, 2500, 4400, 3400)], { baseOffsetMm: 60, size: { thicknessMm: 60 } })]],
    ];
    it.each(cases)("%s", async (_, outline, holes, deck) => {
      await engine(true);
      const asNative = barriers(landed(file([]), [native(outline, holes), ground(16_000, 6000), ...deck]));
      expect(asNative).not.toEqual([]);
      const asPart = barriers(landed(file([{ outline, holes, zb: 2760, th: 240 }]), [ground(16_000, 6000), ...deck]));
      expect(asPart).toEqual(asNative);
    });
  });

  it("keeps a reader for only the last few places a plate stood, as it is dragged about", async () => {
    await engine(true);
    const model = landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [rect(3500, 2500, 4500, 3500)], zb: 2700, th: 240 }]));
    const [plate] = slabParts(model);
    const type = model.elements[plate!.typeId] as PartTypeElement;
    for (let i = 0; i < 40; i++) {
      const moved = { ...plate!, position: { x: plate!.position.x + i * 10, y: plate!.position.y } };
      const line = withModelInForce(model.modelId, () => elementShape({ ...model.elements, [plate!.id]: moved }, moved, () => 0)!.line!())!;
      expect(line(4000 + i * 10, 3000)).toEqual([]);
      expect(line(1000 + i * 10, 1000)).toHaveLength(1);
    }
    expect(withModelInForce(model.modelId, () => placedMeshLinesKept(type.definition, plate!.values))).toBe(PLACED_MESH_LINES_KEPT);
  });

  it("builds one reader per plate in the building code scene, however many plates share one file", async () => {
    await engine(true);
    const model = landed(file([{ outline: rect(0, 0, 8000, 6000), holes: [rect(3500, 2500, 4500, 3500)], zb: 2700, th: 240 }]));
    const [plate] = slabParts(model);
    // 20 copies of the plate in a row, 10 m apart: more than a file keeps placements for.
    const copies = Array.from({ length: 20 }, (_, i): BimElement => ({ ...plate!, id: `${plate!.id}.copy${i}` as ElementId, position: { x: plate!.position.x + (i + 1) * 10_000, y: plate!.position.y } }));
    const many: ModelState = { ...model, elements: { ...model.elements, ...Object.fromEntries(copies.map((c) => [c.id, c])) } };
    withModelInForce(many.modelId, () => withPackSet(packs, () => {
      const { scene } = modelScene(many);
      const before = placedMeshLinesBuilt();
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < 20; i++) {
          const x0 = (i + 1) * 10_000;
          expect(spansAt(scene, x0 + 4000, 3000, 0, 6000).filter((s) => s.solid.id === copies[i]!.id)).toEqual([]);
          expect(spansAt(scene, x0 + 1000, 1000, 0, 6000).filter((s) => s.solid.id === copies[i]!.id)).toHaveLength(1);
        }
      }
      expect(placedMeshLinesBuilt() - before).toBe(20);
    }));
  });

  it("a slab part kept as a plain prism is exact already: a notch in its section stays open", () => {
    // A channel lying along y, 4 m wide: a floor 200 thick between two upstands 300 high, its trough open between them.
    const sec: P[] = [[0, 2700], [4000, 2700], [4000, 3200], [3500, 3200], [3500, 2900], [500, 2900], [500, 3200], [0, 3200]];
    const model = landed(solidsFile([yPrism(sec, 0, 6000)]));
    const [part] = slabParts(model);
    const shape = withModelInForce(model.modelId, () => elementShape(model.elements, part!, () => 0))!;
    expect(shape.line).toBeUndefined();
    const pieces = withModelInForce(model.modelId, () => shape.pieces());
    const tops = (x: number) => Math.max(...pieces.map((piece) => verticalSpan(piece, x, 3000, 0.5)?.hi ?? -Infinity));
    expect(tops(2000)).toBeCloseTo(2900, 6);
    expect(tops(250)).toBeCloseTo(3200, 6);
  });

  it("a plate whose mesh file is missing hides no drop: it is unread, and the opening stays a hazard", async () => {
    await engine(true);
    const model = holedFloor(8000, 6000, rect(3500, 2500, 4500, 3500));
    meshFileBodies.clear();
    const got = review(model);
    expect(got.openings.find((o) => o.surfaceId === "fin")).toMatchObject({ hazard: true, covered: false });
  });

  it("a turned plate, and one turned over, is read where it stands", async () => {
    await engine(true);
    const model = holedFloor(8000, 6000, rect(3500, 2500, 4500, 3500));
    const [plate] = slabParts(model);
    const lineOf = (part: PartInstance) => {
      const elements = { ...model.elements, [part.id]: part };
      const shape = withModelInForce(model.modelId, () => elementShape(elements, part, (n) => (n === "Level 2" ? 3000 : 0)))!;
      return withModelInForce(model.modelId, () => shape.line!())!;
    };
    // Turned a quarter, counter-clockwise, about the opening's centre: the opening stays where it is, the ends move.
    const c = { x: 4000, y: 3000 };
    const p = { x: plate!.position.x - c.x, y: plate!.position.y - c.y };
    const turned = lineOf({ ...plate!, rotationDeg: (plate!.rotationDeg + 90) % 360, position: { x: c.x - p.y, y: c.y + p.x } });
    expect(turned(4000, 3000)).toEqual([]);
    // 3.5 m north of the opening's centre: past the plate's old north edge, under its turned east end.
    expect(turned(4000, 6500)).toHaveLength(1);
    // 3.5 m east of it: on the plate before, past its turned south side now.
    expect(lineOf(plate!)(7500, 3000)).toHaveLength(1);
    expect(turned(7500, 3000)).toEqual([]);
    // Turned over about its own x axis (y and z change sign), its top is now its underside, below where it was set.
    const over = lineOf({ ...plate!, mount: "turned_over" })(1000, -1000);
    const upright = lineOf(plate!)(1000, 1000);
    expect(over).toHaveLength(1);
    expect(upright).toHaveLength(1);
    expect(over![0]!.hi).toBeLessThan(upright![0]!.lo);
  });
});

describe("before the geometry engine loads, a part kept as a mesh file is measured on an outline", () => {
  // Before the engine loads, a mesh-file part is one piece, the plan hull of its file's points, which fills its holes:
  // a place to look, as main's feature boxes were, never a hard clash or a body to lay a barrier on.
  const hole = rect(3500, 2500, 4500, 3500);
  const plate: Plate = { outline: rect(0, 0, 8000, 6000), holes: [hole], zb: 2760, th: 240 };
  /** The same plate from another class: a generic model kept as a mesh file, not a slab. */
  const memberFile = (): string => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.storey("Level 2", 3000);
    t.product("Level 1", "IFCMEMBER", "Panel", [0, 0, 0], t.body([brep(t, plateFaces(plate.outline, plate.holes ?? [], plate.zb, plate.th))], "Body", "Brep"), ".PLATE.", { tag: "MB-1" });
    return t.text();
  };
  // A 50 mm riser through the middle of the hole.
  const riser: Command = { type: "route_run", idPrefix: "r", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm: 1500, system: { id: "dcw", kind: "domestic_cold_water", name: "Cold" }, points: [{ x: 3000, y: 3000, elevationMm: 1500 }, { x: 4000, y: 3000, elevationMm: 1500 }, { x: 4000, y: 3000, elevationMm: 4500 }] } as unknown as Command;
  const CLASHES = ["clash-hard", "clash-soft", "clash-outline"];
  const rules = (found: readonly Finding[]) => found.filter((f) => CLASHES.includes(f.rule)).map((f) => `${f.rule} ${f.severity}`).sort();
  const cases = [["a generic mesh part", memberFile], ["a slab part", () => file([plate])]] as const;

  it.each(cases)("%s: a pipe through its hole is an outline warning, not a hard clash", (_, source) => {
    setPartMeshProvider(null);
    const model = landed(source(), [riser]);
    const found = withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: CLASHES });
    });
    expect(rules(found)).toContain("clash-outline warning");
    expect(rules(found).filter((r) => r.startsWith("clash-hard"))).toEqual([]);
    expect(found.filter((f) => f.rule === "clash-outline").every((f) => /^Measured on an outline box \(the mesh file's plan hull\)/.test(f.message))).toBe(true);
  });

  it.each(cases)("%s: when the engine arrives, the same check reads the engine's pieces, with no outline warning left", async (_, source) => {
    const loaded = new MeshCache(await nodeManifoldEngine());
    setPartMeshProvider(null);
    const model = landed(source(), [riser]);
    const engine = new LintEngine();
    const before = withPackSet(packs, () => {
      engine.build(model, []);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: CLASHES });
    });
    expect(rules(before)).toContain("clash-outline warning");
    setPartMeshProvider(loaded);
    const found = withPackSet(packs, () => engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: CLASHES }));
    expect(rules(found).filter((r) => r.startsWith("clash-outline"))).toEqual([]);
    expect(found.some((f) => /outline box/.test(f.message))).toBe(false);
  });

  it.each(cases)("%s: an air or water barrier piece on it is not laid on the filled outline", async (_, source) => {
    const piece = (id: string) => ({ id: "AB-1", name: "", elementId: id, bodies: [], controls: [] });
    setPartMeshProvider(null);
    const model = landed(source());
    const [part] = slabParts(model);
    const off = withModelInForce(model.modelId, () => withPackSet(packs, () => pieceShape(model.elements, piece(part!.id))));
    expect(off.problem).toBe("its body is only known as an outline box here, which is bigger than it is");
    // Once the engine has loaded, the part's own pieces are read.
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const on = withModelInForce(model.modelId, () => withPackSet(packs, () => pieceShape(model.elements, piece(part!.id))));
    expect(on.problem).not.toBe("its body is only known as an outline box here, which is bigger than it is");
  });
});
