// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, HOST_VOID_POINT, KINDS_ADDON_SHAPES_FEATURE, type BimElement } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, lintEdit, readLintConfig } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, asStair } from "@permitzip/bim-pack-architecture";
import { element, Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  building, checks, defineScript, evaluateClashReport, evaluateVerificationCoverage, runScript, sliceModel, units,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const { mm } = units;

function buildStairModel() {
  const m = twoLevels();
  m.ok({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
  m.ok({ type: "update_level", levelId: "L2", elevationMm: 3000 });
  m.ok({
    type: "create_element", kind: "slab", levelId: "L1", elementId: "lower-slab", size: { thicknessMm: 200 },
    placement: {
      kind: "area",
      outline: [{ x: -2000, y: -2000 }, { x: 2000, y: -2000 }, { x: 2000, y: 2000 }, { x: -2000, y: 2000 }],
    },
  });
  m.ok({
    type: "create_element", kind: "slab", levelId: "L2", elementId: "upper-slab", size: { thicknessMm: 200 },
    placement: {
      kind: "area",
      outline: [{ x: -1000, y: -2000 }, { x: 8000, y: -2000 }, { x: 8000, y: 2000 }, { x: -1000, y: 2000 }],
      holes: [[{ x: -500, y: -1500 }, { x: 4760, y: -1500 }, { x: 4760, y: 1500 }, { x: -500, y: 1500 }]],
    },
  });
  return m;
}

async function apply(m: Log, run: (ctx: ScriptContext) => void, reads: Parameters<typeof sliceModel>[1] = { levels: true, kinds: ["architecture.stair", "slab"] }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run });
  const slice = sliceModel(m.head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:verification-coverage" });
  if (out.kind === "edits") {
    for (const batch of out.batches) m.ok(batch);
  }
  return out;
}

describe("Issue #950: script kit stair continuity & trade-neutral verification coverage", () => {
  it("binds both stair ends, checks continuity, exempts one end, and attaches verification_coverage before severity filtering", async () => {
    const m = buildStairModel();
    await apply(m, ctx => {
      building.stair(ctx, {
        id: "main-stair", level: "L1", topLevel: "L2", risers: 18, width: mm(1000),
        from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
        entrySlabId: "lower-slab", arrivalSlabId: "upper-slab",
      });
    });

    expect(asStair(element(m.head, "main-stair"))).toMatchObject({
      entrySlabId: "lower-slab",
      arrivalSlabId: "upper-slab",
    });

    // Run checks.stairContinuity and checks.verificationCoverage in a script
    const passOut = await apply(m, ctx => {
      ctx.report("continuity", checks.stairContinuity(ctx, "main-stair", { tolerance: mm(5) }));
      ctx.report("coverage", checks.verificationCoverage(ctx, { types: ["junctions"], tolerance: mm(5) }));
    }, { all: true });
    expect(passOut.report).toMatchObject([
      { label: "continuity", value: { stairId: "main-stair", status: "pass", entry: { status: "pass" }, exit: { status: "pass" } } },
      { label: "coverage", value: { summary: { total: 2, pass: 2, fail: 0, unknown: 0, complete: true, certified: true } } },
    ]);

    // Move upper slab opening by 50 mm; filter clashReport to minSeverity: "error" so total === 0,
    // yet verification_coverage STILL reveals the failure!
    const upper = element(m.head, "upper-slab");
    if (upper.kind !== "slab" || upper.placement?.kind !== "area") throw new Error("Missing upper slab");
    m.ok({
      type: "set_element_placement", elementId: "upper-slab",
      placement: { ...upper.placement, holes: [[{ x: -500, y: -1500 }, { x: 4810, y: -1500 }, { x: 4810, y: 1500 }, { x: -500, y: 1500 }]] },
    });

    const filteredOut = await apply(m, ctx => {
      ctx.report("report", checks.clashReport(ctx, {
        types: ["junctions"],
        minSeverity: "error",
        tolerance: mm(5),
        verificationCoverage: true,
      }));
    }, { all: true });
    expect(filteredOut.report).toMatchObject([{
      label: "report",
      value: {
        total: 0,
        verification_coverage: {
          summary: { total: 2, pass: 1, fail: 1, unknown: 0, complete: true, certified: false },
          items: [
            { end: "entry", status: "pass", targetId: "lower-slab" },
            { end: "exit", status: "fail", targetId: "upper-slab", measured: { gapMm: 50 } },
          ],
        },
      },
    }]);

    // Exempt lower entry via building.setStairLanding and restore upper slab
    await apply(m, ctx => {
      building.setStairLanding(ctx, "main-stair", { entrySlabId: null, entryExempt: "Grade slab outside scope" });
    });
    m.ok({
      type: "set_element_placement", elementId: "upper-slab",
      placement: { ...upper.placement, holes: [[{ x: -500, y: -1500 }, { x: 4760, y: -1500 }, { x: 4760, y: 1500 }, { x: -500, y: 1500 }]] },
    });

    const exemptOut = await apply(m, ctx => {
      ctx.report("continuity", checks.stairContinuity(ctx, "main-stair", { tolerance: mm(5), requireBothEnds: true }));
      ctx.report("coverage", checks.verificationCoverage(ctx, {
        types: ["junctions"],
        tolerance: mm(5),
        ruleParams: { "architecture.stair_arrival": { require_both_ends: true } },
      }));
    }, { all: true });
    expect(exemptOut.report).toMatchObject([
      {
        label: "continuity",
        value: {
          status: "pass",
          entry: { status: "not_applicable", reason: "Grade slab outside scope" },
          exit: { status: "pass", slabId: "upper-slab" },
        },
      },
      {
        label: "coverage",
        value: {
          summary: { total: 2, pass: 1, fail: 0, unknown: 0, not_applicable: 1, complete: true, certified: true },
        },
      },
    ]);
  });

  it("second consumer: wall-to-slab junction with an unsupported hosted cutter has 0 findings yet reports UNKNOWN coverage", () => {
    const m = twoLevels();
    m.ok({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 3500 });
    m.ok({
      type: "create_element", kind: "slab", levelId: "L1", elementId: "floor-slab", size: { thicknessMm: 200 },
      placement: { kind: "area", outline: [{ x: -500, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: -500, y: 1000 }] },
    });
    m.ok({
      type: "create_element", kind: "wall", levelId: "L1", elementId: "wall-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
      size: { thicknessMm: 200 },
      baseSurface: { to: "floor", elementId: "floor-slab" },
    });

    // Without cutter: wall-floor-junction-clearance passes and certifies
    const clean = evaluateVerificationCoverage(m.head, { types: ["junctions"] });
    expect(clean.summary).toEqual({ total: 1, pass: 1, fail: 0, unknown: 0, not_applicable: 0, complete: true, certified: true });
    expect(clean.items[0]).toMatchObject({
      rule: "wall-floor-junction-clearance", elementId: "wall-1", targetId: "floor-slab", end: "base", status: "pass",
    });

    // With a registered cutter hosted on the slab: clashReport returns 0 findings (silent return!),
    // yet verificationCoverage reports UNKNOWN with the exact cutter reason and certified: false!
    const cutPack = definePack({ id: "wallcut", name: "WallCut", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "wallcut.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
    ]);
    const shaft = { kind: "wallcut.shaft", id: "shaft-wall", version: 1, authoredRev: {}, hostId: "floor-slab" } as unknown as BimElement;
    const withCutter = { ...m.head, elements: { ...m.head.elements, "shaft-wall": shaft } };

    withPackSet(PackSet.create([ARCHITECTURE_PACK, cutPack]), () => {
      const report = evaluateClashReport(withCutter, { types: ["junctions"], verificationCoverage: true });
      expect(report.total).toBe(0);
      expect(report.verification_coverage).toMatchObject({
        summary: { total: 1, pass: 0, fail: 0, unknown: 1, complete: false, certified: false },
        items: [{
          rule: "wall-floor-junction-clearance",
          elementId: "wall-1",
          targetId: "floor-slab",
          end: "base",
          status: "unknown",
          reason: expect.stringContaining("cutter"),
        }],
      });
    });
  });

  it("reports disabled rule as UNKNOWN even when clashReport returns zero findings", async () => {
    const m = buildStairModel();
    await apply(m, ctx => {
      building.stair(ctx, {
        id: "main-stair", level: "L1", topLevel: "L2", risers: 18, width: mm(1000),
        from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
        entrySlabId: "lower-slab", arrivalSlabId: "upper-slab",
      });
      checks.configureRules(ctx, { rules: { "architecture.stair_arrival": { enabled: false, note: "Temporarily paused" } } });
    }, { all: true });

    const out = await apply(m, ctx => {
      ctx.report("clashes", checks.clashReport(ctx, { types: ["junctions"], verificationCoverage: true }));
    }, { all: true });
    expect(out.report).toMatchObject([{
      label: "clashes",
      value: {
        total: 0,
        turned_off: [{ rule: "architecture.stair_arrival" }],
        verification_coverage: {
          disabled_rules: ["architecture.stair_arrival"],
          summary: { total: 2, pass: 0, fail: 0, unknown: 2, complete: false, certified: false },
        },
      },
    }]);
  });

  it("hydrates scoped reads for lower-entry slab edits and matches full vs incremental rechecks", async () => {
    const m = buildStairModel();
    await apply(m, ctx => {
      building.stair(ctx, {
        id: "main-stair", level: "L1", topLevel: "L2", risers: 18, width: mm(1000),
        from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
        entrySlabId: "lower-slab", arrivalSlabId: "upper-slab",
      });
    });

    // Scoped slice reading ONLY the lower entry slab automatically pulls in the stair, upper slab, and levels
    const slice = sliceModel(m.head, { ids: ["lower-slab"] });
    expect(Object.keys(slice.elements).sort()).toEqual(["L1", "L2", "lower-slab", "main-stair", "upper-slab"]);

    // Incremental lintEdit + touched coverage agree with full check when lower slab shifts to leave a 50 mm gap
    const engine = new LintEngine();
    const config = readLintConfig({ ruleset: "coordination", tolerance_in: 5 / 25.4 });
    engine.build(m.head);
    expect(engine.check({ config })).toEqual([]);

    const before = m.head;
    const cs = m.ok({
      type: "set_element_placement", elementId: "lower-slab",
      placement: {
        kind: "area", levelId: "L1", vertical: "top", offsetMm: 0,
        outline: [{ x: -2000, y: -2000 }, { x: -50, y: -2000 }, { x: -50, y: 2000 }, { x: -2000, y: 2000 }],
      },
    });
    const changedIds = cs.elements.map(el => el.id);
    expect(changedIds).toEqual(["lower-slab"]);

    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config }, budgetMs: 5000 });
    expect(block.status).toBe("ok");
    expect(block.new).toMatchObject([{ ids: ["lower-slab", "main-stair"], msg: expect.stringContaining("50 mm") }]);

    const fullCov = evaluateVerificationCoverage(m.head, { types: ["junctions"], toleranceIn: config.tolerance_in });
    const touchedCov = evaluateVerificationCoverage(m.head, { types: ["junctions"], scope: "touched", toleranceIn: config.tolerance_in }, changedIds, before);
    expect(touchedCov).toEqual(fullCov);
    expect(touchedCov.items).toMatchObject([
      { end: "entry", status: "fail", targetId: "lower-slab", measured: { gapMm: 50 } },
      { end: "exit", status: "pass", targetId: "upper-slab" },
    ]);
  });
});
