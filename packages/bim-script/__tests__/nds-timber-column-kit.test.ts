/**
 * @jest-environment node
 *
 * Script-kit tests for `structural.ndsTimberColumnCheck` and
 * `structural.ndsTimberColumnBlock` plus the `nds-timber-column` example,
 * live calc sheet block evaluation, and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { ndsTimberColumnSheetSpec } from "@permitzip/bim-pack-structural";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import ndsTimberColumnExample from "../examples/nds-timber-column";
import { checkScriptOutput, defineScript, documents, runScript, searchReference, sliceModel, structural, units } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = {
  modelId: "nds-timber-column-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([BLOCKS_CALC_FEATURE, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

describe("structural.ndsTimberColumnCheck and structural.ndsTimberColumnBlock", () => {
  it("runs NDS-2024 timber column checks via ctx.calc and places a valid live calc block on a sheet", async () => {
    const out = await runScript(ndsTimberColumnExample, {
      slice: sliceModel(EMPTY, ndsTimberColumnExample.manifest.reads, [], FEATURES),
      values: { sheet: "S-795" },
      scriptHash: "sha256:nds-timber-column-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const check = checkScriptOutput(EMPTY, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);

    const summary = (out.report ?? []).find((r) => r.label === "NDS-2024 timber column summary")?.value as Record<string, unknown>;
    expect(summary).toBeDefined();
    expect(summary.reference_cases).toBe(5);
    expect(summary.sawn_post_6x6).toMatchObject({ status: "PASS" });
    expect(summary.glulam_beam_column).toMatchObject({ status: "PASS" });
    expect(summary.lrfd_wet_biaxial).toMatchObject({ status: "FAIL", failed_checks: ["combined_interaction_3_9_3"] });
    expect(summary.slenderness_edge).toMatchObject({ status: "FAIL", failed_checks: ["slenderness_limit"] });

    const steps = out.batches.flatMap((b) => b.commands);
    const addBlock = steps.find((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    };
    expect(addBlock?.block?.calc?.template).toBe("struct.nds_timber_column");

    const sheetSpec = ndsTimberColumnSheetSpec({ options: addBlock.block?.calc?.options });
    if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.area).toBeCloseTo(81, 3);
    expect(ev.values.p_cap).toBeCloseTo(173.22, 1);
    expect(renderCalcSheet(sheetSpec, ev).text).toContain("PASS");
  });

  it("refuses misspelled options immediately via assertKnownOptions", async () => {
    const badCheck = defineScript({
      kind: "check",
      reads: {},
      parameters: {},
      run(ctx) {
        structural.ndsTimberColumnCheck(ctx, {
          preset: "df_larch_no1",
          b_in: 3.5,
          d_in: 5.5,
          lx_ft: 10,
          P_kips: 20,
          badField: 1,
        } as never);
      },
    });
    await expect(
      runScript(badCheck, {
        slice: sliceModel(EMPTY, badCheck.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:bad-check",
      }),
    ).rejects.toThrow(/badField/);

    expect(() =>
      structural.ndsTimberColumnBlock({
        preset: "df_larch_no1",
        b_in: 3.5,
        d_in: 5.5,
        lx_ft: 10,
        P_kips: 20,
        unknownKey: true,
      } as never),
    ).toThrow(/unknownKey/);
  });

  it("supports custom values and block placement with explicit title", async () => {
    const customScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = structural.ndsTimberColumnCheck(ctx, {
          mark: "PSL-1",
          design_basis: "LRFD",
          member_type: "scl",
          Fc_psi: 2500,
          Fb_psi: 2900,
          E_min_psi: 1_015_000,
          b_in: 5.25,
          d_in: 7.0,
          lx_ft: 12,
          ly_ft: 12,
          P_kips: 40,
          Mx_kip_ft: 4,
          lambda: 0.8,
        });
        const block = structural.ndsTimberColumnBlock({
          mark: "PSL-1",
          title: "CUSTOM PSL COLUMN",
          design_basis: "LRFD",
          member_type: "scl",
          Fc_psi: 2500,
          Fb_psi: 2900,
          E_min_psi: 1_015_000,
          b_in: 5.25,
          d_in: 7.0,
          lx_ft: 12,
          ly_ft: 12,
          P_kips: 40,
          Mx_kip_ft: 4,
          lambda: 0.8,
        });
        const sheet = documents.sheet(ctx, { number: "S-796", name: "PSL COLUMN" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, { title: block.title, options: block.options });
        ctx.report("psl", { status: res.status, title: block.title });
      },
    });
    const out = await runScript(customScript, {
      slice: sliceModel(EMPTY, customScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:custom-psl",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect((out.report ?? [])[0]?.value).toEqual({ status: "PASS", title: "CUSTOM PSL COLUMN" });
  });

  it("discovers structural.ndsTimberColumnCheck and nds-timber-column via searchReference", () => {
    const hits = searchReference("NDS timber column buckling CP combined bending");
    const names = hits.map((h) => h.name);
    expect(names.some((n) => n === "structural.ndsTimberColumnCheck" || n === "nds-timber-column")).toBe(true);
  });
});
