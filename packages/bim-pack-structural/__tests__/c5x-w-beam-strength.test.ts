/** @jest-environment node */
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import { convert, qty } from "@permitzip/bim-units";
import {
  STEEL_PROPERTY_BY_KEY,
  STEEL_PROPERTY_DEFS,
  STRUCTURAL_PACK,
  W_BEAM_STRENGTH_CALC,
  W_BEAM_STRENGTH_MODEL_CALC,
  recordSteelPropertyVerification,
  sectionDefinitionText,
  steelCatalogueToLookupTable,
  type SteelCatalogueFile,
  type SteelFamily,
  type SteelPropertyKey,
  wBeamStrengthModelInputSchema,
} from "../src";
import { BEAM_TYPE, twoBayFrame } from "./two-bay-frame";

const SOURCE = { publication: "Synthetic beam-strength fixtures", release: "test-only", consistentWith: "independent arithmetic examples; invented section properties" };
const SET = PackSet.create([STRUCTURAL_PACK]);

type Properties = Partial<Record<SteelPropertyKey, number>>;

function printed(value: number): string {
  return Number(value.toPrecision(3)).toString();
}

function metricSourceValue(key: SteelPropertyKey, value: number): string {
  const property = STEEL_PROPERTY_BY_KEY.get(key);
  if (!property) throw new Error(`Test requested unknown property ${key}`);
  if (property.metric) {
    const converted = convert(value, property.unit as never, property.metric.unit as never);
    return printed(converted / property.metric.scale);
  }
  return printed(convert(value, "plf", "N/m") / 9.80665);
}

function table(properties: Properties, options: { name?: string; family?: SteelFamily; verified?: readonly SteelPropertyKey[] } = {}) {
  const family = options.family ?? "W";
  const designation = options.name ?? (family === "W" ? "W-SYNTH" : "M-SYNTH");
  const values = Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, String(value)]));
  // Paired values are numerically consistent at printed precision; these
  // fabricated fixtures are deliberately not AISC data.
  const metricValues = Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, metricSourceValue(key as SteelPropertyKey, value)]));
  let file: SteelCatalogueFile = {
    format: "mutinybim.steel-shapes",
    version: 3,
    source: SOURCE,
    shapes: [{
      type: family,
      manual: designation,
      edi: designation,
      metricManual: `${designation}-METRIC`,
      metricEdi: `${designation}-METRIC`,
      specialNote: "F",
      values,
      metricValues,
      propertyVerification: {},
      legacyPropertyVerification: {},
    }],
  };
  for (const key of options.verified ?? Object.keys(values) as SteelPropertyKey[]) {
    if (!STEEL_PROPERTY_BY_KEY.has(key)) throw new Error(`Test requested unknown property ${key}`);
    file = recordSteelPropertyVerification(file, designation, key, {
      method: "independent_calculation",
      reference: "Hand-entered synthetic test fixture",
      location: `${designation} ${key}`,
      checkedBy: "Test fixture only; not an engineering reviewer",
      checkedAt: "2026-01-01T00:00:00.000Z",
      note: "Invented values used only to exercise the API and equations.",
    });
  }
  return steelCatalogueToLookupTable(file);
}

const SHORT_W = {
  bf_2tf: 7,
  h_tw: 44,
  Zx: 100,
  Sx: 90,
  ry: 2.5,
  d: 24,
  tw: 0.5,
};
const LONG_W = { ...SHORT_W, rts: 3, J: 2, ho: 23 };
const RESTRAINTS = {
  support_rotation: "restrained",
  segment_ends: "both_ends_lateral_or_twist_braced",
  load_height: "shear_center",
  bending_axis: "major",
  support_condition: "simple_span",
  composite_action: "none",
  other_actions: "none",
  section_condition: "intact",
  web_transverse_stiffeners: "none",
} as const;

function lrfd(properties: Properties, overrides: Record<string, unknown> = {}) {
  return {
    designation: "W-SYNTH",
    catalogue: table(properties),
    design_basis: "LRFD",
    fy_ksi: 50,
    e_ksi: 29000,
    member_length_ft: 30,
    unbraced_length_ft: 8,
    mu_kip_ft: 300,
    vu_kip: 160,
    restraints: RESTRAINTS,
    ...overrides,
  };
}

function run(inputs: unknown) {
  const result = runPackCalc(SET, { calc: "struct.w_beam_strength", inputs });
  if (!result.ok) throw new Error(result.reason);
  return result.run;
}

const detailOf = (output: ReturnType<typeof run>) => output.detail as {
  status: string;
  outcome: string;
  beam_id?: string;
  diagnostics: string[];
  flexure: null | { available_kip_ft: number; utilization: number; governing_limit_state: string; checks: { limit_state: string; nominal_kip_ft: number }[] };
  shear: null | { available_kip: number; utilization: number; nominal_kip: number; cv1: number; clause: string };
};

describe("struct.w_beam_strength on the calc point", () => {
  it("registers an add-on calculation and independently checks compact W flexure and rolled-web shear", () => {
    expect(W_BEAM_STRENGTH_CALC.info).toMatchObject({ id: "struct.w_beam_strength", domain: "struct", needsModel: false, version: "1.2.2" });
    expect(W_BEAM_STRENGTH_CALC.info.inputSchema).toHaveProperty("oneOf");

    // Independent checks: F2-1 gives Mp = 50·100 = 5,000 kip-in = 416.6667 kip-ft,
    // φbMn = 375 kip-ft. G2-1/G2-2: Aw = 24·0.5 = 12 in², Vn = 0.6·50·12 = 360 kip;
    // rolled-web h/tw = 44 ≤ 2.24√(29,000/50), so φv = 1.0 and Cv1 = 1.
    const output = run(lrfd(SHORT_W));
    const detail = detailOf(output);
    expect(detail.status).toBe("complete");
    expect(detail.outcome).toBe("pass");
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(375, 10);
    expect(detail.flexure?.utilization).toBeCloseTo(0.8, 10);
    expect(detail.flexure?.governing_limit_state).toBe("flexural yielding");
    expect(detail.shear?.nominal_kip).toBeCloseTo(360, 10);
    expect(detail.shear?.available_kip).toBeCloseTo(360, 10);
    expect(detail.shear?.utilization).toBeCloseTo(160 / 360, 10);
    expect(output.issues.some((issue) => issue.message.includes("does not determine load combinations"))).toBe(true);
    expect(output.values.find((value) => value.key === "governing_limit_state")?.value).toBe("flexural yielding");
  });

  it("reports an explicit fail outcome when flexural utilization exceeds one", () => {
    const detail = detailOf(run(lrfd(SHORT_W, { mu_kip_ft: 400 })));
    expect(detail.status).toBe("complete");
    expect(detail.outcome).toBe("fail");
    expect(detail.flexure?.utilization).toBeGreaterThan(1);
  });

  it("ships a runnable synthetic calc example instead of an empty catalogue placeholder", () => {
    const output = run(W_BEAM_STRENGTH_CALC.info.example);
    if (detailOf(output).status !== "complete") throw new Error(JSON.stringify(detailOf(output)));
    expect(detailOf(output)).toMatchObject({ status: "complete" });
    expect(output.values.find((value) => value.key === "flexural_available")?.value).toBe(375);
  });

  it("applies F2 lateral-torsional buckling with explicit Cb and matches the independent F2-2 calculation", () => {
    const output = run(lrfd(LONG_W, { unbraced_length_ft: 12, c_b: 1 }));
    const detail = detailOf(output);
    // Independently calculated: Lp = 105.9660 in, Lr = 315.9762 in, then F2-2
    // at Lb=144 in gives Mn=388.746258 kip-ft and φbMn=349.871632 kip-ft.
    expect(detail.status).toBe("complete");
    expect(detail.flexure?.checks.find((check) => check.limit_state === "lateral-torsional buckling")?.nominal_kip_ft).toBeCloseTo(388.746258, 5);
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(349.871632, 5);
    expect(detail.flexure?.governing_limit_state).toBe("lateral-torsional buckling");
  });

  it("applies F2 elastic lateral-torsional buckling above Lr", () => {
    const output = run(lrfd(LONG_W, { member_length_ft: 60, unbraced_length_ft: 40, c_b: 1 }));
    const detail = detailOf(output);
    // F2-4 independently gives Fcr=19.135415 ksi; F2-3 gives Mn=143.515610 kip-ft.
    expect(detail.flexure?.governing_limit_state).toBe("lateral-torsional buckling");
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(129.164049, 5);
  });

  it("applies F3 compression-flange local buckling to a noncompact flange", () => {
    const properties = { ...LONG_W, bf_2tf: 12, bf: 12, tf: 0.5 };
    const output = run(lrfd(properties, { unbraced_length_ft: 12, c_b: 1 }));
    const detail = detailOf(output);
    // F3-1 independently: λp=9.151612, λr=24.083189, λ=12; Mn=387.257416 kip-ft.
    expect(detail.status).toBe("complete");
    expect(detail.flexure?.checks.find((check) => check.limit_state === "compression-flange local buckling")?.nominal_kip_ft).toBeCloseTo(387.257416, 5);
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(348.531674, 5);
    expect(detail.flexure?.governing_limit_state).toBe("compression-flange local buckling");
  });

  it("applies the F3 slender-flange equation with the prescribed kc bounds", () => {
    const properties = { ...SHORT_W, bf_2tf: 30 };
    const output = run(lrfd(properties));
    const detail = detailOf(output);
    // F3-2 independently: kc = 4/√44 = 0.60302269, Mn = 0.9·29,000·kc·90/30².
    expect(detail.status).toBe("complete");
    expect(detail.flexure?.checks.find((check) => check.limit_state === "compression-flange local buckling")?.nominal_kip_ft).toBeCloseTo(131.157435, 5);
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(118.041691, 5);
  });

  it("applies F4 web plastification, flange local buckling and G2.1(b) shear for a noncompact web", () => {
    const properties = { bf_2tf: 12, h_tw: 100, Zx: 100, Sx: 90, d: 24, tw: 0.23, bf: 12, tf: 0.5, kdes: 0.5, Iy: 145, J: 2, ho: 23.5 };
    const output = run(lrfd(properties, { unbraced_length_ft: 10, c_b: 1, vu_kip: 70 }));
    const detail = detailOf(output);
    // Independent F4 hand calculation: hc=23 in, Iyc/Iy=72/145, Rpc=1.088644,
    // Lp=85.689 in, Lr=339.619 in; F4-13 controls at Mn=380.439487 kip-ft.
    expect(detail.status).toBe("complete");
    expect(detail.flexure?.governing_limit_state).toBe("compression-flange local buckling");
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(342.395539, 5);
    expect(detail.flexure?.utilization).toBeCloseTo(300 / 342.3955387, 8);
    // Independent G2-3/G2-4/G2-5: Cv1=0.6121774; Vn=101.376582 kip; φvVn=91.238923 kip.
    expect(detail.shear?.clause).toBe("G2.1(b)");
    expect(detail.shear?.cv1).toBeCloseTo(0.612177425, 7);
    expect(detail.shear?.nominal_kip).toBeCloseTo(101.376582, 5);
    expect(detail.shear?.available_kip).toBeCloseTo(91.238923, 5);
    expect(detail.shear?.utilization).toBeCloseTo(70 / 91.23892346, 8);
  });

  it("withholds an apparent pass if verified flange evidence conflicts", () => {
    const row = { bf_2tf: 12, h_tw: 100, Zx: 100, Sx: 90, d: 24, tw: 0.23, bf: 12, tf: 0.5, kdes: 0.5, Iy: 145, J: 2, ho: 23.5 };
    const loads = { unbraced_length_ft: 10, c_b: 1, vu_kip: 70, mu_kip_ft: 349 };
    expect(run(lrfd(row, loads)).detail).toMatchObject({ outcome: "fail" });
    // The wrong compact designation used to skip local buckling and report 349.69 kip-ft.
    for (const conflict of [{ bf_2tf: 7 }, { bf_2tf: 10 }, { Iy: 100 }]) {
      expect(run(lrfd({ ...row, ...conflict }, loads)).detail).toMatchObject({
        outcome: "incomplete", flexure: null, shear: null, diagnostics: [expect.stringMatching(/conflicting/)],
      });
    }
    expect(run(lrfd({ ...SHORT_W, bf: 12, tf: 0.5 })).detail).toMatchObject({ outcome: "incomplete" });
    // Independent rounding of the printed ratio, dimensions and inertia is acceptable.
    expect(run(lrfd({ ...row, bf: 12.01, Iy: 144 }, loads)).detail).toMatchObject({ outcome: "fail" });
  });

  it("withholds a false shear pass when verified dimensions contradict h/tw, even within a class", () => {
    const web = { ...SHORT_W, bf_2tf: 12, h_tw: 100, tw: 0.23, bf: 12, tf: 0.5, kdes: 0.5, Iy: 145, J: 2, ho: 23.5 };
    const loads = { unbraced_length_ft: 4, mu_kip_ft: 100, vu_kip: 94 };
    // (24 - 2 × 0.5) / 0.23 = 100. G2.1(b) allows 91.239 kip.
    // At 95 the same class would allow 96.041 kip. At 44 G2.1(a) would allow 165.6 kip.
    expect(run(lrfd(web, loads)).detail).toMatchObject({ outcome: "fail" });
    for (const h_tw of [44, 95]) {
      expect(run(lrfd({ ...web, h_tw }, loads)).detail).toMatchObject({
        outcome: "incomplete", flexure: null, shear: null, diagnostics: [expect.stringMatching(/h\/tw/)],
      });
    }
    expect(run(lrfd({ ...web, h_tw: 99.9 }, loads)).detail).toMatchObject({ outcome: "fail" });
  });

  it("withholds F4 when the verified dimensions put the web outside the reported class", () => {
    const properties = { bf_2tf: 12, h_tw: 100, Zx: 100, Sx: 90, d: 24, bf: 12, tf: 0.5, kdes: 0.5, Iy: 145, J: 2, ho: 23.5 };
    for (const tw of [0.12, 0.35]) {
      const result = run(lrfd({ ...properties, tw }, { unbraced_length_ft: 10, c_b: 1, mu_kip_ft: 100, vu_kip: 20 }));
      expect(result.detail).toMatchObject({ outcome: "incomplete", flexure: null, shear: null, diagnostics: [expect.stringMatching(/web class/)] });
    }
  });

  it("cannot make an elastic LTB failure pass by exceeding the F1-1 moment-gradient bound", () => {
    const member = { member_length_ft: 120, unbraced_length_ft: 120, mu_kip_ft: 220, vu_kip: 20 };
    const upper = run(lrfd(LONG_W, { ...member, c_b: 5 }));
    expect(upper.detail).toMatchObject({ outcome: "fail" });
    expect(detailOf(upper).flexure?.available_kip_ft).toBeCloseTo(179.666256, 5);
    for (const c_b of [5.000001, 100]) {
      expect(run(lrfd(LONG_W, { ...member, c_b })).detail).toMatchObject({
        outcome: "incomplete", flexure: null, shear: null, diagnostics: [expect.stringMatching(/F1-1/)],
      });
    }
  });

  it("applies F4 elastic LTB above Lr", () => {
    const properties = { bf_2tf: 12, h_tw: 100, Zx: 100, Sx: 90, d: 24, tw: 0.23, bf: 12, tf: 0.5, kdes: 0.5, Iy: 145, J: 2, ho: 23.5 };
    const output = run(lrfd(properties, { member_length_ft: 60, unbraced_length_ft: 40, c_b: 1 }));
    const detail = detailOf(output);
    // F4-5 independently gives Fcr=21.055147 ksi; F4-3 gives Mn=157.913600 kip-ft.
    expect(detail.flexure?.checks.find((check) => check.limit_state === "lateral-torsional buckling")?.nominal_kip_ft).toBeCloseTo(157.913600, 5);
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(142.122240, 5);
    expect(detail.flexure?.governing_limit_state).toBe("lateral-torsional buckling");
  });

  it("uses the F4 Iyc/Iy ≤ 0.23 branch without requiring J or ho", () => {
    const properties = { bf_2tf: 12, h_tw: 100, Zx: 100, Sx: 90, d: 24, tw: 0.23, bf: 12, tf: 0.5, kdes: 0.5, Iy: 500 };
    const output = run(lrfd(properties, { unbraced_length_ft: 10, c_b: 1 }));
    const detail = detailOf(output);
    // Iyc = 72 in⁴, Iyc/Iy=0.144, so F4-10 sets Rpc=1 and F4-5 uses J=0.
    // The verified table deliberately has neither J nor ho. F4-13 gives Mn=353.539196 kip-ft.
    expect(detail.status).toBe("complete");
    expect(detail.flexure?.checks.find((check) => check.limit_state === "lateral-torsional buckling")?.nominal_kip_ft).toBeCloseTo(356.358837, 5);
    expect(detail.flexure?.checks.find((check) => check.limit_state === "compression-flange local buckling")?.nominal_kip_ft).toBeCloseTo(353.539196, 5);
    expect(detail.flexure?.available_kip_ft).toBeCloseTo(318.185276, 5);
    expect(detail.flexure?.governing_limit_state).toBe("compression-flange local buckling");
  });

  it("uses ASD resistance factors only when ASD demands are explicitly selected", () => {
    const { mu_kip_ft: _mu, vu_kip: _vu, ...shared } = lrfd(SHORT_W);
    const output = run({
      ...shared,
      design_basis: "ASD",
      ma_kip_ft: 200,
      va_kip: 100,
    });
    const detail = detailOf(output);
    expect(detail.flexure?.available_kip_ft).toBeCloseTo((5000 / 12) / 1.67, 10);
    expect(detail.shear?.available_kip).toBeCloseTo(360 / 1.5, 10);
  });

  it("accepts exact shear equality and rejects a tiny excess without rounding or increasing resistance", () => {
    const { mu_kip_ft: _mu, vu_kip: _vu, ...shared } = lrfd(SHORT_W);
    for (const extra of [0, 1e-9]) {
      const outcome = extra === 0 ? "pass" : "fail";
      const lrfdRun = run(lrfd(SHORT_W, { vu_kip: 360 + extra }));
      const asdRun = run({ ...shared, design_basis: "ASD", ma_kip_ft: 200, va_kip: 240 + extra });
      expect(lrfdRun.detail).toMatchObject({ outcome, shear: { available_kip: 360, utilization: (360 + extra) / 360 } });
      expect(asdRun.detail).toMatchObject({ outcome, shear: { available_kip: 240, utilization: (240 + extra) / 240 } });
    }
  });

  it("returns incomplete instead of passing when required property evidence or an applicable Cb is missing", () => {
    const unverified = table(SHORT_W, { verified: Object.keys(SHORT_W).filter((key) => key !== "Sx") as SteelPropertyKey[] });
    const noSx = run(lrfd(SHORT_W, { catalogue: unverified }));
    expect(detailOf(noSx).status).toBe("incomplete");
    expect(detailOf(noSx).diagnostics.join(" ")).toContain("Sx");

    const noCb = run(lrfd(LONG_W, { unbraced_length_ft: 12 }));
    expect(detailOf(noCb).status).toBe("incomplete");
    expect(detailOf(noCb).diagnostics.join(" ")).toContain("C_b is required");

    const f4 = { bf_2tf: 12, h_tw: 100, Zx: 100, Sx: 90, d: 24, tw: 0.23, bf: 12, tf: 0.5, kdes: 0.5, Iy: 500 };
    expect(run(lrfd(f4, { unbraced_length_ft: 10 })).detail).toMatchObject({
      outcome: "incomplete", flexure: null, diagnostics: [expect.stringMatching(/C_b is required/)],
    });
    expect(run(lrfd(f4, { unbraced_length_ft: 5 })).detail).toMatchObject({ status: "complete" });

    const lowCb = run(lrfd(LONG_W, { unbraced_length_ft: 12, c_b: 0.8 }));
    expect(detailOf(lowCb).status).toBe("incomplete");
    expect(detailOf(lowCb).diagnostics.join(" ")).toContain("F1-1 gives C_b ≥ 1.0");
  });

  it("requires the steel modulus specified by AISC 360-22", () => {
    const output = run(lrfd(SHORT_W, { e_ksi: 28000 }));
    expect(detailOf(output).status).toBe("incomplete");
    expect(detailOf(output).diagnostics.join(" ")).toContain("Table B4.1a specifies steel E = 29,000 ksi");
  });

  it("refuses finite inputs whose derived strength is not representable", () => {
    // Both source pairs remain representable and verified; the extreme but
    // finite Fy drives the F2 limiting-length expression outside number range.
    const overflow = run(lrfd({ ...LONG_W, h_tw: 1e-300 }, { fy_ksi: Number.MAX_VALUE, unbraced_length_ft: 12, c_b: 1 }));
    expect(detailOf(overflow).status).toBe("incomplete");
    expect(overflow.values).toEqual([]);
    expect(detailOf(overflow).diagnostics.join(" ")).toContain("finite");

    const invalidWeb = run(lrfd({ ...SHORT_W, tw: -0.5 }));
    expect(detailOf(invalidWeb).status).toBe("incomplete");
    expect(invalidWeb.values).toEqual([]);
    expect(detailOf(invalidWeb).diagnostics.join(" ")).toContain("web thickness");
  });

  it("returns explicit unsupported results for other shape families, slender webs and unsupported restraints", () => {
    const nonW = run(lrfd(SHORT_W, { designation: "M-SYNTH", catalogue: table(SHORT_W, { family: "M" }) }));
    expect(detailOf(nonW).status).toBe("unsupported");
    expect(detailOf(nonW).diagnostics.join(" ")).toContain("only rolled W shapes");

    const slenderWeb = run(lrfd({ ...SHORT_W, h_tw: 140 }));
    expect(detailOf(slenderWeb).status).toBe("unsupported");
    expect(detailOf(slenderWeb).diagnostics.join(" ")).toContain("F5 is outside this check");

    const topFlangeLoad = run(lrfd(SHORT_W, { restraints: { ...RESTRAINTS, load_height: "compression_flange" } }));
    expect(detailOf(topFlangeLoad).status).toBe("unsupported");
    expect(detailOf(topFlangeLoad).diagnostics.join(" ")).toContain("destabilizing load-height effects");
  });

  it("checks verified area at printed precision and cites it only when used", () => {
    const props = { ...SHORT_W, d: 15.7, Sx: 38.4, A: 7.68, Zx: 60.5 };
    // With three significant digits, at most 7.685 × 15.75 / 2 = 60.519375 in³.
    const rounded = run(lrfd(props));
    expect(detailOf(rounded).status).toBe("complete");
    const area = expect.objectContaining({ code: SOURCE.publication, clause: "W-SYNTH A" });
    expect(rounded.values.find((v) => v.key === "flexural_available")?.cite).toContainEqual(area);
    expect(detailOf(run(lrfd({ ...props, Zx: 60.6 }))).status).toBe("incomplete");

    const verified = Object.keys(SHORT_W) as SteelPropertyKey[];
    const unverified = run(lrfd(props, { catalogue: table({ ...props, A: 1 }, { verified }) }));
    expect(detailOf(unverified).status).toBe("complete");
    expect(unverified.values.find((v) => v.key === "flexural_available")?.cite).not.toContainEqual(area);
  });

  it("uses only catalogue keys with identity-bound verification and cites the selected source properties", () => {
    const output = run(lrfd(LONG_W, { unbraced_length_ft: 12, c_b: 1 }));
    expect(output.values.find((value) => value.key === "flexural_available")?.cite).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: SOURCE.publication, clause: "W-SYNTH Zx" }),
      expect.objectContaining({ code: SOURCE.publication, clause: "W-SYNTH rts" }),
    ]));
    expect(STEEL_PROPERTY_DEFS.find((def) => def.key === "Zx")?.kind).toBe("section_modulus");
  });
});

function modelWithAssignedSection(section: string | null, classId = "struct.beam_steel") {
  const model = twoBayFrame();
  const beam = model.elements.B2;
  if (beam?.kind !== "beam") throw new Error("Expected synthetic B2 beam");
  const values = { ...(beam.values ?? {}) };
  if (section === null) delete values["struct.section"];
  else values["struct.section"] = section;
  if (section === null) {
    const { typeId: _typeId, ...untypedBeam } = beam;
    return { ...model, elements: { ...model.elements, B2: { ...untypedBeam, classId, values } } };
  }
  return { ...model, elements: { ...model.elements, B2: { ...beam, classId, values } } };
}

function runModelStrengthIn(model: ReturnType<typeof twoBayFrame>, overrides: Record<string, unknown> = {}) {
  const base = lrfd(SHORT_W, overrides);
  const { designation: _callerDesignation, ...strengthInputs } = base;
  const result = runPackCalc(SET, {
    calc: "struct.w_beam_strength_model",
    inputs: { ...strengthInputs, beam_id: "B2" },
    model,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.run;
}

function runModelStrength(section: string | null, overrides: Record<string, unknown> = {}, classId?: string) {
  return runModelStrengthIn(modelWithAssignedSection(section, classId), overrides);
}

describe("struct.w_beam_strength_model", () => {
  it("registers a model-linked calc that resolves the assigned section and delegates to the strength engine", () => {
    expect(W_BEAM_STRENGTH_MODEL_CALC.info).toMatchObject({ id: "struct.w_beam_strength_model", domain: "struct", needsModel: true, modelKinds: ["beam", "level", "element_type"], version: "1.1.3" });
    expect(W_BEAM_STRENGTH_MODEL_CALC.info.inputSchema).toHaveProperty("oneOf");
    const { designation: _designation, ...inputs } = lrfd(SHORT_W);
    expect(wBeamStrengthModelInputSchema.safeParse({ ...inputs, beam_id: "B2" }).success).toBe(true);
    expect(wBeamStrengthModelInputSchema.safeParse({ ...inputs, beam_id: "B2", designation: "W-OTHER" }).success).toBe(false);
    const run = runModelStrength("W-SYNTH");
    expect(run.detail).toMatchObject({ beam_id: "B2", designation: "W-SYNTH", status: "complete", outcome: "pass" });
    expect(run.values).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "modeled_beam", value: "B2" }),
      expect.objectContaining({ key: "assigned_section", value: "W-SYNTH" }),
    ]));
    expect(run.values.find((value) => value.key === "flexural_available")?.value).toBe(375);
  });

  it("keeps the model axis, standalone analytical length and unbraced length distinct", () => {
    expect(runModelStrength("W-SYNTH", { member_length_ft: 120 }).detail).toMatchObject({
      designation: "W-SYNTH", outcome: "incomplete", flexure: null, shear: null,
      diagnostics: [expect.stringMatching(/30 ft modeled axis.*120 ft/)],
    });
    const short = runModelStrength("W-SYNTH", { member_length_ft: 29 });
    expect(short.detail).toMatchObject({ outcome: "incomplete", flexure: null });
    expect(runModelStrength("W-SYNTH", { unbraced_length_ft: 8 }).detail).toMatchObject({ outcome: "pass" });
    expect(detailOf(run(lrfd(SHORT_W, { member_length_ft: 120 }))).status).toBe("complete");
  });

  it("withholds a modeled pass when the member cannot establish the stated major-axis case", () => {
    const model = modelWithAssignedSection("W-SYNTH");
    const beam = model.elements.B2;
    if (beam?.kind !== "beam" || beam.placement?.kind !== "line") throw new Error("Expected B2 with line placement");
    const check = (B2: typeof beam) => runModelStrengthIn({ ...model, elements: { ...model.elements, B2 } }).detail;
    for (const change of [{ rollDeg: 90 }, { endOffsetMm: 3048 }, { topLevelId: beam.placement.levelId }]) {
      expect(check({ ...beam, placement: { ...beam.placement, ...change } })).toMatchObject({ outcome: "unsupported", flexure: null, shear: null });
    }
    const levelId = beam.placement.levelId;
    expect(check({ ...beam, placement: { kind: "point", levelId, position: beam.start, offsetMm: 0, rotationDeg: 0 } })).toMatchObject({ outcome: "unsupported", flexure: null });
    expect(check({ ...beam, placement: {
      kind: "path", levelId, start: beam.start, offsetMm: 0, lateral: "center",
      segments: [{ kind: "line", to: { x: beam.end.x - 300, y: beam.end.y } }],
    } })).toMatchObject({ outcome: "unsupported", flexure: null });
    const withoutLevel = Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== levelId));
    expect(runModelStrengthIn({ ...model, elements: withoutLevel }).detail).toMatchObject({ outcome: "incomplete", flexure: null });
    const custom = { ...beam, widthMm: 70, depthMm: 100, sectionOutline: [{ x: -35, y: 0 }, { x: -35, y: -100 }, { x: 35, y: -100 }, { x: 35, y: 0 }] };
    expect(check(custom)).toMatchObject({ outcome: "unsupported", flexure: null, diagnostics: [expect.stringMatching(/outline/)] });
  });

  it("does not calculate a capacity from a deleted beam, level, or section type", () => {
    const model: ReturnType<typeof twoBayFrame> = modelWithAssignedSection("W-SYNTH");
    const beam = model.elements.B2;
    if (beam?.kind !== "beam" || beam.placement?.kind !== "line") throw new Error("Missing synthetic B2");
    for (const id of [beam.id, beam.placement.levelId, BEAM_TYPE]) {
      const target = model.elements[id];
      if (!target) throw new Error("Missing synthetic member data");
      const removed = { ...target, deleted: true };
      const current = { ...model, elements: { ...model.elements, [id]: removed } };
      expect(runModelStrengthIn(current).detail).toMatchObject({ outcome: "incomplete", flexure: null, shear: null });
    }
  });

  it("does not substitute a verified row for a separately dimensioned section with the same name", () => {
    const model: ReturnType<typeof twoBayFrame> = modelWithAssignedSection("W-SYNTH");
    const beam = model.elements.B2;
    const type = model.elements[BEAM_TYPE];
    if (beam?.kind !== "beam" || type?.kind !== "element_type") throw new Error("Missing synthetic B2 or its type");
    // The verified synthetic row is 24 in deep. The measured member is only 13 in.
    const inch = (n: number) => qty("length", n, "in");
    const def = sectionDefinitionText({
      name: "W-SYNTH", depth: inch(13), flangeWidth: inch(10), webThickness: inch(0.4), flangeThickness: inch(0.6),
      weight: qty("line_load", 58, "plf"), source: "Synthetic measured member for software tests",
    });
    if ("problem" in def) throw new Error(def.problem);
    for (const target of [beam, type]) {
      const changed = { ...target, values: { ...target.values, "struct.section_definition": def.text } };
      const current = { ...model, elements: { ...model.elements, [target.id]: changed } };
      expect(runModelStrengthIn(current).detail).toMatchObject({
        outcome: "unsupported", flexure: null, shear: null, diagnostics: [expect.stringMatching(/dimensions/)],
      });
    }
  });

  it("returns incomplete when the modeled beam has no assigned struct.section", () => {
    const result = runModelStrength(null);
    expect(result.detail).toMatchObject({ status: "incomplete", outcome: "incomplete", beam_id: "B2" });
    expect((result.detail as { diagnostics: string[] }).diagnostics.join(" ")).toMatch(/no assigned struct\.section/);
  });

  it("checks the actual model profile before using same-name catalogue evidence", () => {
    const designation = "W12X26";
    const catalogue = table(SHORT_W, { name: designation });
    expect(detailOf(run(lrfd(SHORT_W, { catalogue, designation }))).outcome).toBe("pass");
    expect(runModelStrength(designation, { catalogue }).detail).toMatchObject({
      outcome: "incomplete", flexure: null, shear: null, diagnostics: [expect.stringMatching(/drawing profile.*depth/)],
    });
  });

  it("resolves the effective struct.section inherited from the beam type", () => {
    const model = twoBayFrame();
    const beam = model.elements.B2;
    const type = model.elements[BEAM_TYPE];
    if (beam?.kind !== "beam" || type?.kind !== "element_type") throw new Error("Expected typed synthetic steel beam");
    const beamValues = { ...(beam.values ?? {}) };
    delete beamValues["struct.section"];
    const typeValues = { ...(type.values ?? {}), "struct.section": "W-SYNTH" };
    const inherited = {
      ...model,
      elements: {
        ...model.elements,
        B2: { ...beam, values: beamValues },
        [BEAM_TYPE]: { ...type, values: typeValues },
      },
    };
    expect(runModelStrengthIn(inherited).detail).toMatchObject({ designation: "W-SYNTH", status: "complete", outcome: "pass" });
  });

  it("refuses an assigned designation that has no matching row in the explicit catalogue", () => {
    const result = runModelStrength("W-OTHER");
    expect(result.detail).toMatchObject({ status: "incomplete", outcome: "incomplete", beam_id: "B2" });
    expect((result.detail as { diagnostics: string[] }).diagnostics.join(" ")).toMatch(/W-OTHER/);
  });

  it("returns incomplete when a required property on the matching row is unverified", () => {
    const unverified = table(SHORT_W, { verified: ["bf_2tf", "h_tw", "Zx", "d", "tw", "ry"] });
    const result = runModelStrength("W-SYNTH", { catalogue: unverified });
    expect(result.detail).toMatchObject({ status: "incomplete", outcome: "incomplete", beam_id: "B2" });
    expect((result.detail as { diagnostics: string[] }).diagnostics.join(" ")).toMatch(/Sx/);
  });

  it("returns fail when flexural utilization is above one while preserving the computed demands and strengths", () => {
    const result = runModelStrength("W-SYNTH", { mu_kip_ft: 400 });
    expect(result.detail).toMatchObject({ status: "complete", outcome: "fail", beam_id: "B2" });
    expect(result.values.find((value) => value.key === "flexural_utilization")?.value).toBeGreaterThan(1);
    expect(result.values.find((value) => value.key === "strength_outcome")?.value).toBe("fail");
  });

  it("returns unsupported for a modeled beam that is not a structural steel beam", () => {
    expect(runModelStrength("W-SYNTH", {}, "struct.beam_precast").detail).toMatchObject({ status: "unsupported", outcome: "unsupported", beam_id: "B2" });
  });
});
