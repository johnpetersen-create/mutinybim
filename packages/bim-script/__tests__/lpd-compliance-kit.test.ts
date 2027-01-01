// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit exposure tests for `electrical.lpdCompliance` and
 * `electrical.lpdComplianceBlock`: option checking, measure conversion,
 * fail-closed refusals, live block placement, and reference discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  electrical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

function baseModel(): ModelState {
  return {
    modelId: "lpd-kit-test",
    revision: asRevision(1),
    elements: {
      L1: { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as never,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("electrical.lpdCompliance and electrical.lpdComplianceBlock", () => {
  it("runs Building-Area and Space-by-Space compliance with Measures and places a valid live calc block", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const ba = electrical.lpdCompliance(ctx, {
          edition: "ashrae_90_1_2022",
          method: "building_area",
          projectName: "Office HQ",
          buildingType: "office",
          area: units.of("area", 10000, "ft2"),
          connectedWatts: 5400,
        });
        if (!ba.ok) throw new Error(ba.reason);

        const sbs = electrical.lpdCompliance(ctx, {
          edition: "iecc_2021",
          method: "space_by_space",
          projectName: "Tuned Suite",
          spaces: [
            {
              id: "O-1",
              name: "Open Work Area",
              spaceType: "office_open_plan",
              area: units.of("area", 1000, "ft2"),
              connectedWatts: 680,
            },
            {
              id: "O-2",
              name: "Private Office",
              spaceType: "office_enclosed",
              area: 500,
              fixtures: [{ label: "2x2 LED", count: 12, wattsEach: 30 }],
            },
          ],
          pafCredits: [
            {
              spaceId: "O-1",
              factor: 0.15,
              controlType: "institutional_tuning",
              source: "IECC 2021 Table C405.3.2.2.1",
            },
          ],
        });
        if (!sbs.ok) throw new Error(sbs.reason);

        const sheet = documents.sheet(ctx, { number: "E-501", name: "LIGHTING LPD COMPLIANCE" });
        const blockId = electrical.lpdComplianceBlock(ctx, {
          sheet,
          at: { x: units.mm(40), y: units.mm(40) },
          edition: "iecc_2021",
          method: "space_by_space",
          projectName: "Tuned Suite",
          spaces: [
            { id: "O-1", name: "Open Work Area", spaceType: "office_open_plan", area: 1000, connectedWatts: 680 },
            { id: "O-2", name: "Private Office", spaceType: "office_enclosed", area: 500, connectedWatts: 360 },
          ],
          pafCredits: [
            { spaceId: "O-1", factor: 0.15, controlType: "institutional_tuning", source: "IECC 2021 Table C405.3.2.2.1" },
          ],
        });

        ctx.report("LPD summary", {
          baStatus: ba.run.values.find((v) => v.key === "status")?.value,
          sbsStatus: sbs.run.values.find((v) => v.key === "status")?.value,
          sbsMarginW: sbs.run.values.find((v) => v.key === "power_margin_w")?.value,
          blockId,
        });
      },
    });

    const model = baseModel();
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const output = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:lpd-kit",
    });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") throw new Error("expected edits");

    const report = output.report?.[0]?.value as { baStatus: string; sbsStatus: string; sbsMarginW: number; blockId: string };
    expect(report.baStatus).toBe("PASS");
    expect(report.sbsStatus).toBe("PASS");
    expect(report.sbsMarginW).toBeCloseTo(42, 2);

    let afterModel: ModelState | undefined;
    const check = checkScriptOutput(model, output, {
      features,
      pictures: false,
      onAfterEdits: (after) => {
        afterModel = after;
      },
    });
    expect(check.ok).toBe(true);
    if (!check.ok || check.kind !== "edits" || !afterModel) throw new Error("expected clean check");

    const blockEl = afterModel.elements[report.blockId as never];
    expect(blockEl?.kind).toBe("drawing_item");
    if (blockEl?.kind === "drawing_item" && blockEl.shape === "field_block" && blockEl.block?.calc) {
      const tpl = calcSheetTemplate(blockEl.block.calc.template);
      expect(tpl).not.toBeNull();
      const built = tpl!.build(afterModel, { options: blockEl.block.calc.options });
      expect("refused" in built).toBe(false);
      if (!("refused" in built)) {
        const evalRes = evaluateCalcSheet(afterModel, built, { tables: { table: () => null }, limits: {} });
        expect("refused" in evalRes).toBe(false);
        if (!("refused" in evalRes)) {
          expect(evalRes.values.power_margin_w).toBeCloseTo(42, 2);
        }
      }
    }
  });

  it("refuses unknown options upfront before running any calc or editing the model", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      electrical.lpdCompliance(fakeCtx, {
        edition: "ashrae_90_1_2022",
        method: "building_area",
        buildingType: "office",
        area: 1000,
        connectedWatts: 500,
        typoOption: true,
      } as never),
    ).toThrow(/typoOption/);

    expect(() =>
      electrical.lpdCompliance(fakeCtx, {
        edition: "ashrae_90_1_2022",
        method: "space_by_space",
        spaces: [{ id: "1", name: "A", spaceType: "office_enclosed", area: 500, connectedWatts: 300, extraKey: 1 } as never],
      }),
    ).toThrow(/extraKey/);

    expect(() =>
      electrical.lpdComplianceBlock(fakeCtx, {
        sheet: "E-501",
        at: { x: units.mm(10), y: units.mm(10), z: units.mm(0) } as never,
        edition: "ashrae_90_1_2022",
        method: "building_area",
        buildingType: "office",
        area: 1000,
        connectedWatts: 500,
      }),
    ).toThrow(/"z"/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("refuses invalid compliance inputs in lpdComplianceBlock without placing any block", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "E-501", name: "LIGHTING" });
        electrical.lpdComplianceBlock(ctx, {
          sheet,
          at: { x: units.mm(20), y: units.mm(20) },
          edition: "ashrae_90_1_2022",
          method: "building_area",
          buildingType: "unknown_type" as never,
          area: 1000,
          connectedWatts: 500,
        });
      },
    });
    const model = baseModel();
    await expect(
      runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:bad" }),
    ).rejects.toThrow(/Unknown building_type "unknown_type"/);
  });

  it("is discoverable via searchReference and preserves documents.underlays top-3 ranking", () => {
    const lpdHits = searchReference("ASHRAE 90.1 lighting power density LPD compliance", 5).map((h) => h.name);
    expect(lpdHits).toContain("electrical.lpdCompliance");

    const blockHits = searchReference("LPD compliance sheet block lighting power density schedule", 5).map((h) => h.name);
    expect(blockHits).toContain("electrical.lpdComplianceBlock");

    const underlayHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(underlayHits).toContain("documents.underlays");
  });
});
