// SPDX-License-Identifier: Apache-2.0
import { livePartType, paramNamed, paramValue, type BimElement, type PackParameterSet, type PartInstance } from "@permitzip/bim-kernel";
import { parseToSI } from "@permitzip/bim-units";

type Elements = Readonly<Record<string, BimElement>>;

// Use the pack registry so the inspector, schedules and scripts can set these
// independently on existing (including pinned) equipment definitions.
export const EQUIPMENT_RATING_PARAMETERS: PackParameterSet = {
  id: "electrical.equipment_ratings",
  label: "Equipment fault ratings",
  parameters: [
    { key: "electrical.device_interrupting_ka", label: "Device interrupting rating", description: "Rating of the installed interrupting device. Takes precedence over the legacy AIC field.",
      classes: ["mep.electrical_equipment"], group: "Electrical", valueType: "quantity", kind: "current", unit: "kA" },
    { key: "electrical.required_sccr_ka", label: "Required assembly SCCR", description: "Minimum assembly rating specified for the installation.",
      classes: ["mep.electrical_equipment"], group: "Electrical", valueType: "quantity", kind: "current", unit: "kA" },
    { key: "electrical.verified_sccr_ka", label: "Verified assembly SCCR", description: "Enter the assembly rating verified against the nameplate or listing for this configuration.",
      classes: ["mep.electrical_equipment"], group: "Electrical", valueType: "quantity", kind: "current", unit: "kA" },
  ],
};

function ratingA(value: unknown, bare: "kA" | "legacy"): number | null {
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") {
    const text = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(text)) n = Number(text);
    else {
      if (!/(?:k?A)(?:IC)?$/i.test(text)) return null;
      try {
        const amps = parseToSI(text.replace(/IC$/i, ""), "current");
        return Number.isFinite(amps) && amps > 0 ? amps : null;
      } catch { return null; }
    }
  } else return null;
  // A legacy bare "22" could be 22 A or 22 kA. Never infer a pass from the magnitude.
  if (bare === "legacy" && n < 1000) return null;
  const amps = bare === "kA" ? n * 1000 : n;
  return Number.isFinite(amps) && amps > 0 ? amps : null;
}

/** NEC 110.9 device interrupting capability is independent of assembly SCCR (110.10). */
export function deviceRating(elements: Elements, part: PartInstance): { amps: number | null; review: boolean } {
  const type = livePartType(elements, part);
  if (!type) return { amps: null, review: false };
  const def = type.definition;
  const selected = part.values["electrical.device_interrupting_ka"];
  if (selected != null) {
    const amps = ratingA(selected, "kA");
    return { amps, review: amps === null };
  }
  for (const name of ["aic", "kaic", "aic_rating"]) {
    const raw = paramValue(def, part.values, name);
    if (raw == null || raw === "") continue;
    const param = paramNamed(def, name);
    // Legacy transfer switches store their withstand rating in a parameter called aic.
    if (/\b(withstand|sccr)\b/i.test(param?.label ?? "")) return { amps: null, review: true };
    if (typeof raw === "number" && raw > 0 && raw < 1000) {
      // Historical numeric AIC used kA below 1,000 even on types marked A.
      // Preserve that print convention, but don't allow ambiguity to earn a pass.
      return { amps: raw * 1000, review: name !== "kaic" || param?.unit === "a" };
    }
    const amps = ratingA(raw, "legacy");
    return { amps, review: amps === null };
  }
  return { amps: null, review: false };
}

export function interruptingRatingA(elements: Elements, part: PartInstance): number | null {
  return deviceRating(elements, part).amps;
}

export function assemblyRatingKA(elements: Elements, part: PartInstance, field: "required_sccr_ka" | "verified_sccr_ka"): number | null {
  const type = livePartType(elements, part);
  if (!type) return null;
  const raw = part.values["electrical." + field] ?? paramValue(type.definition, part.values, field);
  if (typeof raw === "string" && /IC$/i.test(raw.trim())) return null;
  const amps = ratingA(raw, "kA");
  return amps === null ? null : amps / 1000;
}
