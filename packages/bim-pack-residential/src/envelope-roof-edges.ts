// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_UNIT_SYSTEM, lengthText, type BimElement, type StockPiece, type UnitSystem } from "@permitzip/bim-kernel";
import { RESIDENTIAL_PARAM } from "./ids";
import { EPS_MM, readNumberValue, type Elements } from "./geometry";
import { roofGeometry, totalMm } from "./roof-geometry";
import { round2, summarizeStockPlan } from "./shared";
import { DEFAULT_KERF_MM, type EnvelopeDefaults, type GroupedStockSummary, type RoofEdgeTakeoffItem } from "./envelope-types";

/** Fascia, frieze and soffit of one roof, or a note saying why its edges can't be measured. */
export function computeRoofEdgeItem(
  roof: BimElement,
  elements: Elements,
  defaults: EnvelopeDefaults,
  units: UnitSystem = DEFAULT_UNIT_SYSTEM,
): RoofEdgeTakeoffItem | string {
  const geometry = roofGeometry(roof, elements);
  if (typeof geometry === "string") return `Roof ${roof.id} edges are not measured: ${geometry}.`;

  const { eave, high, rake, flat, skew } = geometry;
  const soffitDepth = readNumberValue(elements, roof, RESIDENTIAL_PARAM.soffitDepthMm) ?? defaults.soffitDepthMm ?? 0;
  const fasciaHeightMm = readNumberValue(elements, roof, RESIDENTIAL_PARAM.fasciaHeightMm) ?? defaults.fasciaHeightMm ?? null;
  const friezeHeightMm = readNumberValue(elements, roof, RESIDENTIAL_PARAM.friezeHeightMm) ?? defaults.friezeHeightMm ?? null;
  const fasciaStockLen = readNumberValue(elements, roof, RESIDENTIAL_PARAM.fasciaStockLengthMm) ?? defaults.fasciaStockLengthMm;
  const kerfMm = defaults.kerfMm ?? DEFAULT_KERF_MM;
  const wastePct = defaults.wastePct ?? 0;

  const slopedMm = totalMm(eave, high, rake, skew);
  const pieces: StockPiece[] = Object.entries({ eave, high, rake, flat, skew })
    .flatMap(([kind, runs]) => runs.map((mm, i) => ({ key: `${roof.id}:${kind}${i}`, lengthMm: round2(mm), count: 1 })))
    .filter((p) => p.lengthMm > EPS_MM);
  const fasciaLabel = fasciaHeightMm !== null && fasciaHeightMm > 0 ? `fascia ${lengthText(fasciaHeightMm, units)}` : "fascia (unstated height)";
  const friezeLabel = friezeHeightMm !== null && friezeHeightMm > 0 ? `frieze ${lengthText(friezeHeightMm, units)}` : "frieze (unstated height)";
  const fasciaStock: GroupedStockSummary | null =
    fasciaStockLen && fasciaStockLen > 0
      ? {
          profileKey: `${fasciaHeightMm ?? "unstated"}|${fasciaStockLen}|${kerfMm}`,
          profileLabel: fasciaLabel,
          widthMm: fasciaHeightMm,
          ...summarizeStockPlan(pieces, fasciaStockLen, kerfMm, wastePct),
        }
      : null;

  return {
    roofId: roof.id,
    form: "form" in roof && typeof roof.form === "string" ? roof.form : slopedMm > 0 ? "shed" : "flat",
    eaveLengthMm: round2(totalMm(eave)),
    highEdgeLengthMm: round2(totalMm(high)),
    rakeLengthMm: round2(totalMm(rake)),
    flatEdgeLengthMm: round2(totalMm(flat)),
    skewEdgeLengthMm: round2(totalMm(skew)),
    fasciaHeightMm,
    fasciaLabel,
    fasciaLengthMm: round2(slopedMm + totalMm(flat)),
    friezeHeightMm,
    friezeLabel,
    friezeLengthMm: round2(slopedMm),
    soffitAreaMm2: round2(slopedMm * Math.max(0, soffitDepth)),
    fasciaStock,
  };
}
