/**
 * @jest-environment node
 *
 * A fitting's make and settings come back from our own export (#258). The export wrote neither, so on import a bend,
 * a transition, a tee or a tap took its system's default make, and an inline item its make's default settings: one
 * drip leg's longer nipple (101.6 mm) in `fuel-gas-hybrid-pressure` came back at 76.2 mm.
 *
 * Now the file carries both in `MutinyBIM_Fitting`, each number as the measure it is, and the import reads them back
 * for every fitting that lands. A make the add-ons in force don't have, or one that doesn't fit, is left out as before.
 */
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, landImport, planIfcImport, validateModel, withUpgradePolicy, type BimElement, type ModelState, type RunFitting } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import waterRecirc from "../../bim-script/examples/domestic-water-recirc-pressure-loss";
import fuelGas from "../../bim-script/examples/fuel-gas-hybrid-pressure";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const PROJECT = { id: "5e1f0c2a-7b44-4d0e-9a63-2c8b1d7e4f10", name: "Synthetic examples" };
const TIME_STAMP = "2026-12-02T00:00:00";
const READ = { sourceId: "rt", label: "Round trip", disciplines: ["plumbing", "mechanical", "electrical", "civil"] };
const PLAN = { referenceId: "ref", sourceKey: "rt" };

const empty = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function build(def: ScriptDefinition): Promise<ModelState> {
  const m = new Log({ modelId: "examples", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:import-fitting-params" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return m.head;
}

const fittings = (model: ModelState): RunFitting[] => Object.values(model.elements).filter((e): e is RunFitting => e.kind === "run_fitting" && e.family !== undefined);

// The Showcase is a large, immutable fixture. Share the source and export, but read a fresh plan for each case.
const write = (model: ModelState) => exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
let showcaseFile: { model: ModelState; out: ReturnType<typeof write> } | undefined;
function showcaseFixture() {
  if (!showcaseFile) {
    const model = createShowcaseDemoModel("fitting-params");
    showcaseFile = { model, out: write(model) };
  }
  return showcaseFile;
}

function roundTrip(model: ModelState) {
  const out = model === showcaseFile?.model ? showcaseFile.out : write(model);
  const plan = importIfc(out.text, { model: empty(), ...PLAN, ...READ });
  const byId = new Map(plan.records.map((r) => [r.id as string, r]));
  const twin = (id: string): BimElement | undefined => byId.get(plan.converted.get(out.report.globalIds[id] ?? "") ?? "");
  return { out, plan, twin };
}

const MODELS: ReadonlyArray<readonly [string, () => Promise<ModelState> | ModelState]> = [
  ["the showcase", () => showcaseFixture().model],
  ["domestic-water-recirc-pressure-loss", () => build(waterRecirc)],
  ["fuel-gas-hybrid-pressure", () => build(fuelGas)],
];

describe("importIfc: a fitting's make and settings come back (#258)", () => {
  it.each(["conduit", "duct"] as const)("keeps the short 75° leg and both bend centres of a %s offset", (domain) => {
    const m = new Log(empty());
    m.ok({ type: "create_level", levelId: "lvl", name: "Level", elevationMm: 3000 });
    m.ok({
      type: "route_run", idPrefix: "offset", levelId: "lvl", domain, elevationMm: 200, riseStyle: "vertices",
      size: domain === "conduit" ? { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" } : { shape: "round", diameter: 203.2 },
      system: { id: "service", kind: domain === "conduit" ? "power" : "supply_air" },
      points: [
        { x: 0, y: 0, elevationMm: 200 }, { x: 0, y: 0, elevationMm: 650 },
        { x: 63.5, y: 0, elevationMm: 886.985 }, { x: 63.5, y: 0, elevationMm: 1750 },
      ],
    });
    const { plan, twin } = roundTrip(m.head);
    const landed = withUpgradePolicy(() => true, () => landImport(empty(), plan.records));
    expect(landed.dropped).toEqual([]);
    expect(validateModel(landed.model)).toEqual([]);
    for (const item of Object.values(m.head.elements)) {
      if (item.kind === "run_segment") expect(twin(item.id)).toMatchObject({ kind: "run_segment", start: item.start, end: item.end });
      if (item.kind === "run_fitting") expect(twin(item.id)).toMatchObject({ kind: "run_fitting", position: item.position, angleDeg: 15 });
    }
  });

  it("brings conduit bends back at the intersection of their axes and recovers the end cap", () => {
    const m = new Log(empty());
    m.ok({ type: "create_level", levelId: "lvl", name: "Level", elevationMm: 3000 });
    const size = { shape: "conduit", tradeSizeMm: 25.4, conduitType: "fmc" } as const;
    m.ok({
      type: "route_run", idPrefix: "whip", levelId: "lvl", domain: "conduit", size, elevationMm: 2100, capEnd: true,
      system: { id: "sys-pw", kind: "power", name: "Power" },
      points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000 }, { x: 4000, y: 2000 }],
    });
    const { twin, out } = roundTrip(m.head);
    expect(fittings(m.head)).toHaveLength(3);
    for (const f of fittings(m.head)) expect(twin(f.id)).toMatchObject({ kind: "run_fitting", family: f.family, position: f.position });
    for (const s of Object.values(m.head.elements)) if (s.kind === "run_segment") {
      expect(twin(s.id)).toMatchObject({ kind: "run_segment", size, start: s.start, end: s.end });
    }
    // No guessing a product from an outside diameter or accepting a type whose envelope disagrees with the body.
    for (const type of ["unknown", "emt"]) {
      const changed = out.text.replaceAll("IFCLABEL('fmc')", "IFCLABEL('" + type + "')");
      expect(changed).not.toBe(out.text);
      const plan = importIfc(changed, { model: empty(), ...PLAN, ...READ });
      expect(plan.records.filter((r) => r.kind === "run_segment" || r.kind === "run_fitting")).toHaveLength(0);
    }
  });

  it.each(MODELS)("%s: every fitting that comes back has the make and settings it had", async (_name, make) => {
    const model = await make();
    const all = fittings(model);
    const { twin } = roundTrip(model);
    const back = all.flatMap((f) => {
      const got = twin(f.id);
      return got?.kind === "run_fitting" ? [{ f, got }] : [];
    });
    // Every fitting that lands (one that stays linked does so for reasons of its own, as before) has what it had.
    expect(back.length).toBeGreaterThan(all.length / 2);
    const bends = all.filter((f) => f.domain === "conduit");
    expect(back.filter(({ f }) => f.domain === "conduit")).toHaveLength(bends.length);
    for (const { f, got } of back) expect({ id: f.id, family: got.family, params: got.params }).toEqual({ id: f.id, family: f.family, params: f.params });
  });

  it("brings a 45° wye back as a 45° wye, entering its run the same way (#1116)", () => {
    const { model } = showcaseFixture();
    // P-001 has both entries on one trunk. P-151 has two wyes and no square entry.
    const wye = model.elements["p001-dwv-wye-f1"];
    if (wye?.kind !== "run_fitting" || wye.family !== "dwv.wye" || wye.host?.angleDeg !== 45) throw new Error("P-001 needs a 45° wye");
    const { twin } = roundTrip(model);
    const got = twin(wye.id);
    if (got?.kind !== "run_fitting") throw new Error("the wye did not come back as a fitting");
    expect(got.family).toBe("dwv.wye");
    expect(got.host?.angleDeg).toBe(45);
    expect(got.host?.downstreamSign).toBe(wye.host?.downstreamSign);
    expect(got.host?.side).toBe(wye.host?.side);
    // The branch opening faces the way it did: back upstream at 45°, not square to the run.
    const was = wye.ports[0]!.direction;
    const now = got.ports[0]!.direction;
    expect(now.x).toBeCloseTo(was.x, 3);
    expect(now.y).toBeCloseTo(was.y, 3);
    expect(Math.abs(now.x)).toBeCloseTo(Math.SQRT1_2, 2);
    // A square branch on the same run stays square.
    const square = model.elements["p001-dwv-branch-f2"];
    if (square?.kind !== "run_fitting" || !square.host) throw new Error("P-001 needs a square branch");
    expect(square.host.segmentId).toBe(wye.host.segmentId);
    expect(square.host.angleDeg).toBeUndefined();
    const squareBack = twin(square.id);
    if (squareBack?.kind !== "run_fitting" || !squareBack.host) throw new Error("the square branch did not come back hosted");
    expect(squareBack.host.angleDeg).toBeUndefined();
    expect(squareBack.family).toBe(square.family);
    // Both entries added for P-151 must retain their angle and direction too.
    const angled = fittings(model).filter(f => f.host?.segmentId === "p151-main-s1" && f.family === "dwv.wye");
    expect(angled).toHaveLength(2);
    for (const f of angled) {
      expect(twin(f.id)).toMatchObject({ kind: "run_fitting", family: f.family, host: { angleDeg: 45, downstreamSign: f.host?.downstreamSign, side: f.host?.side } });
    }
  });

  it("brings the drip leg's longer nipple back at 101.6 mm, and the regulator's outlet pressure as it was", async () => {
    const model = await build(fuelGas);
    const { twin } = roundTrip(model);
    const dripLegs = fittings(model).filter((f) => f.params?.nipple_mm !== undefined);
    expect(dripLegs.map((f) => f.params?.nipple_mm)).toContain(101.6);
    for (const f of dripLegs) expect((twin(f.id) as RunFitting | undefined)?.params?.nipple_mm).toBe(f.params?.nipple_mm);
    const regulators = fittings(model).filter((f) => f.params?.outlet_in_wc !== undefined);
    expect(regulators.length).toBeGreaterThan(0);
    for (const f of regulators) expect((twin(f.id) as RunFitting | undefined)?.params).toEqual(f.params);
  });

  it("writes each setting as the measure it is, with its key beside it", async () => {
    const gas = exportIfc({ model: await build(fuelGas), project: PROJECT, timeStamp: TIME_STAMP }).text;
    // A length in the project's length unit, a pressure in its pressure unit (pascals).
    expect(gas).toMatch(/IFCPROPERTYSINGLEVALUE\('Drip leg nipple length',\$,IFCLENGTHMEASURE\(101\.6\),\$\)/);
    expect(gas).toMatch(/IFCPROPERTYSINGLEVALUE\('Outlet pressure \(in\. w\.c\.; 2 psi = 55\.4\)',\$,IFCPRESSUREMEASURE\([0-9.E+-]+\),\$\)/);
    expect(gas).toMatch(/IFCPROPERTYSINGLEVALUE\('Drip leg nipple length',\$,IFCLABEL\('nipple_mm;number;mm;MutinyBIM_Fitting;Drip leg nipple length'\),\$\)/);
    expect(gas).toMatch(/IFCPROPERTYSET\('[^']+',\$,'MutinyBIM_Fitting',/);
    const showcase = showcaseFixture().out.text;
    // A ratio as a ratio, an angle in the project's angle unit, a choice as its word.
    expect(showcase).toMatch(/IFCPROPERTYSINGLEVALUE\('Centreline radius \/ width \(r\/W\)',\$,IFCRATIOMEASURE\(1\.\),\$\)/);
    expect(showcase).toMatch(/IFCPROPERTYSINGLEVALUE\('Wall angle \(each side\)',\$,IFCPLANEANGLEMEASURE\([0-9.E+-]+\),\$\)/);
    expect(showcase).toMatch(/IFCPROPERTYSINGLEVALUE\('Joint',\$,IFCLABEL\('sweat'\),\$\)/);
  });

  describe("a make the file names that can't be used leaves the fitting as it was read before", () => {
    async function planWith(change: (make: { family: string; values: readonly unknown[] }) => { family: string; values: readonly unknown[] }) {
      const { model, out } = showcaseFixture();
      const read = readIfcSource(out.text, READ);
      const source = { ...read, products: read.products.map((p) => (p.fittingMake ? { ...p, fittingMake: change(p.fittingMake) as typeof p.fittingMake } : p)) };
      const plan = planIfcImport(source, { model: empty(), ...PLAN });
      const byId = new Map(plan.records.map((r) => [r.id as string, r]));
      const elbows = fittings(model).filter((f) => f.fittingType === "elbow" && f.domain === "pipe");
      return elbows.map((f) => byId.get(plan.converted.get(out.report.globalIds[f.id] ?? "") ?? "") as RunFitting | undefined);
    }
    const elbowsWas = () => fittings(showcaseFixture().model).filter((f) => f.fittingType === "elbow" && f.domain === "pipe");

    it("when no add-on in force makes it", async () => {
      const back = await planWith((m) => ({ ...m, family: "pipe.nobody.elbow" }));
      expect(back.length).toBeGreaterThan(0);
      for (const f of back) expect({ kind: f?.kind, family: f?.family, params: f?.params }).toEqual({ kind: "run_fitting", family: undefined, params: undefined });
    });

    it("when the make doesn't fit the fitting (a duct elbow on a pipe)", async () => {
      const back = await planWith((m) => ({ ...m, family: "duct.elbow.radius" }));
      for (const f of back) expect({ kind: f?.kind, family: f?.family }).toEqual({ kind: "run_fitting", family: undefined });
    });

    it("and a setting in a unit of another kind is left out: the make's own applies", async () => {
      // Every number says 2.5 kilograms: none is taken, so each elbow keeps its make's own radius. Its joint, a word, comes back as the file says.
      const back = await planWith((m) => ({ ...m, values: m.values.map((v) => (typeof (v as { value: unknown }).value === "number" ? { ...(v as object), value: 2.5, unit: "kg" } : v)) }));
      const was = elbowsWas();
      expect(back).toHaveLength(was.length);
      back.forEach((f, i) => expect({ family: f?.family, r_over_d: f?.params?.r_over_d, joint: f?.params?.joint }).toEqual({ family: was[i]?.family, r_over_d: was[i]?.params?.r_over_d, joint: was[i]?.params?.joint }));
    });
  });
});
