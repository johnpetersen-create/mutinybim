// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "./display-units";
import type { PartTypeDefinition } from "./parts";

/** Use a measured type parameter in schedules. Never infer dimensions from
 * free text or change the stored name, including after an author renames it. */
export function partDisplayName(def: PartTypeDefinition, units?: UnitSystem): string {
  const label = def.dimensionLabel;
  if (!label || !units || label.originalName !== def.typeName) return def.typeName;
  const param = def.typeParams.find((p) => p.name === label.parameter);
  if (param?.kind !== "length" || param.unit !== "mm") return def.typeName;
  const mm = def.typeValues[param.name] ?? param.default;
  if (typeof mm !== "number" || !Number.isFinite(mm) || mm <= 0) return def.typeName;
  const dimension = units === "metric" ? lengthText(mm, units) : `${Math.round(mm / 25.4 * 10) / 10}"`;
  return dimension + label.suffix;
}
