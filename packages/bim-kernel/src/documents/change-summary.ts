// SPDX-License-Identifier: Apache-2.0
import { formatMoney } from "@permitzip/bim-units";
import { drawingCaps } from "../annotation/drawing-caps";
import { layoutNote } from "../annotation/text-layout";
import { NOTE_LIMITS, noteContentProblem } from "../annotation/rich-text";
import type { Command } from "../commands";
import type { TitleBlockType } from "../documents";
import type { ModelDiffElementCounts } from "../graph/model-diff";
import { sheetDrawingArea } from "../layout/sheet-layout";
import type { QuantityDeltaEvidence } from "../qto/delta";
import type { CarbonDelta, CarbonDeltaLine } from "../qto/delta-carbon";
import type { PricedDelta, PricedDeltaLine } from "../qto/delta-price";

/**
 * A printable Change Summary sheet (#2274): element counts added/modified/removed
 * per kind, quantity delta lines with contributor counts, opt-in priced columns,
 * and optional embodied carbon A1-A3 deltas.
 *
 * Privacy and honesty invariants:
 * - By default (`showAmounts` omitted or `false`), NO money amounts or unit rates
 *   are printed and NO private prices enter the model.
 * - When `priced` is supplied and `showAmounts === true`, the cost book source
 *   and party are explicitly attributed, net change is shown with coverage status,
 *   and unpriced lines are explicitly called out (never silently zeroed).
 * - When `carbon` is omitted or no lines are factored (`totalKgCO2e === null`),
 *   carbon reads "Not estimated" rather than `0 kgCO2e`, and any unfactored lines
 *   are listed explicitly.
 * - Layout validates every note against `sheetDrawingArea` via `layoutNote` before
 *   any command is emitted so the resulting sheet passes Print Proof cleanly.
 */

export type ChangeSummarySource = "version_delta" | "quantity_change";
export type ChangeSummaryCostState = "computed" | "partial" | "not_set" | "withheld" | "unpriced";
export type ChangeSummaryCarbonState = "computed" | "partial" | "not_estimated";
export type ChangeSummaryRowCostState = "priced" | "unpriced" | "unchanged" | "existing" | "withheld" | "not_set";
export type ChangeSummaryRowCarbonState = "factored" | "unfactored" | "unchanged" | "existing" | "not_estimated";

export interface ChangeSummaryInput {
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly source: ChangeSummarySource;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly fromRevision?: number;
  readonly toRevision?: number;
  readonly changedCount?: number;
  readonly elements: ModelDiffElementCounts;
  readonly lines: readonly QuantityDeltaEvidence[];
  readonly digest: string;
  /** Elements named in a quantity change read that are no longer in the model. */
  readonly missing?: readonly string[];
  /** Opt-in priced delta from `priceQuantityDeltas` / `cost.priceDelta`. */
  readonly priced?: PricedDelta | null;
  /** Print monetary amounts on the sheet. Default `false`: amounts are withheld. */
  readonly showAmounts?: boolean;
  /** Optional embodied carbon A1-A3 delta from `carbonQuantityDeltas` / `cost.carbonDelta`. */
  readonly carbon?: CarbonDelta | null;
}

export interface ChangeSummaryRow {
  readonly measure: string;
  readonly measureWord: string;
  readonly group: string;
  readonly label: string;
  readonly delta: number;
  readonly unit: string;
  readonly contributorCount: number;
  readonly contributors: readonly string[];
  /** Formatted currency string, present ONLY when `showAmounts === true` and the line is priced. */
  readonly amount?: string;
  readonly costState: ChangeSummaryRowCostState;
  /** Factored A1-A3 embodied carbon in kgCO2e, when matched. */
  readonly kgCO2e?: number;
  readonly carbonText: string;
  readonly carbonState: ChangeSummaryRowCarbonState;
}

export interface ChangeSummaryCostBlock {
  readonly state: ChangeSummaryCostState;
  readonly showAmounts: boolean;
  readonly sourceLabel: string | null;
  readonly totalText: string | null;
  readonly pricedCount: number;
  readonly unpricedCount: number;
  readonly unpricedLabels: readonly string[];
  readonly notes: readonly string[];
}

export interface ChangeSummaryCarbonBlock {
  readonly state: ChangeSummaryCarbonState;
  readonly sourceLabel: string | null;
  readonly module: "A1-A3";
  readonly totalKgCO2e: number | null;
  readonly totalText: string;
  readonly factoredCount: number;
  readonly unfactoredCount: number;
  readonly unfactoredLabels: readonly string[];
  readonly notes: readonly string[];
}

export interface ChangeSummary {
  readonly schema: "change-summary/1";
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly comparison: {
    readonly source: ChangeSummarySource;
    readonly fromLabel: string;
    readonly toLabel: string;
    readonly fromRevision?: number;
    readonly toRevision?: number;
    readonly changedCount?: number;
    readonly digest: string;
    readonly missing: readonly string[];
  };
  readonly elements: ModelDiffElementCounts;
  readonly rows: readonly ChangeSummaryRow[];
  readonly cost: ChangeSummaryCostBlock;
  readonly carbon: ChangeSummaryCarbonBlock;
  readonly footer: readonly string[];
}

const MEASURE_WORDS: Readonly<Record<string, string>> = {
  "qto.count": "Count",
  "qto.length": "Length",
  "qto.area": "Area",
  "qto.area_net": "Net area",
  "qto.volume": "Volume",
  "qto.mass": "Mass",
  "qto.weight": "Weight",
};

function measureWordOf(measure: string): string {
  const known = MEASURE_WORDS[measure];
  if (known) return known;
  const bare = measure.replace(/^qto\./, "").replace(/_/g, " ");
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

function kindWords(kind: string): string {
  return kind.replace(/_/g, " ");
}

function formatKgCO2e(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${abs.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits })} kgCO2e`;
}

function formatSignedMoney(money: { readonly minor: number; readonly currency: string }): string {
  const formatted = formatMoney(money);
  return money.minor > 0 && !formatted.startsWith("+") ? `+${formatted}` : formatted;
}

function rowMatchKey(group: string, measure: string, label: string, work?: string): string {
  return `${group}\u0000${measure}\u0000${label}\u0000${work ?? ""}`;
}

function matchKeyNoMeasure(group: string, label: string, work?: string): string {
  return `${group}\u0000${label}\u0000${work ?? ""}`;
}

/** Build a structured Change Summary from a version delta or quantity change, plus optional pricing and carbon deltas. */
export function changeSummary(input: ChangeSummaryInput): ChangeSummary {
  const showAmounts = input.showAmounts === true;
  const priced = input.priced ?? null;
  const carbon = input.carbon ?? null;

  // Index priced lines when opted in. Never leak amounts into rows unless showAmounts === true.
  const pricedByRow = new Map<string, PricedDeltaLine[]>();
  const pricedByGroup = new Map<string, PricedDeltaLine[]>();
  const noRateKeys = new Set<string>();
  const unchangedPriceKeys = new Set<string>();
  const existingPriceKeys = new Set<string>();
  if (priced) {
    for (const pl of priced.lines) {
      const k = rowMatchKey(pl.group, pl.measure, pl.label, pl.work);
      const list = pricedByRow.get(k) ?? [];
      list.push(pl);
      pricedByRow.set(k, list);
      const gk = `${pl.group}\u0000${pl.measure}\u0000${pl.work ?? ""}`;
      const glist = pricedByGroup.get(gk) ?? [];
      glist.push(pl);
      pricedByGroup.set(gk, glist);
    }
    for (const nr of priced.noRate) noRateKeys.add(matchKeyNoMeasure(nr.group, nr.label, nr.work));
    for (const uc of priced.unchanged) unchangedPriceKeys.add(matchKeyNoMeasure(uc.group, uc.label, uc.work));
    for (const ex of priced.existing ?? []) existingPriceKeys.add(matchKeyNoMeasure(ex.group, ex.label));
  }

  // Index carbon delta lines.
  const carbonByRow = new Map<string, CarbonDeltaLine[]>();
  const carbonByGroup = new Map<string, CarbonDeltaLine[]>();
  const unfactoredKeys = new Set<string>();
  const unchangedCarbonKeys = new Set<string>();
  const existingCarbonKeys = new Set<string>();
  if (carbon) {
    for (const cl of carbon.lines) {
      const k = rowMatchKey(cl.group, cl.measure, cl.label, cl.work);
      const list = carbonByRow.get(k) ?? [];
      list.push(cl);
      carbonByRow.set(k, list);
      const gk = `${cl.group}\u0000${cl.measure}\u0000${cl.work ?? ""}`;
      const glist = carbonByGroup.get(gk) ?? [];
      glist.push(cl);
      carbonByGroup.set(gk, glist);
    }
    for (const uf of carbon.unfactored) unfactoredKeys.add(matchKeyNoMeasure(uf.group, uf.label, uf.work));
    for (const uc of carbon.unchanged) unchangedCarbonKeys.add(matchKeyNoMeasure(uc.group, uc.label, uc.work));
    for (const ex of carbon.existing ?? []) existingCarbonKeys.add(matchKeyNoMeasure(ex.group, ex.label));
  }

  const rows: ChangeSummaryRow[] = input.lines.map((line) => {
    const contributors = (line.contributors ?? []).map((c) => c.elementId);
    const rk = rowMatchKey(line.group, line.measure, line.label, line.work);
    const gk = `${line.group}\u0000${line.measure}\u0000${line.work ?? ""}`;
    const mk = matchKeyNoMeasure(line.group, line.label, line.work);

    // Cost state for this row
    let costState: ChangeSummaryRowCostState = "not_set";
    let amount: string | undefined;
    if (!priced) {
      costState = "not_set";
    } else if (!showAmounts) {
      costState = "withheld";
    } else {
      const matched = pricedByRow.get(rk) ?? pricedByGroup.get(gk);
      const firstMatched = matched?.[0];
      if (matched && firstMatched) {
        const minor = matched.reduce((sum, item) => sum + item.amount.minor, 0);
        const currency = firstMatched.amount.currency;
        amount = formatSignedMoney({ minor, currency });
        costState = "priced";
      } else if (existingPriceKeys.has(mk) || line.work === "existing") {
        costState = "existing";
      } else if (unchangedPriceKeys.has(mk)) {
        costState = "unchanged";
      } else if (noRateKeys.has(mk)) {
        costState = "unpriced";
      } else {
        costState = "unpriced";
      }
    }

    // Carbon state for this row
    let carbonState: ChangeSummaryRowCarbonState = "not_estimated";
    let kgCO2e: number | undefined;
    let carbonText = "Not estimated";
    if (carbon) {
      const matched = carbonByRow.get(rk) ?? carbonByGroup.get(gk);
      if (matched && matched.length > 0) {
        const total = Math.round(matched.reduce((sum, item) => sum + item.kgCO2e, 0) * 1e6) / 1e6;
        kgCO2e = Object.is(total, -0) ? 0 : total;
        carbonText = formatKgCO2e(kgCO2e);
        carbonState = "factored";
      } else if (existingCarbonKeys.has(mk) || line.work === "existing") {
        carbonState = "existing";
        carbonText = "Existing";
      } else if (unchangedCarbonKeys.has(mk)) {
        carbonState = "unchanged";
        carbonText = "Unchanged measure";
      } else if (unfactoredKeys.has(mk) || carbon.lines.length > 0) {
        carbonState = "unfactored";
        carbonText = "UNFACTORED";
      } else {
        carbonState = "not_estimated";
        carbonText = "Not estimated";
      }
    }

    return {
      measure: line.measure,
      measureWord: measureWordOf(line.measure),
      group: line.group,
      label: line.label,
      delta: line.delta,
      unit: line.unit,
      contributorCount: contributors.length,
      contributors,
      ...(amount !== undefined ? { amount } : {}),
      costState,
      ...(kgCO2e !== undefined ? { kgCO2e } : {}),
      carbonText,
      carbonState,
    };
  });

  // Cost summary block
  const costBlock = buildCostBlock(priced, showAmounts);
  // Carbon summary block
  const carbonBlock = buildCarbonBlock(carbon);

  const scopeNote =
    input.source === "version_delta"
      ? `Saved version delta: ${input.fromLabel} to ${input.toLabel} (delta digest ${input.digest.slice(0, 23)}...).`
      : `Live model comparison: ${input.fromLabel} to ${input.toLabel} (delta digest ${input.digest.slice(0, 23)}...).`;

  const footer = [
    scopeNote,
    `Generated at model revision ${input.basis.revision}. No private price book or carbon factor table is stored in the model.`,
    "Run Print Proof (documents.proofSheet) to record this page's print hash before issuing with a drawing set.",
  ];

  return {
    schema: "change-summary/1",
    basis: { modelId: input.basis.modelId, revision: input.basis.revision },
    comparison: {
      source: input.source,
      fromLabel: input.fromLabel,
      toLabel: input.toLabel,
      ...(input.fromRevision !== undefined ? { fromRevision: input.fromRevision } : {}),
      ...(input.toRevision !== undefined ? { toRevision: input.toRevision } : {}),
      ...(input.changedCount !== undefined ? { changedCount: input.changedCount } : {}),
      digest: input.digest,
      missing: [...(input.missing ?? [])],
    },
    elements: input.elements,
    rows,
    cost: costBlock,
    carbon: carbonBlock,
    footer,
  };
}

function buildCostBlock(priced: PricedDelta | null, showAmounts: boolean): ChangeSummaryCostBlock {
  if (!priced) {
    return {
      state: "not_set",
      showAmounts: false,
      sourceLabel: null,
      totalText: null,
      pricedCount: 0,
      unpricedCount: 0,
      unpricedLabels: [],
      notes: ["No price book supplied. Quantities only; prices remain private in each party's own book."],
    };
  }
  const sourceLabel = `${priced.source.id} — ${priced.source.party.label} (${priced.source.party.kind}, ${priced.source.basis}, ${priced.source.currency}, effective ${priced.source.effectiveDate})`;
  const unpricedLabels = priced.noRate.map((nr) => nr.label);
  if (!showAmounts) {
    return {
      state: "withheld",
      showAmounts: false,
      sourceLabel: null,
      totalText: null,
      pricedCount: priced.coverage.pricedCount,
      unpricedCount: priced.coverage.unpricedCount,
      unpricedLabels: [],
      notes: [
        "Amounts withheld from the printed sheet (showAmounts is false). Pass showAmounts: true to opt in.",
        "Private price books are evaluated in memory and never stored in the shared model.",
      ],
    };
  }
  const notes: string[] = [
    `Source: ${sourceLabel}. Printed amounts are an opt-in snapshot; private rates are not stored in the model.`,
  ];
  if (priced.coverage.status === "unpriced") {
    notes.push(
      `No lines matched a rate in "${priced.source.id}" (${priced.coverage.unpricedCount} unpriced). Never reported as zero.`,
    );
    return {
      state: "unpriced",
      showAmounts: true,
      sourceLabel,
      totalText: null,
      pricedCount: 0,
      unpricedCount: priced.coverage.unpricedCount,
      unpricedLabels,
      notes,
    };
  }
  const totalText = formatSignedMoney(priced.total);
  if (priced.coverage.status === "partial") {
    notes.push(
      `Partial pricing: ${priced.coverage.pricedCount} priced, ${priced.coverage.unpricedCount} unpriced (excluded from subtotal, never counted as zero).`,
    );
    notes.push(`Unpriced lines: ${unpricedLabels.join("; ")}.`);
  }
  if (priced.unchanged.length > 0) {
    notes.push(
      `Rated on an unchanged measure (${priced.unchanged.length}): ${priced.unchanged.map((u) => u.label).join("; ")}.`,
    );
  }
  return {
    state: priced.coverage.status === "complete" ? "computed" : "partial",
    showAmounts: true,
    sourceLabel,
    totalText,
    pricedCount: priced.coverage.pricedCount,
    unpricedCount: priced.coverage.unpricedCount,
    unpricedLabels,
    notes,
  };
}

function buildCarbonBlock(carbon: CarbonDelta | null): ChangeSummaryCarbonBlock {
  if (!carbon) {
    return {
      state: "not_estimated",
      sourceLabel: null,
      module: "A1-A3",
      totalKgCO2e: null,
      totalText: "Not estimated",
      factoredCount: 0,
      unfactoredCount: 0,
      unfactoredLabels: [],
      notes: ["No embodied carbon factor source supplied. Pass carbon from cost.carbonDelta(change.lines, source)."],
    };
  }
  const sourceLabel = `${carbon.source.source} ${carbon.source.version} (${carbon.source.id}), EN 15978 ${carbon.module}${carbon.source.effectiveDate ? `, effective ${carbon.source.effectiveDate}` : ""}`;
  const unfactoredLabels = carbon.unfactored.map((u) => u.label);
  if (carbon.totalKgCO2e === null || carbon.coverage.factoredCount === 0) {
    const notes = [`Source: ${sourceLabel}.`];
    if (carbon.unfactored.length > 0) {
      notes.push(
        `No lines matched an A1-A3 factor (${carbon.unfactored.length} unfactored). Reported as Not estimated, never zero.`,
      );
      notes.push(`Unfactored lines: ${unfactoredLabels.join("; ")}.`);
    } else {
      notes.push("No quantity delta lines to factor. Reported as Not estimated.");
    }
    return {
      state: "not_estimated",
      sourceLabel,
      module: "A1-A3",
      totalKgCO2e: null,
      totalText: "Not estimated",
      factoredCount: 0,
      unfactoredCount: carbon.coverage.unfactoredCount,
      unfactoredLabels,
      notes,
    };
  }
  const totalText = formatKgCO2e(carbon.totalKgCO2e);
  const notes: string[] = [`Source: ${sourceLabel}. Module D and biogenic carbon are not netted into A1-A3.`];
  if (carbon.coverage.status === "partial") {
    notes.push(
      `Partial A1-A3 coverage: ${carbon.coverage.factoredCount} factored, ${carbon.coverage.unfactoredCount} unfactored (excluded from total, never zero).`,
    );
    notes.push(`Unfactored lines: ${unfactoredLabels.join("; ")}.`);
  }
  return {
    state: carbon.coverage.status === "complete" ? "computed" : "partial",
    sourceLabel,
    module: "A1-A3",
    totalKgCO2e: carbon.totalKgCO2e,
    totalText,
    factoredCount: carbon.coverage.factoredCount,
    unfactoredCount: carbon.coverage.unfactoredCount,
    unfactoredLabels,
    notes,
  };
}

const COST_BADGE: Readonly<Record<ChangeSummaryCostState, string>> = {
  computed: "OPT-IN PRICED",
  partial: "OPT-IN PARTIAL",
  withheld: "WITHHELD",
  not_set: "NOT SET",
  unpriced: "UNPRICED",
};

const CARBON_BADGE: Readonly<Record<ChangeSummaryCarbonState, string>> = {
  computed: "ESTIMATED A1-A3",
  partial: "PARTIAL A1-A3",
  not_estimated: "NOT ESTIMATED",
};

function rowCostCell(row: ChangeSummaryRow): string {
  switch (row.costState) {
    case "priced":
      return row.amount ?? "UNPRICED";
    case "unpriced":
      return "UNPRICED";
    case "unchanged":
      return "UNCHANGED MEASURE";
    case "existing":
      return "EXISTING";
    case "withheld":
      return "WITHHELD";
    case "not_set":
      return "NOT SET";
  }
}

/**
 * The text note commands that render a Change Summary onto a sheet, validated
 * against the sheet's drawing area so Print Proof reports 0 collisions and 0 overhangs.
 */
export function changeSummaryNoteCommands(
  summary: ChangeSummary,
  sheetId: string,
  idPrefix: string,
  titleBlock?: TitleBlockType,
): readonly Command[] {
  const area = sheetDrawingArea({ props: titleBlock ? { titleBlock } : undefined });
  const availW = area.max.x - area.min.x;
  const availH = area.max.y - area.min.y;
  const compact = availW < 450 || availH < 300;
  const marginX = compact ? 6 : 14;
  const marginTop = compact ? 6 : 12;
  const left = Math.round((area.min.x + marginX) * 10) / 10;
  const width = Math.min(700, Math.floor(availW - marginX * 2));
  const titleSize = compact ? 3.8 : 5.5;
  const bodySize = compact ? 2.2 : 3.2;
  const gap = compact ? 5 : 9;

  const notes: Command[] = [];
  let y = Math.round((area.min.y + marginTop) * 10) / 10;

  function addNote(id: string, size: number, lines: readonly { readonly text: string; readonly bold: boolean }[]): void {
    if (lines.some((line) => line.text.length > NOTE_LIMITS.maxRunChars)) {
      throw new RangeError("A change summary line exceeds the text note length limit. Shorten the version labels or group names.");
    }
    const paragraphs = lines.map((p) => ({ runs: [{ text: p.text, bold: p.bold }] }));
    const problem = noteContentProblem(paragraphs);
    if (problem) throw new RangeError(problem);
    const { height } = layoutNote(paragraphs, { width, height: null, size });
    if (left < area.min.x || left + width > area.max.x || y < area.min.y || y + height > area.max.y) {
      throw new RangeError(
        "The change summary does not fit on one sheet. Use a larger title block (such as arch_d_mutinybim) or shorten the labels.",
      );
    }
    notes.push({
      type: "create_text_note",
      itemId: `${idPrefix}-${id}`,
      ownerId: sheetId,
      at: { x: left, y },
      width,
      textSize: size,
      paragraphs,
    });
    y = Math.round((y + height + gap) * 10) / 10;
  }

  // 1. Header
  const revRange =
    summary.comparison.fromRevision !== undefined && summary.comparison.toRevision !== undefined
      ? ` (Rev ${summary.comparison.fromRevision} -> Rev ${summary.comparison.toRevision})`
      : "";
  addNote("title", titleSize, [
    { text: drawingCaps(`CHANGE SUMMARY   /   ${summary.comparison.fromLabel} TO ${summary.comparison.toLabel}`), bold: true },
  ]);
  const scopeLines: { text: string; bold: boolean }[] = [
    {
      text: `Comparison: ${summary.comparison.fromLabel} to ${summary.comparison.toLabel}${revRange}   |   Delta digest: ${summary.comparison.digest}`,
      bold: false,
    },
  ];
  if (summary.comparison.missing.length > 0) {
    scopeLines.push({
      text: `Named elements no longer in model (${summary.comparison.missing.length}): ${summary.comparison.missing.join(", ")}`,
      bold: false,
    });
  }
  addNote("scope", bodySize, scopeLines);

  // 2. Element counts by kind
  const countLines: { text: string; bold: boolean }[] = [
    { text: "1   ELEMENTS CHANGED BY KIND", bold: true },
    { text: "ELEMENT KIND   /   ADDED   /   MODIFIED   /   REMOVED", bold: true },
  ];
  if (summary.elements.byKind.length === 0) {
    countLines.push({ text: "No elements changed   /   0   /   0   /   0", bold: false });
  } else {
    for (const k of summary.elements.byKind) {
      countLines.push({
        text: `${kindWords(k.kind)}   /   ${k.added}   /   ${k.modified}   /   ${k.removed}`,
        bold: false,
      });
    }
    countLines.push({
      text: `Total   /   ${summary.elements.added}   /   ${summary.elements.modified}   /   ${summary.elements.removed}`,
      bold: true,
    });
  }
  addNote("elements", bodySize, countLines);

  // 3. Quantity delta lines (with opt-in Cost column and optional Carbon A1-A3 column)
  const includeCostCol = summary.cost.showAmounts && summary.cost.state !== "not_set";
  const includeCarbonCol = summary.carbon.state !== "not_estimated";
  const qtyHeaders = [
    "CHANGE",
    "MEASURE",
    "GROUP",
    "CONTRIBUTORS",
    ...(includeCostCol ? ["COST (OPT-IN)"] : []),
    ...(includeCarbonCol ? ["CARBON A1-A3"] : []),
  ];
  const qtyLines: { text: string; bold: boolean }[] = [
    { text: "2   QUANTITY DELTA LINES", bold: true },
    { text: qtyHeaders.join("   /   "), bold: true },
  ];
  if (summary.rows.length === 0) {
    qtyLines.push({ text: "No quantity change recorded between the two states.", bold: false });
  } else {
    for (const row of summary.rows) {
      const cells = [
        row.label,
        row.measureWord,
        row.group,
        `${row.contributorCount} element${row.contributorCount === 1 ? "" : "s"}`,
        ...(includeCostCol ? [rowCostCell(row)] : []),
        ...(includeCarbonCol ? [row.carbonText] : []),
      ];
      qtyLines.push({ text: cells.join("   /   "), bold: false });
    }
  }
  addNote("quantities", bodySize, qtyLines);

  // 4. Cost summary (always honest; zero amounts unless showAmounts === true)
  const costLines: { text: string; bold: boolean }[] = [
    { text: `3   COST CHANGE SUMMARY   [${COST_BADGE[summary.cost.state]}]`, bold: true },
  ];
  if (summary.cost.showAmounts && summary.cost.totalText !== null) {
    const label =
      summary.cost.state === "partial"
        ? `Partial net cost change: ${summary.cost.totalText} (${summary.cost.pricedCount} priced, ${summary.cost.unpricedCount} unpriced)`
        : `Net cost change: ${summary.cost.totalText} (${summary.cost.pricedCount} of ${summary.cost.pricedCount} lines priced)`;
    costLines.push({ text: label, bold: true });
  } else if (summary.cost.state === "withheld") {
    costLines.push({ text: "Net cost change: WITHHELD", bold: false });
  } else if (summary.cost.state === "unpriced") {
    costLines.push({ text: "Net cost change: UNPRICED (0 lines matched a rate — never zero)", bold: true });
  } else {
    costLines.push({ text: "Net cost change: NOT SET (quantities only)", bold: false });
  }
  for (const n of summary.cost.notes) costLines.push({ text: n, bold: false });
  addNote("cost", bodySize, costLines);

  // 5. Embodied carbon A1-A3 summary
  const carbonLines: { text: string; bold: boolean }[] = [
    { text: `4   EMBODIED CARBON DELTA (A1-A3)   [${CARBON_BADGE[summary.carbon.state]}]`, bold: true },
  ];
  if (summary.carbon.state === "not_estimated") {
    carbonLines.push({ text: "Net embodied carbon (A1-A3): Not estimated", bold: false });
  } else if (summary.carbon.state === "partial") {
    carbonLines.push({
      text: `Partial net embodied carbon (A1-A3): ${summary.carbon.totalText} (${summary.carbon.factoredCount} factored, ${summary.carbon.unfactoredCount} unfactored)`,
      bold: true,
    });
  } else {
    carbonLines.push({
      text: `Net embodied carbon (A1-A3): ${summary.carbon.totalText} (${summary.carbon.factoredCount} of ${summary.carbon.factoredCount} lines factored)`,
      bold: true,
    });
  }
  for (const n of summary.carbon.notes) carbonLines.push({ text: n, bold: false });
  addNote("carbon", bodySize, carbonLines);

  // 6. Footer
  addNote(
    "footer",
    bodySize,
    summary.footer.map((text, i) => ({ text, bold: i === 0 })),
  );

  return notes;
}
