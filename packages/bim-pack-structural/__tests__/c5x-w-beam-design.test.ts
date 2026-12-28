/** @jest-environment node */
import { executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { convert, to } from "@permitzip/bim-units";
import {
  recordSteelPropertyVerification,
  runWBeamDesign,
  SET_W_BEAM_SECTION_COMMAND,
  steelCatalogueToLookupTable,
  STEEL_PROPERTY_BY_KEY,
  STRUCTURAL_PACK,
  W_BEAM_DESIGN_CALC,
  W_BEAM_SIZING_SECTION_KEY,
  W_BEAM_SIZING_STATE_KEY,
  structuralLoadPath,
  wBeamDesignInputSchema,
  type SteelCatalogueFile,
  type SteelPropertyKey,
  type WBeamDesignInput,
} from "../src";
import { BEAM_TYPE, twoBayFrame } from "./two-bay-frame";

const SET = PackSet.create([STRUCTURAL_PACK]);
const SOURCE = { publication: "Synthetic W-beam design fixtures", release: "test-only", consistentWith: "invented properties for independent equation checks" };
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
const BASE_PROPERTIES = {
  W: 26,
  Ix: 301,
  bf_2tf: 7,
  h_tw: 44,
  Zx: 40,
  Sx: 37.6,
  ry: 2,
  d: 16,
  tw: 0.25,
  rts: 2.5,
  J: 1,
  ho: 15,
} as const;
type Props = Readonly<Partial<Record<SteelPropertyKey, number>>>;

const printed = (value: number) => Number(value.toPrecision(3)).toString();
function metricSource(key: SteelPropertyKey, value: number): string {
  const property = STEEL_PROPERTY_BY_KEY.get(key);
  if (!property) throw new Error("Unknown steel property " + key);
  if (property.metric) return printed(convert(value, property.unit as never, property.metric.unit as never) / property.metric.scale);
  return printed(convert(value, "plf", "N/m") / 9.80665);
}

function makeCatalogue(rows: readonly { designation: string; properties: Props; unverified?: readonly SteelPropertyKey[] }[]) {
  let file: SteelCatalogueFile = {
    format: "mutinybim.steel-shapes",
    version: 3,
    source: SOURCE,
    shapes: rows.map(({ designation, properties }) => ({
      type: "W",
      manual: designation,
      edi: designation,
      metricManual: designation + "-METRIC",
      metricEdi: designation + "-METRIC",
      specialNote: "F",
      values: Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, String(value)])),
      metricValues: Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, metricSource(key as SteelPropertyKey, value)])),
      propertyVerification: {},
      legacyPropertyVerification: {},
    })),
  };
  for (const row of rows) {
    for (const key of Object.keys(row.properties) as SteelPropertyKey[]) {
      if (row.unverified?.includes(key)) continue;
      file = recordSteelPropertyVerification(file, row.designation, key, {
        method: "independent_calculation",
        reference: "Synthetic regression fixture",
        location: row.designation + " " + key,
        checkedBy: "Test fixture only; not a licensed reviewer",
        checkedAt: "2026-01-01T00:00:00.000Z",
        note: "Fabricated data for software verification only; not AISC data or engineering evidence.",
      });
    }
  }
  return steelCatalogueToLookupTable(file, { id: "struct.steel_sections.w-beam-design-test" });
}

const TABLE_301 = makeCatalogue([{ designation: "W-SYNTH-301", properties: BASE_PROPERTIES }]);
function input(overrides: Record<string, unknown> = {}): WBeamDesignInput {
  return wBeamDesignInputSchema.parse({
    beam_id: "B2",
    catalogue: TABLE_301,
    candidate_designations: ["W-SYNTH-301"],
    design_basis: "LRFD",
    fy_ksi: 50,
    e_ksi: 29000,
    unbraced_length_ft: 6,
    mu_excluding_self_weight_kip_ft: 80,
    vu_excluding_self_weight_kip: 20,
    strength_self_weight_factor: 1.2,
    restraints: RESTRAINTS,
    service_loads_complete: true,
    // Candidate self-weight is supplied by the section row and added once.
    service_dead: { uniform_plf: 0, point_loads: [] },
    service_live: { uniform_plf: 500, point_loads: [] },
    service_equipment: { uniform_plf: 0, point_loads: [{ p_lbf: 2000, a_ft: 10, label: "synthetic RTU" }] },
    live_limit_denominator: 360,
    total_limit_denominator: 240,
    ...overrides,
  }) as WBeamDesignInput;
}

function unassignedModel(): ModelState {
  const model = twoBayFrame();
  const beam = model.elements.B2;
  if (beam?.kind !== "beam") throw new Error("Expected synthetic B2 beam");
  const { typeId: _typeId, ...untyped } = beam;
  return { ...model, elements: { ...model.elements, B2: { ...untyped, sectionName: "" } } };
}

function beamSection(model: ModelState, beamId: string): string | null {
  const beam = model.elements[beamId];
  if (beam?.kind !== "beam") return null;
  const section = beam.values?.["struct.section"];
  return typeof section === "string" && section.trim() ? section.trim() : null;
}

describe("struct.w_beam_design and explicit section application", () => {
  it("registers a model-linked design calculation", () => {
    expect(W_BEAM_DESIGN_CALC.info).toMatchObject({ id: "struct.w_beam_design", domain: "struct", needsModel: true, version: "1.3.3" });
    expect(W_BEAM_DESIGN_CALC.info.inputSchema).toHaveProperty("oneOf");
  });

  it("matches independent B2 live and total deflection values and the asymmetric peak station", () => {
    const model = twoBayFrame();
    const modeledB2 = withPackSet(SET, () => structuralLoadPath(model)).beams.find((beam) => beam.id === "B2");
    expect(modeledB2).toBeDefined();
    if (!modeledB2) throw new Error("Missing modeled B2");
    expect(to(modeledB2.uniformDead, "plf")).toBeCloseTo(26, 8);
    expect(to(modeledB2.uniformLive, "plf")).toBeCloseTo(500, 8);
    expect(modeledB2.pointLoads).toHaveLength(1);
    const equipment = modeledB2.pointLoads[0];
    if (!equipment) throw new Error("Missing synthetic RTU load");
    expect(to(equipment.load, "lbf")).toBeCloseTo(2000, 8);
    expect(to(equipment.at, "ft")).toBeCloseTo(10, 8);
    const result = runWBeamDesign(input(), model);
    const detail = result.detail as { status: string; span_ft: number; candidates: readonly { live_deflection_in: number; live_peak_ft: number; live_ratio: number; total_deflection_in: number; total_peak_ft: number; total_ratio: number; live_pass: boolean; total_pass: boolean }[] };
    expect(detail.span_ft).toBeCloseTo(30, 10);
    expect(detail.candidates).toHaveLength(1);
    const b2 = detail.candidates[0];
    if (!b2) throw new Error("Missing B2 candidate result");
    // Independent elastic simple-beam equations: 500 plf live uniform load;
    // the total case adds 2 kip at 10 ft and candidate self-weight of 26 plf.
    // The total peak station is the interior zero-slope station for the asymmetric case.
    expect(b2.live_deflection_in).toBeCloseTo(1.0439340131, 8);
    expect(b2.live_peak_ft).toBeCloseTo(15, 8);
    expect(b2.live_ratio).toBeCloseTo(360 / 1.0439340131, 5);
    expect(b2.live_ratio).toBeCloseTo(345, 0);
    expect(b2.total_deflection_in).toBeCloseTo(1.2882068803, 8);
    expect(b2.total_peak_ft).toBeCloseTo(14.799405, 5);
    expect(b2.total_ratio).toBeCloseTo(360 / 1.2882068803, 5);
    expect(b2.total_ratio).toBeCloseTo(279, 0);
    expect(b2.live_pass).toBe(false);
    expect(b2.total_pass).toBe(true);
    expect(detail.status).toBe("no_solution");
  });

  it("does not select a falsely stiff candidate when Ix contradicts Sx and depth", () => {
    // At the same 16-inch depth and Sx, doubling Ix would halve the calculated
    // deflection and turn a failing L/360 check into an apparent pass.
    const catalogue = makeCatalogue([{ designation: "W-SYNTH-301", properties: { ...BASE_PROPERTIES, Ix: 602 } }]);
    expect(runWBeamDesign(input({ catalogue }), twoBayFrame()).detail).toMatchObject({
      status: "incomplete", selected_designation: null, candidates: [{
        evaluation: "unevaluable", diagnostics: [expect.stringMatching(/Ix/)], live_pass: null, total_pass: null,
      }],
    });
  });

  it("selects the lightest candidate passing strength and explicit service limits", () => {
    const table = makeCatalogue([
      { designation: "W-SYNTH-LIGHT", properties: { ...BASE_PROPERTIES, W: 26, Ix: 250, Sx: 31.25 } },
      { designation: "W-SYNTH-STIFF", properties: { ...BASE_PROPERTIES, W: 30, Ix: 350, Sx: 43.75, Zx: 47 } },
      { designation: "W-SYNTH-HEAVY", properties: { ...BASE_PROPERTIES, W: 40, Ix: 500, Sx: 62.5, Zx: 67 } },
    ]);
    const request = input({ catalogue: table, candidate_designations: ["W-SYNTH-LIGHT", "W-SYNTH-STIFF", "W-SYNTH-HEAVY"], live_limit_denominator: 300 });
    const result = runPackCalc(SET, { calc: "struct.w_beam_design", inputs: request, model: twoBayFrame() });
    if (!result.ok) throw new Error(result.reason);
    const detail = result.run.detail as { status: string; selected_designation: string | null; diagnostics: readonly string[]; candidates: readonly { designation: string; status: string; evaluation: string; diagnostics: readonly string[] }[] };
    expect(detail.status).toBe("selected");
    expect(detail.selected_designation).toBe("W-SYNTH-STIFF");
    expect(detail.candidates.map((candidate) => [candidate.designation, candidate.status, candidate.evaluation])).toEqual([
      ["W-SYNTH-LIGHT", "fail", "verified_fail"], ["W-SYNTH-STIFF", "pass", "verified_pass"], ["W-SYNTH-HEAVY", "pass", "verified_pass"],
    ]);
    expect(detail.diagnostics.join(" ")).toContain("Verified failing candidate W-SYNTH-LIGHT");
    expect(detail.candidates[0]?.diagnostics.join(" ")).toContain("Live-load deflection exceeds");
  });

  it("routes explicit ASD required strengths through the ASD resistance factors", () => {
    const lrfd = input() as Extract<WBeamDesignInput, { design_basis: "LRFD" }>;
    const { mu_excluding_self_weight_kip_ft: _mu, vu_excluding_self_weight_kip: _vu, ...common } = lrfd;
    const asd = wBeamDesignInputSchema.parse({
      ...common,
      design_basis: "ASD",
      ma_excluding_self_weight_kip_ft: 80,
      va_excluding_self_weight_kip: 20,
      strength_self_weight_factor: 1,
      live_limit_denominator: 300,
    }) as WBeamDesignInput;
    const detail = runWBeamDesign(asd, twoBayFrame()).detail as { status: string; candidates: readonly { flexural_utilization: number | null; shear_utilization: number | null }[] };
    expect(detail.status).toBe("selected");
    expect(detail.candidates[0]?.flexural_utilization).toBeCloseTo(82.925 / ((50 * 40 / 12) / 1.67), 8);
    expect(detail.candidates[0]?.shear_utilization).toBeCloseTo(20.39 / (120 / 1.5), 8);
  });

  it("withholds selection for zero strength demands under applied service loads while allowing self-weight alone", () => {
    const noDemand = input({ mu_excluding_self_weight_kip_ft: 0, vu_excluding_self_weight_kip: 0, live_limit_denominator: 240 });
    const empty = { uniform_plf: 0, point_loads: [] };
    const model = twoBayFrame();
    for (const service of [{}, { service_live: empty }, { service_equipment: empty }]) {
      const result = runWBeamDesign({ ...noDemand, ...service }, model);
      expect(result.detail).toMatchObject({ status: "incomplete", selected_designation: null });
      expect(result.issues[0]?.message).toMatch(/both strength demands/);
    }
    const selfWeight = runWBeamDesign({ ...noDemand, service_live: empty, service_equipment: empty }, model);
    expect(selfWeight.detail).toMatchObject({ status: "selected", selected_designation: "W-SYNTH-301" });
  });

  it("refuses unknown loading, out-of-span loads and unverified properties", () => {
    const unknown = runWBeamDesign(input({ service_loads_complete: false }), twoBayFrame());
    expect((unknown.detail as { status: string }).status).toBe("incomplete");
    expect(unknown.issues.some((issue) => issue.message.includes("incomplete or unknown"))).toBe(true);

    const outside = runWBeamDesign(input({ service_equipment: { uniform_plf: 0, point_loads: [{ p_lbf: 2000, a_ft: 31 }] } }), twoBayFrame());
    expect((outside.detail as { candidates: readonly { status: string }[] }).candidates[0]?.status).toBe("incomplete");

    const unverifiedTable = makeCatalogue([{ designation: "W-SYNTH-301", properties: BASE_PROPERTIES, unverified: ["Ix"] }]);
    const refused = runWBeamDesign(input({ catalogue: unverifiedTable }), twoBayFrame());
    const candidate = (refused.detail as { candidates: readonly { status: string; diagnostics: readonly string[] }[] }).candidates[0];
    expect(candidate).toMatchObject({ status: "incomplete", diagnostics: expect.arrayContaining([expect.stringContaining("Ix")]) });
    expect((refused.detail as { selected_designation: string | null }).selected_designation).toBeNull();
  });

  it("marks a passing recommendation provisional when an unknown-weight candidate could be lighter", () => {
    const table = makeCatalogue([
      { designation: "W-SYNTH-PASS", properties: { ...BASE_PROPERTIES, W: 30, Ix: 350, Sx: 43.75, Zx: 47 } },
      { designation: "W-SYNTH-UNKNOWN", properties: { W: 20 }, unverified: ["W"] },
    ]);
    const result = runWBeamDesign(input({ catalogue: table, candidate_designations: ["W-SYNTH-PASS", "W-SYNTH-UNKNOWN"], live_limit_denominator: 300 }), twoBayFrame());
    const detail = result.detail as {
      status: string;
      selected_designation: string | null;
      provisional_designation: string | null;
      diagnostics: readonly string[];
      candidates: readonly { status: string; evaluation: string; diagnostics: readonly string[] }[];
    };
    expect(detail).toMatchObject({
      status: "provisional",
      selected_designation: null,
      provisional_designation: "W-SYNTH-PASS",
    });
    expect(detail.candidates.map((candidate) => [candidate.status, candidate.evaluation])).toEqual([
      ["pass", "verified_pass"], ["incomplete", "unevaluable"],
    ]);
    expect(detail.diagnostics.join(" ")).toContain("Unevaluable candidate W-SYNTH-UNKNOWN");
    expect(detail.candidates[1]?.diagnostics.join(" ")).toContain("W");
    expect(result.values.find((value) => value.key === "w_beam_provisional_section")?.value).toBe("W-SYNTH-PASS");
    expect(result.issues.some((issue) => issue.message.includes("is provisional"))).toBe(true);

    const refused = withPackSet(SET, () => executeCommand(unassignedModel(), {
      type: SET_W_BEAM_SECTION_COMMAND,
      beam_id: "B2",
      designation: "W-SYNTH-PASS",
      mode: "initial",
      run_key: "provisional-run",
      catalogue_publication: SOURCE.publication,
      catalogue_release: SOURCE.release,
      reason: "A provisional candidate must not be applied.",
      design_input: input({ catalogue: table, candidate_designations: ["W-SYNTH-PASS", "W-SYNTH-UNKNOWN"], live_limit_denominator: 300 }),
    }));
    expect(refused.ok).toBe(false);
  });

  it("proves the lightest passing candidate when unevaluable candidates have greater verified weight", () => {
    const table = makeCatalogue([
      { designation: "W-SYNTH-LIGHT-PASS", properties: { ...BASE_PROPERTIES, W: 30, Ix: 350, Sx: 43.75, Zx: 47 } },
      { designation: "W-SYNTH-HEAVY-UNKNOWN", properties: { W: 45 } },
    ]);
    const result = runWBeamDesign(input({ catalogue: table, candidate_designations: ["W-SYNTH-LIGHT-PASS", "W-SYNTH-HEAVY-UNKNOWN"], live_limit_denominator: 300 }), twoBayFrame());
    const detail = result.detail as { status: string; selected_designation: string | null; candidates: readonly { evaluation: string; weight_plf: number | null }[]; diagnostics: readonly string[] };
    expect(detail).toMatchObject({ status: "selected", selected_designation: "W-SYNTH-LIGHT-PASS" });
    expect(detail.candidates.map((candidate) => [candidate.evaluation, candidate.weight_plf])).toEqual([
      ["verified_pass", 30], ["unevaluable", 45],
    ]);
    expect(detail.diagnostics.join(" ")).toContain("Unevaluable candidate W-SYNTH-HEAVY-UNKNOWN");
  });

  it("uses the kernel element edit and refuses unsupported sections, non-steel beams and older peers", () => {
    const model = unassignedModel();
    const beam = model.elements.B2;
    if (beam?.kind !== "beam") throw new Error("Expected synthetic B2 beam");
    const command = {
      type: SET_W_BEAM_SECTION_COMMAND, beam_id: "B2", designation: "w12×26",
      mode: "manual_override", expected_current_section: null, run_key: "review",
      catalogue_publication: SOURCE.publication, catalogue_release: SOURCE.release, reason: "Synthetic override.",
    };
    const precast = { ...model, elements: { ...model.elements, B2: { ...beam, classId: "struct.beam_precast" } } };
    expect(runWBeamDesign(input(), precast).detail).toMatchObject({ status: "incomplete" });
    const denied = withUpgradePolicy(() => false, () => withPackSet(SET, () => executeCommand(model, command)));
    expect(denied.ok).toBe(false);
    withUpgradePolicy(() => true, () => withPackSet(SET, () => {
      expect(executeCommand(precast, command).ok).toBe(false);
      const removed = { ...beam, deleted: true };
      const deleted = { ...model, elements: { ...model.elements, B2: removed } };
      expect(runWBeamDesign(input(), deleted).detail).toMatchObject({ status: "incomplete", selected_designation: null });
      expect(executeCommand(deleted, command).ok).toBe(false);
      for (const designation of ["W-UNKNOWN", "12DT30"]) expect(executeCommand(model, { ...command, designation }).ok).toBe(false);
      // A legacy catalogue name still drives the drawn section, even without a type or an explicit value.
      const legacy = { ...model, elements: { ...model.elements, B2: { ...beam, sectionName: "W16X26" } } };
      expect(executeCommand(legacy, command).ok).toBe(false);
      const override = executeCommand(legacy, { ...command, expected_current_section: "W16X26" });
      if (!override.ok) throw new Error(override.error.message);
      expect(override.model.elements.B2).toMatchObject({ sectionName: "W12X26", widthMm: 164.8, depthMm: 309.9 });
      const direct = executeCommand(model, { type: "set_element_values", elementIds: [beam.id], values: { "struct.section": "W12X26" } });
      const sized = executeCommand(model, command);
      if (!direct.ok) throw new Error(direct.error.message);
      if (!sized.ok) throw new Error(sized.error.message);
      const expected = direct.model.elements.B2;
      const actual = sized.model.elements.B2;
      if (expected?.kind !== "beam" || actual?.kind !== "beam") throw new Error("Expected B2 after both edits");
      expect(actual.values).toMatchObject({ mark: "B2", "struct.section": "W12X26", [W_BEAM_SIZING_SECTION_KEY]: "W12X26" });
      expect({ ...actual, values: expected.values }).toEqual(expected);
    }));
    expect(beamSection(model, "B2")).toBeNull();
  });

  it.each(["B2", BEAM_TYPE])("refuses an unassigned preview when %s has a malformed section", (id) => {
    const model = twoBayFrame();
    const source = model.elements[id];
    if (source?.kind !== "beam" && source?.kind !== "element_type") throw new Error("Missing beam or type");
    for (const value of [42, false]) {
      const invalid = { ...source, values: { ...source.values, "struct.section": value } };
      const changed: ModelState = { ...model, elements: { ...model.elements, [id]: invalid } };
      const result = withUpgradePolicy(() => true, () => withPackSet(SET, () => executeCommand(changed, {
        type: SET_W_BEAM_SECTION_COMMAND, beam_id: "B2", designation: "W12X26",
        mode: "manual_override", expected_current_section: null, run_key: "review",
        catalogue_publication: SOURCE.publication, catalogue_release: SOURCE.release, reason: "Synthetic override.",
      })));
      if (result.ok) throw new Error("A malformed section was replaced without review");
      expect(result.error.message).toContain("struct.section");
      const beam = changed.elements.B2;
      if (beam?.kind !== "beam") throw new Error("Missing beam");
      expect(beam.values?.[W_BEAM_SIZING_STATE_KEY]).toBeUndefined();
    }
  });

  it("cannot use a deeper calculation row to assign a shallower model profile with the same label", () => withUpgradePolicy(() => true, () => {
    const model = unassignedModel();
    const designation = "W12X26";
    const design = input({
      catalogue: makeCatalogue([{ designation, properties: BASE_PROPERTIES }]),
      candidate_designations: [designation], live_limit_denominator: 300,
    });
    const attempt = withPackSet(SET, () => executeCommand(model, {
      type: SET_W_BEAM_SECTION_COMMAND, beam_id: "B2", designation, mode: "initial",
      run_key: "profile-conflict", catalogue_publication: SOURCE.publication, catalogue_release: SOURCE.release,
      reason: "Synthetic profile discrepancy", design_input: design,
    }));
    expect(attempt).toMatchObject({ ok: false });
    expect(runWBeamDesign(design, model).detail).toMatchObject({
      status: "incomplete", selected_designation: null,
      candidates: [{ diagnostics: [expect.stringMatching(/drawing profile.*depth/)] }],
    });
    expect(beamSection(model, "B2")).toBeNull();
  }));

  it("withholds sizing and assignment when verified area rules out the supplied Zx", () => withUpgradePolicy(() => true, () => {
    const model = unassignedModel();
    const designation = "W16X26";
    const design = (Zx: number) => input({
      catalogue: makeCatalogue([{ designation, properties: { ...BASE_PROPERTIES, d: 15.7, Sx: 38.4, A: 7.68, Zx } }]),
      candidate_designations: [designation], live_limit_denominator: 300, mu_excluding_self_weight_kip_ft: 240,
    });
    // Zx = 80 would give 300 kip·ft against 243.51 required, but A × d/2 is only 60.288 in³.
    const impossible = design(80);
    expect(runWBeamDesign(impossible, model).detail).toMatchObject({
      status: "incomplete", selected_designation: null,
      candidates: [{ evaluation: "unevaluable", diagnostics: [expect.stringMatching(/Zx.*A × d/)] }],
    });
    expect(withPackSet(SET, () => executeCommand(model, {
      type: SET_W_BEAM_SECTION_COMMAND, beam_id: "B2", designation, mode: "initial",
      run_key: "area-conflict", catalogue_publication: SOURCE.publication, catalogue_release: SOURCE.release,
      reason: "Synthetic inconsistent section modulus", design_input: impossible,
    }))).toMatchObject({ ok: false });
    expect(beamSection(model, "B2")).toBeNull();
    expect(runWBeamDesign(design(40), model).detail).toMatchObject({
      status: "no_solution", candidates: [{ evaluation: "verified_fail" }],
    });
  }));

  it("rechecks sizing proposals, preserves engineer overrides, and rejects forged or stale edits", () => withUpgradePolicy(() => true, () => {
    const model = unassignedModel();
    const table = makeCatalogue([
      { designation: "W16X26", properties: { ...BASE_PROPERTIES, d: 15.7, Sx: 38.4 } },
      { designation: "W21X44", properties: { ...BASE_PROPERTIES, W: 44, Ix: 843, Zx: 90, Sx: 81.6, d: 20.7, tw: 0.35 } },
    ]);
    const design = input({ catalogue: table, candidate_designations: ["W16X26", "W21X44"], live_limit_denominator: 300 });
    const proposal = runWBeamDesign(design, model).detail as { status: string; selected_designation: string | null };
    expect(proposal).toMatchObject({ status: "selected", selected_designation: "W16X26" });
    const command = {
      type: SET_W_BEAM_SECTION_COMMAND,
      beam_id: "B2",
      designation: "W16X26",
      mode: "initial",
      run_key: "preview-run-key",
      catalogue_publication: SOURCE.publication,
      catalogue_release: SOURCE.release,
      reason: "Lightest evaluated synthetic candidate passes the explicit checks.",
      design_input: design,
    };
    const original = model.elements.B2;
    if (original?.kind !== "beam" || original.placement?.kind !== "line") throw new Error("Missing B2 placement");
    for (const change of [{ endOffsetMm: 3048 }, { rollDeg: 90 }, { topLevelId: original.placement.levelId }]) {
      const moved = { ...original, placement: { ...original.placement, ...change } };
      const changed = { ...model, elements: { ...model.elements, B2: moved } };
      expect(runWBeamDesign(design, changed).detail).toMatchObject({ status: "incomplete", selected_designation: null });
      expect(withPackSet(SET, () => executeCommand(changed, command)).ok).toBe(false);
    }
    const sized = { ...model, elements: { ...model.elements, B2: { ...original, widthMm: 70, depthMm: 100 } } };
    expect(withPackSet(SET, () => executeCommand(sized, command))).toMatchObject({ ok: false, error: { message: expect.stringMatching(/explicit dimensions/) } });
    expect(sized.elements.B2).toMatchObject({ widthMm: 70, depthMm: 100 });
    const nominal = { ...sized, elements: { ...sized.elements, B2: { ...sized.elements.B2, values: { ...original.values, "struct.section": "W12X26" } } } };
    expect(withPackSet(SET, () => runWBeamDesign(design, nominal)).detail).toMatchObject({ status: "selected" });
    expect(withPackSet(SET, () => executeCommand(nominal, command)).ok).toBe(false);
    const sectionOutline = [{ x: -35, y: 0 }, { x: -35, y: -100 }, { x: 35, y: -100 }, { x: 35, y: 0 }];
    const custom = { ...model, elements: { ...model.elements, B2: { ...original, sectionOutline, widthMm: 70, depthMm: 100 } } };
    expect(runWBeamDesign(design, custom).detail).toMatchObject({ status: "incomplete", selected_designation: null });
    for (const mode of ["initial", "reoptimize"]) {
      const refused = withPackSet(SET, () => executeCommand(custom, { ...command, mode, expected_current_section: null }));
      expect(refused).toMatchObject({ ok: false, error: { message: expect.stringMatching(/outline/) } });
    }
    expect(custom.elements.B2.sectionOutline).toEqual(sectionOutline);
    const { design_input: _inputs, ...manualCommand } = command;
    expect(withPackSet(SET, () => executeCommand(model, manualCommand)).ok).toBe(false);
    const replaced = withPackSet(SET, () => executeCommand(custom, { ...manualCommand, mode: "manual_override", expected_current_section: null }));
    if (!replaced.ok) throw new Error(replaced.error.message);
    expect(replaced.model.elements.B2).toMatchObject({ id: "B2", sectionName: "W16X26", values: { [W_BEAM_SIZING_STATE_KEY]: "engineer_selected" } });
    expect(replaced.model.elements.B2).not.toHaveProperty("sectionOutline");
    const legacy = { ...model, elements: { ...model.elements, B2: { ...original, sectionName: "W12X26" } } };
    expect(withPackSet(SET, () => executeCommand(legacy, command)).ok).toBe(false);
    const applied = withPackSet(SET, () => executeCommand(model, command));
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error(applied.error.message);
    const assigned = applied.model.elements.B2;
    if (assigned?.kind !== "beam") throw new Error("The W-beam command removed B2");
    expect(assigned.values).toMatchObject({
      "struct.section": "W16X26",
      [W_BEAM_SIZING_STATE_KEY]: "calculation_selected",
      [W_BEAM_SIZING_SECTION_KEY]: "W16X26",
    });

    const forged = withPackSet(SET, () => executeCommand(model, { ...command, designation: "W-NOT-SELECTED" }));
    expect(forged.ok).toBe(false);
    const forgedSource = withPackSet(SET, () => executeCommand(model, { ...command, catalogue_publication: "ANSI/AISC 360-22", catalogue_release: "2022" }));
    expect(forgedSource.ok).toBe(false);
    const stale = withPackSet(SET, () => executeCommand(applied.model, { ...command, mode: "reoptimize", expected_current_section: "W-STALE" }));
    expect(stale.ok).toBe(false);

    const rolled = { ...assigned, placement: { ...original.placement, rollDeg: 90 } };
    const changedAfterPreview = { ...applied.model, elements: { ...applied.model.elements, B2: rolled } };
    expect(withPackSet(SET, () => executeCommand(changedAfterPreview, {
      ...command, mode: "reoptimize", expected_current_section: "W16X26",
    })).ok).toBe(false);
    const reoptimized = withPackSet(SET, () => executeCommand(applied.model, { ...command, mode: "reoptimize", expected_current_section: "W16X26" }));
    expect(reoptimized.ok).toBe(true);
    if (!reoptimized.ok) throw new Error(reoptimized.error.message);
    const { design_input: _designInput, ...manualBase } = command;
    const manual = withPackSet(SET, () => executeCommand(reoptimized.model, {
      ...manualBase,
      mode: "manual_override",
      designation: "W21X44",
      expected_current_section: "W16X26",
    }));
    expect(manual.ok).toBe(true);
    if (!manual.ok) throw new Error(manual.error.message);
    const manuallyAssigned = manual.model.elements.B2;
    if (manuallyAssigned?.kind !== "beam") throw new Error("The manual override removed B2");
    expect(manuallyAssigned.values).toMatchObject({
      "struct.section": "W21X44",
      [W_BEAM_SIZING_STATE_KEY]: "engineer_selected",
    });

    // Recalculation is read-only. An automatic proposal may identify a lighter
    // size, but it must not replace the engineer-selected section in the model.
    const modelBeforeRecalculation = JSON.stringify(manual.model);
    const sameLoads = runWBeamDesign(design, manual.model);
    expect((sameLoads.detail as { status: string; selected_designation: string | null }).selected_designation).toBe("W16X26");
    expect(JSON.stringify(manual.model)).toBe(modelBeforeRecalculation);
    expect(beamSection(manual.model, "B2")).toBe("W21X44");

    // A load change that makes the manually selected section fail is reported;
    // calculation does not mutate or silently replace the engineer's choice.
    const changedLoads = input({
      catalogue: table,
      candidate_designations: ["W21X44"],
      live_limit_denominator: 300,
      mu_excluding_self_weight_kip_ft: 1_000_000,
      vu_excluding_self_weight_kip: 1_000_000,
      service_live: { uniform_plf: 1_000_000, point_loads: [] },
    });
    const failedManual = runWBeamDesign(changedLoads, manual.model);
    expect((failedManual.detail as { status: string; selected_designation: string | null }).status).toBe("no_solution");
    expect((failedManual.detail as { candidates: readonly { designation: string; evaluation: string; status: string }[] }).candidates).toMatchObject([
      { designation: "W21X44", evaluation: "verified_fail", status: "fail" },
    ]);
    expect(beamSection(manual.model, "B2")).toBe("W21X44");

    const failedReoptimization = withPackSet(SET, () => executeCommand(manual.model, {
      ...command,
      mode: "reoptimize",
      expected_current_section: "W21X44",
      design_input: changedLoads,
    }));
    expect(failedReoptimization.ok).toBe(false);
    expect(beamSection(manual.model, "B2")).toBe("W21X44");

    const initialAfterOverride = withPackSet(SET, () => executeCommand(manual.model, {
      ...command,
      design_input: design,
    }));
    expect(initialAfterOverride.ok).toBe(false);
  }));
});
