import { DEFAULT_UNIT_SYSTEM, fineLengthText, type FittingFamily, type FittingFamilyRow, type RunSize, type UnitSystem } from "@permitzip/bim-kernel";
import {
  CONDUIT_BEND_METHODS,
  CONDUIT_MAX_BENDS_DEG,
  CONDUIT_TRADE_SIZES,
  conduitEnvelope,
  conduitProduct,
  conduitSizeIssue,
  conduitTradeInches,
  racewayBendCodeCitation,
  racewayMinBendRadiusMm,
  type ConduitBendMethod,
} from "./products";

/**
 * Conduit and service-entrance cable fittings the Electrical add-on routes with:
 * - `conduit.bend`: a bend up to 90°. Raceways use NEC 2023 Ch. 9 Table 2
 *   and the 360° limit between pull points.
 * - `conduit.cable_bend`: dedicated Type SER/SEU service-entrance cable bend.
 *   Both families refuse cable bends when the outside diameter is unknown.
 * - `conduit.cap`: a cap or plug closing an open end.
 */

const BEND_ID = "conduit.bend";
const CABLE_BEND_ID = "conduit.cable_bend";
const CAP_ID = "conduit.cap";

const BEND: FittingFamily = {
  id: BEND_ID,
  name: "Conduit bend",
  smacnaType: "",
  domain: "conduit",
  fittingTypes: ["elbow"],
  shapes: ["conduit"],
  angles: "any",
  maxTurnDeg: 90,
  params: [
    { key: "method", label: "Bent with", kind: "choice", options: [...CONDUIT_BEND_METHODS], default: "other" },
    // The kernel scales this ratio by the nominal trade size.
    { key: "r_over_w", label: "Radius / trade size", kind: "number", unit: "ratio", default: 8, min: 1, max: 40 },
  ],
  geometry: "radius_elbow",
  loss: "not_calculated",
  description: "A field bend or factory elbow up to 90°. Raceways use NEC 2023 Ch. 9 Table 2. Type SER/SEU bends require a verified cable outside diameter.",
};

const CABLE_BEND: FittingFamily = {
  id: CABLE_BEND_ID,
  name: "SE cable bend",
  smacnaType: "",
  domain: "conduit",
  fittingTypes: ["elbow"],
  shapes: ["conduit"],
  angles: "any",
  maxTurnDeg: 90,
  params: [
    { key: "r_over_w", label: "Radius / trade size", kind: "number", unit: "ratio", default: 5.5, min: 1, max: 40 },
  ],
  geometry: "radius_elbow",
  loss: "not_calculated",
  description: "A Type SER/SEU service-entrance cable bend. Verifying the minimum bend radius requires the cable outside diameter (NEC 2023 §338.24).",
};

const CAP: FittingFamily = {
  id: CAP_ID,
  name: "Conduit cap",
  smacnaType: "",
  domain: "conduit",
  fittingTypes: ["cap"],
  shapes: ["conduit"],
  params: [],
  geometry: "flat_cap",
  loss: "not_calculated",
  description: "A cap or plug closing a conduit's open end (a stub-up or a spare way in a duct bank).",
};

function methodOf(given: Readonly<Record<string, number | string | boolean>> | undefined): ConduitBendMethod {
  return given?.["method"] === "one_shot" ? "one_shot" : "other";
}

type ConduitSize = Extract<RunSize, { shape: "conduit" }>;

function bendLabel(size: ConduitSize, units: UnitSystem): string {
  const tradeIn = conduitTradeInches(size.tradeSizeMm);
  const trade = CONDUIT_TRADE_SIZES.find((t) => t.inches === tradeIn);
  const name = size.conduitType.toUpperCase();
  if (!trade) return `${fineLengthText(size.tradeSizeMm, units)} ${name}`;
  return units === "metric" ? `${name} (metric designator ${trade.metric})` : `${trade.label} ${name}`;
}

/** Use the same precision for lint and placement, including bends near the 0.5 mm tolerance. */
export function undersizedBendMessage(size: ConduitSize, actualMm: number, minimumMm: number, units: UnitSystem): string {
  return `${bendLabel(size, units)} bend radius ${fineLengthText(actualMm, units)} is below minimum ${fineLengthText(minimumMm, units)} per ${racewayBendCodeCitation(size.conduitType)}`;
}

/** Refuse a bend when its minimum radius is unknown or the specified radius is too small. */
export function conduitBendRadiusIssue(
  size: RunSize,
  params?: Readonly<Record<string, number | string | boolean>>,
  units: UnitSystem = DEFAULT_UNIT_SYSTEM,
): string | null {
  if (size.shape !== "conduit") return null;
  const method = methodOf(params);
  const minRadiusMm = racewayMinBendRadiusMm(size, method);
  if (minRadiusMm === null) {
    const cite = racewayBendCodeCitation(size.conduitType);
    const label = bendLabel(size, units);
    if (conduitProduct(size.conduitType)?.isCable) {
      return `${label} bend requires a verified cable outside diameter (${cite}). Nominal size alone cannot establish the minimum radius`;
    }
    return `${label} has no listed minimum bend radius (${cite}); pick a listed trade size`;
  }
  const rawR = params?.["r_over_w"];
  const rOverW = typeof rawR === "number" ? rawR : typeof rawR === "string" && rawR.trim() !== "" ? Number(rawR) : NaN;
  if (!Number.isFinite(rOverW) || rOverW <= 0) return null;
  const actualMm = rOverW * size.tradeSizeMm;
  if (actualMm >= minRadiusMm - 0.5) return null;
  return undersizedBendMessage(size, actualMm, minRadiusMm, units);
}

export const CONDUIT_FITTINGS: readonly FittingFamilyRow[] = [
  {
    family: BEND,
    defaults: [{ scope: "conduit", slot: "elbow_round", choice: { family: BEND_ID } }],
    mismatch: (_family, fitting) => {
      for (const size of fitting.sizes) {
        const why = conduitSizeIssue(size);
        if (why) return why;
        const bendWhy = conduitBendRadiusIssue(size, fitting.params);
        if (bendWhy) return bendWhy;
      }
      return null;
    },
    sizedParams: (_family, sizes, given): Readonly<Record<string, number | string>> => {
      const size = sizes[0];
      if (size?.shape !== "conduit") return {};
      const radius = racewayMinBendRadiusMm(size, methodOf(given));
      return radius === null ? {} : { r_over_w: Math.round((radius / size.tradeSizeMm) * 1000) / 1000 };
    },
    sizeIssue: conduitSizeIssue,
    runEnvelope: conduitEnvelope,
    runTurnLimit: {
      maxDeg: CONDUIT_MAX_BENDS_DEG,
      reason: "conduit may bend at most 360° between pull points (NEC 358.26, 344.26, 342.26, 352.26, 348.26). End the run at a pull box and route on from it",
      appliesTo: (size) => size.shape === "conduit" && !conduitProduct(size.conduitType)?.isCable,
    },
  },
  {
    family: CABLE_BEND,
    mismatch: (_family, fitting) => {
      for (const size of fitting.sizes) {
        if (size.shape === "conduit" && !conduitProduct(size.conduitType)?.isCable) {
          return `${CABLE_BEND.name} is for Type SER/SEU service-entrance cable (NEC 2023 §338.24), not ${size.conduitType.toUpperCase()} raceway`;
        }
        const why = conduitSizeIssue(size);
        if (why) return why;
        const bendWhy = conduitBendRadiusIssue(size, fitting.params);
        if (bendWhy) return bendWhy;
      }
      return null;
    },
    sizedParams: (_family, sizes, given): Readonly<Record<string, number | string>> => {
      const size = sizes[0];
      if (size?.shape !== "conduit") return {};
      const radius = racewayMinBendRadiusMm(size, methodOf(given));
      return radius === null ? {} : { r_over_w: Math.round((radius / size.tradeSizeMm) * 1000) / 1000 };
    },
    sizeIssue: conduitSizeIssue,
  },
  {
    family: CAP,
    defaults: [{ scope: "conduit", slot: "cap", choice: { family: CAP_ID } }],
    mismatch: (_family, fitting) => {
      for (const size of fitting.sizes) {
        const why = conduitSizeIssue(size);
        if (why) return why;
      }
      return null;
    },
  },
];
