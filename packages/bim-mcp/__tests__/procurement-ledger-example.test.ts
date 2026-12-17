/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { takeoffTotals } from "@permitzip/bim-kernel";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("runs a non-geometric procurement review through the existing core script tools on saved Showcase", async () => {
  const model = createShowcaseDemoModel("procurement-live-proof");
  const before = takeoffTotals(model.elements);
  expect(before.length).toBeGreaterThan(0);
  const example = kitExample("procurement-only-ledger");
  if (!example) throw new Error("Missing procurement example");
  const result = await runScriptThroughCoreTools(model, example.source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview).toMatchObject({ report: [{ label: "Procurement-only planning", value: { rows: [{
    itemKey: "factory-test", purchasedQuantity: { value: 2, unit: "each" }, phaseStanding: "inside_phase", scope: { geometry: false, design: false, sheets: false }, event: { eventId: "workshop-test", date: { timing: "planned", date: "2027-01-28" } },
  }] } }, { label: "Independent purchase scopes", value: { partitions: [
    { items: [{ identity: { scopeId: "another-workshop", itemKey: "factory-test" } }] },
    { items: [{ identity: { scopeId: "example-workshop", itemKey: "factory-test" } }] },
  ] } }] });
  expect(result.preview.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
  expect(takeoffTotals(result.model.elements)).toEqual(before);
}, 120_000);
