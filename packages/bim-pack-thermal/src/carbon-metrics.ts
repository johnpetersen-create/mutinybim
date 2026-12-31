// SPDX-License-Identifier: Apache-2.0
import {
  CARBON_MODULES,
  IFC_IMPORT_KIND,
  carbonFactorSourceProblem,
  carbonFactorSourcesFor,
  designMetrics,
  designMetricsCarbon,
  elementValues,
  evaluateEmbodiedCarbonDelta,
  existingPhaseReader,
  isLiveElement,
  kindRowOf,
  measureElement,
  organizationOf,
  readEmbodiedCarbonSource,
  recordsOfKinds,
  type CarbonFactor,
  type CarbonFactorSourceDef,
  type CarbonModule,
  type EmbodiedCarbonFactor,
  type EmbodiedCarbonSource,
  type MetricReadProviderDef,
  type MetricValue,
  type ModelState,
} from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";

/**
 * Performance metrics package integration (#2298 Later Step 3): contributes
 * EN 15978 A1-A3 embodied carbon (total, floor-area intensity, and separately
 * reported biogenic / Module D totals) as a `METRIC_READ_POINT` provider
 * (`carbon.embodied`).
 *
 * Reads the saved revision through `@permitzip/bim-kernel`'s `designMetricsCarbon`
 * (whole-model incremental material index) and `evaluateEmbodiedCarbonDelta`
 * (element-kind subsets and type/class/material factor books). Missing factors,
 * missing material densities, incomplete floor area, or unfactored elements
 * fail closed as `not_available` with the exact reason — never silently
 * returning 0 or filling gaps. Biogenic carbon and Module D are never netted
 * into A1-A3 totals.
 */

export const EMBODIED_CARBON_METRIC_READ_ID = "carbon.embodied";

export const EMBODIED_CARBON_METRICS = [
  "total_kgco2e",
  "intensity_kgco2e_per_m2",
  "intensity_kgco2e_per_sf",
  "biogenic_kgco2e",
  "module_d_kgco2e",
] as const;
export type EmbodiedCarbonMetric = (typeof EMBODIED_CARBON_METRICS)[number];

/** Plain-data (JSON-serializable) form of `CarbonFactorSourceDef` for `MetricSet` options. */
export interface PlainCarbonFactorSource {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly illustrative?: boolean;
  readonly note?: string;
  readonly factors: readonly CarbonFactor[];
}

export interface EmbodiedCarbonMetricOptions {
  /** Which carbon metric to read. Default `"total_kgco2e"`. */
  readonly metric?: EmbodiedCarbonMetric;
  /** Caller-supplied plain-data factor source (`PlainCarbonFactorSource` or `EmbodiedCarbonSource`). Never stored in the model. */
  readonly source?: PlainCarbonFactorSource | EmbodiedCarbonSource;
  /** ID of a carbon factor source registered on the model via `CARBON_FACTOR_SOURCE_POINT`. Mutually exclusive with `source`. */
  readonly sourceId?: string;
  /** Optional list of element kinds to filter (e.g. `["slab", "wall"]`). Requires complete factor coverage on those kinds. */
  readonly kinds?: readonly string[];
  /** Optional EN 15978 lifecycle stages. Default `["A1-A3"]`; only `["A1-A3"]` is supported for totals. */
  readonly stages?: readonly CarbonModule[];
  /** Opt in to reporting partial whole-model coverage (explicitly disclosed in `source`). Default `false` (fail closed). */
  readonly allowPartial?: boolean;
}

const READ_OPTION_KEYS = new Set(["metric", "source", "sourceId", "kinds", "stages", "allowPartial"]);
const PLAIN_SOURCE_KEYS = new Set(["id", "name", "version", "illustrative", "note", "factors"]);
const NON_PHYSICAL_KINDS = new Set<string>(["room", "space"]);
const KIND_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_.]*)?$/;
const MAX_KINDS = 20;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const ALL_EXISTING = "Every measured element was there before the job, so it adds no A1-A3 carbon";
const existingTag = (n: number): string => (n > 0 ? `, ${n} existing left out` : "");
const fixed = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

function asModelState(model: Pick<ModelState, "elements" | "modelId" | "revision" | "settings">): ModelState {
  return {
    modelId: model.modelId,
    revision: model.revision,
    elements: model.elements,
    connections: [],
    settings: model.settings,
  };
}

function isPlainCarbonSource(raw: PlainCarbonFactorSource | EmbodiedCarbonSource): raw is PlainCarbonFactorSource {
  return "name" in raw && !("label" in raw);
}

function validatePlainCarbonSource(raw: Readonly<Record<string, unknown>>): string | null {
  const extra = Object.keys(raw).filter((k) => !PLAIN_SOURCE_KEYS.has(k));
  if (extra.length > 0) {
    return `source has ${extra.map((k) => `"${k}"`).join(", ")}, which it doesn't take; use id, name, version, illustrative, note and factors`;
  }
  if (raw.illustrative !== undefined && typeof raw.illustrative !== "boolean") {
    return "source.illustrative must be true or false";
  }
  if (raw.note !== undefined && !isText(raw.note)) {
    return "source.note must be non-empty text when given";
  }
  if (!Array.isArray(raw.factors) || raw.factors.length === 0) {
    return "source.factors must be a non-empty list of carbon factors";
  }
  const wrapped: CarbonFactorSourceDef = {
    id: raw.id as string,
    name: raw.name as string,
    version: raw.version as string,
    ...(raw.illustrative === true ? { illustrative: true } : {}),
    ...(typeof raw.note === "string" ? { note: raw.note } : {}),
    factors: () => raw.factors as readonly CarbonFactor[],
  };
  return carbonFactorSourceProblem(wrapped);
}

function validateOptions(options: Readonly<Record<string, unknown>> | undefined, where: string): string | null {
  if (options === undefined) return null;
  const extra = Object.keys(options).filter((k) => !READ_OPTION_KEYS.has(k));
  if (extra.length > 0) {
    return `${where}: ${extra.map((k) => `"${k}"`).join(", ")} is not an option of ${EMBODIED_CARBON_METRIC_READ_ID}; use metric, source, sourceId, kinds, stages or allowPartial`;
  }
  if (options.metric !== undefined) {
    if (typeof options.metric !== "string" || !(EMBODIED_CARBON_METRICS as readonly string[]).includes(options.metric)) {
      return `${where}: metric must be one of ${EMBODIED_CARBON_METRICS.map((m) => `"${m}"`).join(", ")}`;
    }
  }
  if (options.source !== undefined && options.sourceId !== undefined) {
    return `${where}: give either source or sourceId, not both`;
  }
  if (options.sourceId !== undefined && !isText(options.sourceId)) {
    return `${where}: sourceId must be non-empty text`;
  }
  if (options.source !== undefined) {
    if (isRecord(options.source)) {
      if ("name" in options.source && !("label" in options.source)) {
        const p = validatePlainCarbonSource(options.source);
        if (p) return `${where}: ${p}`;
      } else {
        try {
          readEmbodiedCarbonSource(options.source);
        } catch (err) {
          return `${where}: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    } else {
      return `${where}: source must be a plain-data factor source object ({ id, name, version, factors } or { id, label, version?, factors })`;
    }
  }
  if (options.kinds !== undefined) {
    const kinds = options.kinds;
    if (!Array.isArray(kinds) || kinds.length === 0 || kinds.length > MAX_KINDS || !Array.from<unknown>(kinds).every((k) => typeof k === "string" && k.length <= 80 && KIND_RE.test(k))) {
      return `${where}: kinds is a list of 1 to ${MAX_KINDS} element kinds, such as "slab" or "wall"`;
    }
    if (new Set(kinds).size !== kinds.length) {
      return `${where}: a kind is listed twice`;
    }
  }
  if (options.stages !== undefined) {
    const stages = options.stages;
    if (!Array.isArray(stages) || stages.length === 0) {
      return `${where}: stages must be a non-empty list of EN 15978 modules (currently ["A1-A3"])`;
    }
    const invalid = Array.from<unknown>(stages).filter((s) => typeof s !== "string" || !(CARBON_MODULES as readonly string[]).includes(s));
    if (invalid.length > 0) {
      return `${where}: unknown stage ${invalid.map((s) => JSON.stringify(s)).join(", ")}; valid EN 15978 modules are ${CARBON_MODULES.join(", ")}`;
    }
    if (new Set(stages).size !== stages.length) {
      return `${where}: a stage is listed twice`;
    }
    const unsupported = (stages as readonly CarbonModule[]).filter((s) => s !== "A1-A3");
    if (unsupported.length > 0) {
      return `${where}: stage ${unsupported.map((s) => `"${s}"`).join(", ")} cannot be summed into A1-A3 totals; only ["A1-A3"] is supported (read Module D separately with metric: "module_d_kgco2e")`;
    }
  }
  if (options.allowPartial !== undefined && typeof options.allowPartial !== "boolean") {
    return `${where}: allowPartial must be true or false`;
  }
  if (options.allowPartial === true && options.kinds !== undefined) {
    return `${where}: allowPartial cannot be combined with kinds; filtered kinds require complete factor coverage`;
  }
  return null;
}

function toCarbonFactorSourceDef(plain: PlainCarbonFactorSource): CarbonFactorSourceDef {
  return {
    id: plain.id.trim(),
    name: plain.name.trim(),
    version: plain.version.trim(),
    ...(plain.illustrative === true ? { illustrative: true } : {}),
    ...(plain.note !== undefined ? { note: plain.note.trim() } : {}),
    factors: () => plain.factors,
  };
}

function toEmbodiedCarbonSource(def: CarbonFactorSourceDef): EmbodiedCarbonSource | null {
  const a1a3Factors: EmbodiedCarbonFactor[] = def
    .factors()
    .filter((f) => (f.module ?? "A1-A3") === "A1-A3")
    .map((f) => ({
      id: f.id,
      materialId: f.materialId,
      a1a3KgCo2e: f.kgCo2ePerUnit,
      declaredUnit: f.declaredUnit,
      source: f.source,
      version: f.sourceVersion,
    }));
  if (a1a3Factors.length === 0) return null;
  return {
    id: def.id,
    label: def.name,
    version: def.version,
    factors: a1a3Factors,
  };
}

function formatIntensity(
  fullModel: ModelState,
  totalKgCo2e: number,
  metric: "intensity_kgco2e_per_m2" | "intensity_kgco2e_per_sf",
  base: { readonly id: string; readonly read: string; readonly label: string },
  source: string,
): MetricValue {
  const dm = designMetrics(fullModel);
  if (dm.notMeasured.count > 0) {
    return {
      ...base,
      source,
      state: "not_available",
      reason: `Gross floor area is incomplete (${dm.notMeasured.count} floor(s) give no area); embodied carbon intensity cannot be computed.`,
    };
  }
  const areaM2 = dm.grossArea.total.value;
  if (!(areaM2 > 0)) {
    return {
      ...base,
      source,
      state: "not_available",
      reason: "Gross floor area is unavailable (no measured floor slabs in the model); embodied carbon intensity cannot be computed.",
    };
  }
  if (metric === "intensity_kgco2e_per_m2") {
    return {
      ...base,
      source: `${source}, over ${fixed(areaM2)} m2 gross floor area`,
      state: "computed",
      value: fixed(totalKgCo2e / areaM2),
      unit: "kgCO2e/m2",
    };
  }
  const areaFt2 = convert(areaM2, "m2", "ft2");
  return {
    ...base,
    source: `${source}, over ${fixed(areaFt2)} ft2 gross floor area`,
    state: "computed",
    value: fixed(totalKgCo2e / areaFt2),
    unit: "kgCO2e/ft2",
  };
}

function evaluateWithEmbodiedSource(
  fullModel: ModelState,
  embodiedSource: EmbodiedCarbonSource,
  metric: EmbodiedCarbonMetric,
  kinds: readonly string[] | undefined,
  base: { readonly id: string; readonly read: string; readonly label: string },
): MetricValue {
  const scopeText = kinds ? `kinds ${kinds.join(", ")}` : "all measured physical elements";
  const verText = embodiedSource.version ? ` v${embodiedSource.version}` : "";
  const baseSource = `embodied carbon A1-A3 (${scopeText}), source "${embodiedSource.label}"${verText}`;

  if (metric === "biogenic_kgco2e" || metric === "module_d_kgco2e") {
    return {
      ...base,
      source: baseSource,
      state: "not_available",
      reason: `${metric} requires a whole-model CarbonFactorSourceDef with per-material ${metric === "biogenic_kgco2e" ? "biogenicKgCo2ePerUnit" : "moduleDKgCo2ePerUnit"} values (and no kinds filter).`,
    };
  }

  if (kinds) {
    const unknown = kinds.filter((k) => !kindRowOf(k) && recordsOfKinds(fullModel.elements, [k]).length === 0);
    if (unknown.length > 0) {
      return {
        ...base,
        source: baseSource,
        state: "not_available",
        reason: `Unknown element kinds: ${unknown.map((k) => JSON.stringify(k)).join(", ")}. Check the names and enabled add-ons.`,
      };
    }
  }

  let org: ReturnType<typeof organizationOf> | null = null;
  const isDemolished = (raw: string | undefined): boolean =>
    typeof raw === "string" && raw !== "" && (org ??= organizationOf({ elements: fullModel.elements, connections: fullModel.connections })).phaseIndex.has(raw);

  const standing = kinds
    ? recordsOfKinds(fullModel.elements, kinds).filter((el) => isLiveElement(el) && !isDemolished(el.phaseDemolished))
    : elementValues(fullModel.elements).filter(
        (el) =>
          isLiveElement(el) &&
          String(el.kind) !== IFC_IMPORT_KIND &&
          !NON_PHYSICAL_KINDS.has(el.kind) &&
          !isDemolished(el.phaseDemolished) &&
          measureElement(fullModel.elements, el) !== null,
      );

  // What was there before the job is not made for it, so it adds no A1-A3 carbon (as `designMetricsCarbon` counts).
  const isExisting = existingPhaseReader(fullModel.elements);
  const candidates = standing.filter((el) => !isExisting(el.phaseCreated));
  const existingCount = standing.length - candidates.length;

  const selectedIds = candidates.map((el) => el.id).sort();
  if (selectedIds.length === 0) {
    return {
      ...base,
      source: baseSource,
      state: "not_available",
      reason: existingCount > 0 ? `${ALL_EXISTING}.` : kinds ? `The model has no live ${kinds.join(" or ")} elements to compute embodied carbon.` : "The model has no measured physical elements to compute embodied carbon.",
    };
  }

  const res = evaluateEmbodiedCarbonDelta({}, fullModel.elements, selectedIds, embodiedSource);
  if (!res.compared) {
    return {
      ...base,
      source: baseSource,
      state: "not_available",
      reason: res.reason,
    };
  }
  if (res.factoredCount === 0) {
    return {
      ...base,
      source: baseSource,
      state: "not_available",
      reason: `No ${kinds ? kinds.join("/") : "physical"} elements could be factored with "${embodiedSource.label}".`,
    };
  }
  if (res.coverage !== "complete") {
    return {
      ...base,
      source: baseSource,
      state: "not_available",
      reason: `Incomplete A1-A3 carbon coverage (${res.factoredCount} factored, ${res.unfactoredCount} unfactored).`,
    };
  }

  const source = `${baseSource} (${selectedIds.length} elements, complete coverage${existingTag(existingCount)})`;
  if (metric === "total_kgco2e") {
    return {
      ...base,
      source,
      state: "computed",
      value: fixed(res.toKgCo2e),
      unit: "kgCO2e",
    };
  }
  return formatIntensity(fullModel, res.toKgCo2e, metric, base, source);
}

/** `METRIC_READ_POINT` provider: reads EN 15978 A1-A3 embodied carbon total, intensity, or separate biogenic/Module D totals. */
export const EMBODIED_CARBON_METRIC_READ: MetricReadProviderDef = {
  id: EMBODIED_CARBON_METRIC_READ_ID,
  label: "Embodied carbon (EN 15978 A1-A3)",
  problem: validateOptions,
  evaluate(model, metricDef, base): MetricValue {
    const opts = (metricDef.options ?? {}) as EmbodiedCarbonMetricOptions;
    const metric: EmbodiedCarbonMetric = opts.metric ?? "total_kgco2e";
    const kinds = opts.kinds;
    const allowPartial = opts.allowPartial === true;
    const fullModel = asModelState(model);

    // Resolve factor source: explicit plain-data source, registered sourceId, or sole registered model source.
    let sourceDef: CarbonFactorSourceDef | undefined;
    let embodiedSource: EmbodiedCarbonSource | undefined;

    if (opts.source !== undefined) {
      if (isPlainCarbonSource(opts.source)) {
        sourceDef = toCarbonFactorSourceDef(opts.source);
      } else {
        embodiedSource = readEmbodiedCarbonSource(opts.source);
      }
    } else {
      const registered = carbonFactorSourcesFor(fullModel);
      if (opts.sourceId !== undefined) {
        sourceDef = registered.find((s) => s.id === opts.sourceId?.trim());
        if (!sourceDef) {
          return {
            ...base,
            source: `embodied carbon A1-A3 (${metric})`,
            state: "not_available",
            reason: `Carbon factor source "${opts.sourceId}" is not registered on this model.`,
          };
        }
      } else if (registered.length === 1) {
        sourceDef = registered[0];
      } else if (registered.length > 1) {
        return {
          ...base,
          source: `embodied carbon A1-A3 (${metric})`,
          state: "not_available",
          reason: `Multiple carbon factor sources are registered (${registered.map((s) => s.id).join(", ")}); specify options.sourceId or pass options.source.`,
        };
      } else {
        return {
          ...base,
          source: `embodied carbon A1-A3 (${metric})`,
          state: "not_available",
          reason: "No embodied carbon factor source was given in options.source and no carbon factor source is registered on this model.",
        };
      }
    }

    // Use `evaluateEmbodiedCarbonDelta` when an `EmbodiedCarbonSource` was supplied or `kinds` filtering was requested.
    if (embodiedSource !== undefined) {
      return evaluateWithEmbodiedSource(fullModel, embodiedSource, metric, kinds, base);
    }
    if (kinds !== undefined && sourceDef !== undefined) {
      const converted = toEmbodiedCarbonSource(sourceDef);
      if (!converted) {
        return {
          ...base,
          source: `embodied carbon A1-A3 (kinds ${kinds.join(", ")}), source "${sourceDef.name}" v${sourceDef.version}`,
          state: "not_available",
          reason: `Carbon factor source "${sourceDef.name}" has no A1-A3 factors.`,
        };
      }
      return evaluateWithEmbodiedSource(fullModel, converted, metric, kinds, base);
    }

    // Whole-model evaluation through `@permitzip/bim-kernel`'s incremental `designMetricsCarbon`.
    const res = designMetricsCarbon(fullModel, sourceDef);
    if (res.state === "not_bound") {
      return {
        ...base,
        source: `embodied carbon A1-A3 (${metric})`,
        state: "not_available",
        reason: res.message,
      };
    }

    const illustrativeTag = res.source.illustrative ? ", illustrative" : "";
    const baseSource = `embodied carbon A1-A3, source "${res.source.name}" v${res.source.version}${illustrativeTag}`;

    if (res.estimatedElementCount === 0 || res.coverage === "unestimated") {
      const detail =
        res.notEstimated.length > 0
          ? res.notEstimated
              .slice(0, 3)
              .map((u) => `${u.what}: ${u.reason}`)
              .join("; ")
          : res.existingElementCount > 0 ? ALL_EXISTING : "no measured physical elements in the model";
      return {
        ...base,
        source: baseSource,
        state: "not_available",
        reason: `No physical elements could be estimated (${detail}).`,
      };
    }

    if (res.coverage === "partial" && !allowPartial) {
      const topGaps = res.notEstimated
        .slice(0, 3)
        .map((u) => `${u.what} (${u.elementCount}): ${u.reason}`)
        .join("; ");
      const more = res.notEstimated.length > 3 ? ` (and ${res.notEstimated.length - 3} more)` : "";
      return {
        ...base,
        source: baseSource,
        state: "not_available",
        reason: `Incomplete A1-A3 carbon coverage (${res.estimatedElementCount} estimated, ${res.uncoveredElementCount} uncovered: ${topGaps}${more}). Supply missing factors or pass allowPartial: true to report the partial total explicitly.`,
      };
    }

    const coverageTag =
      res.coverage === "complete"
        ? `${res.estimatedElementCount} elements, complete coverage`
        : `${res.estimatedElementCount} estimated, ${res.uncoveredElementCount} uncovered, partial coverage`;
    const fullSource = `${baseSource} (${coverageTag}${existingTag(res.existingElementCount)})`;

    if (metric === "biogenic_kgco2e") {
      if (res.biogenicKgCo2e === null) {
        return {
          ...base,
          source: fullSource,
          state: "not_available",
          reason: `No estimated material factor in "${res.source.name}" supplied biogenicKgCo2ePerUnit values.`,
        };
      }
      return {
        ...base,
        source: `biogenic carbon (reported separately from A1-A3), source "${res.source.name}" v${res.source.version}${illustrativeTag} (${coverageTag})`,
        state: "computed",
        value: fixed(res.biogenicKgCo2e),
        unit: "kgCO2e",
      };
    }

    if (metric === "module_d_kgco2e") {
      if (res.moduleDKgCo2e === null) {
        return {
          ...base,
          source: fullSource,
          state: "not_available",
          reason: `No estimated material factor in "${res.source.name}" supplied moduleDKgCo2ePerUnit values.`,
        };
      }
      return {
        ...base,
        source: `Module D carbon (reported separately from A1-A3), source "${res.source.name}" v${res.source.version}${illustrativeTag} (${coverageTag})`,
        state: "computed",
        value: fixed(res.moduleDKgCo2e),
        unit: "kgCO2e",
      };
    }

    if (metric === "total_kgco2e") {
      return {
        ...base,
        source: fullSource,
        state: "computed",
        value: fixed(res.totalKgCo2e),
        unit: "kgCO2e",
      };
    }

    return formatIntensity(fullModel, res.totalKgCo2e, metric, base, fullSource);
  },
};
