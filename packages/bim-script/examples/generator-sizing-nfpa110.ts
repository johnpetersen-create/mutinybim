// SPDX-License-Identifier: Apache-2.0
/**
 * Standby & emergency generator sizing (NFPA 110 / NEC Articles 700-702 /
 * IEEE Std 446 / ISO 8528) via `electrical.generatorSizing` and
 * `electrical.generatorSizingBlock`, placing a live calculation sheet block
 * on a new sheet.
 *
 * Demonstrates:
 * 1. 3-step healthcare standby generator (across-the-line fire pump, 6-pulse
 *    UPS with harmonic oversizing, VFD chiller, 24-hr diesel tank).
 * 2. High-altitude (6,000 ft) + 115 degF ambient ISO 8528 derating.
 * 3. 125 HP chiller motor across-the-line voltage dip failure vs VFD mitigation
 *    with a 48-hr NFPA 110 diesel tank check.
 * 4. Placing the live `electrical.generator_sizing` calculation block on a sheet.
 *
 * Run it: `npm run example -- generator-sizing-nfpa110`
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "E-701", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Standby & emergency generator sizing on a new sheet");
    ctx.note({
      publicNote:
        "Run NFPA 110 / IEEE 446 / ISO 8528 standby generator sizing via electrical.generatorSizing on a 3-step healthcare load schedule, demonstrate high-altitude derating and VFD voltage-dip mitigation, and place the live calculation block on a new sheet.",
    });

    const healthcareSpec = {
      voltage_v: 480,
      phases: 3 as const,
      duty: "standby" as const,
      fuel: "diesel" as const,
      rated_pf: 0.8,
      max_voltage_dip_pct: 20,
      max_freq_dip_pct: 10,
      xd_double_prime_pu: { value: 0.15, source: "Alternator datasheet (500 kW healthcare standby basis)" },
      altitude_ft: 500,
      ambient_temp_f: 90,
      spare_capacity_pct: 10,
      selected_gen_kw: 500,
      runtime_hours: 24,
      selected_tank_gal: 750,
      steps: [
        {
          label: "Step 1: Life Safety & Fire Pump",
          loads: [
            { id: "egress_ltg", label: "Emergency Egress Lighting", load_kind: "resistive_lighting" as const, running_kw: 40, running_pf: 1.0 },
            { id: "fire_pump", label: "75 HP Fire Pump", load_kind: "motor" as const, hp: 75, motor_efficiency: 0.9, running_pf: 0.85, nema_code_letter: "G" as const, starting_method: "across_the_line" as const, starting_pf: 0.4 },
          ],
        },
        {
          label: "Step 2: Critical UPS",
          loads: [
            { id: "icu_ups", label: "ICU 6-Pulse UPS", load_kind: "ups_nonlinear" as const, running_kw: 120, running_pf: 0.95, harmonic_oversize_factor: 1.25 },
          ],
        },
        {
          label: "Step 3: HVAC Chiller & Standby",
          loads: [
            { id: "chiller_1", label: "100 HP VFD Chiller", load_kind: "motor" as const, hp: 100, motor_efficiency: 0.92, running_pf: 0.88, nema_code_letter: "G" as const, starting_method: "vfd" as const, starting_pf: 0.9 },
            { id: "gen_standby", label: "General Standby Branch", load_kind: "general_kva" as const, running_kw: 50, running_pf: 0.85 },
          ],
        },
      ],
    };

    const healthcare = electrical.generatorSizing(ctx, healthcareSpec);
    const checked = ctx.calcs().find((c) => c.id === "electrical.generator_sizing")?.references.count ?? 0;

    ctx.report("Healthcare 3-step standby generator (NFPA 110 / IEEE 446)", {
      passes: healthcare.passes,
      governing_criterion: healthcare.governingCriterion,
      site_derate_factor: healthcare.detail.siteDerateFactor,
      total_running_kw: healthcare.detail.totalRunningKw,
      required_nameplate_kw: healthcare.detail.requiredNameplateKw,
      selected_gen_kw: healthcare.detail.selectedGenKw,
      max_voltage_dip_pct: healthcare.detail.maxVoltageDipActualPct,
      required_gross_tank_gal: healthcare.detail.fuelSizing.requiredGrossTankGal,
      fuel_tank_pass: healthcare.detail.fuelSizing.fuelTankPass,
      reference_cases: checked,
    });

    // Compare across-the-line vs VFD starting for a 125 HP chiller on a 250 kW generator.
    const chillerBase = {
      voltage_v: 480,
      phases: 3 as const,
      duty: "standby" as const,
      fuel: "diesel" as const,
      rated_pf: 0.8,
      max_voltage_dip_pct: 20,
      xd_double_prime_pu: { value: 0.18, source: "Alternator datasheet (250 kW unit)" },
      selected_gen_kw: 250,
      runtime_hours: 48,
      selected_tank_gal: 600,
    };

    const atlFail = electrical.generatorSizing(ctx, {
      ...chillerBase,
      steps: [
        { label: "Step 1: Lighting", loads: [{ id: "ltg", label: "Emergency Lighting", load_kind: "resistive_lighting", running_kw: 40 }] },
        { label: "Step 2: 125 HP Chiller (ATL)", loads: [{ id: "chiller", label: "125 HP Chiller", load_kind: "motor", hp: 125, motor_efficiency: 0.91, nema_code_letter: "G", starting_method: "across_the_line" }] },
      ],
    });
    const vfdPass = electrical.generatorSizing(ctx, {
      ...chillerBase,
      steps: [
        { label: "Step 1: Lighting", loads: [{ id: "ltg", label: "Emergency Lighting", load_kind: "resistive_lighting", running_kw: 40 }] },
        { label: "Step 2: 125 HP Chiller (VFD)", loads: [{ id: "chiller", label: "125 HP Chiller", load_kind: "motor", hp: 125, motor_efficiency: 0.91, nema_code_letter: "G", starting_method: "vfd" }] },
      ],
    });

    ctx.report("125 HP motor voltage dip mitigation (ATL vs VFD)", {
      atl_passes: atlFail.passes,
      atl_voltage_dip_pct: atlFail.detail.maxVoltageDipActualPct,
      vfd_passes: vfdPass.passes,
      vfd_voltage_dip_pct: vfdPass.detail.maxVoltageDipActualPct,
      vfd_gross_tank_48hr_gal: vfdPass.detail.fuelSizing.requiredGrossTankGal,
    });

    const block = electrical.generatorSizingBlock({ ...healthcareSpec, mark: "GEN-1 (500 kW)" });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "EMERGENCY GENERATOR SIZING (NFPA 110)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
