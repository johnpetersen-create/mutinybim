// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "../../src";

/** Imported snapshots can retain live instances and links even when the definition is unavailable. */
export function partTypeSnapshots(model: ModelState, partId: string) {
  const part = model.elements[partId];
  if (part?.kind !== "part") throw new Error(`No part ${partId}`);
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") throw new Error(`No type for ${partId}`);
  const elements = { ...model.elements };
  delete elements[type.id];
  const missing = { ...model, elements };
  const deleted = { ...model, elements: { ...elements, [type.id]: { ...type, deleted: true } } };
  const restored = { ...model, elements: { ...deleted.elements, [type.id]: type } };
  return { part, type, missing, deleted, restored };
}
