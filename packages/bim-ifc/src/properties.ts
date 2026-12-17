import { BASELINE_PARAMETER_SETS } from "@permitzip/bim-library";
import { paramUnitBinding, type ParamDef, type ParameterIfc, type Registry } from "@permitzip/bim-kernel";
import { parameterUnit, LEGACY_PARAM_UNITS, PARAM_UNIT_BINDINGS } from "@permitzip/bim-units";
import { $, int, list, real, str, typed, type StepGraph, type StepRef, type StepValue } from "./step";
import { measureOf, type UnitSet } from "./units";

/**
 * Where each parameter goes in IFC (KERNEL-FOUNDATION §3.2): the registry's
 * own fields with an `ifc` home (built-in, firm, project and pack fields),
 * then the built-in baseline parameter sets. A parameter with no home is
 * written in `MutinyBIM_Parameters`, never under a reserved `Pset_`/`Qto_`
 * name of our own.
 */

export interface ParameterHome {
  /** The parameter key (`elec.voltage`, `load.dfu`, `firm:acme.hood_id`). */
  readonly key: string;
  /** Other keys naming the same parameter (`param.voltage`). */
  readonly aliases?: readonly string[];
  readonly ifc: ParameterIfc;
}

export const UNMAPPED_PARAMETER_SET = "MutinyBIM_Parameters";
/** Explicit public exchange fields only. A connector may also carry private project inputs. */
export const CONNECTOR_SET = "MutinyBIM_Connector";
export const CONNECTOR_KIND = "Kind";
export const RATED_VOLTAGES = "electrical.rated_voltages";

export class ParameterHomes {
  private readonly byKey = new Map<string, ParameterIfc>();

  constructor(homes: readonly ParameterHome[]) {
    for (const h of homes) {
      for (const k of [h.key, ...(h.aliases ?? [])]) {
        if (!this.byKey.has(k)) this.byKey.set(k, h.ifc);
      }
    }
  }

  /** The home of the first key that has one. */
  find(keys: readonly string[]): ParameterIfc | null {
    for (const k of keys) {
      const home = this.byKey.get(k);
      if (home) return home;
    }
    return null;
  }
}

/** Every registry field that names an IFC home, under its key, its aliases and the part parameter it is stored as. */
export function registryParameterHomes(registry: Registry): ParameterHome[] {
  const out: ParameterHome[] = [];
  const seen = new Set<string>();
  for (const cls of registry.listClasses({ includeAbstract: true })) {
    for (const f of registry.fieldsFor(cls.id)) {
      if (!f.ifc || seen.has(`${cls.id}|${f.path}`)) continue;
      seen.add(`${cls.id}|${f.path}`);
      const stored = f.writer.kind === "parameter" ? [`param.${f.writer.name}`] : [];
      out.push({ key: f.key ?? f.path, aliases: [f.path, ...(f.aliases ?? []), ...stored], ifc: f.ifc });
    }
  }
  return out;
}

/** The built-in baseline sets' homes (bim-library), under each parameter's key and its stored part parameter. */
export function baselineParameterHomes(): ParameterHome[] {
  return BASELINE_PARAMETER_SETS.flatMap((set) => [
    ...set.parameters.map((p) => ({ key: p.field.key, aliases: p.field.storage.kind === "parameter" ? [`param.${p.field.storage.name}`] : [], ifc: p.ifc })),
    ...set.provided.map((p) => ({ key: p.key, ifc: p.ifc })),
  ]);
}

/** A part parameter as a built-in baseline set stores it: what a value found at that set's IFC home is a value of. */
export type HomedPartParameter = Pick<ParamDef, "name" | "label" | "kind" | "unit">;

let baselinePartParameters: Map<string, HomedPartParameter> | null = null;

/**
 * The part parameter the built-in baseline sets write to a set and property (or quantity), or null when none does:
 * the way back from a standard home to the parameter, for a value with no key beside it. A quantity is a number in
 * the unit the set stores it in, under the part parameter's own unit name where it has one.
 */
export function baselinePartParameter(set: string, property: string): HomedPartParameter | null {
  if (!baselinePartParameters) {
    baselinePartParameters = new Map();
    for (const { field, ifc } of BASELINE_PARAMETER_SETS.flatMap((s) => s.parameters)) {
      if (field.storage.kind !== "parameter") continue;
      const place = "qto" in ifc ? `${ifc.qto}\n${ifc.quantity}` : `${ifc.pset}\n${ifc.property}`;
      const { name } = field.storage;
      let parameter: HomedPartParameter | null = null;
      if (field.valueType === "quantity") {
        const unit = LEGACY_PARAM_UNITS.find((u) => PARAM_UNIT_BINDINGS[u].unit === field.unit) ?? field.unit;
        parameter = { name, label: field.label, kind: "number", ...(unit !== undefined ? { unit } : {}) };
      } else if (field.valueType === "boolean" || field.valueType === "text") parameter = { name, label: field.label, kind: field.valueType };
      if (parameter && !baselinePartParameters.has(place)) baselinePartParameters.set(place, parameter);
    }
  }
  return baselinePartParameters.get(`${set}\n${property}`) ?? null;
}

/** Whether a parameter definition is the one a baseline home gives back: its name, label, kind and the unit it stores. */
export function isHomedPartParameter(homed: HomedPartParameter | null, p: Pick<ParamDef, "name" | "label" | "kind" | "unit">): boolean {
  return homed !== null && homed.name === p.name && homed.label === p.label && homed.kind === p.kind && paramUnitBinding(parameterUnit(homed))?.unit === paramUnitBinding(parameterUnit(p))?.unit;
}

/** One value on its way to a property or quantity set. */
export type PropertyInput =
  | {
      readonly kind: "number";
      readonly name: string;
      readonly value: number;
      readonly unit?: string;
      readonly measure?: "IFCPOSITIVELENGTHMEASURE" | "IFCNONNEGATIVELENGTHMEASURE" | "IFCRATIOMEASURE" | "IFCNORMALISEDRATIOMEASURE" | "IFCPOSITIVERATIOMEASURE" | "IFCCOUNTMEASURE";
      /** Written as an IfcPropertyBoundedValue with this value as its set point and no bounds, where the standard set defines a bounded value. */
      readonly bounded?: boolean;
    }
  | { readonly kind: "text"; readonly name: string; readonly value: string }
  | { readonly kind: "bool"; readonly name: string; readonly value: boolean }
  /** Written as an IfcPropertyEnumeratedValue: the values a standard set's enumeration names (`ConductorFunction`), as labels. */
  | { readonly kind: "enum"; readonly name: string; readonly values: readonly string[] };

/** Values grouped by the set they land in, for one object. */
export class PropertyBag {
  readonly psets = new Map<string, Map<string, PropertyInput>>();
  readonly qtos = new Map<string, Map<string, PropertyInput & { readonly kind: "number" }>>();

  /**
   * Put a value in its home, or `fallbackSet` under its name. A later value of the same set and name wins, unless `fallbackKey`
   * is given: then a value whose name is taken in `fallbackSet` goes under the first free `name [fallbackKey]`, `name [fallbackKey] 2`, …
   * Answers where it went.
   */
  put(home: ParameterIfc | null, input: PropertyInput, fallbackSet = UNMAPPED_PARAMETER_SET, fallbackKey?: string): { readonly set: string; readonly name: string } {
    if (home && "qto" in home && input.kind === "number") {
      this.qto(home.qto).set(home.quantity, { ...input, name: home.quantity });
      return { set: home.qto, name: home.quantity };
    }
    if (home && "pset" in home) {
      this.pset(home.pset).set(home.property, { ...input, name: home.property });
      return { set: home.pset, name: home.property };
    }
    const values = this.pset(fallbackSet);
    let name = input.name;
    if (fallbackKey !== undefined) for (let n = 1; values.has(name); n++) name = `${input.name} [${fallbackKey}]${n > 1 ? ` ${n}` : ""}`;
    values.set(name, { ...input, name });
    return { set: fallbackSet, name };
  }

  set(setName: string, input: PropertyInput): void {
    this.pset(setName).set(input.name, input);
  }

  quantity(setName: string, input: PropertyInput & { readonly kind: "number" }): void {
    this.qto(setName).set(input.name, input);
  }

  get empty(): boolean {
    return this.psets.size === 0 && this.qtos.size === 0;
  }

  private pset(name: string): Map<string, PropertyInput> {
    let m = this.psets.get(name);
    if (!m) this.psets.set(name, (m = new Map()));
    return m;
  }

  private qto(name: string): Map<string, PropertyInput & { readonly kind: "number" }> {
    let m = this.qtos.get(name);
    if (!m) this.qtos.set(name, (m = new Map()));
    return m;
  }
}

const LABEL_MAX = 255;

const COUNT_MEASURE = "IFCCOUNTMEASURE";

/**
 * A count as the whole number it is, or null when it isn't one. IfcCountMeasure is an INTEGER in IFC 4.3 (it was a
 * number in IFC 4), so a count is written without a decimal point, and one that isn't whole can't be written as a
 * count at all. Nor can one too large to be exact (past 2^53): it is written as the real it is.
 */
function wholeCount(value: number): number | null {
  const whole = Math.round(value);
  return Number.isSafeInteger(whole) && Math.abs(value - whole) < 1e-9 ? whole + 0 : null;
}

function nominal(units: UnitSet, input: Exclude<PropertyInput, { readonly kind: "enum" }>): StepValue {
  switch (input.kind) {
    case "number": {
      const m = measureOf(input.value, input.unit);
      units.note(m.unitType);
      const measure = input.measure ?? m.measure;
      if (measure === COUNT_MEASURE) {
        // A whole count is an integer; one that isn't keeps its value as a plain real instead of being rounded.
        const whole = wholeCount(m.value);
        return whole === null ? typed("IFCREAL", real(m.value)) : typed(COUNT_MEASURE, int(whole));
      }
      return typed(measure, real(m.value));
    }
    case "bool":
      return typed("IFCBOOLEAN", { bool: input.value });
    case "text":
      return input.value.length <= LABEL_MAX ? typed("IFCLABEL", str(input.value)) : typed("IFCTEXT", str(input.value));
  }
}

const QUANTITY_OF_MEASURE: Readonly<Record<string, { readonly entity: string }>> = {
  IFCLENGTHMEASURE: { entity: "IFCQUANTITYLENGTH" },
  IFCAREAMEASURE: { entity: "IFCQUANTITYAREA" },
  IFCVOLUMEMEASURE: { entity: "IFCQUANTITYVOLUME" },
  IFCMASSMEASURE: { entity: "IFCQUANTITYWEIGHT" },
  IFCCOUNTMEASURE: { entity: "IFCQUANTITYCOUNT" },
  IFCTIMEMEASURE: { entity: "IFCQUANTITYTIME" },
};

function quantityEntity(g: StepGraph, units: UnitSet, q: PropertyInput & { readonly kind: "number" }): StepRef {
  const m = measureOf(q.value, q.unit);
  const known = QUANTITY_OF_MEASURE[m.measure];
  units.note(m.unitType);
  if (known && m.measure !== COUNT_MEASURE) return g.add(known.entity, [str(q.name), $, $, real(m.value), $]);
  // IfcQuantityCount's value is an integer, and not below zero; a count that isn't whole is written as a number below
  // instead of being rounded, and so is a negative one.
  const whole = known ? wholeCount(m.value) : null;
  if (known && whole !== null && whole >= 0) return g.add(known.entity, [str(q.name), $, $, int(whole), $]);
  // IfcQuantityNumber (new in 4.3): a code's own units (fixture units) and any other number, in the project unit of its type.
  return g.add("IFCQUANTITYNUMBER", [str(q.name), $, $, real(m.value), $]);
}

export interface WrittenSet {
  readonly name: string;
  readonly ref: StepRef;
}

/** Write a bag's property and quantity sets, sorted by name, each property sorted by name. `guidOf` names each set's GlobalId. */
export function writeSets(g: StepGraph, units: UnitSet, bag: PropertyBag, guidOf: (setName: string) => string): WrittenSet[] {
  const out: WrittenSet[] = [];
  for (const [name, props] of [...bag.psets].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const items = [...props.values()]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((p) =>
        p.kind === "enum"
          ? g.add("IFCPROPERTYENUMERATEDVALUE", [str(p.name), $, list(p.values.map((v) => typed("IFCLABEL", str(v)))), $])
          : p.kind === "number" && p.bounded
            ? g.add("IFCPROPERTYBOUNDEDVALUE", [str(p.name), $, $, $, $, nominal(units, p)])
            : g.add("IFCPROPERTYSINGLEVALUE", [str(p.name), $, nominal(units, p), $]),
      );
    out.push({ name, ref: g.add("IFCPROPERTYSET", [str(guidOf(name)), $, str(name), $, list(items)]) });
  }
  for (const [name, qs] of [...bag.qtos].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const items = [...qs.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((q) => quantityEntity(g, units, q));
    out.push({ name, ref: g.add("IFCELEMENTQUANTITY", [str(guidOf(name)), $, str(name), $, $, list(items)]) });
  }
  return out;
}
