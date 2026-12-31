/**
 * @jest-environment node
 *
 * `struct.shear_wall_from_model` (#2318) through the real registry
 * (`runPackCalc`) with the first-party set in force, tested against real
 * modeled `wall` + hosted `opening` elements AND standalone explicit wall
 * geometry, plus its live calculation sheet block (`MODELED_SHEAR_WALL_SHEET`).
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import {
  MODELED_SHEAR_WALL_CALC,
  MODELED_SHEAR_WALL_INPUTS_NOTE,
  MODELED_SHEAR_WALL_REFERENCES,
  MODELED_SHEAR_WALL_SHEET,
  modeledShearWallSheetOptions,
  modeledShearWallSheetSpec,
  type ModeledShearWallResult,
} from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic test value";
const s = (value: number) => ({ value, source: SRC });
const FT = 304.8;
const IN = 25.4;

type Run = Extract<ReturnType<typeof runPackCalc>, { ok: true }>["run"];

function applyCmds(base: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () =>
    commands.reduce((cur, cmd) => {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      return { ...res.model, revision: (cur.revision + 1) as Revision };
    }, base),
  );
}

function buildModel(commands: readonly Command[]): ModelState {
  const empty: ModelState = { modelId: "test-sw-model", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return applyCmds(empty, commands);
}

function run(inputs: unknown, model: ModelState | null = null): Run {
  const r = runPackCalc(SET, { calc: "struct.shear_wall_from_model", inputs, ...(model ? { model } : {}) });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}

function refused(inputs: unknown, model: ModelState | null = null): string {
  const r = runPackCalc(SET, { calc: "struct.shear_wall_from_model", inputs, ...(model ? { model } : {}) });
  if (r.ok) throw new Error("struct.shear_wall_from_model ran on inputs it should refuse");
  return r.reason;
}

const value = (r: Run, key: string) => r.values.find((v) => v.key === key)?.value;
const unit = (r: Run, key: string) => r.values.find((v) => v.key === key)?.unit;

describe("struct.shear_wall_from_model (fed from modeled walls)", () => {
  const modelWithOpenings = () =>
    buildModel([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      // Wall 1 along X at y = 0: 24 ft long, 10 ft tall, 5.5 in thick
      {
        type: "create_element",
        elementId: "W-N1",
        levelId: "L1",
        kind: "wall",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 24 * FT, y: 0 } },
        size: { thicknessMm: 5.5 * IN, heightMm: 10 * FT },
      },
      // Door D1 at offset 9.5 ft, width 3 ft -> cuts [8, 11] ft
      {
        type: "create_hosted",
        elementId: "D-1",
        kind: "opening",
        openingType: "door",
        hostId: "W-N1",
        s: 9.5 * FT,
        side: 1,
        mark: "D1",
        size: { widthMm: 3 * FT, heightMm: 7 * FT },
      },
      // Window WIN1 at offset 18 ft, width 4 ft -> cuts [16, 20] ft
      {
        type: "create_hosted",
        elementId: "WIN-1",
        kind: "opening",
        openingType: "window",
        hostId: "W-N1",
        s: 18 * FT,
        side: 1,
        mark: "W1",
        size: { widthMm: 4 * FT, heightMm: 4 * FT },
      },
      // Wall 2 along same X line (y = 0) from x = 30 ft to 42 ft: 12 ft solid wall, 10 ft tall
      {
        type: "create_element",
        elementId: "W-N2",
        levelId: "L1",
        kind: "wall",
        placement: { kind: "line", start: { x: 30 * FT, y: 0 }, end: { x: 42 * FT, y: 0 } },
        size: { thicknessMm: 5.5 * IN, heightMm: 10 * FT },
      },
      // Perpendicular wall along Y at x = 0 (must NOT be picked by axis: "x", axis_coord_ft: 0)
      {
        type: "create_element",
        elementId: "W-E1",
        levelId: "L1",
        kind: "wall",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 20 * FT } },
        size: { thicknessMm: 5.5 * IN, heightMm: 10 * FT },
      },
    ]);

  it("extracts modeled wall length, height, thickness and subtracts door + window openings by wall_ids", () => {
    const model = modelWithOpenings();
    // W-N1 (24 ft x 10 ft) with D1 [8,11] & WIN1 [16,20] -> piers 8 ft, 5 ft, 4 ft.
    // With aspect_ratio_limit = 2.0, 4 ft pier (h/L = 2.5) is excluded -> counted sum(L) = 13 ft.
    // V = 13 kip -> v = 1000 plf; w_D = 200 plf (f_D = 1.0) -> T1 = 9.2 kip, T2 = 9.5 kip (governs).
    const r = run(
      {
        wall_ids: ["W-N1"],
        line_shear_kip: s(13),
        dead_load_plf: s(200),
        dead_load_factor: s(1),
        dead_load_justification: "Synthetic load already factored for this combination.",
        unit_shear_capacity_plf: s(1200),
        aspect_ratio_limit: s(2.0),
      },
      model,
    );
    expect(value(r, "wall_count")).toBe(1);
    expect(value(r, "opening_count")).toBe(2);
    expect(value(r, "segment_count")).toBe(3);
    expect(value(r, "counted_segment_count")).toBe(2);
    expect(value(r, "gross_wall_length")).toBeCloseTo(24, 3);
    expect(value(r, "effective_shear_length")).toBeCloseTo(13, 3);
    expect([value(r, "unit_shear"), unit(r, "unit_shear")]).toEqual([1000, "plf"]);
    expect(value(r, "max_aspect_ratio")).toBeCloseTo(2.0, 3);
    expect([value(r, "max_overturning_moment"), unit(r, "max_overturning_moment")]).toEqual([80, "kip.ft"]);
    expect([value(r, "max_hold_down_tension"), unit(r, "max_hold_down_tension")]).toEqual([9.5, "kip"]);
    expect([value(r, "max_chord_compression"), unit(r, "max_chord_compression")]).toEqual([10.8, "kip"]);
    expect(value(r, "utilization")).toBeCloseTo(0.8333, 4);

    // Excluded slender pier and subtracted openings are transparently reported.
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("exceeds") === false && i.message.includes("h/L = 2.5 > 2"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message.includes("subtracted 2 hosted opening(s)"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === MODELED_SHEAR_WALL_INPUTS_NOTE)).toBe(true);

    const detail = r.detail as ModeledShearWallResult;
    expect(detail.walls[0]?.thicknessIn).toBeCloseTo(5.5, 3);
    expect(detail.segments.map((seg) => [Math.round(seg.lengthFt * 1e4) / 1e4, seg.counted])).toEqual([
      [8, true],
      [5, true],
      [4, false],
    ]);
  });

  it("selects all parallel walls along a level + axis line and excludes perpendicular walls", () => {
    const model = modelWithOpenings();
    // Level 1, axis "x" at y = 0 ft -> selects W-N1 (counted 13 ft) and W-N2 (12 ft solid) = 25 ft total counted!
    // V = 25 kip -> v = 1000 plf across all 3 counted piers (8 ft, 5 ft, 12 ft).
    const r = run(
      {
        level: "Level 1",
        axis: "x",
        axis_coord_ft: 0,
        line_shear_kip: s(25),
        dead_load_plf: s(200),
        dead_load_factor: s(1),
        dead_load_justification: "Synthetic load already factored for this combination.",
        unit_shear_capacity_plf: s(1250),
        aspect_ratio_limit: s(2.0),
      },
      model,
    );
    const detail = r.detail as ModeledShearWallResult;
    expect(detail.selection.mode).toBe("level_axis");
    expect(detail.selection.wallIds).toEqual(["W-N1", "W-N2"]);
    expect(value(r, "wall_count")).toBe(2);
    expect(value(r, "counted_segment_count")).toBe(3);
    expect(value(r, "gross_wall_length")).toBeCloseTo(36, 3);
    expect(value(r, "effective_shear_length")).toBeCloseTo(25, 3);
    expect(value(r, "unit_shear")).toBeCloseTo(1000, 2);
    expect(value(r, "utilization")).toBeCloseTo(0.8, 4);
    // W-N2 carries V = 25 * (12/25) = 12 kip, M_ot = 120 kip-ft (governs overturning).
    expect(value(r, "max_overturning_moment")).toBeCloseTo(120, 2);
  });

  it("returns null and explicit 'Not checked' warnings when optional capacity and aspect ratio limit are omitted", () => {
    const model = modelWithOpenings();
    const r = run({ wall_ids: ["W-N2"], line_shear_kip: s(6) }, model);
    expect(value(r, "unit_shear")).toBe(500);
    expect(value(r, "utilization")).toBeNull();
    expect(unit(r, "utilization")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: unit_shear_capacity_plf"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: aspect_ratio_limit"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message.includes("dead_load_plf was not given"))).toBe(true);
  });

  it("flags when all solid segments fail aspect_ratio_limit without dividing by zero", () => {
    const model = modelWithOpenings();
    const r = run(
      {
        wall_ids: ["W-N1"],
        line_shear_kip: s(10),
        unit_shear_capacity_plf: s(1000),
        aspect_ratio_limit: s(1.0), // piers are h/L = 1.25, 2.0, 2.5 -> none qualify
      },
      model,
    );
    expect(value(r, "counted_segment_count")).toBe(0);
    expect(value(r, "effective_shear_length")).toBe(0);
    expect(value(r, "unit_shear")).toBeNull();
    expect(value(r, "utilization")).toBeNull();
    expect(value(r, "max_hold_down_tension")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("No solid shear wall segment met aspect_ratio_limit"))).toBe(true);
  });

  it("flags when unit shear exceeds supplied capacity", () => {
    const model = modelWithOpenings();
    const r = run(
      {
        wall_ids: ["W-N2"],
        line_shear_kip: s(18),
        unit_shear_capacity_plf: s(1000),
      },
      model,
    );
    expect(value(r, "unit_shear")).toBe(1500);
    expect(value(r, "utilization")).toBe(1.5);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("exceeds supplied capacity"))).toBe(true);
  });

  it("refuses missing walls, non-wall IDs, zero/missing wall height, missing model, missing sources, and duplicate wall_ids", () => {
    const model = modelWithOpenings();
    expect(refused({ wall_ids: ["W-DOES-NOT-EXIST"], line_shear_kip: s(10) }, model)).toContain('Wall "W-DOES-NOT-EXIST" is not in the model');
    expect(refused({ wall_ids: ["D-1"], line_shear_kip: s(10) }, model)).toContain("not a wall");
    expect(refused({ wall_ids: ["W-N2", "W-N2"], line_shear_kip: s(10) }, model)).toContain("Duplicate wall_id");
    expect(refused({ wall_ids: ["W-N2"], line_shear_kip: s(10) }, null)).toContain("requires a model");
    expect(refused({ level: "NoSuchLevel", axis: "x", axis_coord_ft: 0, line_shear_kip: s(10) }, model)).toContain('No level "NoSuchLevel"');
    expect(refused({ level: "Level 1", axis: "x", axis_coord_ft: 999, line_shear_kip: s(10) }, model)).toContain("No straight walls on level");
    expect(refused({ wall_ids: ["W-N2"], line_shear_kip: 10 }, model)).toContain("line_shear_kip");
    expect(refused({ wall_ids: ["W-N2"], line_shear_kip: { value: 10, source: "" } }, model)).toContain("Say where this value came from");
    // Missing/zero height wall in model: must refuse rather than guess a default height!
    const badHeightModel: ModelState = {
      ...model,
      elements: {
        ...model.elements,
        "W-N2": { ...(model.elements["W-N2"] as Extract<ModelState["elements"][string], { kind: "wall" }>), height: 0 },
      },
    };
    expect(refused({ wall_ids: ["W-N2"], line_shear_kip: s(10) }, badHeightModel)).toContain("no valid positive modeled height");
  });

  it("uses only walls and openings standing in the requested phase", () => {
    const m = applyCmds(modelWithOpenings(), [
      { type: "create_phase", phaseId: "P1", name: "First stage" },
      { type: "create_phase", phaseId: "P2", name: "Rework" },
      { type: "set_element_phases", ids: ["W-N1", "W-N2", "D-1"], phaseCreated: "P1" },
      { type: "set_element_phases", ids: ["W-N2", "D-1"], phaseDemolished: "P2" },
    ]);
    const selection = { level: "Level 1", axis: "x", axis_coord_ft: 0, line_shear_kip: s(10) };
    const early = run({ ...selection, phase_id: "P1" }, m);
    const late = run({ ...selection, phase_id: "P2" }, m);
    expect(value(early, "wall_count")).toBe(2);
    expect(value(late, "wall_count")).toBe(1);
    expect(Number(value(early, "opening_count")) - Number(value(late, "opening_count"))).toBe(1);
    expect(refused({ wall_ids: ["W-N2"], phase_id: "P2", line_shear_kip: s(10) }, m)).toContain("does not stand");
    expect(refused({ ...selection, phase_id: "stale" }, m)).toContain("No phase");
    const removed = { ...m, elements: { ...m.elements, "W-N1": { ...m.elements["W-N1"]!, deleted: true as const } } };
    expect(refused({ wall_ids: ["W-N1"], line_shear_kip: s(10) }, removed)).toContain("is not in the model");
  });

  it("balances uniform uplift and opposing gravity at the actual chord centroids", () => {
    const base = { walls: [{ id: "W", length_ft: 8, height_ft: 10, openings: [] }], line_shear_kip: s(4), hold_down_offset_in: 6 };
    const r = run({ ...base, dead_load_plf: s(500), dead_load_factor: s(0.6), uplift_plf: s(100) });
    const seg = (r.detail as ModeledShearWallResult).segments[0]!;
    expect(seg.upliftMomentKipFt).toBeCloseTo(2.8);
    expect(seg.counterMomentKipFt).toBeCloseTo(8.4);
    expect(seg.holdDownTensionKip).toBeCloseTo(40 / 7 - 0.8);
    expect(seg.chordCompressionKip).toBeCloseTo(40 / 7 + 0.8);
    const bothLift = run({ ...base, uplift_plf: s(2000) });
    expect(value(bothLift, "max_chord_compression")).toBe(0);
    expect(value(bothLift, "max_hold_down_tension")).toBeCloseTo(13.71);
    expect(refused({ ...base, uplift_plf: 100 })).toContain("uplift_plf");
    expect(refused({ ...base, hold_down_offset_in: 48 })).toContain("no arm");
  });

  it("requires the stabilizing factor and distinguishes documented alternatives from provisional ones", () => {
    const base = { wall_ids: ["W-N2"], line_shear_kip: s(6), dead_load_plf: s(100) };
    const model = modelWithOpenings();
    expect(refused(base, model)).toContain("dead_load_factor");
    const alt = { ...base, load_basis: "LRFD" as const, dead_load_factor: s(1.1) };
    expect((run(alt, model).detail as ModeledShearWallResult).totals.provisional).toBe(true);
    const justified = run({ ...alt, dead_load_justification: "Vertical effect per project combination C6." }, model);
    expect((justified.detail as ModeledShearWallResult).totals.provisional).toBe(false);
    expect(justified.issues.some(i => i.message.includes("combination C6"))).toBe(true);
    expect(run({ ...alt, dead_load_factor: s(0.9) }, model).issues.some(i => i.message.includes("VERIFY DEAD LOAD"))).toBe(false);
  });

  it("ships 5 hand-worked reference cases pinned to the calc version", () => {
    expect(MODELED_SHEAR_WALL_CALC.references).toEqual(MODELED_SHEAR_WALL_REFERENCES);
    expect(MODELED_SHEAR_WALL_REFERENCES.length).toBeGreaterThanOrEqual(5);
    for (const c of MODELED_SHEAR_WALL_REFERENCES) {
      expect(c.version).toBe(MODELED_SHEAR_WALL_CALC.info.version);
      expect(c.source.kind).toBe("hand");
      const r = run(c.inputs);
      for (const [key, expected] of Object.entries(c.expect)) {
        const actual = value(r, key);
        if ("tol" in expected) {
          expect(typeof actual).toBe("number");
          expect(Math.abs(Number(actual) - expected.value)).toBeLessThanOrEqual(expected.tol);
          expect(unit(r, key)).toEqual(expected.unit);
        } else expect(actual).toEqual(expected.value);
      }
    }
  });

  it("renders a live calculation sheet block that updates when a hosted opening is added to the model", () => {
    const baseModel = buildModel([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      {
        type: "create_element",
        elementId: "W-1",
        levelId: "L1",
        kind: "wall",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } },
        size: { thicknessMm: 5.5 * IN, heightMm: 10 * FT },
      },
    ]);
    const options = modeledShearWallSheetOptions(
      {
        wall_ids: ["W-1"],
        line_shear_kip: s(10),
        dead_load_plf: s(200),
        dead_load_factor: s(1),
        dead_load_justification: "Synthetic load already factored for this combination.",
        uplift_plf: s(100),
        hold_down_offset_in: 6,
        load_basis: "LRFD",
        unit_shear_capacity_plf: s(800),
        aspect_ratio_limit: s(2.0),
      },
      "North Line A",
    );

    const specBefore = modeledShearWallSheetSpec(baseModel, { options });
    if ("refused" in specBefore) throw new Error(specBefore.refused);
    const evBefore = evaluateCalcSheet(baseModel, specBefore, { tables: { table: () => null }, limits: {} });
    if ("refused" in evBefore) throw new Error(evBefore.refused);
    expect(evBefore.values.unit_shear).toBeCloseTo(500, 3);
    expect(evBefore.values.utilization).toBeCloseTo(0.625, 4);

    // Add a 4 ft door centered at 10 ft -> remaining piers are 8 ft and 8 ft (sum(L) = 16 ft) -> v = 625 plf!
    const withDoor = applyCmds(baseModel, [
      {
        type: "create_hosted",
        elementId: "D-NEW",
        kind: "opening",
        openingType: "door",
        hostId: "W-1",
        s: 10 * FT,
        side: 1,
        mark: "D1",
        size: { widthMm: 4 * FT, heightMm: 7 * FT },
      },
    ]);
    const watch = MODELED_SHEAR_WALL_SHEET.additionalReads!(withDoor, { options });
    expect(watch(withDoor.elements["D-NEW"]!)).toBe(true);
    expect(watch(withDoor.elements["W-1"]!)).toBe(true);

    const specAfter = modeledShearWallSheetSpec(withDoor, { options });
    if ("refused" in specAfter) throw new Error(specAfter.refused);
    const evAfter = evaluateCalcSheet(withDoor, specAfter, { tables: { table: () => null }, limits: {} });
    if ("refused" in evAfter) throw new Error(evAfter.refused);
    expect(evAfter.values.unit_shear).toBeCloseTo(625, 3);
    expect(evAfter.values.utilization).toBeCloseTo(0.78125, 4);
    const rendered = renderCalcSheet(specAfter, evAfter).text;
    expect(rendered).toContain("MODELED SHEAR WALL CHECK — NORTH LINE A");
    expect(rendered).toContain("Subtracted hosted openings");
    expect(rendered).toContain("D1");
    expect(rendered).toContain("625");
    expect(rendered).toContain("Chord forces");
    expect(rendered).toContain("LRFD");
    expect(rendered).toContain("M_U (kip-ft)");
  });

  it("refuses unknown options on the live sheet block", () => {
    const model = modelWithOpenings();
    expect(modeledShearWallSheetSpec(model, { options: { wall_ids: "W-N1", line_shear_kip: 10, line_shear_kip_source: SRC, bogus: 1 } })).toEqual({
      refused: expect.stringContaining("doesn't take bogus"),
    });
  });
});
