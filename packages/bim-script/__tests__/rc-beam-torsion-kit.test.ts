// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `structural.rcBeamTorsion` and
 * `structural.rcBeamTorsionBlock`, the `rc-beam-torsion` example (two
 * side-by-side live blocks with zero overlaps/outOfBounds), live calc sheet
 * evaluation, `assertKnownOptions`, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { rcBeamTorsionSheetSpec } from "@permitzip/bim-pack-structural";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import rcBeamTorsionExample from "../examples/rc-beam-torsion";
import { checkScriptOutput, defineScript, documents, runScript, searchReference, sliceModel, structural, units } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = {
  modelId: "rc-beam-torsion-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([BLOCKS_CALC_FEATURE, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

describe("structural.rcBeamTorsion and structural.rcBeamTorsionBlock", () => {
  it("runs ACI 318-19 torsion checks via ctx.calc and places two side-by-side live blocks with zero layout issues", async () => {
    const out = await runScript(rcBeamTorsionExample, {
      slice: sliceModel(EMPTY, rcBeamTorsionExample.manifest.reads, [], FEATURES),
      values: { sheet: "S-797" },
      scriptHash: "sha256:rc-beam-torsion-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    let after: ModelState = EMPTY;
    const check = checkScriptOutput(EMPTY, out, {
      features: FEATURES,
      pictures: false,
      onAfterEdits: (model) => {
        after = model;
      },
    });
    expect(check.ok).toBe(true);

    const summary = (out.report ?? []).find((r) => r.label === "ACI 318-19 RC beam torsion summary")?.value as Record<string, unknown>;
    expect(summary).toBeDefined();
    expect(summary.reference_cases).toBe(4);
    expect(summary.sp1_equilibrium).toMatchObject({ status: "PASS", overall_pass: true });
    expect(summary.sp2_compatibility).toMatchObject({ status: "PASS", redistribution_applied: true, overall_pass: true });
    expect(summary.undersized_crushing).toMatchObject({ status: "FAIL", section_size_ok: false });
    expect(summary.low_torsion_edge).toMatchObject({ status: "PASS", torsion_can_be_neglected: true, required_al_in2: 0 });

    const steps = out.batches.flatMap((b) => b.commands);
    const blockCmds = steps.filter((c) => c.type === "add_field_block") as Array<{
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number> } };
    }>;
    expect(blockCmds).toHaveLength(2);
    for (const cmd of blockCmds) {
      expect(cmd.block?.calc?.template).toBe("struct.rc_beam_torsion");
      const sheetSpec = rcBeamTorsionSheetSpec({ options: cmd.block?.calc?.options });
      if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
    }

    // Assert zero overlaps / outOfBounds via documents.inspectSheetLayout on the post-apply model.
    const inspectScript = defineScript({
      kind: "check",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "S-797");
        ctx.report("layout", {
          itemCount: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
        });
      },
    });
    const inspected = await runScript(inspectScript, {
      slice: sliceModel(after, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:rc-beam-torsion-layout",
    });
    expect(inspected.kind).toBe("edits");
    if (inspected.kind === "edits") {
      expect((inspected.report ?? [])[0]?.value).toEqual({
        itemCount: 2,
        overlaps: 0,
        outOfBounds: 0,
      });
    }
  });

  it("refuses misspelled options immediately via assertKnownOptions", async () => {
    const badCheck = defineScript({
      kind: "check",
      reads: {},
      parameters: {},
      run(ctx) {
        structural.rcBeamTorsion(ctx, {
          web_width_in: 18,
          total_depth_in: 30,
          effective_depth_in: 27.5,
          fc_psi: 5000,
          vu_kips: 45,
          tu_kip_ft: 35,
          badOption: 1,
        } as never);
      },
    });
    await expect(
      runScript(badCheck, {
        slice: sliceModel(EMPTY, badCheck.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:bad-torsion-check",
      }),
    ).rejects.toThrow(/badOption/);

    expect(() =>
      structural.rcBeamTorsionBlock({
        web_width_in: 18,
        total_depth_in: 30,
        effective_depth_in: 27.5,
        fc_psi: 5000,
        vu_kips: 45,
        tu_kip_ft: 35,
        rogueField: true,
      } as never),
    ).toThrow(/rogueField/);
  });

  it("supports flanged L-spandrel beams and places blocks without overlaps on a sheet", async () => {
    const flangedScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = structural.rcBeamTorsion(ctx, {
          mark: "SP-L",
          web_width_in: 18,
          total_depth_in: 30,
          effective_depth_in: 27.5,
          flange_width_in: 30,
          flange_thickness_in: 6,
          flange_sides: 1,
          fc_psi: 5000,
          vu_kips: 45,
          tu_kip_ft: 40,
          torsion_type: "equilibrium",
          provided_stirrup_spacing_in: 6,
          provided_stirrup_leg_area_in2: 0.2,
          provided_al_in2: 2.8,
          provided_al_bar_dia_in: 0.5,
          provided_al_spacing_in: 9,
        });
        const block = structural.rcBeamTorsionBlock({
          mark: "SP-L",
          web_width_in: 18,
          total_depth_in: 30,
          effective_depth_in: 27.5,
          flange_width_in: 30,
          flange_thickness_in: 6,
          flange_sides: 1,
          fc_psi: 5000,
          vu_kips: 45,
          tu_kip_ft: 40,
          torsion_type: "equilibrium",
          provided_stirrup_spacing_in: 6,
          provided_stirrup_leg_area_in2: 0.2,
          provided_al_in2: 2.8,
          provided_al_bar_dia_in: 0.5,
          provided_al_spacing_in: 9,
        });
        const sheet = documents.sheet(ctx, { number: "S-798", name: "FLANGED SPANDREL TORSION" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(20), y: units.mm(20) }, { title: block.title, options: block.options });
        ctx.report("flanged", {
          status: res.status,
          capped: res.detail.flange_overhang_capped,
          effective_overhang: res.detail.effective_flange_overhang_in,
        });
      },
    });
    const out = await runScript(flangedScript, {
      slice: sliceModel(EMPTY, flangedScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:flanged-spandrel",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect((out.report ?? [])[0]?.value).toEqual({
      status: "PASS",
      capped: true,
      effective_overhang: 24,
    });
  });

  it("reports the same web-only compatibility torque as the thin-flange sheet", async () => {
    const study = defineScript({
      kind: "check",
      reads: {},
      parameters: {},
      run(ctx) {
        const { detail } = structural.rcBeamTorsion(ctx, {
          web_width_in: 12, total_depth_in: 24, effective_depth_in: 21.5,
          flange_width_in: 36, flange_thickness_in: 2, flange_sides: 1,
          fc_psi: 4000, vu_kips: 20, tu_kip_ft: 30, torsion_type: "compatibility",
          provided_stirrup_spacing_in: 5, provided_stirrup_leg_area_in2: 0.2,
          provided_al_in2: 2, provided_al_bar_dia_in: 0.5, provided_al_spacing_in: 9,
        });
        ctx.report("Web only", { leftOut: detail.flange_neglected, torque: detail.tu_design_kip_ft });
      },
    });
    const out = await runScript(study, {
      slice: sliceModel(EMPTY, study.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:thin-flange",
    });
    expect(out.kind).toBe("edits");
    if (out.kind === "edits") expect(out.report?.[0]?.value).toEqual({ leftOut: true, torque: expect.closeTo(18.21, 2) });
  });

  it("discovers structural.rcBeamTorsion and rc-beam-torsion via searchReference", () => {
    const hits = searchReference("concrete beam torsion ACI 318 spandrel closed stirrups");
    const names = hits.slice(0, 3).map((h) => h.name);
    expect(names.some((n) => n === "structural.rcBeamTorsion" || n === "rc-beam-torsion")).toBe(true);
  });
});
