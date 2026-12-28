// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The psychrometric axis system: where it puts a state, compared with published
 * values at sea level and at altitude, and what it refuses or leaves off.
 *
 * Compared with the 2017 ASHRAE Handbook, Fundamentals, chapter 1 (Table 1
 * standard pressures, Table 2 saturated air, Table 3 saturation pressures,
 * Example 1), and with the reference values PsychroLib 2.5 tests itself
 * against (github.com/psychrometrics/psychrolib, test_psychrolib_ip.py and _si.py).
 */
import { CHART_SPACE_POINT, chartDefinitionSchema, chartSpaces, commandSchema, DEFAULT_SETTINGS, evaluateChart, executeCommand, withUpgradePolicy, type ChartDrawing, type ModelState } from "@permitzip/bim-kernel";
import { contribute, definePack, MECHANICAL_MANIFEST, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { fromSI, toSI } from "@permitzip/bim-units";
import { humidityRatioKgPerKg, psychrometricState } from "../src/calc/psychrometrics/engine";
import { PSYCHROMETRIC_CHART_SPACE } from "../src/charts/psychrometric";

const PACKS = PackSet.create([definePack(MECHANICAL_MANIFEST, [contribute(CHART_SPACE_POINT, [PSYCHROMETRIC_CHART_SPACE])])]);
const FT = 304.8;

/** A model whose site is at an elevation, or has none. */
function siteAt(elevationMm: number | null): ModelState {
  const model = { modelId: "psychrometric", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
  if (elevationMm === null) return model;
  const done = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({ type: "set_site_location", location: { latitudeDeg: 40, longitudeDeg: -90, elevationMm, timeZoneOffsetHours: -6, label: "Made-up site" } })));
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}

type Second = "humidity_ratio" | "wet_bulb" | "relative_humidity" | "dew_point";
const definition = (second: Second, units: readonly [string, string], rows: readonly (readonly number[])[], more: object = {}) =>
  chartDefinitionSchema.parse({
    v: 1,
    space: "mech.psychrometric",
    sources: [{ id: "t", source: "table", params: { columns: [{ id: "a", label: "Dry bulb", unit: units[0] }, { id: "b", label: "Second", unit: units[1] }], rows } }],
    layers: [{ id: "l", source: "t", mark: "scatter", fields: { dry_bulb: "a", [second]: "b" } }],
    ...more,
  });
const evaluate = (model: ModelState, def: ReturnType<typeof definition>) => withPackSet(PACKS, () => evaluateChart(model, def));
function drawn(model: ModelState, def: ReturnType<typeof definition>): ChartDrawing {
  const result = evaluate(model, def);
  if ("refused" in result) throw new Error(result.refused);
  return result.drawing;
}
/** Humidity ratio (mass per mass) the chart puts one state at. */
function humidityRatio(model: ModelState, second: Second, units: readonly [string, string], row: readonly [number, number]): number {
  const p = drawn(model, definition(second, units, [row])).series[0]?.points[0];
  if (!p) throw new Error("The state wasn't drawn");
  return p.y;
}
/** How far apart two numbers are, as a share of the published one. */
const off = (got: number, published: number) => Math.abs(got / published - 1);

describe("a state's place, against published values", () => {
  const seaLevel = siteAt(0);

  it.each([
    [41, 0.005425],
    [77, 0.020173],
  ])("puts saturated air at %d °F where Handbook Table 2 does, at sea level", (f, w) => {
    expect(off(humidityRatio(seaLevel, "relative_humidity", ["degF", "%"], [f, 100]), w)).toBeLessThan(0.005);
  });

  it("reads Handbook Example 1 the same from any second value: 100 °F, 65 °F wet bulb at sea level", () => {
    const w = humidityRatio(seaLevel, "wet_bulb", ["degF", "degF"], [100, 65]);
    expect(w).toBeCloseTo(0.00523, 4);
    // The example reads 13% and a 40 °F dew point off the printed chart.
    const state = psychrometricState({ dryBulbC: fromSI(toSI(100, "degF"), "degC"), humidityRatioKgPerKg: w, barometricPressurePa: 101_325 });
    expect(state.relativeHumidity).toBeCloseTo(0.13, 2);
    expect(humidityRatio(seaLevel, "dew_point", ["degF", "degF"], [100, fromSI(toSI(state.dewPointC, "degC"), "degF")])).toBeCloseTo(w, 6);
    expect(humidityRatio(seaLevel, "relative_humidity", ["degF", "1"], [100, state.relativeHumidity])).toBeCloseTo(w, 6);
    expect(humidityRatio(seaLevel, "humidity_ratio", ["degF", "gr/lb"], [100, w * 7000])).toBeCloseTo(w, 9);
  });

  it("follows the site's elevation: 1,000 ft, 500 m and 5,000 ft", () => {
    const at1000 = siteAt(1000 * FT);
    // PsychroLib at 14.175 psia, the Handbook's standard pressure at 1,000 ft.
    expect(off(humidityRatio(at1000, "wet_bulb", ["degF", "degF"], [86, 77]), 0.0187193288)).toBeLessThan(0.002);
    expect(off(humidityRatio(at1000, "relative_humidity", ["degF", "%"], [77, 100]), 0.0208473311)).toBeLessThan(0.002);
    // PsychroLib at 95,461 Pa, standard at 500 m.
    expect(off(humidityRatio(siteAt(500_000), "wet_bulb", ["degC", "degC"], [30, 25]), 0.0192281274)).toBeLessThan(0.002);
    // By hand at 5,000 ft: Table 3's 0.45973 psia at 77 °F in Table 1's 12.228 psia.
    const byHand = (0.621945 * 0.45973) / (12.228 - 0.45973);
    expect(off(humidityRatio(siteAt(5000 * FT), "relative_humidity", ["degF", "%"], [77, 100]), byHand)).toBeLessThan(0.002);
  });

  it("uses the same humidity ratio as the psychrometric calculations", () => {
    for (const second of [{ wetBulbC: 18 }, { relativeHumidity: 0.5 }, { dewPointC: 14 }, { humidityRatioKgPerKg: 0.009 }, { enthalpyKJPerKg: 50 }]) {
      const input = { dryBulbC: 26, barometricPressurePa: 90_000, ...second };
      expect(humidityRatioKgPerKg(input)).toBe(psychrometricState(input).humidityRatioKgPerKg);
    }
  });
});

describe("what the chart leaves off and refuses", () => {
  const rh = (rows: readonly (readonly number[])[], more?: object) => definition("relative_humidity", ["degF", "%"], rows, more);

  it("leaves off a state that can't exist and says how many, and keeps one rounded just past saturation", () => {
    const wetterThanDry = drawn(siteAt(0), definition("wet_bulb", ["degF", "degF"], [[75, 80], [75, 62]]));
    expect(wetterThanDry.series[0]?.points.map((p) => p !== null)).toEqual([false, true]);
    expect(wetterThanDry.notes.join(" ")).toMatch(/1 /);
    const w = humidityRatio(siteAt(0), "relative_humidity", ["degF", "%"], [60, 100]) * 7000;
    const near = drawn(siteAt(0), definition("humidity_ratio", ["degF", "gr/lb"], [[60, w * 1.01], [60, w * 1.1]]));
    expect(near.series[0]?.points.map((p) => p && Math.round(p.y * 7000 * 10) / 10)).toEqual([Math.round(w * 10) / 10, null]);
  });

  it("says what pressure the curves are for, and doesn't pass sea level off as the site's", () => {
    expect(drawn(siteAt(null), rh([[75, 50]])).notes.join(" ")).toContain("the site has no elevation");
    expect(drawn(siteAt(5000 * FT), rh([[75, 50]])).notes.join(" ")).toContain("5,000 ft");
  });

  it("redraws when the site moves", () => {
    const def = rh([[75, 50]]);
    const low = drawn(siteAt(0), def).series[0]?.points[0]?.y ?? 0;
    expect(drawn(siteAt(5000 * FT), def).series[0]?.points[0]?.y).toBeGreaterThan(low * 1.15);
    const result = evaluate(siteAt(0), def);
    expect("reads" in result && result.reads.ids).toEqual(expect.arrayContaining(["site"]));
  });

  it("runs a limit along a humidity, wet bulb or dew point line", () => {
    const model = siteAt(0);
    const limits = [{ id: "a", axis: "relative_humidity", at: { value: 60, unit: "%" }, label: "60%" }, { id: "b", axis: "wet_bulb", at: { value: 65, unit: "degF" } }, { id: "c", axis: "dew_point", at: { value: 55, unit: "degF" } }];
    const [humidity, wetBulb, dewPoint] = drawn(model, rh([[75, 50]], { references: limits })).references.map((r) => r.path ?? []);
    const state = (p: { x: number; y: number }) => psychrometricState({ dryBulbC: fromSI(p.x, "degC"), humidityRatioKgPerKg: p.y, barometricPressurePa: 101_325 });
    const inside = (path: typeof humidity) => (path ?? []).filter((p) => p.x > toSI(66, "degF") && p.x < toSI(100, "degF"));
    expect(inside(humidity).length).toBeGreaterThan(10);
    for (const p of inside(humidity)) expect(state(p).relativeHumidity).toBeCloseTo(0.6, 6);
    for (const p of inside(wetBulb)) expect(state(p).wetBulbC).toBeCloseTo(fromSI(toSI(65, "degF"), "degC"), 2);
    expect(dewPoint?.[0]?.y).toBeCloseTo(dewPoint?.at(-1)?.y ?? 0, 9);
    const wrong = evaluate(model, rh([[75, 50]], { references: [{ id: "a", axis: "enthalpy", at: { value: 30 } }] }));
    expect("refused" in wrong && wrong.refused).toMatch(/follows "enthalpy".*relative_humidity, wet_bulb, dew_point/);
    const past = evaluate(model, rh([[75, 50]], { references: [{ id: "a", axis: "relative_humidity", at: { value: 120, unit: "%" } }] }));
    expect("refused" in past && past.refused).toMatch(/no relative humidity line at that value/);
  });

  it("lists the pairs that place a state", () => {
    const space = withPackSet(PACKS, () => chartSpaces().find((s) => s.id === "mech.psychrometric"));
    expect(space?.positions.map((p) => p.map((c) => c.id).join("+"))).toEqual(["dry_bulb+humidity_ratio", "dry_bulb+wet_bulb", "dry_bulb+relative_humidity", "dry_bulb+dew_point"]);
  });
});

describe("a limit whose ends are both outside the chart", () => {
  const limit = (dewPointF: number) => drawn(siteAt(0), definition("wet_bulb", ["degF", "degF"], [[75, 62]], { axes: { x: { unit: "degF", min: 30, max: 110 }, y: { unit: "gr/lb", min: 0, max: 100 } }, references: [{ id: "r", axis: "dew_point", at: { value: dewPointF, unit: "degF" }, label: "LIMIT" }] })).notes.filter((n) => n.includes("off the chart"));

  it("isn't called off the chart when it crosses it", () => {
    // Air at a 20 °F dew point starts at 20 °F dry bulb, left of the plot, and runs past its right edge.
    expect(limit(20)).toEqual([]);
  });

  it("is called off the chart when it misses it", () => {
    // Saturated air at 85 °F holds about 185 gr/lb, above the plot.
    expect(limit(85)).toEqual(["LIMIT is off the chart"]);
  });
});
