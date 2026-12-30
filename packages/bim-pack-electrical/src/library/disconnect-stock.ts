// SPDX-License-Identifier: Apache-2.0

/** The three-phase system profiles supported by the stock 600 V switches. */
export const DISCONNECT_VOLTAGES = [480, 208, 400] as const;

/** Switch frame ratings, in increasing size within each family. The fuse is
 * a separate project setting and never changes the frame rating. */
const FRAMES = [
  { amps: 30, fuseA: null, enclosure: "NEMA 3R" },
  { amps: 60, fuseA: null, enclosure: "NEMA 1" },
  { amps: 60, fuseA: 40, enclosure: "NEMA 1" },
  { amps: 100, fuseA: 80, enclosure: "NEMA 3R" },
] as const;

/** Both the library and local switch selection use these exact types. */
export const DISCONNECT_STOCK = DISCONNECT_VOLTAGES.flatMap(voltage => FRAMES.map(frame => {
  const fused = frame.fuseA !== null;
  const id = `builtin:disconnect-${fused ? "fused" : "nf"}-${frame.amps}-${voltage}@1`;
  return { ...frame, voltage, fused, id };
}));
