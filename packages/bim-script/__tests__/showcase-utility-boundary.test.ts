/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-942's third table shows what electrical.utilityBoundary reads on the seeded model. This runs the
 * utility-boundary example on the Showcase and fails when the sheet's table, or the example's input, drift apart.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { UTILITY_BOUNDARY_INPUT, UTILITY_BOUNDARY_TABLE, UTILITY_ESTIMATE_PAGE, UTILITY_LETTER, utilityBoundaryTableRows } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { runScript, sliceModel, type UtilityBoundaryReport } from "../src";
import utilityBoundaryExample from "../examples/utility-boundary";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("G-942's utility boundary table is what the utility-boundary example reads on the Showcase", async () => {
  const model = showcase();
  // Neither page is linked: both pins read as missing.
  expect(model.elements[UTILITY_LETTER]).toBeUndefined();
  expect(model.elements[UTILITY_ESTIMATE_PAGE]).toBeUndefined();
  const table = model.elements[UTILITY_BOUNDARY_TABLE];
  if (table?.kind !== "view") throw new Error("G-942 needs its utility boundary table");
  const viewport = Object.values(model.elements).find((el) => el.kind === "viewport" && el.viewId === UTILITY_BOUNDARY_TABLE);
  expect(viewport && "sheetId" in viewport ? viewport.sheetId : null).toBe("sheet-g942-engineering-handoffs");
  const before = JSON.stringify(model.elements);
  const out = await runScript(utilityBoundaryExample, { slice: sliceModel(model, utilityBoundaryExample.manifest.reads, [], []), values: {}, scriptHash: "sha256:g942-utility" });
  if (out.kind !== "edits") throw new Error("expected a read-only report");
  expect(out.steps).toBe(0);
  const report = out.report?.find((r) => r.label === "Full utility boundary report")?.value as UtilityBoundaryReport | undefined;
  if (!report) throw new Error("expected the full report");
  // The example asks what the sheet asks.
  expect(report.servicePoint.identifier).toBe(UTILITY_BOUNDARY_INPUT.servicePoint.identifier);
  expect(report.requiredInputs.map((r) => r.id)).toEqual(UTILITY_BOUNDARY_INPUT.requiredInputs?.map((r) => r.id));
  expect(report).toMatchObject({
    state: "unverified", sameEquipment: true, feeder: null, utilityCharge: null,
    servicePoint: { endpoint: { partId: "mdp", connectorId: "feeder", state: "read", mark: "MDP", levelId: "L1", voltage: { value: 480, unit: "V" }, poles: 3 }, source: { status: "missing" } },
    estimate: { amount: { minor: 1_850_000, currency: "USD" }, source: { status: "missing" }, evidenced: false },
    requiredInputs: [{ status: "outstanding" }, { status: "outstanding" }, { status: "outstanding", source: { status: "missing" } }],
  });
  const props = (table as { props?: { scheduleV2?: { source?: { rows?: unknown } } } }).props;
  expect(props?.scheduleV2?.source?.rows).toEqual(utilityBoundaryTableRows(report));
  expect(JSON.stringify(model.elements)).toBe(before);
});
