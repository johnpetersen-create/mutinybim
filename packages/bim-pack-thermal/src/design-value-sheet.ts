// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { optionPieces, readOptionPieces, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTableSection, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  DESIGN_VALUE_COLUMNS,
  MAX_DESIGN_VALUE_DECISIONS,
  designValueLedger,
  type DesignValueColumn,
  type DesignValueLedger,
  type DesignValuePayback,
  type DesignValueRow,
} from "./design-value";

/**
 * The design value ledger as a live calculation block (#2296), which the
 * Mechanical add-on contributes to `CALC_SHEET_POINT`. The block's options
 * hold up to four decisions as JSON (`decision1` … `decision4`, each
 * `{ recordId, label?, from, to }`), optional A1–A3 embodied carbon factors
 * (`carbon1`, `carbon2`, …), and — when the script opts in with `showAmounts`
 * — an energy price (`currency`, `electricityPerKwh`, `fuelPerKwh`) and/or
 * illustrative maintenance rates (`maintenance1`, `maintenance2`, …). Each
 * time the sheet is drawn the ledger is read from the model as it stands, so
 * an edit reprints it and an undo prints it as before.
 *
 * Amounts are opt-in: energy cost, maintenance cost and payback print only
 * when the block's `showAmounts` is true; otherwise they read "not shown".
 * First cost, and so payback, read "not compared": prices are private and a
 * shared sheet has no reader. A script prices decisions with its own book
 * through `documents.designValue`.
 */

export const DESIGN_VALUE_SHEET_ID = "mech.design_value_ledger";
export const DESIGN_VALUE_SHEET_KEYS = Array.from({ length: MAX_DESIGN_VALUE_DECISIONS }, (_, i) => `decision${i + 1}`);
export const DESIGN_VALUE_SHEET_PRICE_KEYS = ["currency", "electricityPerKwh", "fuelPerKwh"] as const;
export const DESIGN_VALUE_SHEET_SHOW_AMOUNTS = "showAmounts";
export const DESIGN_VALUE_SHEET_CARBON_PREFIX = "carbon";
export const DESIGN_VALUE_SHEET_MAINTENANCE_PREFIX = "maintenance";
export const DESIGN_VALUE_SHEET_PIECES_MAX = 20;
export const DESIGN_VALUE_SHEET_COST_REASON = "Prices are private to the company that owns them and a shared sheet has no reader. Price the decisions with your own book through documents.designValue.";
export const DESIGN_VALUE_SHEET_CARBON_REASON = "No embodied carbon source is read yet on this block. Pass carbon: { source } with A1–A3 factors through documents.designValue or documents.placeDesignValue.";
export const DESIGN_VALUE_SHEET_MAINTENANCE_REASON = "Maintenance rates are private to the company that owns them and a shared sheet has no reader. Price annual maintenance with your own rates through documents.designValue.";
const NOT_COMPARED = "not compared";
const NOT_SHOWN = "not shown";
const NOT_SHOWN_REASON = "Amounts are not shown: the block's showAmounts option is not set.";
const KNOWN_KEYS = new Set<string>([...DESIGN_VALUE_SHEET_KEYS, ...DESIGN_VALUE_SHEET_PRICE_KEYS, DESIGN_VALUE_SHEET_SHOW_AMOUNTS]);
const PIECE_KEY_RE = /^(?:carbon|maintenance)\d+$/;

const cell = (text: string): string => text.replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim();
const num = (v: number, digits: number): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (v: number, digits: number): string => `${v > 0 ? "+" : ""}${num(v, digits)}`;

const COLUMN_WORDS: Readonly<Record<DesignValueColumn, string>> = {
  quantities: "Quantities",
  firstCost: "First cost",
  annualEnergy: "Annual energy",
  annualEnergyCost: "Annual energy cost",
  payback: "Simple payback",
  carbon: "Embodied carbon",
  annualMaintenanceCost: "Annual maintenance cost",
};

// A newer writer may attach additional evidence. Only pass known fields to the strict script validator.
const storedDecision = z.looseObject({
  recordId: z.string(),
  label: z.string().optional(),
  from: z.unknown(),
  to: z.unknown(),
});

/** Encode a JSON payload as chunked calc-block options (at most 400 chars per option). */
export function encodeDesignValueOptionPieces(prefix: string, payload: unknown): Record<string, string> {
  const pieces = optionPieces(prefix, JSON.stringify(payload));
  if (Object.keys(pieces).length > DESIGN_VALUE_SHEET_PIECES_MAX) {
    throw new Error(`${prefix} is too large for a live calculation block (max ${DESIGN_VALUE_SHEET_PIECES_MAX * 400} characters). Keep the factor or rate table concise.`);
  }
  return pieces;
}

interface ReadOptions {
  readonly decisions: unknown[];
  readonly price: Record<string, unknown> | undefined;
  readonly carbon: unknown;
  readonly maintenance: unknown;
  readonly showAmounts: boolean;
  readonly unread: [string, string][];
}

function readJsonPieces(options: Readonly<Record<string, unknown>>, prefix: string, unread: [string, string][]): unknown {
  const text = readOptionPieces(options, prefix);
  if (text === null) return undefined;
  if (typeof text !== "string") {
    unread.push([`${prefix}0`, text.refused]);
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    unread.push([`${prefix}0`, `not JSON: give ${prefix} as JSON text`]);
    return undefined;
  }
}

/** The block's options, each unreadable one named with its reason (never dropped). */
function readBlockOptions(options: Readonly<Record<string, unknown>> | undefined): ReadOptions {
  const decisions: unknown[] = [];
  const unread: [string, string][] = [];
  const opts = options ?? {};
  for (const key of Object.keys(opts).sort()) {
    if (!KNOWN_KEYS.has(key) && !PIECE_KEY_RE.test(key)) {
      unread.push([key, `not an option: use ${DESIGN_VALUE_SHEET_KEYS.join(", ")}, ${DESIGN_VALUE_SHEET_PRICE_KEYS.join(", ")}, ${DESIGN_VALUE_SHEET_SHOW_AMOUNTS}, carbon0..N or maintenance0..N`]);
    }
  }
  for (const key of DESIGN_VALUE_SHEET_KEYS) {
    const raw = opts[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string" || raw.trim() === "") {
      unread.push([key, "empty: give a decision { recordId, from, to } as JSON text"]);
      continue;
    }
    try {
      const parsed = storedDecision.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        unread.push([key, "invalid saved decision: give recordId, from and to"]);
        continue;
      }
      const { recordId, label, from, to } = parsed.data;
      decisions.push({ recordId, label, from, to });
    } catch {
      unread.push([key, "not JSON: give a decision { recordId, from, to } as JSON text"]);
    }
  }
  const given = DESIGN_VALUE_SHEET_PRICE_KEYS.filter((k) => opts[k] !== undefined);
  const price = given.length > 0 ? Object.fromEntries(given.map((k) => [k, opts[k]])) : undefined;
  const carbonRaw = readJsonPieces(opts, DESIGN_VALUE_SHEET_CARBON_PREFIX, unread);
  const maintenanceRaw = readJsonPieces(opts, DESIGN_VALUE_SHEET_MAINTENANCE_PREFIX, unread);
  const show = opts[DESIGN_VALUE_SHEET_SHOW_AMOUNTS];
  if (show !== undefined && typeof show !== "boolean") unread.push([DESIGN_VALUE_SHEET_SHOW_AMOUNTS, "not yes/no: set it to true to print amounts"]);
  return {
    decisions,
    price,
    carbon: carbonRaw !== undefined ? { source: carbonRaw } : undefined,
    maintenance: maintenanceRaw,
    showAmounts: show === true,
    unread,
  };
}

function paybackWords(p: DesignValuePayback): string {
  if (p.kind === "years") return `${num(p.years, 1)} years`;
  if (p.kind === "no_saving") return "never (no energy cost saving)";
  return "no extra first cost";
}

function decisionsSection(ledger: DesignValueLedger, show: boolean): CalcSheetTableSection {
  const why = (r: DesignValueRow, c: DesignValueColumn) => (r.notCompared.some((n) => n.column === c) ? NOT_COMPARED : "—");
  const carbonCell = (r: DesignValueRow) => {
    if (!r.carbon) return why(r, "carbon");
    const suffix = r.carbon.coverage === "partial" ? ` (${Math.round(r.carbon.unfactoredShare * 100)}% unfactored)` : "";
    return `${signed(r.carbon.deltaKgCo2e, 0)}${suffix}`;
  };
  const rows = ledger.rows.map((r) => [
    cell(r.label),
    r.record.found ? cell(`${r.record.id} (${r.record.status})`) : cell(`${r.record.id} (not in the model)`),
    String(r.changedIds.length),
    r.quantities.length === 0 ? "none (values only)" : `${r.quantities.length} lines`,
    r.annualEnergy ? signed(r.annualEnergy.deltaKwh, 0) : why(r, "annualEnergy"),
    !show ? NOT_SHOWN : r.annualEnergyCost ? `${r.annualEnergyCost.currency} ${signed(r.annualEnergyCost.delta, 0)}` : why(r, "annualEnergyCost"),
    r.firstCost ? `${r.firstCost.currency} ${signed(r.firstCost.deltaMinor / 100, 0)}` : why(r, "firstCost"),
    !show ? NOT_SHOWN : r.payback ? paybackWords(r.payback) : why(r, "payback"),
    carbonCell(r),
    !show ? NOT_SHOWN : r.annualMaintenanceCost ? `${r.annualMaintenanceCost.currency} ${signed(r.annualMaintenanceCost.delta, 0)}/yr` : why(r, "annualMaintenanceCost"),
  ]);
  const t = ledger.totals;
  const left = (ids: readonly string[]) => (ids.length > 0 ? ` (${ids.length} left out)` : "");
  const carbonTotal = t.carbon.value
    ? `${signed(t.carbon.value.deltaKgCo2e, 0)}${t.carbon.value.coverage === "partial" ? " (partial)" : ""}${left(t.carbon.leftOut)}`
    : NOT_COMPARED;
  rows.push([
    "Total of the decisions compared",
    "",
    "",
    "",
    t.annualEnergy.value ? `${signed(t.annualEnergy.value.deltaKwh, 0)}${left(t.annualEnergy.leftOut)}` : NOT_COMPARED,
    !show ? NOT_SHOWN : t.annualEnergyCost.value ? `${t.annualEnergyCost.value.currency} ${signed(t.annualEnergyCost.value.delta, 0)}${left(t.annualEnergyCost.leftOut)}` : NOT_COMPARED,
    t.firstCost.value ? `${t.firstCost.value.currency} ${signed(t.firstCost.value.deltaMinor / 100, 0)}${left(t.firstCost.leftOut)}` : NOT_COMPARED,
    !show ? NOT_SHOWN : t.payback.value ? paybackWords(t.payback.value) : NOT_COMPARED,
    carbonTotal,
    !show ? NOT_SHOWN : t.annualMaintenanceCost.value ? `${t.annualMaintenanceCost.value.currency} ${signed(t.annualMaintenanceCost.value.delta, 0)}/yr${left(t.annualMaintenanceCost.leftOut)}` : NOT_COMPARED,
  ]);
  return {
    title: "Decisions and what each changed (to less from)",
    headers: [
      "Decision",
      "Record",
      "Elements",
      "Qty deltas",
      "Energy, kWh/yr",
      "Energy cost",
      "First cost",
      "Payback",
      "Carbon (A1-A3), kgCO2e",
      "Maint. cost/yr",
    ],
    rows,
  };
}

function notComparedSection(ledger: DesignValueLedger, show: boolean): CalcSheetTableSection {
  const byReason = new Map<string, { column: DesignValueColumn; reason: string; rows: string[] }>();
  const put = (column: DesignValueColumn, reason: string, label: string) => {
    const key = `${column}|${reason}`;
    const at = byReason.get(key) ?? { column, reason, rows: [] };
    at.rows.push(label);
    byReason.set(key, at);
  };
  for (const r of ledger.rows) {
    for (const n of r.notCompared) {
      // Masked columns say why once, below; their own reasons would print amounts' inputs.
      if (!show && (n.column === "annualEnergyCost" || n.column === "payback" || n.column === "annualMaintenanceCost")) continue;
      put(n.column, n.reason, r.label);
    }
    if (!show) {
      put("annualEnergyCost", NOT_SHOWN_REASON, r.label);
      put("payback", NOT_SHOWN_REASON, r.label);
      put("annualMaintenanceCost", NOT_SHOWN_REASON, r.label);
    }
  }
  const total = ledger.rows.length;
  const order = (c: DesignValueColumn) => DESIGN_VALUE_COLUMNS.indexOf(c);
  return {
    title: "Not compared or not shown, and why",
    headers: ["Column", "For", "Why"],
    rows: [...byReason.values()].sort((a, b) => order(a.column) - order(b.column)).map((n) => [COLUMN_WORDS[n.column], n.rows.length === total ? "every decision" : cell(n.rows.join(", ")), cell(n.reason)]),
  };
}

/** The sheet's spec for the ledger as the model stands. */
export function designValueSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const { decisions, price, carbon, maintenance, showAmounts, unread } = readBlockOptions(request.options);
  if (decisions.length === 0) {
    const named = unread.length > 0 ? ` Not read: ${unread.map(([k, why]) => `${k} (${why})`).join("; ")}.` : "";
    return { refused: `Give at least one decision as ${DESIGN_VALUE_SHEET_KEYS[0]}: { recordId, from, to } as JSON text.${named}` };
  }
  let ledger: DesignValueLedger;
  try {
    ledger = designValueLedger(model, {
      decisions,
      ...(price ? { energyPrice: price } : {}),
      ...(carbon ? { carbon } : {}),
      ...(maintenance ? { maintenance } : {}),
      costNotGivenReason: DESIGN_VALUE_SHEET_COST_REASON,
      carbonNotGivenReason: DESIGN_VALUE_SHEET_CARBON_REASON,
      maintenanceNotGivenReason: DESIGN_VALUE_SHEET_MAINTENANCE_REASON,
    });
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
  const sides = (r: DesignValueRow) => [r.from, r.to].filter((s) => s !== "model");
  const priceRows: string[][] = !price
    ? [["Energy price", "none given"]]
    : !showAmounts
      ? [["Energy price", NOT_SHOWN]]
      : DESIGN_VALUE_SHEET_PRICE_KEYS.filter((k) => price[k] !== undefined).map((k) => [k === "currency" ? "Currency" : k === "electricityPerKwh" ? "Electricity, per kWh" : "Fuel, per kWh", cell(String(price[k]))]);
  const coverageWords = (c: NonNullable<DesignValueRow["carbon"]>) => {
    const existing = c.existingElementCount ? `${c.existingElementCount} existing left out` : "";
    if (existing && c.factoredCount + c.unfactoredCount === 0) return `nothing new to factor (${existing})`;
    const factored = c.coverage === "complete" ? "100% factored" : `${Math.round((1 - c.unfactoredShare) * 100)}% factored (${c.unfactoredCount} unfactored)`;
    return existing ? `${factored}, ${existing}` : factored;
  };
  const carbonSourceRows: string[][] = ledger.rows.flatMap((r) =>
    r.carbon
      ? [[cell(r.label), cell(`${r.carbon.sourceLabel}${r.carbon.sourceVersion ? ` (${r.carbon.sourceVersion})` : ""}`), coverageWords(r.carbon)]]
      : [],
  );
  const maintenanceSourceRows: string[][] = !showAmounts
    ? []
    : ledger.rows.flatMap((r) =>
        r.annualMaintenanceCost
          ? [[cell(r.label), cell(r.annualMaintenanceCost.source), `${r.annualMaintenanceCost.fromVisitsPerYear} -> ${r.annualMaintenanceCost.toVisitsPerYear} visits/yr`]]
          : [],
      );
  const sections: CalcSheetTableSection[] = [
    decisionsSection(ledger, showAmounts),
    notComparedSection(ledger, showAmounts),
    ...(carbonSourceRows.length > 0 ? [{ title: "Embodied carbon source (EN 15978 A1-A3)", headers: ["Decision", "Factor source", "Coverage"], rows: carbonSourceRows }] : []),
    ...(maintenanceSourceRows.length > 0 ? [{ title: "Annual maintenance rate source (handover tasks)", headers: ["Decision", "Rate source", "Service visits"], rows: maintenanceSourceRows }] : []),
    {
      title: "Quantity changes",
      headers: ["Decision", "Change"],
      rows: ledger.rows.flatMap((r) => r.quantities.map((q) => [cell(r.label), cell(q.label)])),
    },
    {
      title: "Same basis: one model revision for every decision",
      headers: ["Decision", "From", "To", "Overlay sha384"],
      rows: ledger.rows.map((r) => [cell(r.label), cell(r.from), cell(r.to), sides(r).map((id) => (ledger.basis.overlayDigests[id] ?? "").replace(/^sha384:/, "").slice(0, 16)).join(", ")]),
    },
    { title: "Energy price, as given on this block", headers: ["Item", "Value"], rows: priceRows },
    { title: "Options not read", headers: ["Option", "Why"], rows: unread.map(([k, why]) => [k, cell(why)]) },
    { title: "Notes", headers: ["#", "Note"], rows: ledger.warnings.map((w, i) => [String(i + 1), cell(w)]) },
  ];
  return {
    template: DESIGN_VALUE_SHEET_ID,
    title: "Design value report",
    inputs: [{ key: "decisions", label: "Decisions read", unit: "1", bind: { from: "typed", value: ledger.rows.length }, basis: "from the block's options" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [{ section: "Energy: the analytical annual estimate of thermal.compareScenarios, unless an EnergyPlus report is supplied. Carbon: EN 15978 A1-A3 from caller factors. Maintenance: handover tasks priced with caller rates. Totals add each decision as compared on its own; there is no blended score." }],
    sections,
    result: { key: "decisions", label: "Decisions read" },
  };
}

export const DESIGN_VALUE_SHEET: CalcSheetTemplateRow = {
  id: DESIGN_VALUE_SHEET_ID,
  label: "Design value report",
  discipline: "mechanical",
  readsWholeModel: true,
  build: designValueSheetSpec,
};
