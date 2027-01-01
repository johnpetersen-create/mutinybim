// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Standard 15-2022 & ASHRAE Standard 34-2022 VRF occupied-space
 * Refrigerant Concentration Limit (RCL / EDVC) checks and chiller machinery
 * room emergency exhaust ventilation sizing, placed as live calculation sheet
 * blocks on sheet M-513.
 *
 * Demonstrates:
 * 1. Commercial VRF office room (R-410A, 45 lb in 2,000 ft3 -> M_max = 52 lb, PASS)
 * 2. Institutional hospital patient room with 50% RCL derating (R-410A, 45 lb -> M_max = 26 lb, FAIL)
 * 3. A2L R-454B VRF guestroom (32 lb in 1,800 ft3 -> synthetic Mdef = 10 lb, EDVC = 9.70 lb, FAIL + A2L mitigation advisory)
 * 4. Centrifugal chiller machinery room (R-514A B1, G = 900 lb -> Q_emerg = 3,000 cfm, Q_normal = 600 cfm, PASS)
 *
 * Run it: `npm run example -- ashrae15-refrigerant-rcl`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["mech.ashrae15_refrigerant_rcl"], kinds: ["sheet"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "M-513", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("ASHRAE 15 refrigerant RCL & machinery room ventilation on sheet " + params.sheet);
    ctx.note({
      publicNote:
        "Run ASHRAE Standard 15-2022 & Standard 34-2022 VRF occupied-space RCL/EDVC checks (commercial R-410A, institutional 50% derated R-410A, and A2L R-454B) plus R-514A chiller machinery room emergency purge exhaust sizing, and place live calculation blocks on sheet " +
        params.sheet +
        ".",
    });

    const val = (
      values: readonly { key: string; value: string | number | boolean | null }[],
      key: string,
    ) => values.find((v) => v.key === key)?.value ?? null;

    // 1. Commercial VRF office room (R-410A, PASS)
    const commercialSpec = {
      application: "occupied_space" as const,
      spaceName: "Office 101",
      systemName: "VRF-1",
      basis: "ASHRAE 15-2022 §7.2 commercial VRF RCL check (synthetic)",
      refrigerant: "R-410A",
      occupancyClass: "commercial" as const,
      totalChargeLb: 45,
      roomArea: units.of("area", 200, "ft2"),
      ceilingHeight: units.ft(10),
    };
    const commercial = mechanical.ashrae15RefrigerantRcl(ctx, commercialSpec);
    if (!commercial.ok) throw new Error(commercial.reason);

    // 2. Same circuit in institutional hospital patient room (50% derating -> FAIL)
    const institutional = mechanical.ashrae15RefrigerantRcl(ctx, {
      ...commercialSpec,
      spaceName: "Patient Room 204",
      occupancyClass: "institutional",
      basis: "ASHRAE 15-2022 §7.2.1 institutional 50% RCL derating (synthetic)",
    });
    if (!institutional.ok) throw new Error(institutional.reason);

    // 3. A2L R-454B hotel bedroom (EDVC + mitigation advisory -> FAIL)
    const a2l = mechanical.ashrae15RefrigerantRcl(ctx, {
      application: "occupied_space",
      spaceName: "Guestroom 312",
      systemName: "VRF-A2L-2",
      basis: "ASHRAE 15-2022 §7.6 A2L VRF EDVC check (synthetic)",
      refrigerant: "R-454B",
      a2lMdefLb: 10, // Synthetic input, verify adopted table value on a project.
      occupancyClass: "residential",
      totalChargeLb: 32,
      effectiveVolume: units.of("volume", 1800, "ft3"),
    });
    if (!a2l.ok) throw new Error(a2l.reason);

    // 4. Centrifugal chiller machinery room emergency exhaust (R-514A B1 -> PASS)
    const machinerySpec = {
      application: "machinery_room" as const,
      spaceName: "Chiller Room B101",
      systemName: "CH-1 (R-514A)",
      basis: "ASHRAE 15-2022 §8.11.5 emergency exhaust & IMC §1106.4.2 normal exhaust (synthetic)",
      refrigerant: "R-514A",
      largestSystemChargeLb: 900,
      roomArea: units.of("area", 1200, "ft2"),
      ceilingHeight: units.ft(16),
      providedEmergencyExhaustCfm: 3200,
      providedNormalExhaustCfm: 650,
    };
    const machinery = mechanical.ashrae15RefrigerantRcl(ctx, machinerySpec);
    if (!machinery.ok) throw new Error(machinery.reason);

    ctx.report("ASHRAE 15 / 34 refrigerant safety summary", {
      commercial_office: {
        status: val(commercial.run.values, "status"),
        maxChargeLb: val(commercial.run.values, "max_charge_lb"),
        utilization: val(commercial.run.values, "rcl_utilization"),
      },
      institutional_patient_room: {
        status: val(institutional.run.values, "status"),
        occupancyFactor: val(institutional.run.values, "occupancy_factor"),
        maxChargeLb: val(institutional.run.values, "max_charge_lb"),
        minVolumeCf: val(institutional.run.values, "min_volume_cf"),
      },
      a2l_guestroom: {
        status: val(a2l.run.values, "status"),
        edvcLb: val(a2l.run.values, "edvc_lb"),
        mitigationRequired: val(a2l.run.values, "mitigation_required"),
      },
      machinery_room: {
        status: val(machinery.run.values, "status"),
        emergencyExhaustCfm: val(machinery.run.values, "emergency_exhaust_cfm"),
        normalExhaustCfm: val(machinery.run.values, "normal_exhaust_cfm"),
        louverFreeAreaSf: val(machinery.run.values, "makeup_louver_free_area_sf"),
      },
    });

    // Place live calculation blocks side-by-side on sheet M-513 with generous margins (zero overlap).
    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "ASHRAE 15 REFRIGERANT RCL & MACHINERY ROOM VENTILATION",
      discipline: "mechanical",
    });

    const vrfBlock = mechanical.ashrae15RefrigerantRclBlock({
      ...commercialSpec,
      mark: "VRF-1",
    });
    const chillerBlock = mechanical.ashrae15RefrigerantRclBlock({
      ...machinerySpec,
      mark: "CH-1",
    });

    documents.placeCalcBlock(
      ctx,
      sheet,
      vrfBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      {
        title: "ASHRAE 15 VRF OCCUPIED SPACE RCL CHECK — VRF-1",
        options: vrfBlock.options,
        textSize: units.mm(2.0),
      },
    );
    documents.placeCalcBlock(
      ctx,
      sheet,
      chillerBlock.template,
      { x: units.mm(440), y: units.mm(25) },
      {
        title: "ASHRAE 15 MACHINERY ROOM EMERGENCY EXHAUST — CH-1",
        options: chillerBlock.options,
        textSize: units.mm(2.0),
      },
    );
  },
});
