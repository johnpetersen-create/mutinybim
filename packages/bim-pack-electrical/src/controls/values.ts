import type { PackParameterSet, PartInstance, PartTypeElement } from "@permitzip/bim-kernel";

/**
 * Shared electrical lighting/receptacle control-zone parameter keys and readers.
 *
 * Registered via `PARAMETER_SET_POINT` so ANY electrical fixture, switch, sensor,
 * relay pack, or custom `parts.part(...)` authored without legacy per-type
 * `instanceParams` can participate in `equipment.controlZone`, switch-leg plan
 * wiring graphics, controls diagrams, schedules, and emergency egress checks.
 */

export const CONTROL_ZONE_PROTOCOLS = ["line_voltage", "0-10v", "dali", "low_voltage", "wireless"] as const;
export type ControlZoneProtocol = (typeof CONTROL_ZONE_PROTOCOLS)[number];

export const CONTROL_EMERGENCY_MODES = ["none", "unswitched", "switched"] as const;
export type ControlEmergencyMode = (typeof CONTROL_EMERGENCY_MODES)[number];

export const ELECTRICAL_CONTROL_ZONE_PARAM_KEYS = {
  switchLeg: "electrical.switch_leg",
  signal: "electrical.control_signal",
  controlType: "electrical.control_type",
  emergencyMode: "electrical.control_emergency_mode",
} as const;

const CONTROL_ZONE_CLASSES = [
  "mep.lighting_fixture",
  "mep.electrical_device",
  "mep.equipment",
  "gen.generic_model",
] as const;

export const ELECTRICAL_CONTROL_ZONE_PARAMETER_SET: PackParameterSet = {
  id: "electrical.control_zone",
  label: "Electrical lighting and device controls",
  parameters: [
    {
      key: ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.switchLeg,
      label: "Switch leg / control zone",
      classes: CONTROL_ZONE_CLASSES,
      valueType: "text",
      group: "Controls",
      description: "ANSI/NECA 100 lowercase switch-leg designation ('a', 'b', 'c'…) grouping controllers and controlled loads.",
    },
    {
      key: ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.signal,
      label: "Shared control signal",
      classes: CONTROL_ZONE_CLASSES,
      valueType: "text",
      group: "Controls",
      description: "Use the same signal name and switch leg for low-voltage controls and loads that operate together across power circuits. Leave blank for independent circuits.",
    },
    {
      key: ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.controlType,
      label: "Control wiring protocol",
      classes: CONTROL_ZONE_CLASSES,
      valueType: "choice",
      choices: [...CONTROL_ZONE_PROTOCOLS],
      group: "Controls",
      description: "Control wiring protocol between controllers and loads (line_voltage, 0-10v, dali, low_voltage, wireless).",
    },
    {
      key: ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.emergencyMode,
      label: "Control emergency mode",
      classes: CONTROL_ZONE_CLASSES,
      valueType: "choice",
      choices: [...CONTROL_EMERGENCY_MODES],
      group: "Controls",
      description: "Control-zone emergency lighting mode ('none', 'unswitched' constant-hot, or 'switched' UL 924 shunt/relay).",
    },
  ],
};

/** Normalized lowercase switch-leg designation from pack parameter or legacy instance parameter. */
export function readSwitchLeg(part: PartInstance): string {
  const raw = part.values[ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.switchLeg] ?? part.values.switch_leg;
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

/** Normalized lowercase control protocol from pack parameter, legacy instance parameter, or type default. */
export function readControlProtocol(part: PartInstance, type?: PartTypeElement | null): string {
  const raw =
    part.values[ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.controlType] ??
    part.values.control_type ??
    type?.definition.typeValues.control_type;
  return typeof raw === "string" && raw.trim() ? raw.trim().toLowerCase() : "";
}

/** A legacy control_type can describe a device instead of its wiring.
 * Prefer the first recognized non-line protocol across the leg, then
 * custom text, keeping line voltage as the existing default. */
export function preferZoneProtocol(current: string, candidate: string): string {
  if (!candidate || candidate === "line_voltage") return current;
  if (!current) return candidate;
  // A generic occupancy sensor must not obscure the modeled dimming bus.
  if (current === "low_voltage" && (candidate === "dali" || candidate === "0-10v")) return candidate;
  if (CONTROL_ZONE_PROTOCOLS.some(p => p === current)) return current;
  return CONTROL_ZONE_PROTOCOLS.some(p => p === candidate) ? candidate : current;
}

/** Control-zone emergency mode from pack parameter, legacy instance parameter, or type default. */
export function readControlEmergencyMode(part: PartInstance, type?: PartTypeElement | null): ControlEmergencyMode {
  const m =
    part.values[ELECTRICAL_CONTROL_ZONE_PARAM_KEYS.emergencyMode] ??
    part.values.emergency_mode ??
    type?.definition.typeValues.emergency_mode;
  if (m === "unswitched" || m === "switched" || m === "none") return m;
  const em = part.values.emergency ?? type?.definition.typeValues.emergency;
  return em === true ? "unswitched" : "none";
}

/** An always-on emergency luminaire can retain its zone for identification.
 * It has no switched connection, even when a controller uses that letter. */
export function switchedLegOf(part: PartInstance, type: PartTypeElement): string {
  const leg = readSwitchLeg(part);
  return leg && type.definition.category === "lighting_fixture" && readControlEmergencyMode(part, type) === "unswitched" ? "" : leg;
}
