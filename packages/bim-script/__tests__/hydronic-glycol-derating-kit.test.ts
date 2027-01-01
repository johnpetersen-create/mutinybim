// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `mechanical.hydronicGlycolDerating`,
 * `mechanical.hydronicGlycolBlock`, and the runnable example
 * `hydronic-glycol-derating` on sheet M-508.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  mechanical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptDefinition,
  type ScriptOutput,
} from "../src";
import hydronicGlycolExample from "../examples/hydronic-glycol-derating";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return {
    modelId: "glycol-kit-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function applyOutput(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return model;
  let current = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const res = executeCommand(current, cmd);
          if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
          current = res.model;
        }
      }
    },
  );
  return current;
}

async function exec(model: ModelState, script: ScriptDefinition, values: Record<string, string | number | boolean> = {}) {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await runScript(script, { slice, values, scriptHash: "sha256:glycol-kit-test" });
  return { output, model: applyOutput(model, output) };
}

describe("mechanical.hydronicGlycolDerating & mechanical.hydronicGlycolBlock", () => {
  it("refuses unknown options as its first line before running the calc", () => {
    const fakeCtx = { calc: jest.fn(), edit: jest.fn(), id: () => "x", report: jest.fn() } as unknown as Parameters<typeof mechanical.hydronicGlycolDerating>[0];
    expect(() =>
      mechanical.hydronicGlycolDerating(fakeCtx, {
        glycol_type: "propylene",
        concentration_pct: 30,
        mean_fluid_temp_f: 45,
        load_mbh: 1200,
        delta_t_f: 12,
        conc_pct: 30,
      } as never),
    ).toThrow(/Unknown mechanical\.hydronicGlycolDerating option "conc_pct"/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.hydronicGlycolBlock({
        glycol_type: "propylene",
        concentration_pct: 30,
        mean_fluid_temp_f: 45,
        load_mbh: 1200,
        delta_t_f: 12,
        bogus_flag: true,
      } as never),
    ).toThrow(/Unknown mechanical\.hydronicGlycolBlock option "bogus_flag"/);
  });

  it("evaluates glycol properties and places a clean live sheet block on M-508 with zero overlaps", async () => {
    const { output, model } = await exec(emptyModel(), hydronicGlycolExample, { sheet: "M-508" });
    expect(output.kind).toBe("edits");
    const chwReport = output.report?.find((r) => r.label.includes("CHW-1"))?.value as Record<string, unknown>;
    expect(chwReport).toMatchObject({
      status: "PASS",
      freezePointF: 8,
      burstPointF: -15,
      gpmWater: 200,
    });
    expect(Number(chwReport.gpmGlycol)).toBeGreaterThan(210);
    expect(Number(chwReport.coilCapacityFactor)).toBeGreaterThan(0.84);
    expect(Number(chwReport.coilCapacityFactor)).toBeLessThan(0.9);
    expect(Number(chwReport.bhpIncreasePct)).toBeGreaterThan(40);

    const snowReport = output.report?.find((r) => r.label.includes("SM-1"))?.value as Record<string, unknown>;
    expect(snowReport).toMatchObject({ status: "PASS", coldStartMuCp: 22.5 });
    expect(Number(snowReport.coldStartBhpRatio)).toBeGreaterThan(2.2);

    // Inspect sheet M-508 layout in a second read-only script: 0 overlaps, 0 out-of-bounds
    const inspect = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "M-508");
        ctx.report("layout", {
          itemCount: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
        });
      },
    });
    const inspected = await exec(model, inspect);
    expect(inspected.output.report?.find((r) => r.label === "layout")?.value).toEqual({
      itemCount: 1,
      overlaps: 0,
      outOfBounds: 0,
    });
  });

  it("places a live block via hydronicGlycolBlock directly and surfaces FAIL for under-protected 20% PG", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.hydronic_glycol_derating"] },
      parameters: {},
      run(ctx) {
        const spec = {
          mark: "CW-OUT-1",
          glycol_type: "propylene" as const,
          concentration_pct: 20,
          mean_fluid_temp_f: 35,
          load_mbh: 500,
          delta_t_f: 10,
          min_ambient_f: 5,
          application: "condenser_water" as const,
        };
        const res = mechanical.hydronicGlycolDerating(ctx, spec);
        const block = mechanical.hydronicGlycolBlock(spec);
        const sh = documents.sheet(ctx, { number: "M-508", name: "GLYCOL CHECK" });
        documents.placeCalcBlock(ctx, sh, block.template, { x: units.mm(25), y: units.mm(20) }, { options: block.options });
        ctx.report("check", {
          status: res.status,
          freezeStatus: res.detail.freezeCheckStatus,
          lowInhibitor: res.detail.lowInhibitorWarning,
          template: block.template,
        });
      },
    });
    const { output } = await exec(emptyModel(), script);
    expect(output.report?.find((r) => r.label === "check")?.value).toEqual({
      status: "FAIL",
      freezeStatus: "fail",
      lowInhibitor: true,
      template: "mech.hydronic_glycol_derating",
    });
  });

  it("is discoverable via searchReference without hurting plumbing.gasPressurePair discovery", () => {
    const glycolHits = searchReference("hydronic glycol coil derating", 5).map((h) => h.name);
    expect(glycolHits).toContain("mechanical.hydronicGlycolDerating");

    const freezeHits = searchReference("propylene glycol freeze burst protection", 5).map((h) => h.name);
    expect(freezeHits).toContain("mechanical.hydronicGlycolDerating");

    const gasHits = searchReference("pressure drop", 3).map((h) => h.name);
    expect(gasHits).toContain("plumbing.gasPressurePair");
  });
});
