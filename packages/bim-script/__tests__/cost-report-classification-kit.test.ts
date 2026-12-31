/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// Script-kit tests for #2302 Later Step 2: classification code checks on cost.checkReport, cost.reconcile, and cost.fromPricedDelta.
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, type CostReport, type CostSourceDef, type QuantityDelta, type ScriptDefinition } from "../src";

const usd = (minor: number) => ({ minor, currency: "USD" });
const CSI = "firm:csi_2018";
const scope = { projectId: "sample-campus", scopeId: "phase-1", basis: "direct-costs-before-tax", currency: "USD" };

const emptyModel = (modelId: string): ModelState => ({ modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function run(script: ScriptDefinition, modelId: string) {
  return runScript(script, {
    slice: sliceModel(emptyModel(modelId), script.manifest.reads),
    values: {},
    scriptHash: `sha256:${modelId}`,
  });
}

describe("cost.checkReport & cost.reconcile classification checks (#2302)", () => {
  it("runs classification checks through cost.checkReport inside a script and surfaces all four finding kinds", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const report: CostReport = {
          id: "est-cls", revision: "A", kind: "detail_estimate", scope, lines: [
            { category: "03", line: "slab", sourceLine: "BOQ!A2", amount: usd(500_000), classification: { system: CSI, code: "03 30 00" } },
            { category: "03", line: "missing-code", sourceLine: "BOQ!A3", amount: usd(100_000) },
            { category: "03", line: "malformed-code", sourceLine: "BOQ!A4", amount: usd(100_000), classification: { system: "BAD SYSTEM", code: "" } },
            { category: "05", line: "mixed-system", sourceLine: "BOQ!A5", amount: usd(200_000), classification: { system: "firm:uniformat_ii", code: "B1010" } },
            { category: "05", line: "unknown-code", sourceLine: "BOQ!A6", amount: usd(200_000), classification: { system: CSI, code: "99 00 00" } },
          ],
        };
        const check = cost.checkReport(report, {
          roundingTolerance: usd(0),
          classification: {
            expectedSystem: CSI,
            tables: [{ system: CSI, codes: ["03 30 00", "05 12 00"] }],
          },
        });
        ctx.report("check", check);
      },
    });
    const out = await run(script, "cls-test");
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const check = out.report?.[0]?.value as ReturnType<typeof cost.checkReport>;
    expect(check.status).toBe("findings");
    expect(check.counts).toMatchObject({
      malformed_classification: 1,
      missing_classification: 1,
      mixed_classification_system: 1,
      unknown_classification_code: 1,
    });
    expect(check.findings.map((f) => [f.kind, f.sourceLine])).toEqual([
      ["missing_classification", "BOQ!A3"],
      ["malformed_classification", "BOQ!A4"],
      ["mixed_classification_system", "BOQ!A5"],
      ["unknown_classification_code", "BOQ!A6"],
    ]);
  });

  it("carries classifications from cost.priceDelta -> cost.fromPricedDelta -> cost.reconcile with classificationMismatches", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const deltas: readonly QuantityDelta[] = [
          { group: `code:${CSI}:26 25 00`, classification: { system: CSI, code: "26 25 00" }, measure: "qto.length", unit: "ft", delta: 100, label: "+100 ft busway" },
          { group: `code:${CSI}:23 64 26`, classification: { system: CSI, code: "23 64 26" }, measure: "qto.count", unit: "ea", delta: -1, label: "-1 ea CRAH" },
        ];
        const book: CostSourceDef = {
          id: "owner-book", party: { kind: "owner", id: "owner-1", label: "Owner" }, basis: "estimate", currency: "USD",
          effectiveDate: "2026-12-01", visibility: { kind: "party_only" },
          rates: () => [
            { classification: { system: CSI, code: "26 25 00" }, measure: "qto.length", per: "ft", unitRate: usd(40_000), provenance: { ownedBy: { party: "owner-1" }, source: "owner", date: "2026-12-01" } },
            { classification: { system: CSI, code: "23 64 26" }, measure: "qto.count", per: "ea", unitRate: usd(500_000), provenance: { ownedBy: { party: "owner-1" }, source: "owner", date: "2026-12-01" } },
          ],
        };
        const priced = cost.priceDelta(ctx, deltas, book.id, "owner-1", { sources: [book] });
        const owner = cost.fromPricedDelta(priced, {
          id: "pco-owner", revision: "1", kind: "approved_budget", scope,
          lineMap: { "+100 ft busway": { category: "26", line: "busway" }, "-1 ea CRAH": { category: "23", line: "crah" } },
        });
        const quote: CostReport = {
          id: "pco-gc", revision: "A", kind: "detail_estimate", scope, lines: [
            { category: "26", line: "busway", sourceLine: "Q!A2", quantity: 100, unit: "ft", unitRate: usd(40_000), amount: usd(4_000_000), classification: { system: CSI, code: "26 05 36" } },
            { category: "23", line: "crah", sourceLine: "Q!A3", quantity: -1, unit: "ea", unitRate: usd(500_000), amount: usd(-500_000), deduction: true, classification: { system: CSI, code: "23 64 26" } },
          ],
        };
        const reconciled = cost.reconcile(owner, { report: quote, digest: cost.reportDigest(quote) }, {
          roundingTolerance: usd(0),
          checkReport: { classification: { expectedSystem: CSI, tables: [{ system: CSI, codes: ["26 25 00", "26 05 36", "23 64 26"] }] } },
        });
        ctx.report("reconciled", reconciled);
      },
    });
    const out = await run(script, "delta-cls-test");
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const rec = out.report?.[0]?.value as ReturnType<typeof cost.reconcile>;
    expect("reportChecks" in rec).toBe(true);
    if (!("reportChecks" in rec)) return;
    expect(rec.overall.netStatus).toBe("match");
    expect(rec.reportChecks.budget.status).toBe("clean");
    expect(rec.reportChecks.estimate.status).toBe("clean");
    expect(rec.reportChecks.status).toBe("findings");
    expect(rec.reportChecks.classificationMismatches).toEqual([expect.objectContaining({
      kind: "classification_mismatch",
      category: "26",
      line: "busway",
      sourceLine: "Q!A2",
      budgetSourceLine: "owner-book:line 1",
      budgetClassification: { system: CSI, code: "26 25 00" },
      estimateClassification: { system: CSI, code: "26 05 36" },
    })]);
  });

  it("wraps unknown cost.checkReport options in a ScriptRunError", () => {
    const report: CostReport = { id: "r", revision: "1", kind: "detail_estimate", scope, lines: [{ category: "03", line: "slab", sourceLine: "A1", amount: usd(100) }] };
    expect(() => cost.checkReport(report, { roundingTolerance: usd(0), badOpt: true } as unknown as Parameters<typeof cost.checkReport>[1]))
      .toThrow(/cost\.checkReport: Unknown cost\.checkReport option "badOpt"/);
  });
});
