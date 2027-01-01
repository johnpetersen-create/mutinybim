// SPDX-License-Identifier: Apache-2.0

/** Equal single-phase line-to-line loads at a common power factor, connected
 * in rotation AB, BC, CA. At each line the two contributions are 60° apart.
 * For balanced triples this reduces to sqrt(3) times the loads per pair. */
export function rotatingLineLoads(circuits: number) {
  if (!Number.isSafeInteger(circuits) || circuits < 1) throw new RangeError("Expected a positive circuit count");
  const ab = Math.ceil(circuits / 3);
  const bc = Math.ceil((circuits - 1) / 3);
  const ca = Math.floor(circuits / 3);
  // AB and BC are always the two most loaded pairs.
  return { ab, bc, ca, peakFactor: Math.sqrt(ab * ab + bc * bc + ab * bc) };
}
