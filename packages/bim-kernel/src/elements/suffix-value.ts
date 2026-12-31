// SPDX-License-Identifier: Apache-2.0
import { isLiveElement } from "../store";
import type { BimElement } from "../types";

type Elements = Readonly<Record<string, BimElement>>;
type Values = Readonly<Record<string, unknown>>;

function firstValue(values: Values | undefined, keys: readonly string[], suffixes: readonly string[]): unknown {
  if (!values) return undefined;
  for (const key of keys) {
    if (values[key] !== undefined) return values[key];
  }
  for (const suffix of suffixes) {
    for (const [key, value] of Object.entries(values)) if (key.endsWith(suffix) && value !== undefined) return value;
  }
  return undefined;
}

/** A value under a key, or under any add-on's key ending in it. */
export function readSuffixedValue(values: Values | undefined, suffix: string): unknown {
  if (!values) return undefined;
  if (suffix in values) return values[suffix];
  const dotSuffix = `.${suffix}`;
  for (const k of Object.keys(values)) {
    if (k.endsWith(dotSuffix)) return values[k];
  }
  return undefined;
}

/**
 * An instance overrides its type even when the same property has different
 * names on each. Within one record prefer exact keys to add-on suffixes.
 */
export function readFirstValue(elements: Elements, el: BimElement, keys: readonly string[], suffixes: readonly string[] = []): unknown {
  const own = "values" in el ? firstValue(el.values as Values | undefined, keys, suffixes) : undefined;
  if (own !== undefined) return own;
  const type = "typeId" in el && typeof el.typeId === "string" ? elements[el.typeId] : undefined;
  if (!isLiveElement(type)) return undefined;
  const values = type.kind === "part_type" ? type.definition.typeValues : type.kind === "element_type" ? type.values : undefined;
  return firstValue(values, keys, suffixes);
}
