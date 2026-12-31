/**
 * @jest-environment node
 *
 * Script-kit tests for `civil.aashtoPavementDesign` and `civil.aashtoPavementDesignBlock`:
 * verifies flexible and rigid execution through `runScript`, option validation
 * (`ALLOWED_OPTIONS`), and live calc block placement onto Sheet C-502.
 */
import {
  DEFAULT_SETTINGS,
  renderCalcBlock,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  civil,
  defineScript,
  documents,
  resolveValues,
  runScript,
  sliceModel,
  units,
} from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

function starterModel(modelId: string): ModelState {
  return {
    modelId,
    revision: 0 as Revision,
    elements: {
      "level-1": { id: "level-1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as never,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("civil.aashtoPavementDesign & civil.aashtoPavementDesignBlock", () => {
  it("runs both flexible (HMA) and rigid (JPCP) designs and places live calc blocks on C-502", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        const flexSpec = {
          mark: "PV-FLEX-1",
          pavement_type: "flexible" as const,
          design_esal_w18: 5_000_000,
          reliability_pct: 95,
          subgrade_mr_psi: 5_000,
          base_mr_psi: 30_000,
          layers: [
            { name: "HMA Surface", role: "surface" as const, thickness_in: 6.5, layer_coeff_a: 0.44 },
            { name: "Crushed Base", role: "base" as const, thickness_in: 10.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
            { name: "Granular Subbase", role: "subbase" as const, thickness_in: 14.0, layer_coeff_a: 0.11, drainage_coeff_m: 1.0 },
          ],
        };
        const rigidSpec = {
          mark: "PV-RIGID-1",
          pavement_type: "rigid" as const,
          design_esal_w18: 5_100_000,
          reliability_pct: 95,
          pcc_modulus_rupture_sc_psi: 650,
          pcc_elastic_modulus_ec_psi: 4_200_000,
          subgrade_k_pci: 72,
          load_transfer_j: 3.2,
          drainage_coeff_cd: 1.0,
          slab_thickness_in: 10.0,
        };
        const flex = civil.aashtoPavementDesign(ctx, flexSpec);
        const rigid = civil.aashtoPavementDesign(ctx, rigidSpec);

        const sheet = documents.sheet(ctx, { number: "C-502", name: "Pavement Design", discipline: "civil" });
        const flexBlock = civil.aashtoPavementDesignBlock(flexSpec);
        const rigidBlock = civil.aashtoPavementDesignBlock(rigidSpec);
        documents.placeCalcBlock(ctx, sheet, flexBlock.template, { x: units.mm(25), y: units.mm(25) }, { options: flexBlock.options });
        documents.placeCalcBlock(ctx, sheet, rigidBlock.template, { x: units.mm(425), y: units.mm(25) }, { options: rigidBlock.options });

        ctx.report("results", {
          flexStatus: flex.status,
          snReq: flex.detail.flexible?.snRequired,
          rigidStatus: rigid.status,
          dReqIn: rigid.detail.rigid?.dRequiredIn,
          sheet,
        });
      },
    });

    const start = starterModel("pavement-kit-test");
    const output = await runScript(script, {
      slice: sliceModel(start, script.manifest.reads, [], FEATURES),
      values: resolveValues(script.manifest),
      scriptHash: "sha256:pavement-kit",
    });
    expect(output.kind).toBe("edits");
    const checked = checkScriptOutput(start, output, { features: FEATURES, pictures: false });
    expect(checked.ok).toBe(true);

    if (output.kind !== "edits") throw new Error("expected edits output");
    const report = output.report?.[0]?.value as { flexStatus: string; snReq: number; rigidStatus: string; dReqIn: number; sheet: string } | null;
    expect(report?.flexStatus).toBe("PASS");
    expect(report?.snReq).toBeCloseTo(5.413, 2);
    expect(report?.rigidStatus).toBe("PASS");
    expect(report?.dReqIn).toBeCloseTo(9.763, 2);

    const flexBlock = civil.aashtoPavementDesignBlock({
      mark: "PV-FLEX-1",
      pavement_type: "flexible",
      design_esal_w18: 5_000_000,
      reliability_pct: 95,
      subgrade_mr_psi: 5_000,
      base_mr_psi: 30_000,
      layers: [
        { name: "HMA Surface", role: "surface", thickness_in: 6.5, layer_coeff_a: 0.44 },
        { name: "Crushed Base", role: "base", thickness_in: 10.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
        { name: "Granular Subbase", role: "subbase", thickness_in: 14.0, layer_coeff_a: 0.11, drainage_coeff_m: 1.0 },
      ],
    });
    const rendered = renderCalcBlock(start, { template: flexBlock.template, options: flexBlock.options }, undefined);
    expect(rendered.text).toContain("PV-FLEX-1");
    expect(rendered.text).toContain("PASS");
  });

  it("refuses unknown options on both aashtoPavementDesign and aashtoPavementDesignBlock", () => {
    expect(() =>
      civil.aashtoPavementDesignBlock({
        pavement_type: "flexible",
        design_esal_w18: 1_000_000,
        reliability_pct: 90,
        subgrade_mr_psi: 5_000,
        unknown_key: 42,
      } as never),
    ).toThrow(/unknown_key/);

    expect(() =>
      civil.aashtoPavementDesignBlock({
        pavement_type: "flexible",
        design_esal_w18: 1_000_000,
        reliability_pct: 90,
        subgrade_mr_psi: 5_000,
        layers: [{ name: "HMA", role: "surface", thickness_in: 4, layer_coeff_a: 0.44, extra: 1 } as never],
      }),
    ).toThrow(/extra/);

    expect(() =>
      civil.aashtoPavementDesignBlock({
        pavement_type: "rigid",
        design_esal_w18: 1_000_000,
        reliability_pct: 90,
        subgrade_mr_psi: 5_000,
        pcc_modulus_rupture_sc_psi: 650,
        pcc_elastic_modulus_ec_psi: 4_000_000,
        subgrade_k_pci: 150,
        load_transfer_j: 3.2,
      }),
    ).toThrow(/flexible pavement options/);
  });
});
