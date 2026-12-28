/** Writer defaults are shared with the artifact receipt, so it describes coordinates actually written. */
export const GLB_COORDINATES = { unit: "m", upAxis: "y" } as const;
export const OBJ_COORDINATES = { unit: "m", upAxis: "y" } as const;
export const STL_COORDINATES = { unit: "mm", upAxis: "z" } as const;

export const UNIT_SCALE_FROM_MM = {
  mm: 1,
  m: 0.001,
  in: 1 / 25.4,
  ft: 1 / 304.8,
} as const;

/** First magnitude in the output unit where adjacent float32 values are more
 * than one source millimetre apart. The significand has 23 fraction bits. */
export function firstCoarseFloat32Coordinate(unitsPerMm: number): number {
  return 2 ** (24 + Math.floor(Math.log2(unitsPerMm)));
}

/** The USDZ writer and its precision warning must use the same physical scale. */
export function scaledMetresPerMm(denominator: number): number {
  return UNIT_SCALE_FROM_MM.m / denominator;
}
