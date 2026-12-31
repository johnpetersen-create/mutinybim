/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { executeCommand, gatedRecordFeatures, withUpgradePolicy } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { defineScript, documents, runScript, sliceModel, thermal, units } from "../src";
import measuredEnergyExample from "../examples/measured-energy";

installFirstPartyAddOns();
const ALL_FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

it("names the supported read key for a meter outside a partial comparison", async () => {
  const model = twoLevels().head;
  const script = defineScript({
    kind: "layout",
    reads: { ids: ["L1"] },
    parameters: {},
    run(ctx) {
      thermal.compareMeasured(ctx, {
        predicted: {
          run: "synthetic",
          weatherFile: "example.epw",
          weatherYear: 2026,
          fuels: [{ fuel: "electricity", unit: "kWh", months: Array.from({ length: 12 }, () => 100) }],
        },
        measured: [{ meter: { element: "em-1" }, fuel: "electricity", unit: "kWh", source: "bill", months: { "2026-01": 100 } }],
      });
    },
  });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "meter" })).rejects.toThrow(/em-1.*reads\.ids/);
});

it("refuses listMeasuredSeries and includeStored on a partial read missing mechanical.measured_energy", async () => {
  const model = twoLevels().head;
  const listScript = defineScript({
    kind: "layout",
    reads: { ids: ["L1"] },
    parameters: {},
    run(ctx) {
      thermal.listMeasuredSeries(ctx);
    },
  });
  await expect(runScript(listScript, { slice: sliceModel(model, listScript.manifest.reads), values: {}, scriptHash: "list" })).rejects.toThrow(/mechanical\.measured_energy/);

  const cmpScript = defineScript({
    kind: "layout",
    reads: { ids: ["L1"] },
    parameters: {},
    run(ctx) {
      thermal.compareMeasured(ctx, {
        predicted: {
          run: "synthetic",
          weatherFile: "example.epw",
          weatherYear: 2026,
          fuels: [{ fuel: "electricity", unit: "kWh", months: Array.from({ length: 12 }, () => 100) }],
        },
        includeStored: true,
      });
    },
  });
  await expect(runScript(cmpScript, { slice: sliceModel(model, cmpScript.manifest.reads), values: {}, scriptHash: "cmp" })).rejects.toThrow(/mechanical\.measured_energy/);
});

it("saves, updates, reads back, normalizes, and places a live block via the script kit", async () => {
  let model = twoLevels().head;
  const script1 = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      const saved = thermal.saveMeasuredSeries(ctx, {
        id: "me-kit-2026",
        expectedVersion: null,
        note: "Initial utility year",
        series: {
          meter: "Main Electric",
          fuel: "electricity",
          unit: "kWh",
          source: "elec-2026.csv",
          months: { "2026-01": 1100, "2026-02": null, "2026-07": 1800 },
        },
      });
      const listed = thermal.listMeasuredSeries(ctx);
      const cmp = thermal.compareMeasured(ctx, {
        predicted: {
          run: "test-run",
          weatherFile: "test.epw",
          weatherYear: "typical",
          fuels: [{ fuel: "electricity", unit: "kWh", months: Array.from({ length: 12 }, () => 1000) }],
        },
        recordIds: [saved.id],
        weatherNormalization: {
          baseTemp: { value: 65, unit: "degF_day" },
          source: "Test Station",
          predictedCdd: [0, 0, 0, 10, 50, 150, 300, 280, 100, 10, 0, 0],
          actualCdd: [0, 0, 0, 10, 50, 150, 360, 280, 100, 10, 0, 0],
          fuels: { electricity: { mode: "cooling", baseloadFraction: 0.4, coolingFraction: 0.6 } },
        },
      });
      const sheet = documents.sheet(ctx, { number: "M-999", name: "Measured QC" });
      documents.placeMeasuredEnergy(ctx, sheet, {
        recordId: saved.id,
        at: { x: units.mm(25), y: units.mm(25) },
      });
      ctx.report("summary", {
        saved,
        listedCount: listed.length,
        recordVersion: listed[0]?.recordVersion,
        febMissing: listed[0]?.series.months["2026-02"],
        julNorm: cmp.weatherNormalization?.months.find((m) => m.month === "2026-07")?.normalizedMeasuredKwh,
        unlinkedCount: cmp.unlinkedMeters.length,
      });
    },
  });

  const out = await withUpgradePolicy(() => true, () =>
    runScript(script1, { slice: sliceModel(model, script1.manifest.reads, [], ALL_FEATURES), values: {}, scriptHash: "kit-e2e" }),
  );
  expect(out.kind).toBe("edits");
  if (out.kind !== "edits") throw new Error("expected edits");
  const summary = out.report?.[0]?.value as Record<string, unknown>;
  expect(summary).toMatchObject({
    listedCount: 1,
    recordVersion: 1,
    febMissing: null,
    unlinkedCount: 1,
  });
  // July: 1800 * (0.4 + 0.6 * (300 / 360)) = 1800 * 0.9 = 1620
  expect(summary.julNorm).toBe(1620);

  for (const batch of out.batches) {
    const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
    if (!applied.ok) throw new Error(`Batch failed: ${applied.error.message}`);
    model = applied.model;
  }
  expect(model.elements["me-kit-2026"]?.kind).toBe("mechanical.measured_energy");
});

it("runs the updated measured-energy worked example cleanly", async () => {
  const model = twoLevels().head;
  const out = await withUpgradePolicy(() => true, () =>
    runScript(measuredEnergyExample, {
      slice: sliceModel(model, measuredEnergyExample.manifest.reads, [], ALL_FEATURES),
      values: {},
      scriptHash: "example-measured-energy",
    }),
  );
  expect(out.kind).toBe("edits");
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.steps).toBeGreaterThan(0);
  const report = out.report?.find((r) => r.label === "Measured against predicted")?.value as Record<string, unknown>;
  expect(Array.isArray(report.storedRecords)).toBe(true);
  expect((report.storedRecords as unknown[]).length).toBe(2);
  expect(Array.isArray(report.annualNormalized)).toBe(true);
});
