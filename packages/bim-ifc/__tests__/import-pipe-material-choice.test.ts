/**
 * @jest-environment node
 *
 * A pipe whose material the file names by a word this model doesn't know ("Plastic"), or names none for, is never
 * given a material by guess. The import report offers every catalog product that lists a size the pipe is drawn at
 * (its real outside diameter, within 1 mm), and the pipe converts only as the product the person chose for that word.
 * A choice that doesn't fit a pipe, two choices for one word, or a stale choice keep it linked with a true reason.
 * The run says what was chosen in place of the file's word, and an IFC export → import → export keeps the product.
 */
import { landImport, type ImportDecision, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { hostModel } from "./i9-fixtures";
import { linkedReasons, material, READ, segment, start } from "./revit-mep-fixtures";

/** 1½ in schedule 40 outside diameter (PVC, ABS, steel all share it). */
const OD_1_5 = 48.26;
/** ½ in copper tube size outside diameter (copper, PEX, CPVC). */
const OD_CTS_HALF = 15.875;
const SANITARY = { "System Classification": "Sanitary", "System Name": "Sanitary 1" };

type Plan = ReturnType<typeof importIfc>;
const runs = (p: Plan) => p.records.filter((r): r is RunSegment => r.kind === "run_segment");
const offered = (p: Plan, word: string | null) => (p.report.pipeMaterialReview?.groups ?? []).filter((g) => g.material === word);
const groupFor = (p: Plan, word: string | null, product: string) => {
  const g = offered(p, word).find((row) => row.product === product);
  if (!g) throw new Error(`${product} is not offered for ${word}`);
  return g;
};

/** Pipes in one file: each [y, outside diameter, Revit material word (null: none), size label?]. */
function file(pipes: readonly (readonly [number, number, string | null, string?])[]): string {
  const t = start();
  for (const [y, od, word, size] of pipes) {
    const a = segment(t, "IFCPIPESEGMENT", `Pipe ${y}`, [0, y, 3000], [3000, y, 3000], { r: od / 2 });
    t.pset("Mechanical", [a.id], { ...SANITARY, ...(word === null ? {} : { Material: word }) });
    if (size) t.pset("Dimensions", [a.id], { Size: size });
  }
  return t.text();
}
const run = (text: string, chosenPipeMaterialGroups?: string[]) =>
  importIfc(text, { model: hostModel(), ...READ, ...(chosenPipeMaterialGroups ? { chosenPipeMaterialGroups } : {}) });

describe("pipes of a material this model doesn't know", () => {
  const text = file([[0, OD_1_5, "Plastic"], [1000, OD_1_5, "PLASTIC "], [2000, OD_CTS_HALF, "Plastic"]]);

  it("stay linked until a product is chosen, and the report offers only products listing the drawn size", () => {
    const p = run(text);
    expect(runs(p)).toEqual([]);
    expect(linkedReasons(p).sort()).toEqual([
      'no material or product in this model matches its material "PLASTIC"',
      ...Array<string>(2).fill('no material or product in this model matches its material "Plastic"'),
    ]);
    const products = offered(p, "Plastic").map((g) => g.product);
    expect(products).toEqual(expect.arrayContaining(["PVC DWV, schedule 40", "ABS DWV, schedule 40", "CPVC, SDR 11", "PEX tubing, SDR 9"]));
    // Case and spacing of the word don't split a group; every pipe of the word counts once.
    expect(offered(p, "PLASTIC")).toEqual([]);
    for (const g of offered(p, "Plastic")) expect(g).toMatchObject({ ofMaterial: 3, chosen: false, planned: 0 });
    expect(groupFor(p, "Plastic", "PVC DWV, schedule 40").count).toBe(2);
    expect(groupFor(p, "Plastic", "CPVC, SDR 11").count).toBe(1);
    // Copper is offered for the ½ in pipe by its width; the person still picks.
    expect(groupFor(p, "Plastic", "Copper tube, type L").count).toBe(1);
  });

  it("convert as the chosen product at its exact listed size, say so on the run, and only those it fits", () => {
    const first = run(text);
    const pvc = groupFor(first, "Plastic", "PVC DWV, schedule 40");
    const p = run(text, [pvc.id]);
    expect(runs(p).map((r) => r.size)).toEqual([
      { shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" },
      { shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" },
    ]);
    const choice: ImportDecision = { kind: "pipe_material", fileMaterial: "Plastic", productId: pvc.productId, product: "PVC DWV, schedule 40" };
    expect(runs(p)[0]?.provenance?.importChoices).toEqual([choice]);
    expect(runs(p)[1]?.provenance?.importChoices).toEqual([{ ...choice, fileMaterial: "PLASTIC" }]);
    expect(linkedReasons(p)).toEqual(["it isn't drawn at a listed size of PVC DWV, schedule 40 chosen for its material"]);
    expect(p.report.pipeMaterialReview?.groups).toContainEqual({ ...pvc, chosen: true, planned: 2 });
  });

  it("a stale, unknown or foreign choice changes nothing; two for one word keep its pipes linked", () => {
    const first = run(text);
    const pvc = groupFor(first, "Plastic", "PVC DWV, schedule 40");
    const abs = groupFor(first, "Plastic", "ABS DWV, schedule 40");
    for (const ids of [[pvc.id + "x"], ["Plastic"], ["[]"], [JSON.stringify(["pipe_material", "plastic", "plumbing_gas.nothing"])], [JSON.stringify(["pipe_size", "plastic", pvc.productId])]]) {
      expect(runs(run(text, ids))).toEqual([]);
    }
    const both = run(text, [pvc.id, abs.id]);
    expect(runs(both)).toEqual([]);
    expect(linkedReasons(both)).toEqual(Array(3).fill("two products were chosen for its material"));
    expect(both.report.notes).toContainEqual(expect.stringMatching(/^Two products were chosen for the same pipe material once; those pipes stay linked/));
    // The same id twice is one choice.
    expect(runs(run(text, [pvc.id, pvc.id]))).toHaveLength(2);
  });

  it("a choice for one word never touches pipes of another word, a known material, or contradictory labels", () => {
    const t = start();
    const plastic = segment(t, "IFCPIPESEGMENT", "Plastic", [0, 0, 3000], [3000, 0, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [plastic.id], { ...SANITARY, Material: "Plastic" });
    const other = segment(t, "IFCPIPESEGMENT", "Resin", [0, 1000, 3000], [3000, 1000, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [other.id], { ...SANITARY, Material: "Resin" });
    const known = segment(t, "IFCPIPESEGMENT", "ABS", [0, 2000, 3000], [3000, 2000, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [known.id], { ...SANITARY, Material: "ABS" });
    const torn = segment(t, "IFCPIPESEGMENT", "Torn", [0, 3000, 3000], [3000, 3000, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [torn.id], { ...SANITARY, Material: "Plastic" });
    t.pset("PSet_Revit_Type_Mechanical", [torn.id], { Material: "PVC" });
    const exact = segment(t, "IFCPIPESEGMENT", "Pack material", [0, 4000, 3000], [3000, 4000, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [exact.id], SANITARY);
    t.pset("MutinyBIM_Run", [exact.id], { materialId: "storm.reinforced_concrete" });
    const body = t.text();
    const first = run(body);
    const pvc = groupFor(first, "Plastic", "PVC DWV, schedule 40");
    expect(offered(first, "Resin").length).toBeGreaterThan(0);
    // Neither the contradiction nor the exact id of a material an add-on here lacks is offered.
    expect(first.report.pipeMaterialReview?.groups.every((g) => g.material === "Plastic" || g.material === "Resin")).toBe(true);
    for (const g of offered(first, "Plastic")) expect(g.ofMaterial).toBe(1);
    const p = run(body, [pvc.id]);
    expect(runs(p).map((r) => [r.provenance?.ifcGlobalId === undefined, r.size.shape === "pipe" ? r.size.material : null, r.provenance?.importChoices?.length ?? 0])).toEqual([
      [false, "pvc", 1],
      [false, "abs", 0],
    ]);
    expect(linkedReasons(p).sort()).toEqual([
      "its material labels disagree",
      'no material or product in this model matches its material "Resin"',
      'no material or product in this model matches its material "storm.reinforced_concrete"',
    ]);
  });

  it("a pipe that names no material is offered and chosen the same way, as its own group", () => {
    const body = file([[0, OD_1_5, null]]);
    const first = run(body);
    expect(linkedReasons(first)).toEqual(["the file doesn't say what material it is made of"]);
    const abs = groupFor(first, null, "ABS DWV, schedule 40");
    const p = run(body, [abs.id]);
    expect(runs(p).map((r) => r.size)).toEqual([{ shape: "pipe", nominalMm: 38.1, material: "abs", spec: "dwv_sch40" }]);
    expect(runs(p)[0]?.provenance?.importChoices).toEqual([expect.objectContaining({ kind: "pipe_material", fileMaterial: null })]);
  });

  it("offers nothing for a width no product lists, or a pipe drawn at its label's nominal size", () => {
    // 44.5 mm across: no listed outside diameter is within 1 mm. 1½ in drawn at 38.1 mm: the nominal size, not a body.
    const body = file([[0, 44.5, "Plastic"], [1000, 38.1, "Plastic", '1 1/2"ø']]);
    const p = run(body);
    expect(p.report.pipeMaterialReview).toBeUndefined();
    expect(linkedReasons(p)).toEqual(Array(2).fill('no material or product in this model matches its material "Plastic"'));
  });

  it("a size label must agree with the chosen product: 1½ in drawn at its outside diameter converts, at the label's size", () => {
    const body = file([[0, OD_1_5, "Plastic", '1 1/2"ø'], [1000, OD_1_5, "Plastic", '2"ø']]);
    const first = run(body);
    const pvc = groupFor(first, "Plastic", "PVC DWV, schedule 40");
    expect(pvc.count).toBe(1);
    const p = run(body, [pvc.id]);
    expect(runs(p).map((r) => r.size)).toEqual([{ shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" }]);
    expect(linkedReasons(p)).toEqual(["it isn't drawn at a listed size of PVC DWV, schedule 40 chosen for its material"]);
  });

  it("a word of 120 letters is offered; one of 121, too long to key a choice, is only reported", () => {
    const at = run(file([[0, OD_1_5, "P".repeat(120)]]));
    expect(offered(at, "P".repeat(120)).length).toBeGreaterThan(0);
    const over = run(file([[0, OD_1_5, "P".repeat(121)]]));
    expect(over.report.pipeMaterialReview).toBeUndefined();
    expect(runs(over)).toEqual([]);
  });

  it("a word of no letters is its own group, never one with the pipes that name no material", () => {
    const p = run(file([[0, OD_1_5, "--"], [1000, OD_1_5, null]]));
    const dashes = groupFor(p, "--", "PVC DWV, schedule 40");
    expect(groupFor(p, null, "PVC DWV, schedule 40").ofMaterial).toBe(1);
    expect(dashes.ofMaterial).toBe(1);
    const chosen = run(file([[0, OD_1_5, "--"], [1000, OD_1_5, null]]), [dashes.id]);
    expect(runs(chosen).map((r) => r.provenance?.importChoices?.[0])).toEqual([expect.objectContaining({ fileMaterial: "--" })]);
  });

  it("offers a product only within 1 mm of its listed outside diameter", () => {
    const p = run(file([[0, OD_1_5 - 0.99, "Plastic"], [1000, OD_1_5 + 1, "Plastic"]]));
    const pvc = groupFor(p, "Plastic", "PVC DWV, schedule 40");
    expect(pvc.count).toBe(1);
    expect(pvc.examples).toHaveLength(1);
  });

  it("reads the word the same from an associated IFC material or the type's Revit set", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Associated", [0, 0, 3000], [3000, 0, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [a.id], SANITARY);
    material(t, "Plastic", [a.id]);
    const b = segment(t, "IFCPIPESEGMENT", "Typed", [0, 1000, 3000], [3000, 1000, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [b.id], SANITARY);
    t.pset("PSet_Revit_Type_Mechanical", [b.id], { Material: "Plastic" });
    const body = t.text();
    const pvc = groupFor(run(body), "Plastic", "PVC DWV, schedule 40");
    expect(pvc).toMatchObject({ count: 2, ofMaterial: 2 });
    expect(runs(run(body, [pvc.id])).map((r) => r.size)).toEqual(Array(2).fill({ shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" }));
  });

  it("shows at most 32 products, chosen first, and counts every one", () => {
    const words = ["Plastic", "Resin", "Polymer", "Composite", "Synthetic", "Thermoplastic"];
    const body = file(words.map((w, i) => [i * 1000, OD_1_5, w] as const));
    const first = run(body);
    const review = first.report.pipeMaterialReview;
    expect(review?.total).toBeGreaterThan(32);
    expect(review?.groups).toHaveLength(32);
    const last = review?.groups[31];
    if (!last) throw new Error("no last group");
    expect(run(body, [last.id]).report.pipeMaterialReview?.groups[0]).toMatchObject({ id: last.id, chosen: true, planned: 1 });
  });

  it("a size review and a material choice in one proposal each say what they decided", () => {
    const t = start();
    const copper = segment(t, "IFCPIPESEGMENT", "Copper", [0, 0, 3000], [3000, 0, 3000], { r: 12.7 / 2 });
    t.pset("Dimensions", [copper.id], { Size: "15 mmø" });
    t.pset("Mechanical", [copper.id], { "System Classification": "Domestic Cold Water", "System Name": "DCW 1" });
    material(t, "Copper", [copper.id]);
    const plastic = segment(t, "IFCPIPESEGMENT", "Plastic", [0, 1000, 3000], [3000, 1000, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [plastic.id], { ...SANITARY, Material: "Plastic" });
    const body = t.text();
    const first = run(body);
    const size = first.report.pipeSizeReview?.groups[0];
    const pvc = groupFor(first, "Plastic", "PVC DWV, schedule 40");
    if (!size) throw new Error("no size group");
    const p = importIfc(body, { model: hostModel(), ...READ, reviewedPipeSizeGroups: [size.id], chosenPipeMaterialGroups: [pvc.id] });
    expect(runs(p).map((r) => r.provenance?.importChoices?.map((c) => c.kind))).toEqual([["pipe_size"], ["pipe_material"]]);
    expect(runs(p)[0]?.provenance?.importChoices?.[0]).toMatchObject({ kind: "pipe_size", product: "Copper tube, type L", nominalMm: 12.7, drawnMm: 12.7 });
  });
});

describe("export → import → export keeps the chosen product", () => {
  it("reads back as the chosen material and size with no choice to make, and writes the same run again", () => {
    // Sloped 100 mm in 3 m, as a drain must be to land.
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Drain", [0, 0, 3100], [3000, 0, 3000], { r: OD_1_5 / 2 });
    t.pset("Mechanical", [a.id], { ...SANITARY, Material: "Plastic" });
    const text = t.text();
    const pvc = groupFor(run(text), "Plastic", "PVC DWV, schedule 40");
    const result = landImport(hostModel(), run(text, [pvc.id]).records);
    expect(result.dropped).toEqual([]);
    const landed = result.model;
    expect(Object.values(landed.elements).filter((e) => e.kind === "run_segment").map((e) => (e as RunSegment).provenance?.importChoices?.[0]?.kind)).toEqual(["pipe_material"]);
    const write = (model: typeof landed) => exportIfc({ model, project: { id: "p", name: "Round trip" }, timeStamp: "2026-12-20T00:00:00" }).text;
    const once = write(landed);
    const back = importIfc(once, { model: hostModel(), referenceId: "ref2", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["plumbing"] });
    expect(back.report.pipeMaterialReview).toBeUndefined();
    expect(runs(back).map((r) => r.size)).toEqual([{ shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" }]);
    // Read in by the file's own words this time: nothing was chosen.
    expect(runs(back)[0]?.provenance?.importChoices).toBeUndefined();
    const twice = write(landImport(hostModel(), back.records).model);
    const runSet = (ifc: string) => readIfcSource(ifc, { sourceId: "x", label: "x", disciplines: ["plumbing"] }).products
      .filter((p) => p.entity === "IfcPipeSegment").map((p) => p.properties.MutinyBIM_Run);
    expect(runSet(twice)).toEqual(runSet(once));
    expect(runSet(once)[0]).toMatchObject({ material: "pvc", spec: "dwv_sch40" });
  });
});
