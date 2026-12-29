// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
export { pastHost, type PastHost } from "./geometry/containment";

/**
 * A part cast into another element (`PartInstance.castInId`: a reinforcing
 * cage in its pier) overlaps that one element by design. Only what stands
 * inside it is by design: what comes out is measured here and is reported.
 */

/** The one element a part says it is cast into. */
export function castInHost(el: BimElement | undefined): string | undefined {
  return el?.kind === "part" ? el.castInId : undefined;
}

/** True when either of a pair says it is cast into the other. */
export function isCastInPair(a: BimElement | undefined, b: BimElement | undefined): boolean {
  return !!a && !!b && (castInHost(a) === b.id || castInHost(b) === a.id);
}
