// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS, HOST_VOID_POINT, executeCommand, withUpgradePolicy,
  type AreaPlacement, type BimElement, type Command, type ModelState, type Revision, type Vec2,
} from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, readLintConfig } from "@permitzip/bim-lint";
import {
  ARCHITECTURE_PACK, asStair, checkStairContinuity, checkStairEnd, STAIR_ARRIVAL_RULE,
  type StairForm, type StairTurn,
} from "../src";

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

const packs = PackSet.create([ARCHITECTURE_PACK]);

function runCommands(initial: ModelState, commands: readonly Command[], packSet = packs): ModelState {
  return withPackSet(packSet, () => withUpgradePolicy(() => true, () =>
    commands.reduce((model, command) => {
      const result = executeCommand(model, command);
      if (!result.ok) throw new Error(result.error.message);
      return result.model;
    }, initial)));
}

function makeModel(spec: {
  readonly form?: StairForm;
  readonly turn?: StairTurn;
  readonly end?: Vec2;
  readonly flight1Risers?: number;
  readonly landingDepthMm?: number;
  readonly lowerOutline?: Vec2[];
  readonly lowerHoles?: Vec2[][];
  readonly upperOutline?: Vec2[];
  readonly upperHoles?: Vec2[][];
  readonly lowerOffsetMm?: number;
  readonly upperOffsetMm?: number;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
} = {}) {
  const initial: ModelState = {
    modelId: "stair-continuity",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" },
  };
  const lowerOutline = spec.lowerOutline ?? rect(-3000, -3000, 3000, 3000);
  const upperOutline = spec.upperOutline ?? rect(-1000, -2000, 8000, 2000);
  const upperHoles = spec.upperHoles ?? [rect(-500, -1500, 4760, 1500)];
  const stairValues: Record<string, string | number | boolean> = {
    "architecture.top_level": "L2",
    "architecture.risers": 18,
    "architecture.entry_slab": "lower-slab",
    "architecture.arrival_slab": "upper-slab",
    ...(spec.form ? { "architecture.stair_form": spec.form } : {}),
    ...(spec.turn ? { "architecture.stair_turn": spec.turn } : {}),
    ...(spec.flight1Risers !== undefined ? { "architecture.flight1_risers": spec.flight1Risers } : {}),
    ...(spec.landingDepthMm !== undefined ? { "architecture.landing_depth_mm": spec.landingDepthMm } : {}),
    ...(spec.values ?? {}),
  };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 },
    {
      type: "create_element", kind: "slab", elementId: "lower-slab", levelId: "L1", size: { thicknessMm: 200 },
      placement: {
        kind: "area",
        outline: lowerOutline,
        ...(spec.lowerHoles ? { holes: spec.lowerHoles } : {}),
        ...(spec.lowerOffsetMm !== undefined ? { offsetMm: spec.lowerOffsetMm } : {}),
      },
    },
    {
      type: "create_element", kind: "slab", elementId: "upper-slab", levelId: "L2", size: { thicknessMm: 200 },
      placement: {
        kind: "area",
        outline: upperOutline,
        ...(upperHoles.length > 0 ? { holes: upperHoles } : {}),
        ...(spec.upperOffsetMm !== undefined ? { offsetMm: spec.upperOffsetMm } : {}),
      },
    },
    {
      type: "create_element", kind: "architecture.stair", elementId: "stair", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: spec.end ?? { x: 4760, y: 0 } },
      size: { widthMm: 1000 },
      values: stairValues,
    },
  ];
  return runCommands(initial, commands);
}

function lintAndCoverage(model: ModelState, opts: {
  readonly toleranceMm?: number;
  readonly requireBothEnds?: boolean;
  readonly minUsableWidthMm?: number;
  readonly packSet?: PackSet;
  readonly disabledRules?: readonly string[];
} = {}) {
  const packSet = opts.packSet ?? packs;
  return withPackSet(packSet, () => {
    const engine = new LintEngine();
    engine.build(model);
    const config = readLintConfig({
      ruleset: "coordination",
      tolerance_in: (opts.toleranceMm ?? 5) / 25.4,
      ...(opts.disabledRules ? { disabled_rules: [...opts.disabledRules] } : {}),
      ...(opts.requireBothEnds !== undefined || opts.minUsableWidthMm !== undefined
        ? {
            rule_overrides: {
              [STAIR_ARRIVAL_RULE]: {
                params: {
                  ...(opts.requireBothEnds !== undefined ? { require_both_ends: opts.requireBothEnds } : {}),
                  ...(opts.minUsableWidthMm !== undefined ? { min_usable_width_in: opts.minUsableWidthMm / 25.4 } : {}),
                },
              },
            },
          }
        : {}),
    });
    const findings = engine.check({ config, onlyRules: [STAIR_ARRIVAL_RULE] });
    const coverage = engine.coverage({ config, onlyRules: [STAIR_ARRIVAL_RULE] });
    return { findings, coverage };
  });
}

describe("Issue #950: stair landing continuity (entry and exit) and verification coverage", () => {
  it.each([
    {
      label: "straight",
      spec: {},
      expectedEntry: { x: 0, y: 0 },
      expectedExit: { x: 4760, y: 0 },
    },
    {
      label: "l_shape",
      spec: {
        form: "l_shape" as const,
        turn: "left" as const,
        end: { x: 1500, y: 0 },
        landingDepthMm: 1120,
        flight1Risers: 6,
        upperOutline: rect(1560, 3800, 2560, 5800),
        upperHoles: [],
      },
      expectedEntry: { x: 0, y: 0 },
      expectedExit: { x: 2060, y: 3800 },
    },
    {
      label: "u_shape",
      spec: {
        form: "u_shape" as const,
        turn: "right" as const,
        end: { x: 1500, y: 0 },
        landingDepthMm: 1120,
        flight1Risers: 6,
        upperOutline: rect(-3800, -1650, -1800, -650),
        upperHoles: [],
      },
      expectedEntry: { x: 0, y: 0 },
      expectedExit: { x: -1800, y: -1150 },
    },
  ])("Acceptance case 1: $label stair passes at both entry (z0) and exit (z1 including final rise)", ({ spec, expectedEntry, expectedExit }) => {
    const model = makeModel(spec);
    const stair = asStair(model.elements.stair!)!;
    const continuity = checkStairContinuity(model.elements, stair, { toleranceMm: 5 });

    expect(continuity.status).toBe("pass");
    expect(continuity.entry).toMatchObject({
      end: "entry",
      status: "pass",
      slabId: "lower-slab",
      expectedElevationMm: 0,
      slabTopMm: 0,
      elevationDeltaMm: 0,
      usableWidthMm: 1000,
      uncoveredWidthMm: 0,
      point: expectedEntry,
    });
    expect(continuity.exit).toMatchObject({
      end: "exit",
      status: "pass",
      slabId: "upper-slab",
      expectedElevationMm: 3000,
      slabTopMm: 3000,
      elevationDeltaMm: 0,
      usableWidthMm: 1000,
      uncoveredWidthMm: 0,
      point: expectedExit,
    });

    const { findings, coverage } = lintAndCoverage(model, { toleranceMm: 5, requireBothEnds: true });
    expect(findings).toEqual([]);
    expect(coverage.summary).toEqual({
      total: 2, pass: 2, fail: 0, unknown: 0, not_applicable: 0, complete: true, certified: true,
    });
  });

  it("Acceptance cases 2 & 3: 50 mm upper gap fails with 5 mm tolerance, and restoring the slab clears and returns PASS", () => {
    const model = makeModel();
    const upperSlab = model.elements["upper-slab"]!;
    if (upperSlab.kind !== "slab" || upperSlab.placement?.kind !== "area") throw new Error("Missing upper slab");
    const area: AreaPlacement = upperSlab.placement;

    // Move ONLY the upper slab opening edge by 50 mm (4760 -> 4810)
    const gapped = runCommands(model, [{
      type: "set_element_placement",
      elementId: "upper-slab",
      placement: { ...area, outline: [...area.outline], holes: [rect(-500, -1500, 4810, 1500)] },
    }]);

    const broken = lintAndCoverage(gapped, { toleranceMm: 5, requireBothEnds: true });
    expect(broken.findings).toHaveLength(1);
    expect(broken.findings[0]).toMatchObject({
      rule: STAIR_ARRIVAL_RULE,
      elementIds: ["stair", "upper-slab"],
      subject: "invalid",
      message: expect.stringContaining("50 mm"),
    });
    expect(broken.coverage.summary).toMatchObject({ total: 2, pass: 1, fail: 1, unknown: 0, complete: true, certified: false });
    expect(broken.coverage.items).toMatchObject([
      { rule: STAIR_ARRIVAL_RULE, elementId: "stair", targetId: "lower-slab", end: "entry", status: "pass" },
      {
        rule: STAIR_ARRIVAL_RULE, elementId: "stair", targetId: "upper-slab", end: "exit", status: "fail",
        toleranceMm: 5,
        measured: { gapMm: 50, usableWidthMm: 0, uncoveredWidthMm: 1000 },
        requirement: { minUsableWidthMm: 1000, expectedElevationMm: 3000 },
      },
    ]);

    // Restore the upper slab edge back to 4760
    const restored = runCommands(gapped, [{
      type: "set_element_placement",
      elementId: "upper-slab",
      placement: { ...area, outline: [...area.outline], holes: [rect(-500, -1500, 4760, 1500)] },
    }]);
    const clean = lintAndCoverage(restored, { toleranceMm: 5, requireBothEnds: true });
    expect(clean.findings).toEqual([]);
    expect(clean.coverage.summary).toMatchObject({ total: 2, pass: 2, fail: 0, unknown: 0, complete: true, certified: true });
  });

  it("detects a 50 mm horizontal gap and elevation mismatch at the lower entry edge too", () => {
    // Lower slab stops 50 mm behind stair foot (x <= -50 instead of x <= 0)
    const gappedEntry = makeModel({ lowerOutline: rect(-3000, -3000, -50, 3000) });
    const entryCheck = checkStairContinuity(gappedEntry.elements, asStair(gappedEntry.elements.stair!)!, { toleranceMm: 5 });
    expect(entryCheck.entry).toMatchObject({ status: "fail", cause: "gap", gapMm: 50, usableWidthMm: 0, uncoveredWidthMm: 1000 });
    expect(entryCheck.exit.status).toBe("pass");

    const { findings, coverage } = lintAndCoverage(gappedEntry, { toleranceMm: 5 });
    expect(findings).toMatchObject([{
      rule: STAIR_ARRIVAL_RULE,
      elementIds: ["lower-slab", "stair"],
      subject: "entry:invalid",
      message: expect.stringContaining("50 mm"),
    }]);
    expect(coverage.items).toMatchObject([
      { end: "entry", status: "fail", targetId: "lower-slab", measured: { gapMm: 50 } },
      { end: "exit", status: "pass", targetId: "upper-slab" },
    ]);

    // Elevation mismatch at lower entry (+25 mm)
    const baseModel = makeModel();
    const lowerSlab = baseModel.elements["lower-slab"]!;
    if (lowerSlab.kind !== "slab" || lowerSlab.placement?.kind !== "area") throw new Error("Missing lower slab");
    const highEntry = runCommands(baseModel, [{
      type: "set_element_placement",
      elementId: "lower-slab",
      placement: { kind: "area", levelId: lowerSlab.placement.levelId, outline: [...lowerSlab.placement.outline], vertical: lowerSlab.placement.vertical, offsetMm: 25 },
    }]);
    const elev = lintAndCoverage(highEntry, { toleranceMm: 5 });
    expect(elev.findings).toMatchObject([{
      subject: "entry:invalid",
      message: expect.stringContaining("25 mm above"),
    }]);
    expect(elev.coverage.items[0]).toMatchObject({
      end: "entry", status: "fail", measured: { elevationDeltaMm: 25, slabTopMm: 25 }, requirement: { expectedElevationMm: 0 },
    });
  });

  it("measures continuous usable contact width across cutouts that a centre-point test would miss", () => {
    // Cutout on one side (y in [50, 500]) leaves the centre point (y=0) covered,
    // yet cuts continuous usable width down to 550 mm ([-500, 50]).
    const steppedHole = [
      { x: -500, y: -1500 }, { x: 4760, y: -1500 }, { x: 4760, y: 50 },
      { x: 5300, y: 50 }, { x: 5300, y: 1500 }, { x: -500, y: 1500 },
    ];
    const validModel = makeModel({ upperHoles: [steppedHole] });
    const validStair = asStair(validModel.elements.stair!)!;

    const check900 = checkStairEnd(validModel.elements, validStair, "exit", { toleranceMm: 5, minUsableWidthMm: 900 });
    expect(check900).toMatchObject({
      status: "fail",
      cause: "usable_width",
      usableWidthMm: 550,
      uncoveredWidthMm: 450,
      requiredWidthMm: 900,
    });
    // Also verify a small corner notch (80 mm wide) passes under 900 mm minimum (920 mm usable) but fails full-width (1000 mm)
    const smallNotchHole = [
      { x: -500, y: -1500 }, { x: 4760, y: -1500 }, { x: 4760, y: 420 },
      { x: 5300, y: 420 }, { x: 5300, y: 1500 }, { x: -500, y: 1500 },
    ];
    const notchModel = makeModel({ upperHoles: [smallNotchHole] });
    const notchStair = asStair(notchModel.elements.stair!)!;
    expect(checkStairEnd(notchModel.elements, notchStair, "exit", { toleranceMm: 5, minUsableWidthMm: 900 })).toMatchObject({
      status: "pass",
      usableWidthMm: 920,
      uncoveredWidthMm: 80,
      requiredWidthMm: 900,
    });
    expect(checkStairEnd(notchModel.elements, notchStair, "exit", { toleranceMm: 5 })).toMatchObject({
      status: "fail",
      cause: "usable_width",
      usableWidthMm: 920,
      requiredWidthMm: 1000,
    });

    // Central split: 200 mm hole in middle leaves 400 mm + 400 mm -> continuous usable width is 400 mm, NOT 800 mm!
    const centralSlot = [
      { x: -500, y: -1500 }, { x: 4760, y: -1500 }, { x: 4760, y: -100 },
      { x: 5200, y: -100 }, { x: 5200, y: 100 }, { x: 4760, y: 100 },
      { x: 4760, y: 1500 }, { x: -500, y: 1500 },
    ];
    const splitStairModel = makeModel({ upperHoles: [centralSlot] });
    const splitResult = checkStairEnd(splitStairModel.elements, asStair(splitStairModel.elements.stair!)!, "exit", {
      toleranceMm: 5,
      minUsableWidthMm: 600,
    });
    expect(splitResult).toMatchObject({
      status: "fail",
      cause: "usable_width",
      usableWidthMm: 400,
      uncoveredWidthMm: 200,
      requiredWidthMm: 600,
    });
  });

  it("Acceptance case 4: omitted profile-required target or unsupported slab cutter returns UNKNOWN even with zero violations", () => {
    // 4a: Missing entry binding when project profile requires both ends
    const missingEntry = makeModel();
    const unboundEntryModel = runCommands(missingEntry, [{
      type: "set_element_values",
      elementIds: ["stair"],
      values: { "architecture.entry_slab": null },
    }]);

    // Default profile (require_both_ends: false): unbound entry is left alone, exit passes
    const defaultRun = lintAndCoverage(unboundEntryModel, { toleranceMm: 5, requireBothEnds: false });
    expect(defaultRun.findings).toEqual([]);
    expect(defaultRun.coverage.items).toHaveLength(1);
    expect(defaultRun.coverage.items[0]).toMatchObject({ end: "exit", status: "pass" });

    // Strict profile (require_both_ends: true): missing entry reports UNKNOWN, not PASS
    const strictRun = lintAndCoverage(unboundEntryModel, { toleranceMm: 5, requireBothEnds: true });
    expect(strictRun.coverage.summary).toMatchObject({ total: 2, pass: 1, fail: 0, unknown: 1, complete: false, certified: false });
    expect(strictRun.coverage.items).toMatchObject([
      { end: "entry", status: "unknown", reason: expect.stringContaining("not bound") },
      { end: "exit", status: "pass" },
    ]);

    // 4b: Registered cutter hosted on the upper slab -> unsupported material -> UNKNOWN
    const cutPack = definePack({ id: "cuttest", name: "CutTest", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "cuttest.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
    ]);
    const shaft = { kind: "cuttest.shaft", id: "shaft-1", version: 1, authoredRev: {}, hostId: "upper-slab" } as unknown as BimElement;
    const withCutter: ModelState = { ...missingEntry, elements: { ...missingEntry.elements, "shaft-1": shaft } };
    const cutRun = lintAndCoverage(withCutter, { toleranceMm: 5, packSet: PackSet.create([ARCHITECTURE_PACK, cutPack]) });
    expect(cutRun.coverage.summary).toMatchObject({ total: 2, pass: 1, fail: 0, unknown: 1, complete: false, certified: false });
    expect(cutRun.coverage.items).toMatchObject([
      { end: "entry", status: "pass" },
      { end: "exit", status: "unknown", reason: expect.stringContaining("cutter") },
    ]);
  });

  it("Acceptance case 5: explicitly exempting one end returns NOT APPLICABLE without a warning while still checking the other end", () => {
    const base = makeModel();
    const exemptEntry = runCommands(base, [{
      type: "set_element_values",
      elementIds: ["stair"],
      values: {
        "architecture.entry_slab": null,
        "architecture.entry_slab_exempt": "Exterior grade transition",
      },
    }]);

    const okRun = lintAndCoverage(exemptEntry, { toleranceMm: 5, requireBothEnds: true });
    expect(okRun.findings).toEqual([]);
    expect(okRun.coverage.summary).toEqual({
      total: 2, pass: 1, fail: 0, unknown: 0, not_applicable: 1, complete: true, certified: true,
    });
    expect(okRun.coverage.items).toMatchObject([
      { end: "entry", status: "not_applicable", reason: "Exterior grade transition" },
      { end: "exit", status: "pass", targetId: "upper-slab" },
    ]);

    // Upper exit still fails when a 50 mm gap is introduced while lower entry remains NOT APPLICABLE
    const upperSlab = exemptEntry.elements["upper-slab"]!;
    if (upperSlab.kind !== "slab" || upperSlab.placement?.kind !== "area") throw new Error("Missing upper slab");
    const brokenExit = runCommands(exemptEntry, [{
      type: "set_element_placement",
      elementId: "upper-slab",
      placement: { ...upperSlab.placement, outline: [...upperSlab.placement.outline], holes: [rect(-500, -1500, 4810, 1500)] },
    }]);
    const failRun = lintAndCoverage(brokenExit, { toleranceMm: 5, requireBothEnds: true });
    expect(failRun.findings).toHaveLength(1);
    expect(failRun.findings[0]).toMatchObject({ subject: "invalid", elementIds: ["stair", "upper-slab"] });
    expect(failRun.coverage.summary).toMatchObject({ total: 2, pass: 0, fail: 1, unknown: 0, not_applicable: 1, complete: true, certified: false });
    expect(failRun.coverage.items).toMatchObject([
      { end: "entry", status: "not_applicable", reason: "Exterior grade transition" },
      { end: "exit", status: "fail", targetId: "upper-slab", measured: { gapMm: 50 } },
    ]);
  });

  it("reports UNKNOWN (never PASS) when the stair arrival rule is disabled", () => {
    const model = makeModel();
    const disabledRun = lintAndCoverage(model, { toleranceMm: 5, disabledRules: [STAIR_ARRIVAL_RULE] });
    expect(disabledRun.findings).toEqual([]);
    expect(disabledRun.coverage.disabled_rules).toEqual([STAIR_ARRIVAL_RULE]);
    expect(disabledRun.coverage.summary).toMatchObject({ total: 2, pass: 0, fail: 0, unknown: 2, complete: false, certified: false });
    expect(disabledRun.coverage.items.every(item => item.status === "unknown" && item.reason?.includes("disabled"))).toBe(true);
  });
});
