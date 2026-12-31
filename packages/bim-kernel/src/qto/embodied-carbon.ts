// SPDX-License-Identifier: Apache-2.0
import { convert, isUnitCode, unitAllowed, unitCandidates, type Kind, type UnitCode } from "@permitzip/bim-units";
import { layerSetOf } from "../elements/material-layers";
import { elementTypeValue } from "../elements/types";
import { MATERIAL_GLAZING_ID_KEY, MATERIAL_ID_KEY, materialIn } from "../materials";
import type { BimElement } from "../types";
import { layerTakeoff } from "./layer-takeoff";
import { measureDefs, measureElement } from "./measure";

/**
 * EN 15978 A1–A3 embodied carbon factor evaluation (#2147 / #2296): a
 * trade-neutral read parallel to `CostSourceDef`. No default factors ship with
 * the kernel; the caller supplies its own factor dataset in memory. Missing
 * factors, missing material densities, or unmeasured quantities are named and
 * never treated as zero.
 */

export interface EmbodiedCarbonFactor {
  /** Stable identifier within the factor source (for example an EPD or dataset entry id). */
  readonly id: string;
  /** Target a registered material id (matches layered elements via `layerTakeoff` or element material values). */
  readonly materialId?: string;
  /** Target a specific element or part type id (`typeId`). */
  readonly typeId?: string;
  /** Target a class id (`classId`). */
  readonly classId?: string;
  /** Product-stage (A1–A3) embodied carbon in kgCO2e per one `declaredUnit`. Must be finite and >= 0. */
  readonly a1a3KgCo2e: number;
  /** Valid `@permitzip/bim-units` unit code (`"kg"`, `"m3"`, `"m2"`, `"m"`, `"ea"`, `"ft2"`, `"lb"`, ...). */
  readonly declaredUnit: string;
  /** Optional explicit QTO measure key (`"qto.area"`, `"qto.area_net"`, `"qto.volume"`, `"qto.length"`, `"qto.count"`, `"qto.mass"`). */
  readonly measure?: string;
  /** Human-readable citation (EPD, manufacturer, or database name). */
  readonly source: string;
  /** Optional dataset version or effective date. */
  readonly version?: string;
}

export interface EmbodiedCarbonSource {
  readonly id: string;
  /** Human-readable name of this factor dataset. */
  readonly label: string;
  readonly version?: string;
  readonly factors: readonly EmbodiedCarbonFactor[];
}

export interface EmbodiedCarbonFactorRef {
  readonly id: string;
  readonly source: string;
  readonly version?: string;
  readonly declaredUnit: string;
}

export interface EmbodiedCarbonUnfactored {
  readonly elementId: string;
  readonly target: string;
  readonly reason: string;
}

export type EmbodiedCarbonCoverage = "complete" | "partial";

export type EmbodiedCarbonDeltaResult =
  | {
      readonly compared: true;
      readonly sourceId: string;
      readonly sourceLabel: string;
      readonly sourceVersion?: string;
      readonly fromKgCo2e: number;
      readonly toKgCo2e: number;
      /** Signed A1–A3 difference: `toKgCo2e - fromKgCo2e` (negative means lower embodied carbon). */
      readonly deltaKgCo2e: number;
      readonly coverage: EmbodiedCarbonCoverage;
      readonly factoredCount: number;
      readonly unfactoredCount: number;
      /** Share of evaluated items without factors, in `[0, 1]`. Zero when coverage is `"complete"`. */
      readonly unfactoredShare: number;
      readonly unfactored: readonly EmbodiedCarbonUnfactored[];
      readonly factorsUsed: readonly EmbodiedCarbonFactorRef[];
    }
  | {
      readonly compared: false;
      readonly reason: string;
      readonly unfactored: readonly EmbodiedCarbonUnfactored[];
    };

type Elements = Readonly<Record<string, BimElement>>;

const SOURCE_KEYS = new Set(["id", "label", "version", "factors"]);
const FACTOR_KEYS = new Set(["id", "materialId", "typeId", "classId", "a1a3KgCo2e", "declaredUnit", "measure", "source", "version"]);
const MEASURE_KINDS: readonly Kind[] = ["mass", "volume", "area", "length", "count"];

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const round2 = (v: number): number => Math.round(v * 100) / 100 || 0;
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000 || 0;

function asUnit(code: string): UnitCode | null {
  return unitCandidates(code).find((c) => c === code) ?? null;
}

function unitKindOf(unit: string): Kind | null {
  for (const kind of MEASURE_KINDS) {
    if (unitAllowed(kind, unit)) return kind;
  }
  return null;
}

function fail(message: string): never {
  throw new Error(message);
}

/** Validate an embodied carbon factor source; returns undefined when omitted, or throws a plain-language reason. */
export function readEmbodiedCarbonSource(raw: unknown): EmbodiedCarbonSource | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) fail("carbon.source must be { id, label, version?, factors: [...] }.");
  if (Object.keys(raw).length === 0) fail("carbon.source is empty: give id, label and at least one factor, or leave carbon out.");
  const unknown = Object.keys(raw).filter((k) => !SOURCE_KEYS.has(k));
  if (unknown.length > 0) fail(`carbon.source has ${unknown.map((k) => `"${k}"`).join(", ")}, which it doesn't take. Use id, label, version and factors.`);
  const { id, label, version, factors: rawFactors } = raw;
  if (typeof id !== "string" || id.trim() === "") fail("carbon.source.id must be non-empty text.");
  if (typeof label !== "string" || label.trim() === "") fail("carbon.source.label must be non-empty text.");
  if (version !== undefined && (typeof version !== "string" || version.trim() === "")) fail("carbon.source.version must be non-empty text when given.");
  if (!Array.isArray(rawFactors) || rawFactors.length === 0) fail("carbon.source.factors must be a non-empty list of A1–A3 factors.");

  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  const factors: EmbodiedCarbonFactor[] = rawFactors.map((entry: unknown, i) => {
    const at = `carbon.source.factors[${i}]`;
    if (!isObject(entry)) fail(`${at} must be an object with id, one target (materialId, typeId or classId), a1a3KgCo2e, declaredUnit and source.`);
    const extra = Object.keys(entry).filter((k) => !FACTOR_KEYS.has(k));
    if (extra.length > 0) fail(`${at} has ${extra.map((k) => `"${k}"`).join(", ")}, which a factor doesn't take.`);
    const { id: fid, materialId, typeId, classId, a1a3KgCo2e, declaredUnit, measure, source, version: fver } = entry;
    if (typeof fid !== "string" || fid.trim() === "") fail(`${at}.id must be non-empty text.`);
    if (seenIds.has(fid)) fail(`${at} repeats factor id "${fid}". Give each factor its own id.`);
    seenIds.add(fid);

    const targets: string[] = [];
    for (const [k, v] of [["materialId", materialId], ["typeId", typeId], ["classId", classId]] as const) {
      if (v === undefined) continue;
      if (typeof v !== "string" || v.trim() === "") fail(`${at}.${k} must be non-empty text.`);
      targets.push(`${k}:${v.trim()}`);
    }
    if (targets.length !== 1) fail(`${at} must target exactly one of materialId, typeId or classId.`);

    if (typeof a1a3KgCo2e !== "number" || !Number.isFinite(a1a3KgCo2e) || a1a3KgCo2e < 0) {
      fail(`${at}.a1a3KgCo2e must be a finite number of zero or more (EN 15978 A1–A3 kgCO2e per declaredUnit).`);
    }
    if (typeof declaredUnit !== "string" || !isUnitCode(declaredUnit) || unitKindOf(declaredUnit) === null) {
      fail(`${at}.declaredUnit "${String(declaredUnit)}" is not a supported mass, volume, area, length or count unit code.`);
    }
    if (measure !== undefined) {
      if (typeof measure !== "string" || !measure.startsWith("qto.")) fail(`${at}.measure must be a qto.* measure key when given.`);
      const def = measureDefs().get(measure);
      if (def && !unitAllowed(def.kind as Kind, declaredUnit)) {
        fail(`${at}.declaredUnit "${declaredUnit}" does not match measure "${measure}" (${def.kind}).`);
      }
    }
    if (typeof source !== "string" || source.trim() === "") fail(`${at}.source must name the EPD or factor source.`);
    if (fver !== undefined && (typeof fver !== "string" || fver.trim() === "")) fail(`${at}.version must be non-empty text when given.`);

    const targetKey = `${targets[0]}|${measure ?? ""}`;
    if (seenTargets.has(targetKey)) fail(`${at} duplicates an earlier factor for ${targets[0]}${measure ? ` (${measure})` : ""}.`);
    seenTargets.add(targetKey);

    return {
      id: fid.trim(),
      ...(typeof materialId === "string" ? { materialId: materialId.trim() } : {}),
      ...(typeof typeId === "string" ? { typeId: typeId.trim() } : {}),
      ...(typeof classId === "string" ? { classId: classId.trim() } : {}),
      a1a3KgCo2e,
      declaredUnit,
      ...(typeof measure === "string" ? { measure } : {}),
      source: source.trim(),
      ...(typeof fver === "string" ? { version: fver.trim() } : {}),
    };
  });

  return {
    id: id.trim(),
    label: label.trim(),
    ...(typeof version === "string" ? { version: version.trim() } : {}),
    factors,
  };
}

interface SideEvaluation {
  readonly totalKgCo2e: number;
  readonly factoredCount: number;
  readonly unfactored: readonly EmbodiedCarbonUnfactored[];
  /** Signature of each unfactored item including its geometry/type/material so differing gaps are caught. */
  readonly unfactoredSignatures: ReadonlyMap<string, string>;
  readonly factorsUsed: ReadonlyMap<string, EmbodiedCarbonFactorRef>;
}

function factorRef(f: EmbodiedCarbonFactor): EmbodiedCarbonFactorRef {
  return { id: f.id, source: f.source, ...(f.version !== undefined ? { version: f.version } : {}), declaredUnit: f.declaredUnit };
}

function elementTypeIdOf(el: BimElement): string | undefined {
  const raw: unknown = Reflect.get(el, "typeId");
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
}

function elementClassIdOf(el: BimElement): string | undefined {
  const raw: unknown = Reflect.get(el, "classId");
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
}

function elementMaterialIdOf(elements: Elements, el: BimElement): string | undefined {
  const direct = elementTypeValue(elements, el, MATERIAL_ID_KEY);
  if (typeof direct === "string" && direct.trim() !== "") return direct.trim();
  const glazing = elementTypeValue(elements, el, MATERIAL_GLAZING_ID_KEY);
  if (typeof glazing === "string" && glazing.trim() !== "") return glazing.trim();
  return undefined;
}

function measureQuantityForFactor(
  elements: Elements,
  el: BimElement,
  factor: EmbodiedCarbonFactor,
): { readonly quantity: number } | { readonly problem: string } {
  const measured = measureElement(elements, el);
  const values = measured?.values ?? {};
  const toUnit = asUnit(factor.declaredUnit);
  if (!toUnit) return { problem: `declaredUnit "${factor.declaredUnit}" is not a convertible unit` };
  const defs = measureDefs();

  const tryMeasure = (key: string): { readonly quantity: number } | null => {
    const val = values[key];
    if (val === undefined || !Number.isFinite(val)) return null;
    const def = defs.get(key);
    const fromUnit = def ? asUnit(def.unit) : null;
    if (!fromUnit) return null;
    try {
      return { quantity: convert(val, fromUnit, toUnit) };
    } catch {
      return null;
    }
  };

  if (factor.measure) {
    const hit = tryMeasure(factor.measure);
    if (hit) return hit;
    return { problem: `element "${el.id}" gives no convertible ${factor.measure} for "${factor.declaredUnit}"` };
  }

  const kind = unitKindOf(factor.declaredUnit);
  const candidates: readonly string[] =
    kind === "count" ? ["qto.count"] :
    kind === "area" ? ["qto.area_net", "qto.area", "qto.area_surface"] :
    kind === "volume" ? ["qto.volume"] :
    kind === "length" ? ["qto.length"] :
    kind === "mass" ? ["qto.mass"] :
    [];

  for (const key of candidates) {
    const hit = tryMeasure(key);
    if (hit) return hit;
  }

  // Mass fallback for non-layered solid elements with volume and registered material density.
  if (kind === "mass" && typeof values["qto.volume"] === "number" && Number.isFinite(values["qto.volume"])) {
    const matId = factor.materialId ?? elementMaterialIdOf(elements, el);
    const density = matId ? materialIn(elements, matId)?.densityKgPerM3 : undefined;
    if (typeof density === "number" && Number.isFinite(density) && density > 0) {
      const kg = values["qto.volume"] * density;
      return { quantity: convert(kg, "kg", toUnit) };
    }
    return { problem: matId ? `material "${matId}" has no densityKgPerM3 to convert volume to mass` : `element "${el.id}" has no qto.mass or material density` };
  }

  return { problem: `element "${el.id}" gives no ${kind ?? factor.declaredUnit} quantity for factor "${factor.id}"` };
}

function evaluateSide(elements: Elements, changedIds: readonly string[], source: EmbodiedCarbonSource): SideEvaluation {
  const byMaterial = new Map<string, EmbodiedCarbonFactor>();
  const byType = new Map<string, EmbodiedCarbonFactor>();
  const byClass = new Map<string, EmbodiedCarbonFactor>();
  for (const f of source.factors) {
    if (f.materialId && !byMaterial.has(f.materialId)) byMaterial.set(f.materialId, f);
    if (f.typeId && !byType.has(f.typeId)) byType.set(f.typeId, f);
    if (f.classId && !byClass.has(f.classId)) byClass.set(f.classId, f);
  }

  let totalKgCo2e = 0;
  let factoredCount = 0;
  const unfactored: EmbodiedCarbonUnfactored[] = [];
  const unfactoredSignatures = new Map<string, string>();
  const factorsUsed = new Map<string, EmbodiedCarbonFactorRef>();

  const recordGap = (elementId: string, target: string, reason: string, signature: string) => {
    unfactored.push({ elementId, target, reason });
    unfactoredSignatures.set(`${elementId}|${target}`, signature);
  };

  for (const id of changedIds) {
    const el = elements[id];
    if (!el) continue;
    const typeId = elementTypeIdOf(el);
    const classId = elementClassIdOf(el);
    const directTypeFactor = typeId ? byType.get(typeId) : undefined;

    if (directTypeFactor) {
      const qty = measureQuantityForFactor(elements, el, directTypeFactor);
      if ("problem" in qty) {
        recordGap(id, `type:${typeId}`, qty.problem, `type:${typeId}|${qty.problem}`);
      } else {
        totalKgCo2e += qty.quantity * directTypeFactor.a1a3KgCo2e;
        factoredCount += 1;
        factorsUsed.set(directTypeFactor.id, factorRef(directTypeFactor));
      }
      continue;
    }

    const layerSet = layerSetOf(elements, el);
    if (layerSet) {
      const lt = layerTakeoff(elements, { elementIds: [id] });
      if (lt.lines.length === 0) {
        const fallbackClass = classId ? byClass.get(classId) : undefined;
        if (fallbackClass) {
          const qty = measureQuantityForFactor(elements, el, fallbackClass);
          if ("problem" in qty) recordGap(id, `class:${classId}`, qty.problem, `class:${classId}|${qty.problem}`);
          else {
            totalKgCo2e += qty.quantity * fallbackClass.a1a3KgCo2e;
            factoredCount += 1;
            factorsUsed.set(fallbackClass.id, factorRef(fallbackClass));
          }
        } else {
          const why = lt.notMeasured[0]?.reason ?? "no measured layers";
          recordGap(id, `layer_set:${layerSet.id}`, `layers could not be measured (${why})`, `layer_set:${layerSet.id}|${why}`);
        }
        continue;
      }

      for (const line of lt.lines) {
        if (line.space === "cavity") continue;
        const factor = byMaterial.get(line.materialId);
        const target = `material:${line.materialId}`;
        const sigBase = `${layerSet.id}|${line.materialId}|${line.thicknessMm}|${round4(line.areaM2)}|${line.solidVolumeM3 ?? "null"}`;
        if (!factor) {
          recordGap(id, target, `no A1–A3 factor for material "${line.materialId}"`, sigBase);
          continue;
        }
        const kind = unitKindOf(factor.declaredUnit);
        const toUnit = asUnit(factor.declaredUnit);
        if (!kind || !toUnit) {
          recordGap(id, target, `factor "${factor.id}" declaredUnit "${factor.declaredUnit}" is not convertible`, sigBase);
          continue;
        }
        if (kind === "area") {
          const q = convert(line.areaM2, "m2", toUnit);
          totalKgCo2e += q * factor.a1a3KgCo2e;
          factoredCount += 1;
          factorsUsed.set(factor.id, factorRef(factor));
        } else if (kind === "volume") {
          if (line.solidVolumeM3 === null) {
            recordGap(id, target, `material "${line.materialId}" layer (${line.space}) has no solid volume`, sigBase);
          } else {
            const q = convert(line.solidVolumeM3, "m3", toUnit);
            totalKgCo2e += q * factor.a1a3KgCo2e;
            factoredCount += 1;
            factorsUsed.set(factor.id, factorRef(factor));
          }
        } else if (kind === "mass") {
          if (line.solidVolumeM3 === null) {
            recordGap(id, target, `material "${line.materialId}" layer (${line.space}) has no solid volume for mass`, sigBase);
          } else {
            const density = materialIn(elements, line.materialId)?.densityKgPerM3;
            if (typeof density !== "number" || !Number.isFinite(density) || density <= 0) {
              recordGap(id, target, `material "${line.materialId}" has no densityKgPerM3`, sigBase);
            } else {
              const q = convert(line.solidVolumeM3 * density, "kg", toUnit);
              totalKgCo2e += q * factor.a1a3KgCo2e;
              factoredCount += 1;
              factorsUsed.set(factor.id, factorRef(factor));
            }
          }
        } else {
          recordGap(id, target, `layer material "${line.materialId}" needs a mass, volume or area unit (not "${factor.declaredUnit}")`, sigBase);
        }
      }
      continue;
    }

    // Non-layered element: try materialId, then classId.
    const matId = elementMaterialIdOf(elements, el);
    const factor = (matId ? byMaterial.get(matId) : undefined) ?? (classId ? byClass.get(classId) : undefined);
    const target = typeId ? `type:${typeId}` : matId ? `material:${matId}` : classId ? `class:${classId}` : `kind:${el.kind}`;
    const qtySnap = JSON.stringify(measureElement(elements, el)?.values ?? {});
    if (!factor) {
      recordGap(id, target, `no A1–A3 factor for ${target}`, `${target}|${qtySnap}`);
      continue;
    }
    const qty = measureQuantityForFactor(elements, el, factor);
    if ("problem" in qty) {
      recordGap(id, target, qty.problem, `${target}|${qty.problem}|${qtySnap}`);
    } else {
      totalKgCo2e += qty.quantity * factor.a1a3KgCo2e;
      factoredCount += 1;
      factorsUsed.set(factor.id, factorRef(factor));
    }
  }

  return { totalKgCo2e, factoredCount, unfactored, unfactoredSignatures, factorsUsed };
}

function summarizeGaps(gaps: readonly EmbodiedCarbonUnfactored[]): string {
  const unique = [...new Set(gaps.map((g) => g.reason))].sort();
  if (unique.length <= 3) return unique.join("; ");
  return `${unique.slice(0, 3).join("; ")} (and ${unique.length - 3} more)`;
}

/**
 * Evaluate the EN 15978 A1–A3 embodied carbon difference (`to - from`) over
 * `changedIds` using the caller's own factor source. Never treats missing
 * factors or missing densities as zero: any differing unfactored item marks
 * the comparison `compared: false` with the exact reason.
 */
export function evaluateEmbodiedCarbonDelta(
  fromElements: Elements,
  toElements: Elements,
  changedIds: readonly string[],
  source: EmbodiedCarbonSource,
): EmbodiedCarbonDeltaResult {
  if (changedIds.length === 0) {
    return {
      compared: true,
      sourceId: source.id,
      sourceLabel: source.label,
      ...(source.version !== undefined ? { sourceVersion: source.version } : {}),
      fromKgCo2e: 0,
      toKgCo2e: 0,
      deltaKgCo2e: 0,
      coverage: "complete",
      factoredCount: 0,
      unfactoredCount: 0,
      unfactoredShare: 0,
      unfactored: [],
      factorsUsed: [],
    };
  }

  const fromSide = evaluateSide(fromElements, changedIds, source);
  const toSide = evaluateSide(toElements, changedIds, source);

  const allUnfactoredMap = new Map<string, EmbodiedCarbonUnfactored>();
  for (const u of [...fromSide.unfactored, ...toSide.unfactored]) {
    const key = `${u.elementId}|${u.target}|${u.reason}`;
    if (!allUnfactoredMap.has(key)) allUnfactoredMap.set(key, u);
  }
  const allUnfactored = [...allUnfactoredMap.values()].sort((a, b) => a.elementId.localeCompare(b.elementId) || a.target.localeCompare(b.target));

  // Any unfactored item that changed between `from` and `to` (missing on one side, or different type/material/quantity) invalidates the delta.
  const allGapKeys = new Set([...fromSide.unfactoredSignatures.keys(), ...toSide.unfactoredSignatures.keys()]);
  const differingGaps: EmbodiedCarbonUnfactored[] = [];
  for (const key of allGapKeys) {
    if (fromSide.unfactoredSignatures.get(key) !== toSide.unfactoredSignatures.get(key)) {
      const hit = toSide.unfactored.find((u) => `${u.elementId}|${u.target}` === key) ?? fromSide.unfactored.find((u) => `${u.elementId}|${u.target}` === key);
      if (hit) differingGaps.push(hit);
    }
  }
  if (differingGaps.length > 0) {
    return {
      compared: false,
      reason: `Changed item(s) lack A1–A3 factors or inputs on at least one side: ${summarizeGaps(differingGaps)}.`,
      unfactored: allUnfactored,
    };
  }

  const factoredCount = Math.max(fromSide.factoredCount, toSide.factoredCount);
  const unfactoredCount = allGapKeys.size;
  if (factoredCount === 0 && unfactoredCount > 0) {
    return {
      compared: false,
      reason: `No changed item has a usable A1–A3 factor in "${source.label}": ${summarizeGaps(allUnfactored)}.`,
      unfactored: allUnfactored,
    };
  }

  const totalEvaluated = factoredCount + unfactoredCount;
  const unfactoredShare = totalEvaluated > 0 ? round4(unfactoredCount / totalEvaluated) : 0;
  const factorsUsedMap = new Map<string, EmbodiedCarbonFactorRef>([...fromSide.factorsUsed, ...toSide.factorsUsed]);
  const factorsUsed = [...factorsUsedMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const fromKgCo2e = round2(fromSide.totalKgCo2e);
  const toKgCo2e = round2(toSide.totalKgCo2e);

  return {
    compared: true,
    sourceId: source.id,
    sourceLabel: source.label,
    ...(source.version !== undefined ? { sourceVersion: source.version } : {}),
    fromKgCo2e,
    toKgCo2e,
    deltaKgCo2e: round2(toSide.totalKgCo2e - fromSide.totalKgCo2e),
    coverage: unfactoredCount === 0 ? "complete" : "partial",
    factoredCount,
    unfactoredCount,
    unfactoredShare,
    unfactored: allUnfactored,
    factorsUsed,
  };
}
