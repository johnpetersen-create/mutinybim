/**
 * @jest-environment node
 *
 * #2298 Later Step 3 — Embodied Carbon (`carbon.embodied`) and Measured Energy
 * (`mech.measured_energy`) `METRIC_READ_POINT` providers for `documents.metricsPackage`
 * and `documents.metricsSeries`, alongside `mech.design_value` (#2296).
 */
import {
  CARBON_FACTOR_SOURCE_POINT,
  COMMAND_POINT,
  DEFAULT_SETTINGS,
  ELEMENT_KIND_POINT,
  METRIC_READ_POINT,
  asElementId,
  asRevision,
  executeCommand,
  metricSetProblem,
  metricsPackage,
  metricsPackageDifferences,
  metricsPackageIntact,
  metricsPackageSeries,
  metricsPackageSeriesIntact,
  withUpgradePolicy,
  type BimElement,
  type CarbonFactorSourceDef,
  type Command,
  type EmbodiedCarbonSource,
  type MetricSet,
  type ModelState,
  type Revision,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { MECHANICAL_MANIFEST, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { PACK_CONTRACT_VERSION, contribute, definePack } from "@permitzip/bim-pack/runtime";
import { convert } from "@permitzip/bim-units";
import {
  DESIGN_VALUE_METRIC_READ,
  DESIGN_VALUE_METRIC_READ_ID,
  EMBODIED_CARBON_METRIC_READ,
  EMBODIED_CARBON_METRIC_READ_ID,
  MEASURED_ENERGY_METRIC_READ,
  MEASURED_ENERGY_METRIC_READ_ID,
  MEASURED_ENERGY_RECORD_KIND_ROW,
  SAVE_MEASURED_ENERGY_COMMAND,
  SAVE_MEASURED_ENERGY_COMMAND_TYPE,
  type MeasuredSeries,
  type PlainCarbonFactorSource,
  type PredictedRun,
  type WeatherNormalizationInput,
} from "../src";

const PACK_BASE = definePack(MECHANICAL_MANIFEST, [
  contribute(ELEMENT_KIND_POINT, [MEASURED_ENERGY_RECORD_KIND_ROW]),
  contribute(COMMAND_POINT, [SAVE_MEASURED_ENERGY_COMMAND]),
  contribute(METRIC_READ_POINT, [DESIGN_VALUE_METRIC_READ, EMBODIED_CARBON_METRIC_READ, MEASURED_ENERGY_METRIC_READ]),
]);

const TEST_PACK_SET = PackSet.create([PACK_BASE]);

const withTestPacks = <T>(fn: () => T): T => withPackSet(TEST_PACK_SET, fn);

function runCmd(model: ModelState, command: Command | Record<string, unknown>): ModelState {
  const res = withUpgradePolicy(() => true, () => withTestPacks(() => executeCommand(model, command as Command)));
  if (!res.ok) throw new Error(res.error.message);
  return { ...res.model, revision: asRevision(model.revision + 1) };
}

function rect(wMm: number, dMm: number) {
  return [
    { x: 0, y: 0 },
    { x: wMm, y: 0 },
    { x: wMm, y: dMm },
    { x: 0, y: dMm },
  ];
}

const yearMonths = (val: (monthIndex: number) => number | null, year = 2026): Record<string, number | null> =>
  Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${year}-${String(i + 1).padStart(2, "0")}`, val(i)]));

/**
 * Small deterministic building fixture:
 * - Level 1 at 0 mm
 * - Concrete floor slab: 10 m x 10 m = 100 m2, 200 mm thick = 20 m3, density 2400 kg/m3 -> 48,000 kg
 * - Timber wall: 10 m long x 3 m high x 100 mm thick = 3 m3, density 500 kg/m3 -> 1,500 kg
 * - Conditioned office space: 10 m x 10 m = 100 m2
 * - Exterior window + design value determination record for `mech.design_value`
 */
function buildFixtureModel(opts: { includeUncoveredWall?: boolean; includeSpace?: boolean; includeWindow?: boolean; slabWidthMm?: number; rev?: number } = {}): ModelState {
  const wMm = opts.slabWidthMm ?? 10_000;
  const dMm = 10_000;
  let m: ModelState = {
    modelId: "metrics-2298-test",
    revision: asRevision(opts.rev ?? 1),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };

  // Materials with explicit densities (project catalog material IDs start with "project.")
  m = runCmd(m, {
    type: "save_catalog_entry",
    entry: { type: "material", id: "project.concrete", name: "Structural Concrete", color: "#999999", densityKgPerM3: 2400 },
  });
  m = runCmd(m, {
    type: "save_catalog_entry",
    entry: { type: "material", id: "project.timber", name: "Cross-Laminated Timber", color: "#b5895a", densityKgPerM3: 500 },
  });
  m = runCmd(m, {
    type: "save_catalog_entry",
    entry: { type: "material", id: "project.unknown_finish", name: "Unfactored Finish", color: "#cccccc", densityKgPerM3: 800 },
  });

  // Level
  m = runCmd(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });

  // Site climate zone for analytical energy estimate
  m = runCmd(m, { type: "set_site_location", climate: { climateZone: "4A" } });

  // Floor slab (100 m2 * 0.2 m = 20 m3 = 48,000 kg concrete)
  m = runCmd(m, {
    type: "create_element",
    elementId: "slab-1",
    kind: "slab",
    levelId: "L1",
    placement: { kind: "area", outline: rect(wMm, dMm) },
    size: { thicknessMm: 200 },
    values: { "material.id": "project.concrete", "struct.occupancy": "office" },
  });

  // Timber wall (10 m * 3 m * 0.1 m = 3 m3 = 1,500 kg timber)
  m = runCmd(m, {
    type: "create_element",
    elementId: "wall-1",
    kind: "wall",
    levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 } },
    size: { thicknessMm: 100, heightMm: 3000 },
    values: { "material.id": "project.timber", "architecture.is_external": true },
  });

  if (opts.includeUncoveredWall) {
    m = runCmd(m, {
      type: "create_element",
      elementId: "wall-uncovered",
      kind: "wall",
      levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 10_000 }, end: { x: 10_000, y: 10_000 } },
      size: { thicknessMm: 100, heightMm: 3000 },
      values: { "material.id": "project.unknown_finish" },
    });
  }

  if (opts.includeSpace !== false) {
    m = runCmd(m, {
      type: "create_space",
      spaces: [
        {
          spaceId: "sp-101",
          levelId: "L1",
          number: "101",
          name: "Office",
          outline: rect(wMm, dMm),
          ceilingHeightMm: 3000,
        },
      ],
    });
  }

  if (opts.includeWindow) {
    m = runCmd(m, {
      type: "create_element_type",
      typeId: "win-double",
      name: "Double Glazed",
      forKinds: ["opening"],
      values: { "architecture.thermal_transmittance": 2.8, "architecture.shgc": 0.4 },
    });
    m = runCmd(m, {
      type: "create_element_type",
      typeId: "win-triple",
      name: "Triple Glazed",
      forKinds: ["opening"],
      values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25 },
    });
    m = runCmd(m, {
      type: "create_hosted",
      elementId: "win-1",
      kind: "opening",
      openingType: "window",
      typeId: "win-double",
      hostId: "wall-1",
      s: 5000,
      side: 1,
      size: { widthMm: 2000, heightMm: 1500 },
    });
    m = runCmd(m, {
      type: "record_determination",
      determinationId: "det-glazing",
      subject: { kind: "model" },
      key: "design_decision.glazing",
      title: "Upgrade to triple glazing",
      value: "triple",
      reasoning: "Performance contract glazing upgrade.",
      decidedBy: "Lead Engineer",
      confidence: "high",
    });
  }

  return { ...m, revision: asRevision(opts.rev ?? 1) };
}

const PLAIN_CARBON_SOURCE: PlainCarbonFactorSource = {
  id: "epd-2026",
  name: "Project EPD Book",
  version: "2026.1",
  factors: [
    // Concrete: 48,000 kg * 0.15 = 7,200 kgCO2e
    { id: "f-conc", materialId: "project.concrete", declaredUnit: "kg", kgCo2ePerUnit: 0.15, source: "NRMCA EPD", sourceVersion: "2026.1" },
    // Timber: 1,500 kg * 0.4 = 600 kgCO2e; biogenic: -1.4 * 1500 = -2100; module D: -0.2 * 1500 = -300
    {
      id: "f-timber",
      materialId: "project.timber",
      declaredUnit: "kg",
      kgCo2ePerUnit: 0.4,
      biogenicKgCo2ePerUnit: -1.4,
      moduleDKgCo2ePerUnit: -0.2,
      source: "CLT EPD",
      sourceVersion: "2026.1",
    },
  ],
};

const EMBODIED_CARBON_BOOK: EmbodiedCarbonSource = {
  id: "slab-epd-book",
  label: "Slab EPD Book",
  version: "2026.2",
  factors: [
    // Concrete per m3: 20 m3 * 360 = 7,200 kgCO2e
    { id: "f-slab-m3", materialId: "project.concrete", a1a3KgCo2e: 360, declaredUnit: "m3", source: "NRMCA EPD" },
  ],
};

const PREDICTED_RUN: PredictedRun = {
  run: "eplus-2026-base",
  weatherFile: "USA_NY_New.York-JFK.TMY3.epw",
  weatherYear: "typical",
  fuels: [
    { fuel: "electricity", unit: "kWh", months: Array.from({ length: 12 }, () => 1000) }, // 12,000 kWh/yr
    { fuel: "natural_gas", unit: "kWh", months: Array.from({ length: 12 }, () => 500) }, // 6,000 kWh/yr
  ],
};

const WEATHER_NORM: WeatherNormalizationInput = {
  baseTemp: { value: 65, unit: "degF_day" },
  source: "NOAA JFK 2026 vs TMY3",
  target: "predicted_weather",
  predictedHdd: [1000, 900, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
  actualHdd: [1250, 900, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
  predictedCdd: [0, 0, 0, 10, 60, 200, 400, 350, 150, 20, 0, 0],
  actualCdd: [0, 0, 0, 10, 60, 200, 500, 350, 150, 20, 0, 0],
  fuels: {
    electricity: { mode: "cooling", baseloadFraction: 0.6, coolingFraction: 0.4 },
    natural_gas: { mode: "heating", baseloadFraction: 0.2, heatingFraction: 0.8 },
  },
};

function saveMeasuredRecords(model: ModelState, elecKwhPerMonth: number | null, gasKwhPerMonth: number | null, opts: { skipMonth?: number; year?: number; idPrefix?: string } = {}): ModelState {
  const yr = opts.year ?? 2026;
  const prefix = opts.idPrefix ?? "me";
  let m = model;
  if (elecKwhPerMonth !== null) {
    m = runCmd(m, {
      type: SAVE_MEASURED_ENERGY_COMMAND_TYPE,
      id: `${prefix}-elec-${yr}`,
      series: {
        meter: "EM-1",
        fuel: "electricity",
        unit: "kWh",
        source: `elec-${yr}.csv`,
        months: yearMonths((i) => (i === opts.skipMonth ? null : elecKwhPerMonth), yr),
      },
    });
  }
  if (gasKwhPerMonth !== null) {
    m = runCmd(m, {
      type: SAVE_MEASURED_ENERGY_COMMAND_TYPE,
      id: `${prefix}-gas-${yr}`,
      series: {
        meter: "GM-1",
        fuel: "natural_gas",
        unit: "kWh",
        source: `gas-${yr}.csv`,
        months: yearMonths(() => gasKwhPerMonth, yr),
      },
    });
  }
  return m;
}

describe("#2298 carbon.embodied METRIC_READ_POINT provider", () => {
  it("computes total A1-A3 kgCO2e, floor-area intensities (m2 & ft2), and separate biogenic / Module D without netting", () => {
    const model = buildFixtureModel();
    // Window has no volume, only area; give win-1 a factor OR test with kinds: ["slab", "wall"] AND test whole-model without window!
    // First remove win-1 so every physical element (slab-1 + wall-1) is 100% factored with density.
    const elementsWithoutWin = Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "win-1"));
    const cleanModel: ModelState = { ...model, elements: elementsWithoutWin };

    const set: MetricSet = {
      id: "carbon-set",
      label: "Embodied Carbon Contract Set",
      metrics: [
        { id: "c_total", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Total A1-A3 carbon", options: { metric: "total_kgco2e", stages: ["A1-A3"], source: PLAIN_CARBON_SOURCE } },
        { id: "c_m2", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Carbon intensity (m2)", options: { metric: "intensity_kgco2e_per_m2", source: PLAIN_CARBON_SOURCE } },
        { id: "c_sf", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Carbon intensity (sf)", options: { metric: "intensity_kgco2e_per_sf", source: PLAIN_CARBON_SOURCE } },
        { id: "c_bio", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Biogenic carbon", options: { metric: "biogenic_kgco2e", source: PLAIN_CARBON_SOURCE } },
        { id: "c_modd", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Module D carbon", options: { metric: "module_d_kgco2e", source: PLAIN_CARBON_SOURCE } },
        { id: "c_slabs", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Slab A1-A3 carbon", options: { metric: "total_kgco2e", kinds: ["slab"], source: EMBODIED_CARBON_BOOK } },
      ],
    };

    const pkg = withTestPacks(() => metricsPackage(cleanModel, set));
    expect(metricsPackageIntact(pkg)).toBe(true);

    // Concrete: 48,000 * 0.15 = 7,200; Timber: 1,500 * 0.4 = 600; Total = 7,800 kgCO2e (biogenic -2100 and Module D -300 NEVER netted!)
    const total = pkg.values.find((v) => v.id === "c_total");
    expect(total).toMatchObject({ state: "computed", value: 7800, unit: "kgCO2e" });
    expect(total?.source).toContain("Project EPD Book");
    expect(total?.source).toContain("complete coverage");

    // 7,800 kgCO2e / 100 m2 = 78 kgCO2e/m2
    const perM2 = pkg.values.find((v) => v.id === "c_m2");
    expect(perM2).toMatchObject({ state: "computed", value: 78, unit: "kgCO2e/m2" });

    // 7,800 kgCO2e / convert(100, "m2", "ft2")
    const expectedPerSf = Math.round((7800 / convert(100, "m2", "ft2")) * 1e6) / 1e6;
    const perSf = pkg.values.find((v) => v.id === "c_sf");
    expect(perSf).toMatchObject({ state: "computed", value: expectedPerSf, unit: "kgCO2e/ft2" });

    // Separately reported biogenic (-2100) and Module D (-300)
    expect(pkg.values.find((v) => v.id === "c_bio")).toMatchObject({ state: "computed", value: -2100, unit: "kgCO2e" });
    expect(pkg.values.find((v) => v.id === "c_modd")).toMatchObject({ state: "computed", value: -300, unit: "kgCO2e" });

    // Filtered kinds: ["slab"] with EmbodiedCarbonSource (20 m3 * 360 = 7,200 kgCO2e)
    expect(pkg.values.find((v) => v.id === "c_slabs")).toMatchObject({ state: "computed", value: 7200, unit: "kgCO2e" });
  });

  it("leaves out what was there before the job, the same for the whole model and for chosen kinds", () => {
    const model = buildFixtureModel();
    const clean: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "win-1")) };
    const set: MetricSet = {
      id: "carbon-existing",
      metrics: [
        { id: "total", read: EMBODIED_CARBON_METRIC_READ_ID, options: { source: PLAIN_CARBON_SOURCE } },
        { id: "m2", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "intensity_kgco2e_per_m2", source: PLAIN_CARBON_SOURCE } },
        { id: "both", read: EMBODIED_CARBON_METRIC_READ_ID, options: { kinds: ["slab", "wall"], source: PLAIN_CARBON_SOURCE } },
        { id: "slabs", read: EMBODIED_CARBON_METRIC_READ_ID, options: { kinds: ["slab"], source: EMBODIED_CARBON_BOOK } },
      ],
    };
    const read = (m: ModelState) => Object.fromEntries(withTestPacks(() => metricsPackage(m, set)).values.map((v) => [v.id, v]));
    const slabOld = runCmd(clean, { type: "set_element_phases", ids: ["slab-1"], phaseCreated: "phase-existing" });
    const v = read(slabOld);
    // Only the timber wall is new: 1,500 kg x 0.4 = 600 kgCO2e, over the whole 100 m2 floor.
    expect(v.total).toMatchObject({ state: "computed", value: 600, source: expect.stringContaining("(1 elements, complete coverage, 1 existing left out)") });
    expect(v.m2).toMatchObject({ state: "computed", value: 6 });
    expect(v.both).toMatchObject({ state: "computed", value: 600, source: expect.stringContaining("(1 elements, complete coverage, 1 existing left out)") });
    expect(v.slabs).toMatchObject({ state: "not_available", reason: expect.stringMatching(/there before the job/) });
    expect(read(runCmd(slabOld, { type: "set_element_phases", ids: ["wall-1"], phaseCreated: "phase-existing" })).total).toMatchObject({ state: "not_available", reason: expect.stringMatching(/there before the job/) });
  });

  it("fails closed as not_available when factors are missing, coverage is partial, model is empty, or floor area is absent", () => {
    const partialModel = buildFixtureModel({ includeUncoveredWall: true });
    const elementsWithoutWin = Object.fromEntries(Object.entries(partialModel.elements).filter(([id]) => id !== "win-1"));
    const partialNoWin: ModelState = { ...partialModel, elements: elementsWithoutWin };

    const emptyModel: ModelState = {
      modelId: "empty-carbon",
      revision: asRevision(0),
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    };

    const set: MetricSet = {
      id: "carbon-fail-closed",
      metrics: [
        { id: "no_source", read: EMBODIED_CARBON_METRIC_READ_ID },
        { id: "strict_partial", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "total_kgco2e", source: PLAIN_CARBON_SOURCE } },
        { id: "explicit_partial", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "total_kgco2e", source: PLAIN_CARBON_SOURCE, allowPartial: true } },
        { id: "kinds_missing_factor", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "total_kgco2e", kinds: ["wall"], source: EMBODIED_CARBON_BOOK } },
      ],
    };

    const pkg = withTestPacks(() => metricsPackage(partialNoWin, set));
    expect(pkg.values.find((v) => v.id === "no_source")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/No embodied carbon factor source/) });
    expect(pkg.values.find((v) => v.id === "strict_partial")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/Incomplete A1-A3 carbon coverage/) });
    const explicitPartial = pkg.values.find((v) => v.id === "explicit_partial");
    expect(explicitPartial).toMatchObject({ state: "computed", value: 7800, unit: "kgCO2e" });
    expect(explicitPartial?.source).toContain("partial coverage");
    expect(pkg.values.find((v) => v.id === "kinds_missing_factor")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/lack A1–A3 factors/i) });

    // Empty model NEVER silently returns 0 kgCO2e!
    const emptyPkg = withTestPacks(() =>
      metricsPackage(emptyModel, {
        id: "empty-check",
        metrics: [
          { id: "total", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "total_kgco2e", source: PLAIN_CARBON_SOURCE } },
          { id: "slab_only", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "total_kgco2e", kinds: ["slab"], source: EMBODIED_CARBON_BOOK } },
          { id: "intensity", read: EMBODIED_CARBON_METRIC_READ_ID, options: { metric: "intensity_kgco2e_per_m2", source: PLAIN_CARBON_SOURCE } },
        ],
      }),
    );
    for (const v of emptyPkg.values) {
      expect(v.state).toBe("not_available");
    }
  });

  it("supports registered CARBON_FACTOR_SOURCE_POINT providers via sourceId or automatic sole source", () => {
    const registeredSource: CarbonFactorSourceDef = {
      id: "epd_addon.pack_epd",
      name: "Pack Registered EPDs",
      version: "1.0",
      factors: () => PLAIN_CARBON_SOURCE.factors,
    };
    const packWithCarbon = PackSet.create([
      PACK_BASE,
      definePack(
        { id: "epd_addon", name: "EPD Add-on", version: "0.0.1", kernel: `^${PACK_CONTRACT_VERSION}`, description: "Test carbon source" },
        [contribute(CARBON_FACTOR_SOURCE_POINT, [registeredSource])],
      ),
    ]);

    const model = buildFixtureModel();
    const cleanModel: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "win-1")) };

    const pkg = withPackSet(packWithCarbon, () =>
      metricsPackage(cleanModel, {
        id: "registered-carbon",
        metrics: [
          { id: "auto", read: EMBODIED_CARBON_METRIC_READ_ID },
          { id: "explicit", read: EMBODIED_CARBON_METRIC_READ_ID, options: { sourceId: "epd_addon.pack_epd", metric: "intensity_kgco2e_per_m2" } },
          { id: "missing", read: EMBODIED_CARBON_METRIC_READ_ID, options: { sourceId: "no-such-source" } },
        ],
      }),
    );
    expect(pkg.values.find((v) => v.id === "auto")).toMatchObject({ state: "computed", value: 7800, unit: "kgCO2e" });
    expect(pkg.values.find((v) => v.id === "explicit")).toMatchObject({ state: "computed", value: 78, unit: "kgCO2e/m2" });
    expect(pkg.values.find((v) => v.id === "missing")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/not registered/) });
  });

  it("rejects unknown or invalid carbon options before evaluation via metricSetProblem", () => {
    const check = (options: Record<string, unknown>) =>
      withTestPacks(() => metricSetProblem({ id: "bad", metrics: [{ id: "m", read: EMBODIED_CARBON_METRIC_READ_ID, options }] }));

    expect(check({ bogus: 1 })).toMatch(/"bogus" is not an option/);
    expect(check({ metric: "bogus_metric" })).toMatch(/metric must be one of/);
    expect(check({ stages: ["D"] })).toMatch(/cannot be summed into A1-A3/);
    expect(check({ stages: ["A1-A3", "A4"] })).toMatch(/cannot be summed into A1-A3/);
    expect(check({ source: PLAIN_CARBON_SOURCE, sourceId: "other" })).toMatch(/either source or sourceId/);
    expect(check({ kinds: ["slab"], allowPartial: true, source: PLAIN_CARBON_SOURCE })).toMatch(/allowPartial cannot be combined with kinds/);
    expect(check({ kinds: ["slab", "slab"], source: PLAIN_CARBON_SOURCE })).toMatch(/listed twice/);
  });
});

describe("#2298 mech.measured_energy METRIC_READ_POINT provider", () => {
  it("computes total kWh, predicted kWh, gap, site EUI (SI & IP), gap EUI, and weather-normalized metrics from stored records", () => {
    // 100 m2 conditioned space.
    // Electricity: measured 1100 kWh/mo (13,200 kWh/yr) vs predicted 1000 kWh/mo (12,000 kWh/yr) -> +1,200 kWh (+10%)
    // Gas: measured 600 kWh/mo (7,200 kWh/yr) vs predicted 500 kWh/mo (6,000 kWh/yr) -> +1,200 kWh (+20%)
    // All fuels: measured 20,400 kWh/yr vs predicted 18,000 kWh/yr -> +2,400 kWh (+13.333333%), site EUI = 204 kWh/m2/yr
    const model = saveMeasuredRecords(buildFixtureModel(), 1100, 600);

    const set: MetricSet = {
      id: "measured-energy-set",
      metrics: [
        { id: "total_all", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", predicted: PREDICTED_RUN } },
        { id: "pred_all", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "predicted_kwh", predicted: PREDICTED_RUN } },
        { id: "gap_all", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "gap_kwh", predicted: PREDICTED_RUN } },
        { id: "gap_pct_all", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "gap_pct", predicted: PREDICTED_RUN } },
        { id: "eui_si", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "site_eui_kwh_per_m2", predicted: PREDICTED_RUN } },
        { id: "eui_ip", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "site_eui_kbtu_per_ft2", predicted: PREDICTED_RUN } },
        { id: "gap_eui_si", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "gap_eui_kwh_per_m2", predicted: PREDICTED_RUN } },
        { id: "elec_gap_pct", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "gap_pct", fuel: "electricity", predicted: PREDICTED_RUN } },
        { id: "wn_gas_kwh", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "weather_normalized_kwh", fuel: "natural_gas", predicted: PREDICTED_RUN, weatherNormalization: WEATHER_NORM } },
        { id: "wn_eui_si", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "weather_normalized_eui_kwh_per_m2", predicted: PREDICTED_RUN, weatherNormalization: WEATHER_NORM } },
        { id: "wn_gap_pct", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "weather_normalized_gap_pct", fuel: "natural_gas", predicted: PREDICTED_RUN, weatherNormalization: WEATHER_NORM } },
      ],
    };

    const pkg = withTestPacks(() => metricsPackage(model, set));
    expect(metricsPackageIntact(pkg)).toBe(true);

    expect(pkg.values.find((v) => v.id === "total_all")).toMatchObject({ state: "computed", value: 20400, unit: "kWh" });
    expect(pkg.values.find((v) => v.id === "pred_all")).toMatchObject({ state: "computed", value: 18000, unit: "kWh" });
    expect(pkg.values.find((v) => v.id === "gap_all")).toMatchObject({ state: "computed", value: 2400, unit: "kWh" });
    expect(pkg.values.find((v) => v.id === "gap_pct_all")).toMatchObject({ state: "computed", value: 13.333333, unit: "%" });
    expect(pkg.values.find((v) => v.id === "eui_si")).toMatchObject({ state: "computed", value: 204, unit: "kWh/m2/yr" });
    expect(pkg.values.find((v) => v.id === "gap_eui_si")).toMatchObject({ state: "computed", value: 24, unit: "kWh/m2/yr" });
    expect(pkg.values.find((v) => v.id === "elec_gap_pct")).toMatchObject({ state: "computed", value: 10, unit: "%" });

    // IP EUI = 204 * 3.412141633127942 / 10.763910416709722 = 64.667891 kBtu/ft2/yr
    const expectedIpEui = Math.round(((20400 * 3.412141633127942) / (100 * 10.763910416709722)) * 1e6) / 1e6;
    expect(pkg.values.find((v) => v.id === "eui_ip")).toMatchObject({ state: "computed", value: expectedIpEui, unit: "kBtu/ft2/yr" });

    // Weather-normalized gas: Jan HDD ratio 1000/1250 = 0.8 -> factor = 0.2 + 0.8*0.8 = 0.84 -> Jan = 504 kWh; other 11 months = 600 kWh -> total 7,104 kWh
    expect(pkg.values.find((v) => v.id === "wn_gas_kwh")).toMatchObject({ state: "computed", value: 7104, unit: "kWh" });
    // Normalized gas gap % = (7104 - 6000) / 6000 * 100 = 18.4%
    expect(pkg.values.find((v) => v.id === "wn_gap_pct")).toMatchObject({ state: "computed", value: 18.4, unit: "%" });
    // Weather-normalized electricity: Jul CDD ratio 400/500 = 0.8 -> factor = 0.6 + 0.4*0.8 = 0.92 -> Jul = 1012 kWh; other 11 months = 1100 -> total 13,112 kWh
    // Total weather-normalized EUI = (13112 + 7104) / 100 = 202.16 kWh/m2/yr
    expect(pkg.values.find((v) => v.id === "wn_eui_si")).toMatchObject({ state: "computed", value: 202.16, unit: "kWh/m2/yr" });

    const totalSource = pkg.values.find((v) => v.id === "total_all")?.source ?? "";
    expect(totalSource).toContain("me-elec-2026 v1");
    expect(totalSource).toContain("eplus-2026-base");
    expect(totalSource).toContain("12 of 12 months");
  });

  it("fails closed as not_available when records are absent, missing months occur, weather inputs are missing, area is missing, or fuel is withheld", () => {
    // 1. Model with NO stored measured energy records
    const noMeters = buildFixtureModel();
    const pkgEmpty = withTestPacks(() =>
      metricsPackage(noMeters, {
        id: "no-meters",
        metrics: [
          { id: "implicit", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh" } },
          { id: "missing_rec", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", recordIds: ["me-nonexistent"] } },
        ],
      }),
    );
    expect(pkgEmpty.values.find((v) => v.id === "implicit")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/No stored mechanical\.measured_energy/) });
    expect(pkgEmpty.values.find((v) => v.id === "missing_rec")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/me-nonexistent/) });

    // 2. Partial year (July missing) + missing weatherNormalization + withheld scope
    const partialYear = saveMeasuredRecords(buildFixtureModel(), 1100, null, { skipMonth: 6 });
    const subMeter: MeasuredSeries = {
      meter: "SUB-1",
      fuel: "electricity",
      unit: "kWh",
      scope: "Level 2 tenant",
      source: "sub.csv",
      months: yearMonths(() => 200),
    };
    const pkgPartial = withTestPacks(() =>
      metricsPackage(partialYear, {
        id: "partial-year",
        metrics: [
          { id: "eui_partial", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "site_eui_kwh_per_m2", predicted: PREDICTED_RUN } },
          { id: "total_strict", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", predicted: PREDICTED_RUN } },
          { id: "total_allowed", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", predicted: PREDICTED_RUN, allowPartialYear: true } },
          { id: "wn_no_dd", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "weather_normalized_eui_kwh_per_m2", predicted: PREDICTED_RUN } },
          { id: "withheld_scope", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", predicted: PREDICTED_RUN, measured: [subMeter] } },
        ],
      }),
    );
    expect(pkgPartial.values.find((v) => v.id === "eui_partial")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/11 of 12 months/) });
    expect(pkgPartial.values.find((v) => v.id === "total_strict")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/allowPartialYear/) });
    const partialAllowed = pkgPartial.values.find((v) => v.id === "total_allowed");
    expect(partialAllowed).toMatchObject({ state: "computed", value: 12100, unit: "kWh" });
    expect(partialAllowed?.source).toContain("11 of 12 months (partial year)");
    expect(pkgPartial.values.find((v) => v.id === "wn_no_dd")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/weatherNormalization/) });
    expect(pkgPartial.values.find((v) => v.id === "withheld_scope")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/withheld/i) });

    // 3. Model with NO conditioned spaces -> EUI returns not_available
    const noSpace = saveMeasuredRecords(buildFixtureModel({ includeSpace: false }), 1000, null);
    const pkgNoSpace = withTestPacks(() =>
      metricsPackage(noSpace, {
        id: "no-space",
        metrics: [
          { id: "eui_no_space", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "site_eui_kwh_per_m2", predicted: PREDICTED_RUN } },
          { id: "total_ok", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", predicted: PREDICTED_RUN } },
        ],
      }),
    );
    expect(pkgNoSpace.values.find((v) => v.id === "eui_no_space")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/no conditioned space area/i) });
    expect(pkgNoSpace.values.find((v) => v.id === "total_ok")).toMatchObject({ state: "computed", value: 12000, unit: "kWh" });

    // 4. Multi-year stored records require explicit year or recordIds
    const multiYear = saveMeasuredRecords(saveMeasuredRecords(buildFixtureModel(), 1000, null, { year: 2025 }), 1200, null, { year: 2026 });
    const pkgMulti = withTestPacks(() =>
      metricsPackage(multiYear, {
        id: "multi-year",
        metrics: [
          { id: "ambiguous", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", predicted: PREDICTED_RUN } },
          { id: "y2025", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", year: 2025, predicted: PREDICTED_RUN } },
          { id: "y2026", read: MEASURED_ENERGY_METRIC_READ_ID, options: { metric: "total_kwh", year: 2026, predicted: PREDICTED_RUN } },
        ],
      }),
    );
    expect(pkgMulti.values.find((v) => v.id === "ambiguous")).toMatchObject({ state: "not_available", reason: expect.stringMatching(/multiple calendar years.*2025, 2026/) });
    expect(pkgMulti.values.find((v) => v.id === "y2025")).toMatchObject({ state: "computed", value: 12000, unit: "kWh" });
    expect(pkgMulti.values.find((v) => v.id === "y2026")).toMatchObject({ state: "computed", value: 14400, unit: "kWh" });
  });

  it("rejects bad options via metricSetProblem before evaluation", () => {
    const check = (options?: Record<string, unknown>) =>
      withTestPacks(() => metricSetProblem({ id: "bad-me", metrics: [{ id: "m", read: MEASURED_ENERGY_METRIC_READ_ID, ...(options ? { options } : {}) }] }));

    expect(check(undefined)).toMatch(/options is required/);
    expect(check({ metric: "total_kwh", bogus: true })).toMatch(/"bogus" is not an option/);
    expect(check({ metric: "not_a_metric" })).toMatch(/metric must be one of/);
    expect(check({ metric: "total_kwh", fuel: "coal" })).toMatch(/fuel must be/);
    expect(check({ metric: "site_eui_kwh_per_m2", allowPartialYear: true })).toMatch(/allowPartialYear cannot be used/);
    expect(check({ metric: "total_kwh", year: 99 })).toMatch(/calendar year/);
    expect(check({ metric: "total_kwh", recordIds: ["a", "a"] })).toMatch(/lists "a" twice/);
    expect(check({ metric: "total_kwh", weatherNormalization: { baseTemp: { value: 65, unit: "degF_day" }, source: "NOAA", fuels: { electricity: { mode: "cooling", baseloadFraction: 0.9, coolingFraction: 0.5 } } } })).toMatch(/sum to 1/);
  });
});

describe("#2298 deterministic digest stability & milestone series across carbon + measured energy + design value", () => {
  it("produces identical sha512 digests across repeated runs, detects input changes, exports identically, and computes milestone deltas", () => {
    const tripleOverlay: ScenarioOverlay = {
      scenario: { id: "triple", label: "Triple glazing", kind: "alternative" },
      selectors: [{ where: { typeId: "win-double" }, typeId: "win-triple" }],
    };
    const windowCarbon: EmbodiedCarbonSource = {
      id: "win-epd",
      label: "Window EPD",
      factors: [
        { id: "f-dbl", typeId: "win-double", a1a3KgCo2e: 150, declaredUnit: "ea", source: "EPD" },
        { id: "f-tpl", typeId: "win-triple", a1a3KgCo2e: 210, declaredUnit: "ea", source: "EPD" },
      ],
    };
    const decision = { recordId: "det-glazing", from: "model" as const, to: tripleOverlay };

    // Milestone 1 (Rev 1): 100 m2 concrete slab (7,200 kgCO2e), 13,200 kWh/yr electricity (132 kWh/m2/yr), 1 window (+60 kgCO2e delta)
    const rev1 = saveMeasuredRecords(buildFixtureModel({ slabWidthMm: 10_000, includeWindow: true, rev: 1 }), 1100, null);
    // Milestone 2 (Rev 2): enlarged 120 m2 concrete slab (8,640 kgCO2e), reduced 12,000 kWh/yr electricity (100 kWh/m2/yr), same window
    const rev2 = saveMeasuredRecords(buildFixtureModel({ slabWidthMm: 12_000, includeWindow: true, rev: 2 }), 1000, null);

    const set: MetricSet = {
      id: "ipd-contract-2298",
      label: "IPD Performance Metrics (Carbon + Measured Energy + Design Value)",
      metrics: [
        { id: "slab_carbon", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Slab A1-A3 carbon", options: { metric: "total_kgco2e", kinds: ["slab"], source: EMBODIED_CARBON_BOOK } },
        { id: "slab_carbon_intensity", read: EMBODIED_CARBON_METRIC_READ_ID, label: "Slab carbon intensity", options: { metric: "intensity_kgco2e_per_m2", kinds: ["slab"], source: EMBODIED_CARBON_BOOK } },
        { id: "measured_eui", read: MEASURED_ENERGY_METRIC_READ_ID, label: "Measured site EUI", options: { metric: "site_eui_kwh_per_m2", fuel: "electricity", predicted: PREDICTED_RUN } },
        { id: "measured_gap_pct", read: MEASURED_ENERGY_METRIC_READ_ID, label: "Measured vs predicted gap", options: { metric: "gap_pct", fuel: "electricity", predicted: PREDICTED_RUN } },
        { id: "glazing_carbon_delta", read: DESIGN_VALUE_METRIC_READ_ID, label: "Triple glazing carbon delta", options: { decision, column: "carbon", carbon: { source: windowCarbon } } },
        { id: "wn_eui_missing", read: MEASURED_ENERGY_METRIC_READ_ID, label: "Weather-normalized EUI (no degree days)", options: { metric: "weather_normalized_eui_kwh_per_m2", fuel: "electricity", predicted: PREDICTED_RUN } },
      ],
    };

    const pkg1a = withTestPacks(() => metricsPackage(rev1, set));
    const pkg1b = withTestPacks(() => metricsPackage(rev1, set));
    expect(pkg1a.digest).toBe(pkg1b.digest);
    expect(pkg1a.valuesDigest).toBe(pkg1b.valuesDigest);
    expect(pkg1a.digest).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect(metricsPackageIntact(pkg1a)).toBe(true);
    expect(metricsPackageDifferences(pkg1a, pkg1b)).toEqual([]);

    // Export via metrics-json matches metricsPackage byte-for-byte
    const exported = withTestPacks(() =>
      exportTo("metrics-json", {
        model: rev1,
        project: { id: "p", name: "IPD" },
        timeStamp: "2026-12-31T00:00:00.000Z",
        scope: { kind: "model" },
        options: { metrics: set },
      }),
    );
    expect(JSON.parse(new TextDecoder().decode(exported.bytes))).toEqual(pkg1a);
    expect(exported.row.counts).toEqual({ metrics: 6, computed: 5, not_available: 1 });

    // Milestone 2 has different carbon total and measured EUI -> digest changes and diff names exact changed metrics
    const pkg2 = withTestPacks(() => metricsPackage(rev2, set));
    expect(pkg2.digest).not.toBe(pkg1a.digest);
    expect(metricsPackageDifferences(pkg1a, pkg2)).toEqual(["slab_carbon", "slab_carbon_intensity", "measured_eui", "measured_gap_pct"]);

    // Milestone series across Rev 1 -> Rev 2 computes exact deltas for all three providers and leaves unavailable delta honest
    const series = withTestPacks(() =>
      metricsPackageSeries(
        [
          { label: "Design Development", versionId: "v-dd", revision: rev1.revision as Revision, model: rev1 },
          { label: "Construction Documents", versionId: "v-cd", revision: rev2.revision as Revision, model: rev2 },
        ],
        set,
      ),
    );
    expect(metricsPackageSeriesIntact(series)).toBe(true);
    expect(series.digest).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect(series.steps).toHaveLength(1);
    const deltas = series.steps[0]!.deltas;

    // Slab carbon: 7,200 -> 8,640 (+1,440 kgCO2e, +20%)
    expect(deltas.find((d) => d.id === "slab_carbon")).toMatchObject({ state: "computed", from: 7200, to: 8640, delta: 1440, percentChange: 20, unit: "kgCO2e" });
    // Slab carbon intensity: 72 -> 72 (0 delta, same 200 mm slab thickness!)
    expect(deltas.find((d) => d.id === "slab_carbon_intensity")).toMatchObject({ state: "computed", from: 72, to: 72, delta: 0, percentChange: 0, unit: "kgCO2e/m2" });
    // Measured EUI: 132 -> 100 (-32 kWh/m2/yr)
    expect(deltas.find((d) => d.id === "measured_eui")).toMatchObject({ state: "computed", from: 132, to: 100, delta: -32, unit: "kWh/m2/yr" });
    // Measured gap %: +10% -> 0% (-10%)
    expect(deltas.find((d) => d.id === "measured_gap_pct")).toMatchObject({ state: "computed", from: 10, to: 0, delta: -10, unit: "%" });
    // Design value glazing carbon delta: 60 -> 60 (0 delta)
    expect(deltas.find((d) => d.id === "glazing_carbon_delta")).toMatchObject({ state: "computed", from: 60, to: 60, delta: 0, unit: "kgCO2e" });
    // Missing weather-normalized EUI stays not_available across milestones (never filled with 0!)
    expect(deltas.find((d) => d.id === "wn_eui_missing")).toMatchObject({ state: "not_available" });

    // Confirm zero stray non-live elements or mutations
    const unusedEl: BimElement | undefined = rev1.elements[asElementId("nonexistent")];
    expect(unusedEl).toBeUndefined();
  });
});
