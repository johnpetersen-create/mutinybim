/**
 * @jest-environment node
 *
 * The schematic pro forma (`cost.proForma` in the script kit) over a
 * two-building, two-phase massing: a garage with residential floors over it
 * (phase 1, units and stalls modelled) and a smaller liner (phase 2, units and
 * stalls only in the assumptions). Expected figures are worked by hand below
 * from the drawn areas (100 ft × 100 ft = 10,000 SF a floor), not from the code.
 */
import { asElementId, DEFAULT_SETTINGS, designMetrics, designMetricsCost, executeCommand, isFloorAreaSlab, MEASURE_RULE_POINT, measuredValue, quantityDeltasBetween, slabClassMeasureRule, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ProFormaInputError, schematicProForma, type ProFormaInput, type ProFormaReport } from "../src";

const FT = 304.8;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0 * FT, y: y0 * FT },
  { x: x1 * FT, y: y0 * FT },
  { x: x1 * FT, y: y1 * FT },
  { x: x0 * FT, y: y1 * FT },
];

function massing(): ModelState {
  let m: ModelState = { modelId: "pro-forma-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (c: Record<string, unknown>) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
  run({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7200 });
  run({ type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-new" });
  run({ type: "create_phase", phaseId: "ph-2", name: "Phase 2", after: "ph-1" });
  const floor = (id: string, level: string, outline: ReturnType<typeof rect>, values: Record<string, unknown>) =>
    run({ type: "create_element", elementId: id, kind: "slab", levelId: level, placement: { kind: "area", outline }, size: { thicknessMm: 250 }, values });
  // Building 1, phase 1: a 10,000 SF garage deck holding 30 stalls under two 10,000 SF residential floors.
  floor("b1-garage", "L1", rect(0, 0, 100, 100), { "struct.occupancy": "parking_garage", "development.parking_stalls": 30, "development.building": "Building 1" });
  floor("b1-res-2", "L2", rect(0, 0, 100, 100), { "struct.occupancy": "residential", "development.building": "Building 1" });
  floor("b1-res-3", "L3", rect(0, 0, 100, 100), { "struct.occupancy": "residential", "development.building": "Building 1" });
  // Its roof: a use the pro forma has no assumptions for. And a floor nobody tagged.
  floor("b1-roof", "L3", rect(0, 0, 100, 100), { "struct.occupancy": "struct.roof_ordinary" });
  floor("b1-untagged", "L1", rect(120, 0, 130, 10), {});
  // Four modelled units on Level 2: three 1BR, one 2BR.
  run({
    type: "add_architecture", levelId: "L2", walls: [], openings: [], casework: [],
    rooms: [0, 1, 2, 3].map((i) => ({ roomId: `unit-${i}`, number: `20${i}`, name: "Unit", outline: rect(i * 25, 0, i * 25 + 25, 30) })),
  });
  run({ type: "set_element_values", elementIds: ["unit-0", "unit-1", "unit-2"], values: { "development.unit_type": "1BR", "development.building": "Building 1" } });
  run({ type: "set_element_values", elementIds: ["unit-3"], values: { "development.unit_type": "2BR", "development.building": "Building 1" } });
  // Building 2, phase 2: a 5,000 SF garage deck and one 5,000 SF liner floor; its units and stalls aren't modelled.
  floor("b2-garage", "L1", rect(200, 0, 250, 100), { "struct.occupancy": "parking_garage", "development.building": "Building 2" });
  floor("b2-res-2", "L2", rect(200, 0, 250, 100), { "struct.occupancy": "residential", "development.building": "Building 2" });
  run({ type: "set_element_phases", ids: ["b1-garage", "b1-res-2", "b1-res-3", "b1-roof", "b1-untagged", "unit-0", "unit-1", "unit-2", "unit-3"], phaseCreated: "ph-1" });
  run({ type: "set_element_phases", ids: ["b2-garage", "b2-res-2"], phaseCreated: "ph-2" });
  return m;
}

const INPUT: ProFormaInput = {
  currency: "USD",
  columns: "phase",
  capRate: 0.05,
  vacancy: 0.02,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  land: usd(2_000_000),
  targetProfit: { share: 0.15, of: "cost" },
  uses: {
    residential: {
      label: "Residential",
      hardCost: { amount: usd(250), per: "ft2" },
      rent: { amount: usd(2_000), per: "unit", period: "month" },
      vacancy: 0.05,
      // Phase 1 disagrees with the four modelled units; phase 2 has none modelled.
      units: { "ph-1": 5, "ph-2": 8 },
    },
    parking_garage: {
      label: "Parking",
      hardCost: { amount: usd(30_000), per: "stall" },
      rent: { amount: usd(100), per: "stall", period: "month" },
      stalls: { "ph-2": 15 },
    },
  },
};

const minor = (r: { minor: number }) => r.minor;

describe("schematic pro forma: model areas, units and stalls to development cost, NOI and value per phase", () => {
  const model = massing();
  const report = schematicProForma(model, INPUT);
  const [p1, p2] = report.columns;

  it("makes one column per phase in phase order, from floor area the takeoff measures", () => {
    expect(report.columns.map((c) => [c.key, c.label])).toEqual([["ph-1", "Phase 1"], ["ph-2", "Phase 2"]]);
    const sf = (m2: number) => Math.round(m2 / (0.3048 * 0.3048));
    expect(p1!.byUse.map((l) => [l.use, sf(l.gsf.value)])).toEqual([["parking_garage", 10_000], ["residential", 20_000]]);
    expect(p2!.byUse.map((l) => [l.use, sf(l.gsf.value)])).toEqual([["parking_garage", 5_000], ["residential", 5_000]]);
    expect(sf(report.total.gsf.value)).toBe(40_000);
    expect(report.areas.map((a) => [a.column, a.building, a.level?.name, a.use, sf(a.area.value)])).toEqual([
      ["ph-1", "Building 1", "Level 1", "parking_garage", 10_000],
      ["ph-1", "Building 1", "Level 2", "residential", 10_000],
      ["ph-1", "Building 1", "Level 3", "residential", 10_000],
      ["ph-2", "Building 2", "Level 1", "parking_garage", 5_000],
      ["ph-2", "Building 2", "Level 2", "residential", 5_000],
    ]);
  });

  it("separates non-floor prisms from floors even with identical use tags and materials", () => {
    const rule = slabClassMeasureRule({ classId: "fixture.fill", label: "Fill", primary: "volume", countsAsFloorArea: false });
    const pack = definePack({ id: "fixture", name: "Test", version: "1.0.0", kernel: "^1.8.0" }, [contribute(MEASURE_RULE_POINT, [rule])]);
    withPackSet(PackSet.create([pack]), () => {
      const floor = model.elements["b1-res-2"]!;
      if (floor.kind !== "slab" || floor.placement?.kind !== "area") throw new Error("Expected the residential floor");
      const fill: typeof floor = {
        ...floor, id: asElementId("fill"), classId: "fixture.fill", classSource: undefined,
        placement: { ...floor.placement, holes: [rect(10, 10, 20, 20)] },
      };
      const elements = { ...model.elements, fill };
      expect(isFloorAreaSlab(elements, floor)).toBe(true);
      expect(isFloorAreaSlab(elements, fill)).toBe(false);
      expect(measuredValue(elements, fill.id, "qto.area")).toBeCloseTo(9900 * 0.3048 ** 2);
      expect(measuredValue(elements, fill.id, "qto.volume")).toBeCloseTo(9900 * 0.3048 ** 2 * 0.25);
      expect(quantityDeltasBetween(model.elements, elements, [fill.id])).toMatchObject([{ measure: "qto.volume" }]);
      const added = schematicProForma({ ...model, elements }, INPUT);
      expect(added.total).toEqual(report.total);
      expect(added.warnings).toEqual(report.warnings);
    });
  });

  it("counts units and stalls from the model when modelled, else from the inputs, and says which", () => {
    expect([p1!.units, p1!.stalls, p2!.units, p2!.stalls]).toEqual([4, 30, 8, 15]);
    expect(p1!.unitMix).toEqual({ "1BR": 3, "2BR": 1 });
    const src = (q: string, col: string) => report.sources.find((s) => s.quantity === q && s.column === col && s.use !== undefined && (q !== "gsf" || s.use === "residential"))?.source;
    expect([src("units", "ph-1"), src("stalls", "ph-1"), src("units", "ph-2"), src("stalls", "ph-2"), src("gsf", "ph-1")]).toEqual(["model", "model", "input", "input", "model"]);
    expect(report.sources.find((s) => s.quantity === "units" && s.column === "ph-1")?.elementIds).toEqual(["unit-0", "unit-1", "unit-2", "unit-3"]);
    expect(report.sources.filter((s) => s.quantity === "land").map((s) => [s.column, s.source, s.count])).toEqual([["ph-1", "input_allocated", 150_000_000], ["ph-2", "input_allocated", 50_000_000]]);
  });

  it("works phase 1 to the cent", () => {
    // Hard: 20,000 SF × $250 + 30 stalls × $30,000 = $5,900,000. Soft 25% = $1,475,000. Land 30/40 of $2M = $1,500,000.
    expect([p1!.hardCost, p1!.softCost, p1!.land, p1!.totalDevelopmentCost].map(minor)).toEqual([590_000_000, 147_500_000, 150_000_000, 887_500_000]);
    // GPR: 4 × $2,000 × 12 + 30 × $100 × 12 = $132,000. Vacancy 5% of $96,000 + 2% of $36,000 = $5,520.
    // Opex 35% of EGI: $91,200 × 0.35 + $35,280 × 0.35 = $44,268. NOI $82,212. Value ÷ 5% = $1,644,240.
    expect([p1!.grossPotentialRent, p1!.vacancy, p1!.effectiveGrossIncome, p1!.operatingExpenses, p1!.noi, p1!.stabilizedValue].map(minor)).toEqual([
      13_200_000, 552_000, 12_648_000, 4_426_800, 8_221_200, 164_424_000,
    ]);
    expect(p1!.yieldOnCost).toBeCloseTo(82_212 / 8_875_000, 12);
    expect(minor(p1!.profit)).toBe(164_424_000 - 887_500_000);
  });

  it("works phase 2, the total and the residual land value at a 15% profit on cost", () => {
    // Hard $1,250,000 + 15 × $30,000 = $1,700,000; soft $425,000; land $500,000; TDC $2,625,000.
    // GPR 8 × $24,000 + 15 × $1,200 = $210,000; vacancy $9,600 + $360; opex 35% of $200,040 = $70,014; NOI $130,026.
    expect([p2!.hardCost, p2!.totalDevelopmentCost, p2!.grossPotentialRent, p2!.vacancy, p2!.operatingExpenses, p2!.noi, p2!.stabilizedValue].map(minor)).toEqual([
      170_000_000, 262_500_000, 21_000_000, 996_000, 7_001_400, 13_002_600, 260_052_000,
    ]);
    // Residual land: $2,600,520 ÷ 1.15 = $2,261,321.74, less hard and soft $2,125,000.
    expect(minor(p2!.residualLandValue)).toBe(226_132_174 - 212_500_000);
    expect(p2!.margin).toBeCloseTo((2_600_520 - 2_625_000) / 2_625_000, 12);
    const t = report.total;
    expect([t.hardCost, t.softCost, t.land, t.totalDevelopmentCost, t.noi, t.stabilizedValue].map(minor)).toEqual([
      760_000_000, 190_000_000, 200_000_000, 1_150_000_000, 21_223_800, 424_476_000,
    ]);
    expect([t.units, t.stalls]).toEqual([12, 45]);
    expect(report.table.header).toEqual(["Line item", "Phase 1", "Phase 2", "Total"]);
    expect(report.table.rows.find((r) => r[0] === "Net operating income")).toEqual(["Net operating income", "$82,212.00", "$130,026.00", "$212,238.00"]);
    expect(report.table.rows.find((r) => r[0] === "GSF total (SF)")).toEqual(["GSF total (SF)", "30,000", "10,000", "40,000"]);
  });

  it("identifies which counts were dropped when both dwellings and stalls lack uses", () => {
    const edited = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "set_element_values", elementIds: ["b1-untagged"], values: { "development.parking_stalls": -1 },
    }));
    if (!edited.ok) throw new Error(edited.error.message);
    const { warnings } = schematicProForma(edited.model, { ...INPUT, uses: { residential: {} } });
    expect(warnings.filter((w) => w.code === "unassigned_count")).toEqual(expect.arrayContaining([
      expect.objectContaining({ quantity: "units", ids: expect.arrayContaining(["unit-0"]) }),
      expect.objectContaining({ quantity: "stalls", ids: ["b1-garage"] }),
    ]));
    expect(warnings.find((w) => w.code === "negative_count")).toMatchObject({ quantity: "stalls", ids: ["b1-untagged"] });
  });

  it("warns about untagged and unmapped floors and counts in conflict with the model", () => {
    const by = (code: string) => report.warnings.filter((w) => w.code === code);
    expect(by("missing_occupancy").map((w) => w.ids)).toEqual([["b1-untagged"]]);
    expect(by("unmapped_occupancy").map((w) => w.ids)).toEqual([["b1-roof"]]);
    expect(by("count_conflict")).toHaveLength(1);
    expect(by("count_conflict")[0]!.message).toContain("the model counts 4 units, the input says 5");
    expect(by("no_target_profit")).toHaveLength(0);
    // Listing the roof's use under ignore drops that warning only.
    const quiet = schematicProForma(model, { ...INPUT, ignore: ["struct.roof_ordinary"] });
    expect(quiet.warnings.filter((w) => w.code === "unmapped_occupancy")).toHaveLength(0);
    expect(quiet.warnings.filter((w) => w.code === "missing_occupancy")).toHaveLength(1);
  });

  it("names a cost nobody gave, and takes a given 0 as an answer", () => {
    const codes = (r: ProFormaReport) => r.warnings.map((w) => w.code).filter((c) => c.startsWith("no_"));
    expect(codes(report)).toEqual([]);
    const { opex: _opex, vacancy: _vacancy, softCostShare: _soft, ...bare } = INPUT;
    const r = schematicProForma(model, bare);
    expect(codes(r)).toEqual(["no_opex", "no_vacancy", "no_soft_cost"]);
    expect(r.warnings.find((w) => w.code === "no_opex")?.message).toContain("Parking, Residential");
    // Residential gives its own vacancy, so only parking lacks one.
    expect(r.warnings.find((w) => w.code === "no_vacancy")?.message).toContain("for Parking,");
    expect(codes(schematicProForma(model, { ...INPUT, opex: { shareOfIncome: 0 }, vacancy: 0, softCostShare: 0 }))).toEqual([]);
    // No rent and no hard cost: nothing to take opex, vacancy or soft cost from.
    expect(codes(schematicProForma(model, { ...bare, uses: { residential: {} } }))).toEqual([]);
  });

  it("splits by building, by construction stage or not at all, and spreads a total count by floor area", () => {
    const byBuilding = schematicProForma(model, { ...INPUT, columns: "building", uses: { ...INPUT.uses, residential: { ...INPUT.uses.residential!, units: undefined } } });
    // The phase-keyed stall input names no building: it stands as its own column, with a warning.
    expect(byBuilding.columns.map((c) => [c.key, c.units, c.stalls])).toEqual([["Building 1", 4, 30], ["Building 2", 0, 0], ["ph-2", 0, 15]]);
    expect(byBuilding.warnings.some((w) => w.code === "unknown_column" && w.message.includes('"ph-2"'))).toBe(true);
    expect(byBuilding.warnings.some((w) => w.code === "missing_count" && w.message.startsWith("Building 2, Residential"))).toBe(true);
    const staged = schematicProForma(model, { ...INPUT, columns: "stage", land: undefined, uses: { residential: { hardCost: { amount: usd(250), per: "ft2" } } } });
    expect(staged.columns.map((c) => c.key)).toEqual(["unstaged"]);
    const whole = schematicProForma(model, { ...INPUT, columns: "none", uses: { residential: { ...INPUT.uses.residential!, units: 30 }, parking_garage: { ...INPUT.uses.parking_garage!, stalls: undefined } } });
    expect(whole.columns.map((c) => [c.key, c.label, c.units, c.stalls])).toEqual([["all", "Project", 4, 30]]);
    // A total for a column with no modelled units goes by area: 20,000 SF of 25,000 SF residential is phase 1 (modelled), the rest is phase 2.
    const spread = schematicProForma(model, { ...INPUT, uses: { ...INPUT.uses, residential: { ...INPUT.uses.residential!, units: 50 } } });
    expect(spread.sources.filter((s) => s.quantity === "units").map((s) => [s.column, s.source, s.count])).toEqual([["ph-1", "model", 4], ["ph-2", "input_allocated", 10]]);
  });

  it("is a pure read: the model is untouched, holds no money, and two runs agree", () => {
    const before = JSON.stringify(model.elements);
    const again = schematicProForma(model, INPUT);
    expect(again).toEqual(report);
    expect(JSON.stringify(model.elements)).toBe(before);
    expect(before).not.toContain("minor");
  });

  it("refuses malformed assumptions with what to change", () => {
    const bad = (patch: Record<string, unknown>) => () => schematicProForma(model, { ...INPUT, ...patch } as ProFormaInput);
    expect(bad({ capRate: 0 })).toThrow(ProFormaInputError);
    expect(bad({ capRate: 5 })).toThrow(/capRate is a share more than 0 and less than 1/);
    expect(bad({ currency: "dollars" })).toThrow(/currency is a three-letter/);
    expect(bad({ land: { minor: 100, currency: "EUR" } })).toThrow(/land is in EUR; every amount must be in USD/);
    expect(bad({ uses: { residential: { hardCost: { amount: usd(1), per: "ft" } } } })).toThrow(/per is "unit", "stall" or an area unit/);
    expect(bad({ uses: { residential: { rent: { amount: usd(1), per: "unit" } } } })).toThrow(/period is "month" or "year"/);
    expect(bad({ uses: {} })).toThrow(/uses names at least one use tag/);
    expect(bad({ columns: "floor" })).toThrow(/columns is "phase", "stage", "building" or "none"/);
  });
});

/**
 * Two equal 10,000 SF office floors, one of them there before the job: only the
 * other is construction. Before, both were charged, so $2M of work read $4M.
 */
describe("floors, units and stalls that were there before the job", () => {
  const start = (): ModelState => ({ modelId: "pro-forma-existing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const build = (commands: readonly Record<string, unknown>[], from: ModelState = start()): ModelState =>
    commands.reduce<ModelState>((m, c) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, from);
  const floor = (id: string, x: number, use: string, values: Record<string, unknown> = {}) => ({
    type: "create_element", elementId: id, kind: "slab", levelId: "L1", placement: { kind: "area", outline: rect(x, 0, x + 100, 100) }, size: { thicknessMm: 250 },
    values: { "struct.occupancy": use, ...values },
  });
  const pair = (use: string, values: Record<string, unknown> = {}) => build([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    floor("old", 0, use, values),
    floor("new", 200, use, values),
    { type: "set_element_phases", ids: ["old"], phaseCreated: "phase-existing" },
  ]);
  const office: ProFormaInput = {
    currency: "USD", capRate: 0.05, vacancy: 0, opex: { shareOfIncome: 0.3 }, softCostShare: 0.2, targetProfit: { share: 0.1, of: "cost" },
    uses: { office: { label: "Office", hardCost: { amount: usd(200), per: "ft2" }, rent: { amount: usd(30), per: "ft2", period: "year" } } },
  };
  const existingWarning = (r: ProFormaReport) => r.warnings.filter((w) => w.code === "existing");
  const rowOf = (r: ProFormaReport, label: string) => r.table.rows.find((row) => row[0] === label);

  it("keeps the area and the rent, charges only the new floor, and names the other", () => {
    const r = schematicProForma(pair("office"), { ...office, columns: "none" });
    // Hard 10,000 SF × $200; soft 20%. Rent 20,000 SF × $30 = $600,000, less 30% opex.
    expect([r.total.hardCost, r.total.softCost, r.total.totalDevelopmentCost, r.total.grossPotentialRent, r.total.noi].map(minor)).toEqual([200_000_000, 40_000_000, 240_000_000, 60_000_000, 42_000_000]);
    expect(r.total.yieldOnCost).toBeCloseTo(420_000 / 2_400_000, 12);
    expect(r.total.existing.gsf.value).toBeCloseTo(r.total.gsf.value / 2, 6);
    // The existing floor's own 10,000 SF × $30, less 30% opex.
    expect(minor(r.total.existing.noi)).toBe(21_000_000);
    expect(existingWarning(r)).toEqual([{
      code: "existing", ids: ["old"],
      message: '1 floor was there before the job (phase "Existing"), so it counts toward area, units, stalls and rent and adds no hard cost. If the job builds it, move it to a later phase.',
    }]);
    expect(rowOf(r, "GSF total (SF)")).toEqual(["GSF total (SF)", "20,000", "20,000"]);
    expect(rowOf(r, "Existing GSF, no hard cost (SF)")).toEqual(["Existing GSF, no hard cost (SF)", "10,000", "10,000"]);
  });

  it("gives the same total whichever way the columns split", () => {
    const model = pair("office");
    const by = (["phase", "stage", "building", "none"] as const).map((columns) => schematicProForma(model, { ...office, columns }));
    expect(by.map((r) => minor(r.total.hardCost))).toEqual([200_000_000, 200_000_000, 200_000_000, 200_000_000]);
    const [phases] = by;
    expect(phases!.columns.map((c) => [c.label, minor(c.hardCost), minor(c.grossPotentialRent), c.yieldOnCost === null])).toEqual([["Existing", 0, 30_000_000, true], ["New construction", 200_000_000, 30_000_000, false]]);
  });

  it("follows the Existing phase through a rename, and counts a phase placed before it", () => {
    const model = build([
      { type: "update_phase", phaseId: "phase-existing", name: "As found" },
      { type: "create_phase", phaseId: "ph-1960", name: "1960 wing", after: null },
      floor("older", 400, "office"),
      { type: "set_element_phases", ids: ["older"], phaseCreated: "ph-1960" },
    ], pair("office"));
    const r = schematicProForma(model, { ...office, columns: "none" });
    expect(minor(r.total.hardCost)).toBe(200_000_000);
    expect(minor(r.total.grossPotentialRent)).toBe(90_000_000);
    expect(existingWarning(r).map((w) => [w.ids, w.message])).toEqual([[["old", "older"], expect.stringContaining('2 floors were there before the job (phase "1960 wing" or "As found")')]]);
  });

  it("charges stalls on new decks only, and still rents the existing ones", () => {
    const parking: ProFormaInput = { ...office, columns: "none", uses: { parking_garage: { hardCost: { amount: usd(20_000), per: "stall" }, rent: { amount: usd(100), per: "stall", period: "month" } } } };
    const r = schematicProForma(pair("parking_garage", { "development.parking_stalls": 30 }), parking);
    expect([r.total.stalls, r.total.existing.stalls, minor(r.total.hardCost), minor(r.total.grossPotentialRent)]).toEqual([60, 30, 60_000_000, 7_200_000]);
    // 30 stalls × $100 × 12, less 30% opex; with opex per area instead, less 10,000 SF × $1.
    expect(minor(r.total.existing.noi)).toBe(2_520_000);
    expect(minor(schematicProForma(pair("parking_garage", { "development.parking_stalls": 30 }), { ...parking, opex: { amount: usd(1), per: "ft2", period: "year" } }).total.existing.noi)).toBe(2_600_000);
    // The deck is one thing, though it holds both an area and a count.
    expect(existingWarning(r)[0]!.message).toMatch(/^1 floor was there/);
  });

  it("splits a count from the inputs by floor area, the same with one column as with one per phase", () => {
    const flats = (units: ProFormaInput["uses"][string]["units"], columns: "none" | "phase") =>
      schematicProForma(pair("residential"), { ...office, columns, uses: { residential: { hardCost: { amount: usd(100_000), per: "unit" }, rent: { amount: usd(2_000), per: "unit", period: "month" }, units } } });
    for (const r of [flats(21, "none"), flats(21, "phase")]) {
      expect([r.total.units, r.total.existing.units, minor(r.total.hardCost), minor(r.total.grossPotentialRent)]).toEqual([21, 11, 100_000_000, 50_400_000]);
    }
    expect(flats(21, "none").sources.find((s) => s.quantity === "units")?.note).toBe("21 in all, spread by floor area; 11 existing, with no hard cost");
    // A count given for the Existing phase is existing.
    const keyed = flats({ "phase-existing": 4, "phase-new": 6 }, "phase");
    expect(keyed.columns.map((c) => [c.key, c.units, minor(c.hardCost)])).toEqual([["phase-existing", 4, 0], ["phase-new", 6, 60_000_000]]);
  });

  /** Two buildings, each with an existing and a new residential floor of the given widths (ft, 100 ft deep). */
  const twoBuildings = (widths: readonly [number, number, number, number], lastPhase = "phase-new") => {
    const ids = ["a-old", "a-new", "b-old", "b-new"];
    return build([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_phase", phaseId: "ph-later", name: "Later", after: "phase-new" },
      ...ids.map((id, i) => ({
        ...floor(id, 0, "residential", { "development.building": id.startsWith("a") ? "A" : "B" }),
        placement: { kind: "area", outline: rect(i * 300, 0, i * 300 + widths[i]!, 100) },
      })),
      { type: "set_element_phases", ids: ["a-old", "b-old"], phaseCreated: "phase-existing" },
      { type: "set_element_phases", ids: ["b-new"], phaseCreated: lastPhase },
    ]);
  };
  const perUnit = (model: ModelState, units: ProFormaInput["uses"][string]["units"], columns: ProFormaInput["columns"]) =>
    schematicProForma(model, { ...office, columns, uses: { residential: { hardCost: { amount: usd(100_000), per: "unit" }, rent: { amount: usd(2_000), per: "unit", period: "month" }, units } } });

  it("costs an assumed count the same by building as for the whole project, where every building rounds the same way", () => {
    const model = twoBuildings([100, 100, 100, 100]);
    // Half of each count is new: $100,000 each. Rent is on them all: 24,000 a year each.
    for (const count of [2, 4, 6, 8, 10]) {
      for (const columns of ["none", "phase", "building", "stage"] as const) {
        const { total } = perUnit(model, count, columns);
        expect([columns, total.units, total.existing.units, minor(total.hardCost), minor(total.grossPotentialRent)]).toEqual([columns, count, count / 2, (count / 2) * 10_000_000, count * 2_400_000]);
      }
    }
    // One in each building, one of them existing: neither building gives up its unit.
    expect(perUnit(model, 2, "building").columns.map((c) => [c.key, c.units, c.existing.units])).toEqual([["A", 1, 1], ["B", 1, 0]]);
    // The same when the count is given by building.
    expect(minor(perUnit(model, { A: 1, B: 1 }, "building").total.hardCost)).toBe(10_000_000);
  });

  it("holds for uneven floors and three phases, and never puts a unit where there is no such floor", () => {
    for (const widths of [[40, 30, 0.5, 30], [100, 20, 10, 70], [33, 67, 81, 19], [10, 90, 90, 10], [70, 1, 1, 70]] as const) {
      const model = twoBuildings(widths, "ph-later");
      for (let count = 1; count <= 13; count++) {
        const whole = perUnit(model, count, "none").total;
        for (const columns of ["phase", "building", "stage"] as const) {
          const r = perUnit(model, count, columns);
          expect([widths, count, columns, r.total.units, r.total.existing.units, minor(r.total.hardCost)]).toEqual([widths, count, columns, count, whole.existing.units, minor(whole.hardCost)]);
          for (const c of r.columns) {
            expect(c.units).toBeGreaterThanOrEqual(c.existing.units);
            if (columns === "phase") expect(c.existing.units).toBe(c.key === "phase-existing" ? c.units : 0);
            // Within one of the column's share of the floor area.
            expect(Math.abs(c.units - (count * c.gsf.value) / r.total.gsf.value)).toBeLessThan(1 + 1e-6);
          }
        }
      }
    }
  });

  it("agrees with the live design metrics under the same rate", () => {
    const model = pair("office");
    const live = designMetricsCost(designMetrics(model), { rates: { currency: "USD", uses: { office: { hardCost: office.uses.office!.hardCost! } } } });
    expect(live).toMatchObject({ state: "priced", total: schematicProForma(model, office).total.hardCost });
  });

  it("says nothing of existing work when there is none, or when nothing is priced", () => {
    const model = build([{ type: "set_element_phases", ids: ["old"], phaseCreated: "phase-new" }], pair("office"));
    const r = schematicProForma(model, { ...office, columns: "none" });
    expect([minor(r.total.hardCost), r.total.existing.gsf.value, existingWarning(r)]).toEqual([400_000_000, 0, []]);
    expect(r.table.rows.some((row) => row[0]!.startsWith("Existing"))).toBe(false);
    expect(existingWarning(schematicProForma(pair("office"), { ...office, uses: { office: { rent: office.uses.office!.rent } } }))).toEqual([]);
  });

  it("still leaves out an existing floor the job demolishes", () => {
    const model = build([{ type: "set_element_phases", ids: ["old"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" }], pair("office"));
    const r = schematicProForma(model, { ...office, columns: "none" });
    expect([minor(r.total.hardCost), minor(r.total.grossPotentialRent), r.warnings.map((w) => w.code)]).toEqual([200_000_000, 30_000_000, ["demolished"]]);
  });
});
