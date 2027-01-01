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
import { kitDeclarations } from "../src/reference";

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

  it("a rule named in onlyRules with no coverage is never certified, and a type filter only counts its own", async () => {
    const m = buildStairModel();
    await apply(m, ctx => {
      building.stair(ctx, {
        id: "main-stair", level: "L1", topLevel: "L2", risers: 18, width: mm(1000),
        from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
        entrySlabId: "lower-slab", arrivalSlabId: "upper-slab",
      });
    });
    const stair = "architecture.stair_arrival";

    const out = await apply(m, ctx => {
      ctx.report("covered", checks.verificationCoverage(ctx, { onlyRules: [stair] }));
      ctx.report("named", checks.verificationCoverage(ctx, { onlyRules: [stair, "clash-hard"] }));
      ctx.report("clashes", checks.clashReport(ctx, { onlyRules: [stair, "clash-hard"], verificationCoverage: true }));
    }, { all: true });
    const refused = { summary: { pass: 2, complete: false, certified: false }, uncovered_rules: { count: 1, rules: ["clash-hard"] } };
    expect(out.report).toMatchObject([
      { label: "covered", value: { summary: { pass: 2, complete: true, certified: true } } },
      { label: "named", value: refused },
      { label: "clashes", value: { verification_coverage: refused } },
    ]);

    // A type brings in many rules: the verdict stands, with one count and no list.
    const byType = evaluateVerificationCoverage(m.head, { types: ["junctions"] });
    expect(byType.summary).toMatchObject({ pass: 2, complete: true, certified: true });
    expect(byType).not.toHaveProperty("uncovered_rules");
    expect(byType.note).toMatch(/^\d+ rules of the chosen types can't report coverage and are not part of this verdict\.$/);

    // A name the type filter leaves out was still asked for, whether or not the rule has coverage.
    for (const [types, missed] of [[["junctions"], "clash-hard"], [["hard"], stair]] as const) {
      const both = evaluateVerificationCoverage(m.head, { types: [...types], onlyRules: [stair, "clash-hard"] });
      expect(both.summary).toMatchObject({ complete: false, certified: false });
      expect(both.uncovered_rules?.rules).toContain(missed);
    }

    // Nothing touched yet: the short path gives the same answer.
    expect(evaluateVerificationCoverage(m.head, { scope: "touched", onlyRules: [stair, "clash-hard"] }))
      .toMatchObject({ summary: { complete: false }, uncovered_rules: { rules: ["clash-hard"] } });
  });

  it("does not certify an untouched wall whose id happens to be __none__", () => {
    const m = twoLevels();
    m.ok({
      type: "create_element", kind: "slab", levelId: "L1", elementId: "base", size: { thicknessMm: 160 },
      placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 9200, y: 0 }, { x: 9200, y: 2000 }, { x: 0, y: 2000 }] },
    });
    m.ok({
      type: "create_element", kind: "wall", levelId: "L1", elementId: "__none__", size: { thicknessMm: 200 },
      placement: { kind: "line", start: { x: 900, y: 1200 }, end: { x: 8300, y: 1200 } },
      baseSurface: { to: "floor", elementId: "base" },
    });
    const opts = { scope: "touched" as const, onlyRules: ["wall-floor-junction-clearance"] };
    expect(evaluateVerificationCoverage(m.head, opts, ["__none__"]).summary).toMatchObject({ pass: 1, certified: true });
    expect(evaluateVerificationCoverage(m.head, opts).summary).toMatchObject({ total: 0, certified: false });
    expect(evaluateVerificationCoverage(m.head, { ...opts, onlyRules: [...opts.onlyRules, "clash-hard"] }))
      .toMatchObject({ summary: { total: 0, complete: false }, uncovered_rules: { rules: ["clash-hard"] } });
  });

  it("a review that runs only on request is named as uncovered, not refused as an unknown rule", () => {
    const m = buildStairModel();
    expect(evaluateVerificationCoverage(m.head, { onlyRules: ["structural-part-clash"] }).uncovered_rules)
      .toEqual({ count: 1, rules: ["structural-part-clash"] });
    expect(evaluateVerificationCoverage(m.head, { types: ["structural_parts"] }).summary).toMatchObject({ complete: true, certified: false });
  });

  it("the script declarations carry uncovered_rules, so a script can read it", () => {
    const report = kitDeclarations().split("export interface VerificationCoverageReport {")[1]?.split("\n}")[0];
    expect(report).toContain("readonly uncovered_rules?: { readonly count: number; readonly rules: readonly string[] };");
  });
});
