// SPDX-License-Identifier: Apache-2.0
import { connectorFieldUnitBinding, type Kind, type UnitBinding, type UnitCode } from "@permitzip/bim-units";
import { unitSystemOf } from "../display-units";
import { checkParamValue, paramValue, partTypeIssues, parameterOfParamDef, resolveConnectors, type ParamDef, type PartTypeDefinition } from "../parts";
import { systemRules } from "../routing/rules";
import { elementsOfKind } from "../store";
import type { ModelState, ParamValue } from "../types";

/** A type parameter change to try before saving it. */
export interface TypeChangeImpactSpec {
  /** The part type's id. */
  readonly typeId: string;
  /** Type parameter values to try, by name; `null` goes back to the parameter's default. */
  readonly values: Readonly<Record<string, string | number | boolean | null>>;
}

/** One value a placed part would read differently: a parameter, or a numeric connector field. */
export interface TypeChangeValue {
  /** A parameter name, or `connector:<id>.<field>` for a resolved connector's number (its size or rating). */
  readonly name: string;
  readonly label: string;
  /** For a number with a unit: the quantity it measures. */
  readonly kind?: Kind;
  /** For a number with a unit: the unit `before` and `after` are in, as the model stores them (a parameter's stored unit, or a connector field's stored unit). */
  readonly unit?: UnitCode;
  /** Exactly as the part reads it, unrounded. */
  readonly before: string | number | boolean | null;
  readonly after: string | number | boolean | null;
}

export interface TypeChangeInstance {
  readonly partId: string;
  readonly mark: string | null;
  readonly levelId: string;
  readonly changes: readonly TypeChangeValue[];
}

/** Every placed part of the type: those that would read a value differently, and those that would read the same. */
export interface TypeChangeImpact {
  readonly typeId: string;
  readonly typeName: string;
  readonly instanceCount: number;
  readonly changed: readonly TypeChangeInstance[];
  readonly unchanged: readonly { readonly partId: string; readonly mark: string | null; readonly levelId: string }[];
}

type Read = { readonly label: string; readonly value: string | number | boolean | null; readonly unit?: UnitBinding };

/** A parameter's quantity and stored unit; none for text, choices, booleans and plain numbers. */
function paramUnit(p: ParamDef): UnitBinding | undefined {
  const q = parameterOfParamDef(p, "type");
  return q.valueType === "quantity" && q.kind && q.storedUnit && q.kind !== "dimensionless" ? { kind: q.kind, unit: q.storedUnit } : undefined;
}

/** The unit of a resolved connector's numeric field: fixed field units or the system's flow unit. */
function connectorUnit(field: string, systemKind: string): UnitBinding | undefined {
  return connectorFieldUnitBinding(field, systemRules(systemKind).flowUnit);
}

/** What one placed part reads: every parameter, and every number on its resolved connectors. */
function reads(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>): Map<string, Read> {
  const out = new Map<string, Read>();
  for (const p of [...def.typeParams, ...def.instanceParams]) {
    if (out.has(p.name)) continue;
    const v = paramValue(def, values, p.name);
    const unit = typeof v === "number" ? paramUnit(p) : undefined;
    out.set(p.name, { label: p.label, value: v ?? null, ...(unit ? { unit } : {}) });
  }
  // A failed formula cannot establish that the affected connectors stayed unchanged.
  for (const c of resolveConnectors(def, values)) {
    for (const [field, v] of Object.entries(c)) {
      if (typeof v !== "number") continue;
      // Compared and returned unrounded: a change smaller than any rounding is still a change.
      const unit = connectorUnit(field, c.systemKind);
      out.set(`connector:${c.id}.${field}`, { label: `${c.label} ${field}`, value: v, ...(unit ? { unit } : {}) });
    }
  }
  return out;
}

/**
 * Before changing a part type's values: every placed part of the type, with each parameter and
 * connector number it would read differently, and the parts that would read the same. Reads the
 * model only. Refuses an unknown name, an instance parameter, a formula parameter and a value
 * the parameter doesn't take.
 */
export function previewTypeChangeImpact(model: Pick<ModelState, "elements"> & Partial<Pick<ModelState, "settings">>, spec: TypeChangeImpactSpec, caller = "previewTypeChangeImpact"): TypeChangeImpact {
  const type = model.elements[spec.typeId];
  if (!type || type.kind !== "part_type") throw new Error(`${caller}: there is no part type ${spec.typeId} in the model. Pass a part_type id (a placed part's typeId).`);
  const def = type.definition;
  const keys = Object.keys(spec.values);
  if (keys.length === 0) throw new Error(`${caller}: give at least one type parameter value to try.`);
  const typeValues: Record<string, ParamValue> = { ...def.typeValues };
  for (const key of keys) {
    const p = def.typeParams.find((q) => q.name === key);
    if (!p) {
      const instance = def.instanceParams.some((q) => q.name === key);
      throw new Error(`${caller}: ${key} ${instance ? "is set on each part, not on the type" : "isn't a parameter of " + def.typeName}. Try one of its type parameters: ${def.typeParams.filter((q) => !q.formula).map((q) => q.name).join(", ") || "(none)"}.`);
    }
    if (p.formula) throw new Error(`${caller}: ${p.label} comes from its formula; change the parameters it reads instead.`);
    const v = spec.values[key];
    if (v === null || v === undefined) {
      delete typeValues[key];
      continue;
    }
    const why = checkParamValue(p, v);
    if (why) throw new Error(`${caller}: ${p.label}: ${why}.`);
    typeValues[key] = v;
  }
  const after: PartTypeDefinition = { ...def, typeValues };
  const first = partTypeIssues(after, unitSystemOf(model))[0];
  if (first) throw new Error(`${caller}: ${after.typeName}: ${first.message}`);
  const changed: TypeChangeInstance[] = [];
  const unchanged: { partId: string; mark: string | null; levelId: string }[] = [];
  const placed = elementsOfKind(model.elements, "part")
    .filter((part) => part.typeId === spec.typeId)
    .sort((a, b) => (a.mark ?? a.id).localeCompare(b.mark ?? b.id) || a.id.localeCompare(b.id));
  for (const part of placed) {
    const was = reads(def, part.values);
    const now = reads(after, part.values);
    const changes: TypeChangeValue[] = [];
    for (const [name, b] of was) {
      const a = now.get(name);
      if (!a || a.value === b.value) continue;
      const unit = b.unit ?? a.unit;
      changes.push({ name, label: b.label, ...(unit ? { kind: unit.kind, unit: unit.unit } : {}), before: b.value, after: a.value });
    }
    const row = { partId: part.id, mark: part.mark ?? null, levelId: part.levelId };
    if (changes.length > 0) changed.push({ ...row, changes });
    else unchanged.push(row);
  }
  return { typeId: spec.typeId, typeName: `${def.familyName} ${def.typeName}`, instanceCount: placed.length, changed, unchanged };
}
