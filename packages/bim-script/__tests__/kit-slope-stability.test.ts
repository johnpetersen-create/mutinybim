/**
 * @jest-environment node
 *
 * Script kit helpers (`civil.slopeStability`, `civil.slopeStabilityBlock`),
 * strict option guards, pack-import isolation, reference discovery, and
 * runnable example `slope-stability` on sheet `C-506`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import example from "../examples/slope-stability";
import { civil, runScript, searchReference, sliceModel, type ScriptContext } from "../src";

installFirstPartyAddOns();

const emptyModel: ModelState = {
  modelId: "slope-stability-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("civil.slopeStability and civil.slopeStabilityBlock kit helpers", () => {
  it("refuses unknown top-level and nested slip_circle options before running any calc", () => {
    const fakeCtx = {
      calc: jest.fn(),
      edit: jest.fn(),
      id: () => "x",
      report: jest.fn(),
    } as unknown as ScriptContext;

    expect(() =>
      civil.slopeStability(fakeCtx, {
        mode: "circular_bishop",
        slope_height_ft: 25,
        horizontal_to_vertical: 2,
        c_psf: 250,
        phi_deg: 28,
        gamma_pcf: 120,
        bogusKey: 1,
      } as never),
    ).toThrow(/bogusKey/);

    expect(() =>
      civil.slopeStability(fakeCtx, {
        mode: "circular_bishop",
        slope_height_ft: 25,
        horizontal_to_vertical: 2,
        c_psf: 250,
        phi_deg: 28,
        gamma_pcf: 120,
        slip_circle: { center_x_ft: 10, center_y_ft: 50, radius_ft: 51, extra: 2 } as never,
      }),
    ).toThrow(/extra/);

    expect(() =>
      civil.slopeStabilityBlock({
        mode: "circular_bishop",
        slope_height_ft: 25,
        horizontal_to_vertical: 2,
        c_psf: 250,
        phi_deg: 28,
        gamma_pcf: 120,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(fakeCtx.calc).not.toHaveBeenCalled();
  });

  it("has zero @permitzip/bim-pack-civil imports in kit-slope-stability.ts", () => {
    const src = readFileSync(path.join(__dirname, "../src/kit-slope-stability.ts"), "utf8");
    expect(src).not.toContain("@permitzip/bim-pack-civil");
  });

  it("builds flat live calc sheet block options that evaluate through CALC_SHEET_POINT", () => {
    const block = civil.slopeStabilityBlock({
      mode: "circular_bishop",
      slope_height_ft: 20,
      horizontal_to_vertical: 2.5,
      c_psf: 250,
      phi_deg: 30,
      gamma_pcf: 120,
      kh: 0.15,
      mark: "Berm 2.5H:1V",
    });
    expect(block.template).toBe("civil.slope_stability");
    expect(block.title).toContain("BERM 2.5H:1V");
    const row = calcSheetTemplate(block.template);
    expect(row).toBeDefined();
    const spec = row!.build(emptyModel, { options: block.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet(emptyModel, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values.seismic_ratio).toBeGreaterThan(1);
    expect(renderCalcSheet(spec, evaluated).text).toContain("BERM 2.5H:1V");
  });

  it("discovers civil.slopeStability and civil.slopeStabilityBlock via natural geotechnical queries", () => {
    for (const query of [
      "geotechnical slope stability",
      "simplified bishop circular slip",
      "ordinary method of slices fellenius",
      "infinite slope factor of safety",
      "pseudostatic seismic slope stability",
    ]) {
      expect(searchReference(query, 5).map((h) => h.name)).toContain("civil.slopeStability");
    }
    expect(searchReference("place slope stability calculation block on sheet", 5).map((h) => h.name)).toContain(
      "civil.slopeStabilityBlock",
    );
  });

  it("runs the slope-stability example cleanly and places live calc blocks on sheet C-506", async () => {
    const res = await runScript(example, {
      slice: { ...sliceModel(emptyModel, example.manifest.reads), features: [BLOCKS_CALC_FEATURE] },
      values: { sheet: "C-506" },
      scriptHash: "sha256:slope-stability-example",
    });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("expected edits result");

    const commands = res.batches.flatMap((b) => b.commands);
    const nextModel = withUpgradePolicy(() => true, () =>
      commands.reduce((m, cmd) => {
        const applied = executeCommand(m, cmd);
        if (!applied.ok) throw new Error(applied.error.message);
        return { ...applied.model, revision: asRevision(m.revision + 1) };
      }, emptyModel),
    );

    const sheet = Object.values(nextModel.elements).find((el) => el.kind === "sheet" && el.number === "C-506");
    expect(sheet).toBeDefined();
    const blockCommands = commands.filter((c) => c.type === "add_field_block");
    expect(blockCommands).toHaveLength(2);
    const sheetItems = Object.values(nextModel.elements).filter(
      (el) => el.kind === "drawing_item" && el.ownerId === sheet!.id,
    );
    expect(sheetItems).toHaveLength(2);

    const report = res.report ?? [];
    expect(report).toHaveLength(3);
    expect(report[0]?.value).toMatchObject({ status: "pass" });
    expect(report[1]?.value).toMatchObject({ status: "pass" });
    expect(report[2]?.value).toMatchObject({ status: "fail" });
  });
});
