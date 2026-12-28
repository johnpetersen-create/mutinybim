// SPDX-License-Identifier: Apache-2.0
import { paramValue, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { coolingCapacityCurveKey, DEHUMIDIFICATION_MODES, MAX_COOLING_STAGES } from "./cooling-capacity-table";

/**
 * What a part's own data says it does to the air or water in it, never what it
 * is called. A curb, a flexible connector or a drain pan is named after the
 * unit it belongs to, so a name alone can't say what a part is.
 *
 * - `works`: it heats, cools or moves it, by a section, a rating, a heating or
 *   cooling curve, or connections a unit has (it sends out supply air, or takes in
 *   return or outdoor air).
 * - `exhausts`: it only carries exhaust or relief air, as an exhaust fan does.
 * - `passes`: it only carries air, and nothing is done to it: what goes in comes out again.
 * - `other_curve`: all it has is a curve that shows no heating or cooling, such as a fan's.
 * - `none`: its data says nothing.
 */
export type EquipmentEvidence = "works" | "exhausts" | "passes" | "other_curve" | "none";

const CONDITIONING_ROLE = /coil|furnace|burner|boiler|chiller|evaporator|condenser|compressor|absorber|cooling_tower|dehumidif|(?:heat|energy)_recovery|enthalpy_wheel|heat_exchanger|(?:buffer|storage)_tank|thermal_storage/;
const MOVING_ROLE = /fan|blower|pump/;
const CONDITIONING_RATING = /(?:^|_)(?:tons|btuh|mbh|cop|cop47|i?eer2?|seer2?|hspf2?|afue|effectiveness)$|^(?:cooling|heating|heater|sensible|supplemental_heat|strip_heat)_kw$|^(?:thermal|heating|burner)_efficiency$/;
const MOVING_RATING = /(?:^|_)(?:hp|cfm|airflow|head_pa|head_ft)$/;
const WATER = /chilled_water|heating_water|condenser_water|hydronic/;

/** The curves the export reads for a coil, a compressor, a chiller or a boiler: their names, and what its own default curves give. */
const CONDITIONING_CURVES: ReadonlySet<string> = new Set([
  ...["cap_ft", "cap_ff", "eir_ft", "eir_ff"].flatMap((name) => [name, `cooling_${name}`]),
  "dx_cap_ft", "dx_eir_ft", "chiller_cap_ft", "chiller_eir_ft", "chiller_eir_fplr",
  "heating_cap_ft", "heat_cap_ft", "heating_eir_ft", "heat_eir_ft", "defrost_eir_ft",
  "plf_fplr", "eir_fplr", "part_load_fraction", "efficiency_fplr", "boiler_eff_fplr",
  "cap_ratio", "eir_ratio", "eir_plr_ratio", "eff_ratio", "plf",
  ...Array.from({ length: MAX_COOLING_STAGES }, (_, i) => i + 1).flatMap((stage) =>
    (["cooling", ...DEHUMIDIFICATION_MODES] as const).flatMap((mode) =>
      (["total_capacity", "sensible_capacity"] as const).map((quantity) => coolingCapacityCurveKey(stage, quantity, mode)))),
]);
/** Also as the curve editor writes them: `cap_f_t` is `cap_ft`. */
const showsConditioning = (name: string): boolean => CONDITIONING_CURVES.has(name.toLowerCase().replace("_f_", "_f"));

type Connector = PartTypeDefinition["connectors"][number];
const streamOf = (c: Connector): string => String(c.systemKind ?? "").toLowerCase();
const isAir = (c: Connector): boolean => c.domain === "duct" || /_air$/.test(streamOf(c));

/** The streams that don't just pass through, each with the way it goes, if the connector says. */
function endingStreams(connectors: readonly Connector[]): ReadonlyMap<string, "in" | "out" | undefined> {
  const byStream = new Map<string, Connector[]>();
  for (const c of connectors) if (c.role !== "passthrough") byStream.set(streamOf(c), [...(byStream.get(streamOf(c)) ?? []), c]);
  const ending = new Map<string, "in" | "out" | undefined>();
  for (const [stream, ports] of byStream) {
    const ways = new Set(ports.map((c) => (c.flowDirection === "in" || c.flowDirection === "out" ? c.flowDirection : undefined)));
    const [way] = ways;
    // Two openings on one stream that don't both go the same way are its two ends.
    if (ports.length === 1 || (ways.size === 1 && way !== undefined)) ending.set(stream, way);
  }
  return ending;
}

export function equipmentEvidence(part: PartInstance, def: PartTypeDefinition): EquipmentEvidence {
  const sections = def.sections ?? [];
  const states = (what: RegExp): boolean => {
    const names = new Set([...Object.keys(part.values), ...Object.keys(def.typeValues), ...[...def.typeParams, ...def.instanceParams].map((p) => p.name)]);
    const positive = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
    return [...names].some((n) => what.test(n) && positive(part.values[n] ?? paramValue(def, part.values, n))) ||
      sections.some((s) => Object.entries(s.params ?? {}).some(([n, v]) => what.test(n) && positive(v)));
  };
  const hasRole = (what: RegExp): boolean => sections.some((s) => what.test(s.role.toLowerCase()));
  const curves = Object.entries(def.curves ?? {});
  const conditions = curves.some(([name, c]) => showsConditioning(name) || (typeof c !== "string" && showsConditioning(c.dependentVar)));
  if (hasRole(CONDITIONING_ROLE) || states(CONDITIONING_RATING) || conditions) return "works";

  const air = def.connectors.filter(isAir);
  if (air.length > 0 && air.every((c) => /^(?:exhaust|relief)_air$/.test(streamOf(c)))) return "exhausts";
  if (hasRole(MOVING_ROLE)) return "works";
  // A diffuser, a grille and a duct piece carry a unit's air and can state its flow.
  const carriesOnly = def.category === "air_terminal" || def.category === "duct_accessory" || def.category === "pipe_accessory";
  const ending = endingStreams(air);
  const outdoor = ["outside_air", "outdoor_air"].find((s) => ending.has(s));
  if (!carriesOnly && (
    (ending.has("supply_air") && ending.get("supply_air") !== "in") ||
    (ending.has("return_air") && ending.get("return_air") !== "out") ||
    (outdoor !== undefined && ending.get(outdoor) !== "out") ||
    // Water comes in as one stream and leaves as another.
    [...endingStreams(def.connectors.filter((c) => c.domain === "pipe")).keys()].filter((s) => WATER.test(s)).length > 1
  )) return "works";
  if (air.length === 0 && states(MOVING_RATING)) return carriesOnly ? "passes" : "works";
  if (curves.length > 0 && !carriesOnly) return "other_curve";
  return air.length > 0 ? "passes" : "none";
}

/** The equipment words a type name can end in: the "unit" of "Rooftop unit", never the "curb" of "Rooftop unit curb". */
const EQUIPMENT_NOUN = /(?:^|[^a-z])(?:units?|chillers?|boilers?|cooling tower|condenser tower|fluid cooler|(?:buffer|storage|water) tank|thermal storage|pump|air handler|air handling|fan coil|terminal|(?:vav|volume|terminal|powered) box|conditioner|dehumidifier|recovery ventilator|outdoor air system|split system|(?:mini|ducted|ductless) split|vrf indoor|rooftop|four pipe|vav|ahu|rtu|doas|mau|erv|hrv|fcu|ptac|pthp|vtac|vpak)$/;

/** A part that only belongs to a unit, as all the words after a dash or comma: the "curb" of "RTU - roof curb", not of "Rooftop unit, with curb". */
const ACCESSORY = /^(?!(?:with|without|including|less|no|on)\b)(?:[a-z]+ ){0,2}(?:curb|curb adapter|base|pad|rail|stand|support|hanger|bracket|isolator|connector|pan|flue|sleeve|saddle)s?$/;

/**
 * Whether a type's family name says the part is itself equipment. It reads the
 * last words before a comma, a dash or a "for", less any size: "Fan coil, 2
 * ton" is a fan coil, "Curb for rooftop unit" is a curb, and so is "RTU - curb".
 */
export function namesEquipment(familyName: string): boolean {
  const [first = "", ...rest] = familyName.toLowerCase().replace(/^\s*\([^)]*\)\s*/, "").split(/\s*[,;:(]|\s+[-–—]\s+/);
  const unsized = (words: string): string => words.replace(/[_-]+/g, " ").replace(/(?:^|\s+)(?:[a-z]*\d\S*|tons?|cfm|mbh|btuh?|kw|in\.?)(?=\s|$)/g, "").trim();
  if (rest.some((words) => ACCESSORY.test(unsized(words)))) return false;
  const [head = ""] = first.split(/\s+(?:for|under|on|at|to|with)\s+|\s+w\//);
  return EQUIPMENT_NOUN.test(unsized(head));
}
