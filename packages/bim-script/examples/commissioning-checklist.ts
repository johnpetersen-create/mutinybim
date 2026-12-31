// SPDX-License-Identifier: Apache-2.0
/**
 * Commissioning checklists, field test results, system summary and asset
 * register handover for fans and a pump, read live from the model.
 *
 * The script places two exhaust fans and a pump, each with design values on
 * its type. It records illustrative field commissioning results (a passing
 * airflow measurement within +/-10% tolerance on EF-1 and a failing out-of-
 * tolerance flow measurement on P-1), reads the checklist with live target,
 * deviation and tolerance comparisons, reads the commissioning summary grouped
 * by system (with unlinked units explicitly in "Unassigned"), checks the
 * rolled-up commissioning status in `schedule.assetRegister`, and places live
 * checklist and summary blocks on sheets.
 *
 * The templates and values are illustrative only. They are not any
 * commissioning guideline's form or any manufacturer's data.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- commissioning-checklist`.
 */
import { building, defineScript, documents, equipment, parts, schedule, units, type CommissioningTemplate } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

const FAN: CommissioningTemplate = {
  id: "example.fan", label: "Fan functional checklist",
  applies: { categories: ["mechanical_equipment"], families: ["Example exhaust fan"] },
  steps: [
    { key: "installed", text: "Fan installed, supports and vibration isolation in place" },
    { key: "duct", text: "Inlet and outlet duct connections complete", when: [{ connector: "duct" }] },
    { key: "rotation", text: "Rotation correct on bump start", when: [{ connector: "electrical", systemKind: "power" }] },
    { key: "voltage", text: "Supply voltage matches the motor", when: [{ connector: "electrical" }], target: { param: "voltage", unit: "V" }, tolerance: { percent: 5 } },
    { key: "airflow", text: "Airflow at design", target: { param: ["airflow", "exhaust_cfm"], unit: "cfm" }, tolerance: { percent: 10 } },
    { key: "static", text: "External static pressure at design", target: { param: "static_pressure", unit: "in_wc" } },
    { key: "proof", text: "Fan proof reported to controls", when: [{ connector: "electrical", systemKind: "electrical.controls" }] },
  ],
};

const PUMP: CommissioningTemplate = {
  id: "example.pump", label: "Pump functional checklist",
  applies: { families: ["Example circulating pump"] },
  steps: [
    { key: "installed", text: "Pump installed and aligned, isolation valves open" },
    { key: "rotation", text: "Rotation correct on bump start", when: [{ connector: "electrical" }] },
    { key: "flow", text: "Flow at design", target: { param: "pump_rated_gpm", unit: "gpm" }, tolerance: { percent: 10 } },
    { key: "head", text: "Head at design", target: { param: "pump_rated_head_ft", unit: "ft" } },
    { key: "drive", text: "Drive speed at design", when: [{ param: "drive" }], target: { param: "drive_speed_pct" } },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level", "space", "room", "part", "part_type", "run_segment", "run_fitting", "mep_system", "service_link", "sheet"] },
  parameters: {},
  notes: { publicNote: "Worked example: commissioning checklists, recorded field results with target/tolerance comparison, system summary, asset register status, and live blocks." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });

    const fan = (typeName: string, cfm: number, controls: boolean) => {
      const p = parts.part("Example exhaust fan", { category: "mechanical_equipment", type: typeName });
      p.box({ length: units.mm(600), width: units.mm(500), height: units.mm(400) });
      p.param("exhaust_cfm", { label: "Exhaust airflow", value: cfm, unit: "cfm" });
      p.param("voltage", { label: "Voltage", value: 120, unit: "v" });
      p.connector("front", { id: "inlet", label: "Inlet", domain: "duct", systemKind: "exhaust_air", shape: "round", diameter: units.mm(200) });
      p.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", role: "load" });
      if (controls) p.connector("top", { id: "proof", label: "Fan proof", domain: "electrical", systemKind: "electrical.controls", shape: "none", offset: [units.mm(100), units.mm(0)] });
      return p;
    };
    const big = fan("300 cfm with controls, illustrative", 300, true);
    // EF-1 states its static pressure; EF-2 doesn't, so its row says MISSING.
    big.param("static_pressure", { label: "External static pressure", value: 0.5, unit: "in_wc" });
    const small = fan("75 cfm, illustrative", 75, false);

    const pump = parts.part("Example circulating pump", { category: "pipe_accessory", type: "Inline, illustrative" });
    pump.box({ length: units.mm(400), width: units.mm(300), height: units.mm(300) });
    pump.param("pump_rated_gpm", { label: "Rated flow", value: 5, unit: "gpm" });
    // Stated with no unit: the checklist shows 12 but says ft is not confirmed.
    pump.param("pump_rated_head_ft", { label: "Rated head (ft)", value: 12 });
    pump.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", role: "load" });

    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.fan-300", definition: big.build() },
      { typeId: "example.fan-75", definition: small.build() },
      { typeId: "example.pump", definition: pump.build() },
    ] });
    const ef1 = equipment.place(ctx, { level, type: "example.fan-300", at: at(1000, 1000), mark: "EF-1" });
    equipment.place(ctx, { level, type: "example.fan-75", at: at(3000, 1000), mark: "EF-2" });
    const p1 = equipment.place(ctx, { level, type: "example.pump", at: at(5000, 1000), mark: "P-1" });

    // Record field results: EF-1 passes within +/-10% tolerance; P-1 fails out of tolerance.
    documents.recordCommissioningResult(ctx, {
      element: ef1.id, templateId: FAN.id, stepKey: "airflow", status: "pass",
      measured: 295, unit: "cfm", tolerance: { percent: 10 },
      recordedBy: "TAB Crew (illustrative)", recordedOn: "2026-12-28",
    });
    documents.recordCommissioningResult(ctx, {
      element: p1.id, templateId: PUMP.id, stepKey: "flow", status: "fail",
      measured: 3.5, unit: "gpm", tolerance: { percent: 10 },
      recordedBy: "Cx Agent (illustrative)", recordedOn: "2026-12-28", note: "Strainer partially clogged",
    });

    const cx = documents.commissioningChecklist(ctx, { templates: [FAN, PUMP] });
    ctx.report("Checklist", cx.rows.map((r) => ({
      unit: r.mark, step: r.step.text, target: r.target ? `${r.target.value}${r.target.unit ? " " + r.target.unit : ""}` : null,
      status: r.targetStatus, from: r.target ? `${r.target.param} (${r.target.basis})` : null,
      ...(r.result ? { result: r.result.status, measured: r.result.measured, deviation: r.result.deviation, withinTolerance: r.result.withinTolerance } : {}),
      ...(r.reason ? { reason: r.reason } : {}),
    })));
    ctx.report("Steps that dropped out", cx.skipped.map((s) => `${s.mark}: ${s.step} (${s.because})`));
    ctx.report("Counts", { ...cx.counts, ...cx.resultCounts });

    // Commissioning summary grouped by system (unlinked equipment appears in Unassigned).
    const summary = documents.commissioningSummary(ctx, { templates: [FAN, PUMP] });
    ctx.report("Summary by system", summary.systems.map((g) => ({
      system: g.systemName, units: g.equipmentCount, steps: g.totalSteps,
      passed: g.passed, failed: g.failed, outOfTolerance: g.outOfTolerance, notTested: g.notTested, completionPercent: g.completionPercent,
    })));

    // Commissioning completion status passed into the asset register.
    const assets = schedule.assetRegister(ctx, { commissioningTemplates: [FAN, PUMP] });
    ctx.report("Asset register commissioning", assets.rows.map((r) => ({
      mark: r.mark, commissioningStatus: r.commissioningStatus, ...r.commissioning,
    })));

    // Live checklist and summary blocks on sheets.
    const checklistBlock = documents.commissioningChecklistBlock({ template: FAN });
    const summaryBlock = documents.commissioningSummaryBlock({ templates: [FAN, PUMP] });
    const sheet = documents.sheet(ctx, { number: "M-712", name: "FAN COMMISSIONING CHECKLIST (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, checklistBlock.template, { x: units.mm(19), y: units.mm(30) }, { title: "FAN FUNCTIONAL CHECKLIST (LIVE)", options: checklistBlock.options, textSize: units.mm(2.0) });
    documents.placeCalcBlock(ctx, sheet, summaryBlock.template, { x: units.mm(19), y: units.mm(155) }, { title: "COMMISSIONING SUMMARY BY SYSTEM (LIVE)", options: summaryBlock.options, textSize: units.mm(2.0) });
    ctx.label("Commissioning checklists, test results, system summary and live blocks on M-712");
  },
});
