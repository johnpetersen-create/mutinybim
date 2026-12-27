// SPDX-License-Identifier: Apache-2.0
import { addMoney, zeroMoney, type MoneyAmount } from "@permitzip/bim-units";
import { z } from "zod";
import { canonicalBytes, CONTENT_DIGEST_RE, payloadDigest } from "../authorship/canonical";
import { takeoffContribution } from "../qto/takeoff";
import type { ModelState } from "../types";
import { elementsAabb } from "../view3d";
import { readPinnedCostReport, reconcileCostReports, type PinnedCostReport } from "./reconciliation";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(CONTENT_DIGEST_RE);
const where = z.strictObject({ id: label, revision: label, digest, sourceLine: label });
const quantity = z.strictObject({ kind: z.literal("model"), key: z.string().min(1).max(512),
  objects: z.array(z.strictObject({ id: label, version: z.number().int().nonnegative() })).min(1).max(100) });
const commercial = z.strictObject({ kind: z.literal("procurement"), itemKey: label });
const annotation = z.strictObject({
  sourceLine: label, workBreakdown: z.array(label).min(1).max(8), fundingScope: label.nullable(),
  eligibility: z.enum(["declared_eligible", "declared_ineligible", "unreviewed"]), evidence: where.nullable(),
  basis: z.discriminatedUnion("kind", [quantity, commercial]),
  boundary: z.strictObject({ id: label, source: where, axis: z.enum(["x", "y"]), coordinateMm: z.number().finite().min(-1e9).max(1e9) }).optional(),
});
const fundingSchema = z.strictObject({
  format: z.literal("mutiny-funding-map/v1"), estimateDigest: digest,
  // Use the same grouping as the source takeoff for every contributor in this map.
  classificationSystem: label.optional(),
  model: z.strictObject({ id: label, revision: z.number().int().nonnegative() }), assignments: z.array(annotation).min(1).max(250),
});
export type FundingMap = z.input<typeof fundingSchema>;
export type PinnedFundingMap = { readonly map: FundingMap; readonly digest: string };
const hash = (value: object) => payloadDigest(canonicalBytes(value));
const byText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const live = (model: ModelState, id: string) => {
  const e = model.elements[id];
  return e && !("deleted" in e && e.deleted === true) ? e : undefined;
};

/** Hash a supplied mapping; does not determine legal eligibility or verify a cited document. */
export function fundingMapDigest(input: FundingMap): string {
  return hash(fundingSchema.parse(input));
}

function boundaryReview(model: ModelState, ids: readonly string[], boundary: NonNullable<z.infer<typeof annotation>["boundary"]>) {
  const cross: string[] = [], unknown: string[] = [], lower: string[] = [], upper: string[] = [];
  for (const id of ids) {
    const box = elementsAabb(model, [id]);
    if (!box) { unknown.push(id); continue; }
    const min = box.min[boundary.axis], max = box.max[boundary.axis];
    if (min < boundary.coordinateMm && max > boundary.coordinateMm) cross.push(id);
    else if (min === boundary.coordinateMm && max === boundary.coordinateMm) unknown.push(id);
    else (max <= boundary.coordinateMm ? lower : upper).push(id);
  }
  const status = cross.length || (lower.length && upper.length) ? "split_review" : unknown.length ? "unavailable" : "no_crossing_in_bounds";
  return { ...boundary, status, crossingObjects: cross, unavailableObjects: unknown, lowerObjects: lower, upperObjects: upper };
}

/** Review declared classifications against exact estimate rows and saved model records. Never splits amounts or changes the model. */
export function reviewFundingScope(model: ModelState, estimatePin: PinnedCostReport, input: PinnedFundingMap, approvedBudget?: PinnedCostReport) {
  const map = fundingSchema.parse(input.map);
  if (hash(map) !== input.digest) throw new Error("The funding classifications no longer match their exact pin.");
  if (map.estimateDigest !== estimatePin.digest) throw new Error("The classifications name a different estimate revision.");
  if (map.model.id !== model.modelId || map.model.revision !== model.revision) throw new Error("Review classifications against the exact saved model revision.");
  const estimate = readPinnedCostReport(estimatePin, "detail_estimate");
  if (estimate.lines.length > 500) throw new Error("Review at most 500 estimated rows in one funding scope.");
  if (approvedBudget && approvedBudget.report.lines.length > 500) throw new Error("Review at most 500 budget rows in one funding scope.");
  const estimateRows = new Set(estimate.lines.map((line) => line.sourceLine));
  const assigned = new Map<string, z.infer<typeof annotation>>();
  const seenProcurement = new Set<string>();
  const seenQuantity = new Set<string>();
  for (const row of map.assignments) {
    if (assigned.has(row.sourceLine) || !estimateRows.has(row.sourceLine)) throw new Error(`The funding row ${row.sourceLine} is repeated or was not in the exact estimate.`);
    if (row.eligibility !== "unreviewed" && (!row.evidence || (row.eligibility === "declared_eligible" && !row.fundingScope))) {
      throw new Error("Declared eligibility needs explicit source evidence, and a declared eligible row needs a named funding scope.");
    }
    if (row.basis.kind === "procurement") {
      if (row.boundary || seenProcurement.has(row.basis.itemKey)) throw new Error("Use one exact procurement item per row, with no spatial boundary.");
      seenProcurement.add(row.basis.itemKey);
    } else for (const object of row.basis.objects) {
      const key = JSON.stringify([row.basis.key, object.id]);
      if (seenQuantity.has(key)) throw new Error("A takeoff contributor cannot be classified twice for the same measure.");
      seenQuantity.add(key);
    }
    assigned.set(row.sourceLine, row);
  }
  if (seenQuantity.size > 500) throw new Error("Review at most 500 exact native quantity contributors in one funding scope.");
  const takeoffOptions = map.classificationSystem ? { system: map.classificationSystem } : {};
  const rows = [...estimate.lines].sort((a, b) => byText(a.sourceLine, b.sourceLine)).map((row) => {
    const source = { sourceLine: row.sourceLine, category: row.category, line: row.line, amount: row.amount };
    const assignment = assigned.get(row.sourceLine);
    if (!assignment) return { ...source, mode: "unclassified" as const, declared: null, quantity: null, boundary: null };
    const { basis, boundary, ...declared } = assignment;
    if (basis.kind === "procurement") {
      if (row.objectIds?.length) throw new Error(`Procurement-only row ${row.sourceLine} cannot claim a native contributor.`);
      return { ...source, mode: "procurement" as const, itemKey: basis.itemKey, declared, quantity: null, boundary: null };
    }
    const expected = [...basis.objects].sort((a, b) => byText(a.id, b.id));
    const ordered = expected.map((object) => object.id);
    const [firstId] = ordered;
    if (firstId === undefined || !row.objectIds?.length || [...row.objectIds].sort(byText).join("\u0000") !== ordered.join("\u0000")) {
      throw new Error(`The estimate and funding map give different native objects at ${row.sourceLine}.`);
    }
    const type = takeoffContribution(model.elements, firstId, basis.key, takeoffOptions);
    const contributors = expected.map(({ id, version }) => {
      const object = live(model, id), value = takeoffContribution(model.elements, id, basis.key, takeoffOptions)?.value;
      if (!object || object.version !== version || value === undefined) throw new Error(`The saved version or measured quantity for ${id} is not available in ${row.sourceLine}.`);
      return { id, version, value };
    });
    const measured = type ? { key: type.key, kind: type.measure.kind, unit: type.measure.unit, value: contributors.reduce((sum, item) => sum + item.value, 0), contributors } : null;
    return { ...source, mode: "model" as const, declared, quantity: measured, boundary: boundary ? boundaryReview(model, ordered, boundary) : null };
  });
  const statuses = ["declared_eligible", "declared_ineligible", "unreviewed", "unclassified"] as const;
  type Classification = typeof statuses[number];
  const statusOf = (row: typeof rows[number]): Classification => row.declared?.eligibility ?? "unclassified";
  const declaredEstimateTotals = rows.reduce<Record<Classification, MoneyAmount>>((totals, row) => {
    const status = statusOf(row);
    totals[status] = addMoney(totals[status], row.amount);
    return totals;
  }, {
    declared_eligible: zeroMoney(estimate.scope.currency),
    declared_ineligible: zeroMoney(estimate.scope.currency),
    unreviewed: zeroMoney(estimate.scope.currency),
    unclassified: zeroMoney(estimate.scope.currency),
  });
  const bySourceLine = new Map(rows.map((row) => [row.sourceLine, row]));
  const reconciliation = approvedBudget ? reconcileCostReports(approvedBudget, estimatePin, { roundingTolerance: zeroMoney(estimate.scope.currency) }) : null;
  const budgetComparison = reconciliation ? {
    budget: reconciliation.budget,
    overall: reconciliation.overall,
    lines: reconciliation.lines.map(({ category, line, status, budget, estimate: detail, difference }) => {
      const detailRows = detail?.rows.map(({ sourceLine }) => {
        const row = bySourceLine.get(sourceLine);
        if (!row) throw new Error(`The budget comparison names ${sourceLine}, which is not a row of the estimate.`);
        return { sourceLine, classification: statusOf(row) };
      }) ?? [];
      return { category, line, status, budget, detailedAmount: detail?.amount ?? null, difference, detailRows,
        classifications: statuses.filter((classification) => detailRows.some((row) => row.classification === classification)) };
    }),
  } : null;
  const result = {
    format: "mutiny-funding-review/v1" as const, estimate: { id: estimate.id, revision: estimate.revision, digest: estimatePin.digest, scope: estimate.scope },
    ...(map.classificationSystem ? { classificationSystem: map.classificationSystem } : {}),
    model: map.model, fundingMapDigest: input.digest, rows, declaredEstimateTotals, budgetComparison,
    counts: { unclassified: rows.filter((row) => row.mode === "unclassified").length, procurementOnly: rows.filter((row) => row.mode === "procurement").length,
      splitReview: rows.filter((row) => row.boundary?.status === "split_review").length },
    limitations: ["Eligibility and funding scope are supplied declarations, not approval or a grant decision.",
      "A crossing of available bounds prompts review. It does not allot money, prorate quantities or determine which side is eligible.",
      "Declared totals cover detailed estimate rows only. No classification or allocation is inferred for an approved budget line."],
  };
  return { ...result, receiptId: hash(result) };
}
export type FundingReview = ReturnType<typeof reviewFundingScope>;
