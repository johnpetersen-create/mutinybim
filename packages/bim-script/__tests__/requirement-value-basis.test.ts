/**
 * @jest-environment node
 *
 * Requirement values using the shared ValueBasis slot (#2315):
 * - Parcel zoning controls written via civil.setZoningRequirements / building.setValueBasis
 *   and surfaced through civil.zoningEnvelope and civil.checkZoning (per-control valueBasis
 *   and aggregated basisSummary, with unstated controls remaining "not recorded").
 * - Lint rule parameter overrides carrying paramBasis via checks.configureRules and
 *   session ruleParamBasis on checks.clashReport / checks.clashes, with 100% backward
 *   compatibility when omitted and fail-closed refusals on malformed basis or unknown options.
 */
import { DEFAULT_SETTINGS, asElementId, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, checks, civil, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();
const FEATURES = ["elements:core", "values:basis"];
const FT = 304.8;
const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];

function makeModel(): ModelState {
  const elements: BimElement[] = [
    { id: asElementId("lvl-1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    {
      id: asElementId("parcel-1"),
      version: 1,
      authoredRev: {},
      kind: "zone",
      name: "Parcel B-1",
      purpose: "civil.parcel",
      spaceIds: [],
      bounds: { kind: "outline", levelId: asElementId("lvl-1"), outline: rect(0, 0, 100, 200) },
    },
    {
      id: asElementId("slab-1"),
      version: 1,
      authoredRev: {},
      kind: "slab",
      name: "Ground Floor",
      outline: rect(15, 25, 85, 145),
      thickness: 200,
      placement: { kind: "area", levelId: asElementId("lvl-1"), outline: rect(15, 25, 85, 145) },
      partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
    } as unknown as BimElement,
  ];
  return {
    modelId: "req-value-basis",
    revision: asRevision(1),
    connections: [],
    settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
  };
}

async function run(body: (ctx: ScriptContext) => void, model = makeModel()) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });
  return runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], FEATURES),
    values: {},
    scriptHash: "sha256:req-value-basis",
  });
}

const reported = (out: Awaited<ReturnType<typeof run>>, label: string) => out.report?.find((r) => r.label === label)?.value;

describe("zoning controls use the shared ValueBasis slot (#2315)", () => {
  it("writes ValueBasis via civil.setZoningRequirements and building.setValueBasis and reads it in civil.zoningEnvelope & civil.checkZoning", async () => {
    const out = await run((ctx) => {
      civil.setZoningRequirements(ctx, "parcel-1", {
        frontSetback: units.ft(20),
        sideSetback: units.ft(5),
        rearSetback: units.ft(15),
        heightCap: units.ft(40),
        heightCapBasis: "grade",
        maxLotCoveragePct: 50,
        maxFar: 1.5,
        valueBasis: {
          frontSetback: { maturity: "measured", source: { kind: "vendor_doc", ref: "City Zoning Code §14-2" }, confidence: "high" },
          sideSetback: { maturity: "rule_of_thumb", source: { kind: "person", ref: "Preliminary estimate" } },
          // rearSetback intentionally omitted -> stays "not recorded"
          heightCap: { maturity: "assumed", source: { kind: "person", ref: "Placeholder height cap" } },
          maxLotCoveragePct: { maturity: "measured", source: { kind: "vendor_doc", ref: "City Zoning Code §14-3" } },
        },
      });
      // Also record maxFar via building.setValueBasis to prove ONE shared valueBasis slot!
      building.setValueBasis(ctx, {
        elementId: "parcel-1",
        key: "civil.max_far",
        basis: { maturity: "calculated", source: { kind: "calc", ref: "FAR allowance study" } },
      });

      const env = civil.zoningEnvelope(ctx, "parcel-1", {
        display: "imperial",
        edges: ["front", "side", "rear", "side"],
        setbacks: { front: { fromParcel: true, verified: true }, side: { fromParcel: true, verified: true }, rear: { fromParcel: true, verified: true } },
        heightCap: { fromParcel: true, verified: true },
        maxLotCoverage: { fromParcel: true, verified: true },
        maxFar: { fromParcel: true, verified: true },
      });

      const check = civil.checkZoning(ctx, "parcel-1", {
        display: "imperial",
        edges: ["front", "side", "rear", "side"],
        setbacks: { front: { fromParcel: true, verified: true }, side: { fromParcel: true, verified: true }, rear: { fromParcel: true, verified: true } },
        heightCap: { fromParcel: true, verified: true },
        maxLotCoverage: { fromParcel: true, verified: true },
        maxFar: { fromParcel: true, verified: true },
      });

      ctx.report("zoning", {
        envWeakest: env.basisSummary.weakest,
        envCounts: env.basisSummary.counts,
        checkOverall: check.overall,
        checkControls: check.controls.map((c) => [c.control, c.valueBasis?.maturity ?? null, c.valueBasisWords]),
        checkSummary: check.basisSummary.summary,
      });
    });

    expect(reported(out, "zoning")).toEqual({
      envWeakest: "assumed",
      envCounts: { total: 6, notRecorded: 1, placeholder: 1, unranked: 0, byMaturity: { measured: 2, rule_of_thumb: 1, assumed: 1, calculated: 1 } },
      checkOverall: "pass",
      checkControls: [
        ["setbacks", "rule_of_thumb", "Rule of thumb"],
        ["height", "assumed", "Assumed"],
        ["coverage", "measured", "Measured"],
        ["far", "calculated", "Calculated"],
      ],
      checkSummary: expect.stringContaining("Weakest: Assumed."),
    });
    if (out.kind !== "edits") throw new Error("expected edits");
    const types = out.batches.flatMap((b) => b.commands.map((c) => c.type));
    expect(types.filter((t) => t === "set_element_basis")).toHaveLength(5);
  });

  it("supports a single valueBasis applied to every field written in civil.setZoningRequirements and clearing with null", async () => {
    const out = await run((ctx) => {
      civil.setZoningRequirements(ctx, "parcel-1", {
        frontSetback: units.ft(15),
        sideSetback: units.ft(5),
        rearSetback: units.ft(10),
        valueBasis: { maturity: "measured", source: { kind: "vendor_doc", ref: "Plat Book 12" } },
      });
      // Clear rearSetback basis only.
      civil.setZoningRequirements(ctx, "parcel-1", { valueBasis: { rearSetback: null } });
      const env = civil.zoningEnvelope(ctx, "parcel-1", {
        display: "imperial",
        edges: ["front", "side", "rear", "side"],
        setbacks: { front: { fromParcel: true, verified: true }, side: { fromParcel: true, verified: true }, rear: { fromParcel: true, verified: true } },
      });
      ctx.report("counts", env.basisSummary.counts);
    });
    expect(reported(out, "counts")).toEqual({ total: 3, notRecorded: 1, placeholder: 0, unranked: 0, byMaturity: { measured: 2 } });
  });

  it("refuses malformed valueBasis, unknown options, and single valueBasis without fields", async () => {
    await expect(run((ctx) => {
      civil.setZoningRequirements(ctx, "parcel-1", { maxFar: 1, valueBasis: { maturity: "not_a_rung" } });
    })).rejects.toThrow(/isn't a rung this model knows/);

    await expect(run((ctx) => {
      civil.setZoningRequirements(ctx, "parcel-1", { maxFar: 1, valueBasis: { maxFar: { maturity: "measured", source: { kind: "unknown_src" } } } });
    })).rejects.toThrow(/isn't a known source/);

    await expect(run((ctx) => {
      civil.setZoningRequirements(ctx, "parcel-1", { valueBasis: { maturity: "measured" } });
    })).rejects.toThrow(/supply at least one requirement field/);

    await expect(run((ctx) => {
      civil.setZoningRequirements(ctx, "parcel-1", { maxFar: 1, valueBasis: { badField: { maturity: "measured" } } as never });
    })).rejects.toThrow(/badField/);
  });
});

describe("lint rule parameter overrides use the shared ValueBasis slot (#2315)", () => {
  it("keeps checks.clashReport 100% backward compatible when no paramBasis is recorded", async () => {
    const out = await run((ctx) => {
      const report = checks.clashReport(ctx, {
        onlyRules: ["unsupported-run"],
        ruleParams: { "unsupported-run": { max_unsupported_span_mm: 4000 } },
      });
      ctx.report("compat", { hasRuleBasis: "ruleBasis" in report, hasBasisSummary: "basisSummary" in report });
    });
    expect(reported(out, "compat")).toEqual({ hasRuleBasis: false, hasBasisSummary: false });
  });

  it("carries paramBasis from checks.configureRules and session ruleParamBasis onto checks.rules, checks.clashReport, and checks.clashes", async () => {
    const out = await run((ctx) => {
      checks.configureRules(ctx, {
        layer: "project",
        rules: {
          "unsupported-run": {
            params: { max_unsupported_span_mm: 4500 },
            paramBasis: {
              max_unsupported_span_mm: { maturity: "assumed", source: { kind: "person", ref: "Placeholder hanger spacing" } },
            },
          },
        },
      });

      const ruleInfo = checks.rules(ctx, { ids: ["unsupported-run"] })[0];
      const storedReport = checks.clashReport(ctx, { onlyRules: ["unsupported-run"] });
      const sessionReport = checks.clashReport(ctx, {
        onlyRules: ["unsupported-run", "ceiling-no-structure-above"],
        ruleParams: { "ceiling-no-structure-above": { max_reach_mm: 4200 } },
        ruleParamBasis: {
          "ceiling-no-structure-above": {
            max_reach_mm: { maturity: "measured", source: { kind: "vendor_doc", ref: "Structural spec §05 12 00" } },
          },
        },
      });
      const clashFindings = checks.clashes(ctx, { onlyRules: ["unsupported-run"] });

      ctx.report("lint-basis", {
        paramEntryBasis: ruleInfo?.parameters.find((p) => p.name === "max_unsupported_span_mm")?.basis ?? null,
        storedRuleBasis: storedReport.ruleBasis,
        storedSummary: storedReport.basisSummary?.counts,
        sessionWeakest: sessionReport.basisSummary?.weakest,
        sessionCounts: sessionReport.basisSummary?.counts,
        findingsArray: Array.isArray(clashFindings),
      });
    });

    expect(reported(out, "lint-basis")).toEqual({
      paramEntryBasis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder hanger spacing" } },
      storedRuleBasis: [
        {
          rule: "unsupported-run",
          parameter: "max_unsupported_span_mm",
          value: 4500,
          setBy: "project",
          basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder hanger spacing" } },
          words: "Assumed",
        },
      ],
      storedSummary: { total: 1, notRecorded: 0, placeholder: 1, unranked: 0, byMaturity: { assumed: 1 } },
      sessionWeakest: "assumed",
      sessionCounts: { total: 2, notRecorded: 0, placeholder: 1, unranked: 0, byMaturity: { assumed: 1, measured: 1 } },
      findingsArray: true,
    });
    // checks.clashes also reports "Rule parameter basis" when paramBasis is active.
    expect(reported(out, "Rule parameter basis")).toMatchObject({
      basisSummary: { weakest: "assumed" },
    });
  });

  it("refuses malformed ruleParamBasis, unknown options on checks.configureRules, and undeclared params", async () => {
    await expect(run((ctx) => {
      checks.configureRules(ctx, {
        rules: { "unsupported-run": { paramBasis: { max_unsupported_span_mm: { maturity: "bad_rung" } } } },
      });
    })).rejects.toThrow(/isn't a rung this model knows/);

    await expect(run((ctx) => {
      checks.configureRules(ctx, { rules: {}, unknownOption: true } as never);
    })).rejects.toThrow(/unknownOption/);

    await expect(run((ctx) => {
      checks.clashReport(ctx, {
        onlyRules: ["unsupported-run"],
        ruleParamBasis: { "unsupported-run": { max_unsupported_span_mm: { maturity: "measured", source: { kind: "bogus" } } } },
      });
    })).rejects.toThrow(/isn't a known source/);

    await expect(run((ctx) => {
      checks.clashReport(ctx, {
        onlyRules: ["unsupported-run"],
        ruleParamBasis: { "unsupported-run": { nonexistent_param: { maturity: "measured" } } },
      });
    })).rejects.toThrow(/has no parameter "nonexistent_param"/);
  });
});
