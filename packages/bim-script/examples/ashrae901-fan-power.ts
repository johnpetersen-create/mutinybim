// SPDX-License-Identifier: Apache-2.0
/**
 * ANSI/ASHRAE/IES Standard 90.1-2022 §6.5.3.1 / IECC 2021 §C403.8.1 fan system
 * power limitation and pressure drop allowance (`mech.ashrae901_fan_power`) via
 * `mechanical.ashrae901FanPower` and `mechanical.ashrae901FanPowerBlock`, plus
 * live calculation blocks placed on a new sheet.
 *
 * Run it: `npm run example -- ashrae901-fan-power`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "M-503", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("ASHRAE 90.1-2022 fan system power limitation on a new sheet");
    ctx.note({
      publicNote:
        "Run ASHRAE 90.1-2022 §6.5.3.1 / IECC 2021 §C403.8.1 fan system power limitation checks via mechanical.ashrae901FanPower for a VAV AHU (Option 2 BHP with MERV 13, fully ducted return, and 70% ERV) and a CV AHU (Option 1 Nameplate HP), then place live calculation blocks on a new sheet.",
    });

    const vavAhuSpec = {
      system_name: "AHU-1",
      standard: "ashrae_90_1_2022" as const,
      system_type: "variable_volume" as const,
      compliance_option: "option2_bhp" as const,
      design_supply_cfm: 20_000,
      pressure_drop_adjustments: [
        { kind: "fully_ducted_return_or_exhaust" as const, cfm_d: 18_000 },
        { kind: "particulate_filtration_merv13_15" as const },
        { kind: "energy_recovery_device" as const, erv_effectiveness: 0.7, airstreams: 2 as const, cfm_d: 6_000 },
      ],
      fans: [
        {
          name: "SF-1",
          role: "supply" as const,
          airflow_cfm: 20_000,
          total_static_pressure_inwg: 4.5,
          fan_total_efficiency: 0.72,
          drive_type: "direct" as const,
          nameplate_hp: 25,
          motor_efficiency: 0.936,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
        {
          name: "RF-1",
          role: "return" as const,
          airflow_cfm: 18_000,
          total_static_pressure_inwg: 1.8,
          fan_total_efficiency: 0.68,
          drive_type: "belt" as const,
          nameplate_hp: 10,
          motor_efficiency: 0.917,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
      ],
    };

    const vavCheck = mechanical.ashrae901FanPower(ctx, vavAhuSpec);
    const refCount = ctx.calcs().find((c) => c.id === "mech.ashrae901_fan_power")?.references.count ?? 0;

    ctx.report("AHU-1 VAV Option 2 BHP (ASHRAE 90.1-2022 §6.5.3.1)", {
      status: vavCheck.status,
      passes: vavCheck.passes,
      base_allowable_bhp: vavCheck.detail.baseAllowableHp,
      adjustment_a_bhp: vavCheck.detail.appliedAdjustmentABhp,
      allowable_bhp: vavCheck.allowableHp,
      actual_bhp: vavCheck.actualHp,
      utilization: vavCheck.utilization,
      margin_bhp: vavCheck.detail.marginHp,
      total_kw_e: vavCheck.detail.totalElectricalKw,
      w_per_cfm: vavCheck.detail.wPerCfm,
      reference_cases: refCount,
    });

    const cvAhuSpec = {
      system_name: "RTU-2",
      standard: "iecc_2021" as const,
      system_type: "constant_volume" as const,
      compliance_option: "option1_nameplate_hp" as const,
      design_supply_cfm: 12_000,
      fans: [
        { name: "SF-2", role: "supply" as const, airflow_cfm: 12_000, nameplate_hp: 10, bhp: 8.6, has_vfd: false },
        { name: "EF-2", role: "exhaust" as const, airflow_cfm: 3_000, nameplate_hp: 3, bhp: 2.2, has_vfd: false },
      ],
    };

    const cvCheck = mechanical.ashrae901FanPower(ctx, cvAhuSpec);
    ctx.report("RTU-2 CV Option 1 Nameplate HP (IECC 2021 §C403.8.1)", {
      status: cvCheck.status,
      passes: cvCheck.passes,
      allowable_hp: cvCheck.allowableHp,
      actual_hp: cvCheck.actualHp,
      utilization: cvCheck.utilization,
      total_kw_e: cvCheck.detail.totalElectricalKw,
      w_per_cfm: cvCheck.detail.wPerCfm,
    });

    const vavBlock = mechanical.ashrae901FanPowerBlock({ ...vavAhuSpec, mark: "AHU-1 (20,000 CFM VAV)" });
    const cvBlock = mechanical.ashrae901FanPowerBlock({ ...cvAhuSpec, mark: "RTU-2 (12,000 CFM CV)" });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "ASHRAE 90.1 FAN POWER LIMITATION" });
    documents.placeCalcBlock(ctx, sheet, vavBlock.template, { x: units.mm(25), y: units.mm(20) }, {
      title: vavBlock.title,
      options: vavBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, cvBlock.template, { x: units.mm(25), y: units.mm(230) }, {
      title: cvBlock.title,
      options: cvBlock.options,
    });
  },
});
