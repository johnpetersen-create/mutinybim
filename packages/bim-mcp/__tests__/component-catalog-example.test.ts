/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("keeps component conditions and provenance in a read-only report through saved Showcase core tools", async () => {
  const demo = createShowcaseDemoModel("catalog-live-proof");
  const example = kitExample("component-ratings");
  if (!example) throw new Error("Missing ratings example");
  const run = await runScriptThroughCoreTools(demo, example.source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (run.preview?.status !== "reported") throw new Error(JSON.stringify(run.preview));
  expect(run.preview).toMatchObject({ report: [{ label: "Component measured conditions", value: { fields: [
    { metric: "heating_output", status: "comparable", range: { typical: 9, unit: "kW" }, evidence: [
      { uncertainty: { value: 0.25, unit: "kW" }, extent: { ambientK: { lower: 266.15, upper: 285.15 } } },
    ] },
    { metric: "real_power_input", status: "other_basis_only", range: null },
  ] } }, { label: "Outside the tested extent", value: { fields: [
    { metric: "heating_output", status: "outside_tested_extent", range: null, coverage: [{ match: "outside" }] },
  ] } }] });
  expect(run.preview.apply_with).toBeUndefined();
  expect(run.model).toEqual(demo);
}, 120_000);
