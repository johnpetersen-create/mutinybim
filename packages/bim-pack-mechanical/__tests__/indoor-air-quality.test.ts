/**
 * @jest-environment node
 *
 * Engineered ventilation by contaminant balance: the solver against hand
 * arithmetic, a published worked example and an independent solution of the
 * whole linear system; the limiting cases; and the two tests' outcomes, which
 * are never merged and never pass on a missing input.
 */
import { evaluateIaq, IAQP_LIMIT_SETS, iaqDesignSchema, indoorAirQualityOf, type IaqDesignInput, type IaqResult } from "../src/calc/ventilation/iaq";
import { outdoorAirFor, solveBalance, type BalanceInput } from "../src/calc/ventilation/iaq/solve";
import { cfmToM3h, emissionFactor, MOLAR_VOLUME_L } from "../src/calc/ventilation/iaq/units";

const NO_REMOVAL = { outdoorAir: 0, return: 0, supply: 0 };
const zone = (supply: number, emission: number, extra: Partial<BalanceInput["zones"][number]> = {}) => ({ supply, emission, exhaust: 0, ez: 1, cleanAir: 0, ...extra });

/** Gauss-Jordan on every unknown at once: each zone, the return, the mixed air and the supply. It shares nothing with the solver. */
function fullSolution(b: BalanceInput, vo: number): number[] {
  const n = b.zones.length;
  const [ret, mix, sup] = [n, n + 1, n + 2];
  const vs = b.zones.reduce((t, z) => t + z.supply, 0);
  const back = b.zones.reduce((t, z) => t + z.supply - z.exhaust, 0);
  const rows = Array.from({ length: n + 3 }, () => new Array<number>(n + 4).fill(0));
  const put = (r: number, c: number, v: number) => void ((rows[r] as number[])[c] = v);
  b.zones.forEach((z, i) => {
    put(i, i, z.ez * z.supply + z.cleanAir);
    put(i, sup, -z.ez * z.supply);
    put(i, n + 3, z.emission);
    put(ret, i, back > 0 ? -(z.supply - z.exhaust) / back : 0);
  });
  put(ret, ret, 1);
  put(mix, mix, vs);
  put(mix, ret, -(vs - vo) * (1 - b.removal.return));
  put(mix, n + 3, vo * (1 - b.removal.outdoorAir) * b.outdoorConcentration);
  put(sup, sup, 1);
  put(sup, mix, -(1 - b.removal.supply));
  put(sup, n + 3, b.supplyEmission / vs);
  for (let c = 0; c < n + 3; c += 1) {
    let p = c;
    for (let r = c + 1; r < n + 3; r += 1) if (Math.abs(rows[r]?.[c] ?? 0) > Math.abs(rows[p]?.[c] ?? 0)) p = r;
    [rows[c], rows[p]] = [rows[p] as number[], rows[c] as number[]];
    const pivot = rows[c] as number[];
    const d = pivot[c] as number;
    for (let k = 0; k <= n + 3; k += 1) pivot[k] = (pivot[k] as number) / d;
    rows.forEach((row, r) => {
      const f = row[c] as number;
      if (r !== c && f !== 0) for (let k = 0; k <= n + 3; k += 1) row[k] = (row[k] as number) - f * (pivot[k] as number);
    });
  }
  return rows.map((row) => row[n + 3] as number);
}

describe("the balance", () => {
  it("one zone by hand: 10 + 600 / (0.8 × 100) = 17.5 with no cleaning", () => {
    const b: BalanceInput = { zones: [zone(400, 600, { ez: 0.8 })], outdoorConcentration: 10, removal: NO_REMOVAL, supplyEmission: 0 };
    expect(solveBalance(b, 100)?.zones[0]).toBeCloseTo(17.5, 10);
  });

  it("one zone by hand with half the return air's contaminant removed", () => {
    // Ez = 1: 400·C = 600 + 400·Cs and Cs = (100·10 + 300·0.5·C) / 400, so 250·C = 1,600 and C = 6.4.
    const b: BalanceInput = { zones: [zone(400, 600)], outdoorConcentration: 10, removal: { ...NO_REMOVAL, return: 0.5 }, supplyEmission: 0 };
    expect(solveBalance(b, 100)?.zones[0]).toBeCloseTo(6.4, 10);
  });

  it("reproduces the published classroom example: Trane IAQ-WPR001B-EN, May 2026, pages 7 to 10", () => {
    // 59.2 µg/h·m² over 92.9 m², Ez 0.8, 125 cfm outdoors at 3.71 µg/m³ on top of 1,000 cfm recirculated.
    const at = (supply: number) => solveBalance({ zones: [zone(cfmToM3h(1125), 92.9 * 59.2, { ez: 0.8 })], outdoorConcentration: 3.71, removal: { ...NO_REMOVAL, supply }, supplyEmission: 0 }, cfmToM3h(125))?.zones[0];
    expect(at(0)).toBeCloseTo(36.08, 1);
    expect(at(0.6)).toBeCloseTo(5.84, 2);
    expect(at(0.2)).toBeCloseTo(13.59, 1);
  });

  const system: BalanceInput = {
    zones: [zone(900, 4000, { ez: 0.8, exhaust: 100 }), zone(2100, 1500, { cleanAir: 250 })],
    outdoorConcentration: 6,
    removal: { outdoorAir: 0.1, return: 0.35, supply: 0.2 },
    supplyEmission: 120,
  };

  it("two recirculating zones agree with the whole system solved another way", () => {
    for (const vo of [100, 400, 1200, 3000]) {
      const mine = solveBalance(system, vo);
      const full = fullSolution(system, vo);
      expect(mine?.zones[0]).toBeCloseTo(full[0] as number, 9);
      expect(mine?.zones[1]).toBeCloseTo(full[1] as number, 9);
      expect(mine?.return).toBeCloseTo(full[2] as number, 9);
      expect(mine?.supply).toBeCloseTo(full[4] as number, 9);
    }
  });

  it("conserves the contaminant: with Ez 1, what comes in and is given off leaves or is caught", () => {
    const b: BalanceInput = { ...system, zones: system.zones.map((z) => ({ ...z, ez: 1 })) };
    const vo = 500;
    const r = solveBalance(b, vo);
    if (!r) throw new Error("no solution");
    const [z0, z1] = r.zones as [number, number];
    const mixed = (vo * 0.9 * 6 + 2500 * 0.65 * r.return) / 3000;
    const into = vo * 6 + 4000 + 1500 + 120;
    const caught = vo * 0.1 * 6 + 2500 * 0.35 * r.return + 3000 * 0.2 * mixed + 250 * z1;
    // 100 exhausted from the first zone, and the rest of the outdoor air relieved from the return.
    expect(caught + 100 * z0 + (vo - 100) * r.return).toBeCloseTo(into, 6);
  });

  it("100% outdoor air keeps one zone's contaminant out of the other", () => {
    const b = (emission: number): BalanceInput => ({ zones: [zone(1000, emission), zone(1000, 500)], outdoorConcentration: 4, removal: NO_REMOVAL, supplyEmission: 0 });
    expect(solveBalance(b(9000), 2000)?.zones[1]).toBeCloseTo(4.5, 10);
    expect(solveBalance(b(0), 2000)?.zones[1]).toBeCloseTo(4.5, 10);
    expect(solveBalance(b(9000), 1000)?.zones[1]).toBeGreaterThan(5);
  });

  it("gives the outdoor level when nothing indoors gives it off", () => {
    const b: BalanceInput = { zones: [zone(900, 0, { ez: 0.8, exhaust: 100 }), zone(2100, 0)], outdoorConcentration: 6, removal: NO_REMOVAL, supplyEmission: 0 };
    for (const c of solveBalance(b, 400)?.zones ?? []) expect(c).toBeCloseTo(6, 10);
  });

  it("never rises when any cleaning is added", () => {
    const base = solveBalance({ ...system, removal: NO_REMOVAL, zones: system.zones.map((z) => ({ ...z, cleanAir: 0 })) }, 400);
    let last = base?.zones ?? [];
    for (const step of [0.1, 0.3, 0.6, 0.9, 1]) {
      for (const where of ["outdoorAir", "return", "supply"] as const) {
        const one = solveBalance({ ...system, removal: { ...NO_REMOVAL, [where]: step }, zones: system.zones.map((z) => ({ ...z, cleanAir: 0 })) }, 400);
        one?.zones.forEach((c, i) => expect(c).toBeLessThanOrEqual((base?.zones[i] ?? 0) + 1e-9));
      }
      const all = solveBalance({ ...system, removal: { outdoorAir: step, return: step, supply: step }, zones: system.zones.map((z) => ({ ...z, cleanAir: step * 500 })) }, 400)?.zones ?? [];
      all.forEach((c, i) => expect(c).toBeLessThanOrEqual((last[i] ?? 0) + 1e-9));
      last = all;
    }
  });

  it("has no steady state when nothing takes the contaminant away", () => {
    expect(solveBalance({ zones: [zone(400, 1)], outdoorConcentration: 0, removal: NO_REMOVAL, supplyEmission: 0 }, 0)).toBeNull();
  });

  it("finds the crossing: at the least outdoor air the highest zone is exactly on the target", () => {
    const bare: BalanceInput = { ...system, removal: NO_REMOVAL, supplyEmission: 0, zones: system.zones.map((z) => ({ ...z, cleanAir: 0 })) };
    const light: BalanceInput = { ...bare, removal: { outdoorAir: 0, return: 0.1, supply: 0.05 } };
    const peak = (b: BalanceInput, vo: number): number => Math.max(...(solveBalance(b, vo)?.zones ?? []));
    const target = peak(bare, 1500);
    const r = outdoorAirFor(light, target, 100, 3000);
    expect(r).toMatchObject({ max: 3000, zone: 0 });
    expect(r.min).toBeGreaterThan(100);
    expect(r.min).toBeLessThan(1500);
    expect(peak(light, r.min ?? 0)).toBeCloseTo(target, 6);
    expect(peak(light, (r.min ?? 0) - 1)).toBeGreaterThan(target);
  });
});

describe("units", () => {
  it("relates mass and volume by molar mass at 25 °C", () => {
    expect(emissionFactor("mg/h", "ug/m3", null)).toBe(1000);
    // 1 mg/h of ozone (48 g/mol) is 24.45/48 mL/h: 0.509 ppm·m³/h, 509 ppb·m³/h.
    expect(emissionFactor("mg/h", "ppb", 48)).toBeCloseTo((MOLAR_VOLUME_L / 48) * 1000, 9);
    // 0.0050 L/s of CO2 is 18 L/h, or 18,000 ppm·m³/h.
    expect((emissionFactor("L/s", "ppm", 44.01) ?? 0) * 0.005).toBeCloseTo(18_000, 6);
    expect(emissionFactor("cfm", "ug/m3", null)).toBeNull();
  });
});

const src = "Made up for this test";
const formaldehyde = { id: "formaldehyde", outdoor: { value: 4, source: src }, perArea: { value: 60, unit: "ug/h/m2" as const, source: src } };
const co2 = { id: "co2", outdoor: { value: 420, source: src }, perPerson: { value: 0.005, unit: "L/s" as const, source: src } };
const bed = { id: "bed", name: "Sorbent bed", position: "supply" as const, removal: [{ contaminant: "formaldehyde", fraction: 0.5, endOfLife: 0.3, test: { method: "ASHRAE 145.2", conditions: "1,000 cfm", source: src } }], ozone: { mgPerHour: 0, source: src } };
const ionizer = { id: "ionizer", name: "Ionizer", position: "supply" as const, removal: [{ contaminant: "formaldehyde", fraction: 0.9 }] };
const base: IaqDesignInput = {
  system: "RTU-1",
  zones: [
    { id: "a", name: "Classroom A", people: 25, areaFt2: 1000, supplyCfm: 1000 },
    { id: "b", name: "Classroom B", people: 20, areaFt2: 800, supplyCfm: 1000 },
  ],
  codeOutdoorAirCfm: 700,
  outdoorAirCfm: 350,
  contaminants: [formaldehyde, co2],
};
const run = (over: Partial<IaqDesignInput> = {}): IaqResult => indoorAirQualityOf(null, iaqDesignSchema.parse({ ...base, ...over }));
const words = (r: IaqResult): string => [...r.issues.map((i) => i.message), ...r.notes].join(" ");

describe("test 1: equivalence to the 403.3 rate", () => {
  it("with no cleaning the least outdoor air is the 403.3 rate itself", () => {
    const r = run();
    expect(r.equivalence.outcome).toBe("fails");
    expect(r.equivalence.lowestOutdoorAirCfm).toBeCloseTo(700, 6);
    expect(r.equivalence.setBy).toBe("Formaldehyde in Classroom A");
    expect(run({ outdoorAirCfm: 700 }).equivalence.outcome).toBe("passes");
    // A rise that three figures don't show is printed with more.
    expect(run({ outdoorAirCfm: 699.9 }).equivalence.text).toMatch(/^Does not pass: Formaldehyde rises from (\d+\.\d{4}) to (?!\1)\d+\.\d{4} µg\/m³\.$/);
  });

  it("passes with a tested cleaner, at its end-of-life removal", () => {
    const r = run({ cleaners: [bed] });
    expect(r.equivalence.outcome).toBe("passes");
    expect(r.equivalence.text).toBe("Passes the test with these inputs");
    expect(r.contaminants[0]?.credit.supply).toBeCloseTo(0.3, 12);
    // Against a higher 403.3 rate the cleaning can't carry it all, and the least outdoor air is a real crossing.
    const least = run({ cleaners: [bed], codeOutdoorAirCfm: 1200 }).equivalence.lowestOutdoorAirCfm ?? 0;
    expect(least).toBeGreaterThan(100);
    expect(least).toBeLessThan(1200);
    const at = run({ cleaners: [bed], codeOutdoorAirCfm: 1200, outdoorAirCfm: least });
    expect(at.contaminants[0]?.atProposed?.peak).toBeCloseTo(at.contaminants[0]?.atCodeRate?.peak ?? 0, 6);
  });

  it("doesn't offer no outdoor air as an answer when the cleaning covers the whole list", () => {
    const r = run({ cleaners: [bed] });
    expect(r.equivalence).toMatchObject({ outcome: "passes", lowestOutdoorAirCfm: 0, setBy: null });
    expect(words(r)).toContain("sets no least outdoor air");
  });

  it("gives an untested ionizer no credit, and says so", () => {
    const [without, withIt] = [run(), run({ cleaners: [ionizer] })];
    expect(withIt.contaminants[0]?.atProposed).toEqual(without.contaminants[0]?.atProposed);
    expect(withIt.equivalence.outcome).toBe("fails");
    expect(words(withIt)).toContain("Ionizer claims to remove Formaldehyde but gives no test, so it gets no credit for it.");
    expect(words(withIt)).toContain("Only outdoor air, or a CO2 removal device with test data, lowers CO2.");
    expect(withIt.cleaners[0]).toMatchObject({ contaminant: "Formaldehyde", claimed: "90%", credited: "No credit: a claim with no test" });
  });

  it("reports a cleaner with several claims once, and one with no data at all", () => {
    const many = run({ cleaners: [{ ...ionizer, removal: [{ contaminant: "formaldehyde", fraction: 0.9 }, { contaminant: "co2", fraction: 0.5 }] }, { id: "lamp", name: "UV lamp", position: "supply" }] });
    const said = many.issues.map((i) => i.message);
    expect(said.filter((m) => m.startsWith("Ionizer"))).toEqual(["Ionizer claims to remove Formaldehyde and Carbon dioxide but gives no test, so it gets no credit for them."]);
    expect(said).toContain("UV lamp has no test data for any contaminant, so it gets no credit.");
    expect(many.contaminants[1]?.credit.supply).toBe(0);
  });

  it("names no airflow as the least while an input is missing", () => {
    const r = run({ cleaners: [ionizer] });
    expect(r.equivalence).toMatchObject({ lowestOutdoorAirCfm: null, setBy: null, contaminant: "Formaldehyde", zone: "Classroom A", leastText: "The least outdoor air can't be worked out until the missing inputs are given." });
    expect(run().equivalence.leastText).toBe("Least outdoor air that passes: 700 cfm, set by Formaldehyde in Classroom A.");
    const ozone = { id: "ozone", outdoor: { value: 30, source: src }, perArea: { value: 0, unit: "ug/h/m2" as const, source: src } };
    const makes = run({ contaminants: [formaldehyde, ozone], cleaners: [{ ...bed, ozone: { mgPerHour: 50, source: src } }] });
    expect(makes.equivalence.leastText).toBe("No outdoor airflow passes every contaminant. Ozone in Classroom A stops it.");
  });

  it("can't pass while a cleaner's ozone is unknown, or while ozone it makes isn't listed", () => {
    const { ozone: _ozone, ...unknown } = bed;
    const r = run({ cleaners: [unknown] });
    expect(r.equivalence.outcome).toBe("cannot_show");
    expect(r.equivalence.text).toBe("Can't be shown: missing the ozone given off by Sorbent bed");
    const makes = run({ cleaners: [{ ...bed, ozone: { mgPerHour: 5, source: src } }] });
    expect(makes.equivalence.outcome).toBe("cannot_show");
    expect(makes.equivalence.text).toContain("ozone in the contaminant list: Sorbent bed gives it off");
  });

  it("counts the ozone a cleaner makes against it", () => {
    const ozone = { id: "ozone", outdoor: { value: 30, source: src }, perArea: { value: 0, unit: "ug/h/m2" as const, source: src } };
    const at = (mgPerHour: number) => run({ contaminants: [formaldehyde, co2, ozone], cleaners: [{ ...bed, ozone: { mgPerHour, source: src } }] });
    expect(at(0).equivalence.outcome).toBe("passes");
    expect(at(50).equivalence.outcome).toBe("fails");
    // Ez 1 and no removal: the outdoor level plus 50 mg/h over 350 cfm of outdoor air.
    expect(at(50).contaminants[2]?.atProposed?.peak).toBeCloseTo(30 + (50 * 1000 * MOLAR_VOLUME_L) / 48 / cfmToM3h(350), 6);
    expect(at(50).equivalence.lowestOutdoorAirCfm).toBeNull();
  });

  it("reports CO2 beside the test and warns that it rises; counted, it can't pass", () => {
    const r = run({ cleaners: [bed] });
    expect(r.contaminants[1]).toMatchObject({ id: "co2", role: "indicator", equivalence: null });
    // Room A: 420 + the mixed return above it. 45 people × 18,000 over 350 cfm is the return's rise.
    expect(r.contaminants[1]?.atProposed?.return).toBeCloseTo(420 + (45 * 18_000) / cfmToM3h(350), 6);
    expect(words(r)).toMatch(/Carbon dioxide rises from [\d,]+ to [\d,]+ ppm .* If the code official counts it as a contaminant, the test does not pass\./);
    const counted = run({ cleaners: [bed], contaminants: [formaldehyde, { ...co2, role: "test" }] });
    expect(counted.equivalence.outcome).toBe("fails");
    expect(counted.equivalence).toMatchObject({ contaminant: "Carbon dioxide", zone: "Classroom A" });
    expect(counted.equivalence.lowestOutdoorAirCfm).toBeCloseTo(700, 6);
  });

  it("says what is missing instead of taking it as zero", () => {
    expect(run({ cleaners: [bed], contaminants: [{ id: "formaldehyde", perArea: formaldehyde.perArea }] }).equivalence.text).toBe("Can't be shown: missing the outdoor level of Formaldehyde");
    expect(run({ cleaners: [bed], contaminants: [{ id: "formaldehyde", outdoor: formaldehyde.outdoor }] }).equivalence.text).toBe("Can't be shown: missing how much Formaldehyde the people and rooms give off (0 needs a source too)");
    const { codeOutdoorAirCfm: _code, ...noRate } = base;
    expect(indoorAirQualityOf(null, iaqDesignSchema.parse(noRate)).equivalence.text).toBe("Can't be shown: missing the outdoor air required by 403.3");
    expect(run({ contaminants: [co2] }).equivalence.text).toContain("a contaminant to test");
    expect(run({ contaminants: [{ id: "voc", name: "Some VOC", unit: "ppb", outdoor: { value: 1, source: src }, perPerson: { value: 3, unit: "ug/h", source: src } }] }).equivalence.text).toContain("the molar mass of Some VOC");
  });

  it("works out the least outdoor air before any is proposed", () => {
    const { outdoorAirCfm: _vo, ...open } = { ...base, codeOutdoorAirCfm: 1200 };
    const r = indoorAirQualityOf(null, iaqDesignSchema.parse({ ...open, cleaners: [bed] }));
    expect(r.equivalence.outcome).toBe("cannot_show");
    expect(r.equivalence.lowestOutdoorAirCfm).toBeCloseTo(run({ cleaners: [bed], codeOutdoorAirCfm: 1200 }).equivalence.lowestOutdoorAirCfm ?? 0, 9);
  });

  it("refuses airflows that can't happen, and keeps the least outdoor air at the zone exhaust", () => {
    const zones = (exhaustCfm: number) => [{ id: "a", name: "Classroom A", people: 25, areaFt2: 1000, supplyCfm: 1000, exhaustCfm }];
    expect(run({ zones: zones(1200) }).equivalence.text).toContain("the source of the air exhausted from Classroom A");
    expect(run({ zones: zones(400) }).equivalence.text).toContain("makeup for the exhaust: the proposed outdoor air is 350 cfm and 400 cfm is exhausted");
    const strong = { ...bed, removal: [{ contaminant: "formaldehyde", fraction: 0.95, test: bed.removal[0]?.test ?? { method: src, conditions: src, source: src } }] };
    expect(run({ zones: zones(340), cleaners: [strong] }).equivalence).toMatchObject({ outcome: "passes", lowestOutdoorAirCfm: 340, setBy: "makeup for the zone exhaust" });
  });

  it("says when a zone rises although the highest one doesn't", () => {
    // A room cleaner only in Classroom A: the peak falls there and Classroom B still rises.
    const hepa = { id: "hepa", name: "Room unit", position: "room" as const, zone: "a", removal: [{ contaminant: "formaldehyde", cleanAirCfm: 900, test: { method: "AHAM AC-4", conditions: "High speed", source: src } }], ozone: { mgPerHour: 0, source: src } };
    const r = run({ cleaners: [hepa], outdoorAirCfm: 600, contaminants: [{ ...formaldehyde, sources: [{ zone: "a", value: 9000, unit: "ug/h", source: src }] }, co2] });
    expect(r.equivalence.outcome).toBe("passes");
    expect(r.contaminants[0]?.zonesAbove).toEqual([]);
    const lop = run({ cleaners: [{ ...hepa, removal: [{ contaminant: "formaldehyde", cleanAirCfm: 40, test: hepa.removal[0]?.test ?? { method: src, conditions: src, source: src } }] }], outdoorAirCfm: 650 });
    expect(lop.equivalence.outcome).toBe("passes");
    expect(lop.contaminants[0]?.zonesAbove).toEqual(["Classroom B"]);
    expect(words(lop)).toContain("Classroom B is higher than it would be");
  });
});

/** The published example's inputs (Trane IAQ-WPR001B-EN, Table 3): outdoor µg/m³ and µg/h·m² given off. */
const PUBLISHED: Readonly<Record<string, readonly [number, number]>> = {
  acetaldehyde: [1.77, 16.5], acetone: [5.7, 37.7], benzene: [3.83, 0.21], dichloromethane: [0, 1.18], formaldehyde: [3.71, 59.2],
  naphthalene: [2.1, 0.38], phenol: [2.31, 6.25], tetrachloroethylene: [4.07, 0.14], toluene: [4.15, 3.84], xylene: [2.61, 3.13],
  carbon_monoxide: [0.00098, 0], pm25: [5.7, 0], ozone: [1.2, 0],
};
const REMOVED: Readonly<Record<string, number>> = { acetaldehyde: 0.45, acetone: 0.45, benzene: 0.8, dichloromethane: 0.55, formaldehyde: 0.6, naphthalene: 0.55, phenol: 0.55, tetrachloroethylene: 0.55, toluene: 0.8, xylene: 0.25, carbon_monoxide: 0.25, pm25: 0.1, ozone: 0.25 };
const published = (over: Partial<IaqDesignInput> = {}): IaqResult =>
  indoorAirQualityOf(null, iaqDesignSchema.parse({
    system: "Classroom unit",
    zones: [{ id: "c", name: "Classroom", people: 25, areaFt2: 1000, supplyCfm: 1125, ez: 0.8 }],
    codeOutdoorAirCfm: 463, outdoorAirCfm: 125,
    contaminants: Object.entries(PUBLISHED).map(([id, [out, area]]) => ({ id, outdoor: { value: out, source: src }, perArea: { value: area, unit: "ug/h/m2", source: src } })),
    iaqProcedure: { edition: "ashrae_62_1_2025" },
    ...over,
  }));
const media = (endOfLife?: number) => ({ id: "media", name: "Gas media", position: "supply" as const, removal: Object.entries(REMOVED).map(([contaminant, fraction]) => ({ contaminant, fraction, ...(contaminant === "formaldehyde" && endOfLife !== undefined ? { endOfLife } : {}), test: { method: "ASHRAE 145.2", conditions: src, source: src } })), ozone: { mgPerHour: 0, source: src } });

describe("test 2: the ASHRAE 62.1 IAQ procedure", () => {
  it("fails the published example without cleaning on the same compounds and mixture", () => {
    const r = published();
    expect(r.iaqProcedure?.outcome).toBe("fails");
    const peak = (id: string) => r.contaminants.find((c) => c.id === id)?.atProposed?.peak ?? 0;
    // Table 4 of the example.
    for (const [id, value] of [["acetaldehyde", 10.79], ["acetone", 26.32], ["benzene", 3.95], ["formaldehyde", 36.08], ["phenol", 5.73], ["toluene", 6.25], ["xylene", 4.32]] as const) expect(Math.abs(peak(id) - value)).toBeLessThan(0.02);
    expect(r.contaminants.filter((c) => c.limit?.outcome === "fails").map((c) => c.id)).toEqual(["benzene", "formaldehyde"]);
    // Table 5: 0.103, 1.196 and 0.025.
    expect(r.iaqProcedure?.mixtures.map((m) => [m.id, m.outcome])).toEqual([["upper_respiratory", "passes"], ["eye", "fails"], ["central_nervous", "passes"]]);
    expect(r.iaqProcedure?.mixtures[0]?.sum).toBeCloseTo(0.103, 3);
    expect(r.iaqProcedure?.mixtures[1]?.sum).toBeCloseTo(1.196, 2);
    expect(r.iaqProcedure?.mixtures[2]?.sum).toBeCloseTo(0.025, 3);
    expect(words(r)).toContain("The outdoor level of Benzene, 3.83 µg/m³, is already over its limit of 3.");
  });

  it("needs the end-of-life removal of formaldehyde under the 2025 edition, then passes the example's with it", () => {
    const fresh = published({ cleaners: [media()] });
    expect(fresh.iaqProcedure?.outcome).toBe("cannot_show");
    expect(fresh.iaqProcedure?.text).toBe("Can't be shown: missing the end-of-life removal of Formaldehyde by Gas media, which ASHRAE 62.1-2025 asks for");
    const worn = published({ cleaners: [media(0.2)] });
    expect(worn.iaqProcedure?.outcome).toBe("passes");
    expect(worn.contaminants.find((c) => c.id === "formaldehyde")?.atProposed?.peak).toBeCloseTo(13.59, 1);
    expect(worn.iaqProcedure?.mixtures[1]?.sum).toBeCloseTo(0.434, 2);
    expect(published({ cleaners: [media()], iaqProcedure: { edition: "ashrae_62_1_2022" } }).iaqProcedure?.text).toBe("Can't be shown: missing 1,1,1-trichloroethane, which ASHRAE 62.1-2022 lists");
  });

  it("never passes on part of the edition's list, and doesn't change the other test", () => {
    const some = run({ cleaners: [{ ...bed }], iaqProcedure: { edition: "ashrae_62_1_2025" } });
    expect(some.iaqProcedure?.outcome).toBe("cannot_show");
    expect(some.iaqProcedure?.text).toContain("Acetaldehyde, Acetone, Benzene");
    expect(some.equivalence).toEqual(run({ cleaners: [bed] }).equivalence);
    expect(run({ cleaners: [bed] }).iaqProcedure).toBeNull();
  });

  it("asks for ammonia only where animals are kept", () => {
    expect(published({ cleaners: [media(0.2)], iaqProcedure: { edition: "ashrae_62_1_2025", animals: true } }).iaqProcedure?.text).toBe("Can't be shown: missing Ammonia, which ASHRAE 62.1-2025 lists");
  });

  it("uses a project's own limit only where it is lower", () => {
    const own = (value: number) => run({ contaminants: [{ ...formaldehyde, limit: { value, source: "Owner's standard" } }], iaqProcedure: { edition: "ashrae_62_1_2025" } }).contaminants[0]?.limit;
    expect(own(20)).toMatchObject({ value: 20, authority: "Owner's standard" });
    expect(own(90)).toMatchObject({ value: 33 });
  });

  it("keeps each edition's limits apart, cited and not verified", () => {
    const value = (edition: keyof typeof IAQP_LIMIT_SETS, id: string) => IAQP_LIMIT_SETS[edition].limits.find((l) => l.contaminant === id)?.limit;
    expect(["phenol", "acetone", "toluene", "pm25", "trichloroethane_111"].map((id) => [value("ashrae_62_1_2022", id), value("ashrae_62_1_2025", id)])).toEqual([[10, 70], [1200, 120_000], [300, 420], [12, 9], [1000, undefined]]);
    for (const set of Object.values(IAQP_LIMIT_SETS)) {
      expect(set.limitsCite.verified).toBe(false);
      expect(set.source.length).toBeGreaterThan(20);
    }
  });
});

describe("what the report says", () => {
  it("always says the code official has to accept it, and never says a design complies", () => {
    for (const r of [run(), run({ cleaners: [bed] }), published({ cleaners: [media(0.2)] })]) {
      expect(r.notes[0]).toMatch(/^The code official has to accept/);
      expect(JSON.stringify(r)).not.toMatch(/\bcompl(y|ies|iant|iance)\b/i);
    }
  });

  it("refuses inputs that contradict each other, in words", () => {
    const problems = (over: object): string => {
      const parsed = iaqDesignSchema.safeParse({ ...base, ...over });
      return parsed.success ? "" : parsed.error.issues.map((i) => i.message).join(" ");
    };
    expect(problems({ unitId: "rtu" })).toContain("Give unitId to read a unit from the model, or zones to state them by hand, not both");
    expect(problems({ contaminants: [{ id: "mystery" }] })).toContain("Give it a name and a unit");
    expect(problems({ contaminants: [formaldehyde, formaldehyde] })).toContain('Contaminant "formaldehyde" is listed twice');
    expect(problems({ cleaners: [{ ...bed, position: "room" }] })).toContain("Say which zone");
    expect(problems({ cleaners: [{ ...bed, removal: [{ contaminant: "formaldehyde", cleanAirCfm: 100 }] }] })).toContain("give the fraction of formaldehyde removed in one pass");
  });

  it("evaluates a plain system without a schema or a model", () => {
    const design = iaqDesignSchema.parse(base);
    expect(evaluateIaq(design, { label: "RTU-1", zones: design.zones ?? [], outdoorAirCfm: 350, codeOutdoorAirCfm: 700 }).equivalence.outcome).toBe("fails");
  });
});
