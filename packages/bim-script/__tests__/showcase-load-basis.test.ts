/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-942's second table shows what electrical.loadBasis reads on the seeded model. This runs the
 * electrical-load-basis example on the Showcase and fails when the sheet's table, or the example's rows, drift apart.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOAD_BASIS_ROWS, LOAD_BASIS_SCHEDULE, LOAD_BASIS_TABLE, loadBasisTableRows } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { runScript, sliceModel, type LoadBasisReport } from "../src";
import loadBasisExample from "../examples/electrical-load-basis";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("G-942's load basis table is what the electrical-load-basis example reads on the Showcase", async () => {
  const model = showcase();
  // The pump's schedule page is deliberately not linked.
  expect(model.elements[LOAD_BASIS_SCHEDULE]).toBeUndefined();
  const table = model.elements[LOAD_BASIS_TABLE];
  if (table?.kind !== "view") throw new Error("G-942 needs its load basis table");
  const viewport = Object.values(model.elements).find((el) => el.kind === "viewport" && el.viewId === LOAD_BASIS_TABLE);
  expect(viewport && "sheetId" in viewport ? viewport.sheetId : null).toBe("sheet-g942-engineering-handoffs");
  const before = JSON.stringify(model.elements);
  const out = await runScript(loadBasisExample, { slice: sliceModel(model, loadBasisExample.manifest.reads, [], []), values: {}, scriptHash: "sha256:g942-loads" });
  if (out.kind !== "edits") throw new Error("expected a read-only report");
  expect(out.steps).toBe(0);
  const report = out.report?.find((r) => r.label === "Full load basis report")?.value as LoadBasisReport | undefined;
  if (!report) throw new Error("expected the full report");
  expect(report.rows.map((r) => r.id)).toEqual(LOAD_BASIS_ROWS.map((r) => r.id));
  expect(report.rows.map((r) => [r.id, r.state, r.native?.state ?? null, r.source?.status ?? null])).toEqual([
    ["R-04", "unverified", "read", null],
    ["P-01", "unverified", null, "missing"],
    ["FUT-1", "excluded", null, null],
  ]);
  // R-04's connector says 180 VA at 120 V; the model says nothing about its real power, frequency, inrush or phase.
  expect(report.rows[0]).toMatchObject({ native: { voltage: { value: 120 } }, modeled: { connectedVa: { value: 180, unit: "VA" } } });
  expect(report.connectedSubtotals).toEqual({ real: null, realRows: 0, apparent: { kind: "power_apparent", unit: "VA", value: 180 }, apparentRows: 1, includedRows: 2 });
  const props = (table as { props?: { scheduleV2?: { source?: { rows?: unknown } } } }).props;
  expect(props?.scheduleV2?.source?.rows).toEqual(loadBasisTableRows(report));
  expect(JSON.stringify(model.elements)).toBe(before);
});
