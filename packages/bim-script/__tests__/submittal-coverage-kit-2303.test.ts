/**
 * @jest-environment node
 *
 * #2303 script kit tests: documents.submittalCoverage with longLeadOver,
 * documents.submittalCoverageSchedule, and opt-in submittal-missing lint rule
 * through checks.clashes / checks.setRuleSettings.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checks, defineScript, documents, equipment, parts, runScript, sliceModel, units, type SubmittalCoverage } from "../src";

installFirstPartyAddOns();
const FEATURES = Object.values(PROTOCOL_FEATURES);

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "kit-submittal-2303", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

async function run(body: (ctx: Ctx) => void) {
  const reads = { all: true as const };
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES), values: {}, scriptHash: "sha256:kit-submittal-2303" });
}

describe("submittal coverage script kit (#2303)", () => {
  it("runs submittalCoverage with longLeadOver, creates a live schedule, and runs opt-in submittal-missing", async () => {
    let cov!: SubmittalCoverage;
    let viewId = "";
    let rows!: ReturnType<typeof documents.scheduleRows>;
    let defaultFindings = 0;
    let optInFindings: readonly { readonly rule: string; readonly elementIds: readonly string[]; readonly message: string }[] = [];

    const out = await run((ctx) => {
      const mk = (name: string) => {
        const p = parts.part(name, { category: "mechanical_equipment", type: "Standard" });
        p.box({ length: units.mm(800), width: units.mm(600), height: units.mm(500) });
        return p.build();
      };
      ctx.edit({
        type: "save_part_types",
        types: [
          { typeId: "t.covered", definition: mk("Covered unit") },
          { typeId: "t.uncovered", definition: mk("Long-lead unit") },
        ],
      });
      equipment.place(ctx, { level: "L1", type: "t.covered", at: { x: units.mm(0), y: units.mm(0) }, mark: "U-1" });
      equipment.place(ctx, { level: "L1", type: "t.uncovered", at: { x: units.mm(3000), y: units.mm(0) }, mark: "U-2" });
      parts.setLeadTime(ctx, "t.covered", { weeks: 16, source: "Quote A" });
      parts.setLeadTime(ctx, "t.uncovered", { weeks: 24, source: "Quote B" });

      const sub = documents.addSubmittal(ctx, {
        title: "SUB-01 Covered",
        revision: "0",
        typeIds: ["t.covered"],
        items: [{ id: "1", label: "Covered unit", offeredFor: { typeIds: ["t.covered"] } }],
      });
      ctx.edit({ type: "review_submittal", submittalId: sub, itemId: "1", state: "approved" });

      cov = documents.submittalCoverage(ctx, {
        scope: { typeIds: ["t.covered", "t.uncovered"] },
        longLeadOver: { weeks: 12 },
      });
      viewId = documents.submittalCoverageSchedule(ctx, {
        typeIds: ["t.covered", "t.uncovered"],
        longLeadOver: { weeks: 12 },
        name: "Submittal coverage",
      });
      rows = documents.scheduleRows(ctx, viewId);

      // Off by default in standard rulesets.
      defaultFindings = checks.clashes(ctx, { ruleset: "issue", scope: "all", includeLinked: false }).filter((f) => f.rule === "submittal-missing").length;
      // Fires when opted in via onlyRules + ruleParams.
      optInFindings = checks.clashes(ctx, {
        onlyRules: ["submittal-missing"],
        ruleParams: { "submittal-missing": { typeIds: ["t.covered", "t.uncovered"], longLeadOverWeeks: 12 } },
        scope: "all",
        includeLinked: false,
      });
    });

    expect(out.kind).toBe("edits");
    expect(cov.longLeadOverWeeks).toBe(12);
    expect(cov.longLeadWithoutSubmittal.map((e) => e.ref)).toEqual([{ typeId: "t.uncovered" }]);
    expect(cov.longLeadOpen).toEqual([]);
    expect(viewId).toBeTruthy();
    expect(rows.rows.map((r) => [r.cells.family, r.cells.submittal_status, r.cells.long_lead_status])).toEqual([
      ["Covered unit", "SUBMITTED, APPROVED", "LONG LEAD"],
      ["Long-lead unit", "NOT SUBMITTED", "LONG LEAD — NO SUBMITTAL"],
    ]);
    expect(defaultFindings).toBe(0);
    expect(optInFindings).toHaveLength(1);
    expect(optInFindings[0]?.elementIds).toEqual(["t.uncovered"]);
    expect(optInFindings[0]?.message).toContain("LONG LEAD (24 wk > 12 wk, Quote B)");
  });

  it("refuses unknown options and invalid longLeadOver on submittalCoverage and submittalCoverageSchedule", async () => {
    await expect(run((ctx) => {
      documents.submittalCoverage(ctx, { scope: { typeIds: ["x"] }, extra: true } as never);
    })).rejects.toThrow(/extra/i);

    await expect(run((ctx) => {
      documents.submittalCoverage(ctx, { scope: { typeIds: ["x"] }, longLeadOver: { weeks: -5 } });
    })).rejects.toThrow(/0 or more/i);

    await expect(run((ctx) => {
      documents.submittalCoverageSchedule(ctx, { unknownKey: 1 } as never);
    })).rejects.toThrow(/unknownKey/i);
  });
});
