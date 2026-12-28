// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "../types";
import { elementTypeValue } from "./types";

type Elements = Readonly<Record<string, BimElement>>;
type Values = Readonly<Record<string, unknown>>;

function bySuffix(values: Values | undefined, suffixes: readonly string[]): unknown {
  if (!values) return undefined;
  for (const suffix of suffixes) {
    for (const [key, value] of Object.entries(values)) if (key.endsWith(suffix) && value !== undefined) return value;
  }
  return undefined;
}

/**
 * The first of `keys` stated on an element or its type, else the first value
 * whose key ends in one of `suffixes` (an add-on's own name for it, such as
 * `<namespace>.shgc`): the element's own before its type's.
 */
export function readFirstValue(elements: Elements, el: BimElement, keys: readonly string[], suffixes: readonly string[] = []): unknown {
  for (const key of keys) {
    const v = elementTypeValue(elements, el, key);
    if (v !== undefined) return v;
  }
  if (suffixes.length === 0) return undefined;
  const own = "values" in el ? bySuffix(el.values as Values | undefined, suffixes) : undefined;
  if (own !== undefined) return own;
  const type = "typeId" in el && typeof el.typeId === "string" ? elements[el.typeId] : undefined;
  return type && "values" in type ? bySuffix(type.values as Values | undefined, suffixes) : undefined;
}
