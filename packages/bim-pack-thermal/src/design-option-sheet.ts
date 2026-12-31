// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTableSection, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  BASELINE_OPTION_ID,
  DESIGN_OPTION_METRICS,
  MAX_DESIGN_OPTIONS,
  compareDesignOptions,
  type DesignOptionComparison,
  type DesignOptionMetric,
  type DesignOptionRow,
} from "./design-options";

/**
 * Design options side by side as a live calculation block (#2262), which
 * the Mechanical add-on contributes to `CALC_SHEET_POINT`. The
 * block's options hold up to four stored `ScenarioOverlay` records as JSON
 * (`option1` … `option4`); each time the sheet is drawn the comparison runs on
 * the model as it stands, so an edit to a window or a unit reprints it and an
 * undo prints it as before. It reads the whole model, so the template says so
 * (`readsWholeModel`).
 *
 * A shared sheet has no reader, and prices are private to the company that
 * owns them: the cost row reads "not compared" with that reason. A script
 * prices the options with its own book through `checks.compareOptions`.
 */

export const DESIGN_OPTION_SHEET_ID = "mech.design_option_comparison";
export const DESIGN_OPTION_SHEET_KEYS = Array.from({ length: MAX_DESIGN_OPTIONS }, (_, i) => `option${i + 1}`);
export const DESIGN_OPTION_SHEET_COST_REASON = "Prices are private to the company that owns them and a shared sheet has no reader. Price the options with your own book through checks.compareOptions.";
export const DESIGN_OPTION_SHEET_CARBON_REASON = "Carbon factors are supplied by the caller and not stored in the model. Compare embodied carbon with your own factor source through checks.compareOptions.";
export const DESIGN_OPTION_SHEET_MAINTENANCE_REASON = "Maintenance rates are private and not stored in the model, and no compared option carries handover care. Compare annual maintenance through checks.compareOptions.";
const NOT_COMPARED = "not compared";

const cell = (text: string): string => text.replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim();
const num = (v: number, digits: number): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const METRIC_WORDS: Readonly<Record<DesignOptionMetric, string>> = {
  energy: "Energy",
  quantities: "Quantities",
  cost: "First cost",
  carbon: "Embodied carbon",
  maintenance: "Maintenance",
};

interface ReadOptions {
  readonly overlays: unknown[];
  readonly unread: [string, string][];
}

/** The block's options as overlays, each unreadable one named with its reason (never dropped). */
function readBlockOptions(options: Readonly<Record<string, unknown>> | undefined): ReadOptions {
  const overlays: unknown[] = [];
  const unread: [string, string][] = [];
  for (const key of Object.keys(options ?? {}).sort()) {
    if (!DESIGN_OPTION_SHEET_KEYS.includes(key)) unread.push([key, `not an option: use ${DESIGN_OPTION_SHEET_KEYS.join(", ")}`]);
  }
  for (const key of DESIGN_OPTION_SHEET_KEYS) {
    const raw = options?.[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string" || raw.trim() === "") {
      unread.push([key, "empty: give a ScenarioOverlay as JSON text"]);
      continue;
    }
    try {
      overlays.push(JSON.parse(raw));
    } catch {
      unread.push([key, "not JSON: give a ScenarioOverlay as JSON text"]);
    }
  }
  return { overlays, unread };
}

function formatCarbonCell(r: DesignOptionRow, fallback: string): string {
  if (!r.carbon) return fallback;
  return `${num(r.carbon.totalKgCo2e, 0)} kgCO2e (${num(r.carbon.totalTCo2e, 2)} t)`;
}

function formatMaintenanceCell(r: DesignOptionRow, fallback: string): string {
  const m = r.maintenance;
  if (!m) return fallback;
  if (m.annualCost) return `${m.annualCost.currency} ${num(m.annualCost.totalMinorPerYr / 100, 0)}/yr`;
  const parts: string[] = [];
  if (m.coverage.assetsWithTasks > 0) parts.push(`${num(m.annualTaskEvents, 1)} tasks/yr`);
  if (m.annualReplacementCycles !== null) parts.push(`${num(m.annualReplacementCycles, 2)} repl/yr`);
  return parts.length > 0 ? parts.join(", ") : fallback;
}

function sideBySide(cmp: DesignOptionComparison, metric: boolean): CalcSheetTableSection {
  const all = [cmp.baseline, ...cmp.rows];
  const why = (r: DesignOptionRow, m: DesignOptionMetric) => (r.notCompared.some((n) => n.metric === m) ? NOT_COMPARED : "—");
  const energy = (pick: (e: NonNullable<DesignOptionRow["energy"]>) => string) => all.map((r) => (r.energy ? pick(r.energy) : why(r, "energy")));
  const rows: string[][] = [
    [metric ? "Site energy use intensity, kWh/m²/yr" : "Site energy use intensity, kBtu/sf/yr", ...energy((e) => num(metric ? e.siteEuiKwhPerM2Yr : e.siteEuiKbtuPerFt2Yr, 2))],
    ["Annual site energy, kWh", ...energy((e) => num(e.annualSiteKwh, 0))],
    ["Annual energy cost, USD (tariff estimate)", ...energy((e) => num(e.annualEnergyCostUsd, 0))],
    ["Sum of cooling peaks with outdoor air, kW", ...energy((e) => num(e.peakCoolingW / 1000, 1))],
    ["Envelope UA, W/K", ...energy((e) => num(e.envelopeUaWPerK, 1))],
    ["Elements changed", ...all.map((r) => (r.option === BASELINE_OPTION_ID ? "—" : String(r.changedIds.length)))],
    ["Quantity changes", ...all.map((r) => (r.option === BASELINE_OPTION_ID ? "—" : r.quantities === undefined ? why(r, "quantities") : r.quantities.length === 0 ? "none (values only)" : `${r.quantities.length} lines`))],
    ["First cost", ...all.map((r) => (r.cost ? `${r.cost.currency} ${num(r.cost.totalMinor / 100, 0)}` : why(r, "cost")))],
    ["Embodied carbon", ...all.map((r) => formatCarbonCell(r, why(r, "carbon")))],
    ["Maintenance per year", ...all.map((r) => formatMaintenanceCell(r, why(r, "maintenance")))],
  ];
  return { title: "Options side by side", headers: ["Metric", ...all.map((r) => cell(r.label))], rows };
}

function notComparedSection(cmp: DesignOptionComparison): CalcSheetTableSection {
  const byReason = new Map<string, { metric: DesignOptionMetric; reason: string; rows: string[] }>();
  for (const r of [cmp.baseline, ...cmp.rows]) {
    for (const n of r.notCompared) {
      const key = `${n.metric}|${n.reason}`;
      const at = byReason.get(key) ?? { metric: n.metric, reason: n.reason, rows: [] };
      at.rows.push(r.option === BASELINE_OPTION_ID ? "Baseline" : r.label);
      byReason.set(key, at);
    }
  }
  const total = cmp.rows.length + 1;
  return {
    title: "Not compared, and why",
    headers: ["Metric", "For", "Why"],
    rows: [...byReason.values()].map((n) => [METRIC_WORDS[n.metric], n.rows.length === total ? "every column" : cell(n.rows.join(", ")), cell(n.reason)]),
  };
}

/** The sheet's spec for the comparison as the model stands. */
export function designOptionSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const { overlays, unread } = readBlockOptions(request.options);
  if (overlays.length === 0) {
    const named = unread.length > 0 ? ` Not read: ${unread.map(([k, why]) => `${k} (${why})`).join("; ")}.` : "";
    return { refused: `Give at least one option as ${DESIGN_OPTION_SHEET_KEYS[0]}: a ScenarioOverlay as JSON text.${named}` };
  }
  let cmp: DesignOptionComparison;
  try {
    cmp = compareDesignOptions(model, {
      options: overlays,
      metrics: [...DESIGN_OPTION_METRICS],
      costNotGivenReason: DESIGN_OPTION_SHEET_COST_REASON,
      carbonNotGivenReason: DESIGN_OPTION_SHEET_CARBON_REASON,
      maintenanceNotGivenReason: DESIGN_OPTION_SHEET_MAINTENANCE_REASON,
    });
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
  const label = new Map([[BASELINE_OPTION_ID, "Baseline"], ...cmp.rows.map((r): [string, string] => [r.option, r.label])]);
  const order = (ids: readonly string[] | undefined) => (ids && ids.length > 0 ? cell(ids.map((id) => label.get(id) ?? id).join(", ")) : NOT_COMPARED);
  const sections: CalcSheetTableSection[] = [
    sideBySide(cmp, unitSystemOf(model) === "metric"),
    notComparedSection(cmp),
    {
      title: "Quantity changes",
      headers: ["Option", "Change"],
      rows: cmp.rows.flatMap((r) => (r.quantities ?? []).map((q) => [cell(r.label), cell(q.label)])),
    },
    {
      title: "Ranked per metric, lowest first (no blended score)",
      headers: ["Metric", "Order"],
      rows: [
        ["Site energy use intensity", order(cmp.rankedBy.energy)],
        ["First cost", order(cmp.rankedBy.cost)],
        ["Embodied carbon", order(cmp.rankedBy.carbon)],
        ["Maintenance per year", order(cmp.rankedBy.maintenance)],
      ],
    },
    {
      title: "Same basis: one model revision for every column",
      headers: ["Option", "Overlay sha384"],
      rows: cmp.rows.map((r) => [cell(r.label), (cmp.basis.overlayDigests[r.option] ?? "").replace(/^sha384:/, "").slice(0, 16)]),
    },
    { title: "Options not read", headers: ["Option", "Why"], rows: unread.map(([k, why]) => [k, cell(why)]) },
    { title: "Notes", headers: ["#", "Note"], rows: cmp.warnings.map((w, i) => [String(i + 1), cell(w)]) },
  ];
  return {
    template: DESIGN_OPTION_SHEET_ID,
    title: "Design options side by side",
    inputs: [{ key: "options", label: "Options compared", unit: "1", bind: { from: "typed", value: cmp.rows.length }, basis: "from the block's options" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [{ section: "Energy: the analytical annual estimate of thermal.compareScenarios, unless an EnergyPlus report is supplied" }],
    sections,
    result: { key: "options", label: "Options compared" },
  };
}

export const DESIGN_OPTION_SHEET: CalcSheetTemplateRow = {
  id: DESIGN_OPTION_SHEET_ID,
  label: "Design options side by side",
  discipline: "mechanical",
  readsWholeModel: true,
  build: designOptionSheetSpec,
};
