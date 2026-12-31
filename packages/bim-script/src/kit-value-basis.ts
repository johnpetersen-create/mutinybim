import { basisInputsOf, summarizeBasis, type BasisInput, type BasisSummary } from "@permitzip/bim-kernel/basis";
import { isLiveElement, storedField, type BimElement } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/**
 * Where a value came from, written and carried into a result (#2315). `setValueBasis` stages
 * `set_element_basis`; `valueBasisResult` reads the inputs a calculation uses and returns its value with
 * their bases, the weakest rung and every placeholder. A result can be an input to another, so a
 * placeholder two steps back is still named.
 */

/** One value on a record, by the key the record stores it under (`height`, `architecture.risers`), or the whole record. */
export interface ValueRef {
  readonly elementId: string;
  readonly key?: string;
}

/** One `ValueBasis` entry written via `building.setValueBasis`, `civil.setZoningRequirements`, or lint rule overrides. */
export interface ValueBasisInput {
  readonly maturity: string;
  readonly source?: { readonly kind: string; readonly ref?: string };
  readonly confidence?: "high" | "medium" | "low";
  readonly at?: string;
}

export interface ValueBasisWrite extends ValueRef {
  /** Null clears this entry only. */
  readonly basis: ValueBasisInput | null;
}

export interface ValueBasisResult<T = unknown> extends BasisSummary {
  readonly value: T;
  /** Every input it depends on, once each, earlier results' included. */
  readonly inputs: readonly BasisInput[];
}

const WRITE_KEYS = knownOptionKeys<ValueBasisWrite>({ elementId: true, key: true, basis: true });
const REF_KEYS = knownOptionKeys<ValueRef>({ elementId: true, key: true });

/** Record where one value (with `key`) or a whole record came from; `basis: null` clears it. */
export function setValueBasis(ctx: ScriptContext, write: ValueBasisWrite): void {
  const elementId = write?.elementId;
  if (typeof elementId !== "string" || !elementId) throw new ScriptRunError('Name the element: building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured" } }).');
  assertKnownOptions(write, WRITE_KEYS, "building.setValueBasis");
  const { key, basis } = write;
  if (basis === undefined) throw new ScriptRunError("Give a basis, or null to clear it.");
  ctx.edit({ type: "set_element_basis", elementId, ...(key !== undefined ? { key } : {}), basis });
}

// The records a result read, so a later result can tell when one changed under it.
type ResultReads = WeakMap<object, ReadonlyMap<string, BimElement>>;
const readsByRun = new WeakMap<ScriptContext, ResultReads>();

/** A result may be passed to user code and then used again. Never expose a working record's basis. */
function snapshot(row: BasisInput): BasisInput {
  const basis = structuredClone(row.basis);
  if (basis?.source) Object.freeze(basis.source);
  if (basis) Object.freeze(basis);
  return Object.freeze({ ...row, basis });
}

function valueOf(el: BimElement, key: string | undefined): unknown {
  if (key === undefined) return el;
  if (Object.hasOwn(el, key)) return storedField(el, key);
  const values = storedField(el, "values");
  if (typeof values === "object" && values !== null && Object.hasOwn(values, key)) return storedField(values, key);
  throw new ScriptRunError(`${el.id} stores no value "${key}". Name a field it has (height, widthMm) or a stored value (architecture.risers), or leave key out to use the whole record.`);
}

/** Work out a value from model inputs and earlier results, and return it with what it depends on. */
export function valueBasisResult<T>(ctx: ScriptContext, inputs: readonly (ValueRef | ValueBasisResult)[], calculate: (values: readonly unknown[]) => T): ValueBasisResult<T> {
  if (!Array.isArray(inputs) || inputs.length === 0) throw new ScriptRunError("Name at least one input: a { elementId, key } or an earlier result.");
  if (typeof calculate !== "function") throw new ScriptRunError("Give the calculation as a function of the input values.");
  const prior: ResultReads = readsByRun.get(ctx) ?? new WeakMap();
  readsByRun.set(ctx, prior);
  const { values, list, read, summary } = onWorking(ctx, "building.valueBasisResult", (model) => {
    const read = new Map<string, BimElement>();
    const rows = new Map<string, BasisInput>();
    const add = (row: BasisInput) => {
      const id = JSON.stringify([row.elementId, row.key ?? null, row.from === "value"]);
      if (!rows.has(id)) rows.set(id, snapshot(row));
    };
    const values = inputs.map((input: ValueRef | ValueBasisResult) => {
      if (!input || typeof input !== "object") throw new ScriptRunError("Give an element reference or a result from this run.");
      if ("inputs" in input) {
        const earlier = prior.get(input);
        if (!earlier) throw new ScriptRunError("Use a result building.valueBasisResult returned in this run.");
        for (const [id, el] of earlier) {
          if (model.elements[id] !== el) throw new ScriptRunError(`${id} changed after an earlier result read it. Work that result out again first.`);
          read.set(id, el);
        }
        for (const row of input.inputs) add(row);
        return input.value;
      }
      assertKnownOptions(input, REF_KEYS, "building.valueBasisResult");
      const { elementId, key } = input;
      const el = Object.hasOwn(model.elements, elementId) ? model.elements[elementId] : undefined;
      if (!isLiveElement(el)) throw new ScriptRunError(`No element "${elementId}" in what this script reads.`);
      read.set(el.id, el);
      for (const row of basisInputsOf(el, key)) add(row);
      const value = valueOf(el, key);
      return typeof value === "object" && value !== null ? structuredClone(value) : value;
    });
    const list = [...rows.values()];
    // Resolve add-on rungs while the model's pack set is still in scope.
    return { values, list, read, summary: summarizeBasis(list) };
  });
  const value = calculate(values);
  // A calculation may stage edits. Its result must still describe the inputs it read.
  onWorking(ctx, "building.valueBasisResult", (model) => {
    for (const [id, el] of read) {
      if (model.elements[id] !== el) throw new ScriptRunError(id + " changed during calculation. Work that result out again.");
    }
  });
  const result = Object.freeze({ value, inputs: Object.freeze(list), ...summary });
  prior.set(result, read);
  return result;
}
