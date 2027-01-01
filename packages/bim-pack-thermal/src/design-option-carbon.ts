// SPDX-License-Identifier: Apache-2.0
import {
  affectedTakeoffIds,
  elementValues,
  layerTakeoff,
  lengthText,
  materialIn,
  phaseWorkScope,
  takeoffElementLines,
  takeoffTotals,
  unitSystemOf,
  type AppliedScenario,
  type ClassificationAssignment,
  type ModelState,
  type TakeoffTotal,
} from "@permitzip/bim-kernel";
import { convert, unitCandidates, type UnitCode } from "@permitzip/bim-units";

/**
 * Embodied carbon column for `compareDesignOptions` (#2262).
 *
 * Carbon factors are caller-supplied, read in memory only, and never stored in
 * the model. Each factor carries required source attribution (`source`, plus
 * optional `id`, `version`, `module`). Factors can target:
 * - layered body materials (`materialId`, reading kernel `layerTakeoff` areas,
 *   solid volumes, and `MaterialDef.densityKgPerM3` for mass-declared factors),
 * - or QTO takeoff lines (`typeId`, `classId`, and/or `classification` with a
 *   `qto.*` `measure`, reading kernel `takeoffTotals`).
 *
 * Only what the job builds is counted, as in the cost column beside it
 * (`phaseWorkScope`): what is in the Existing phase, or an earlier one, was not
 * made for the job, so it adds nothing whether it stays or is demolished.
 *
 * Nothing is guessed: missing density, framed/cavity layers for volume/mass
 * factors, layer thickness mismatches, unreadable layer sets, unit mismatches,
 * or options that move elements onto unfactored types/materials are reported
 * as `"not compared"` (or unfactored) with the exact reason, never as 0 kgCO2e.
 */

const BASELINE_ID = "baseline";
const DEFAULT_MODULE = "A1-A3";
export const CARBON_NOT_GIVEN = "No embodied carbon factor source was given. Pass carbon: { source } with your own factor set.";

export interface DesignOptionCarbonFactor {
  /** Optional stable identifier in the caller's dataset (e.g. EPD number or factor code). */
  readonly id?: string;
  /** Target layered materials by `materialId` (walls, slabs, roofs via `layerTakeoff`). Mutually exclusive with takeoff selectors (`typeId`, `classId`, `classification`, `measure`). */
  readonly materialId?: string;
  /** Target QTO takeoff lines by element/part type id. Requires `measure`. */
  readonly typeId?: string;
  /** Target QTO takeoff lines by class id. Requires `measure`. */
  readonly classId?: string;
  /** Target QTO takeoff lines by classification code. Requires `measure`. */
  readonly classification?: ClassificationAssignment;
  /** For takeoff targets: the `qto.*` measure key (`"qto.count"`, `"qto.area_net"`, `"qto.volume"`, `"qto.length"`, `"qto.mass"`). */
  readonly measure?: string;
  /** Embodied carbon factor in kgCO2e per one `per` unit (finite, >= 0). */
  readonly kgCo2ePerUnit: number;
  /** Declared unit of one unit of the factor (`"ea"`, `"m2"`, `"ft2"`, `"m3"`, `"ft3"`, `"kg"`, `"t"`, `"lb"`, `"m"`, `"ft"`). */
  readonly per: string;
  /** Required source attribution for this factor (e.g. `"ICE v3.0"`, `"Manufacturer EPD"`, `"Illustrative synthetic"`). */
  readonly source: string;
  /** Optional dataset / EPD version or publication date. */
  readonly version?: string;
  /** Optional lifecycle module scope label (e.g. `"A1-A3"`). Defaults to the source's module or `"A1-A3"`. */
  readonly module?: string;
  /** Optional human description. */
  readonly description?: string;
}

export interface DesignOptionCarbonSource {
  readonly id: string;
  readonly label?: string;
  readonly effectiveDate?: string;
  /** Default lifecycle module scope for factors that don't specify one (default `"A1-A3"`). */
  readonly module?: string;
  readonly factors: readonly DesignOptionCarbonFactor[] | (() => readonly DesignOptionCarbonFactor[]);
}

export interface DesignOptionCarbonInput {
  /** The caller's own carbon factor source. Read in memory only; never stored in the model. */
  readonly source: DesignOptionCarbonSource;
}

export type DesignOptionCarbonCoverageStatus = "complete" | "partial" | "unfactored";

export interface DesignOptionCarbonCoverage {
  readonly status: DesignOptionCarbonCoverageStatus;
  readonly factoredCount: number;
  readonly unfactoredCount: number;
}

export interface DesignOptionCarbonLine {
  readonly basis: "layer" | "takeoff";
  readonly label: string;
  readonly target: string;
  readonly quantity: number;
  readonly per: string;
  readonly kgCo2ePerUnit: number;
  readonly kgCo2e: number;
  readonly elementCount: number;
  readonly factorSource: string;
  readonly factorId?: string;
  readonly factorVersion?: string;
  readonly module: string;
}

export interface DesignOptionCarbon {
  readonly sourceId: string;
  readonly module: string;
  /** Total embodied carbon across factored lines, kgCO2e. */
  readonly totalKgCo2e: number;
  /** Total embodied carbon in metric tonnes (tCO2e = totalKgCo2e / 1000). */
  readonly totalTCo2e: number;
  /** This row's total less the baseline's, kgCO2e (0 for baseline). */
  readonly deltaKgCo2e: number;
  /** This row's total less the baseline's, tCO2e (0 for baseline). */
  readonly deltaTCo2e: number;
  readonly coverage: DesignOptionCarbonCoverage;
  /** Count of unmatched / unfactored lines (mirrors `coverage.unfactoredCount`). */
  readonly missingCount: number;
  /** Unmatched / unfactored lines in words, sorted. */
  readonly unfactored: readonly string[];
  /** Elements the source has a factor for that were there before the job: they add no carbon, and are in no other figure here. Absent when there are none. */
  readonly existingElementCount?: number;
  /** Factored breakdown lines, sorted deterministically. */
  readonly lines: readonly DesignOptionCarbonLine[];
}

const CARBON_INPUT_KEYS = new Set(["source"]);
const CARBON_SOURCE_KEYS = new Set(["id", "label", "effectiveDate", "module", "factors"]);
const CARBON_FACTOR_KEYS = new Set([
  "id",
  "materialId",
  "typeId",
  "classId",
  "classification",
  "measure",
  "kgCo2ePerUnit",
  "per",
  "source",
  "version",
  "module",
  "description",
]);
const CLASSIFICATION_KEYS = new Set(["system", "code"]);

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const round3 = (v: number): number => Math.round(v * 1000) / 1000 || 0;

function fail(message: string): never {
  throw new Error(message);
}

function checkKeys(obj: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>, where: string): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    fail(`${where} has ${unknown.map((k) => `"${k}"`).join(", ")}, which it doesn't take. Use ${[...allowed].join(", ")}.`);
  }
}

function readFactor(raw: unknown, where: string): DesignOptionCarbonFactor {
  if (!isRecord(raw)) fail(`${where} must be an object with kgCo2ePerUnit, per, source and a target (materialId, or typeId/classId/classification + measure).`);
  checkKeys(raw, CARBON_FACTOR_KEYS, where);
  if (!nonEmpty(raw.source)) fail(`${where}.source is required: name the EPD, dataset or synthetic source for this carbon factor.`);
  if (typeof raw.kgCo2ePerUnit !== "number" || !Number.isFinite(raw.kgCo2ePerUnit) || raw.kgCo2ePerUnit < 0) {
    fail(`${where}.kgCo2ePerUnit must be a finite number of zero or more.`);
  }
  if (!nonEmpty(raw.per)) fail(`${where}.per must be a unit code such as "ea", "m2", "m3" or "kg".`);
  for (const k of ["id", "version", "module", "description"] as const) {
    if (raw[k] !== undefined && !nonEmpty(raw[k])) fail(`${where}.${k} must be non-empty text when given.`);
  }
  let classification: ClassificationAssignment | undefined;
  let materialId: string | undefined;
  let typeId: string | undefined;
  let classId: string | undefined;
  let measure: string | undefined;
  const hasMaterial = raw.materialId !== undefined;
  const hasTakeoffSelector = raw.typeId !== undefined || raw.classId !== undefined || raw.classification !== undefined;
  if (hasMaterial) {
    if (!nonEmpty(raw.materialId)) fail(`${where}.materialId must be a non-empty material id.`);
    if (hasTakeoffSelector || raw.measure !== undefined) {
      fail(`${where} cannot combine materialId with typeId, classId, classification or measure.`);
    }
    materialId = raw.materialId;
  } else {
    if (!hasTakeoffSelector) fail(`${where} must target either materialId or at least one of typeId, classId or classification.`);
    if (raw.typeId !== undefined) {
      if (!nonEmpty(raw.typeId)) fail(`${where}.typeId must be a non-empty type id.`);
      typeId = raw.typeId;
    }
    if (raw.classId !== undefined) {
      if (!nonEmpty(raw.classId)) fail(`${where}.classId must be a non-empty class id.`);
      classId = raw.classId;
    }
    if (raw.classification !== undefined) {
      if (!isRecord(raw.classification)) fail(`${where}.classification must be { system, code }.`);
      checkKeys(raw.classification, CLASSIFICATION_KEYS, `${where}.classification`);
      if (!nonEmpty(raw.classification.system) || !nonEmpty(raw.classification.code)) {
        fail(`${where}.classification needs non-empty system and code.`);
      }
      classification = { system: raw.classification.system, code: raw.classification.code };
    }
    if (!nonEmpty(raw.measure)) fail(`${where}.measure is required for takeoff factors (e.g. "qto.count", "qto.area_net", "qto.volume", "qto.mass").`);
    measure = raw.measure;
  }
  return {
    ...(nonEmpty(raw.id) ? { id: raw.id } : {}),
    ...(materialId !== undefined ? { materialId } : {}),
    ...(typeId !== undefined ? { typeId } : {}),
    ...(classId !== undefined ? { classId } : {}),
    ...(classification !== undefined ? { classification } : {}),
    ...(measure !== undefined ? { measure } : {}),
    kgCo2ePerUnit: raw.kgCo2ePerUnit,
    per: raw.per,
    source: raw.source,
    ...(nonEmpty(raw.version) ? { version: raw.version } : {}),
    ...(nonEmpty(raw.module) ? { module: raw.module } : {}),
    ...(nonEmpty(raw.description) ? { description: raw.description } : {}),
  };
}

/** Validate caller-supplied `carbon` input before reading the model. Returns undefined when omitted. */
export function readDesignOptionCarbonInput(raw: unknown): DesignOptionCarbonInput | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) fail("carbon must be { source } with your own carbon factor source.");
  checkKeys(raw, CARBON_INPUT_KEYS, "carbon");
  const src = raw.source;
  if (!isRecord(src)) fail("carbon.source must be an object with id and factors (list or function).");
  checkKeys(src, CARBON_SOURCE_KEYS, "carbon.source");
  if (!nonEmpty(src.id)) fail("carbon.source.id must be a non-empty identifier.");
  for (const k of ["label", "effectiveDate", "module"] as const) {
    if (src[k] !== undefined && !nonEmpty(src[k])) fail(`carbon.source.${k} must be non-empty text when given.`);
  }
  const factorsRaw = src.factors;
  let factors: readonly DesignOptionCarbonFactor[] | (() => readonly DesignOptionCarbonFactor[]);
  if (typeof factorsRaw === "function") {
    const fn = factorsRaw as () => unknown;
    factors = () => {
      const list = fn();
      if (!Array.isArray(list)) fail("carbon.source.factors() must return a list of factors.");
      return list.map((f, i) => readFactor(f, `carbon.source.factors[${i}]`));
    };
  } else if (Array.isArray(factorsRaw)) {
    factors = factorsRaw.map((f, i) => readFactor(f, `carbon.source.factors[${i}]`));
  } else {
    fail("carbon.source.factors must be a list of factors or a function returning one.");
  }
  return {
    source: {
      id: src.id,
      ...(nonEmpty(src.label) ? { label: src.label } : {}),
      ...(nonEmpty(src.effectiveDate) ? { effectiveDate: src.effectiveDate } : {}),
      ...(nonEmpty(src.module) ? { module: src.module } : {}),
      factors,
    },
  };
}

function asUnit(code: string): UnitCode | null {
  return unitCandidates(code).find((c) => c === code) ?? null;
}

function tryConvert(value: number, fromCode: string, toCode: string): number | null {
  if (fromCode === toCode) return value;
  const from = asUnit(fromCode);
  const to = asUnit(toCode);
  if (!from || !to) return null;
  try {
    const out = convert(value, from, to);
    return Number.isFinite(out) ? out : null;
  } catch {
    return null;
  }
}

function isSpaceLine(line: TakeoffTotal): boolean {
  return line.classId === "arch.space" || line.group.key === "kind:space" || line.group.key === "kind:room";
}

function factorSpecificity(factor: DesignOptionCarbonFactor): number {
  return (factor.classification !== undefined ? 4 : 0) + (factor.typeId !== undefined ? 2 : 0) + (factor.classId !== undefined ? 1 : 0);
}

function takeoffFactorMatches(factor: DesignOptionCarbonFactor, line: TakeoffTotal): boolean {
  if (factor.measure !== line.measure.key) return false;
  if (factor.typeId !== undefined && factor.typeId !== line.typeId) return false;
  if (factor.classId !== undefined && line.classId !== factor.classId && line.group.key !== `class:${factor.classId}`) return false;
  if (factor.classification !== undefined) {
    const c = line.group.classification;
    if (!c || c.system !== factor.classification.system || c.code !== factor.classification.code) return false;
  }
  return true;
}

function bestTakeoffFactor(factors: readonly DesignOptionCarbonFactor[], line: TakeoffTotal): DesignOptionCarbonFactor | null {
  let best: DesignOptionCarbonFactor | null = null;
  let bestScore = -1;
  for (const f of factors) {
    if (!takeoffFactorMatches(f, line)) continue;
    const score = factorSpecificity(f);
    if (score > bestScore) {
      best = f;
      bestScore = score;
    }
  }
  return best;
}

function factorTargetLabel(f: DesignOptionCarbonFactor): string {
  if (f.materialId) return f.materialId;
  const parts: string[] = [];
  if (f.classification) parts.push(`${f.classification.system}:${f.classification.code}`);
  if (f.typeId) parts.push(`type:${f.typeId}`);
  if (f.classId) parts.push(`class:${f.classId}`);
  return parts.join(" + ");
}

interface CarbonSide {
  readonly lines: readonly DesignOptionCarbonLine[];
  readonly totalKgCo2e: number;
  readonly coverage: DesignOptionCarbonCoverage;
  readonly unfactored: ReadonlyMap<string, string>;
  readonly factoredCounts: ReadonlyMap<string, number>;
  readonly scope: ReadonlyMap<string, string>;
  readonly geometryProblems: ReadonlyMap<string, string>;
  readonly doubleCountedIds: readonly string[];
  /** Touched elements the source can't factor in full, and every element with unreadable layers. */
  readonly gapIds: ReadonlySet<string>;
}

interface NewWork {
  /** What the job builds; undefined when that is everything. */
  readonly only?: ReadonlySet<string>;
  /** Elements left out, though the source has a factor for them, because they were there before the job. */
  readonly leftOut: ReadonlySet<string>;
}

function newWorkOf(model: ModelState, layerFactors: readonly DesignOptionCarbonFactor[], takeoffFactors: readonly DesignOptionCarbonFactor[]): NewWork {
  const only = phaseWorkScope(model)?.built;
  if (!only) return { leftOut: new Set() };
  const elementIds = elementValues(model.elements).filter((el) => !only.has(el.id)).map((el) => el.id);
  const materials = new Set(layerFactors.map((f) => f.materialId));
  const leftOut = new Set(materials.size > 0 ? layerTakeoff(model.elements, { elementIds }).lines.filter((l) => l.space !== "cavity" && materials.has(l.materialId)).flatMap((l) => l.elementIds) : []);
  for (const system of new Set(takeoffFactors.map((f) => f.classification?.system))) {
    const factors = takeoffFactors.filter((f) => f.classification?.system === system);
    for (const id of elementIds) {
      if (takeoffElementLines(model.elements, id, system ? { system } : {}).some((l) => bestTakeoffFactor(factors, { ...l, elementCount: 1 }))) leftOut.add(id);
    }
  }
  return { only, leftOut };
}

/** Elements on both sides that the job builds on one and finds already there on the other. */
function movedByPhase(base: ModelState, baseOnly: NewWork["only"], after: ModelState, afterOnly: NewWork["only"]): ReadonlySet<string> {
  const moved = new Set<string>();
  if (!baseOnly && !afterOnly) return moved;
  for (const { id } of elementValues(base.elements)) {
    if (Object.hasOwn(after.elements, id) && (baseOnly?.has(id) ?? true) !== (afterOnly?.has(id) ?? true)) moved.add(id);
  }
  return moved;
}

/** What the job builds, less the elements whose phase differs between the sides. */
function withoutMoved(model: ModelState, only: NewWork["only"], moved: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...(only ?? elementValues(model.elements).map((el) => el.id))].filter((id) => !moved.has(id)));
}

function evaluateCarbonSide(
  model: ModelState,
  source: DesignOptionCarbonSource,
  layerFactors: readonly DesignOptionCarbonFactor[],
  takeoffFactors: readonly DesignOptionCarbonFactor[],
  affected: ReadonlySet<string>,
  only: NewWork["only"],
): CarbonSide {
  const touched = only ? new Set([...affected].filter((id) => only.has(id))) : affected;
  const defaultModule = source.module ?? DEFAULT_MODULE;
  const lines: DesignOptionCarbonLine[] = [];
  const unfactored = new Map<string, string>();
  const factoredCounts = new Map<string, number>();
  const scopeEntries = new Map<string, Set<string>>();
  const geometryProblems = new Map<string, string>();
  const layerFactoredElements = new Set<string>();
  const takeoffFactoredElements = new Set<string>();

  const addCount = (key: string, n: number) => factoredCounts.set(key, (factoredCounts.get(key) ?? 0) + n);
  const addScope = (id: string, token: string) => {
    let set = scopeEntries.get(id);
    if (!set) scopeEntries.set(id, (set = new Set()));
    set.add(token);
  };
  const gapIds = new Set<string>();
  const addGap = (id: string, token: string) => {
    addScope(id, token);
    gapIds.add(id);
  };

  // Track A: Material layers on walls, slabs and roofs via kernel `layerTakeoff`.
  if (layerFactors.length > 0) {
    const byMaterial = new Map<string, DesignOptionCarbonFactor>();
    for (const f of layerFactors) {
      if (f.materialId) byMaterial.set(f.materialId, f);
    }
    const units = unitSystemOf(model);
    const lt = layerTakeoff(model.elements, only ? { elementIds: [...only] } : {});
    for (const mm of lt.thicknessMismatch) {
      gapIds.add(mm.elementId);
      geometryProblems.set(
        `mismatch|${mm.elementId}|${mm.layerSet}`,
        `element ${mm.elementId} (${mm.layerSet}): layer thicknesses (${lengthText(mm.layersMm, units)}) do not match body thickness (${lengthText(mm.bodyMm, units)})`,
      );
    }
    for (const nm of lt.notMeasured) {
      if (nm.reason === "unknown_layer_set" || nm.reason === "no_area" || nm.reason === "no_thickness") {
        gapIds.add(nm.elementId);
        geometryProblems.set(`not_measured|${nm.elementId}|${nm.reason}`, `element ${nm.elementId}: unreadable layer geometry (${nm.reason})`);
      }
    }

    for (const line of lt.lines) {
      if (line.space === "cavity") continue;
      const factor = byMaterial.get(line.materialId);
      const matLabel = line.material ?? line.materialId;
      if (!factor) {
        unfactored.set(
          `layer|${line.materialId}|${line.kind}|${line.thicknessMm}|${line.elementIds.length}`,
          `${matLabel} (${line.kind}, ${line.elementIds.length}, no carbon factor)`,
        );
        for (const id of line.elementIds) if (touched.has(id)) addGap(id, `layer:unfactored:${line.materialId}`);
        continue;
      }

      // Resolve quantity according to the factor's declared unit (area, volume, or mass).
      let quantity: number | null = null;
      let problem: string | null = null;
      const areaQty = tryConvert(line.areaM2, "m2", factor.per);
      if (areaQty !== null) {
        quantity = areaQty;
      } else if (tryConvert(1, "m3", factor.per) !== null) {
        if (line.solidVolumeM3 === null) {
          problem = line.layersFit ? `${line.space} layer has no solid volume` : "layer thickness mismatch withholds volume";
        } else {
          quantity = tryConvert(line.solidVolumeM3, "m3", factor.per);
        }
      } else if (tryConvert(1, "kg", factor.per) !== null) {
        if (line.solidVolumeM3 === null) {
          problem = line.layersFit ? `${line.space} layer has no solid volume` : "layer thickness mismatch withholds volume";
        } else {
          const density = materialIn(model.elements, line.materialId)?.densityKgPerM3;
          if (typeof density !== "number" || !Number.isFinite(density) || density <= 0) {
            problem = `material "${line.materialId}" has no densityKgPerM3`;
          } else {
            quantity = tryConvert(line.solidVolumeM3 * density, "kg", factor.per);
          }
        }
      } else {
        problem = `factor unit "${factor.per}" is not an area, volume or mass unit`;
      }

      if (quantity === null) {
        unfactored.set(`layer_err|${line.materialId}|${line.kind}|${problem}`, `${matLabel} (${line.kind}, ${problem})`);
        for (const id of line.elementIds) if (touched.has(id)) addGap(id, `layer:err:${line.materialId}:${problem}`);
        continue;
      }

      const kgCo2e = round3(quantity * factor.kgCo2ePerUnit);
      lines.push({
        basis: "layer",
        label: `${matLabel} (${line.kind}, ${lengthText(line.thicknessMm, units)})`,
        target: line.materialId,
        quantity: round3(quantity),
        per: factor.per,
        kgCo2ePerUnit: factor.kgCo2ePerUnit,
        kgCo2e,
        elementCount: line.elementIds.length,
        factorSource: factor.source,
        ...(factor.id ? { factorId: factor.id } : {}),
        ...(factor.version ? { factorVersion: factor.version } : {}),
        module: factor.module ?? defaultModule,
      });
      for (const id of line.elementIds) {
        layerFactoredElements.add(id);
        if (touched.has(id)) addScope(id, `layer:factored:${line.kind}`);
      }
    }
    if (layerFactoredElements.size > 0) addCount("layer:elements", layerFactoredElements.size);
  }

  // Track B: QTO takeoff lines via kernel `takeoffTotals` & `takeoffElementLines`.
  if (takeoffFactors.length > 0) {
    const systems = new Set<string | undefined>();
    for (const f of takeoffFactors) systems.add(f.classification?.system);
    const seenLineKeys = new Set<string>();
    const groupFactored = new Set<string>();
    const groupUnfactored = new Map<string, { readonly label: string; readonly count: number; readonly key: string }>();

    for (const system of systems) {
      const systemFactors = takeoffFactors.filter((f) => (f.classification?.system ?? undefined) === system);
      const totals = takeoffTotals(model.elements, { ...(system ? { system } : {}), ...(only ? { only } : {}) });
      for (const line of totals) {
        const dedupeKey = `${system ?? ""}\u0000${line.key}`;
        if (seenLineKeys.has(dedupeKey)) continue;
        seenLineKeys.add(dedupeKey);
        const factor = bestTakeoffFactor(systemFactors, line);
        if (!factor) {
          if (!isSpaceLine(line)) {
            const gKey = `${system ?? ""}|${line.group.key}|${line.typeId ?? ""}|${line.elementCount}`;
            if (!groupUnfactored.has(gKey)) {
              groupUnfactored.set(gKey, { label: line.group.label, count: line.elementCount, key: gKey });
            }
          }
          continue;
        }
        const quantity = tryConvert(line.value, line.measure.unit, factor.per);
        if (quantity === null) {
          unfactored.set(
            `unit|${line.key}|${factor.per}`,
            `${line.group.label} (factor unit "${factor.per}" doesn't convert from ${line.measure.unit})`,
          );
          continue;
        }
        groupFactored.add(`${system ?? ""}|${line.group.key}|${line.typeId ?? ""}|${line.elementCount}`);
        const kgCo2e = round3(quantity * factor.kgCo2ePerUnit);
        lines.push({
          basis: "takeoff",
          label: `${line.group.label} (${line.measure.label ?? line.measure.key})`,
          target: factorTargetLabel(factor),
          quantity: round3(quantity),
          per: factor.per,
          kgCo2ePerUnit: factor.kgCo2ePerUnit,
          kgCo2e,
          elementCount: line.elementCount,
          factorSource: factor.source,
          ...(factor.id ? { factorId: factor.id } : {}),
          ...(factor.version ? { factorVersion: factor.version } : {}),
          module: factor.module ?? defaultModule,
        });
        addCount(`takeoff:${line.measure.key}`, line.elementCount);
      }

      // Per-element scope trace for touched elements (same invariant as `priceTakeoffWithScope`).
      for (const id of touched) {
        const own = takeoffElementLines(model.elements, id, system ? { system } : {});
        const matchedMeasures: string[] = [];
        const unmatchedTokens: string[] = [];
        for (const l of own) {
          const asTotal: TakeoffTotal = { ...l, elementCount: 1 };
          const factor = bestTakeoffFactor(systemFactors, asTotal);
          if (factor && tryConvert(l.value, l.measure.unit, factor.per) !== null) {
            matchedMeasures.push(`takeoff:${l.measure.key}`);
          } else if (!isSpaceLine(asTotal)) {
            unmatchedTokens.push(`takeoff:unfactored:${l.group.key}:${l.typeId ?? ""}`);
          }
        }
        if (matchedMeasures.length > 0) {
          takeoffFactoredElements.add(id);
          for (const token of matchedMeasures) addScope(id, token);
        } else {
          for (const token of unmatchedTokens) addGap(id, token);
        }
      }
    }

    // Only report groups that had NO measure factored at all.
    for (const [gKey, info] of groupUnfactored) {
      if (!groupFactored.has(gKey)) {
        unfactored.set(`takeoff|${gKey}`, `${info.label} (${info.count}, no carbon factor)`);
      }
    }
  }

  lines.sort((a, b) => a.basis.localeCompare(b.basis) || a.label.localeCompare(b.label) || a.target.localeCompare(b.target));
  const totalKgCo2e = round3(lines.reduce((sum, l) => sum + l.kgCo2e, 0));
  const factoredCount = lines.length;
  const unfactoredCount = unfactored.size;
  const status: DesignOptionCarbonCoverageStatus = factoredCount === 0 ? "unfactored" : unfactoredCount === 0 ? "complete" : "partial";
  const scope = new Map<string, string>();
  for (const [id, tokens] of scopeEntries) scope.set(id, [...tokens].sort().join("|"));
  const doubleCountedIds = [...takeoffFactoredElements].filter((id) => layerFactoredElements.has(id)).sort();

  return {
    lines,
    totalKgCo2e,
    coverage: { status, factoredCount, unfactoredCount },
    unfactored,
    factoredCounts,
    scope,
    geometryProblems,
    doubleCountedIds,
    gapIds,
  };
}

function countsDiffer(base: ReadonlyMap<string, number>, mine: ReadonlyMap<string, number>): string[] {
  return [...new Set([...base.keys(), ...mine.keys()])].sort().flatMap((k) => {
    const a = base.get(k) ?? 0;
    const b = mine.get(k) ?? 0;
    return a === b ? [] : [`${k}: ${a} element(s) factored on the baseline, ${b} on this option`];
  });
}

/** Compare baseline and each option's embodied carbon using the caller's factor source. */
export function compareCarbonOptions(
  model: ModelState,
  applied: readonly AppliedScenario[],
  input: DesignOptionCarbonInput | undefined,
  skip: (id: string, reason: string) => void,
  warnings: string[],
  missingReason = CARBON_NOT_GIVEN,
): Map<string, DesignOptionCarbon> {
  const out = new Map<string, DesignOptionCarbon>();
  const skipAll = (reason: string) => {
    skip(BASELINE_ID, reason);
    for (const a of applied) skip(a.scenario.id, reason);
  };
  if (!input) {
    skipAll(missingReason);
    return out;
  }

  let resolvedFactors: readonly DesignOptionCarbonFactor[];
  try {
    const raw = typeof input.source.factors === "function" ? input.source.factors() : input.source.factors;
    if (!Array.isArray(raw)) throw new Error("carbon.source.factors() must return a list of factors.");
    resolvedFactors = raw.map((f, i) => readFactor(f, `carbon.source.factors[${i}]`));
  } catch (err) {
    skipAll(err instanceof Error ? err.message : String(err));
    return out;
  }

  if (resolvedFactors.length === 0) {
    skipAll(`The carbon source "${input.source.id}" has no factors.`);
    return out;
  }

  const layerFactors = resolvedFactors.filter((f) => f.materialId !== undefined);
  const takeoffFactors = resolvedFactors.filter((f) => f.materialId === undefined);
  const touched = new Set<string>();
  for (const a of applied) {
    for (const id of affectedTakeoffIds(model.elements, a.afterElements, a.changedIds)) touched.add(id);
    for (const id of a.changedIds) touched.add(id);
  }
  const baseWork = newWorkOf(model, layerFactors, takeoffFactors);
  const options = applied.map((a) => {
    const work = newWorkOf(a.after, layerFactors, takeoffFactors);
    // A change to the list of phases can move an element whose own record is the same.
    const phaseMoved = movedByPhase(model, baseWork.only, a.after, work.only);
    for (const id of phaseMoved) touched.add(id);
    return { a, only: work.only, existingCount: work.leftOut.size, phaseMoved };
  });

  const evaluate = (side: ModelState, only: NewWork["only"]) => evaluateCarbonSide(side, input.source, layerFactors, takeoffFactors, touched, only);
  const base = evaluate(model, baseWork.only);
  // Keeping all the rated work is a known zero when an alternative builds
  // some of it. A missing factor or an unreadable quantity is never a zero.
  const keepsAll = (side: CarbonSide) =>
    side.lines.length === 0 && side.unfactored.size === 0 && side.geometryProblems.size === 0;
  const rebuilds = keepsAll(base) && options.some(({ phaseMoved }) =>
    [...phaseMoved].some((id) => baseWork.leftOut.has(id)));
  if (base.lines.length === 0 && !rebuilds) {
    const geom = [...base.geometryProblems.values()];
    const detail = geom.length > 0 ? ` Unreadable geometry: ${geom.sort().join("; ")}.` : "";
    skipAll(baseWork.leftOut.size > 0
      ? `Everything the carbon source "${input.source.id}" has a factor for was there before the job, so it adds no carbon to compare.${detail}`
      : `The carbon source "${input.source.id}" has no factor matching anything this model measures.${detail}`);
    return out;
  }

  const moduleLabel = input.source.module ?? DEFAULT_MODULE;
  const toRow = (side: CarbonSide, existingElementCount: number): DesignOptionCarbon => {
    const deltaKgCo2e = round3(side.totalKgCo2e - base.totalKgCo2e);
    return {
      sourceId: input.source.id,
      module: moduleLabel,
      totalKgCo2e: side.totalKgCo2e,
      totalTCo2e: round3(side.totalKgCo2e / 1000),
      deltaKgCo2e,
      deltaTCo2e: round3(deltaKgCo2e / 1000),
      // An option that keeps everything the source factors builds none of it: a known zero, not a gap.
      coverage: keepsAll(side) ? { ...side.coverage, status: "complete" } : side.coverage,
      missingCount: side.coverage.unfactoredCount,
      unfactored: [...side.unfactored.values()].sort(),
      ...(existingElementCount > 0 ? { existingElementCount } : {}),
      lines: side.lines,
    };
  };

  if (base.doubleCountedIds.length > 0) {
    warnings.push(`Embodied carbon: ${base.doubleCountedIds.length} element(s) matched both a material-layer factor and a takeoff factor; check for overlap.`);
  }

  out.set(BASELINE_ID, toRow(base, baseWork.leftOut.size));

  for (const { a, only, existingCount, phaseMoved } of options) {
    const side = evaluate(a.after, only);

    // 1. Unreadable layer geometry introduced or changed by this option.
    const newGeom = [...side.geometryProblems.entries()]
      .filter(([k]) => !base.geometryProblems.has(k))
      .map(([, msg]) => msg);
    if (newGeom.length > 0) {
      skip(a.scenario.id, `The option produces unreadable layer geometry: ${newGeom.sort().join("; ")}.`);
      continue;
    }

    // 2. Unfactored lines changed compared to baseline.
    const changedUnfactored = [...new Set([...side.unfactored.keys(), ...base.unfactored.keys()])]
      .filter((k) => side.unfactored.has(k) !== base.unfactored.has(k))
      .map((k) => side.unfactored.get(k) ?? base.unfactored.get(k) ?? k);
    if (changedUnfactored.length > 0) {
      skip(a.scenario.id, `The option changes lines the carbon source can't factor: ${[...new Set(changedUnfactored)].sort().join("; ")}.`);
      continue;
    }

    // An element this option keeps instead of building, or the reverse, changes the total on purpose. The source
    // has to factor all of it, or the difference leaves something out. Checks 3 and 4 then compare the rest.
    const unread = [...phaseMoved].filter((id) => base.gapIds.has(id) || side.gapIds.has(id)).sort();
    if (unread.length > 0) {
      skip(a.scenario.id, `The option changes whether the job builds ${unread.length} element(s) the carbon source can't factor in full (${unread.join(", ")}). Give the source a factor for them.`);
      continue;
    }
    const baseLike = phaseMoved.size > 0 ? evaluate(model, withoutMoved(model, baseWork.only, phaseMoved)) : base;
    const sideLike = phaseMoved.size > 0 ? evaluate(a.after, withoutMoved(a.after, only, phaseMoved)) : side;

    // 3. Elements moved in or out of factored scope.
    const moved = countsDiffer(baseLike.factoredCounts, sideLike.factoredCounts);
    if (moved.length > 0) {
      skip(a.scenario.id, `The option moves elements in or out of what the carbon source factors (${moved.join("; ")}). Give the source a factor for the option's types or materials.`);
      continue;
    }

    // 4. Like-for-like per-element contributor scope check.
    const different = [...new Set([...baseLike.scope.keys(), ...sideLike.scope.keys()])].filter((id) => baseLike.scope.get(id) !== sideLike.scope.get(id));
    if (different.length > 0) {
      skip(a.scenario.id, `The option changes which elements are factored or changes unfactored work (${different.length} affected). Supply carbon factors for both sides.`);
      continue;
    }

    if (side.doubleCountedIds.length > 0 && base.doubleCountedIds.length === 0) {
      warnings.push(`Option "${a.scenario.id}" embodied carbon: ${side.doubleCountedIds.length} element(s) matched both a material-layer factor and a takeoff factor.`);
    }

    out.set(a.scenario.id, toRow(side, existingCount));
  }

  const leftOut = [...out.values()].map((row) => row.existingElementCount ?? 0);
  const most = Math.max(...leftOut);
  if (most > 0) {
    const upTo = leftOut.every((n) => n === most) ? "" : "up to ";
    warnings.push(`Embodied carbon leaves out ${upTo}${most} element${most === 1 ? "" : "s"} that ${most === 1 ? "was" : "were"} there before the job.`);
  }

  return out;
}
