/**
 * @jest-environment node
 *
 * Script-kit contract & discovery tests for `cost.bidPackageLedger` (#2284, step 3):
 * - Runs through `runScript` with `reads: { all: true }`, verifying award baseline,
 *   approved/pending/rejected change orders, live model drift, and private in-memory
 *   pricing leave the model untouched (0 edits).
 * - Refuses unknown option keys before touching the model (`assertKnownOptions` /
 *   `bidPackageLedgerProblems` contract).
 * - Verifies `searchReference` discovery for natural bid-package award / change-order
 *   / scope-drift queries AND confirms `"which PDF pages are linked"` still returns
 *   `documents.underlays` in top 3.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, searchReference, sliceModel, type ScriptContext } from "../src";

const CSI = "firm:csi_2018";

function sampleModel(): ModelState {
  const partition = { level: "Level 1", zone: "Z1", discipline: "architecture" as const };
  const lvl: BimElement = {
    id: asElementId("L1"),
    kind: "level",
    version: 1,
    authoredRev: {},
    name: "Level 1",
    elevation: 0,
    partition,
  } as unknown as BimElement;
  const wall: BimElement = {
    id: asElementId("w-1"),
    kind: "wall",
    version: 1,
    authoredRev: {},
    partition,
    start: { x: 0, y: 0 },
    end: { x: 10_000, y: 0 },
    thickness: 200,
    height: 3000,
    wallType: "Partition",
    classification: [{ system: CSI, code: "03 30 00" }],
  } as unknown as BimElement;
  return {
    modelId: "ledger-test",
    revision: asRevision(1),
    elements: { L1: lvl, "w-1": wall },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("cost.bidPackageLedger script-kit contract & discovery (#2284, step 3)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("runs read-only in a script with private pricing and leaves the model completely unchanged", async () => {
    const model = sampleModel();
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const reader = "estimator-a";
        const book = {
          id: "book-a",
          party: { kind: "gc" as const, id: reader, label: "Estimator A" },
          basis: "contract" as const,
          currency: "USD",
          effectiveDate: "2026-12-01",
          visibility: { kind: "party_only" as const },
          rates: () => [
            {
              classification: { system: CSI, code: "03 30 00" },
              measure: "qto.length",
              per: "m",
              unitRate: { minor: 15_000, currency: "USD" },
              provenance: { ownedBy: { party: reader }, source: "private", date: "2026-12-01" },
            },
          ],
        };
        const ledger = cost.bidPackageLedger(
          ctx,
          [
            {
              package: { id: "BP-03", label: "Concrete", system: CSI, codes: ["03"] },
              status: "awarded",
              awardedTo: "Apex Concrete",
              awardDate: "2026-11-01",
              changeOrders: [
                {
                  id: "co-1",
                  number: "CO-001",
                  title: "Extend wall 2 m",
                  status: "approved",
                  date: "2026-11-15",
                  reason: "Owner request",
                  lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 2, unit: "m" }],
                },
                {
                  id: "co-2",
                  number: "CO-002",
                  title: "Proposed 3 m curb",
                  status: "proposed",
                  date: "2026-12-01",
                  reason: "Pending review",
                  lines: [{ code: "03 30 00", measure: "qto.length", deltaQuantity: 3, unit: "m" }],
                },
              ],
            },
          ],
          { pricing: { sourceId: "book-a", reader, sources: [book], awardAmountMinor: 155_000, changeOrderAmountsMinor: { "co-1": 32_000, "co-2": 48_000 } } },
        );
        ctx.report("ledger", {
          revisedLen: ledger.packages[0]?.revisedLines.find((l) => l.measure === "qto.length")?.quantity,
          driftLen: ledger.packages[0]?.unaccountedModelDelta.find((d) => d.measure === "qto.length")?.deltaQuantity,
          rateRevisedMinor: ledger.packages[0]?.pricing?.revisedContract?.total?.minor,
          contractRevisedMinor: ledger.packages[0]?.pricing?.contract?.revisedContractAmount?.minor,
          pendingExposureMinor: ledger.packages[0]?.pricing?.pendingChangeOrders?.total?.minor,
        });
      },
    });

    const beforeRevision = model.revision;
    const beforeJson = JSON.stringify(model);
    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "sha256:bid-package-ledger-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.steps).toBe(0);
    expect(out.batches).toEqual([]);
    expect(model.revision).toBe(beforeRevision);
    expect(JSON.stringify(model)).toBe(beforeJson);
    expect(out.report).toEqual([
      {
        label: "ledger",
        value: {
          revisedLen: 12,
          driftLen: -2,
          rateRevisedMinor: 180_000,
          contractRevisedMinor: 187_000,
          pendingExposureMinor: 45_000,
        },
      },
    ]);
  });

  it("refuses unknown options and invalid dates before reading the model", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() => cost.bidPackageLedger(fakeCtx, [], { typoOption: 1 } as never)).toThrow(/unknown option typoOption/);
    expect(() =>
      cost.bidPackageLedger(fakeCtx, [
        { package: { id: "BP-03", system: CSI, codes: ["03"] }, status: "awarded", awardedTo: "A", awardDate: "2026-02-30" },
      ]),
    ).toThrow(/valid ISO calendar date/);
  });

  it.each([
    "bid package award and change orders",
    "track package change orders",
    "bid package scope drift",
    "revised contract quantities change order",
  ])('searchReference("%s") finds cost.bidPackageLedger in top 3', (query) => {
    const hits = searchReference(query, 3).map((h) => h.name);
    expect(hits).toContain("cost.bidPackageLedger");
  });

  it('preserves discovery: "which PDF pages are linked" still finds documents.underlays in top 3', () => {
    const hits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(hits).toContain("documents.underlays");
  });
});
