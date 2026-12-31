// SPDX-License-Identifier: Apache-2.0
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";

export type FpDeviceKind = "sprinkler" | "suppression";

export function fpDeviceService(base: PartTypeDefinition) {
  const inlet = base.connectors[0];
  if (base.category !== "pipe_accessory" || base.connectors.length !== 1 || !inlet ||
      inlet.id !== "inlet" || inlet.domain !== "pipe" || inlet.role !== "load" || inlet.flowDirection !== "in") return null;
  const service = inlet.systemKind;
  return service === "fire_protection_wet" || service === "fire_protection_dry" ? service : null;
}

/** Declare only authored ratings. Part parameters store K in US gpm per root psi and pressure in psi. */
export function fpDeviceType(base: PartTypeDefinition, kind: FpDeviceKind, k?: Measure, pressure?: Measure): PartTypeDefinition {
  if (kind !== "sprinkler" && kind !== "suppression") throw Error("Unknown device kind");
  if (!fpDeviceService(base)) throw Error("Expected FP inlet");
  // A library head already says what it is and only lacks its ratings. Any other earlier declaration still refuses below.
  const [said, ...more] = base.typeParams.filter(p => p.name === "fp_device_kind");
  const declared = said?.kind === "text" && !said.formula && more.length === 0 && base.typeValues.fp_device_kind === kind;
  const { fp_device_kind: _said, ...values } = base.typeValues;
  if (declared) base = { ...base, typeParams: base.typeParams.filter(p => p !== said), typeValues: values };
  const typeParams = [...base.typeParams];
  const typeValues: Record<string, PartTypeDefinition["typeValues"][string]> = { ...base.typeValues, fp_device_kind: kind };
  const fields = [["fp_k_gpm_sqrt_psi", "K-factor", k], ["fp_min_psi", "Minimum pressure", pressure]] as const;
  const names = new Set<string>(["fp_device_kind", ...fields.map(f => f[0])]);
  if ([...typeParams, ...base.instanceParams].some(p => names.has(p.name)) ||
      Object.keys(base.typeValues).some(n => names.has(n))) throw Error("Duplicate device parameters");
  typeParams.push({ name: "fp_device_kind", label: "Device kind", kind: "text", required: true });
  for (const [name, label, rating] of fields) {
    if (rating === undefined) continue;
    if (rating.kind !== (name === "fp_min_psi" ? "pressure" : "k_factor")) throw Error("Invalid " + label);
    const unit = name === "fp_min_psi" ? "psi" : "gpm/psi^0.5";
    const value = measureIn(rating, unit);
    if (!Number.isFinite(value) || value <= 0) throw Error("Invalid " + label);
    typeParams.push({ name, label, kind: "number", unit });
    typeValues[name] = value;
  }
  return { ...base, typeParams, typeValues };
}
