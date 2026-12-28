/**
 * @jest-environment node
 *
 * Fabric duct airflow against published examples and an exact solution.
 *
 * Expected values come from outside the code under test:
 *  - ASHRAE Handbook, Fundamentals (2025), ch. 20, Example 1: throw to 50,
 *    100 and 150 fpm from a sidewall grille, 46, 33 and 22 ft.
 *  - ASHRAE Handbook, HVAC Applications (2023), ch. 58, Eq. (12): the average
 *    static pressure in a duct dispersing air evenly, Eq. (13) for cloth, and
 *    Eq. (15): throw needed at 4, 5 and 6 o'clock.
 *  - Li et al. (1993), ASHRAE Transactions 99(1), Figure 2: velocity decay of
 *    a warm and a cool vertical jet, read off the printed curve (to 0.015).
 *  - A duct with no friction and full regain has an exact solution. With
 *    total pressure H constant, V falls as sqrt(H) sin(k (L - x)), where
 *    k L = Cd x outlet area / duct area. So the static pressure at the inlet
 *    is the velocity pressure there divided by tan^2(k L), and the weakest
 *    outlet passes cos(k L) of the strongest.
 */
import { CalcRegistry, type RunResult } from "@permitzip/bim-calc";
import type { ModelState } from "@permitzip/bim-kernel";
import { airProperties } from "../src/routing/pressure";
import { FABRIC_DUCT_CALCS, type FabricDuctDetail, type FabricDuctSizingDetail } from "../src/calc/fabric-duct";
import { fabricDuctFlow, type FabricDuctBody, type FabricOutletRow } from "../src/calc/fabric-duct/flow";
import { buoyancyFactor, jetVelocity, jetThrow, mergedFactor, throwNeeded } from "../src/calc/fabric-duct/jets";

const MODEL = { modelId: "m", revision: 0, elements: {}, connections: [], settings: {} } as unknown as ModelState;
const registry = new CalcRegistry();
for (const c of FABRIC_DUCT_CALCS) registry.register(c);
const run = (calc: string, inputs: unknown): RunResult => registry.run({ calc, inputs, model: MODEL });
function solved<D>(calc: string, inputs: unknown) {
  const r = run(calc, inputs);
  if (!r.ok) throw new Error(r.reason);
  return { detail: r.run.detail as D, issues: r.run.issues, messages: r.run.issues.map((i) => i.message), citations: r.run.citations.map((c) => c.text), value: (key: string) => r.run.values.find((v) => v.key === key)?.value };
}
const num = (v: unknown): number => {
  if (typeof v !== "number") throw new Error(`Expected a number, got ${String(v)}`);
  return v;
};

const AIR = airProperties(0, 20);
const body = (over: Partial<FabricDuctBody> = {}): FabricDuctBody => ({ diameterIn: 20, lengthFt: 40, roughnessFt: 0, regain: 1, permeabilityCfmFt2: 0, air: AIR, ...over });
/** `count` equal outlets centred in equal bays along the duct. */
const row = (count: number, diameterIn: number, cd: number, lengthFt = 40): FabricOutletRow => ({ positionsFt: Array.from({ length: count }, (_, i) => ((i + 0.5) * lengthFt) / count), diameterIn, cd });
const sum = (v: readonly number[]) => v.reduce((a, b) => a + b, 0);

/** Velocity pressure of the inlet airflow, worked by hand from V = Q / A and rho V^2 / 2 in IP units (Fundamentals 2025 ch. 21, Eq. (8)). */
function inletVelocityPressure(cfm: number, diameterIn: number): number {
  const fpm = cfm / ((Math.PI * diameterIn ** 2) / 4 / 144);
  return AIR.densityKgM3 * 0.0624279606 * (fpm / 1096.7) ** 2;
}

describe("airflow and static pressure along the duct", () => {
  it("matches the exact solution for a duct with no friction and full regain", () => {
    for (const outletRatio of [0.3, 0.6, 0.9]) {
      const count = 400;
      const cd = 0.65;
      const diameterIn = Math.sqrt((outletRatio * 20 ** 2) / count);
      const flow = fabricDuctFlow({ ...body(), frictionless: true }, [row(count, diameterIn, cd)], 2000);
      const kL = cd * outletRatio;
      const vp = inletVelocityPressure(2000, 20);
      expect(flow.inletStaticInWc / (vp / Math.tan(kL) ** 2)).toBeCloseTo(1, 2);
      const cfm = flow.outlets.map((o) => o.cfm);
      expect(Math.min(...cfm) / Math.max(...cfm)).toBeCloseTo(Math.cos(kL), 2);
      // Full regain: static at the closed end is the inlet's total pressure.
      expect(Math.abs(flow.endStaticInWc / (flow.inletStaticInWc + vp) - 1)).toBeLessThan(0.001);
      expect(sum(cfm)).toBeCloseTo(2000, 4);
    }
  });

  it("agrees with the Handbook's average static pressure for a duct dispersing air evenly", () => {
    // Few small outlets keep the discharge even, which is what Eq. (12) assumes.
    const flow = fabricDuctFlow(body({ roughnessFt: 0.0004, lengthFt: 100, diameterIn: 24 }), [row(200, 1.5, 0.65, 100)], 4000);
    const vp = inletVelocityPressure(4000, 24);
    // Friction at the inlet airflow over 35% of the length: f from Colebrook by hand (Re = 2.5e5, e/D = 0.0002) = 0.0165.
    const loss = 0.0165 * ((0.35 * 100) / 2) * vp;
    const handbook = flow.inletStaticInWc + 0.65 * (vp - loss);
    expect(Math.abs(flow.averageStaticInWc - handbook)).toBeLessThan(0.03 * vp);
  });

  it("lets friction win over regain in a long rough duct, so static falls first and recovers towards the end", () => {
    const flow = fabricDuctFlow(body({ diameterIn: 12, lengthFt: 200, roughnessFt: 0.0056 }), [row(200, 1, 0.65, 200)], 900);
    const statics = flow.outlets.map((o) => o.staticInWc);
    expect(statics[100] ?? 0).toBeLessThan(statics[0] ?? 0);
    expect(flow.endStaticInWc).toBeLessThan(flow.inletStaticInWc);
    expect(sum(flow.outlets.map((o) => o.cfm))).toBeCloseTo(900, 4);
  });

  it("passes cloth air in proportion to static pressure, as the Handbook's Eq. (13)", () => {
    const flow = fabricDuctFlow(body({ permeabilityCfmFt2: 2 }), [row(80, 2, 0.65)], 1500);
    const byHand = 2 * Math.PI * (20 / 12) * 40 * (flow.averageStaticInWc / 0.5);
    expect(Math.abs(flow.clothCfm - byHand) / byHand).toBeLessThan(0.005);
    expect(flow.clothCfm + sum(flow.outlets.map((o) => o.cfm))).toBeCloseTo(1500, 4);
  });
});

describe("jets", () => {
  const area = (0.8 * 11.25 * 17.25) / 144;
  const grille = { cfm: 600, areaFt2: area, k: 5.7 };

  it("reproduces the Handbook's throw example: 46, 33 and 22 ft", () => {
    expect(Math.round(jetThrow(grille, 50))).toBe(46);
    expect(Math.round(jetThrow(grille, 100))).toBe(33);
    expect(Math.round(jetThrow(grille, 150))).toBe(22);
  });

  it("never exceeds the discharge velocity close to the outlet", () => {
    expect(jetVelocity(grille, 0.1)).toBeCloseTo(600 / area, 6);
  });

  it.each([
    ["warm air rising", 1, [[7, 0.515], [9, 0.418], [13, 0.318], [17, 0.265], [21, 0.237], [29, 0.202]]],
    ["cool air rising", -1, [[5, 0.642], [7, 0.437], [9, 0.313]]],
  ] as const)("follows the printed decay curve for %s", (_name, assists, curve) => {
    // Figure 2: 20 F apart, 527 R, 600 fpm, 0.4 ft2, K1 5.3, K2 3.4.
    const jet = { cfm: 240, areaFt2: 0.4, k: 5.3 };
    for (const [x, printed] of curve) {
      const factor = buoyancyFactor(jet, x, { k2: 3.4, deltaF: 20 * assists, meanR: 527 });
      expect(Math.abs((jetVelocity(jet, x) * (factor ?? 0)) / 600 - printed)).toBeLessThan(0.015);
    }
  });

  it("stops a warm jet blown down where buoyancy cancels it", () => {
    const jet = { cfm: 240, areaFt2: 0.4, k: 5.3 };
    expect(buoyancyFactor(jet, 60, { k2: 3.4, deltaF: -20, meanR: 527 })).toBeNull();
  });

  it("merges neighbours by momentum: two jets on one axis act as one outlet of twice the area", () => {
    expect(mergedFactor(10, [0, 0], 0, () => 1)).toBeCloseTo(Math.SQRT2, 9);
    // Far apart, a neighbour adds nothing.
    expect(mergedFactor(10, [0, 20], 0, () => 1)).toBeCloseTo(1, 9);
  });

  it("matches the Handbook's throw needed at 6, 5 and 4 o'clock", () => {
    // Eq. (15): K5 = 1.0, 1.15 and 2.0 from the bottom of the duct to 6 ft.
    expect(throwNeeded(6, 16, 6)).toBeCloseTo(10, 6);
    expect(throwNeeded(5, 16, 6)).toBeCloseTo(11.5, 1);
    expect(throwNeeded(7, 16, 6)).toBeCloseTo(11.5, 1);
    expect(throwNeeded(4, 16, 6)).toBeCloseTo(20, 6);
    expect(throwNeeded(3, 16, 6)).toBeNull();
    expect(throwNeeded(12, 16, 6)).toBeNull();
  });
});

const CD = { value: 0.65, source: "Made-up test report FD-1" };
const K = { value: 6, source: "ASHRAE Fundamentals 2025 ch. 20 Table 1, free jet" };
const ROUGH = { value: 0.0004, source: "ASHRAE HVAC Applications 2023 ch. 58, no internal frame" };
const DOWN = { name: "Row A", clock: 6, outlet: "orifice", diameter_in: 2, discharge_coefficient: CD, count: 40, jet: { constant: K, area: "free" } };
const DUCT = { diameter_in: 20, length_ft: 40, cfm: 1500, roughness_ft: ROUGH, static_regain: { value: 1, source: "Test" }, rows: [DOWN], bottom_height_ft: 16, terminal_velocity_fpm: 50, speed_at_height_ft: 6 };

describe("mech.fabric_duct_airflow", () => {
  it("reports the outlets, pressures, throw and air speed, and the outlets add up to the inlet airflow", () => {
    const r = solved<FabricDuctDetail>("mech.fabric_duct_airflow", DUCT);
    const row0 = r.detail.rows[0];
    if (!row0) throw new Error("No row");
    expect(row0.outlets).toHaveLength(40);
    expect(sum(row0.outlets.map((o) => o.cfm))).toBeCloseTo(1500, 0);
    // By hand, each outlet at its own static pressure: Q = Cd A 4005 sqrt(p), corrected from 0.075 lb/ft3.
    const o = row0.outlets[39];
    if (!o) throw new Error("No outlet");
    const density = AIR.densityKgM3 * 0.0624279606;
    expect(o.cfm / (0.65 * (Math.PI / 144) * 1096.7 * Math.sqrt(o.staticInWc / density))).toBeCloseTo(1, 2);
    expect(num(r.value("inlet_static_in_wc"))).toBeGreaterThan(0);
    expect(num(r.value("end_static_in_wc"))).toBeGreaterThan(num(r.value("inlet_static_in_wc")));
    expect(num(r.value("airflow_unevenness_pct"))).toBeGreaterThan(0);
    // A row merges long before the floor, so its reach and speed beat one outlet's.
    expect(num(r.value("row_throw_ft"))).toBeGreaterThan(num(r.value("one_outlet_throw_ft")));
    expect(num(r.value("speed_at_height_fpm"))).toBeGreaterThan(num(row0.oneOutletSpeedAtHeightFpm));
    expect(r.messages.join(" ")).not.toMatch(/assumed/i);
    expect(r.citations.join("\n")).toMatch(/Made-up test report FD-1/);
  });

  it("flags every assumed coefficient in the result", () => {
    const { static_regain: _regain, ...rest } = DUCT;
    const r = solved<FabricDuctDetail>("mech.fabric_duct_airflow", { ...rest, rows: [{ ...DOWN, discharge_coefficient: { value: 0.65, assumed: true } }] });
    expect(r.detail.assumed).toEqual([expect.stringMatching(/static regain.*1/i), expect.stringMatching(/Row A.*discharge coefficient.*0.65/i)]);
    expect(r.value("assumed_inputs")).toBe(2);
    expect(r.issues.filter((i) => i.severity === "warning" && /assumed/i.test(i.message))).toHaveLength(2);
  });

  it("compares cool and warm air at head height for a row pointing straight down", () => {
    const jet = { constant: K, area: "free", temperature_constant: { value: 5, source: "Test" } };
    const conditions = [{ name: "Cooling", supply_f: 55, room_f: 75 }, { name: "Heating", supply_f: 95, room_f: 70 }];
    const r = solved<FabricDuctDetail>("mech.fabric_duct_airflow", { ...DUCT, rows: [{ ...DOWN, jet }], conditions });
    const row0 = r.detail.rows[0];
    const cooling = row0?.conditions.find((c) => c.name === "Cooling");
    const heating = row0?.conditions.find((c) => c.name === "Heating");
    expect(num(cooling?.speedAtHeightFpm)).toBeGreaterThan(num(row0?.oneOutletSpeedAtHeightFpm));
    expect(num(heating?.speedAtHeightFpm)).toBeLessThan(num(row0?.oneOutletSpeedAtHeightFpm));
    expect(num(heating?.stopsAtFt)).toBeGreaterThan(0);
    // Angled rows have no published equation here, so nothing is invented.
    const angled = solved<FabricDuctDetail>("mech.fabric_duct_airflow", { ...DUCT, rows: [{ ...DOWN, clock: 5, jet }], conditions });
    expect(angled.detail.rows[0]?.conditions.map((c) => c.speedAtHeightFpm)).toEqual([null, null]);
    expect(angled.messages.join(" ")).toMatch(/straight down/i);
  });

  it("says what airflow the stated static pressure gives, and warns when it is too little", () => {
    const need = num(solved("mech.fabric_duct_airflow", DUCT).value("inlet_static_in_wc"));
    const low = solved("mech.fabric_duct_airflow", { ...DUCT, static_in_wc: need / 4 });
    // Friction is small, so airflow falls close to the square root of the pressure.
    expect(num(low.value("airflow_at_static_cfm")) / 1500).toBeCloseTo(0.5, 1);
    expect(low.messages.join(" ")).toMatch(/needs .* in\. w\.g\./i);
  });

  it("warns when two rows point close enough for their jets to merge", () => {
    const jet = { constant: K, area: "free" };
    const two = (a: number, b: number) => solved("mech.fabric_duct_airflow", { ...DUCT, rows: [a, b].map((clock) => ({ ...DOWN, name: `Row ${clock}`, count: 20, clock, jet })) }).messages.join(" ");
    expect(two(5.75, 6.25)).toMatch(/Row 5\.75 and Row 6\.25 point less than an hour apart/);
    expect(two(4, 8)).not.toMatch(/less than an hour apart/);
  });

  describe("holes across rows", () => {
    // By hand: on a 20 in. duct one hour is 20 pi / 12 = 5.236 in. around the cloth.
    const two = (a: object, b: object) => {
      const r = run("mech.fabric_duct_airflow", { ...DUCT, cfm: 100, rows: [a, b].map((o, i) => ({ ...DOWN, name: `Row ${"AB"[i]}`, count: 20, ...o })) });
      if (!r.ok) throw new Error(r.reason);
      return { refused: r.run.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" "), values: r.run.values.length };
    };

    it.each([
      ["the same row twice", { clock: 6 }, { clock: 6 }],
      ["a quarter hour apart, 1.31 in. for 2 in. holes", { clock: 6 }, { clock: 6.25 }],
      ["either side of 12 o'clock, 1.05 in. apart", { clock: 11.9 }, { clock: 0.1 }],
      ["one clock, with stretches that share some duct", { clock: 6, end_ft: 24 }, { clock: 6, start_ft: 12, count: 19 }],
      // 1.83 in. around and 1 in. along is 2.09 in. between centers, for holes that need 2.5 in.
      ["a large hole that reaches a small one diagonally", { clock: 6, count: 1, diameter_in: 3 }, { clock: 6.35, count: 1, start_ft: 1 / 6 }],
    ])("refuses %s, with no numbers", (_what, a, b) => {
      const r = two(a, b);
      expect(r.refused).toMatch(/Row A and Row B overlap/);
      expect(r.values).toBe(0);
    });

    it.each([
      ["half an hour apart, 2.62 in. for 2 in. holes", { clock: 5.75 }, { clock: 6.25 }],
      ["half an hour apart across 12 o'clock", { clock: 11.75 }, { clock: 0.25 }],
      ["one clock on separate stretches", { clock: 6, end_ft: 20 }, { clock: 6, start_ft: 20 }],
      ["one clock with the holes staggered", { clock: 6, end_ft: 39 }, { clock: 6, start_ft: 1 }],
      // 1.31 in. around and 1.7 in. along is 2.15 in. between centers.
      ["holes that clear each other diagonally", { clock: 6, count: 1 }, { clock: 6.25, count: 1, start_ft: 3.4 / 12 }],
    ])("accepts %s", (_what, a, b) => {
      expect(two(a, b).refused).toBe("");
    });
  });

  it("warns when the static pressure can't hold the duct open", () => {
    // Handbook: no less than 1.3 x the inlet velocity pressure.
    const r = solved("mech.fabric_duct_airflow", { ...DUCT, rows: [{ ...DOWN, diameter_in: 3.4 }] });
    expect(r.messages.join(" ")).toMatch(/1\.3/);
  });

  it.each([
    ["no openings", { rows: [] }, /air has nowhere to leave/i],
    ["an outlet with no coefficient", { rows: [{ ...DOWN, discharge_coefficient: undefined }] }, /discharge_coefficient/],
    ["a coefficient with neither a source nor an assumed flag", { rows: [{ ...DOWN, discharge_coefficient: { value: 0.65 } }] }, /source/i],
    ["both a count and a spacing", { rows: [{ ...DOWN, spacing_in: 12 }] }, /count or spacing_in/i],
    ["outlets that overlap", { rows: [{ ...DOWN, count: 400 }] }, /overlap/i],
    ["an outlet as wide as the duct", { rows: [{ ...DOWN, diameter_in: 20 }] }, /smaller than the duct/i],
    ["zero airflow", { cfm: 0 }, /cfm/],
    ["a row past the end of the duct", { rows: [{ ...DOWN, end_ft: 50 }] }, /ends? past/i],
    ["so much open area that no static pressure is left", { rows: [{ ...DOWN, diameter_in: 6 }] }, /too much open area/i],
  ])("refuses %s in plain words", (_name, change, words) => {
    const r = run("mech.fabric_duct_airflow", { ...DUCT, ...change });
    const text = r.ok ? r.run.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" ") : r.reason;
    expect(text).toMatch(words);
    if (r.ok) expect(r.run.values).toEqual([]);
  });
});

describe("mech.fabric_duct_outlets, the reverse", () => {
  const { rows: _rows, bottom_height_ft: _b, terminal_velocity_fpm: _t, speed_at_height_ft: _s, ...duct } = DUCT;
  const want = { ...duct, static_in_wc: 0.5, clocks: [5, 7], discharge_coefficient: CD };

  it("finds the fewest outlets that pass the airflow at the static pressure", () => {
    const r = solved<FabricDuctSizingDetail>("mech.fabric_duct_outlets", { ...want, outlet_diameter_in: 2 });
    const perRow = num(r.value("outlets_per_row"));
    const need = (count: number) => num(solved("mech.fabric_duct_airflow", { ...duct, rows: [5, 7].map((clock) => ({ clock, outlet: "orifice", diameter_in: 2, discharge_coefficient: CD, count })) }).value("inlet_static_in_wc"));
    expect(need(perRow)).toBeLessThanOrEqual(0.5);
    expect(need(perRow - 1)).toBeGreaterThan(0.5);
    // By hand at the average static pressure, inlet plus 0.65 of the velocity pressure.
    const p = 0.5 + 0.65 * inletVelocityPressure(1500, 20);
    const each = 0.65 * (Math.PI / 144) * 1096.7 * Math.sqrt(p / (AIR.densityKgM3 * 0.0624279606));
    expect(Math.abs(perRow * 2 - 1500 / each)).toBeLessThanOrEqual(2);
  });

  it("finds the outlet size for a count, and the size solves the forward problem", () => {
    const r = solved<FabricDuctSizingDetail>("mech.fabric_duct_outlets", { ...want, outlets_per_row: 30 });
    const diameter = r.detail.outletDiameterIn;
    const back = solved("mech.fabric_duct_airflow", { ...duct, rows: [5, 7].map((clock) => ({ clock, outlet: "orifice", diameter_in: diameter, discharge_coefficient: CD, count: 30 })) });
    expect(num(back.value("inlet_static_in_wc"))).toBeCloseTo(0.5, 3);
  });

  it("refuses when the cloth alone passes the airflow, and when no layout fits", () => {
    const cloth = run("mech.fabric_duct_outlets", { ...want, outlet_diameter_in: 2, cloth: { value: 30, source: "Test" } });
    expect(cloth.ok && cloth.run.issues.map((i) => i.message).join(" ")).toMatch(/cloth/i);
    const none = run("mech.fabric_duct_outlets", { ...want, outlet_diameter_in: 0.5, end_ft: 2 });
    expect(none.ok && none.run.issues.map((i) => i.message).join(" ")).toMatch(/don't fit/i);
    const many = run("mech.fabric_duct_outlets", { ...want, outlet_diameter_in: 0.1 });
    expect(many.ok && many.run.issues.map((i) => i.message).join(" ")).toMatch(/more than 4000/i);
  });

  const refusal = (inputs: object) => {
    const r = run("mech.fabric_duct_outlets", { ...want, ...inputs });
    if (!r.ok) throw new Error(r.reason);
    return r.run.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" ");
  };

  it("refuses two rows in one place, whichever way it is asked", () => {
    for (const ask of [{ outlet_diameter_in: 2 }, { outlets_per_row: 30 }]) {
      expect(refusal({ ...ask, clocks: [6, 6] })).toMatch(/two rows at 6 o'clock/i);
    }
    expect(refusal({ outlet_diameter_in: 2, clocks: [6, 6.25] })).toMatch(/overlap/);
  });

  describe.each([["for a count", { outlet_diameter_in: 2 }], ["for a size", { outlets_per_row: 30 }]])("asked %s", (_what, ask) => {
    it.each([
      ["its start past its end", { start_ft: 30, end_ft: 10 }, /starts at 30 ft and stops at 10 ft/],
      ["its end past the duct", { end_ft: 55 }, /ends past the duct: 55 ft on a duct 40 ft long/],
      ["its start past the duct", { start_ft: 50 }, /starts past the duct: 50 ft on a duct 40 ft long/],
    ])("names the stretch when it has %s", (_wrong, stretch, words) => {
      expect(refusal({ ...ask, ...stretch })).toMatch(words);
    });
  });

  it("holds a fixed count to the outlets the airflow calculation takes", () => {
    expect(refusal({ length_ft: 400, outlets_per_row: 2100 })).toMatch(/4200 outlets.* up to 4000/);
    expect(refusal({ length_ft: 400, outlets_per_row: 2000 })).toBe("");
  });

  it("never needs an outlet over 24 in.", () => {
    // By hand: 20,000 CFM through one 24 in. hole at Cd 0.65 takes about 6 in. w.g., so 1 in. w.g. needs a larger hole.
    const one = { diameter_in: 60, clocks: [6], outlets_per_row: 1 };
    expect(refusal({ ...one, cfm: 20_000, static_in_wc: 1 })).toMatch(/24 in\./);
    expect(refusal({ ...one, cfm: 5000, static_in_wc: 1 })).toBe("");
  });

  it("answers only with layouts the airflow calculation accepts, at the same static pressure", () => {
    const seen = { answered: 0, refused: 0 };
    const asks = [{ outlet_diameter_in: 1.23456 }, { outlet_diameter_in: 3 }, { outlet_diameter_in: 7 }, { outlets_per_row: 1 }, { outlets_per_row: 7 }, { outlets_per_row: 30 }];
    const places = [{ clocks: [6] }, { clocks: [5.75, 6.25] }, { clocks: [0.1, 11.9] }, { clocks: [4, 6, 8], start_ft: 3, end_ft: 17 }, { clocks: [6, 6] }];
    for (const diameter_in of [8, 20, 60]) for (const cfm of [200, 1500, 12_000]) for (const static_in_wc of [0.25, 3]) for (const place of places) for (const ask of asks) {
      const inputs = { ...want, length_ft: 24, diameter_in, cfm, static_in_wc, ...place, ...ask };
      const r = run("mech.fabric_duct_outlets", inputs);
      if (!r.ok) throw new Error(`${JSON.stringify(inputs)}: ${r.reason}`);
      const detail = r.run.detail as FabricDuctSizingDetail | null;
      if (!detail) { seen.refused++; continue; }
      seen.answered++;
      const { clocks, start_ft, end_ft } = { start_ft: undefined, end_ft: undefined, ...place };
      const back = run("mech.fabric_duct_airflow", { ...duct, length_ft: 24, diameter_in, cfm, rows: clocks.map((clock) => ({ clock, outlet: "orifice", diameter_in: detail.outletDiameterIn, discharge_coefficient: CD, count: detail.outletsPerRow, ...(start_ft === undefined ? {} : { start_ft, end_ft }) })) });
      const answer = back.ok ? (back.run.detail as FabricDuctDetail | null)?.inletStaticInWc ?? back.run.issues.map((i) => i.message).join(" ") : back.reason;
      expect({ inputs, answer }).toEqual({ inputs, answer: detail.inletStaticInWc });
      expect(detail.inletStaticInWc).toBeLessThanOrEqual(static_in_wc);
    }
    // The range has to exercise both, or it proves nothing.
    expect(seen.answered).toBeGreaterThan(100);
    expect(seen.refused).toBeGreaterThan(100);
  });
});
