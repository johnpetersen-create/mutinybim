/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { KIT_ENTRIES } from "@permitzip/bim-script";
import { starterModel } from "../src/cli";
import { runScriptThroughCoreTools } from "../src/examples";

test("the documented currency receipt replays through the core script tool without editing the model", async () => {
  const example = KIT_ENTRIES.find((entry) => entry.name === "cost.prepareCurrencyEvidence")?.example;
  if (!example) throw new Error("Missing documented currency scenario.");
  const start = starterModel("currency-evidence-proof");
  const result = await runScriptThroughCoreTools(start, example, {
    repoRoot: resolve(__dirname, "../../.."), apply: false, acceptReports: true,
  });
  expect(result.ok).toBe(true);
  expect(result.preview).toMatchObject({ status: "reported", nothing_changed: true,
    report: [{ label: "Reopened original quote", value: { lines: [{
      original: { minor: 100, currency: "USD" }, converted: { minor: 150, currency: "JPY" },
    }] } }],
  });
  expect(result.model).toEqual(start);
  expect(result.applied).toBeNull();
}, 60_000);
