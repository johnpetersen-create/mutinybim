/**
 * @jest-environment node
 *
 * `struct.asce7_seismic_base_shear` (#2318) through the real registry
 * (`runPackCalc`) with the first-party set in force, and its live block on a
 * sheet. Each case is worked by hand in its comment; the inputs are synthetic,
 * not a project's. Coefficients come with a source, as the calc requires; a
 * missing source or input is refused, and a missing optional input leaves its
 * value null ("not checked"), never zero.
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { ASCE7_22_ELF_EQ, SEISMIC_BASE_SHEAR_CALC, SEISMIC_BASE_SHEAR_INPUTS_NOTE, SEISMIC_BASE_SHEAR_METHOD_NOTE, SEISMIC_BASE_SHEAR_REFERENCES, seismicBaseShearSheetSpec } from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic test value";
const s = (value: number) => ({ value, source: SRC });

type Run = Extract<ReturnType<typeof runPackCalc>, { ok: true }>["run"];
function run(calc: string, inputs: unknown): Run {
  const r = runPackCalc(SET, { calc, inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
function refused(calc: string, inputs: unknown): string {
  const r = runPackCalc(SET, { calc, inputs });
  if (r.ok) throw new Error(`${calc} ran on inputs it should refuse`);
  return r.reason;
}
const value = (r: Run, key: string) => r.values.find((v) => v.key === key)?.value;
const unit = (r: Run, key: string) => r.values.find((v) => v.key === key)?.unit;

describe("struct.asce7_seismic_base_shear (ASCE 7-22 §12.8)", () => {
  const BASE = { sds_g: s(1.0), sd1_g: s(0.6), s1_g: s(0.5), tl_s: s(8), r: s(8), ie: s(1.0), hn_ft: 60, ct: s(0.02), x: s(0.75), w_kip: 2000 };

  it("Eq. 12.8-3 governs: hand check", () => {
    // Ta = 0.02 × 60^0.75 = 0.02 × 21.558 = 0.43116 s (T = Ta, no computed period).
    // Cs = SDS/(R/Ie) = 1.0/8 = 0.125. Upper (T ≤ TL = 8 s): SD1/(T·R/Ie) = 0.6/(0.43116 × 8) = 0.17395.
    // Lower: max(0.044 × 1.0 × 1.0, 0.01) = 0.044; S1 = 0.5 < 0.6g so Eq. 12.8-7 does not apply.
    // Cs = 0.125, V = 0.125 × 2000 = 250 kip.
    const r = run("struct.asce7_seismic_base_shear", BASE);
    expect(value(r, "ta")).toBeCloseTo(0.4312, 4);
    expect(value(r, "cs_sds")).toBe(0.125);
    expect(value(r, "cs_max")).toBeCloseTo(0.17395, 5);
    expect(value(r, "cs_min")).toBe(0.044);
    expect(value(r, "cs_min_s1")).toBe("not applicable (S1 < 0.6g)");
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-3");
    expect([value(r, "base_shear"), unit(r, "base_shear")]).toEqual([250, "kip"]);
    expect(r.values.find((v) => v.key === "base_shear")?.cite[0]?.text).toBe("ASCE 7-22 §12.8.1, Eq. 12.8-1: seismic base shear V = Cs·W");
    // Every coefficient is cited back with the source it was given with.
    expect(r.citations.some((c) => c.detail === "R = 8" && c.clause === SRC)).toBe(true);
    // Every run says which inputs it took on trust and what to compare the result with.
    expect(r.issues.some((i) => i.severity === "info" && i.message === SEISMIC_BASE_SHEAR_INPUTS_NOTE)).toBe(true);
  });

  it("the period limit governs (Eq. 12.8-4) for a taller building: hand check", () => {
    // hn = 200 ft: Ta = 0.02 × 200^0.75 = 0.02 × 53.183 = 1.06366 s; SD1/(T·R/Ie) = 0.6/(1.06366 × 8) = 0.070511 < 0.125.
    // V = 0.070511 × 2000 = 141.02 kip.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, hn_ft: 200 });
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-4");
    expect(value(r, "cs")).toBeCloseTo(0.070511, 5);
    expect(value(r, "base_shear")).toBeCloseTo(141.02, 2);
  });

  it("beyond TL the long-period limit (Eq. 12.8-5) governs: hand check", () => {
    // TL = 1 s < T = 1.06366 s: SD1·TL/(T²·R/Ie) = 0.6 × 1/(1.06366² × 8) = 0.066291.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, hn_ft: 200, tl_s: s(1) });
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-5");
    expect(value(r, "cs")).toBeCloseTo(0.066291, 5);
  });

  it("the minimum (Eq. 12.8-6) governs when the period limit falls below it: hand check", () => {
    // SD1 = 0.2, hn = 200: upper limit 0.2/(1.06366 × 8) = 0.023504 < 0.044·SDS·Ie = 0.044, so Cs = 0.044, V = 88 kip.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, sd1_g: s(0.2), hn_ft: 200 });
    expect(value(r, "cs_max")).toBeCloseTo(0.023504, 5);
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-6");
    expect(value(r, "cs")).toBe(0.044);
    expect(value(r, "base_shear")).toBe(88);
  });

  it("the S1 floor (Eq. 12.8-7) governs where S1 ≥ 0.6g: hand check", () => {
    // S1 = 0.75g: 0.5 × 0.75/8 = 0.046875 > 0.044. V = 0.046875 × 2000 = 93.75 kip.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, sd1_g: s(0.2), hn_ft: 200, s1_g: s(0.75) });
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-7");
    expect(value(r, "cs")).toBe(0.046875);
    expect(value(r, "base_shear")).toBe(93.75);
  });

  it("a computed period is capped at Cu·Ta", () => {
    // Cu·Ta = 1.4 × 0.43116 = 0.60363 s < the computed 1.0 s, so T = 0.60363 s.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, t_computed_s: 1.0, cu: s(1.4) });
    expect(value(r, "t")).toBeCloseTo(0.6036, 4);
    const below = run("struct.asce7_seismic_base_shear", { ...BASE, t_computed_s: 0.5, cu: s(1.4) });
    expect(value(below, "t")).toBe(0.5);
  });

  it("without S1 the S1 floor is not checked: null and a warning, never a pass", () => {
    const { s1_g: _drop, ...noS1 } = BASE;
    const r = run("struct.asce7_seismic_base_shear", noS1);
    expect(value(r, "cs_min_s1")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: S1 was not given"))).toBe(true);
  });

  it("refuses missing inputs, a coefficient with no source, and a computed period without Cu", () => {
    const { w_kip: _w, ...noWeight } = BASE;
    expect(refused("struct.asce7_seismic_base_shear", noWeight)).toContain("w_kip");
    expect(refused("struct.asce7_seismic_base_shear", { ...BASE, r: 8 })).toContain("r");
    expect(refused("struct.asce7_seismic_base_shear", { ...BASE, r: { value: 8, source: "" } })).toContain("Say where this value came from");
    expect(refused("struct.asce7_seismic_base_shear", { ...BASE, t_computed_s: 1.0 })).toContain("needs Cu");
  });
});

describe("its reference cases", () => {
  it("covers each way Cs is set that the cases reach, and is pinned to the calc version", () => {
    expect(SEISMIC_BASE_SHEAR_CALC.references).toEqual(SEISMIC_BASE_SHEAR_REFERENCES);
    expect(SEISMIC_BASE_SHEAR_REFERENCES.map((c) => c.expect.cs_governs?.value)).toEqual(["Eq. 12.8-3", "Eq. 12.8-4", "Eq. 12.8-7"]);
    for (const c of SEISMIC_BASE_SHEAR_REFERENCES) {
      expect(c.version).toBe(SEISMIC_BASE_SHEAR_CALC.info.version);
      expect(c.source.kind).toBe("hand");
    }
  });
});

describe("the live block", () => {
  const SRC = "synthetic test value";
  const OPTIONS = {
    sds_g: 1.0, sds_g_source: SRC, sd1_g: 0.6, sd1_g_source: SRC, s1_g: 0.5, s1_g_source: SRC, tl_s: 8, tl_s_source: SRC,
    r: 8, r_source: "ASCE 7-22 Table 12.2-1 (example)", ie: 1, ie_source: SRC, ct: 0.02, ct_source: SRC, x: 0.75, x_source: SRC,
    hn_ft: 200, w_kip: 2000, mark: "Test frame",
  };

  it("prints the period, each limit on Cs with the one that sets it, and V = Cs x W as a step", () => {
    const spec = seismicBaseShearSheetSpec({ options: OPTIONS });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Seismic base shear, equivalent lateral force — Test frame");
    const input = (key: string) => spec.inputs.find((i) => i.key === key);
    // Same hand case as above: T = 1.0637 s, Cs = 0.070511 (Eq. 12.8-4), V = 141.02 kip.
    expect(input("t")?.bind).toEqual({ from: "typed", value: 0.02 * 200 ** 0.75 });
    expect(input("cs")?.basis).toBe("Method 2, Eq. 12.8-4 sets it: Cs = 0.0705113");
    expect(input("cs")?.bind).toEqual({ from: "typed", value: 0.6 / (0.02 * 200 ** 0.75 * 8) });
    expect(input("r")?.basis).toBe("ASCE 7-22 Table 12.2-1 (example)");
    expect(spec.steps).toEqual([{ key: "base_shear", label: "V = Cs x W", formula: "{cs} * {w}", unit: "kip" }]);
    expect(spec.result.key).toBe("base_shear");
    const rows = spec.sections?.[0]?.rows ?? [];
    expect(rows.map((r) => [r[0], r[3]])).toEqual([["Eq. 12.8-3", ""], ["Eq. 12.8-4", "SETS Cs"], ["Eq. 12.8-6", ""], ["Eq. 12.8-7", ""]]);
    expect(rows[3]?.[2]).toBe("not applicable (S1 below 0.6g)");
    expect(spec.citations.some((c) => c.note === SEISMIC_BASE_SHEAR_INPUTS_NOTE)).toBe(true);
  });

  it("retains every period coefficient and the governing S1 value with independent sources", () => {
    const options = {
      ...OPTIONS, ct_source: "Ct source", x_source: "x source", cu: 1.4, cu_source: "Cu source",
      t_computed_s: 3, sd1_g: 0.2, s1_g: 0.75, s1_g_source: "S1 source",
    };
    const spec = seismicBaseShearSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    for (const [key, given, basis] of [
      ["ct", 0.02, "Ct source"], ["x", 0.75, "x source"], ["cu", 1.4, "Cu source"], ["s1", 0.75, "S1 source"],
    ] as const) {
      expect(spec.inputs.find((i) => i.key === key)).toMatchObject({
        bind: { from: "typed", value: given }, basis,
      });
    }
    expect(spec.inputs.find((i) => i.key === "t")?.basis).toContain("Computed 3 s is above Cu x Ta, so T = Cu x Ta");
    expect(spec.sections?.[0]?.rows[3]?.[3]).toBe("SETS Cs");
  });

  it("retains the given precision just below the S1 floor threshold", () => {
    const spec = seismicBaseShearSheetSpec({ options: { ...OPTIONS, s1_g: 0.5999 } });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.inputs.find((i) => i.key === "s1")?.basis).toBe(`Given 0.5999 (${SRC})`);
    expect(spec.sections?.[0]?.rows[3]?.[2]).toBe("not applicable (S1 below 0.6g)");
  });

  it("refuses overflow on the live block even when all the individual inputs are finite", () => {
    for (const values of [{ r: Number.MIN_VALUE }, { ie: Number.MIN_VALUE }]) {
      const result = seismicBaseShearSheetSpec({ options: { ...OPTIONS, hn_ft: 60, ...values } });
      expect(result).toEqual({ refused: expect.stringContaining("finite numeric range") });
    }
  });

  it("says the S1 floor is not checked when S1 isn't given", () => {
    const { s1_g: _v, s1_g_source: _s, ...noS1 } = OPTIONS;
    const spec = seismicBaseShearSheetSpec({ options: noS1 });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.[0]?.rows[3]?.[2]).toBe("not checked: S1 not given");
  });

  it("refuses a value with no source and an option it doesn't know, never dropping either", () => {
    const { r_source: _s, ...noSource } = OPTIONS;
    expect(seismicBaseShearSheetSpec({ options: noSource })).toEqual({ refused: expect.stringContaining("r.source") });
    expect(seismicBaseShearSheetSpec({ options: { ...OPTIONS, sds: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take sds") });
  });
});

describe("the review on #3684", () => {
  const SRC = "synthetic test value";
  const OPTIONS = {
    sds_g: 1.0, sds_g_source: SRC, sd1_g: 0.6, sd1_g_source: SRC, s1_g: 0.5, s1_g_source: SRC, tl_s: 8, tl_s_source: SRC,
    r: 8, r_source: SRC, ie: 1, ie_source: SRC, ct: 0.02, ct_source: SRC, x: 0.75, x_source: SRC, hn_ft: 200, w_kip: 2000,
  };
  const sheet = (options: Record<string, unknown>) => {
    const spec = seismicBaseShearSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    return spec;
  };
  const typedValue = (spec: ReturnType<typeof sheet>, key: string) => {
    const b = spec.inputs.find((i) => i.key === key)?.bind;
    if (b?.from !== "typed") throw new Error(`no typed ${key}`);
    return b.value;
  };

  it("cites the ASCE 7-22 equation numbers from one table: Method 2 is 12.8-3 to 12.8-7 and Ta is 12.8-8", () => {
    expect(ASCE7_22_ELF_EQ).toEqual({ baseShear: "12.8-1", csMethod1: "12.8-2", cs: "12.8-3", csMaxShort: "12.8-4", csMaxLong: "12.8-5", csMin: "12.8-6", csMinS1: "12.8-7", ta: "12.8-8" });
    const r = run("struct.asce7_seismic_base_shear", { sds_g: s(1.0), sd1_g: s(0.6), s1_g: s(0.5), tl_s: s(8), r: s(8), ie: s(1.0), hn_ft: 60, ct: s(0.02), x: s(0.75), w_kip: 2000 });
    const clauses = r.values.flatMap((v) => v.cite.map((c) => c.clause)).filter((c) => c.includes("Eq."));
    expect(clauses).toContain("§12.8.1.1, Eq. 12.8-3");
    expect(clauses).toContain("§12.8.2.1, Eq. 12.8-8");
    expect(clauses).not.toContain("§12.8.1.1, Eq. 12.8-2");
    expect(r.values.map((v) => v.key)).toContain("cs_sds");
    const sheetText = JSON.stringify(sheet(OPTIONS));
    expect(sheetText).toContain("Eq. 12.8-1 and 12.8-3 to 12.8-7");
    expect(sheetText).toContain("Eq. 12.8-8");
  });

  it("prints enough of Cs to reproduce V while using the full coefficient for the calculation", () => {
    const site = { ...OPTIONS, hn_ft: 100, ct: 0.028, x: 0.8 };
    // At 20,000 kip a six-place operand gives 1,345.660 instead of 1,345.653.
    for (const options of [OPTIONS, { ...OPTIONS, sd1_g: 0.2, s1_g: 0.75 }, { ...site, w_kip: 6000 }, { ...site, w_kip: 20000 }, { ...site, w_kip: 99999999.1234 }]) {
      const spec = sheet(options);
      const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      const cs = options.s1_g >= 0.6 ? 0.046875 : 0.6 / (options.ct * options.hn_ft ** options.x * 8);
      expect(ev.values.cs).toBe(cs);
      // The sheet evaluator keeps 12 significant digits on formula results.
      expect(ev.values.base_shear).toBe(Number((cs * options.w_kip).toPrecision(12)));
      const lines = renderCalcSheet(spec, ev).text.split("\n").map((line) => line.split(" | "));
      const row = lines.find(([label]) => label === "Seismic response coefficient Cs");
      const printed = (label: string) => Number(lines.find(([key]) => key === label)?.[1]?.replace(/,/g, ""));
      const printedCs = printed("Seismic response coefficient Cs");
      expect(row?.[3]).toContain(`Cs = ${printedCs}`);
      expect(lines.find((line) => line[3] === "SETS Cs")?.[2]).toBe(String(printedCs));
      expect(Math.abs(printedCs * printed("Effective seismic weight W") - printed("V = Cs x W"))).toBeLessThan(0.0005);
    }
  });

  it("prints Ta and Cu x Ta when a computed period is capped, and Ta always", () => {
    // Ta = 0.02 x 200^0.75 = 1.063659 s; Cu x Ta = 1.4 x 1.063659 = 1.489123 s < the computed 3 s, so T = 1.489123 s.
    const capped = sheet({ ...OPTIONS, t_computed_s: 3, cu: 1.4, cu_source: "Cu source" });
    expect(typedValue(capped, "ta")).toBe(0.02 * 200 ** 0.75);
    expect(capped.inputs.find((i) => i.key === "ta")?.basis).toBe("Eq. 12.8-8: Ct x hn^x = 0.02 x 200^0.75 = 1.063659 s");
    expect(typedValue(capped, "t_computed")).toBe(3);
    expect(typedValue(capped, "cu_ta")).toBe(1.4 * typedValue(capped, "ta"));
    expect(capped.inputs.find((i) => i.key === "cu_ta")?.basis).toBe("Cu x Ta = 1.4 x 1.063659 = 1.489123 s (12.8.2)");
    expect(typedValue(capped, "t")).toBe(typedValue(capped, "cu_ta"));
    const keys = capped.inputs.map((i) => i.key);
    expect(keys.indexOf("ta")).toBeLessThan(keys.indexOf("cu_ta"));
    expect(keys.indexOf("cu_ta")).toBeLessThan(keys.indexOf("t"));
    const plain = sheet(OPTIONS);
    expect(typedValue(plain, "ta")).toBe(0.02 * 200 ** 0.75);
    expect(plain.inputs.some((i) => i.key === "cu_ta")).toBe(false);
  });

  it("says it is Method 2 of 12.8.1.1, in the calc and on the sheet", () => {
    expect(SEISMIC_BASE_SHEAR_METHOD_NOTE).toContain("Method 2");
    expect(SEISMIC_BASE_SHEAR_METHOD_NOTE).toContain("Method 1");
    expect(SEISMIC_BASE_SHEAR_CALC.info.summary).toContain("Method 2");
    const r = run("struct.asce7_seismic_base_shear", { sds_g: s(1.0), sd1_g: s(0.6), tl_s: s(8), r: s(8), ie: s(1.0), hn_ft: 60, ct: s(0.02), x: s(0.75), w_kip: 2000 });
    expect(r.issues.some((i) => i.severity === "info" && i.message === SEISMIC_BASE_SHEAR_METHOD_NOTE)).toBe(true);
    const spec = sheet(OPTIONS);
    expect(spec.citations.find((c) => c.section === "Method")?.note).toContain("Method 2 of ASCE 7-22 12.8.1.1");
  });

  it("names 12.8.1.3 for the maximum SDS value it sets, not an Ss limit", () => {
    const r = run("struct.asce7_seismic_base_shear", { sds_g: s(1.0), sd1_g: s(0.6), tl_s: s(8), r: s(8), ie: s(1.0), hn_ft: 60, ct: s(0.02), x: s(0.75), w_kip: 2000 });
    const words = [...r.issues.map((i) => i.message), ...sheet(OPTIONS).citations.map((c) => c.note)].join(" ");
    expect(words).toContain("maximum SDS value of");
    expect(words).not.toMatch(/Ss limit/);
  });
});
