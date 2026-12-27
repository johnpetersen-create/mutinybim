import { refuse } from "../command-core";
import type { TrackedReader } from "../model";
import { standsOnRow, type PartHost } from "../spatial";
import { asElementId, type BimElement, type ElementId } from "../types";

/**
 * The slab or roof an edit asks a part to stand on, or a refusal in words.
 * Placing a part, placing a planned one, changing its host and moving it to
 * another level all ask here, so none of them takes a host another refuses.
 */
export function standingHost(reader: TrackedReader, host: Extract<PartHost, { kind: "slab" }>, who: string, ids: readonly ElementId[]): BimElement {
  const el = reader.find(asElementId(host.elementId));
  if (!el) return refuse("element_not_found", `There is no slab or roof ${host.elementId} to stand ${who} on`, [...ids, asElementId(host.elementId)]);
  if (!standsOnRow(el)) {
    return refuse("wrong_kind", `${host.elementId} (${el.kind.replace(/[._]/g, " ")}) isn't a slab or roof, so ${who} can't stand on it. Name the slab or roof under ${who}, or leave the host out and give a height above the level`, [...ids, el.id]);
  }
  return el;
}
