/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asElementId, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { analyzeVentLayout } from "@permitzip/bim-pack-plumbing";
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
    { mode: "axis", primaryId: "demo-vtr2-riser-s1", toFittingId: "demo-vtr2-header-f1" },
  ]);
});

it("applied, the riser under the 2 in. header ends on a 3 in. elbow with a 3x2 reducer, and the venting check finds no undrained leg", async () => {
  let m: ModelState = { modelId: "trim-example-reducing", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = withUpgradePolicy(() => true, () => executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!level.ok) throw new Error(level.error.message);
  m = level.model;
  const output = await runScript(trim, { slice: sliceModel(m, trim.manifest.reads, [], SERVER_FEATURES), values: resolveValues(trim.manifest), scriptHash: "sha256:trim-example-reducing" });
  if (output.kind !== "edits") throw new Error("Expected a vent trim");
  for (const cmd of output.batches.flatMap((batch) => batch.commands)) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
    m = r.model;
  }
  const riser = m.elements[asElementId("demo-vtr2-riser-s1")];
  if (riser?.kind !== "run_segment") throw new Error("no second riser");
  const elbow = m.elements[riser.links.end!.elementId];
  if (elbow?.kind !== "run_fitting") throw new Error("no elbow");
  expect(elbow.fittingType).toBe("elbow");
  expect(elbow.ports.map((p) => p.size)).toEqual([riser.size, riser.size]);
  const fittings = Object.values(m.elements).filter((el) => el.kind === "run_fitting" && el.systemId === riser.systemId);
  expect(fittings.filter((f) => f.kind === "run_fitting" && f.fittingType === "transition")).toHaveLength(1);
  expect(fittings.filter((f) => f.kind === "run_fitting" && f.fittingType === "cap")).toEqual([]);
  expect(analyzeVentLayout(m).findings.filter((f) => f.rule === "vent-drain-back" && /low point/.test(f.message))).toEqual([]);
});
