// SPDX-License-Identifier: Apache-2.0
/**
 * NFPA 70 (NEC 2023) Article 625 & Article 750 EVSE Load Management System
 * (EMS), Level 2 AC & DC Fast Charger branch/feeder sizing, and existing
 * service headroom check via `electrical.evseEmsNec625` and
 * `electrical.evseEmsNec625Block`, placing two side-by-side live calculation
 * blocks on electrical sheet `E-710`.
 *
 * Demonstrates:
 * 1. Commercial garage Level 2 static EMS (`EV-L2`: 24 x 48 A @ 208 V 3-ph,
 *    320 A setpoint / 400 A feeder, 80 ft run, 16 A min) -> PASS (51.9% savings)
 * 2. Commercial DC Fast Charging hub (`EV-DC`: 4 x 150 kW DCFC @ 480 V 3-ph,
 *    94% eff, 0.98 PF, 720 A static EMS / 1000 A feeder, 120 ft) -> PASS
 * 3. Unmanaged parking deck (`EV-UNM`: 20 x 40 A @ 208 V 3-ph on 600 A service
 *    with 250 A existing peak demand) -> FAIL (recommends 182 A EMS setpoint)
 * 4. Over-subscribed EMS edge (`EV-OVR`: 24 x 48 A @ 208 V 1-ph on 100 A
 *    setpoint -> 4.17 A < 6 A SAE J1772 floor) -> FAIL
 *
 * Run it: `npm run example -- evse-ems-load-management`
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "E-710", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("NEC 625 / 750 EVSE EMS Level 2 and DCFC calculation sheet");
    ctx.note({
      publicNote:
        "Run NFPA 70 (NEC 2023) Article 625 / Article 750 EVSE load management sizing via electrical.evseEmsNec625 for Level 2 AC garage EMS, 480 V DC Fast Charging hub, unmanaged service headroom check, and SAE J1772 floor edge benchmark, and place two side-by-side live calculation blocks (EV-L2 and EV-DC) on sheet E-710.",
    });

    const l2GarageInputs = {
      mark: "EV-L2",
      service_voltage_v: 208 as const,
      phase: 3 as const,
      level: "level_2_ac" as const,
      charger_count: 24,
      charger_output_amps: 48,
      ems_mode: "static_setpoint" as const,
      ems_setpoint_amps: 320,
      min_guaranteed_amps: 16,
      feeder_length_ft: 80,
      branch_length_ft: 50,
      conduit: "emt" as const,
      dwell_hours: 8,
    };
    const l2Garage = electrical.evseEmsNec625(ctx, l2GarageInputs);

    const dcfcHubInputs = {
      mark: "EV-DC",
      service_voltage_v: 480 as const,
      phase: 3 as const,
      level: "dc_fast" as const,
      charger_count: 4,
      charger_power_kw: 150,
      efficiency_pct: 94,
      power_factor: 0.98,
      ems_mode: "static_setpoint" as const,
      ems_setpoint_amps: 720,
      feeder_length_ft: 120,
      branch_length_ft: 50,
      conduit: "emt" as const,
      dwell_hours: 1,
    };
    const dcfcHub = electrical.evseEmsNec625(ctx, dcfcHubInputs);

    const unmanagedDeck = electrical.evseEmsNec625(ctx, {
      mark: "EV-UNM",
      service_voltage_v: 208,
      phase: 3,
      level: "level_2_ac",
      charger_count: 20,
      charger_output_amps: 40,
      ems_mode: "none",
      existing_service_amps: 600,
      existing_peak_demand_amps: 250,
      service_reserve_pct: 10,
      feeder_length_ft: 100,
    });

    const oversubscribed = electrical.evseEmsNec625(ctx, {
      mark: "EV-OVR",
      service_voltage_v: 208,
      phase: 1,
      level: "level_2_ac",
      charger_count: 24,
      charger_output_amps: 48,
      ems_mode: "static_setpoint",
      ems_setpoint_amps: 100,
      min_guaranteed_amps: 12,
      feeder_length_ft: 60,
    });

    const refCount = ctx.calcs().find((c) => c.id === "electrical.evse_ems_nec625")?.references.count ?? 0;

    ctx.report("NEC 625 / 750 EVSE EMS summary", {
      reference_cases: refCount,
      ev_l2_garage: {
        status: l2Garage.status,
        unmanaged_ocpd_a: l2Garage.detail.unmanagedOcpdA,
        managed_ocpd_a: l2Garage.detail.managedOcpdA,
        savings_pct: l2Garage.detail.feederCapacitySavingsPct,
        min_amps_per_charger: l2Garage.detail.minAmpsPerCharger,
        total_vd_pct: l2Garage.detail.totalVoltageDropPct,
      },
      ev_dc_hub: {
        status: dcfcHub.status,
        branch_ocpd_a: dcfcHub.detail.branchOcpdA,
        managed_ocpd_a: dcfcHub.detail.managedOcpdA,
        feeder_conductors: `${dcfcHub.detail.feederConductor.sets}x ${dcfcHub.detail.feederConductor.label}`,
        disconnect_required: dcfcHub.detail.disconnectRequired,
        effective_kw_per_charger: dcfcHub.detail.effectiveKwPerChargerAtPeak,
      },
      ev_unmanaged_deck: {
        status: unmanagedDeck.status,
        service_headroom_ok: unmanagedDeck.detail.serviceHeadroomOk,
        ems_required: unmanagedDeck.detail.emsRequired,
        available_evse_ampacity_a: unmanagedDeck.detail.availableEvseAmpacityA,
        recommended_ems_setpoint_a: unmanagedDeck.detail.recommendedEmsSetpointA,
      },
      ev_oversubscribed_edge: {
        status: oversubscribed.status,
        min_amps_per_charger: oversubscribed.detail.minAmpsPerCharger,
        j1772_min_current_ok: oversubscribed.detail.j1772MinCurrentOk,
        failed_checks: oversubscribed.detail.failedChecks,
      },
    });

    const l2Block = electrical.evseEmsNec625Block({
      ...l2GarageInputs,
      title: "EV-L2: COMMERCIAL GARAGE LEVEL 2 EMS (208V 3-PH)",
    });
    const dcBlock = electrical.evseEmsNec625Block({
      ...dcfcHubInputs,
      title: "EV-DC: 480V DC FAST CHARGING HUB EMS (4 x 150 kW)",
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "EVSE LOAD MANAGEMENT (NEC 625 / 750)",
      discipline: "electrical",
    });

    documents.placeCalcBlock(ctx, sheet, l2Block.template, { x: units.mm(24), y: units.mm(22) }, {
      title: l2Block.title,
      options: l2Block.options,
    });
    documents.placeCalcBlock(ctx, sheet, dcBlock.template, { x: units.mm(418), y: units.mm(22) }, {
      title: dcBlock.title,
      options: dcBlock.options,
    });
  },
});
