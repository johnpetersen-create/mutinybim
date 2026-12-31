/**
 * Pure cable-net form-finding solver using the linear Force Density Method
 * (Schek 1974). Units are metres (m), kilonewtons (kN), and kN/m.
 *
 * Scope: pin-jointed cable nets in tension (q_e = T_e / L_e > 0).
 * This is NOT a fabric membrane solver and says nothing about wind loads,
 * material elasticity / stretch, wrinkling, or cutting patterns.
 */

export type Vec3 = readonly [number, number, number];

export interface CableBranchInput {
  readonly from: string;
  readonly to: string;
  /** Force density q = T / L in kN/m. Must be finite and strictly positive (> 0). */
  readonly q_kN_per_m: number;
}

export interface CableNetInput {
  /** Fixed anchor positions in metres: anchorId -> [x, y, z]. */
  readonly anchors_m: Readonly<Record<string, Vec3>>;
  /** Cable branches connecting anchors and/or free nodes. */
  readonly branches: readonly CableBranchInput[];
  /** Optional external nodal loads in kN on free nodes: nodeId -> [fx, fy, fz]. */
  readonly loads_kN?: Readonly<Record<string, Vec3>>;
}

export interface SolveCableNetOptions {
  /** Equilibrium residual tolerance in kN for reporting balanced status (default 1e-9 kN). */
  readonly balanceTolerance_kN?: number;
  /**
   * Optional absolute out-of-plane tolerance in metres for planarity detection.
   * When omitted, uses max(1e-9, 1e-6 * span_m).
   */
  readonly planarityTolerance_m?: number;
}

export interface EquilibriumCheckResult {
  readonly balanced: boolean;
  readonly tolerance_kN: number;
  /** Net residual force vector [fx, fy, fz] in kN at each free node (0 = exact balance). */
  readonly perNode_kN: Readonly<Record<string, Vec3>>;
  /** Residual force magnitude ||r_i||_2 in kN at each free node. */
  readonly perNodeMagnitude_kN: Readonly<Record<string, number>>;
  /** Largest residual magnitude across all free nodes (0 if there are no free nodes). */
  readonly maxResidual_kN: number;
  /** ID of the free node with the largest residual magnitude (null if no free nodes). */
  readonly maxResidualNode: string | null;
  /** Free nodes whose residual magnitude exceeds tolerance_kN, ordered by descending residual then ID. */
  readonly unbalancedNodes: readonly string[];
  /** Global force balance vector: sum(pull_on_anchor_kN) - sum(loads_kN). */
  readonly globalBalance_kN: Vec3;
}

export interface PlanarityCheckResult {
  readonly planar: boolean;
  /** Maximum perpendicular distance of any point from the best-fit plane, in metres. */
  readonly outOfPlaneMax_m: number;
  /** Maximum distance of any point from the centroid, in metres. */
  readonly span_m: number;
  /** Unit normal of the best-fit plane, or null if points coincide. */
  readonly normal: Vec3 | null;
}

export interface CableNetBranchResult {
  readonly from: string;
  readonly to: string;
  readonly q_kN_per_m: number;
  readonly length_m: number;
  readonly tension_kN: number;
}

/**
 * The net in the frame it was solved in: metres from `origin_m`. Positions far
 * from zero are rounded when they are stored (about 1e-9 m at 5,526,000 m), so
 * replay equilibrium with these, not with the shifted-back `free_m`:
 * `checkEquilibrium({ ...input, anchors_m: local.anchors_m }, local.free_m)`.
 */
export interface CableNetLocalFrame {
  readonly origin_m: Vec3;
  readonly anchors_m: Readonly<Record<string, Vec3>>;
  readonly free_m: Readonly<Record<string, Vec3>>;
}

export interface CableNetSolution {
  /** All node positions in metres (both anchors and solved free nodes). */
  readonly nodes_m: Readonly<Record<string, Vec3>>;
  /** Solved free node positions in metres. */
  readonly free_m: Readonly<Record<string, Vec3>>;
  /** Anchor positions in metres. */
  readonly anchors_m: Readonly<Record<string, Vec3>>;
  /** Per-branch length (m) and tension (kN), in input branch order. */
  readonly branches: readonly CableNetBranchResult[];
  /** Per-branch tension magnitudes in kN, in input branch order. */
  readonly tension_kN: readonly number[];
  /**
   * Pull vector [fx, fy, fz] in kN exerted by the cable net ON each anchor.
   * Reverse all three signs (-pull) for the support reaction exerted by the anchor on the net.
   */
  readonly pull_on_anchor_kN: Readonly<Record<string, Vec3>>;
  /** Pull magnitude ||pull||_2 in kN on each anchor. */
  readonly pullMagnitude_kN: Readonly<Record<string, number>>;
  /** Independent nodal equilibrium check across every free node. */
  readonly equilibrium: EquilibriumCheckResult;
  /** True when all participating nodes lie within the planarity tolerance of a single plane. */
  readonly planar: boolean;
  /** Maximum perpendicular distance of any participating node from the best-fit plane, in metres. */
  readonly outOfPlaneMax_m: number;
  /** Maximum distance of any participating node from the centroid, in metres. */
  readonly span_m: number;
  /** Anchors declared in input that have no incident branches (their pull is [0, 0, 0]). */
  readonly unusedAnchors: readonly string[];
  /** The frame the net was solved and checked in. Replay the checks with this one. */
  readonly local: CableNetLocalFrame;
}

export type CableNetErrorCode =
  | "invalid_input"
  | "non_finite"
  | "missing_anchors"
  | "coincident_anchors"
  | "non_positive_q"
  | "self_loop_branch"
  | "unanchored_free_node"
  | "load_on_invalid_node"
  | "singular_system"
  | "zero_length_branch"
  | "unbalanced_solution"
  /** The input is finite, but a length, force or sum made from it isn't, or is lost to zero. */
  | "out_of_range";

export type CableNetResult =
  | { readonly ok: true; readonly solution: CableNetSolution }
  | { readonly ok: false; readonly reason: string; readonly code: CableNetErrorCode };

const DEFAULT_BALANCE_TOL_KN = 1e-9;
const COINCIDENT_ANCHOR_TOL_M = 1e-9;
const ZERO_LENGTH_BRANCH_TOL_M = 1e-9;
const CHOLESKY_REL_PIVOT_TOL = 1e-14;

/** A value the code around it has already put there. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("The cable-net solver lost track of a node or a matrix entry.");
  return value;
}

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function cleanVec3(x: number, y: number, z: number): Vec3 {
  return [cleanZero(x), cleanZero(y), cleanZero(z)];
}

function isVec3Tuple(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && typeof v[0] === "number" && typeof v[1] === "number" && typeof v[2] === "number";
}

/** The value under an id itself, never one every object has: "constructor" can name a node. */
function own<T>(from: Readonly<Record<string, T>> | undefined, id: string): T | undefined {
  return from !== undefined && Object.hasOwn(from, id) ? from[id] : undefined;
}

/**
 * Why a record of nodes can't be trusted to list all of its entries, or null.
 * Hidden, inherited and symbol entries would be passed over without a word, and
 * a getter could answer differently each time. None of them is run or read. An
 * ordinary object is fine, also one from another realm or with no prototype.
 * `{ "__proto__": [x, y, z] }` in source code sets a prototype and lists no id.
 */
export function recordProblem(ids: object): string | null {
  const base: unknown = Object.getPrototypeOf(ids);
  if (Array.isArray(base)) return "was written with an entry named __proto__, which sets a prototype and lists no node";
  if (base !== null && !(typeof base === "object" && Object.getPrototypeOf(base) === null && Object.hasOwn(base, "isPrototypeOf") && Object.keys(base).length === 0)) return "must be a plain object, not a class instance or one that inherits entries";
  for (const id of Reflect.ownKeys(ids)) {
    if (typeof id !== "string") return "has an entry under a symbol, not a node ID";
    const entry = Object.getOwnPropertyDescriptor(ids, id);
    if (!entry || !entry.enumerable || !("value" in entry)) return `has an entry "${id}" that is hidden or computed, not a plain value`;
  }
  return null;
}

function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function fail(code: CableNetErrorCode, reason: string): CableNetResult {
  return { ok: false, code, reason };
}

/**
 * Dense Cholesky factorization A = L * L^T for a symmetric positive-definite
 * n x n matrix stored in row-major Float64Array, followed by solving A * X = B
 * for three right-hand-side columns (x, y, z) simultaneously.
 */
function solveSpdCholesky3(
  n: number,
  matrix: Float64Array,
  bx: Float64Array,
  by: Float64Array,
  bz: Float64Array,
): { readonly ok: true; readonly x: Float64Array; readonly y: Float64Array; readonly z: Float64Array } | { readonly ok: false; readonly pivotIndex: number } {
  const L = new Float64Array(n * n);

  for (let i = 0; i < n; i++) {
    const origDiag = must(matrix[i * n + i]);
    for (let j = 0; j <= i; j++) {
      let sum = must(matrix[i * n + j]);
      const rowI = i * n;
      const rowJ = j * n;
      for (let k = 0; k < j; k++) {
        sum -= must(L[rowI + k]) * must(L[rowJ + k]);
      }
      if (i === j) {
        if (!Number.isFinite(sum) || sum <= CHOLESKY_REL_PIVOT_TOL * Math.max(1, origDiag)) {
          return { ok: false, pivotIndex: i };
        }
        L[rowI + i] = Math.sqrt(sum);
      } else {
        L[rowI + j] = sum / must(L[rowJ + j]);
      }
    }
  }

  const solveOne = (b: Float64Array): Float64Array => {
    const y = new Float64Array(n);
    // Forward substitution: L * y = b
    for (let i = 0; i < n; i++) {
      let sum = must(b[i]);
      const rowI = i * n;
      for (let k = 0; k < i; k++) {
        sum -= must(L[rowI + k]) * must(y[k]);
      }
      y[i] = sum / must(L[rowI + i]);
    }
    // Back substitution: L^T * x = y
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let sum = must(y[i]);
      for (let k = i + 1; k < n; k++) {
        sum -= must(L[k * n + i]) * must(x[k]);
      }
      x[i] = sum / must(L[i * n + i]);
    }
    return x;
  };

  return { ok: true, x: solveOne(bx), y: solveOne(by), z: solveOne(bz) };
}

/**
 * Symmetric 3x3 Jacobi eigensolver. Returns eigenvalues and orthonormal
 * eigenvectors (columns of V) for a symmetric 3x3 matrix.
 */
function symmetricEigen3x3(
  s00: number,
  s01: number,
  s02: number,
  s11: number,
  s12: number,
  s22: number,
): { readonly values: [number, number, number]; readonly vectors: [Vec3, Vec3, Vec3] } {
  const a = [
    [s00, s01, s02],
    [s01, s11, s12],
    [s02, s12, s22],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  const trace = Math.abs(s00) + Math.abs(s11) + Math.abs(s22);
  const eps = 1e-15 * Math.max(1, trace);

  for (let iter = 0; iter < 50; iter++) {
    // Pick largest off-diagonal entry among (0,1), (0,2), (1,2).
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(must(must(a[0])[1]));
    if (Math.abs(must(must(a[0])[2])) > maxOff) {
      p = 0;
      q = 2;
      maxOff = Math.abs(must(must(a[0])[2]));
    }
    if (Math.abs(must(must(a[1])[2])) > maxOff) {
      p = 1;
      q = 2;
      maxOff = Math.abs(must(must(a[1])[2]));
    }
    if (maxOff <= eps) break;

    const app = must(must(a[p])[p]);
    const aqq = must(must(a[q])[q]);
    const apq = must(must(a[p])[q]);
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;must(a[p])[p] = app - t * apq;must(a[q])[q] = aqq + t * apq;must(a[p])[q] = 0;must(a[q])[p] = 0;

    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const arp = must(must(a[r])[p]);
      const arq = must(must(a[r])[q]);must(a[r])[p] = c * arp - s * arq;must(a[p])[r] = must(must(a[r])[p]);must(a[r])[q] = s * arp + c * arq;must(a[q])[r] = must(must(a[r])[q]);
    }

    for (let r = 0; r < 3; r++) {
      const vrp = must(must(v[r])[p]);
      const vrq = must(must(v[r])[q]);must(v[r])[p] = c * vrp - s * vrq;must(v[r])[q] = s * vrp + c * vrq;
    }
  }

  return {
    values: [must(must(a[0])[0]), must(must(a[1])[1]), must(must(a[2])[2])],
    vectors: [
      [must(must(v[0])[0]), must(must(v[1])[0]), must(must(v[2])[0])],
      [must(must(v[0])[1]), must(must(v[1])[1]), must(must(v[2])[1])],
      [must(must(v[0])[2]), must(must(v[1])[2]), must(must(v[2])[2])],
    ],
  };
}

/** The power of two just below the largest coordinate, or 1 when all are zero. */
function unitOf(points: readonly Vec3[]): number {
  const largest = points.reduce((most, p) => Math.max(most, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])), 0);
  return largest === 0 ? 1 : 2 ** Math.min(1023, Math.floor(Math.log2(largest)));
}

/**
 * Checks whether a 3D point set is coplanar by fitting its exact orthogonal
 * least-squares plane (centroid-centered 3x3 scatter PCA) and measuring the
 * maximum perpendicular distance from any point to that plane.
 *
 * Translation- and rotation-invariant: raising or tilting the net does not
 * change its out-of-plane deviation.
 */
export function checkPlanarity(
  points_m: readonly Vec3[],
  tolerance_m?: number,
): PlanarityCheckResult {
  if (tolerance_m !== undefined && (!Number.isFinite(tolerance_m) || tolerance_m < 0)) throw new RangeError("The planarity tolerance must be a finite number, zero or more.");
  const m = points_m.length;
  if (m === 0) {
    return { planar: true, outOfPlaneMax_m: 0, span_m: 0, normal: null };
  }
  if (!points_m.every(isFiniteVec3)) throw new RangeError("Planarity needs finite points.");

  // Work in units near 1, twice: once to add the points up, and once for their
  // distances from the middle. Squares of very large or very small lengths
  // would otherwise leave the range of a number. Powers of two change no digit.
  // Measured from the first point, so points that are all the same are exactly so.
  const far = unitOf(points_m);
  const first = must(points_m[0]);
  const fromFirst = points_m.map((p): Vec3 => [p[0] / far - first[0] / far, p[1] / far - first[1] / far, p[2] / far - first[2] / far]);
  const c = [0, 1, 2].map((k) => fromFirst.reduce((sum, p) => sum + must(p[k]), 0) / m);
  const fromMiddle = fromFirst.map((p): Vec3 => [p[0] - must(c[0]), p[1] - must(c[1]), p[2] - must(c[2])]);
  const near = unitOf(fromMiddle);
  const d = fromMiddle.map((p): Vec3 => [p[0] / near, p[1] / near, p[2] / near]);

  let s00 = 0;
  let s01 = 0;
  let s02 = 0;
  let s11 = 0;
  let s12 = 0;
  let s22 = 0;
  let reach = 0;
  for (const [dx, dy, dz] of d) {
    reach = Math.max(reach, Math.hypot(dx, dy, dz));
    s00 += dx * dx;
    s01 += dx * dy;
    s02 += dx * dz;
    s11 += dy * dy;
    s12 += dy * dz;
    s22 += dz * dz;
  }
  const inMetres = (size: number) => {
    const metres = size * near * far;
    // Rounding leaves about 1e-16 on points in one plane, and that may vanish.
    if (!Number.isFinite(metres) || (metres === 0 && size > 1e-12)) throw new RangeError("These points are too far apart, or too close together, to measure.");
    return metres;
  };
  const span_m = inMetres(reach);

  if (reach === 0) {
    return { planar: true, outOfPlaneMax_m: 0, span_m, normal: null };
  }

  const { values, vectors } = symmetricEigen3x3(s00, s01, s02, s11, s12, s22);
  let minIdx = 0;
  if (values[1] <must(values[minIdx])) minIdx = 1;
  if (values[2] <must(values[minIdx])) minIdx = 2;

  const rawN = must(vectors[minIdx]);
  const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]);
  if (nLen <= 1e-15) {
    return { planar: true, outOfPlaneMax_m: 0, span_m, normal: null };
  }
  const normal = cleanVec3(rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen);

  // Any 3 or fewer points always lie in a single plane.
  if (m <= 3) {
    return { planar: true, outOfPlaneMax_m: 0, span_m, normal };
  }

  let off = 0;
  for (const [dx, dy, dz] of d) {
    off = Math.max(off, Math.abs(dx * normal[0] + dy * normal[1] + dz * normal[2]));
  }
  const outOfPlaneMax_m = inMetres(off);

  const tol = tolerance_m ?? Math.max(1e-9, 1e-6 * span_m);
  return {
    planar: outOfPlaneMax_m <= tol,
    outOfPlaneMax_m,
    span_m,
    normal,
  };
}

/**
 * Independent nodal equilibrium checker.
 *
 * Given a cable net definition and candidate positions for its free nodes,
 * computes the residual force vector at every free node:
 *   r_i = p_i + sum_{e incident to i} q_e * (x_other - x_i)
 * and the global balance vector:
 *   globalBalance = sum(pull_on_anchor) - sum(loads)
 *
 * Every free node with ||r_i||_2 > tolerance_kN is named in `unbalancedNodes`
 * (sorted from largest residual to smallest), even if anchor forces still sum
 * to the external loads.
 */
export function checkEquilibrium(
  input: CableNetInput,
  freePositions_m: Readonly<Record<string, Vec3>>,
  tolerance_kN = DEFAULT_BALANCE_TOL_KN,
): EquilibriumCheckResult {
  if (!Number.isFinite(tolerance_kN) || tolerance_kN < 0) throw new RangeError("The equilibrium tolerance must be a finite number, zero or more.");
  for (const [name, record] of [["anchors_m", input.anchors_m], ["loads_kN", input.loads_kN], ["The free positions", freePositions_m]] as const) {
    const problem = record === undefined ? null : recordProblem(record);
    if (problem) throw new RangeError(`${name} ${problem}.`);
  }
  const anchorSet = new Set(Object.keys(input.anchors_m));
  const freeSet = new Set<string>();
  for (const b of input.branches) {
    if (!anchorSet.has(b.from)) freeSet.add(b.from);
    if (!anchorSet.has(b.to)) freeSet.add(b.to);
  }
  for (const id of Object.keys(freePositions_m)) {
    if (!freeSet.has(id)) throw new RangeError(`There is a candidate position for "${id}", which isn't a free node of this net.`);
  }

  for (const id of Object.keys(input.loads_kN ?? {})) {
    if (!freeSet.has(id)) throw new RangeError(`There is a load on "${id}", which isn't a free node of this net.`);
  }
  const freeIds = [...freeSet].sort();
  const posOf = (id: string): Vec3 => {
    const a = own(input.anchors_m, id);
    if (a) return a;
    const f = own(freePositions_m, id);
    if (!f) throw new Error(`Missing position for free node "${id}" in equilibrium check.`);
    return f;
  };

  const residuals = new Map<string, [number, number, number]>();
  const sumLoads: [number, number, number] = [0, 0, 0];
  for (const id of freeIds) {
    const load = own(input.loads_kN, id);
    if (load) {
      residuals.set(id, [load[0], load[1], load[2]]);
      sumLoads[0] += load[0];
      sumLoads[1] += load[1];
      sumLoads[2] += load[2];
    } else {
      residuals.set(id, [0, 0, 0]);
    }
  }

  const sumAnchorPull: [number, number, number] = [0, 0, 0];

  for (const b of input.branches) {
    const pu = posOf(b.from);
    const pv = posOf(b.to);
    const q = b.q_kN_per_m;
    // Force exerted by branch ON `from` (pulling `from` toward `to`)
    const fOnFromX = q * (pv[0] - pu[0]);
    const fOnFromY = q * (pv[1] - pu[1]);
    const fOnFromZ = q * (pv[2] - pu[2]);

    if (anchorSet.has(b.from)) {
      sumAnchorPull[0] += fOnFromX;
      sumAnchorPull[1] += fOnFromY;
      sumAnchorPull[2] += fOnFromZ;
    } else {
      const r = must(residuals.get(b.from));
      r[0] += fOnFromX;
      r[1] += fOnFromY;
      r[2] += fOnFromZ;
    }

    if (anchorSet.has(b.to)) {
      sumAnchorPull[0] -= fOnFromX;
      sumAnchorPull[1] -= fOnFromY;
      sumAnchorPull[2] -= fOnFromZ;
    } else {
      const r = must(residuals.get(b.to));
      r[0] -= fOnFromX;
      r[1] -= fOnFromY;
      r[2] -= fOnFromZ;
    }
  }

  const perNode = new Map<string, Vec3>();
  const perNodeMagnitude = new Map<string, number>();
  let maxResidual_kN = 0;
  let maxResidualNode: string | null = null;
  const unbalanced: { readonly id: string; readonly mag: number }[] = [];

  for (const id of freeIds) {
    const r = must(residuals.get(id));
    const vec = cleanVec3(r[0], r[1], r[2]);
    const size = Math.hypot(vec[0], vec[1], vec[2]);
    const mag = Number.isNaN(size) ? Infinity : size;
    perNode.set(id, vec);
    perNodeMagnitude.set(id, mag);
    if (maxResidualNode === null || mag > maxResidual_kN) {
      maxResidual_kN = mag;
      maxResidualNode = id;
    }
    if (!Number.isFinite(mag) || mag > tolerance_kN) {
      unbalanced.push({ id, mag });
    }
  }

  unbalanced.sort((a, b) => b.mag - a.mag || a.id.localeCompare(b.id));

  const globalBalance_kN = cleanVec3(
    sumAnchorPull[0] - sumLoads[0],
    sumAnchorPull[1] - sumLoads[1],
    sumAnchorPull[2] - sumLoads[2],
  );

  return {
    balanced: unbalanced.length === 0 && isFiniteVec3(globalBalance_kN),
    tolerance_kN,
    perNode_kN: Object.fromEntries(perNode),
    perNodeMagnitude_kN: Object.fromEntries(perNodeMagnitude),
    maxResidual_kN,
    maxResidualNode,
    unbalancedNodes: unbalanced.map((u) => u.id),
    globalBalance_kN,
  };
}

/**
 * Solves a pin-jointed cable net by the linear Force Density Method (Schek 1974).
 *
 * Returns free node positions (m), branch lengths (m) and tensions (kN),
 * 3D pull vectors on each anchor (kN), an independent nodal equilibrium check,
 * and a translation/rotation-invariant planarity check.
 */
export function solveCableNet(
  input: CableNetInput,
  options: SolveCableNetOptions = {},
): CableNetResult {
  if (!input || typeof input !== "object") {
    return fail("invalid_input", "Cable net input must be an object.");
  }
  if (!input.anchors_m || typeof input.anchors_m !== "object" || Array.isArray(input.anchors_m)) {
    return fail("invalid_input", "anchors_m must be an object mapping anchor IDs to [x, y, z] metres.");
  }
  const anchorsProblem = recordProblem(input.anchors_m);
  if (anchorsProblem) return fail("invalid_input", `anchors_m ${anchorsProblem}.`);
  const listed: unknown = input.branches;
  if (!Array.isArray(listed) || listed.length === 0) {
    return fail("invalid_input", "branches must be a non-empty array of cable branches.");
  }

  const balanceTolerance_kN = options.balanceTolerance_kN ?? DEFAULT_BALANCE_TOL_KN;
  if (!Number.isFinite(balanceTolerance_kN) || balanceTolerance_kN <= 0) {
    return fail("invalid_input", "balanceTolerance_kN must be a finite positive number.");
  }
  if (
    options.planarityTolerance_m !== undefined &&
    (!Number.isFinite(options.planarityTolerance_m) || options.planarityTolerance_m < 0)
  ) {
    return fail("invalid_input", "planarityTolerance_m must be a finite non-negative number.");
  }

  // 1. Validate anchors (presence, finite 3D coordinates, distinct positions).
  const anchorIds = Object.keys(input.anchors_m).sort();
  if (anchorIds.length === 0) {
    return fail("missing_anchors", "At least one anchor is required in anchors_m.");
  }

  const anchorsClean = new Map<string, Vec3>();
  for (const id of anchorIds) {
    if (id.trim().length === 0) {
      return fail("invalid_input", "Anchor IDs must be non-blank strings.");
    }
    const coords = input.anchors_m[id];
    if (!isVec3Tuple(coords)) {
      return fail("invalid_input", `Anchor "${id}" must have a 3-number coordinate tuple [x, y, z].`);
    }
    if (!isFiniteVec3(coords)) {
      return fail("non_finite", `Anchor "${id}" has a non-finite coordinate: [${coords.join(", ")}].`);
    }
    anchorsClean.set(id, cleanVec3(coords[0], coords[1], coords[2]));
  }

  for (let i = 0; i < anchorIds.length; i++) {
    const idA = must(anchorIds[i]);
    const pA = must(anchorsClean.get(idA));
    for (let j = i + 1; j < anchorIds.length; j++) {
      const idB = must(anchorIds[j]);
      const pB = must(anchorsClean.get(idB));
      const dist = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
      if (dist <= COINCIDENT_ANCHOR_TOL_M) {
        return fail(
          "coincident_anchors",
          `Anchors "${idA}" and "${idB}" occupy the same position ([${pA.join(", ")}] m, distance ${dist.toExponential(2)} m).`,
        );
      }
    }
  }

  // 2. Validate branches and discover free nodes + connectivity graph.
  const anchorSet = new Set(anchorIds);
  const usedAnchors = new Set<string>();
  const freeSet = new Set<string>();
  const adjacency = new Map<string, Set<string>>();

  const addAdj = (u: string, v: string): void => {
    let setU = adjacency.get(u);
    if (!setU) {
      setU = new Set();
      adjacency.set(u, setU);
    }
    setU.add(v);
  };

  for (let idx = 0; idx < input.branches.length; idx++) {
    const b = input.branches[idx];
    if (!b || typeof b !== "object") {
      return fail("invalid_input", `Branch ${idx} must be an object.`);
    }
    if (typeof b.from !== "string" || b.from.trim().length === 0) {
      return fail("invalid_input", `Branch ${idx} has an invalid "from" node ID.`);
    }
    if (typeof b.to !== "string" || b.to.trim().length === 0) {
      return fail("invalid_input", `Branch ${idx} has an invalid "to" node ID.`);
    }
    if (b.from === b.to) {
      return fail(
        "self_loop_branch",
        `Branch ${idx} connects node "${b.from}" to itself (zero-length self-loop).`,
      );
    }
    if (typeof b.q_kN_per_m !== "number" || !Number.isFinite(b.q_kN_per_m)) {
      return fail(
        "non_finite",
        `Branch ${idx} ("${b.from}" -> "${b.to}") has non-finite force density: ${String(b.q_kN_per_m)}.`,
      );
    }
    if (b.q_kN_per_m <= 0) {
      return fail(
        "non_positive_q",
        `Branch ${idx} ("${b.from}" -> "${b.to}") has force density ${b.q_kN_per_m} kN/m; strictly positive force density (> 0) is required for tension.`,
      );
    }

    if (anchorSet.has(b.from)) usedAnchors.add(b.from);
    else freeSet.add(b.from);

    if (anchorSet.has(b.to)) usedAnchors.add(b.to);
    else freeSet.add(b.to);

    addAdj(b.from, b.to);
    addAdj(b.to, b.from);
  }

  const freeIds = [...freeSet].sort();
  const unusedAnchors = anchorIds.filter((id) => !usedAnchors.has(id));

  // 3. Validate external nodal loads.
  const loadsClean = new Map<string, Vec3>();
  if (input.loads_kN !== undefined) {
    if (!input.loads_kN || typeof input.loads_kN !== "object" || Array.isArray(input.loads_kN)) {
      return fail("invalid_input", "loads_kN must be an object mapping free node IDs to [fx, fy, fz] kN.");
    }
    const loadsProblem = recordProblem(input.loads_kN);
    if (loadsProblem) return fail("invalid_input", `loads_kN ${loadsProblem}.`);
    for (const [nodeId, load] of Object.entries(input.loads_kN)) {
      if (anchorSet.has(nodeId)) {
        return fail(
          "load_on_invalid_node",
          `Load specified on anchor "${nodeId}"; external loads may only be applied to free nodes.`,
        );
      }
      if (!freeSet.has(nodeId)) {
        return fail(
          "load_on_invalid_node",
          `Load specified on node "${nodeId}", which does not appear in any branch.`,
        );
      }
      if (!isVec3Tuple(load)) {
        return fail("invalid_input", `Load on node "${nodeId}" must be a 3-number tuple [fx, fy, fz] kN.`);
      }
      if (!isFiniteVec3(load)) {
        return fail("non_finite", `Load on node "${nodeId}" has a non-finite component: [${load.join(", ")}].`);
      }
      loadsClean.set(nodeId, cleanVec3(load[0], load[1], load[2]));
    }
  }

  // 4. Verify every free node has a path to at least one anchor (BFS from used anchors).
  if (freeIds.length > 0) {
    const visited = new Set<string>(usedAnchors);
    const queue = [...usedAnchors];
    let head = 0;
    while (head < queue.length) {
      const curr = must(queue[head++]);
      const neighbors = adjacency.get(curr);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    const unanchored = freeIds.filter((id) => !visited.has(id));
    if (unanchored.length > 0) {
      return fail(
        "unanchored_free_node",
        `Free node(s) have no path to any anchor: ${unanchored.join(", ")}.`,
      );
    }
  }

  // 5. Shift to a local origin (centroid of participating anchors) so large
  //    survey/UTM coordinates solve with full double precision, then shift back.
  const originIds = usedAnchors.size > 0 ? [...usedAnchors].sort() : anchorIds;
  let ox = 0;
  let oy = 0;
  let oz = 0;
  for (const id of originIds) {
    const p = must(anchorsClean.get(id));
    ox += p[0];
    oy += p[1];
    oz += p[2];
  }
  ox /= originIds.length;
  oy /= originIds.length;
  oz /= originIds.length;
  const outOfRange = (what: string): CableNetResult =>
    fail("out_of_range", `${what} is beyond what a number can hold, or lost to zero, so this net can't be solved.`);
  if (!isFiniteVec3([ox, oy, oz])) return outOfRange("The middle of the anchors");

  const anchorsLocal = new Map<string, Vec3>();
  for (const id of anchorIds) {
    const p = must(anchorsClean.get(id));
    anchorsLocal.set(id, cleanVec3(p[0] - ox, p[1] - oy, p[2] - oz));
  }

  // Assemble and solve D_N * X_N_local = P_N - D_F * X_F_local (for all 3 coordinates).
  const freeLocal = new Map<string, Vec3>();
  const free = new Map<string, Vec3>();
  const n = freeIds.length;
  if (n > 0) {
    const freeIndex = new Map<string, number>();
    for (let i = 0; i < n; i++) freeIndex.set(must(freeIds[i]), i);

    const matrix = new Float64Array(n * n);
    const bx = new Float64Array(n);
    const by = new Float64Array(n);
    const bz = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      const load = loadsClean.get(must(freeIds[i]));
      if (load) {
        bx[i] = load[0];
        by[i] = load[1];
        bz[i] = load[2];
      }
    }

    for (const b of input.branches) {
      const q = b.q_kN_per_m;
      const iu = freeIndex.get(b.from);
      const iv = freeIndex.get(b.to);

      if (iu !== undefined && iv !== undefined) {
        matrix[iu * n + iu] = must(matrix[iu * n + iu]) + q;
        matrix[iv * n + iv] = must(matrix[iv * n + iv]) + q;
        matrix[iu * n + iv] = must(matrix[iu * n + iv]) - q;
        matrix[iv * n + iu] = must(matrix[iv * n + iu]) - q;
      } else if (iu !== undefined) {
        const anchor = must(anchorsLocal.get(b.to));
        matrix[iu * n + iu] = must(matrix[iu * n + iu]) + q;
        bx[iu] = must(bx[iu]) + q * anchor[0];
        by[iu] = must(by[iu]) + q * anchor[1];
        bz[iu] = must(bz[iu]) + q * anchor[2];
      } else if (iv !== undefined) {
        const anchor = must(anchorsLocal.get(b.from));
        matrix[iv * n + iv] = must(matrix[iv * n + iv]) + q;
        bx[iv] = must(bx[iv]) + q * anchor[0];
        by[iv] = must(by[iv]) + q * anchor[1];
        bz[iv] = must(bz[iv]) + q * anchor[2];
      }
    }

    if (![matrix, bx, by, bz].every((part) => part.every(Number.isFinite))) return outOfRange("A sum of force densities and positions");
    const solved = solveSpdCholesky3(n, matrix, bx, by, bz);
    if (!solved.ok) {
      return fail(
        "singular_system",
        `Force-density equilibrium matrix is singular or ill-conditioned near free node "${freeIds[solved.pivotIndex]}".`,
      );
    }

    for (let i = 0; i < n; i++) {
      const lx = must(solved.x[i]);
      const ly = must(solved.y[i]);
      const lz = must(solved.z[i]);
      const gx = lx + ox;
      const gy = ly + oy;
      const gz = lz + oz;
      if (
        !Number.isFinite(lx) ||
        !Number.isFinite(ly) ||
        !Number.isFinite(lz) ||
        !Number.isFinite(gx) ||
        !Number.isFinite(gy) ||
        !Number.isFinite(gz)
      ) {
        return outOfRange(`The position of free node "${freeIds[i]}"`);
      }
      freeLocal.set(must(freeIds[i]), cleanVec3(lx, ly, lz));
      free.set(must(freeIds[i]), cleanVec3(gx, gy, gz));
    }
  }

  // Combine global positions (for output) and local positions (for translation-invariant forces/checks).
  const nodesLocal = new Map<string, Vec3>([...anchorsLocal, ...freeLocal]);

  // 6. Compute branch lengths, tensions, and anchor pulls in local coordinates; refuse collapsed zero-length branches.
  const branchResults: CableNetBranchResult[] = [];
  const tension_kN: number[] = [];
  const anchorPullAccum = new Map<string, [number, number, number]>();
  for (const id of anchorIds) {
    anchorPullAccum.set(id, [0, 0, 0]);
  }

  for (let idx = 0; idx < input.branches.length; idx++) {
    const b = must(input.branches[idx]);
    const pu = must(nodesLocal.get(b.from));
    const pv = must(nodesLocal.get(b.to));
    const dx = pv[0] - pu[0];
    const dy = pv[1] - pu[1];
    const dz = pv[2] - pu[2];
    const length_m = Math.hypot(dx, dy, dz);

    if (!Number.isFinite(length_m)) return outOfRange(`The length of branch ${idx} ("${b.from}" -> "${b.to}")`);
    if (length_m <= ZERO_LENGTH_BRANCH_TOL_M) {
      return fail(
        "zero_length_branch",
        `Branch ${idx} ("${b.from}" -> "${b.to}") collapsed to zero length (${length_m.toExponential(2)} m); check for a missing anchor, unloaded free end, or collapsing load.`,
      );
    }

    const tension = b.q_kN_per_m * length_m;
    if (!Number.isFinite(tension) || tension === 0) return outOfRange(`The tension in branch ${idx} ("${b.from}" -> "${b.to}")`);
    branchResults.push({
      from: b.from,
      to: b.to,
      q_kN_per_m: b.q_kN_per_m,
      length_m,
      tension_kN: tension,
    });
    tension_kN.push(tension);

    // Pull exerted by branch on `from` is q * (x_to - x_from); on `to` is -q * (x_to - x_from).
    const fx = b.q_kN_per_m * dx;
    const fy = b.q_kN_per_m * dy;
    const fz = b.q_kN_per_m * dz;

    const pullFrom = anchorPullAccum.get(b.from);
    if (pullFrom) {
      pullFrom[0] += fx;
      pullFrom[1] += fy;
      pullFrom[2] += fz;
    }
    const pullTo = anchorPullAccum.get(b.to);
    if (pullTo) {
      pullTo[0] -= fx;
      pullTo[1] -= fy;
      pullTo[2] -= fz;
    }
  }

  const pulls = new Map<string, Vec3>();
  const pullMagnitudes = new Map<string, number>();
  for (const id of anchorIds) {
    const acc = must(anchorPullAccum.get(id));
    const vec = cleanVec3(acc[0], acc[1], acc[2]);
    const size = Math.hypot(vec[0], vec[1], vec[2]);
    if (!Number.isFinite(size)) return outOfRange(`The pull on anchor "${id}"`);
    pulls.set(id, vec);
    pullMagnitudes.set(id, size);
  }

  // 7. Independent nodal equilibrium check (evaluated in local coordinates to avoid survey-origin cancellation).
  const equilibrium = checkEquilibrium(
    { anchors_m: Object.fromEntries(anchorsLocal), branches: input.branches, loads_kN: Object.fromEntries(loadsClean) },
    Object.fromEntries(freeLocal),
    balanceTolerance_kN,
  );
  if (!isFiniteVec3(equilibrium.globalBalance_kN)) return outOfRange("The balance of the whole net");
  if (!equilibrium.balanced) {
    return fail(
      "unbalanced_solution",
      `Solved cable net failed equilibrium check (max residual ${equilibrium.maxResidual_kN.toExponential(3)} kN at "${equilibrium.maxResidualNode}" > ${balanceTolerance_kN} kN).`,
    );
  }

  // 8. Planarity check on all active net nodes (used anchors + free nodes, in local coordinates).
  const activePoints: Vec3[] = [];
  for (const id of anchorIds) {
    if (usedAnchors.has(id)) activePoints.push(must(anchorsLocal.get(id)));
  }
  for (const id of freeIds) {
    activePoints.push(must(freeLocal.get(id)));
  }
  let planarity: PlanarityCheckResult;
  try {
    planarity = checkPlanarity(activePoints, options.planarityTolerance_m);
  } catch (error) {
    if (error instanceof RangeError) return outOfRange("The size of the net");
    throw error;
  }

  return {
    ok: true,
    solution: {
      nodes_m: Object.fromEntries([...anchorsClean, ...free]),
      free_m: Object.fromEntries(free),
      anchors_m: Object.fromEntries(anchorsClean),
      branches: branchResults,
      tension_kN,
      pull_on_anchor_kN: Object.fromEntries(pulls),
      pullMagnitude_kN: Object.fromEntries(pullMagnitudes),
      equilibrium,
      planar: planarity.planar,
      outOfPlaneMax_m: planarity.outOfPlaneMax_m,
      span_m: planarity.span_m,
      unusedAnchors,
      local: { origin_m: cleanVec3(ox, oy, oz), anchors_m: Object.fromEntries(anchorsLocal), free_m: Object.fromEntries(freeLocal) },
    },
  };
}
