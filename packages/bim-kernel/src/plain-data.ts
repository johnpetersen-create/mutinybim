// SPDX-License-Identifier: Apache-2.0
/** An explicit omission policy for a trusted caller. A tagged record is checked
 * against its copied fields after the visit, independent of key order. */
interface OptionalDataFields<K extends string = string> {
  readonly optional?: readonly K[];
  readonly when?: readonly [key: string, value: string];
  readonly fields?: Readonly<Partial<Record<K, OptionalDataFields>>>;
  readonly items?: OptionalDataFields;
}
interface DataLimits { readonly depth: number; readonly entries: number; readonly characters: number }
const DEFAULTS: DataLimits = { depth: 256, entries: 4_000_000, characters: 64 * 1024 * 1024 };

/** Accept a plain record or array from another JS realm. A custom prototype
 * can supply claims that would vanish on the wire. Never read a constructor getter. */
function plainPrototype(value: object, array: boolean): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === null) return !array;
  if (typeof proto !== "object" || Array.isArray(proto) !== array || Object.keys(proto).length) return false;
  if (!array && Object.getPrototypeOf(proto) !== null) return false;
  if (proto === (array ? Array.prototype : Object.prototype)) return true;
  const ctor: unknown = Object.getOwnPropertyDescriptor(proto, "constructor")?.value;
  return typeof ctor === "function" && Object.getOwnPropertyDescriptor(ctor, "prototype")?.value === proto
    && Function.prototype.toString.call(ctor) === Function.prototype.toString.call(array ? Array : Object);
}

/** Undefined signals rejection. Check descriptors once, without invoking getters,
 * iterators or serializers. A shared reference costs its full size on each use.
 * Validation alone keeps only the active path and key lists. */
function plainData(value: unknown, copy: boolean, limits: DataLimits, policy?: OptionalDataFields): unknown {
  if (![limits.depth, limits.entries, limits.characters].every(n => Number.isSafeInteger(n) && n >= 0)) return undefined;
  const active = new Set<object>();
  let entries = limits.entries, characters = limits.characters;
  function visit(v: unknown, depth: number, rule?: OptionalDataFields): unknown {
    if (--entries < 0 || depth > limits.depth) return undefined;
    if (typeof v === "string") return (characters -= v.length) < 0 ? undefined : v;
    if (v === null || typeof v === "boolean" || Number.isFinite(v)) return v;
    if (typeof v !== "object" || active.has(v) || "toJSON" in v) return undefined;
    const array = Array.isArray(v);
    if (!plainPrototype(v, array)) return undefined;
    active.add(v);
    const length: unknown = array ? Object.getOwnPropertyDescriptor(v, "length")?.value : 0;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > entries) return undefined;
    const keys = Reflect.ownKeys(v);
    if (array && (keys.length !== length + 1 || keys.pop() !== "length")) return undefined;
    if (keys.length > entries) return undefined;
    let omitted = false;
    const out = copy ? (array ? [] : {}) : v;
    for (const [i, key] of keys.entries()) {
      if (typeof key !== "string" || (array ? key !== String(i) : (characters -= key.length) < 0)) return undefined;
      const field = Object.getOwnPropertyDescriptor(v, key);
      if (!field?.enumerable || !Object.hasOwn(field, "value")) return undefined;
      if (!array && field.value === undefined && rule?.optional?.includes(key)) {
        omitted = true;
        continue;
      }
      const child = array ? rule?.items : rule?.fields && Object.hasOwn(rule.fields, key) ? rule.fields[key] : undefined;
      const data = visit(field.value, depth + 1, child);
      if (data === undefined) return undefined;
      // A literal "__proto__" must remain an own data property.
      if (copy) Object.defineProperty(out, key, { value: data, writable: true, enumerable: true, configurable: true });
    }
    if (omitted && rule?.when && Object.getOwnPropertyDescriptor(out, rule.when[0])?.value !== rule.when[1]) return undefined;
    active.delete(v);
    return out;
  }
  try { return visit(value, 0, policy); } catch { return undefined; }
}

export function isPlainData(value: unknown, limits: DataLimits = DEFAULTS): boolean {
  return plainData(value, false, limits) !== undefined;
}

/** Keep the inspected values even if the caller changes the original afterwards. */
export function copyPlainData<T>(value: T, invalid: () => never, limits: DataLimits = DEFAULTS, omitUndefined?: (keyof T & string) | OptionalDataFields<keyof T & string>): T {
  const result = plainData(value, true, limits, typeof omitUndefined === "string" ? { optional: [omitUndefined] } : omitUndefined);
  if (result === undefined) return invalid();
  return result as T;
}
