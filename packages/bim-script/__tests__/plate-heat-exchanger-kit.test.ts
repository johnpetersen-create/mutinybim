// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `mechanical.plateHeatExchanger`,
 * `mechanical.plateHeatExchangerBlock`, option validation, discovery, and
 * live sheet block placement on sheet M-505.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  mechanical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "plate-hx-kit-test",
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("mechanical.plateHeatExchanger & mechanical.plateHeatExchangerBlock script kit", () => {
  it("runs waterside economizer and glycol isolation HX through runScript with Measure inputs and places live blocks on M-505", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"], calc: ["mech.plate_heat_exchanger"] },
      parameters: {},
      run(ctx) {
        const hx1 = mechanical.plateHeatExchanger(ctx, {
          application: "waterside_economizer",
          mark: "HX-1",
          dutyTons: 500,
          hotFluid: "water",
          hotEnteringTemp: units.of("temperature", 56, "degF"),
          hotLeavingTemp: units.of("temperature", 44, "degF"),
          coldFluid: "water",
          coldEnteringTemp: units.of("temperature", 42, "degF"),
          coldLeavingTemp: units.of("temperature", 54, "degF"),
          hotFoulingRf: 0.0001,
          coldFoulingRf: 0.00025,
          surfaceMarginPct: 10,
        });
        const hx2 = mechanical.plateHeatExchanger(ctx, {
          application: "hydronic_isolation",
          mark: "HX-2",
          dutyMbh: 1200,
          hotFluid: "water",
          hotEnteringTemp: units.of("temperature", 180, "degF"),
          hotLeavingTemp: units.of("temperature", 150, "degF"),
          coldFluid: "propylene_glycol",
          coldGlycolPct: 30,
          coldEnteringTemp: units.of("temperature", 110, "degF"),
          coldLeavingTemp: units.of("temperature", 135, "degF"),
          effectiveAreaPerPlateSf: 4.0,
        });
        if (!hx1.ok || !hx2.ok) throw new Error("calc failed");

        const sheet = documents.sheet(ctx, {
          number: "M-505",
          name: "PLATE HEAT EXCHANGER SIZING (AHRI 400)",
          discipline: "mechanical",
        });
        const b1 = mechanical.plateHeatExchangerBlock({
          application: "waterside_economizer",
          mark: "HX-1",
          dutyTons: 500,
          hotEnteringTemp: units.of("temperature", 56, "degF"),
          hotLeavingTemp: units.of("temperature", 44, "degF"),
          coldEnteringTemp: units.of("temperature", 42, "degF"),
          coldLeavingTemp: units.of("temperature", 54, "degF"),
        });
        const b2 = mechanical.plateHeatExchangerBlock({
          application: "hydronic_isolation",
          mark: "HX-2",
          dutyMbh: 1200,
          hotEnteringTemp: 180,
          hotLeavingTemp: 150,
          coldFluid: "propylene_glycol",
          coldGlycolPct: 30,
          coldEnteringTemp: 110,
          coldLeavingTemp: 135,
          effectiveAreaPerPlateSf: 4.0,
        });
        documents.placeCalcBlock(ctx, sheet, b1.template, { x: units.mm(25), y: units.mm(25) }, { options: b1.options });
        documents.placeCalcBlock(ctx, sheet, b2.template, { x: units.mm(445), y: units.mm(25) }, { options: b2.options });
        const layout = documents.inspectSheetLayout(ctx, sheet);

        ctx.report("result", {
          hx1Pass: hx1.run.values.find((v) => v.key === "overall_pass")?.value,
          hx1Lmtd: hx1.run.values.find((v) => v.key === "lmtd_f")?.value,
          hx1Plates: hx1.run.values.find((v) => v.key === "total_plate_count")?.value,
          hx2Pass: hx2.run.values.find((v) => v.key === "overall_pass")?.value,
          hx2ColdCp: hx2.run.values.find((v) => v.key === "cold_specific_heat")?.value,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          itemCount: layout.items.length,
        });
      },
    });

    const slice = sliceModel(EMPTY_MODEL, script.manifest.reads, [], serverProtocol().features);
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:plate-hx-kit" });
    const report = out.report?.find((r) => r.label === "result")?.value as {
      hx1Pass: boolean;
      hx1Lmtd: number;
      hx1Plates: number;
      hx2Pass: boolean;
      hx2ColdCp: number;
      overlaps: number;
      outOfBounds: number;
      itemCount: number;
    };

    expect(report.hx1Pass).toBe(true);
    expect(report.hx1Lmtd).toBeCloseTo(2.0, 2);
    expect(report.hx1Plates).toBe(745);
    expect(report.hx2Pass).toBe(true);
    expect(report.hx2ColdCp).toBeLessThan(0.95);
    expect(report.overlaps).toBe(0);
    expect(report.outOfBounds).toBe(0);
    expect(report.itemCount).toBe(2);
  });

  it("refuses unknown options up front via assertKnownOptions and catches Second-Law crossover in block helper", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() =>
      mechanical.plateHeatExchanger(fakeCtx, {
        hotEnteringTemp: 56,
        coldEnteringTemp: 42,
        dutyTons: 100,
        // @ts-expect-error unknown option check
        unknownField: 123,
      }),
    ).toThrow(/unknownField/i);

    expect(() =>
      mechanical.plateHeatExchangerBlock({
        hotEnteringTemp: 56,
        coldEnteringTemp: 42,
        dutyTons: 100,
        // @ts-expect-error unknown option check
        bogusOption: true,
      }),
    ).toThrow(/bogusOption/i);

    expect(() =>
      mechanical.plateHeatExchangerBlock({
        hotEnteringTemp: 56,
        hotLeavingTemp: 40,
        coldEnteringTemp: 42,
        coldLeavingTemp: 54,
        dutyTons: 100,
      }),
    ).toThrow(/Second-Law/i);
  });

  it("discovers mechanical.plateHeatExchanger #1 for AHRI 400 and waterside economizer queries", () => {
    expect(searchReference("plate and frame heat exchanger AHRI 400", 3)[0]?.name).toBe("mechanical.plateHeatExchanger");
    expect(searchReference("waterside economizer heat exchanger approach temperature LMTD", 3)[0]?.name).toBe(
      "mechanical.plateHeatExchanger",
    );
    expect(searchReference("glycol heat exchanger sizing plate count", 3)[0]?.name).toBe("mechanical.plateHeatExchanger");
    expect(searchReference("place plate heat exchanger calc block on sheet", 3).map((h) => h.name)).toContain(
      "mechanical.plateHeatExchangerBlock",
    );
  });
});
