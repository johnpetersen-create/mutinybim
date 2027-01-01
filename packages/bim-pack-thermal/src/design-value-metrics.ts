// SPDX-License-Identifier: Apache-2.0
import {
  type MetricReadProviderDef,
  type MetricValue,
  type MetricsSectionProviderDef,
  type ModelState,
} from "@permitzip/bim-kernel";
import type { CompareScenariosOptions } from "./epjson/annual-and-scenarios";
import {
  designValueLedger,
  readDesignValueCarbon,
  readDesignValueDecisions,
  readDesignValueEnergyPrice,
  readDesignValueMaintenance,
} from "./design-value";

/**
 * Performance metrics package integration (#2296 / #2298): contributes the
 * design value ledger both as a structured `METRICS_SECTION_POINT` section
 * (`mech.design_value_ledger`) and as an individual scalar `METRIC_READ_POINT`
 * read (`mech.design_value`). Both read the saved revision through
 * `designValueLedger` and refuse embedding money rates (`energyPrice`,
 * `maintenance`) into exported contract packages unless `showAmounts: true`
 * is explicitly set.
 */

export const DESIGN_VALUE_METRICS_SECTION_ID = "mech.design_value_ledger";
export const DESIGN_VALUE_METRIC_READ_ID = "mech.design_value";

export const DESIGN_VALUE_METRIC_COLUMNS = ["annualEnergy", "carbon", "annualEnergyCost", "annualMaintenanceCost"] as const;
export type DesignValueMetricColumn = (typeof DESIGN_VALUE_METRIC_COLUMNS)[number];

const SECTION_OPTION_KEYS = new Set(["decisions", "carbon", "energyPrice", "maintenance", "energy", "showAmounts"]);
const READ_OPTION_KEYS = new Set(["decision", "column", "carbon", "energyPrice", "maintenance", "energy", "showAmounts"]);

function checkAmountOptIn(options: Readonly<Record<string, unknown>>): string | null {
  if (options.showAmounts !== undefined && typeof options.showAmounts !== "boolean") {
    return "showAmounts must be true or false";
  }
  const show = options.showAmounts === true;
  if (!show && options.energyPrice !== undefined) {
    return "energyPrice carries money rates: pass showAmounts: true to opt in to exporting amounts, or omit energyPrice";
  }
  if (!show && options.maintenance !== undefined) {
    return "maintenance carries private service rates: pass showAmounts: true to opt in to exporting amounts, or omit maintenance";
  }
  return null;
}

function validateSectionOptions(options: Readonly<Record<string, unknown>>): string | null {
  const extra = Object.keys(options).filter((k) => !SECTION_OPTION_KEYS.has(k));
  if (extra.length > 0) return `${extra.map((k) => `"${k}"`).join(", ")} is not a design value section option`;
  const optIn = checkAmountOptIn(options);
  if (optIn) return optIn;
  try {
    readDesignValueDecisions(options.decisions);
    readDesignValueCarbon(options.carbon);
    readDesignValueEnergyPrice(options.energyPrice);
    readDesignValueMaintenance(options.maintenance);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  if (options.energy !== undefined && (options.energy === null || typeof options.energy !== "object" || Array.isArray(options.energy))) {
    return "energy must be a CompareScenariosOptions object";
  }
  return null;
}

function asModelState(model: Pick<ModelState, "elements" | "modelId" | "revision" | "settings">): ModelState {
  return {
    modelId: model.modelId,
    revision: model.revision,
    elements: model.elements,
    connections: [],
    settings: model.settings,
  };
}

/** `METRICS_SECTION_POINT` provider: attaches the full `DesignValueLedger` to a `MetricsPackage`. */
export const DESIGN_VALUE_METRICS_SECTION: MetricsSectionProviderDef = {
  id: DESIGN_VALUE_METRICS_SECTION_ID,
  label: "Design value ledger",
  problem: validateSectionOptions,
  evaluate(model, options) {
    const ledger = designValueLedger(asModelState(model), {
      decisions: options.decisions as readonly unknown[],
      ...(options.carbon !== undefined ? { carbon: options.carbon } : {}),
      ...(options.energyPrice !== undefined ? { energyPrice: options.energyPrice } : {}),
      ...(options.maintenance !== undefined ? { maintenance: options.maintenance } : {}),
      ...(options.energy !== undefined ? { energy: options.energy as CompareScenariosOptions } : {}),
      costNotGivenReason: "First cost is private to the company that owns the price book and is omitted from shared metrics packages.",
    });
    return {
      label: "Design value ledger",
      data: ledger,
      warnings: ledger.warnings,
    };
  },
};

function validateMetricReadOptions(options: Readonly<Record<string, unknown>> | undefined, where: string): string | null {
  if (!options) return `${where}: options is required with { decision, column }`;
  const extra = Object.keys(options).filter((k) => !READ_OPTION_KEYS.has(k));
  if (extra.length > 0) return `${where}: ${extra.map((k) => `"${k}"`).join(", ")} is not an option of ${DESIGN_VALUE_METRIC_READ_ID}`;
  const optIn = checkAmountOptIn(options);
  if (optIn) return `${where}: ${optIn}`;
  const col = options.column;
  if (typeof col !== "string" || !(DESIGN_VALUE_METRIC_COLUMNS as readonly string[]).includes(col)) {
    return `${where}: column must be one of ${DESIGN_VALUE_METRIC_COLUMNS.map((c) => `"${c}"`).join(", ")}`;
  }
  try {
    readDesignValueDecisions([options.decision]);
    readDesignValueCarbon(options.carbon);
    readDesignValueEnergyPrice(options.energyPrice);
    readDesignValueMaintenance(options.maintenance);
  } catch (err) {
    return `${where}: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (options.energy !== undefined && (options.energy === null || typeof options.energy !== "object" || Array.isArray(options.energy))) {
    return `${where}: energy must be a CompareScenariosOptions object`;
  }
  return null;
}

const fixed = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/** `METRIC_READ_POINT` provider: exposes one decision's column delta as a scalar `MetricValue`. */
export const DESIGN_VALUE_METRIC_READ: MetricReadProviderDef = {
  id: DESIGN_VALUE_METRIC_READ_ID,
  label: "Design value decision delta",
  problem: validateMetricReadOptions,
  evaluate(model, metric, base): MetricValue {
    const opts = metric.options ?? {};
    const column = opts.column as DesignValueMetricColumn;
    const ledger = designValueLedger(asModelState(model), {
      decisions: [opts.decision],
      ...(opts.carbon !== undefined ? { carbon: opts.carbon } : {}),
      ...(opts.energyPrice !== undefined ? { energyPrice: opts.energyPrice } : {}),
      ...(opts.maintenance !== undefined ? { maintenance: opts.maintenance } : {}),
      ...(opts.energy !== undefined ? { energy: opts.energy as CompareScenariosOptions } : {}),
    });
    const row = ledger.rows[0];
    if (!row) {
      return { ...base, source: `design value (${column})`, state: "not_available", reason: "No decision row was produced." };
    }
    const baseSource = `design value "${row.label}" (${row.recordId}, ${row.from} -> ${row.to})`;
    const missing = row.notCompared.find((n) => n.column === column);
    if (column === "annualEnergy") {
      if (!row.annualEnergy) return { ...base, source: baseSource, state: "not_available", reason: missing?.reason ?? "Annual energy was not compared." };
      return {
        ...base,
        source: `${baseSource}, energy ${row.annualEnergy.fromSource} -> ${row.annualEnergy.toSource}`,
        state: "computed",
        value: fixed(row.annualEnergy.deltaKwh),
        unit: "kWh/yr",
      };
    }
    if (column === "carbon") {
      if (!row.carbon) return { ...base, source: baseSource, state: "not_available", reason: missing?.reason ?? "Embodied carbon was not compared." };
      const cov = row.carbon.coverage === "complete" ? "complete" : `partial (${Math.round(row.carbon.unfactoredShare * 100)}% unfactored)`;
      const existing = row.carbon.existingElementCount ? `, ${row.carbon.existingElementCount} existing left out` : "";
      return {
        ...base,
        source: `${baseSource}, A1-A3 source "${row.carbon.sourceLabel}" (${cov}${existing})`,
        state: "computed",
        value: fixed(row.carbon.deltaKgCo2e),
        unit: "kgCO2e",
      };
    }
    if (column === "annualEnergyCost") {
      if (!row.annualEnergyCost) return { ...base, source: baseSource, state: "not_available", reason: missing?.reason ?? "Annual energy cost was not compared." };
      return {
        ...base,
        source: `${baseSource}, energy price (${row.annualEnergyCost.currency})`,
        state: "computed",
        value: fixed(row.annualEnergyCost.delta),
        unit: `${row.annualEnergyCost.currency}/yr`,
      };
    }
    if (!row.annualMaintenanceCost) return { ...base, source: baseSource, state: "not_available", reason: missing?.reason ?? "Annual maintenance cost was not compared." };
    return {
      ...base,
      source: `${baseSource}, maintenance "${row.annualMaintenanceCost.source}"`,
      state: "computed",
      value: fixed(row.annualMaintenanceCost.delta),
      unit: `${row.annualMaintenanceCost.currency}/yr`,
    };
  },
};
