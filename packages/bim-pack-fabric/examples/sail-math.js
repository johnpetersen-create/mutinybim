/**
 * MutinyBIM Tensile Fabric — standalone cable-net sail maths (metres & kN).
 *
 * Pure geometry and Force Density Method (Schek 1974) equilibrium solver with
 * zero DOM, canvas, or network dependencies. Designed for direct reuse by
 * other pages as well as `sail-toy.html`.
 *
 * Scope: pin-jointed cable nets in tension (q_e = T_e / L_e > 0).
 * Not a fabric membrane solver; says nothing about wind, stretch, or cutting patterns.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.MutinyFabricSail = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_BALANCE_TOL_KN = 1e-9;
  const COINCIDENT_ANCHOR_TOL_M = 1e-9;
  const ZERO_LENGTH_BRANCH_TOL_M = 1e-9;
  const CHOLESKY_REL_PIVOT_TOL = 1e-14;

  function cleanZero(v) {
    return v === 0 ? 0 : v;
  }

  function cleanVec3(x, y, z) {
    return [cleanZero(x), cleanZero(y), cleanZero(z)];
  }

  function isVec3Tuple(v) {
    return (
      Array.isArray(v) &&
      v.length === 3 &&
      typeof v[0] === "number" &&
      typeof v[1] === "number" &&
      typeof v[2] === "number"
    );
  }

  /** The value under an id itself, never one every object has: "constructor" can name a node. */
  function own(from, id) {
    return from && Object.hasOwn(from, id) ? from[id] : undefined;
  }

  /**
   * Why a record of nodes can't be trusted to list all of its entries, or null.
   * Hidden, inherited and symbol entries would be passed over without a word, and
   * a getter could answer differently each time. None of them is run or read. An
   * ordinary object is fine, also one from another realm or with no prototype.
   * `{ "__proto__": [x, y, z] }` in source code sets a prototype and lists no id.
   */
  function recordProblem(ids) {
    const base = Object.getPrototypeOf(ids);
    if (Array.isArray(base)) return "was written with an entry named __proto__, which sets a prototype and lists no node";
    if (base !== null && !(typeof base === "object" && Object.getPrototypeOf(base) === null && Object.hasOwn(base, "isPrototypeOf") && Object.keys(base).length === 0)) return "must be a plain object, not a class instance or one that inherits entries";
    for (const id of Reflect.ownKeys(ids)) {
      if (typeof id !== "string") return "has an entry under a symbol, not a node ID";
      const entry = Object.getOwnPropertyDescriptor(ids, id);
      if (!entry || !entry.enumerable || !("value" in entry)) return `has an entry "${id}" that is hidden or computed, not a plain value`;
    }
    return null;
  }

  function isFiniteVec3(v) {
    return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
  }

  function fail(code, reason) {
    return { ok: false, code, reason };
  }

  /**
   * Dense Cholesky factorization A = L * L^T for an SPD n x n matrix,
   * solving A * X = B for all three coordinate columns (x, y, z).
   */
  function solveSpdCholesky3(n, matrix, bx, by, bz) {
    const L = new Float64Array(n * n);

    for (let i = 0; i < n; i++) {
      const origDiag = matrix[i * n + i];
      const rowI = i * n;
      for (let j = 0; j <= i; j++) {
        let sum = matrix[rowI + j];
        const rowJ = j * n;
        for (let k = 0; k < j; k++) {
          sum -= L[rowI + k] * L[rowJ + k];
        }
        if (i === j) {
          if (!Number.isFinite(sum) || sum <= CHOLESKY_REL_PIVOT_TOL * Math.max(1, origDiag)) {
            return { ok: false, pivotIndex: i };
          }
          L[rowI + i] = Math.sqrt(sum);
        } else {
          L[rowI + j] = sum / L[rowJ + j];
        }
      }
    }

    function solveOne(b) {
      const y = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let sum = b[i];
        const rowI = i * n;
        for (let k = 0; k < i; k++) {
          sum -= L[rowI + k] * y[k];
        }
        y[i] = sum / L[rowI + i];
      }
      const x = new Float64Array(n);
      for (let i = n - 1; i >= 0; i--) {
        let sum = y[i];
        for (let k = i + 1; k < n; k++) {
          sum -= L[k * n + i] * x[k];
        }
        x[i] = sum / L[i * n + i];
      }
      return x;
    }

    return { ok: true, x: solveOne(bx), y: solveOne(by), z: solveOne(bz) };
  }

  /** Symmetric 3x3 Jacobi eigensolver. */
  function symmetricEigen3x3(s00, s01, s02, s11, s12, s22) {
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
      let p = 0;
      let q = 1;
      let maxOff = Math.abs(a[0][1]);
      if (Math.abs(a[0][2]) > maxOff) {
        p = 0;
        q = 2;
        maxOff = Math.abs(a[0][2]);
      }
      if (Math.abs(a[1][2]) > maxOff) {
        p = 1;
        q = 2;
        maxOff = Math.abs(a[1][2]);
      }
      if (maxOff <= eps) break;

      const app = a[p][p];
      const aqq = a[q][q];
      const apq = a[p][q];
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
      const c = 1 / Math.hypot(1, t);
      const s = t * c;

      a[p][p] = app - t * apq;
      a[q][q] = aqq + t * apq;
      a[p][q] = 0;
      a[q][p] = 0;

      for (let r = 0; r < 3; r++) {
        if (r === p || r === q) continue;
        const arp = a[r][p];
        const arq = a[r][q];
        a[r][p] = c * arp - s * arq;
        a[p][r] = a[r][p];
        a[r][q] = s * arp + c * arq;
        a[q][r] = a[r][q];
      }
      for (let r = 0; r < 3; r++) {
        const vrp = v[r][p];
        const vrq = v[r][q];
        v[r][p] = c * vrp - s * vrq;
        v[r][q] = s * vrp + c * vrq;
      }
    }

    return {
      values: [a[0][0], a[1][1], a[2][2]],
      vectors: [
        [v[0][0], v[1][0], v[2][0]],
        [v[0][1], v[1][1], v[2][1]],
        [v[0][2], v[1][2], v[2][2]],
      ],
    };
  }

  /** The power of two just below the largest coordinate, or 1 when all are zero. */
  function unitOf(points) {
    const largest = points.reduce((most, p) => Math.max(most, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])), 0);
    return largest === 0 ? 1 : 2 ** Math.min(1023, Math.floor(Math.log2(largest)));
  }

  /**
   * Translation- and rotation-invariant planarity test in metres using the
   * centroid-centered 3x3 scatter matrix best-fit plane.
   */
  function checkPlanarity(points_m, tolerance_m) {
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
    const first = points_m[0];
    const fromFirst = points_m.map((p) => [p[0] / far - first[0] / far, p[1] / far - first[1] / far, p[2] / far - first[2] / far]);
    const c = [0, 1, 2].map((k) => fromFirst.reduce((sum, p) => sum + p[k], 0) / m);
    const fromMiddle = fromFirst.map((p) => [p[0] - c[0], p[1] - c[1], p[2] - c[2]]);
    const near = unitOf(fromMiddle);
    const d = fromMiddle.map((p) => [p[0] / near, p[1] / near, p[2] / near]);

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
    const inMetres = (size) => {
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
    if (values[1] < values[minIdx]) minIdx = 1;
    if (values[2] < values[minIdx]) minIdx = 2;

    const rawN = vectors[minIdx];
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
   * Independent nodal equilibrium checker in kN.
   * Evaluates r_i = p_i + sum_{e incident to i} q_e * (x_other - x_i) at every free node.
   */
  function checkEquilibrium(input, freePositions_m, tolerance_kN) {
    const tol = tolerance_kN !== undefined ? tolerance_kN : DEFAULT_BALANCE_TOL_KN;
    if (!Number.isFinite(tol) || tol < 0) throw new RangeError("The equilibrium tolerance must be a finite number, zero or more.");
    for (const [name, record] of [["anchors_m", input.anchors_m], ["loads_kN", input.loads_kN], ["The free positions", freePositions_m]]) {
      const problem = record === undefined ? null : recordProblem(record);
      if (problem) throw new RangeError(`${name} ${problem}.`);
    }
    const anchorSet = new Set(Object.keys(input.anchors_m));
    const freeSet = new Set();
    for (let i = 0; i < input.branches.length; i++) {
      const b = input.branches[i];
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
    function posOf(id) {
      const a = own(input.anchors_m, id);
      if (a) return a;
      const f = own(freePositions_m, id);
      if (!f) throw new Error(`Missing position for free node "${id}" in equilibrium check.`);
      return f;
    }

    const residuals = new Map();
    const sumLoads = [0, 0, 0];
    for (let i = 0; i < freeIds.length; i++) {
      const id = freeIds[i];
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

    const sumAnchorPull = [0, 0, 0];
    for (let i = 0; i < input.branches.length; i++) {
      const b = input.branches[i];
      const pu = posOf(b.from);
      const pv = posOf(b.to);
      const q = b.q_kN_per_m;
      const fx = q * (pv[0] - pu[0]);
      const fy = q * (pv[1] - pu[1]);
      const fz = q * (pv[2] - pu[2]);

      if (anchorSet.has(b.from)) {
        sumAnchorPull[0] += fx;
        sumAnchorPull[1] += fy;
        sumAnchorPull[2] += fz;
      } else {
        const r = residuals.get(b.from);
        r[0] += fx;
        r[1] += fy;
        r[2] += fz;
      }

      if (anchorSet.has(b.to)) {
        sumAnchorPull[0] -= fx;
        sumAnchorPull[1] -= fy;
        sumAnchorPull[2] -= fz;
      } else {
        const r = residuals.get(b.to);
        r[0] -= fx;
        r[1] -= fy;
        r[2] -= fz;
      }
    }

    const perNode = new Map();
    const perNodeMagnitude = new Map();
    let maxResidual_kN = 0;
    let maxResidualNode = null;
    const unbalanced = [];

    for (let i = 0; i < freeIds.length; i++) {
      const id = freeIds[i];
      const r = residuals.get(id);
      const vec = cleanVec3(r[0], r[1], r[2]);
      const size = Math.hypot(vec[0], vec[1], vec[2]);
      const mag = Number.isNaN(size) ? Infinity : size;
      perNode.set(id, vec);
      perNodeMagnitude.set(id, mag);
      if (maxResidualNode === null || mag > maxResidual_kN) {
        maxResidual_kN = mag;
        maxResidualNode = id;
      }
      if (!Number.isFinite(mag) || mag > tol) {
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
      tolerance_kN: tol,
      perNode_kN: Object.fromEntries(perNode),
      perNodeMagnitude_kN: Object.fromEntries(perNodeMagnitude),
      maxResidual_kN,
      maxResidualNode,
      unbalancedNodes: unbalanced.map((u) => u.id),
      globalBalance_kN,
    };
  }

  /**
   * Solves a pin-jointed cable net in metres and kN via the linear Force Density Method.
   */
  function solveCableNet(input, options) {
    const opts = options || {};
    if (!input || typeof input !== "object") {
      return fail("invalid_input", "Cable net input must be an object.");
    }
    if (!input.anchors_m || typeof input.anchors_m !== "object" || Array.isArray(input.anchors_m)) {
      return fail("invalid_input", "anchors_m must be an object mapping anchor IDs to [x, y, z] metres.");
    }
    const anchorsProblem = recordProblem(input.anchors_m);
    if (anchorsProblem) return fail("invalid_input", `anchors_m ${anchorsProblem}.`);
    if (!Array.isArray(input.branches) || input.branches.length === 0) {
      return fail("invalid_input", "branches must be a non-empty array of cable branches.");
    }

    const balanceTolerance_kN =
      opts.balanceTolerance_kN !== undefined ? opts.balanceTolerance_kN : DEFAULT_BALANCE_TOL_KN;
    if (!Number.isFinite(balanceTolerance_kN) || balanceTolerance_kN <= 0) {
      return fail("invalid_input", "balanceTolerance_kN must be a finite positive number.");
    }
    if (
      opts.planarityTolerance_m !== undefined &&
      (!Number.isFinite(opts.planarityTolerance_m) || opts.planarityTolerance_m < 0)
    ) {
      return fail("invalid_input", "planarityTolerance_m must be a finite non-negative number.");
    }

    const anchorIds = Object.keys(input.anchors_m).sort();
    if (anchorIds.length === 0) {
      return fail("missing_anchors", "At least one anchor is required in anchors_m.");
    }

    const anchorsClean = new Map();
    for (let i = 0; i < anchorIds.length; i++) {
      const id = anchorIds[i];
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
      const idA = anchorIds[i];
      const pA = anchorsClean.get(idA);
      for (let j = i + 1; j < anchorIds.length; j++) {
        const idB = anchorIds[j];
        const pB = anchorsClean.get(idB);
        const dist = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
        if (dist <= COINCIDENT_ANCHOR_TOL_M) {
          return fail(
            "coincident_anchors",
            `Anchors "${idA}" and "${idB}" occupy the same position ([${pA.join(", ")}] m, distance ${dist.toExponential(2)} m).`,
          );
        }
      }
    }

    const anchorSet = new Set(anchorIds);
    const usedAnchors = new Set();
    const freeSet = new Set();
    const adjacency = new Map();

    function addAdj(u, v) {
      let setU = adjacency.get(u);
      if (!setU) {
        setU = new Set();
        adjacency.set(u, setU);
      }
      setU.add(v);
    }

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

    const loadsClean = new Map();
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

    if (freeIds.length > 0) {
      const visited = new Set(usedAnchors);
      const queue = [...usedAnchors];
      for (let head = 0; head < queue.length; head++) {
        const neighbors = adjacency.get(queue[head]);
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

    // Shift to a local origin (centroid of participating anchors) so large
    // survey/UTM coordinates solve with full double precision, then shift back.
    const originIds = usedAnchors.size > 0 ? [...usedAnchors].sort() : anchorIds;
    let ox = 0;
    let oy = 0;
    let oz = 0;
    for (let i = 0; i < originIds.length; i++) {
      const p = anchorsClean.get(originIds[i]);
      ox += p[0];
      oy += p[1];
      oz += p[2];
    }
    ox /= originIds.length;
    oy /= originIds.length;
    oz /= originIds.length;
    const outOfRange = (what) =>
      fail("out_of_range", `${what} is beyond what a number can hold, or lost to zero, so this net can't be solved.`);
    if (!isFiniteVec3([ox, oy, oz])) return outOfRange("The middle of the anchors");

    const anchorsLocal = new Map();
    for (let i = 0; i < anchorIds.length; i++) {
      const id = anchorIds[i];
      const p = anchorsClean.get(id);
      anchorsLocal.set(id, cleanVec3(p[0] - ox, p[1] - oy, p[2] - oz));
    }

    const freeLocal = new Map();
    const free = new Map();
    const n = freeIds.length;
    if (n > 0) {
      const freeIndex = new Map();
      for (let i = 0; i < n; i++) freeIndex.set(freeIds[i], i);

      const matrix = new Float64Array(n * n);
      const bx = new Float64Array(n);
      const by = new Float64Array(n);
      const bz = new Float64Array(n);

      for (let i = 0; i < n; i++) {
        const load = loadsClean.get(freeIds[i]);
        if (load) {
          bx[i] = load[0];
          by[i] = load[1];
          bz[i] = load[2];
        }
      }

      for (let idx = 0; idx < input.branches.length; idx++) {
        const b = input.branches[idx];
        const q = b.q_kN_per_m;
        const iu = freeIndex.get(b.from);
        const iv = freeIndex.get(b.to);

        if (iu !== undefined && iv !== undefined) {
          matrix[iu * n + iu] += q;
          matrix[iv * n + iv] += q;
          matrix[iu * n + iv] -= q;
          matrix[iv * n + iu] -= q;
        } else if (iu !== undefined) {
          const anchor = anchorsLocal.get(b.to);
          matrix[iu * n + iu] += q;
          bx[iu] += q * anchor[0];
          by[iu] += q * anchor[1];
          bz[iu] += q * anchor[2];
        } else if (iv !== undefined) {
          const anchor = anchorsLocal.get(b.from);
          matrix[iv * n + iv] += q;
          bx[iv] += q * anchor[0];
          by[iv] += q * anchor[1];
          bz[iv] += q * anchor[2];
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
        const lx = solved.x[i];
        const ly = solved.y[i];
        const lz = solved.z[i];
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
        freeLocal.set(freeIds[i], cleanVec3(lx, ly, lz));
        free.set(freeIds[i], cleanVec3(gx, gy, gz));
      }
    }

    const nodesLocal = new Map([...anchorsLocal, ...freeLocal]);
    const branchResults = [];
    const tension_kN = [];
    let maxTension_kN = 0;
    const anchorPullAccum = new Map();
    for (let i = 0; i < anchorIds.length; i++) {
      anchorPullAccum.set(anchorIds[i], [0, 0, 0]);
    }

    for (let idx = 0; idx < input.branches.length; idx++) {
      const b = input.branches[idx];
      const pu = nodesLocal.get(b.from);
      const pv = nodesLocal.get(b.to);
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
      if (tension > maxTension_kN) maxTension_kN = tension;
      const entry = {
        from: b.from,
        to: b.to,
        q_kN_per_m: b.q_kN_per_m,
        length_m,
        tension_kN: tension,
      };
      if (b.isEdge !== undefined) entry.isEdge = Boolean(b.isEdge);
      branchResults.push(entry);
      tension_kN.push(tension);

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

    const pulls = new Map();
    const pullMagnitudes = new Map();
    for (let i = 0; i < anchorIds.length; i++) {
      const id = anchorIds[i];
      const acc = anchorPullAccum.get(id);
      const vec = cleanVec3(acc[0], acc[1], acc[2]);
      const size = Math.hypot(vec[0], vec[1], vec[2]);
      if (!Number.isFinite(size)) return outOfRange(`The pull on anchor "${id}"`);
      pulls.set(id, vec);
      pullMagnitudes.set(id, size);
    }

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

    const activePoints = [];
    for (let i = 0; i < anchorIds.length; i++) {
      const id = anchorIds[i];
      if (usedAnchors.has(id)) activePoints.push(anchorsLocal.get(id));
    }
    for (let i = 0; i < freeIds.length; i++) {
      activePoints.push(freeLocal.get(freeIds[i]));
    }
    let planarity;
    try {
      planarity = checkPlanarity(activePoints, opts.planarityTolerance_m);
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
        maxTension_kN,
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

  // =========================================================================
  // Four-Corner Sail Topology & Geometry Helpers (all in metres & kN)
  // =========================================================================

  const FOUR_CORNER_IDS = ["A1", "A2", "A3", "A4"];

  function gridNodeId(i, j, n) {
    if (i === n && j === n) return "A1";
    if (i === 0 && j === n) return "A2";
    if (i === 0 && j === 0) return "A3";
    if (i === n && j === 0) return "A4";
    return `N_${i}_${j}`;
  }

  /** The dense solver's work grows with the sixth power of this, so a map can't be hung by a typing mistake. */
  const MAX_DIVISIONS = 24;

  /** Why a sail can't be built from `spec`, or null. The solver checks the anchors' values and the force densities. */
  function sailSpecProblem(spec) {
    if (!spec || !spec.anchors_m || !FOUR_CORNER_IDS.every((id) => isVec3Tuple(own(spec.anchors_m, id)))) return "A sail needs four corners, A1 to A4, each [x, y, z] in metres.";
    const { divisions, centerLoadZ_kN } = spec;
    if (divisions !== undefined && divisions !== 0 && !(Number.isInteger(divisions) && divisions >= 2 && divisions <= MAX_DIVISIONS)) return `divisions must be 0, or a whole number from 2 to ${MAX_DIVISIONS}.`;
    if (centerLoadZ_kN !== undefined && !Number.isFinite(centerLoadZ_kN)) return "centerLoadZ_kN must be a finite number.";
    return null;
  }

  /**
   * Builds a 4-corner cable-net sail definition (in metres & kN) ready for `solveCableNet`.
   *
   * - `divisions === 0`: 4-spoke surrogate (`A1..A4` -> `C`), matching `fixtures.json`.
   * - `divisions >= 2`: N x N subdivided hypar cable net with stiffer perimeter edge cables.
   */
  function buildFourCornerSailNet(spec) {
    const problem = sailSpecProblem(spec);
    if (problem) throw new RangeError(problem);
    const divisions = spec.divisions !== undefined ? spec.divisions : 6;
    const qInt = spec.qInterior_kN_per_m !== undefined ? spec.qInterior_kN_per_m : 2.0;
    const qEdge = spec.qEdge_kN_per_m !== undefined ? spec.qEdge_kN_per_m : 6.0;
    const qA4Factor = spec.qA4Factor !== undefined ? spec.qA4Factor : 1.0;
    const centerLoadZ = spec.centerLoadZ_kN !== undefined ? spec.centerLoadZ_kN : 0;

    const anchors_m = {
      A1: [spec.anchors_m.A1[0], spec.anchors_m.A1[1], spec.anchors_m.A1[2]],
      A2: [spec.anchors_m.A2[0], spec.anchors_m.A2[1], spec.anchors_m.A2[2]],
      A3: [spec.anchors_m.A3[0], spec.anchors_m.A3[1], spec.anchors_m.A3[2]],
      A4: [spec.anchors_m.A4[0], spec.anchors_m.A4[1], spec.anchors_m.A4[2]],
    };
    const branches = [];
    const loads_kN = {};
    const quads = [];

    if (divisions === 0) {
      branches.push(
        { from: "A1", to: "C", q_kN_per_m: qInt, isEdge: true },
        { from: "A2", to: "C", q_kN_per_m: qInt, isEdge: true },
        { from: "A3", to: "C", q_kN_per_m: qInt, isEdge: true },
        { from: "A4", to: "C", q_kN_per_m: qInt * qA4Factor, isEdge: true },
      );
      if (centerLoadZ !== 0) {
        loads_kN.C = [0, 0, centerLoadZ];
      }
      return { anchors_m, branches, loads_kN, quads, centerNodeId: "C", divisions: 0 };
    }

    const n = divisions;
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i < n; i++) {
        const isEdge = j === 0 || j === n;
        const touchesA4 = j === 0 && i === n - 1;
        const q = (isEdge ? qEdge : qInt) * (touchesA4 ? qA4Factor : 1);
        branches.push({
          from: gridNodeId(i, j, n),
          to: gridNodeId(i + 1, j, n),
          q_kN_per_m: q,
          isEdge,
        });
      }
    }
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j < n; j++) {
        const isEdge = i === 0 || i === n;
        const touchesA4 = i === n && j === 0;
        const q = (isEdge ? qEdge : qInt) * (touchesA4 ? qA4Factor : 1);
        branches.push({
          from: gridNodeId(i, j, n),
          to: gridNodeId(i, j + 1, n),
          q_kN_per_m: q,
          isEdge,
        });
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        quads.push([
          gridNodeId(i, j, n),
          gridNodeId(i + 1, j, n),
          gridNodeId(i + 1, j + 1, n),
          gridNodeId(i, j + 1, n),
        ]);
      }
    }

    const mid = Math.floor(n / 2);
    const centerNodeId = gridNodeId(mid, mid, n);
    if (centerLoadZ !== 0) {
      loads_kN[centerNodeId] = [0, 0, centerLoadZ];
    }
    return { anchors_m, branches, loads_kN, quads, centerNodeId, divisions: n };
  }

  /**
   * One-call convenience solver for a four-corner sail in metres & kN.
   * Ideal entry point for map/viewer integrations.
   */
  function solveFourCornerSail(spec, options) {
    const problem = sailSpecProblem(spec);
    if (problem) return { ok: false, code: "invalid_input", reason: problem, net: null };
    const net = buildFourCornerSailNet(spec);
    const result = solveCableNet(net, options);
    if (!result.ok) {
      return { ok: false, code: result.code, reason: result.reason, net };
    }
    return { ok: true, net, solution: result.solution };
  }

  /**
   * Computes the Z coordinate (in metres) that puts `targetAnchorId` exactly
   * in the plane defined by the other three anchors. Returns null if the other
   * three anchors define a vertical or degenerate plane.
   */
  function planeZForFourthCorner(anchors_m, targetAnchorId) {
    const others = FOUR_CORNER_IDS.filter((id) => id !== targetAnchorId).map((id) => anchors_m[id]);
    if (others.length !== 3 || !anchors_m[targetAnchorId]) return null;
    const p0 = others[0];
    const p1 = others[1];
    const p2 = others[2];
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (!(Math.abs(nz) >= 1e-9)) return null;
    const t = anchors_m[targetAnchorId];
    const z = p0[2] - (nx * (t[0] - p0[0]) + ny * (t[1] - p0[1])) / nz;
    return Number.isFinite(z) ? z : null;
  }

  return {
    FOUR_CORNER_IDS,
    solveCableNet,
    checkEquilibrium,
    checkPlanarity,
    buildFourCornerSailNet,
    solveFourCornerSail,
    planeZForFourthCorner,
  };
});
