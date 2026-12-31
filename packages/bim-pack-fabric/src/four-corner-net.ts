import type { CableBranchInput, CableNetInput, Vec3 } from "./solver";

export interface FourCornerNetSpec {
  /** Going round: A1 and A3 are opposite each other. */
  readonly corners_m: { readonly A1: Vec3; readonly A2: Vec3; readonly A3: Vec3; readonly A4: Vec3 };
  /** Squares along each side, 2 to 24. */
  readonly divisions: number;
  readonly q_inside_kN_per_m: number;
  /** Pull the edges harder than the middle and they curve in less. */
  readonly q_edge_kN_per_m: number;
}

/** A square net between four corners, ready for `fabric.force_density`. Inside nodes are `N_<i>_<j>`, i from A3 to A4 and j from A3 to A2. */
export function fourCornerNet(spec: FourCornerNetSpec): CableNetInput {
  const n = spec.divisions;
  if (!Number.isInteger(n) || n < 2 || n > 24) throw new RangeError("divisions must be a whole number from 2 to 24.");
  const at = (i: number, j: number): string => {
    if (j === n) return i === n ? "A1" : i === 0 ? "A2" : `N_${i}_${j}`;
    if (j === 0) return i === n ? "A4" : i === 0 ? "A3" : `N_${i}_${j}`;
    return `N_${i}_${j}`;
  };
  const branches: CableBranchInput[] = [];
  for (let line = 0; line <= n; line++) {
    const q_kN_per_m = line === 0 || line === n ? spec.q_edge_kN_per_m : spec.q_inside_kN_per_m;
    for (let k = 0; k < n; k++) {
      branches.push({ from: at(k, line), to: at(k + 1, line), q_kN_per_m }, { from: at(line, k), to: at(line, k + 1), q_kN_per_m });
    }
  }
  const { A1, A2, A3, A4 } = spec.corners_m;
  return { anchors_m: { A1, A2, A3, A4 }, branches };
}
