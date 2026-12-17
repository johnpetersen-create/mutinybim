import { formulaEngine, rowFromRecord, type CellValue, type CompiledFormula, type FormulaSchema, type FormulaType, type LookupTableSignature } from "@permitzip/bim-formula";
import { UNITS, toSI, fromSI, type Kind, type Quantity } from "@permitzip/bim-units";
import { DemandProfileError } from "./errors";
import type { DemandProfile, DemandUnit, DemandUnitGroup } from "./profile";

/**
 * Formula rules of a demand profile, on the MutinyBIM formula language
 * (`@permitzip/bim-formula`): unit-typed, checked once when the profile is
 * validated, never evaluated as code.
 *
 * A formula reads:
 * - `{total}`, `{largest}`, `{smallest}`, `{continuous}`: the line's loads, in the profile's load unit;
 * - `{units}`: the number of units (a count);
 * - `{fact.<name>}`: a fact the profile declares, in its declared unit;
 * - `loads`: the units one group at a time, `sum(loads, {value} * {count})`;
 * - the profile's tables: `lookup(<table>, {units})`.
 *
 * Its result must be the profile's calculated load (the demand unit).
 */

export type DemandFormulas = ReadonlyMap<string, CompiledFormula>;

const COUNT: FormulaType = { type: "quantity", kind: "count", unit: "ea" };
const typeOf = (m: DemandUnit): FormulaType => ({ type: "quantity", kind: m.kind, unit: m.unit });
const si = (value: number, m: DemandUnit): Quantity<Kind> => toSI(value, m.unit) as Quantity<Kind>;

function schemaOf(profile: DemandProfile): FormulaSchema {
  const load = typeOf(profile.loadUnit);
  const facts = new Map((profile.facts ?? []).map((f) => [`fact.${f.name}`, { type: typeOf(f), label: f.label }]));
  const tables = new Map<string, LookupTableSignature>((profile.tables ?? []).map((t) => [t.name, { key: typeOf(t.key), value: typeOf(t.value), match: t.match, rows: t.rows.map((r) => ({ key: si(r.key, t.key), value: si(r.value, t.value) })) }]));
  const own: Record<string, { type: FormulaType; label: string }> = {
    total: { type: load, label: "total load" },
    largest: { type: load, label: "largest unit" },
    smallest: { type: load, label: "smallest unit" },
    continuous: { type: load, label: "continuous load" },
    units: { type: COUNT, label: "number of units" },
  };
  const loads: FormulaSchema = {
    field: (path) => (path === "value" ? { type: load, label: "load of one unit" } : path === "count" ? { type: COUNT, label: "identical units" } : path === "total" ? { type: load, label: "load of the group" } : undefined),
    relationship: () => undefined,
  };
  return {
    field: (path) => own[path] ?? facts.get(path),
    relationship: (name) => (name === "loads" ? { label: "loads", target: loads } : undefined),
    table: (name) => tables.get(name),
  };
}

/** Compile every formula of a profile; problems come back in plain words with the line they are on. */
export function compileDemandFormulas(profile: DemandProfile, expressions: readonly { readonly line: string; readonly expression: string }[]): { readonly problems: string[]; readonly formulas: DemandFormulas } {
  const schema = schemaOf(profile);
  const expect = typeOf(profile.demandUnit ?? profile.loadUnit);
  const formulas = new Map<string, CompiledFormula>();
  const problems: string[] = [];
  for (const { line, expression } of expressions) {
    if (formulas.has(expression)) continue;
    const out = formulaEngine.compile(expression, schema, { expect });
    if (out.ok) formulas.set(expression, out.formula);
    else problems.push(`${line}: the formula "${expression}" can't be used: ${out.errors.map((e) => e.message).join("; ")}`);
  }
  return { problems, formulas };
}

export interface DemandFormulaInput {
  readonly profile: DemandProfile;
  readonly line: string;
  readonly list: readonly DemandUnitGroup[];
  readonly units: number;
  readonly facts: ReadonlyMap<string, number>;
}

/** One formula on one line's loads: the calculated load in the demand unit, and the worked expression as its basis. */
export function runDemandFormula(formulas: DemandFormulas, expression: string, input: DemandFormulaInput): { readonly demand: number; readonly basis: string } {
  const formula = formulas.get(expression);
  const { profile, list } = input;
  if (!formula) throw new DemandProfileError(`${input.line} of ${profile.label} has a formula that was not checked. Validate the profile first.`);
  const load = profile.loadUnit;
  const out = profile.demandUnit ?? load;
  const values: Record<string, CellValue> = {
    total: si(list.reduce((a, u) => a + u.value * u.quantity, 0), load),
    largest: si(list.reduce((a, u) => Math.max(a, u.value), 0), load),
    smallest: si(list.reduce((a, u) => Math.min(a, u.value), Number.POSITIVE_INFINITY), load),
    continuous: si(list.reduce((a, u) => a + (u.continuous ? u.value * u.quantity : 0), 0), load),
    units: input.units as Quantity<Kind>,
  };
  for (const f of profile.facts ?? []) {
    const value = input.facts.get(f.name);
    values[`fact.${f.name}`] = value === undefined ? null : si(value, f);
  }
  const row = rowFromRecord(values, { loads: list.map((u) => rowFromRecord({ value: si(u.value, load), count: u.quantity as Quantity<Kind>, total: si(u.value * u.quantity, load) })) });
  const explained = formulaEngine.explain(formula, row);
  if (explained.value.type !== "quantity") {
    const missing = formula.dependencies.fields.filter((path) => path.startsWith("fact.") && !input.facts.has(path.slice(5))).map((path) => path.slice(5));
    throw new DemandProfileError(missing.length > 0
      ? `${input.line} of ${profile.label} needs ${missing.join(" and ")}, which this node doesn't give. Set ${missing.length === 1 ? "it" : "them"} on the node, or give the fact a default in the profile.`
      : `${input.line} of ${profile.label}: the formula "${expression}" gave no value for this node.`);
  }
  return { demand: fromSI(explained.value.value, out.unit), basis: explained.text || `${expression} (${UNITS[out.unit].symbol})` };
}
