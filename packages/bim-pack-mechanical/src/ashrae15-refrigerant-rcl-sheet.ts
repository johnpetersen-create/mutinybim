// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { ASHRAE15_REFRIGERANT_RCL_SHEET_ID } from "./ashrae15-refrigerant-rcl-id";
import {
  ashrae15RefrigerantRclInputSchema,
  solveAshrae15RefrigerantRcl,
  type Ashrae15RefrigerantRclInput,
} from "./ashrae15-refrigerant-rcl";

/**
 * Live calculation sheet block for `mech.ashrae15_refrigerant_rcl` (ASHRAE
 * Standard 15-2022 & ASHRAE Standard 34-2022 VRF/DX occupied-space RCL / EDVC
 * and chiller machinery room emergency exhaust ventilation), contributed to
 * `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry all inputs and solve
 * through the exact same Zod schema and solver as `CALC_POINT` so script and
 * sheet outputs cannot diverge.
 */

export const ASHRAE15_RCL_SCALAR_KEYS = [
  "application",
  "space_name",
  "system_name",
  "basis",
  "refrigerant",
  "custom_rcl_lb_per_1000ft3",
  "safety_group",
  "a2l_mdef_lb",
  "a2l_lfl_factor",
  "custom_lfl_lb_per_1000ft3",
  "occupancy_class",
  "total_charge_lb",
  "largest_system_charge_lb",
  "room_area_sf",
  "ceiling_height_ft",
  "effective_volume_ft3",
  "connected_volume_ft3",
  "ducted_plenum_volume_ft3",
  "ducted_system",
  "occupant_count",
  "provided_emergency_exhaust_cfm",
  "provided_normal_exhaust_cfm",
  "max_louver_velocity_fpm",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...ASHRAE15_RCL_SCALAR_KEYS,
  "mark",
  "useBuiltinFallback",
]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 2): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/** Build flat `CalcBlockSpec` options for `mech.ashrae15_refrigerant_rcl`. */
export function ashrae15RefrigerantRclSheetOptions(
  inputs: Ashrae15RefrigerantRclInput,
  mark?: string,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    refrigerant: inputs.refrigerant,
    ...(inputs.application !== undefined ? { application: inputs.application } : {}),
    ...(inputs.space_name !== undefined ? { space_name: inputs.space_name } : {}),
    ...(inputs.system_name !== undefined ? { system_name: inputs.system_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.custom_rcl_lb_per_1000ft3 !== undefined
      ? { custom_rcl_lb_per_1000ft3: inputs.custom_rcl_lb_per_1000ft3 }
      : {}),
    ...(inputs.safety_group !== undefined ? { safety_group: inputs.safety_group } : {}),
    ...(inputs.a2l_mdef_lb !== undefined ? { a2l_mdef_lb: inputs.a2l_mdef_lb } : {}),
    ...(inputs.a2l_lfl_factor !== undefined ? { a2l_lfl_factor: inputs.a2l_lfl_factor } : {}),
    ...(inputs.custom_lfl_lb_per_1000ft3 !== undefined
      ? { custom_lfl_lb_per_1000ft3: inputs.custom_lfl_lb_per_1000ft3 }
      : {}),
    ...(inputs.occupancy_class !== undefined ? { occupancy_class: inputs.occupancy_class } : {}),
    ...(inputs.total_charge_lb !== undefined ? { total_charge_lb: inputs.total_charge_lb } : {}),
    ...(inputs.largest_system_charge_lb !== undefined
      ? { largest_system_charge_lb: inputs.largest_system_charge_lb }
      : {}),
    ...(inputs.room_area_sf !== undefined ? { room_area_sf: inputs.room_area_sf } : {}),
    ...(inputs.ceiling_height_ft !== undefined ? { ceiling_height_ft: inputs.ceiling_height_ft } : {}),
    ...(inputs.effective_volume_ft3 !== undefined
      ? { effective_volume_ft3: inputs.effective_volume_ft3 }
      : {}),
    ...(inputs.connected_volume_ft3 !== undefined
      ? { connected_volume_ft3: inputs.connected_volume_ft3 }
      : {}),
    ...(inputs.ducted_plenum_volume_ft3 !== undefined
      ? { ducted_plenum_volume_ft3: inputs.ducted_plenum_volume_ft3 }
      : {}),
    ...(inputs.ducted_system !== undefined ? { ducted_system: inputs.ducted_system } : {}),
    ...(inputs.occupant_count !== undefined ? { occupant_count: inputs.occupant_count } : {}),
    ...(inputs.provided_emergency_exhaust_cfm !== undefined
      ? { provided_emergency_exhaust_cfm: inputs.provided_emergency_exhaust_cfm }
      : {}),
    ...(inputs.provided_normal_exhaust_cfm !== undefined
      ? { provided_normal_exhaust_cfm: inputs.provided_normal_exhaust_cfm }
      : {}),
    ...(inputs.max_louver_velocity_fpm !== undefined
      ? { max_louver_velocity_fpm: inputs.max_louver_velocity_fpm }
      : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  return out;
}

/**
 * Parse flat sheet options back into the `mech.ashrae15_refrigerant_rcl` input
 * shape. Unknown options are refused, never silently dropped.
 */
export function ashrae15RefrigerantRclInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The ASHRAE 15 refrigerant block doesn't take ${unknown.join(", ")}: give refrigerant, application ("occupied_space" or "machinery_room"), charge, and room geometry/ventilation options.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of ASHRAE15_RCL_SCALAR_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

// A narrow Unit column can wrap at spaces without splitting the denominator.
const CONCENTRATION_UNIT = "lb / 1000 ft3";

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 2,
): CalcSheetInput {
  return {
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  };
}

export function ashrae15RefrigerantRclSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = ashrae15RefrigerantRclInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = ashrae15RefrigerantRclInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The ASHRAE 15 refrigerant block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveAshrae15RefrigerantRcl(parsed.data).detail;
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : null;
  const titleSuffix = mark ?? r.systemName ?? r.spaceName;

  if (r.application === "machinery_room" && r.machineryRoom) {
    const m = r.machineryRoom;
    const inputs: CalcSheetInput[] = [
      typed(
        "charge_lb",
        "Largest independent system charge G",
        "lb",
        m.largestSystemChargeLb,
        `${r.refrigerant.id} (Group ${r.refrigerant.safetyGroup}, RCL = ${fmt(r.refrigerant.rclBaseLbPerKcf, 2)} lb/1000 ft3)`,
        2,
      ),
      typed(
        "room_area_sf",
        "Machinery room floor area",
        "ft2",
        m.roomAreaSf,
        `Normal continuous rate = 0.5 cfm/ft2 -> ${fmt(m.normalExhaustByAreaCfm, 1)} cfm${m.occupantCount > 0 ? ` (occupants: ${m.occupantCount} -> ${fmt(m.normalExhaustByOccupantsCfm, 1)} cfm)` : ""}`,
        1,
      ),
      typed(
        "room_vol_cf",
        "Machinery room volume",
        "ft3",
        r.volume.effectiveVolumeFt3,
        r.volume.ceilingHeightFt !== null
          ? `${fmt(m.roomAreaSf, 1)} sf x ${fmt(r.volume.ceilingHeightFt, 2)} ft ceiling`
          : "Explicit effective volume",
        1,
      ),
      typed(
        "louver_vel",
        "Max makeup air intake louver velocity",
        "fpm",
        m.maxLouverVelocityFpm,
        `Required louver free area = ${fmt(m.makeupLouverFreeAreaSf, 2)} ft2`,
        0,
      ),
      typed(
        "emerg_cfm",
        "Required emergency purge exhaust Q = 100 * sqrt(G)",
        "cfm",
        m.emergencyExhaustCfm,
        `${fmt(m.emergencyAch, 2)} ACH (ASHRAE 15-2022 8.11.5 Eq. 8-1)`,
        1,
      ),
      typed(
        "normal_cfm",
        "Required continuous normal ventilation",
        "cfm",
        m.normalExhaustCfm,
        "max(0.5 cfm/ft2, 20 cfm/person) per ASHRAE 15 8.11.5 / IMC 1106.4.2",
        1,
      ),
    ];

    const steps: CalcSheetStep[] = [
      {
        key: "louver_area",
        label: "Makeup louver free area = larger flow / V_louver",
        formula: m.emergencyExhaustCfm >= m.normalExhaustCfm ? "{emerg_cfm} / {louver_vel}" : "{normal_cfm} / {louver_vel}",
        unit: "ft2",
      },
      {
        key: "emerg_ach",
        label: "Emergency purge air change rate = (Q_emerg * 60) / V_room",
        formula: "({emerg_cfm} * 60) / {room_vol_cf}",
        unit: "ACH",
      },
    ];

    const ventilationRows: string[][] = [
      [
        "Emergency purge exhaust (Q = 100 * sqrt(G))",
        `${fmt(m.emergencyExhaustCfm, 1)} cfm`,
        m.providedEmergencyExhaustCfm !== null ? `${fmt(m.providedEmergencyExhaustCfm, 1)} cfm` : "Not entered",
        m.emergencyExhaustCompliant === null
          ? "SIZED"
          : m.emergencyExhaustCompliant
            ? `PASS (+${fmt(m.emergencyExhaustMarginCfm ?? 0, 1)} cfm)`
            : `FAIL (${fmt(m.emergencyExhaustMarginCfm ?? 0, 1)} cfm)`,
      ],
      [
        "Normal ventilation (area or occupants)",
        `${fmt(m.normalExhaustCfm, 1)} cfm`,
        m.providedNormalExhaustCfm !== null ? `${fmt(m.providedNormalExhaustCfm, 1)} cfm` : "Not entered",
        m.normalExhaustCompliant === null
          ? "SIZED"
          : m.normalExhaustCompliant
            ? `PASS (+${fmt(m.normalExhaustMarginCfm ?? 0, 1)} cfm)`
            : `FAIL (${fmt(m.normalExhaustMarginCfm ?? 0, 1)} cfm)`,
      ],
      [
        "Makeup air intake louver free area",
        `${fmt(m.makeupLouverFreeAreaSf, 2)} ft2`,
        `at <= ${fmt(m.maxLouverVelocityFpm, 0)} fpm`,
        "SIZED",
      ],
      [
        "Emergency purge air change rate",
        `${fmt(m.emergencyAch, 2)} ACH`,
        `30 ACH ref = ${fmt(m.ach30EquivalentCfm, 0)} cfm`,
        m.emergencyAch > 30 ? "CHECK 30 ACH CAP" : "INFO",
      ],
    ];

    const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
      {
        title: "Refrigerant & Machinery Room Summary",
        headers: ["Parameter", "Value", "Basis"],
        rows: [
          ["Refrigerant / Safety Group", `${r.refrigerant.id} (Group ${r.refrigerant.safetyGroup})`, cleanText(r.refrigerant.notes)],
          ["ASHRAE 34 RCL", `${fmt(r.refrigerant.rclBaseLbPerKcf, 2)} lb/1000 ft3 (${fmt(r.refrigerant.rclBaseGPerM3, 1)} g/m3)`, r.refrigerant.oelPpm !== null ? `OEL / TLV-TWA = ${r.refrigerant.oelPpm} ppm` : "Custom refrigerant"],
          ["Room / System", `${cleanText(r.spaceName ?? "Machinery Room")} / ${cleanText(r.systemName ?? "Chiller Plant")}`, r.basis ? cleanText(r.basis) : "ASHRAE 15-2022 8.11.5"],
          ["Provided exhaust", r.status.replace("_", " ").toUpperCase(), `G = ${fmt(m.largestSystemChargeLb, 1)} lb, V = ${fmt(r.volume.effectiveVolumeFt3, 0)} ft3`],
        ],
      },
      {
        title: "ASHRAE 15 8.11.5 Machinery Room Ventilation Schedule",
        headers: ["Requirement", "Required", "Provided / Basis", "Status"],
        rows: ventilationRows,
      },
      {
        title: "Detector, Alarm & Electrical Safety Provisions",
        headers: ["Provision", "Requirement"],
        rows: [
          ["Leak Detection (8.11.2.1)", cleanText(m.detectorRequirement)],
          ["Alarm Setpoint", cleanText(m.alarmSetpointNote)],
          ["Electrical / Class I Div 2", cleanText(m.electricalClassificationNote)],
        ],
      },
    ];

    return {
      template: ASHRAE15_REFRIGERANT_RCL_SHEET_ID,
      title: cleanText(
        `ASHRAE 15 Machinery Room Exhaust Sizing${titleSuffix ? ` - ${titleSuffix}` : ""}`,
      ),
      inputs,
      lookups: [],
      steps,
      checks: [],
      sections,
      citations: [
        { section: "ASHRAE 15", edition: "2022", note: "Section 8.11.2.1 refrigerant detection, Section 8.11.4 makeup air, Section 8.11.5 emergency exhaust Q = 100 * sqrt(G), Section 8.11.6 / 8.12 electrical classification" },
        { section: "ASHRAE 34", edition: "2022", note: "Tables 4-1 & 4-2 refrigerant safety groups, RCL, LFL, and OEL" },
        { section: "IMC", edition: "2021", note: "Section 1106.4.2 continuous normal ventilation (0.5 cfm/ft2 or 20 cfm/person)" },
      ],
      result: { key: "emerg_cfm", label: "Required machinery room emergency purge exhaust (cfm)" },
    };
  }

  // Mode A — Occupied Space Direct-System / VRF Charge Check
  const inputs: CalcSheetInput[] = [
    typed(
      "charge_lb",
      "Largest independent circuit charge",
      "lb",
      r.chargeCheck.totalChargeLb,
      `${r.refrigerant.id} (Group ${r.refrigerant.safetyGroup}) factory + field piping`,
      2,
    ),
    typed(
      "eff_vol_cf",
      "Effective dispersal volume V_eff",
      "ft3",
      r.volume.effectiveVolumeFt3,
      r.volume.roomAreaSf !== null && r.volume.ceilingHeightFt !== null
        ? `${fmt(r.volume.roomAreaSf, 1)} sf x ${fmt(r.volume.ceilingHeightFt, 2)} ft${r.volume.connectedVolumeFt3 > 0 ? ` + ${fmt(r.volume.connectedVolumeFt3, 0)} ft3 conn` : ""}${r.volume.ductedPlenumVolumeFt3 > 0 ? ` + ${fmt(r.volume.ductedPlenumVolumeFt3, 0)} ft3 plenum` : ""}`
        : `Explicit base ${fmt(r.volume.baseVolumeFt3, 0)} ft3`,
      1,
    ),
    typed(
      "rcl_base",
      "ASHRAE 34 base RCL",
      CONCENTRATION_UNIT,
      r.refrigerant.rclBaseLbPerKcf,
      `${r.refrigerant.id} (${fmt(r.refrigerant.rclBaseGPerM3, 1)} g/m3${r.refrigerant.lflLbPerKcf !== null ? `, LFL = ${fmt(r.refrigerant.lflLbPerKcf, 1)} lb/1000 ft3` : ""})`,
      2,
    ),
    typed(
      "occ_factor",
      "Occupancy derating factor",
      "1",
      r.occupancy.occupancyFactor,
      r.occupancy.occupancyClass === "institutional"
        ? "Institutional occupancy: 50% RCL derating per ASHRAE 15 7.2.1"
        : `${r.occupancy.occupancyClass} occupancy (factor = 1.0)`,
      2,
    ),
    typed(
      "rcl_eff",
      "Effective allowable RCL",
      CONCENTRATION_UNIT,
      r.occupancy.effectiveRclLbPerKcf,
      `${fmt(r.occupancy.effectiveRclGPerM3, 1)} g/m3`,
      3,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "max_charge",
      label: "RCL comparison charge M_max = RCL_eff * (V_eff / 1000)",
      formula: "{rcl_eff} * ({eff_vol_cf} / 1000)",
      unit: "lb",
    },
    {
      key: "actual_conc",
      label: "Actual leaked concentration C = M_charge / (V_eff / 1000)",
      formula: "{charge_lb} / ({eff_vol_cf} / 1000)",
      unit: CONCENTRATION_UNIT,
    },
    {
      key: "rcl_util",
      label: "RCL utilization ratio = M_charge / M_max",
      formula: "{charge_lb} / {max_charge}",
      unit: "ratio",
    },
    {
      key: "min_vol",
      label: "Minimum required dispersal volume V_min = (M_charge / RCL_eff) * 1000",
      formula: "({charge_lb} / {rcl_eff}) * 1000",
      unit: "ft3",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "ASHRAE 15 Occupied Space Charge Comparison",
      headers: ["Check", "Value", "Limit / Requirement", "Status"],
      rows: [
        [
          "Space / System",
          `${cleanText(r.spaceName ?? "Occupied Space")} / ${cleanText(r.systemName ?? "VRF / DX")}`,
          `${r.occupancy.occupancyClass} (F_occ = ${fmt(r.occupancy.occupancyFactor, 2)})`,
          r.status.replace("_", " ").toUpperCase(),
        ],
        [
          "Refrigerant & Safety Group",
          `${r.refrigerant.id} (Group ${r.refrigerant.safetyGroup})`,
          `RCL_eff = ${fmt(r.occupancy.effectiveRclLbPerKcf, 2)} lb/1000 ft3 (${fmt(r.occupancy.effectiveRclGPerM3, 1)} g/m3)`,
          r.refrigerant.gwpAr4 !== null ? `GWP AR4 ${r.refrigerant.gwpAr4} / AR5 ${r.refrigerant.gwpAr5}` : "CUSTOM",
        ],
        [
          "Circuit Charge vs M_max",
          `${fmt(r.chargeCheck.totalChargeLb, 2)} lb`,
          `M_max = ${fmt(r.chargeCheck.maxAllowableChargeLb, 2)} lb (util ${fmt(r.chargeCheck.rclUtilizationPct, 1)}%)`,
          r.chargeCheck.withinRcl ? "PASS" : "FAIL",
        ],
        [
          "Actual Concentration vs RCL",
          `${fmt(r.chargeCheck.actualConcentrationLbPerKcf, 2)} lb/1000 ft3`,
          `<= ${fmt(r.occupancy.effectiveRclLbPerKcf, 2)} lb/1000 ft3 (V_min = ${Math.ceil(r.chargeCheck.minRequiredVolumeFt3)} ft3)`,
          r.chargeCheck.withinRcl ? "PASS" : "FAIL",
        ],
        ...(r.a2lMitigation
          ? [
              [
                "A2L EDVC & Mitigation (7.6)",
                r.a2lMitigation.edvcLb === null ? "NOT CHECKED" : `EDVC = ${r.a2lMitigation.edvcLb} lb`,
                r.a2lMitigation.edvcLb === null ? "Verify Mdef and FLFL" : `Mdef ${r.a2lMitigation.mdefLb} lb x FLFL ${r.a2lMitigation.lflFactor} x Focc ${r.occupancy.occupancyFactor}`,
                r.a2lMitigation.exceedsEdvc ? "OVER EDVC" : "CHECK LISTING",
              ],
            ]
          : []),
      ],
    },
  ];

  if (r.safetyNotes.length > 0) {
    sections.push({
      title: "ASHRAE 15 Safety & Mitigation Notes",
      headers: ["#", "Note"],
      rows: r.safetyNotes.map((n, idx) => [String(idx + 1), cleanText(n)]),
    });
  }

  return {
    template: ASHRAE15_REFRIGERANT_RCL_SHEET_ID,
    title: cleanText(
      `ASHRAE 15 Refrigerant RCL Check${titleSuffix ? ` - ${titleSuffix}` : ""}`,
    ),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "ASHRAE 15", edition: "2022", note: "Section 7.2 RCL, Section 7.2.1 institutional 50% derating, Section 7.3 effective dispersal volume, Section 7.6 Group A2L EDVC & mitigation" },
      { section: "ASHRAE 34", edition: "2022", note: "Tables 4-1 & 4-2 refrigerant safety group, RCL, LFL, and OEL" },
    ],
    result: { key: "max_charge", label: "Maximum allowable refrigerant charge M_max (lb)" },
  };
}

export const ASHRAE15_REFRIGERANT_RCL_SHEET: CalcSheetTemplateRow = {
  id: ASHRAE15_REFRIGERANT_RCL_SHEET_ID,
  label: "ASHRAE 15 Refrigerant RCL & Machinery Room Ventilation",
  discipline: "mechanical",
  build: (model, request) => ashrae15RefrigerantRclSheetSpec(request, model),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
