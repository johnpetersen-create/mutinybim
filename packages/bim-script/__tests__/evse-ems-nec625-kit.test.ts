// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `electrical.evseEmsNec625` and
 * `electrical.evseEmsNec625Block`, the `evse-ems-load-management` example,
 * two side-by-side live calc blocks on sheet E-710, sheet layout overlap check,
 * and `searchReference` discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { evseEmsNec625SheetSpec } from "@permitzip/bim-pack-electrical";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import evseEmsExample from "../examples/evse-ems-load-management";
import { checkScriptOutput, defineScript, documents, electrical, runScript, searchReference, sliceModel, units } from "../src";

installFirstPartyAddOns();

const EMPTY: ModelState = {
  modelId: "evse-ems-nec625-kit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([BLOCKS_CALC_FEATURE, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

describe("electrical.evseEmsNec625 and electrical.evseEmsNec625Block", () => {
  it("runs the evse-ems-load-management example and places two live blocks on E-710 with zero overlaps", async () => {
    const out = await runScript(evseEmsExample, {
      slice: sliceModel(EMPTY, evseEmsExample.manifest.reads, [], FEATURES),
      values: { sheet: "E-710" },
      scriptHash: "sha256:evse-ems-load-management",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const check = checkScriptOutput(EMPTY, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);

    const summary = (out.report ?? []).find((r) => r.label === "NEC 625 / 750 EVSE EMS summary")?.value as Record<string, unknown>;
    expect(summary).toBeDefined();
    expect(summary.reference_cases).toBe(4);
    expect(summary.ev_l2_garage).toMatchObject({ status: "PASS", managed_ocpd_a: 400, unmanaged_ocpd_a: 1000 });
    expect(summary.ev_dc_hub).toMatchObject({ status: "PASS", branch_ocpd_a: 250, managed_ocpd_a: 1000, disconnect_required: true });
    expect(summary.ev_unmanaged_deck).toMatchObject({ status: "FAIL", service_headroom_ok: false, ems_required: true, recommended_ems_setpoint_a: 182 });
    expect(summary.ev_oversubscribed_edge).toMatchObject({ status: "FAIL", j1772_min_current_ok: false });

    const steps = out.batches.flatMap((b) => b.commands);
    const blocks = steps.filter((c) => c.type === "add_field_block") as {
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }[];
    expect(blocks).toHaveLength(2);
    for (const b of blocks) {
      expect(b.block?.calc?.template).toBe("electrical.evse_ems_nec625");
      const spec = evseEmsNec625SheetSpec({ options: b.block?.calc?.options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      expect(renderCalcSheet(spec, ev).text).toContain("PASS");
    }

    // Verify zero sheet layout overlaps and zero out-of-bounds items on E-710
    const inspectScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const l2 = electrical.evseEmsNec625Block({
          mark: "EV-L2",
          service_voltage_v: 208,
          phase: 3,
          level: "level_2_ac",
          charger_count: 24,
          charger_output_amps: 48,
          ems_mode: "static_setpoint",
          ems_setpoint_amps: 320,
          min_guaranteed_amps: 16,
          feeder_length_ft: 80,
        });
        const dc = electrical.evseEmsNec625Block({
          mark: "EV-DC",
          service_voltage_v: 480,
          phase: 3,
          level: "dc_fast",
          charger_count: 4,
          charger_power_kw: 150,
          efficiency_pct: 94,
          power_factor: 0.98,
          ems_mode: "static_setpoint",
          ems_setpoint_amps: 720,
          feeder_length_ft: 120,
        });
        const sheet = documents.sheet(ctx, { number: "E-710", name: "EVSE LOAD MANAGEMENT (NEC 625 / 750)", discipline: "electrical" });
        documents.placeCalcBlock(ctx, sheet, l2.template, { x: units.mm(24), y: units.mm(22) }, { title: l2.title, options: l2.options });
        documents.placeCalcBlock(ctx, sheet, dc.template, { x: units.mm(418), y: units.mm(22) }, { title: dc.title, options: dc.options });
        const layout = documents.inspectSheetLayout(ctx, sheet);
        ctx.report("layout", { overlaps: layout.overlaps.length, outOfBounds: layout.outOfBounds.length, items: layout.items.length });
      },
    });
    const layoutOut = await runScript(inspectScript, {
      slice: sliceModel(EMPTY, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:evse-layout-check",
    });
    expect(layoutOut.kind).toBe("edits");
    if (layoutOut.kind !== "edits") return;
    expect((layoutOut.report ?? [])[0]?.value).toEqual({ overlaps: 0, outOfBounds: 0, items: 2 });
  });

  it("refuses unknown options immediately via assertKnownOptions", async () => {
    const badCheck = defineScript({
      kind: "check",
      reads: {},
      parameters: {},
      run(ctx) {
        electrical.evseEmsNec625(ctx, {
          service_voltage_v: 208,
          phase: 3,
          level: "level_2_ac",
          charger_count: 12,
          charger_output_amps: 48,
          typo_field: 1,
        } as never);
      },
    });
    await expect(
      runScript(badCheck, {
        slice: sliceModel(EMPTY, badCheck.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:evse-bad-opt",
      }),
    ).rejects.toThrow(/typo_field/);

    expect(() =>
      electrical.evseEmsNec625Block({
        service_voltage_v: 208,
        phase: 3,
        level: "level_2_ac",
        charger_count: 12,
        charger_output_amps: 48,
        extraBadOpt: true,
      } as never),
    ).toThrow(/extraBadOpt/);
  });

  it("discovers electrical.evseEmsNec625 and evse-ems-load-management via searchReference", () => {
    const hits = searchReference("NEC 625 EVSE load management EMS charger feeder");
    const names = hits.map((h) => h.name);
    expect(names.some((n) => n === "electrical.evseEmsNec625" || n === "evse-ems-load-management")).toBe(true);
  });
});
