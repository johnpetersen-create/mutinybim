import { convert, parameterUnit, isLegacyParamUnit, isUnitCode, UnitError, type UnitCode } from "@permitzip/bim-units";
import { builtinPartTypes, supersededBuiltinPartTypes } from "../library/builtin";
import { PARAM_NAME } from "../part-dim";
import { checkParamValue, PARAM_TEXT_DEFAULT_MAX, paramUnitBinding, type ParamDef, type PartCategory } from "../parts";
import type { ParamValue } from "../types";
import type { ImportProduct, ImportValue, ImportValueSets } from "./types";

/**
 * A part type's parameters and their values, read from what the file names a
 * parameter for (`ImportProduct.typeValues` and `ownValues`). A definition
 * comes from the name, kind and unit the file gives; its choices, limits and
 * default from the built-in part type of the same name, when the add-on that
 * ships it is installed. A number is converted from the unit the file settles
 * to the unit the parameter stores; one whose unit the file doesn't settle is
 * not stored. Nothing here guesses a parameter from a property's name.
 */

/** The most parameters one list of a part type holds (`partTypeDefinitionSchema`). */
const PARAMS_MAX = 80;
const LABEL_MAX = 80;

/** Why values weren't brought in, each counted. */
export interface ValuesLeft {
  /** Numbers whose unit the file doesn't settle, or settles as a unit of another kind. */
  noUnit: number;
  /** Values the file names no parameter for. */
  unnamed: number;
  /** Values that don't fit the parameter the file names for them. */
  misfit: number;
}

export interface ReadParameters {
  readonly params: readonly ParamDef[];
  readonly values: Readonly<Record<string, ParamValue>>;
}

/** A float's conversion noise taken off: twelve figures hold every number a person types. */
const tidy = (n: number): number => Number(n.toPrecision(12)) + 0;

/** The unit a parameter of this kind stores its number in, or null when its definition names a unit nothing knows. */
function storedUnit(kind: string, unit: string | undefined): UnitCode | null {
  if (kind === "length") return "mm";
  if (kind === "angle") return "deg";
  return paramUnitBinding(unit)?.unit ?? null;
}

/** The definition the file gives for a value's parameter, or null when it isn't one a part type can hold. */
function definitionOf(v: ImportValue): ParamDef | null {
  const { name, kind, unit, label } = v.parameter;
  if (!PARAM_NAME.test(name)) return null;
  const text = (label ?? v.property).trim().slice(0, LABEL_MAX) || name;
  switch (kind) {
    case "number": {
      if (unit !== undefined && !isLegacyParamUnit(unit) && !isUnitCode(unit)) return null;
      return { name, label: text, kind, ...(unit !== undefined ? { unit } : {}) };
    }
    case "length":
    case "angle":
      // Only a number parameter carries a unit code; a length is millimetres and an angle degrees whatever the file says.
      return { name, label: text, kind, ...(unit !== undefined && isLegacyParamUnit(unit) ? { unit } : {}) };
    case "text":
    case "material":
    case "boolean":
    case "choice":
      return { name, label: text, kind };
    default:
      return null;
  }
}

type Stored = { readonly value: ParamValue } | { readonly left: keyof ValuesLeft };
const MISFIT: Stored = { left: "misfit" };
const NO_UNIT: Stored = { left: "noUnit" };

/** The value as the parameter stores it, or which count it falls under when it can't be. */
function storedValue(def: ParamDef, v: ImportValue): Stored {
  switch (def.kind) {
    case "number":
    case "length":
    case "angle": {
      if (typeof v.value !== "number" || !Number.isFinite(v.value)) return MISFIT;
      const to = storedUnit(def.kind, parameterUnit(def));
      if (!to) return MISFIT;
      if (v.unit === undefined || !isUnitCode(v.unit)) return NO_UNIT;
      if (v.unit === to) return { value: v.value };
      // Only between units that measure the same kind of thing: watts and volt-amperes share a dimension and are not each other.
      try {
        return { value: tidy(convert(v.value, v.unit, to)) };
      } catch (err) {
        if (err instanceof UnitError) return NO_UNIT;
        throw err;
      }
    }
    case "boolean":
      return typeof v.value === "boolean" ? { value: v.value } : MISFIT;
    case "text":
    case "material":
    case "choice":
      return typeof v.value === "string" && v.value.length <= PARAM_TEXT_DEFAULT_MAX ? { value: v.value } : MISFIT;
  }
}

/** Whether two definitions are the same parameter: its name, its kind and the unit it stores. */
function sameParameter(a: ParamDef, b: ParamDef): boolean {
  return a.name === b.name && a.kind === b.kind && storedUnit(a.kind, parameterUnit(a)) === storedUnit(b.kind, parameterUnit(b));
}

/**
 * The built-in definition of a parameter of that name on the part types called `typeName` in a category, when every
 * such type that has the parameter defines it alike. Null: no installed type of that name has it, or they differ.
 */
export type LibraryParameters = (name: string) => ParamDef | null;

export function libraryParameters(category: PartCategory, typeName: string): LibraryParameters {
  let found: Map<string, ParamDef | null> | null = null;
  return (name) => {
    if (!found) {
      found = new Map();
      for (const entry of [...builtinPartTypes(), ...supersededBuiltinPartTypes()]) {
        const def = entry.definition;
        if (def.typeName !== typeName || def.category !== category) continue;
        for (const p of [...def.typeParams, ...def.instanceParams]) {
          const had = found.get(p.name);
          if (had === undefined) found.set(p.name, p);
          else if (had !== null && JSON.stringify(had) !== JSON.stringify(p)) found.set(p.name, null);
        }
      }
    }
    return found.get(name) ?? null;
  };
}

/**
 * The file's definition with what the built-in one adds: its choices, limits and default, each kept only while the
 * value in hand still fits. A choice with no built-in choices to offer is kept as text, so its value stays.
 */
function withLibrary(def: ParamDef, value: ParamValue, library: LibraryParameters): ParamDef {
  const known = library(def.name);
  const same = known && !known.formula && sameParameter(known, def) ? known : null;
  if (def.kind === "choice" && !(same?.choices && typeof value === "string" && same.choices.includes(value))) return { name: def.name, label: def.label, kind: "text" };
  if (!same) return def;
  let out: ParamDef = def;
  const tryWith = (extra: Partial<ParamDef>) => {
    const next = { ...out, ...extra };
    if (checkParamValue(next, value) === null && (next.default === undefined || checkParamValue(next, next.default) === null)) out = next;
  };
  if (same.choices) tryWith({ choices: same.choices });
  if (same.min !== undefined) tryWith({ min: same.min });
  if (same.max !== undefined) tryWith({ max: same.max });
  if (same.default !== undefined) tryWith({ default: same.default });
  return out;
}

/**
 * The parameters and values one object's sets give. `taken` are names already used by the other list of the same
 * type (a parameter is a type's or an instance's, never both): a value under one of them is counted as a misfit.
 */
export function readParameters(sets: ImportValueSets | null | undefined, library: LibraryParameters, taken: ReadonlySet<string>, left: ValuesLeft): ReadParameters {
  const params: ParamDef[] = [];
  const values: Record<string, ParamValue> = {};
  if (!sets) return { params, values };
  left.unnamed += sets.unnamed;
  const seen = new Set<string>();
  for (const v of sets.values) {
    const base = definitionOf(v);
    if (!base || taken.has(base.name) || seen.has(base.name) || params.length >= PARAMS_MAX) {
      left.misfit += 1;
      continue;
    }
    const stored = storedValue(base, v);
    if ("left" in stored) {
      left[stored.left] += 1;
      continue;
    }
    seen.add(base.name);
    params.push(withLibrary(base, stored.value, library));
    values[base.name] = stored.value;
  }
  return { params, values };
}

/**
 * The instance parameters of a type, from every product of it: a parameter one of them has a value for is the
 * type's, so each can hold its own value. The first definition met of a name stands. Counts what none could keep.
 */
export function instanceParameters(products: readonly ImportProduct[], library: LibraryParameters, taken: ReadonlySet<string>, left: ValuesLeft): ParamDef[] {
  const params: ParamDef[] = [];
  const at = new Map<string, number>();
  for (const product of products) {
    const own = product.ownValues;
    if (!own) continue;
    left.unnamed += own.unnamed;
    for (const v of own.values) {
      const base = definitionOf(v);
      if (!base || taken.has(base.name)) {
        left.misfit += 1;
        continue;
      }
      const i = at.get(base.name);
      const had = i === undefined ? undefined : params[i];
      if (had ? !sameParameter(had, base) && !(had.kind === "text" && base.kind === "choice") : params.length >= PARAMS_MAX) {
        left.misfit += 1;
        continue;
      }
      const stored = storedValue(base, v);
      if ("left" in stored) {
        left[stored.left] += 1;
        continue;
      }
      if (i === undefined) {
        at.set(base.name, params.length);
        params.push(withLibrary(base, stored.value, library));
      } else if (had && checkParamValue(had, stored.value) !== null) {
        // A later product's value the built-in limits don't take: the limits go, the value stays.
        params[i] = had.kind === "choice" ? { name: had.name, label: had.label, kind: "text" } : { name: had.name, label: had.label, kind: had.kind, ...(had.unit !== undefined ? { unit: had.unit } : {}) };
      }
    }
  }
  return params;
}

/** One product's own values, for the instance parameters its type holds. What the type can't hold is left out (and was counted when the type was read). */
export function instanceValues(product: ImportProduct, params: readonly ParamDef[]): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {};
  if (!product.ownValues || params.length === 0) return out;
  // Names already given a value, kept apart from `out`: a parameter may be named like something every object has.
  const have = new Set<string>();
  for (const v of product.ownValues.values) {
    const def = params.find((p) => p.name === v.parameter.name);
    const base = def ? definitionOf(v) : null;
    if (!def || !base || have.has(def.name)) continue;
    if (!sameParameter(def, base) && !(def.kind === "text" && base.kind === "choice")) continue;
    const stored = storedValue(def, v);
    if ("value" in stored && checkParamValue(def, stored.value) === null) {
      out[def.name] = stored.value;
      have.add(def.name);
    }
  }
  return out;
}

/** What the report says, once for the whole file, of the values the file names no parameter for; null when there are none. */
export function unnamedValuesNote(values: number, types: number): string | null {
  if (values <= 0) return null;
  const one = values === 1;
  return `${values} ${one ? "value" : "values"} on ${types} ${types === 1 ? "part type" : "part types"} ${one ? "wasn't" : "weren't"} brought in as ${one ? "a parameter" : "parameters"} (the file names no parameter for ${one ? "it" : "them"}); add the ones you need to ${types === 1 ? "the type" : "the types"} by hand`;
}

/**
 * What the report says of a type's values the file names a parameter for and that still weren't brought in, or null
 * when all were. Values the file names no parameter for are not a type's failure: they are counted for the whole
 * file (`unnamedValuesNote`), so a file from another tool can't fill the report with one note per type.
 */
export function valuesLeftNote(left: ValuesLeft): string | null {
  const total = left.noUnit + left.misfit;
  if (total === 0) return null;
  const why: string[] = [];
  if (left.noUnit > 0) why.push(`${left.noUnit} ${left.noUnit === 1 ? "is a number" : "are numbers"} whose unit the file doesn't say`);
  if (left.misfit > 0) why.push(`${left.misfit} ${left.misfit === 1 ? "doesn't" : "don't"} fit the parameter the file names`);
  const one = total === 1;
  return `${total} ${one ? "value" : "values"} the file gives ${one ? "wasn't" : "weren't"} brought in as ${one ? "a parameter" : "parameters"} (${why.join("; ")}); add ${one ? "it" : "them"} to the type by hand if you need ${one ? "it" : "them"}`;
}
