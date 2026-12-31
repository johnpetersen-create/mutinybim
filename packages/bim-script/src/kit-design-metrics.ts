// SPDX-License-Identifier: Apache-2.0
import {
  builtinFormTemplate,
  carbonFactorSourceProblem,
  designMetrics,
  designMetricsCarbon,
  designMetricsChange,
  designMetricsCost,
  designMetricsEnergy,
  designMetricsOptionsProblem,
  designMetricsRatesProblem,
  priceTakeoff,
  type CarbonFactorSourceDef,
  type DesignMetrics,
  type DesignMetricsCarbon,
  type DesignMetricsChange,
  type DesignMetricsCost,
  type DesignMetricsEnergy,
  type DesignMetricsRates,
  type ReaderCostSources,
  type ReaderParty,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onCompleteWorking, onWorking } from "./working";

/**
 * Live design metrics (#2295) for scripts: the same read behind the editor's
 * metrics strip and the live sheet. Gross floor area by use and by level,
 * element counts by kind and, when the script binds one, a cost. Cost
 * assumptions are the script's own and are never written to the model.
 */

/** A cost basis a script binds for one read: its rates per area by use, or a price list the reader may read. */
export type DesignMetricsCostInput =
  | DesignMetricsRates
  | { readonly source: string; readonly reader: ReaderParty; readonly sources?: ReaderCostSources; readonly phaseId?: string };

export interface DesignMetricsReadOptions {
  /** Value key that holds a floor's use. Absent: `struct.occupancy`. */
  readonly occupancyKey?: string;
  /** Absent: the cost reads `not_bound`, in words. */
  readonly cost?: DesignMetricsCostInput;
  /** Reader-supplied A1–A3 embodied carbon factor source (never stored in the model). Absent: `not_bound`. */
  readonly carbon?: CarbonFactorSourceDef;
}

export type DesignMetricsRead = DesignMetrics & {
  readonly cost: DesignMetricsCost;
  readonly carbon: DesignMetricsCarbon;
  readonly energy: DesignMetricsEnergy;
};

const READ_KEYS = ["occupancyKey", "cost", "carbon"];
const SOURCE_KEYS = ["source", "reader", "sources", "phaseId"];

/** `documents.designMetrics`: reads the whole model (refuses a partial or one-area slice). */
export function designMetricsRead(ctx: ScriptContext, options: DesignMetricsReadOptions = {}): DesignMetricsRead {
  const helper = "documents.designMetrics";
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new ScriptRunError(`${helper}: give the options as an object ({ occupancyKey, cost, carbon }).`);
  const unknown = Object.keys(options).filter((k) => !READ_KEYS.includes(k));
  if (unknown.length) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use occupancyKey, cost or carbon.`);
  const problem = designMetricsOptionsProblem(options.occupancyKey === undefined ? {} : { occupancyKey: options.occupancyKey });
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  const cost = options.cost;
  if (cost !== undefined) {
    if (cost === null || typeof cost !== "object" || Array.isArray(cost)) throw new ScriptRunError(`${helper}: cost is your rates ({ currency, uses }) or a price list ({ source, reader }).`);
    if ("source" in cost) {
      const extra = Object.keys(cost).filter((k) => !SOURCE_KEYS.includes(k));
      if (extra.length) throw new ScriptRunError(`${helper}: cost.${extra[0]} isn't read with a price list; give source, reader, sources or phaseId.`);
      if (typeof cost.source !== "string" || cost.source.trim() === "" || typeof cost.reader !== "string" || cost.reader.trim() === "") {
        throw new ScriptRunError(`${helper}: a price list cost needs its source id and the reader's party ({ source, reader }).`);
      }
    } else {
      const bad = designMetricsRatesProblem(cost);
      if (bad) throw new ScriptRunError(`${helper}: ${bad}.`);
    }
  }
  const carbon = options.carbon;
  if (carbon !== undefined) {
    const badCarbon = carbonFactorSourceProblem(carbon);
    if (badCarbon) throw new ScriptRunError(`${helper}: ${badCarbon}.`);
  }
  return onCompleteWorking(
    ctx,
    helper,
    (model) => {
      const metrics = designMetrics(model, options.occupancyKey === undefined ? {} : { occupancyKey: options.occupancyKey });
      let priced: DesignMetricsCost;
      let carbonEstimate: DesignMetricsCarbon;
      try {
        priced =
          cost === undefined
            ? designMetricsCost(metrics, undefined)
            : "source" in cost
              ? designMetricsCost(metrics, { priced: priceTakeoff(model, cost.source, cost.reader, { ...(cost.sources ? { sources: cost.sources } : {}), ...(cost.phaseId ? { phaseId: cost.phaseId } : {}) }) })
              : designMetricsCost(metrics, { rates: cost });
        carbonEstimate = designMetricsCarbon(model, carbon);
      } catch (err) {
        throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const energy = designMetricsEnergy(model);
      return { ...metrics, cost: priced, carbon: carbonEstimate, energy };
    },
    `${helper} counts every floor and element in the model: set reads: { all: true } and run the script again.`,
  );
}

/** `documents.designMetricsChange`: what changed between two reads, like for like; anything else is withheld with the reason. Needs no model. */
export function designMetricsChangeOf(before: DesignMetricsRead | DesignMetrics, after: DesignMetricsRead | DesignMetrics): DesignMetricsChange {
  const ok = (m: unknown): m is DesignMetrics => m !== null && typeof m === "object" && "basis" in m && "grossArea" in m && "counts" in m;
  if (!ok(before) || !ok(after)) throw new ScriptRunError("documents.designMetricsChange(before, after) compares two reads of documents.designMetrics.");
  return designMetricsChange(before, after);
}

/** `documents.designMetricsSchedule`: a live schedule view of the metrics (no cost: that stays in the session). Returns its view id. */
export function designMetricsSchedule(ctx: ScriptContext, input: { readonly name?: string; readonly id?: string } = {}): string {
  const helper = "documents.designMetricsSchedule";
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new ScriptRunError(`${helper}: give the options as an object ({ name, id }).`);
  const unknown = Object.keys(input).filter((k) => k !== "name" && k !== "id");
  if (unknown.length) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use name or id.`);
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim() === "")) throw new ScriptRunError(`${helper}: name must be words.`);
  const kind = "architecture.design_metrics";
  let template;
  try {
    template = onWorking(ctx, helper, () => builtinFormTemplate(kind));
  } catch (err) {
    throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const viewId = input.id ?? ctx.id("design-metrics");
  ctx.edit({ type: "create_view", viewId, name: input.name?.trim() ?? "Design metrics", viewType: "schedule", props: { formSchedule: { kind, template, textSizeMm: 1.8 } } });
  return viewId;
}

export type {
  CarbonDeclaredUnit, CarbonFactor, CarbonFactorSourceDef, CarbonModule, DesignMetrics, DesignMetricsCarbon, DesignMetricsCarbonMaterialLine, DesignMetricsCarbonUncovered, DesignMetricsChange, DesignMetricsCost, DesignMetricsCostUseLine, DesignMetricsEnergy, DesignMetricsEnergyValue, DesignMetricsExisting, DesignMetricsLevelLine, DesignMetricsListed, DesignMetricsRates, DesignMetricsUnpriced, DesignMetricsUseLine,
} from "@permitzip/bim-kernel";
