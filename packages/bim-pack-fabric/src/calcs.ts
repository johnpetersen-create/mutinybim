import { z } from "zod";
import { defineCalc, type CalcValue } from "@permitzip/bim-pack/runtime";
import { FABRIC_CALC } from "./ids";
import { recordProblem, solveCableNet, type CableNetInput, type CableNetSolution } from "./solver";

type CalcCitation = CalcValue["cite"][number];

export const FDM_CITE: CalcCitation = {
  source: "method",
  code: "Schek (1974)",
  edition: null,
  clause: "The Force Density Method for Form Finding and Computation of General Networks",
  detail: "Computer Methods in Applied Mechanics and Engineering, 3(1), 115-134",
  text: "Schek (1974), The Force Density Method for Form Finding and Computation of General Networks, CMAME 3(1):115-134",
};

export const vec3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

/**
 * Ids are kept as written. Trimming them would let "C" and "C " fall together,
 * and one load or anchor replace the other without a word. Zod's records skip
 * an entry named "__proto__", so no node may have that name.
 */
const nodeId = z
  .string()
  .refine((id) => id.length > 0 && id === id.trim(), "a node ID must be non-blank, with no spaces before or after it")
  .refine((id) => id !== "__proto__", 'a node can\'t be named "__proto__"');

/** A vector for each node. What the record would skip, or have to run, is refused before it gets there. */
const byNode = z.preprocess((given, ctx) => {
  if (given === null || typeof given !== "object") return given;
  const problem = Object.hasOwn(given, "__proto__") ? 'can\'t have a node named "__proto__"' : recordProblem(given);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
  return problem ? z.NEVER : given;
}, z.record(nodeId, vec3Schema));

const branchSchema = z
  .object({
    from: nodeId,
    to: nodeId,
    q_kN_per_m: z.number().finite().positive("force density q_kN_per_m must be strictly positive (> 0)"),
  })
  .strict();

export const forceDensityInputSchema = z
  .object({
    anchors_m: byNode,
    branches: z.array(branchSchema).min(1, "at least one cable branch is required"),
    loads_kN: byNode.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const input: CableNetInput = {
      anchors_m: data.anchors_m,
      branches: data.branches,
      ...(data.loads_kN !== undefined ? { loads_kN: data.loads_kN } : {}),
    };
    const res = solveCableNet(input);
    if (!res.ok) {
      ctx.addIssue({
        code: "custom",
        message: res.reason,
      });
    }
  });

function fmtVec(v: readonly [number, number, number]): string {
  return `(${v[0].toFixed(3)}, ${v[1].toFixed(3)}, ${v[2].toFixed(3)})`;
}

export const FABRIC_FORCE_DENSITY_CALC = defineCalc({
  id: FABRIC_CALC.forceDensity,
  version: "0.1.0",
  domain: "fabric",
  title: "Cable-net form-finding (force density method)",
  summary:
    "Computes equilibrium node positions (m), branch tensions (kN), 3D anchor pull vectors (kN), nodal residuals, and planarity for a pin-jointed cable net via the linear Force Density Method. Cable net only: not a fabric membrane solver; does not model wind, stretch, or cutting patterns.",
  codeFamily: null,
  needsModel: false,
  input: forceDensityInputSchema,
  example: {
    anchors_m: {
      A1: [2, 2, 1],
      A2: [-2, 2, -1],
      A3: [-2, -2, 1],
      A4: [2, -2, -1],
    },
    branches: [
      { from: "A1", to: "C", q_kN_per_m: 2 },
      { from: "A2", to: "C", q_kN_per_m: 2 },
      { from: "A3", to: "C", q_kN_per_m: 2 },
      { from: "A4", to: "C", q_kN_per_m: 2 },
    ],
    loads_kN: {},
  },
  run(input) {
    const netInput: CableNetInput = {
      anchors_m: input.anchors_m,
      branches: input.branches,
      ...(input.loads_kN !== undefined ? { loads_kN: input.loads_kN } : {}),
    };
    const solved = solveCableNet(netInput);
    if (!solved.ok) {
      throw new Error(solved.reason);
    }
    const sol: CableNetSolution = solved.solution;

    let maxTension = 0;
    let minTension = Number.POSITIVE_INFINITY;
    for (const t of sol.tension_kN) {
      if (t > maxTension) maxTension = t;
      if (t < minTension) minTension = t;
    }
    if (!Number.isFinite(minTension)) minTension = 0;

    let maxAnchorPull = 0;
    for (const mag of Object.values(sol.pullMagnitude_kN)) {
      if (mag > maxAnchorPull) maxAnchorPull = mag;
    }

    const freeCount = Object.keys(sol.free_m).length;
    const anchorCount = Object.keys(sol.anchors_m).length;

    const issues: {
      readonly severity: "error" | "warning" | "info";
      readonly message: string;
      readonly cite: readonly CalcCitation[];
    }[] = [
      {
        severity: "info",
        message:
          "Cable-net form-finding by linear force density only; not a fabric membrane solver and says nothing about wind loads, material stretch, or cutting patterns.",
        cite: [FDM_CITE],
      },
    ];

    if (sol.planar) {
      issues.push({
        severity: "warning",
        message: `Solved cable net is planar (max out-of-plane deviation ${sol.outOfPlaneMax_m.toExponential(2)} m over span ${sol.span_m.toFixed(3)} m); a flat cable net carries no anticlastic double curvature against transverse loads.`,
        cite: [FDM_CITE],
      });
    }

    if (sol.unusedAnchors.length > 0) {
      issues.push({
        severity: "warning",
        message: `Declared anchor(s) have no attached branches (pull reported as [0, 0, 0] kN): ${sol.unusedAnchors.join(", ")}.`,
        cite: [FDM_CITE],
      });
    }

    const anchorSummary = Object.entries(sol.pull_on_anchor_kN)
      .map(([id, vec]) => `${id}: ${fmtVec(vec)} kN (|F|=${Math.hypot(...vec).toFixed(3)} kN)`)
      .join("; ");

    return {
      values: [
        { key: "max_tension_kN", label: "Maximum branch tension", value: maxTension, unit: "kN", cite: [FDM_CITE] },
        { key: "min_tension_kN", label: "Minimum branch tension", value: minTension, unit: "kN", cite: [FDM_CITE] },
        { key: "max_anchor_pull_kN", label: "Maximum anchor pull magnitude", value: maxAnchorPull, unit: "kN", cite: [FDM_CITE] },
        { key: "max_residual_kN", label: "Maximum nodal residual", value: sol.equilibrium.maxResidual_kN, unit: "kN", cite: [FDM_CITE] },
        { key: "out_of_plane_max_m", label: "Maximum out-of-plane deviation", value: sol.outOfPlaneMax_m, unit: "m", cite: [FDM_CITE] },
        { key: "planar", label: "Planar (flat) geometry", value: sol.planar, unit: null, cite: [FDM_CITE] },
        { key: "free_node_count", label: "Free nodes", value: freeCount, unit: null, cite: [FDM_CITE] },
        { key: "branch_count", label: "Cable branches", value: sol.branches.length, unit: null, cite: [FDM_CITE] },
      ],
      steps: [
        {
          label: "Assemble force-density system",
          detail: `Built SPD stiffness matrix for ${freeCount} free node(s), ${anchorCount} anchor(s), and ${sol.branches.length} tension branch(es) with q_e > 0.`,
          cite: [FDM_CITE],
        },
        {
          label: "Solve equilibrium & verify nodal residuals",
          detail: `Solved free node positions via Cholesky factorization; max nodal force residual = ${sol.equilibrium.maxResidual_kN.toExponential(2)} kN (balanced: ${sol.equilibrium.balanced}).`,
          cite: [FDM_CITE],
        },
        {
          label: "Anchor pulls (force exerted by net on each anchor)",
          detail: anchorSummary,
          cite: [FDM_CITE],
        },
        {
          label: "Planarity check",
          detail: `Best-fit plane max deviation = ${sol.outOfPlaneMax_m.toFixed(4)} m (span = ${sol.span_m.toFixed(3)} m) -> ${sol.planar ? "planar (flat)" : "non-planar (3D curved)"}.`,
          cite: [FDM_CITE],
        },
      ],
      issues,
      detail: sol,
    };
  },
});
