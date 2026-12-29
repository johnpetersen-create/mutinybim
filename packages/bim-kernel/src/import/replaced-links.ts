// SPDX-License-Identifier: Apache-2.0
import { elementEntries } from "../store";
import type { BimElement, ModelState } from "../types";
import { importSourceOf } from "./source-of";

/**
 * Linked elements the open model already has its own element for. A
 * conversion ("Propose changes") lands each linked element as an element of
 * ours that remembers where it came from: `provenance.ifcGlobalId` with
 * `provenance.source`, the linked model version it was read from. While that
 * element is in the model and has a body to draw, the linked model's copy is
 * drawn under it, so the 3D viewer and printed 3D views leave the copy out:
 * nothing shows twice.
 *
 * Showing something twice is a smaller mistake than something vanishing, so
 * when in doubt the linked copy stays:
 *
 * - An element with no body (a footing with no thickness, a wall a window
 *   fills, a room) hides nothing. Whether a view, level, phase or work group
 *   shows the element doesn't count: those filters act on the element, and
 *   the linked copy staying hidden keeps them from bringing back doubles.
 * - A copy is hidden only in the link the element came from. An old import
 *   without a reference id needs a unique link listing the source version.
 *   A GlobalId alone is insufficient when another copy is unloaded.
 *
 * Only what is in the model now counts: delete the converted element and the
 * linked one shows again; undo, and it hides again.
 */

/** Per linked version (`provenance.source`), the GlobalIds converted from it. */
type ByReference = ReadonlyMap<string | null, ReadonlySet<string>>;
export type ReplacedBySource = ReadonlyMap<string, ByReference>;

/** The converted elements of `model` that have a body (`hasBody`), by the linked version they came from. */
export function replacedGlobalIds(model: Pick<ModelState, "elements">, hasBody: (el: BimElement) => boolean): ReplacedBySource {
  const out = new Map<string, Map<string | null, Set<string>>>();
  for (const [, el] of elementEntries(model.elements)) {
    const tie = importSourceOf(el);
    if (!tie || !hasBody(el)) continue;
    let refs = out.get(tie.source);
    if (!refs) out.set(tie.source, (refs = new Map<string | null, Set<string>>()));
    let ids = refs.get(tie.referenceId);
    if (!ids) refs.set(tie.referenceId, (ids = new Set()));
    ids.add(tie.globalId);
    // Only parts actually consumed by this conversion. Inferring parts from
    // the current link would hide independently modeled or newly added parts.
    for (const part of tie.partGlobalIds) ids.add(part);
  }
  return out;
}

/** What names one linked model: its reference, and its versions (absent: it doesn't say). */
export interface ReplacedLink {
  readonly referenceId: string;
  readonly versionIds?: readonly string[];
}

/** The GlobalIds to leave out of each link. Resolves the link first, and never infers its identity from what is loaded or visible. */
export function replacedInLinks<L extends ReplacedLink>(wanted: ReplacedBySource, links: readonly L[]): Map<L, Set<string>> {
  const out = new Map<L, Set<string>>();
  if (wanted.size === 0) return out;
  // Null: two links answer to the name, so it proves nothing. The live viewer keeps its links by reference id, so only
  // a version can repeat there; a printed view's host can also hand over two placements under one id.
  const byVersion = new Map<string, L | null>();
  const byReference = new Map<string, L | null>();
  for (const link of links) {
    byReference.set(link.referenceId, byReference.has(link.referenceId) ? null : link);
    for (const v of link.versionIds ?? []) byVersion.set(v, byVersion.has(v) ? null : link);
  }
  for (const [source, refs] of wanted) {
    for (const [ref, ids] of refs) {
      const link = ref === null ? byVersion.get(source) : byReference.get(ref);
      if (!link || (link.versionIds && !link.versionIds.includes(source))) continue;
      let set = out.get(link);
      if (!set) out.set(link, (set = new Set()));
      for (const id of ids) set.add(id);
    }
  }
  return out;
}
