/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import trim from "../examples/vent-dead-leg-trim";
import { resolveValues, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

it("trims the synthetic dead leg on a multi-storey model without splitting the run at an existing floor", async () => {
  let m: ModelState = { modelId: "trim-example", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const [levelId, name, elevationMm] of [["L1", "Level 1", 0], ["L2", "Level 2", 3658], ["R", "Roof", 6706]] as const) {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, { type: "create_level", levelId, name, elevationMm }));
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  }
  const output = await runScript(trim, { slice: sliceModel(m, trim.manifest.reads, [], SERVER_FEATURES), values: resolveValues(trim.manifest), scriptHash: "sha256:trim-example" });
  if (output.kind !== "edits") throw new Error("Expected a vent trim");
  const commands = output.batches.flatMap((batch) => batch.commands);
  expect(commands.some((cmd) => cmd.type === "create_level")).toBe(false);
  expect(commands.filter((cmd) => cmd.type === "trim_extend_runs")).toMatchObject([
    { mode: "axis", primaryId: "demo-vtr-riser-s1", toFittingId: "demo-vtr-header-f1" },
    { mode: "axis", primaryId: "demo-vtr-riser-s1", end: "top", toHeightMm: 5181.6 },
  ]);
});
