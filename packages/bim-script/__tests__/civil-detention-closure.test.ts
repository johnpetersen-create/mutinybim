/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, gatedRecordFeatures, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { KIT_ENTRIES, civil, defineScript, runScript, sliceModel, units } from "../src";
import example from "../examples/civil-detention-closure";

installFirstPartyAddOns();
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

test("detention example runs the actual script kit: valid signed residual and explicit overflow refusal and shifted chamber, zero edits", async () => {
  const model: ModelState = { modelId: "synthetic-detention", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:detention-closure" });
  if (result.kind !== "edits") throw new Error("Expected read-only detention report");
  expect(result.steps).toBe(0);
  expect(result.report).toMatchObject([
    { label: "Modeled storage range", value: { ok: true, steps: expect.arrayContaining([expect.objectContaining({ label: "TR-55 runoff depth", detail: expect.any(String), cite: expect.any(Array) })]), values: expect.arrayContaining([expect.objectContaining({ key: "volume_balance_residual_ft3", value: expect.closeTo(0, 8) })]) } },
    { label: "Insufficient modeled storage", value: { ok: false, reason: expect.stringContaining("exceeds the modeled storage capacity") } },
    { label: "Shifted chamber numerical control", value: { ok: true, values: expect.arrayContaining([
      expect.objectContaining({ key: "max_storage_ft3", value: expect.closeTo(10.6533206835, 8) }),
      expect.objectContaining({ key: "peak_outflow_cfs", value: expect.closeTo(0.000131982547, 10) }),
      expect.objectContaining({ key: "volume_balance_residual_ft3", value: expect.closeTo(0, 8) }),
    ]) } },
    { label: "Storm that falls over a day", value: { ok: true, steps: expect.arrayContaining([expect.stringContaining("Timed storm: 288 blocks of 5 min")]) } },
  ]);
  const peak = (at: number) => (result.report?.[at]?.value as { values: { key: string; value: number }[] }).values.find((v) => v.key === "peak_inflow_cfs")!.value;
  expect(peak(3)).toBeLessThan(peak(0) / 2);
});

test.each([60, 1440])("a %i-minute storm's whole result is too long to report, as the reference says, and its values and steps are not", async (durationMin) => {
  const pond = { area: 2.5, curveNumber: 86, tcMin: 15, basin: { kind: "pond", stages: [{ stage_ft: 90, area_ft2: 4000 }, { stage_ft: 96, area_ft2: 13000 }] }, outlets: [{ kind: "orifice_circular", invert_ft: 90, diameter_ft: 0.75 }] };
  const script = defineScript({ kind: "report", reads: { calc: ["civil.detention_routing"] }, parameters: {}, run(ctx) {
    const routed = civil.detentionRouting(ctx, { ...pond, storm: { durationMin, returnPeriodYr: 10 } });
    if (!routed.ok) throw new Error(routed.reason);
    ctx.report("short", { values: routed.run.values, steps: routed.run.steps });
    ctx.report("whole", routed);
  } });
  const model: ModelState = { modelId: "synthetic-report", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:storm-report" });
  expect(result.report).toMatchObject([
    { label: "short", value: { values: expect.arrayContaining([expect.objectContaining({ key: "peak_inflow_cfs" })]) } },
    { label: "more", value: expect.stringContaining("were left out") },
  ]);
  expect(KIT_ENTRIES.find((e) => e.name === "civil.detentionRouting")?.summary).toMatch(/report `run\.values` and `run\.steps`, not the whole result/i);
});

test("civil.detentionRouting takes a storm's blocks, and refuses a mixed or misspelled storm", async () => {
  const pond = { area: 2.5, curveNumber: 86, tcMin: 15, basin: { kind: "pond", stages: [{ stage_ft: 90, area_ft2: 4000 }, { stage_ft: 96, area_ft2: 13000 }] }, outlets: [{ kind: "orifice_circular", invert_ft: 90, diameter_ft: 0.75 }] };
  const blocks = [{ startMin: 0, endMin: 5, depth: units.mm(25.4) }, { startMin: 5, endMin: 10, depth: 1 }];
  const route = async (rain: object) => {
    const script = defineScript({ kind: "report", reads: { calc: ["civil.detention_routing"] }, parameters: {}, run(ctx) {
      const routed = civil.detentionRouting(ctx, { ...pond, ...rain });
      if (!routed.ok) return ctx.report("route", routed);
      // The hydrograph itself is longer than a report may be.
      const detail = routed.run.detail as { rain: object; runoff: object };
      ctx.report("route", { ok: true, rain: detail.rain, runoff: detail.runoff });
    } });
    const model: ModelState = { modelId: "synthetic-storm", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:storm-blocks" });
    return result.report?.[0]?.value;
  };
  expect(await route({ storm: { blocks } })).toMatchObject({ ok: true, rain: { pattern: "timed_storm", blockCount: 2 }, runoff: { rainfallIn: expect.closeTo(2, 9) } });
  expect(await route({ storm: { blocks }, rainfallIn: 2 })).toMatchObject({ ok: false, reason: expect.stringContaining("give either storm or rainfall_in, not both") });
  expect(await route({ storm: { blocks, durationMin: 10 } })).toMatchObject({ ok: false, reason: expect.stringContaining("give either blocks or duration_min") });
  await expect(route({ storm: { durationMins: 10 } })).rejects.toThrow(/durationMin/);
});
