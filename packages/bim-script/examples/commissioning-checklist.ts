// SPDX-License-Identifier: Apache-2.0
/**
 * Commissioning checklists for a fan and a pump, read from the model.
 *
 * The script places two exhaust fans and a pump, each with design values on
 * its type. It then reads a checklist from two supplied templates: one for
 * fans, one for pumps. A template names the equipment it is for and its
 * steps. A step drops out by what the unit has: EF-2 has no controls
 * connector, so its fan proof step drops out, and the pump has no drive
 * stated, so its drive speed step drops out. Each dropped step is listed with
 * the reason.
 *
 * A step can name the design value it checks against. The row shows that
 * target read from the model: the unit's own value, else its type's, and
 * where it came from. EF-2's static pressure isn't in the model, so its row
 * says MISSING instead of guessing. The pump head is stated with no unit, so
 * the row shows the value but says the unit is not confirmed.
 *
 * Last, it places the fan checklist on a new sheet as a live block: the block
 * stores the template and reads the model each time the sheet draws.
 *
 * The templates and values are illustrative only. They are not any
 * commissioning guideline's form or any manufacturer's data.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- commissioning-checklist`.
 */
import { building, defineScript, documents, equipment, parts, units, type CommissioningTemplate } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

const FAN: CommissioningTemplate = {
  id: "example.fan", label: "Fan functional checklist",
  applies: { categories: ["mechanical_equipment"], families: ["Example exhaust fan"] },
  steps: [
    { key: "installed", text: "Fan installed, supports and vibration isolation in place" },
    { key: "duct", text: "Inlet and outlet duct connections complete", when: [{ connector: "duct" }] },
    { key: "rotation", text: "Rotation correct on bump start", when: [{ connector: "electrical", systemKind: "power" }] },
    { key: "voltage", text: "Supply voltage matches the motor", when: [{ connector: "electrical" }], target: { param: "voltage", unit: "V" } },
    { key: "airflow", text: "Airflow at design", target: { param: ["airflow", "exhaust_cfm"], unit: "cfm" } },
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
    { key: "flow", text: "Flow at design", target: { param: "pump_rated_gpm", unit: "gpm" } },
    { key: "head", text: "Head at design", target: { param: "pump_rated_head_ft", unit: "ft" } },
    { key: "drive", text: "Drive speed at design", when: [{ param: "drive" }], target: { param: "drive_speed_pct" } },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level", "part", "part_type", "sheet"] },
  parameters: {},
  notes: { publicNote: "Worked example: commissioning checklists for a fan and a pump, with design targets read from the model, and a live checklist block." },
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
    equipment.place(ctx, { level, type: "example.fan-300", at: at(1000, 1000), mark: "EF-1" });
    equipment.place(ctx, { level, type: "example.fan-75", at: at(3000, 1000), mark: "EF-2" });
    equipment.place(ctx, { level, type: "example.pump", at: at(5000, 1000), mark: "P-1" });

    const cx = documents.commissioningChecklist(ctx, { templates: [FAN, PUMP] });
    ctx.report("Checklist", cx.rows.map((r) => ({
      unit: r.mark, step: r.step.text, target: r.target ? `${r.target.value}${r.target.unit ? " " + r.target.unit : ""}` : null,
      status: r.targetStatus, from: r.target ? `${r.target.param} (${r.target.basis})` : null, ...(r.reason ? { reason: r.reason } : {}),
    })));
    ctx.report("Steps that dropped out", cx.skipped.map((s) => `${s.mark}: ${s.step} (${s.because})`));
    ctx.report("Counts", cx.counts);

    // The fan checklist as a live block on a sheet.
    const block = documents.commissioningChecklistBlock({ template: FAN });
    const sheet = documents.sheet(ctx, { number: "M-712", name: "FAN COMMISSIONING CHECKLIST (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(19), y: units.mm(30) }, { title: "FAN FUNCTIONAL CHECKLIST (LIVE)", options: block.options, textSize: units.mm(2.2) });
    ctx.label("Commissioning checklists for two fans and a pump, and a live fan checklist on M-712");
  },
});
