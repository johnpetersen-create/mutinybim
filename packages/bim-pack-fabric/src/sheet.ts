/**
 * Live structural calculation sheet template (`fabric.cable_net_calc`) on `CALC_SHEET_POINT`.
 *
 * Every printed number comes exclusively from executing the registered `fabric.force_density`
 * calc on the block's stored case input. Nothing is typed in or cached. Invalid or missing
 * inputs return a `PackRefusal`, so the sheet prints only the refusal and zero numbers.
 */
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import {
  optionPieces,
  readOptionPieces,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { activePackSet, CALC_POINT, type CalcContext } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { FABRIC_CALC, FABRIC_SHEET } from "./ids";
import type { CableNetInput, CableNetSolution } from "./solver";

export const FABRIC_SHEET_ID = FABRIC_SHEET.cableNet;

export type CableNetDisplayMode = "model" | "metric" | "imperial";

export type CableNetSheetOptions = Readonly<Record<string, string | number | boolean>>;

export const FALLBACK_CALC_CRITERIA: CalcContext["criteria"] = {
  id: "fabric-sheet-default",
  version: "1.0.0",
  title: "Cable-net calculation sheet criteria",
  electrical: {
    branchVoltageDropPct: 3,
    feederVoltageDropPct: 2,
    combinedVoltageDropPct: 5,
    powerFactor: 0.9,
    ambientC: 30,
  },
};

export const M_TO_FT = to(qty("length", 1, "m"), "ft");
export const KN_TO_KIP = to(qty("force", 1, "kN"), "kip");

/** Encodes one cable-net case as flat block options (`<= 400` chars per value). */
export function cableNetSheetOptions(
  caseTitle: string,
  input: CableNetInput,
  display: CableNetDisplayMode = "model",
): CableNetSheetOptions {
  return {
    caseTitle,
    display,
    ...optionPieces("net", JSON.stringify(input)),
  };
}

/** Decodes a stored case from block options; never falls back to defaults on missing or bad input. */
export function cableNetInputFromSheet(
  options: Readonly<Record<string, unknown>> | undefined,
):
  | { readonly ok: true; readonly caseTitle: string; readonly display: CableNetDisplayMode; readonly rawInput: unknown }
  | { readonly refused: string } {
  if (!options) {
    return { refused: "Cable-net sheet requires case options (caseTitle and net0..)." };
  }
  const caseTitle = typeof options.caseTitle === "string" && options.caseTitle.trim().length > 0
    ? options.caseTitle.trim()
    : "Cable-net case";

  const rawDisplay = options.display;
  let display: CableNetDisplayMode = "model";
  if (rawDisplay !== undefined) {
    if (rawDisplay !== "model" && rawDisplay !== "metric" && rawDisplay !== "imperial") {
      return { refused: `Cable-net sheet (${caseTitle}): display must be "model", "metric", or "imperial".` };
    }
    display = rawDisplay;
  }

  const rawJson = readOptionPieces(options, "net");
  if (rawJson === null) {
    return { refused: `Cable-net sheet (${caseTitle}): missing cable-net input (option net0).` };
  }
  if (typeof rawJson !== "string") {
    return { refused: `Cable-net sheet (${caseTitle}): ${rawJson.refused}.` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "invalid JSON";
    return { refused: `Cable-net sheet (${caseTitle}): malformed net JSON (${msg}).` };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { refused: `Cable-net sheet (${caseTitle}): net input must be a JSON object.` };
  }
  return { ok: true, caseTitle, display, rawInput: parsed };
}

export function fmtNum(v: number, decimals = 3): string {
  if (!Number.isFinite(v)) return "—";
  if (v !== 0 && Math.abs(v) < 1e-4) return v.toExponential(2);
  return v.toFixed(decimals);
}

export function fmtResidual(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  return v.toExponential(2);
}

export function roundForCalc(v: number, decimals = 4): number {
  if (!Number.isFinite(v)) return Number.NaN;
  const factor = Math.pow(10, decimals);
  return Math.round(v * factor) / factor;
}

function numericCalcValue(
  values: readonly { readonly key: string; readonly value: number | string | boolean | null }[],
  key: string,
): number | null {
  const hit = values.find((v) => v.key === key);
  return hit && typeof hit.value === "number" && Number.isFinite(hit.value) ? hit.value : null;
}

/** Builds the `CalcSheetSpec` for one solved `fabric.force_density` run in metric or US units. */
export function cableNetCalcSheetSpec(
  caseTitle: string,
  unitSystem: "metric" | "imperial",
  calcValues: readonly { readonly key: string; readonly value: number | string | boolean | null }[],
  calcIssues: readonly { readonly severity: "error" | "warning" | "info"; readonly message: string }[],
  sol: CableNetSolution,
): CalcSheetSpec {
  const metric = unitSystem === "metric";
  const lenUnit = metric ? "m" : "ft";
  const forceUnit = metric ? "kN" : "kip";
  const qUnit = metric ? "kN/m" : "kip/ft";

  const convLen = (m: number): number => (metric ? m : to(qty("length", m, "m"), "ft"));
  const convForce = (kN: number): number => (metric ? kN : to(qty("force", kN, "kN"), "kip"));
  const convQ = (qKnPerM: number): number => (metric ? qKnPerM : (qKnPerM * KN_TO_KIP) / M_TO_FT);

  const maxTensionKN = numericCalcValue(calcValues, "max_tension_kN");
  const minTensionKN = numericCalcValue(calcValues, "min_tension_kN");
  const maxAnchorPullKN = numericCalcValue(calcValues, "max_anchor_pull_kN");
  const maxResidualKN = numericCalcValue(calcValues, "max_residual_kN");
  const outOfPlaneMaxM = numericCalcValue(calcValues, "out_of_plane_max_m");

  if (
    maxTensionKN === null ||
    minTensionKN === null ||
    maxAnchorPullKN === null ||
    maxResidualKN === null ||
    outOfPlaneMaxM === null
  ) {
    throw new Error("fabric.force_density did not return all expected numeric outputs.");
  }

  const freeCount = Object.keys(sol.free_m).length;
  const spanDisp = convLen(sol.span_m);
  const devDisp = convLen(outOfPlaneMaxM);
  const resDisp = convForce(maxResidualKN);

  const inputs: CalcSheetInput[] = [
    {
      key: "max_tension",
      label: "Max branch tension",
      unit: forceUnit,
      bind: { from: "typed", value: roundForCalc(convForce(maxTensionKN), 3) },
      basis: `fabric.force_density (${sol.branches.length} branches)`,
    },
    {
      key: "min_tension",
      label: "Min branch tension",
      unit: forceUnit,
      bind: { from: "typed", value: roundForCalc(convForce(minTensionKN), 3) },
      basis: "fabric.force_density",
    },
    {
      key: "max_anchor_pull",
      label: "Max anchor pull",
      unit: forceUnit,
      bind: { from: "typed", value: roundForCalc(convForce(maxAnchorPullKN), 3) },
      basis: "net force on governing anchor",
    },
    {
      key: "max_residual",
      label: "Leftover nodal force",
      unit: forceUnit,
      bind: { from: "typed", value: resDisp },
      basis: `max residual across ${freeCount} free node(s); ${sol.equilibrium.balanced ? "balanced" : "unbalanced"}`,
    },
    {
      key: "out_of_plane",
      label: "Distance from flat",
      unit: lenUnit,
      bind: { from: "typed", value: roundForCalc(devDisp, 3) },
      basis: sol.planar
        ? `WARNING: FLAT (planar) over ${fmtNum(spanDisp, 2)} ${lenUnit} span`
        : `3D curved over ${fmtNum(spanDisp, 2)} ${lenUnit} span`,
    },
  ];

  const branchRows = sol.branches.map((b) => [
    `${b.from} - ${b.to}`,
    fmtNum(convQ(b.q_kN_per_m), 3),
    fmtNum(convLen(b.length_m), 3),
    fmtNum(convForce(b.tension_kN), 3),
  ]);

  const anchorRows = Object.entries(sol.pull_on_anchor_kN).map(([id, vec]) => [
    id,
    fmtNum(convForce(vec[0]), 3),
    fmtNum(convForce(vec[1]), 3),
    fmtNum(convForce(vec[2]), 3),
    fmtNum(convForce(sol.pullMagnitude_kN[id] ?? 0), 3),
  ]);

  const otherWarnings = calcIssues.filter((i) => i.severity === "warning" && !/planar/i.test(i.message));
  const hasPlanarWarning = sol.planar || calcIssues.some((i) => i.severity === "warning" && /planar/i.test(i.message));
  const statusRows: string[][] = [
    [
      "Geometry",
      hasPlanarWarning
        ? `WARNING: FLAT (planar, max deviation ${fmtNum(devDisp, 4)} ${lenUnit} over ${fmtNum(spanDisp, 2)} ${lenUnit} span)`
        : `3D curved (max deviation ${fmtNum(devDisp, 3)} ${lenUnit} over ${fmtNum(spanDisp, 2)} ${lenUnit} span)`,
    ],
    [
      "Nodal balance",
      `Max leftover force = ${fmtResidual(resDisp)} ${forceUnit} (${sol.equilibrium.balanced ? "balanced" : "unbalanced"})`,
    ],
    ...(hasPlanarWarning
      ? [
          [
            "Flat warning",
            `All corners lie in one plane (deviation ${fmtNum(devDisp, 4)} ${lenUnit} over ${fmtNum(spanDisp, 2)} ${lenUnit} span); a flat cable net carries no anticlastic double curvature against transverse loads.`,
          ],
        ]
      : []),
    ...otherWarnings.map((w) => ["Warning", w.message]),
  ];

  return {
    template: FABRIC_SHEET_ID,
    title: caseTitle,
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      {
        section: "Schek (1974)",
        note: "Pin-jointed cable net, force density method (fabric.force_density); not membrane stress, stretch, wind, or cutting patterns.",
      },
    ],
    sections: [
      {
        title: "Branches (lengths & tensions)",
        headers: ["Branch", `q (${qUnit})`, `Length (${lenUnit})`, `Tension (${forceUnit})`],
        rows: branchRows,
      },
      {
        title: "Anchor pulls (net on anchor)",
        headers: ["Anchor", `Fx (${forceUnit})`, `Fy (${forceUnit})`, `Fz (${forceUnit})`, `Mag (${forceUnit})`],
        rows: anchorRows,
      },
      {
        title: "Equilibrium & planarity",
        headers: ["Check", "Detail"],
        rows: statusRows,
      },
    ],
    result: { key: "max_anchor_pull", label: `Max anchor pull (${forceUnit})` },
  };
}

export const FABRIC_CABLE_NET_SHEET: CalcSheetTemplateRow = {
  id: FABRIC_SHEET_ID,
  label: "Cable-net force density",
  discipline: "structure",
  build(model: ModelState, request) {
    const decoded = cableNetInputFromSheet(request.options);
    if ("refused" in decoded) return decoded;

    const calc = activePackSet()
      .items(CALC_POINT)
      .find((c) => c.info.id === FABRIC_CALC.forceDensity);
    if (!calc) {
      return { refused: `Add-on calc ${FABRIC_CALC.forceDensity} is not loaded in this model.` };
    }

    const res = calc.execute(decoded.rawInput, {
      code: null,
      criteria: FALLBACK_CALC_CRITERIA,
      model,
    });
    if (!res.ok) {
      return { refused: `Refused (${decoded.caseTitle}): ${res.reason}` };
    }

    const sol = res.output.detail as CableNetSolution;
    const unitSystem: "metric" | "imperial" =
      decoded.display === "model" ? unitSystemOf(model) : decoded.display;

    return cableNetCalcSheetSpec(
      decoded.caseTitle,
      unitSystem,
      res.output.values,
      res.output.issues,
      sol,
    );
  },
};
