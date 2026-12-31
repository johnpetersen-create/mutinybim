// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import {
  BASELINE_OPTION_ID,
  DESIGN_OPTION_SHEET_ID,
  DESIGN_OPTION_SHEET_KEYS,
  MAX_DESIGN_OPTIONS,
  compareDesignOptionModels,
  compareDesignOptions,
  overlayDigest,
  readDesignOptionCarbonInput,
  readDesignOptionMaintenanceInput,
  readDesignOptionMetrics,
  readDesignOptions,
  type CompareScenariosOptions,
  type DesignOptionCarbonInput,
  type DesignOptionComparison,
  type DesignOptionMaintenanceInput,
  type DesignOptionMetric,
  type DesignOptionModelAlternative,
} from "@permitzip/bim-pack-thermal";
import { applyScenarioOverlay, type CostSourceDef, type ReaderParty, type ScenarioOverlay } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onCompleteWorking, workingSlice } from "./working";

export type {
  DesignOptionCarbon,
  DesignOptionCarbonCoverage,
  DesignOptionCarbonCoverageStatus,
  DesignOptionCarbonFactor,
  DesignOptionCarbonInput,
  DesignOptionCarbonLine,
  DesignOptionCarbonSource,
  DesignOptionComparison,
  DesignOptionCopyBasis,
  DesignOptionCost,
  DesignOptionEnergy,
  DesignOptionMaintenance,
  DesignOptionMaintenanceCost,
  DesignOptionMaintenanceCoverage,
  DesignOptionMaintenanceCoverageStatus,
  DesignOptionMaintenanceInput,
  DesignOptionMaintenanceMode,
  DesignOptionMaintenanceRate,
  DesignOptionMetric,
  DesignOptionNotCompared,
  DesignOptionRow,
  DesignOptionSourceKind,
  DesignOptionSourceProvenance,
} from "@permitzip/bim-pack-thermal";

/** Reference to one `option` lineage copy in `checks.compareOptions`, with an optional display label. */
export interface CompareOptionCopyRef {
  /** Lineage id or exact copy name declared in `reads.optionCopies`. */
  readonly id: string;
  /** Optional display label for the comparison table (defaults to the copy's lineage name). */
  readonly label?: string;
}

/** What `checks.compareOptions` compares: the baseline and one to four options (overlays, `option` copies, or both), on the metrics named. */
export interface CompareOptionsSpec {
  /** One to four `ScenarioOverlay` options, each with its own `scenario.id` (not "baseline"). Optional when `optionCopies` is given. */
  readonly options?: readonly ScenarioOverlay[];
  /**
   * Compare design options stored as `option` lineage copies (`role: "option"` in `lineages/roles.ts`).
   * Declare `reads.optionCopies` (`true` for auto-discovery or 1–4 copy ids/names), then pass `true` or an array
   * of copy ids/names or `{ id, label? }`. Combined `options` + `optionCopies` count must be 1 to 4.
   */
  readonly optionCopies?: true | readonly (string | CompareOptionCopyRef)[];
  /** Default `["energy", "quantities", "cost"]`, plus `"carbon"` when `carbon` is given and `"maintenance"` when `maintenance` is given. */
  readonly metrics?: readonly DesignOptionMetric[];
  /** Your own price book, read in memory only. Without it, cost is "not compared". */
  readonly cost?: { readonly source: CostSourceDef; readonly reader?: ReaderParty };
  /** Passed to `thermal.compareScenarios` as is (tariffs, supplied EnergyPlus reports). */
  readonly energy?: CompareScenariosOptions;
  /** Your own embodied carbon factor source, read in memory only. Without it, carbon is "not compared". */
  readonly carbon?: DesignOptionCarbonInput;
  /** Optional handover asset filter and/or your own maintenance rates (read in memory only, never stored). */
  readonly maintenance?: DesignOptionMaintenanceInput;
}
const COMPARE_OPTIONS = knownOptionKeys<CompareOptionsSpec>({ options: true, optionCopies: true, metrics: true, cost: true, energy: true, carbon: true, maintenance: true });
const COST_OPTIONS = knownOptionKeys<NonNullable<CompareOptionsSpec["cost"]>>({ source: true, reader: true });
const OPTION_COPY_REF_OPTIONS = knownOptionKeys<CompareOptionCopyRef>({ id: true, label: true });

/** Where and how `documents.placeOptionComparison` puts the live block. */
export interface PlaceOptionComparisonSpec {
  /** One to four `ScenarioOverlay` options, stored on the block as JSON (each at most 400 characters). */
  readonly options: readonly ScenarioOverlay[];
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly title?: string;
  readonly id?: string;
}
const PLACE_OPTIONS = knownOptionKeys<PlaceOptionComparisonSpec>({ options: true, at: true, title: true, id: true });
/** The longest text a block option holds. */
const BLOCK_OPTION_MAX = 400;

function words(helper: string, err: unknown): ScriptBuildError {
  return new ScriptBuildError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
}

function checkSpec(helper: string, spec: unknown): void {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper}(ctx, spec) takes your script's ctx, then { options, … }.`);
}

function parseOptionCopyRefs(helper: string, raw: unknown): true | readonly CompareOptionCopyRef[] {
  if (raw === true) return true;
  if (!Array.isArray(raw)) {
    throw new ScriptBuildError(`${helper}: optionCopies must be true or a list of 1 to ${MAX_DESIGN_OPTIONS} option copy ids/names (or { id, label? }).`);
  }
  if (raw.length === 0) {
    throw new ScriptBuildError(`${helper}: optionCopies is empty: pass true or at least one option copy id/name.`);
  }
  if (raw.length > MAX_DESIGN_OPTIONS) {
    throw new ScriptBuildError(`${helper}: optionCopies has ${raw.length} entries; at most ${MAX_DESIGN_OPTIONS} are compared at once.`);
  }
  const seen = new Set<string>();
  return raw.map((entry: unknown, i): CompareOptionCopyRef => {
    const at = `${helper} optionCopies[${i}]`;
    if (typeof entry === "string") {
      const id = entry.trim();
      if (id.length === 0) throw new ScriptBuildError(`${at}: id must be a non-empty option copy id or name.`);
      if (seen.has(id)) throw new ScriptBuildError(`${at} repeats "${id}". Each option copy can only be listed once.`);
      seen.add(id);
      return { id };
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ScriptBuildError(`${at} must be a copy id/name string or { id, label? }.`);
    }
    assertKnownOptions(entry, OPTION_COPY_REF_OPTIONS, at);
    const idRaw = (entry as { readonly id?: unknown }).id;
    if (typeof idRaw !== "string" || idRaw.trim().length === 0) {
      throw new ScriptBuildError(`${at}.id must be a non-empty option copy id or name.`);
    }
    const id = idRaw.trim();
    if (seen.has(id)) throw new ScriptBuildError(`${at} repeats "${id}". Each option copy can only be listed once.`);
    seen.add(id);
    const labelRaw = (entry as { readonly label?: unknown }).label;
    if (labelRaw !== undefined && (typeof labelRaw !== "string" || labelRaw.trim().length === 0)) {
      throw new ScriptBuildError(`${at}.label must be a non-empty string when provided.`);
    }
    return labelRaw !== undefined ? { id, label: labelRaw.trim() } : { id };
  });
}

/**
 * The baseline and each option side by side on energy, quantities, first cost, embodied carbon and maintenance,
 * read from one model revision. Compares `ScenarioOverlay` options, design options stored as `option` lineage copies
 * (`role: "option"` via `reads.optionCopies`), or both on the exact same base revision.
 * Each column is an existing read; nothing is written.
 */
export function compareOptions(ctx: ScriptContext, spec: CompareOptionsSpec): DesignOptionComparison {
  const helper = "checks.compareOptions";
  checkSpec(helper, spec);
  assertKnownOptions(spec, COMPARE_OPTIONS, helper);
  if (spec.options === undefined && spec.optionCopies === undefined) {
    throw new ScriptBuildError(`${helper}: options is required: one to four ScenarioOverlay options. Or pass optionCopies with reads.optionCopies.`);
  }
  let overlays: ScenarioOverlay[] = [];
  try {
    if (spec.options !== undefined) {
      if (spec.optionCopies === undefined) {
        overlays = readDesignOptions(spec.options);
      } else {
        if (!Array.isArray(spec.options)) throw new Error("options must be a list of ScenarioOverlay options.");
        if (spec.options.length > 0) overlays = readDesignOptions(spec.options);
      }
    }
    readDesignOptionMetrics(spec.metrics);
    readDesignOptionCarbonInput(spec.carbon);
    readDesignOptionMaintenanceInput(spec.maintenance);
  } catch (err) {
    throw words(helper, err);
  }
  const copyRequest = spec.optionCopies !== undefined ? parseOptionCopyRefs(helper, spec.optionCopies) : undefined;
  if (spec.cost !== undefined) {
    const c: unknown = spec.cost;
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new ScriptBuildError(`${helper}: cost is { source, reader? } with your own CostSourceDef.`);
    assertKnownOptions(spec.cost, COST_OPTIONS, `${helper} cost`);
    const source: unknown = spec.cost.source;
    if (!source || typeof source !== "object" || typeof Reflect.get(source, "id") !== "string" || typeof Reflect.get(source, "rates") !== "function") {
      throw new ScriptBuildError(`${helper}: cost.source must be a CostSourceDef (an id, a party and a rates() function).`);
    }
    if (spec.cost.reader !== undefined && (typeof spec.cost.reader !== "string" || spec.cost.reader.trim() === "")) throw new ScriptBuildError(`${helper}: cost.reader is a party id; leave it out to read as the book's own party.`);
  }
  if (spec.energy !== undefined && (!spec.energy || typeof spec.energy !== "object" || Array.isArray(spec.energy))) throw new ScriptBuildError(`${helper}: energy is an options object for thermal.compareScenarios.`);

  if (copyRequest === undefined) {
    return onCompleteWorking(ctx, helper, (model) =>
      compareDesignOptions(model, {
        options: overlays,
        ...(spec.metrics !== undefined ? { metrics: spec.metrics } : {}),
        ...(spec.cost !== undefined ? { cost: spec.cost } : {}),
        ...(spec.energy !== undefined ? { energy: spec.energy } : {}),
        ...(spec.carbon !== undefined ? { carbon: spec.carbon } : {}),
        ...(spec.maintenance !== undefined ? { maintenance: spec.maintenance } : {}),
      }),
    `${helper} compares the whole model: energy, quantities, cost, embodied carbon and maintenance read every space, window, layer and unit. Set reads: { all: true } and run the script again.`);
  }

  return onCompleteWorking(ctx, helper, (model, touchedIds) => {
    if (touchedIds.length > 0) {
      throw new ScriptBuildError(`${helper}: optionCopies must be compared against the unedited base model revision so every option shares one basis. Call ${helper} before staging edits.`);
    }
    const slice = workingSlice(ctx, helper);
    const declaredReads = slice?.reads.optionCopies;
    if (!declaredReads) {
      throw new ScriptBuildError(`${helper}: declare reads.optionCopies (true or an array of option copy ids/names) alongside reads.all: true so the host reads authorized option copies.`);
    }
    const loaded = slice.optionCopies;
    if (!loaded) {
      throw new ScriptBuildError(`${helper}: this host did not supply option copies for reads.optionCopies.`);
    }
    if (!loaded.available) {
      throw new ScriptBuildError(`${helper}: option copies could not be read: ${loaded.reason}`);
    }
    if (loaded.parentModelId !== model.modelId || loaded.baseRevision !== Number(model.revision)) {
      throw new ScriptBuildError(
        `${helper}: option copies were read for ${loaded.parentModelId} r${loaded.baseRevision}, which does not match this model (${model.modelId} r${Number(model.revision)}).`,
      );
    }

    const extraWarnings: string[] = [];
    const selectedCopies: { readonly copy: (typeof loaded.copies)[number]; readonly label: string }[] = [];

    if (copyRequest === true) {
      if (Array.isArray(declaredReads) && loaded.refused.length > 0) {
        throw new ScriptBuildError(`${helper}: ${loaded.refused.map((r) => r.message).join(" ")}`);
      }
      for (const copy of loaded.copies) {
        if (copy.lineageRole !== "option") {
          throw new ScriptBuildError(`${helper}: copy "${copy.label}" (${copy.lineageId}) does not have lineage role "option".`);
        }
        selectedCopies.push({ copy, label: copy.label });
      }
      if (declaredReads === true && loaded.refused.length > 0) {
        for (const r of loaded.refused) extraWarnings.push(r.message);
      }
      if (selectedCopies.length === 0) {
        const detail = loaded.refused.length > 0 ? ` ${loaded.refused.map((r) => r.message).join(" ")}` : "";
        throw new ScriptBuildError(
          `${helper}: no comparable option copies (role "option") were found on "${loaded.parentLineageId}" at revision ${loaded.baseRevision}.${detail}`,
        );
      }
    } else {
      const seenLineageIds = new Set<string>();
      for (const ref of copyRequest) {
        const refusedMatch = loaded.refused.find(
          (r) => r.requested === ref.id || r.lineageId === ref.id || r.name === ref.id,
        );
        if (refusedMatch) {
          throw new ScriptBuildError(`${helper}: ${refusedMatch.message}`);
        }
        const byId = loaded.copies.filter((c) => c.lineageId === ref.id);
        const matches = byId.length > 0 ? byId : loaded.copies.filter((c) => c.label === ref.id);
        if (matches.length === 0) {
          throw new ScriptBuildError(`${helper}: option copy "${ref.id}" was not loaded by reads.optionCopies or could not be read.`);
        }
        if (matches.length > 1) {
          throw new ScriptBuildError(
            `${helper}: option copy name "${ref.id}" matches multiple copies (${matches.map((m) => m.lineageId).join(", ")}). Name the copy by its lineage id instead.`,
          );
        }
        const copy = matches[0];
        if (!copy) {
          throw new ScriptBuildError(`${helper}: option copy "${ref.id}" was not loaded by reads.optionCopies or could not be read.`);
        }
        if (copy.lineageRole !== "option") {
          throw new ScriptBuildError(`${helper}: copy "${copy.label}" (${copy.lineageId}) does not have lineage role "option".`);
        }
        if (seenLineageIds.has(copy.lineageId)) {
          throw new ScriptBuildError(`${helper}: option copy "${copy.label}" (${copy.lineageId}) is listed more than once.`);
        }
        seenLineageIds.add(copy.lineageId);
        selectedCopies.push({ copy, label: ref.label ?? copy.label });
      }
    }

    const totalCount = overlays.length + selectedCopies.length;
    if (totalCount === 0) {
      throw new ScriptBuildError(`${helper}: give at least one ScenarioOverlay option or option copy.`);
    }
    if (totalCount > MAX_DESIGN_OPTIONS) {
      throw new ScriptBuildError(
        `${helper}: ${totalCount} options supplied (${overlays.length} overlay(s) + ${selectedCopies.length} option copy/copies); at most ${MAX_DESIGN_OPTIONS} are compared at once.`,
      );
    }

    const seenRowIds = new Set<string>();
    const alternatives: DesignOptionModelAlternative[] = [];

    for (const overlay of overlays) {
      const applied = applyScenarioOverlay(model, overlay);
      seenRowIds.add(applied.scenario.id);
      alternatives.push({
        id: applied.scenario.id,
        label: applied.scenario.label,
        model: applied.after,
        changedIds: applied.changedIds,
        skippedIds: applied.skippedIds,
        digest: overlayDigest(overlay),
        sourceKind: "overlay",
        allowElementAddRemove: false,
        provenance: {
          sourceKind: "overlay",
          modelId: model.modelId,
          baseRevision: Number(model.revision),
          label: applied.scenario.label,
        },
      });
    }

    for (const { copy, label } of selectedCopies) {
      if (copy.lineageId === BASELINE_OPTION_ID) {
        throw new ScriptBuildError(`${helper}: option copy uses reserved id "${BASELINE_OPTION_ID}".`);
      }
      if (seenRowIds.has(copy.lineageId)) {
        throw new ScriptBuildError(`${helper}: option id "${copy.lineageId}" is shared by both an overlay and an option copy. Pick distinct overlay ids.`);
      }
      seenRowIds.add(copy.lineageId);
      alternatives.push({
        id: copy.lineageId,
        label,
        model: copy.model,
        changedIds: copy.changedIds,
        sourceKind: "option_copy",
        allowElementAddRemove: true,
        provenance: {
          sourceKind: "option_copy",
          modelId: copy.modelId,
          lineageId: copy.lineageId,
          lineageRole: "option",
          parentModelId: copy.parentModelId,
          parentLineageId: copy.parentLineageId,
          baseRevision: copy.baseRevision,
          headRevision: copy.headRevision,
          label,
        },
      });
    }

    const comparison = compareDesignOptionModels(model, alternatives, {
      ...(spec.metrics !== undefined ? { metrics: spec.metrics } : {}),
      ...(spec.cost !== undefined ? { cost: spec.cost } : {}),
      ...(spec.energy !== undefined ? { energy: spec.energy } : {}),
      ...(spec.carbon !== undefined ? { carbon: spec.carbon } : {}),
      ...(spec.maintenance !== undefined ? { maintenance: spec.maintenance } : {}),
    });

    if (extraWarnings.length === 0) return comparison;
    return { ...comparison, warnings: [...comparison.warnings, ...extraWarnings] };
  }, `${helper} compares the whole model: energy, quantities, cost, embodied carbon and maintenance read every space, window, layer and unit. Set reads: { all: true, optionCopies: ... } and run the script again.`);
}

/** The block options `documents.placeOptionComparison` stores: `option1` … `option4`, each a stored overlay as JSON. */
export function optionComparisonBlockOptions(helper: string, options: unknown): Record<string, string> {
  let overlays: ScenarioOverlay[];
  try {
    overlays = readDesignOptions(options);
  } catch (err) {
    throw words(helper, err);
  }
  const out: Record<string, string> = {};
  overlays.forEach((o, i) => {
    const { kept, ...own } = o;
    const json = JSON.stringify({ ...(kept ?? {}), ...own });
    if (json.length > BLOCK_OPTION_MAX) {
      throw new ScriptBuildError(`${helper}: option "${o.scenario.id}" is ${json.length} characters as JSON; a block option holds ${BLOCK_OPTION_MAX}. Use selectors (where: { classId }) instead of one override per element.`);
    }
    out[DESIGN_OPTION_SHEET_KEYS[i] ?? `option${i + 1}`] = json;
  });
  return out;
}

export function placeOptionComparisonSpec(helper: string, spec: PlaceOptionComparisonSpec): { readonly options: Record<string, string>; readonly spec: PlaceOptionComparisonSpec } {
  checkSpec(helper, spec);
  assertKnownOptions(spec, PLACE_OPTIONS, helper);
  const at: unknown = spec.at;
  if (!at || typeof at !== "object") throw new ScriptBuildError(`${helper}: at is { x, y } on the sheet, as units.mm(…).`);
  return { options: optionComparisonBlockOptions(helper, spec.options), spec };
}

export { DESIGN_OPTION_SHEET_ID };
