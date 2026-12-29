// SPDX-License-Identifier: Apache-2.0
import { necCite, round, type CalcIssue, type CalcOutput, type CalcReferenceCase, type NecEdition } from "@permitzip/bim-calc";
import { conductorInventory, type FillConductor } from "./nec";

/** One transverse section, including grounds and other non-current-carrying conductors in the inventory. */
export function wirewayFill(nec: NecEdition, input: {
  enclosure: "metal_wireway" | "sheet_metal_auxiliary_gutter";
  clear_height_in: number;
  clear_depth_in: number;
  conductors: readonly Omit<FillConductor, "role">[];
  current_carrying: number;
  additional_splice_area_in2: number;
  target_pct?: number;
}): CalcOutput<{ adjustmentReview: boolean; status: string; missing: readonly string[] }> {
  const gutter = input.enclosure === "sheet_metal_auxiliary_gutter";
  const fillRule = necCite(nec, gutter ? "gutter_fill" : "wireway_fill");
  const spliceRule = necCite(nec, gutter ? "gutter_splices" : "wireway_splices");
  const cccRule = necCite(nec, gutter ? "gutter_ampacity" : "wireway_ampacity");
  const cite = [fillRule, necCite(nec, "conductor_areas")];
  const { n, area, missing } = conductorInventory(nec, input.conductors);
  const limits = nec.tables.METAL_TROUGH;
  const clear = input.clear_height_in * input.clear_depth_in;
  const total = area + input.additional_splice_area_in2;
  const target = input.target_pct ?? limits.conductorsPct;
  const adjustment = input.current_carrying > limits.currentCarrying;
  // Keep the two limits independent. Avoid moving a boundary by rounding for display.
  const exceeds = (a: number, percent: number, section = clear) => a * 100 > section * percent * (1 + 1e-12);
  const over = exceeds(area, limits.conductorsPct);
  const spliceOver = exceeds(total, limits.splicesPct);
  const exceedsTarget = exceeds(area, target);
  const issues: CalcIssue[] = [];
  if (missing.length) issues.push({ severity: "error", message: `No Table 5 area for ${missing.join(", ")}. Fill is unknown.`, cite });
  if (over) issues.push({ severity: "error", message: `Conductors exceed ${limits.conductorsPct}% of the clear section.`, cite });
  if (spliceOver) issues.push({ severity: "error", message: `Conductors and splices exceed ${limits.splicesPct}% of the clear section.`, cite: [spliceRule] });
  if (adjustment) issues.push({ severity: "warning", message: "Over 30 current-carrying conductors. Check ampacity adjustment separately.", cite: [cccRule, necCite(nec, "ccc_adjustment")] });
  if (exceedsTarget && !over) issues.push({ severity: "warning", message: `Above the declared design target of ${target}%.`, cite: [fillRule] });
  const known = (v: number) => missing.length ? null : round(v, 6);
  // A reported minimum must itself satisfy both checks at the displayed precision.
  const candidate = round(Math.max(area * 100 / target, total * 100 / limits.splicesPct), 6);
  const minimum = exceeds(area, target, candidate) || exceeds(total, limits.splicesPct, candidate)
    ? candidate + 0.000001 : candidate;
  const result = over || spliceOver ? "Over fill limit" : missing.length ? "Unknown fill" : exceedsTarget ? "Over design target" : "Within fill limits";
  return {
    values: [
      { key: "clear_in2", label: "Clear section", value: round(clear, 6), unit: "in2", cite },
      { key: "conductor_in2", label: "Conductor area", value: known(area), unit: "in2", cite },
      { key: "fill_pct", label: "Conductors", value: known(100 * area / clear), unit: "pct", cite },
      { key: "occupied_pct", label: "Conductors with splices and taps", value: known(100 * total / clear), unit: "pct", cite: [spliceRule] },
      { key: "minimum_in2", label: "Minimum area for fill and target only", value: known(minimum), unit: "in2", cite: [...cite, spliceRule] },
      { key: "adjustment_review", label: "Over 30 current-carrying conductors", value: adjustment ? "Yes" : "No", unit: null, cite: [cccRule] },
      { key: "result", label: "Fill only", value: result, unit: null, cite: [...cite, spliceRule] },
    ],
    steps: [
      { label: "Cross section", detail: `${n} conductors, ${input.current_carrying} current carrying. Clear height × depth = ${input.clear_height_in} × ${input.clear_depth_in} in. Check every section separately.`, cite: [...cite, cccRule] },
      { label: "Required area", detail: `Use the larger area based on ${target}% for wires and ${limits.splicesPct}% including splices. Check Table 5 areas, bends, pull space, access, listing and ampacity separately.`, cite: [...cite, spliceRule] },
    ],
    issues, detail: { adjustmentReview: adjustment, status: result, missing },
  };
}

export const wirewayExample = {
  enclosure: "metal_wireway", clear_height_in: 4, clear_depth_in: 5, current_carrying: 12,
  conductors: [{ size: "1", insulation: "THHN", count: 16 }], additional_splice_area_in2: 5,
} as const;

export const wirewayReference: CalcReferenceCase = {
  calc: "nec.wireway_fill", version: "1.0.0", editions: { nec: "2020" },
  label: "Metal wireway with sixteen 1 AWG THHN conductors", inputs: wirewayExample,
  expect: {
    conductor_in2: { value: 2.4992, unit: "in2", tol: 0.000001 },
    fill_pct: { value: 12.496, unit: "pct", tol: 0.000001 },
    occupied_pct: { value: 37.496, unit: "pct", tol: 0.000001 },
    minimum_in2: { value: 12.496, unit: "in2", tol: 0.000001 },
  },
  source: { kind: "hand", steps: [
    "Table 5 gives 0.1562 in² each. 16 x 0.1562 = 2.4992 in².",
    "Clear area 4 x 5 = 20 in². 2.4992 / 20 = 12.496%. With 5 in² extra, 7.4992 / 20 = 37.496%.",
    "376.22(A) needs 2.4992 / 0.20 = 12.496 in², more than the 7.4992 / 0.75 under 376.56.",
  ] },
};
