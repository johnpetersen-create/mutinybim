import { DEFAULT_SETTINGS, elementsOfKind, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import {
  POLICY_LIFECYCLE_STAGE_TOPIC,
  policyCodeOfRecordTopic,
  policyDesignLimitTopic,
  policyLookupTableTopic,
  resolvePolicyCodeOfRecord,
  resolvePolicyDesignLimits,
  resolvePolicyLookupTable,
  type LookupTable,
  type PolicyCodeOfRecordEntry,
  type PolicyContext,
  type PolicyLookupTableResult,
} from "@permitzip/bim-kernel/policy";
import { activePackSet, elementTypeValue, type PackReadDef, type PackReadScope, type PackRefusal, type RuleDef } from "@permitzip/bim-pack/runtime";
import { fromSI, isUnitCode, kindsOfUnit, to, toSI, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";
import { STRUCT_KEYS } from "./frame";
import { combinedBeamDeflection, LOAD_PATH_READ_KINDS, missingLoadPathReadKinds, structuralLoadPath, type BeamLoadResult } from "./load-path";

/**
 * Policy-driven structural beam serviceability evaluation (#1009).
 *
 * Consumes firm/project `lookup_table` entries in slot `struct.deflection_limits`,
 * applicable `design_limit` records, explicit member-level serviceability
 * parameters, and the project's confirmed `code_of_record.structural`
 * determination through the shared kernel `PolicyContext`.
 *
 * Never ships copyrighted standards tables and never silently passes or guesses
 * when the library is unavailable, the applicable table is absent, or the table
 * is invalid.
 */

export const STRUCTURAL_DEFLECTION_LIMITS_SLOT = "struct.deflection_limits";
export const STRUCTURAL_CODE_OF_RECORD_KEY = "code_of_record.structural";
export const BEAM_SERVICEABILITY_RULE_ID = "struct.beam_serviceability";
export const BEAM_SERVICEABILITY_RULE_VERSION = 1;
export const STRUCTURAL_SERVICEABILITY_READ_ID = "structural.serviceability";

export const STRUCTURAL_SERVICEABILITY_POLICY_DEPS = [
  policyLookupTableTopic(STRUCTURAL_DEFLECTION_LIMITS_SLOT),
  policyDesignLimitTopic("length"),
  POLICY_LIFECYCLE_STAGE_TOPIC,
  policyCodeOfRecordTopic(STRUCTURAL_CODE_OF_RECORD_KEY),
] as const;

export const STRUCTURAL_SERVICEABILITY_READ_KINDS = [...LOAD_PATH_READ_KINDS, "determination"] as const;

export const SERVICEABILITY_LOAD_CASES = ["live", "total", "dead_plus_live"] as const;
export type ServiceabilityLoadCase = (typeof SERVICEABILITY_LOAD_CASES)[number];

export type ServiceabilityMissingDataState =
  | "unavailable_library"
  | "missing_table"
  | "invalid_table"
  | "missing_deflection_inputs"
  | "missing_member_application"
  | "missing_code_of_record"
  | "no_matching_criterion"
  | "missing_creep_factor";

export interface DeflectionLimitTableRow {
  readonly memberApplication: string;
  readonly loadCase: ServiceabilityLoadCase;
  readonly maxRatioDenominator: number;
  readonly maxAbsIn: number | null;
  readonly creepFactor: number | null;
  readonly codeEdition: string | null;
  readonly notes: string | null;
}

export interface ServiceabilityCriterionEvaluation {
  readonly loadCase: ServiceabilityLoadCase;
  readonly actualDeflectionIn: number;
  readonly allowableDeflectionIn: number;
  readonly actualRatio: string;
  readonly allowableLabel: string;
  readonly utilization: number;
  readonly pass: boolean;
  readonly source: string;
  readonly citation: string | null;
  readonly creepFactorUsed: number | null;
}

export interface BeamServiceabilityEvaluation {
  readonly beamId: string;
  readonly mark: string;
  readonly memberApplication: string | null;
  readonly status: "pass" | "fail" | "unevaluated";
  readonly missingDataState: ServiceabilityMissingDataState | null;
  readonly statusLabel: string;
  readonly reason: string | null;
  readonly governing: ServiceabilityCriterionEvaluation | null;
  readonly checks: readonly ServiceabilityCriterionEvaluation[];
  readonly tableStatus: PolicyLookupTableResult["status"];
  readonly tableName: string | null;
  readonly tableLayer: "project" | "firm" | null;
  readonly codeOfRecord: PolicyCodeOfRecordEntry | null;
  readonly policyScopeKey: string | null;
  readonly policyRevision: string | null;
}

type Elements = Readonly<Record<string, BimElement>>;

const REQUIRED_COLUMNS = ["member_application", "load_case", "max_ratio_denominator"] as const;
const VALID_LOAD_CASES = new Set<string>(SERVICEABILITY_LOAD_CASES);
const MM_PER_IN = 25.4;
const FT_MM = 304.8;

const loadPathMemo = new WeakMap<Elements, WeakMap<object, Map<number, ReadonlyMap<string, BeamLoadResult>>>>();

function beamLoadMap(elements: Elements, connectorToleranceMm = DEFAULT_SETTINGS.connectorToleranceMm): ReadonlyMap<string, BeamLoadResult> {
  const packSet = activePackSet();
  let bySet = loadPathMemo.get(elements);
  if (!bySet) {
    bySet = new WeakMap();
    loadPathMemo.set(elements, bySet);
  }
  let byTol = bySet.get(packSet);
  if (!byTol) {
    byTol = new Map();
    bySet.set(packSet, byTol);
  }
  const hit = byTol.get(connectorToleranceMm);
  if (hit) return hit;
  const model: ModelState = {
    modelId: "",
    revision: 0 as ModelState["revision"],
    settings: { ...DEFAULT_SETTINGS, connectorToleranceMm },
    elements: elements as ModelState["elements"],
    connections: [],
  };
  const result = structuralLoadPath(model);
  const map = new Map<string, BeamLoadResult>(result.beams.map((b) => [b.id, b] as const));
  byTol.set(connectorToleranceMm, map);
  return map;
}

function formatRatio(spanIn: number, deflIn: number): string {
  const mag = Math.abs(deflIn);
  if (!(mag > 1e-9)) return "—";
  const r = Math.round(spanIn / mag);
  if (!Number.isFinite(r) || r <= 0) return "—";
  return r > 9999 ? ">L/9999" : `L/${r}`;
}

function normalizeEdition(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function editionMatches(rowEdition: string, recorded: PolicyCodeOfRecordEntry): boolean {
  const target = normalizeEdition(rowEdition);
  const full = normalizeEdition(`${recorded.instrument} ${recorded.edition}`);
  const bare = normalizeEdition(recorded.edition);
  const adopted = recorded.adoptedAs ? normalizeEdition(recorded.adoptedAs) : "";
  return target === full || target === bare || (adopted.length > 0 && target === adopted);
}

function columnIndexMap(table: LookupTable): ReadonlyMap<string, number> {
  return new Map(table.columns.map((c, idx) => [c.key, idx] as const));
}

/**
 * Validate the domain schema of a firm/project `struct.deflection_limits`
 * lookup table. Any non-empty problem list causes `resolvePolicyLookupTable`
 * to return `invalid_table`.
 */
export function validateStructuralDeflectionTable(table: LookupTable): string[] {
  const problems: string[] = [];
  const colIdx = columnIndexMap(table);
  for (const key of REQUIRED_COLUMNS) {
    if (!colIdx.has(key)) {
      problems.push(`missing required column "${key}"`);
    }
  }
  if (table.rows.length === 0) {
    problems.push("table contains no deflection limit rows");
  }
  if (problems.length > 0) return problems;

  const appCol = colIdx.get("member_application") as number;
  const caseCol = colIdx.get("load_case") as number;
  const ratioCol = colIdx.get("max_ratio_denominator") as number;
  const absInCol = colIdx.get("max_abs_in");
  const absMmCol = colIdx.get("max_abs_mm");
  const creepCol = colIdx.get("creep_factor");
  const editionCol = colIdx.get("code_edition");

  const seenKeys = new Set<string>();
  table.rows.forEach((row, i) => {
    const rowNum = i + 1;
    const app = row[appCol];
    const loadCase = row[caseCol];
    const denom = row[ratioCol];
    if (typeof app !== "string" || app.trim().length === 0) {
      problems.push(`row ${rowNum}: member_application must be a non-empty string`);
    }
    if (typeof loadCase !== "string" || !VALID_LOAD_CASES.has(loadCase.trim())) {
      problems.push(`row ${rowNum}: load_case must be one of ${SERVICEABILITY_LOAD_CASES.join(", ")}`);
    }
    if (typeof denom !== "number" || !Number.isFinite(denom) || denom <= 0) {
      problems.push(`row ${rowNum}: max_ratio_denominator must be a positive finite number`);
    }
    if (absInCol !== undefined && row[absInCol] !== null && row[absInCol] !== undefined) {
      const v = row[absInCol];
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
        problems.push(`row ${rowNum}: max_abs_in must be a positive finite number or null`);
      }
    }
    if (absMmCol !== undefined && row[absMmCol] !== null && row[absMmCol] !== undefined) {
      const v = row[absMmCol];
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
        problems.push(`row ${rowNum}: max_abs_mm must be a positive finite number or null`);
      }
    }
    if (creepCol !== undefined && row[creepCol] !== null && row[creepCol] !== undefined) {
      const v = row[creepCol];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
        problems.push(`row ${rowNum}: creep_factor must be a nonnegative finite number or null`);
      }
    }
    if (editionCol !== undefined && row[editionCol] !== null && row[editionCol] !== undefined) {
      const v = row[editionCol];
      if (typeof v !== "string" || v.trim().length === 0) {
        problems.push(`row ${rowNum}: code_edition must be a non-empty string or null`);
      }
    }
    if (typeof app === "string" && app.trim() && typeof loadCase === "string" && VALID_LOAD_CASES.has(loadCase.trim())) {
      const ed = editionCol !== undefined && typeof row[editionCol] === "string" ? normalizeEdition(row[editionCol] as string) : "";
      const composite = `${app.trim().toLowerCase()}|${loadCase.trim()}|${ed}`;
      if (seenKeys.has(composite)) {
        problems.push(`row ${rowNum}: duplicate deflection criterion for (${app.trim()}, ${loadCase.trim()}${ed ? `, ${ed}` : ""})`);
      }
      seenKeys.add(composite);
    }
  });
  return problems;
}

function parseTableRows(table: LookupTable): readonly DeflectionLimitTableRow[] {
  const colIdx = columnIndexMap(table);
  const appCol = colIdx.get("member_application") as number;
  const caseCol = colIdx.get("load_case") as number;
  const ratioCol = colIdx.get("max_ratio_denominator") as number;
  const absInCol = colIdx.get("max_abs_in");
  const absMmCol = colIdx.get("max_abs_mm");
  const creepCol = colIdx.get("creep_factor");
  const editionCol = colIdx.get("code_edition");
  const notesCol = colIdx.get("notes");

  return table.rows.map((row) => {
    const absInRaw = absInCol !== undefined && typeof row[absInCol] === "number" ? (row[absInCol] as number) : null;
    const absMmRaw = absMmCol !== undefined && typeof row[absMmCol] === "number" ? (row[absMmCol] as number) / MM_PER_IN : null;
    const maxAbsIn = absInRaw !== null && absMmRaw !== null ? Math.min(absInRaw, absMmRaw) : (absInRaw ?? absMmRaw);
    return {
      memberApplication: String(row[appCol]).trim(),
      loadCase: String(row[caseCol]).trim() as ServiceabilityLoadCase,
      maxRatioDenominator: row[ratioCol] as number,
      maxAbsIn,
      creepFactor: creepCol !== undefined && typeof row[creepCol] === "number" ? (row[creepCol] as number) : null,
      codeEdition: editionCol !== undefined && typeof row[editionCol] === "string" ? String(row[editionCol]).trim() : null,
      notes: notesCol !== undefined && typeof row[notesCol] === "string" ? String(row[notesCol]).trim() : null,
    };
  });
}

function textValue(elements: Elements, el: BimElement, key: string): string | null {
  const raw = elementTypeValue(elements, el, key);
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function positiveNumberValue(elements: Elements, el: BimElement, key: string): number | null {
  const raw = elementTypeValue(elements, el, key);
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

function nonnegativeNumberValue(elements: Elements, el: BimElement, key: string): number | null {
  const raw = elementTypeValue(elements, el, key);
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

function lengthLimitToInches(value: number, unit: string): number | null {
  if (!isUnitCode(unit)) return null;
  if (!kindsOfUnit(unit).includes("length")) return null;
  return fromSI(toSI(value, unit as UnitCode), "in");
}

function tableCitationText(table: LookupTable): string {
  const parts = [table.citation.source];
  if (table.citation.edition) parts.push(table.citation.edition);
  if (table.citation.section) parts.push(table.citation.section);
  return parts.join(", ");
}

function hasExplicitServiceabilityInputs(elements: Elements, el: BimElement): boolean {
  return (
    textValue(elements, el, STRUCT_KEYS.serviceabilityApplication) !== null ||
    positiveNumberValue(elements, el, STRUCT_KEYS.relativeDeflectionLimit) !== null ||
    positiveNumberValue(elements, el, STRUCT_KEYS.absoluteDeflectionLimit) !== null ||
    nonnegativeNumberValue(elements, el, STRUCT_KEYS.serviceabilityCreepFactor) !== null
  );
}

/**
 * Evaluate one beam's serviceability against the shared policy context,
 * explicit member criteria, and `code_of_record.structural`.
 */
export function evaluateBeamServiceability(
  elements: Elements,
  el: BimElement,
  policy: PolicyContext | undefined,
  connectorToleranceMm = DEFAULT_SETTINGS.connectorToleranceMm,
): BeamServiceabilityEvaluation {
  const rawMark = textValue(elements, el, "mark") ?? el.id;
  const memberApplication = textValue(elements, el, STRUCT_KEYS.serviceabilityApplication);
  const tableResult = resolvePolicyLookupTable(policy, STRUCTURAL_DEFLECTION_LIMITS_SLOT, {
    validate: validateStructuralDeflectionTable,
  });
  const codeResult = resolvePolicyCodeOfRecord(policy, elements, STRUCTURAL_CODE_OF_RECORD_KEY);
  const codeOfRecord = codeResult.status === "recorded" ? codeResult.entry : null;
  const policyScopeKey = policy?.scopeKey ?? null;
  const policyRevision = policy?.revision ?? null;

  const resolvedTable = tableResult.status === "ok" ? tableResult.table : tableResult.status === "invalid_table" ? tableResult.table : undefined;
  const resolvedLayer: "project" | "firm" | null = tableResult.status === "ok" ? tableResult.layer : tableResult.status === "invalid_table" ? (tableResult.layer ?? null) : null;

  const base = {
    beamId: el.id,
    mark: rawMark,
    memberApplication,
    tableStatus: tableResult.status,
    tableName: resolvedTable ? resolvedTable.name : null,
    tableLayer: resolvedLayer,
    codeOfRecord,
    policyScopeKey,
    policyRevision,
  } as const;

  const unevaluated = (
    missingDataState: ServiceabilityMissingDataState,
    statusLabel: string,
    reason: string,
  ): BeamServiceabilityEvaluation => ({
    ...base,
    status: "unevaluated",
    missingDataState,
    statusLabel,
    reason,
    governing: null,
    checks: [],
  });

  // Explicit missing-data states are always reported distinctly and never pass silently.
  if (tableResult.status === "unavailable_library") {
    return unevaluated("unavailable_library", "Unevaluated (library unavailable)", tableResult.reason);
  }
  if (tableResult.status === "invalid_table") {
    return unevaluated("invalid_table", "Unevaluated (invalid deflection table)", tableResult.reason);
  }
  if (tableResult.status === "missing_table") {
    return unevaluated(
      "missing_table",
      "Unevaluated (missing deflection table)",
      `${tableResult.reason} Add a firm or project lookup_table in slot "${STRUCTURAL_DEFLECTION_LIMITS_SLOT}".`,
    );
  }

  const beamLoad = beamLoadMap(elements, connectorToleranceMm).get(el.id);
  if (!beamLoad || !beamLoad.loadCounted || (beamLoad.maxDeflection === undefined && beamLoad.maxLiveDeflection === undefined)) {
    return unevaluated(
      "missing_deflection_inputs",
      "Unevaluated (deflection inputs incomplete)",
      `Beam ${rawMark} has no modeled elastic deflection (status: ${beamLoad?.deflectionInputStatus ?? "Unavailable"}). Set elastic modulus (E), catalog/stated Ix, and gravity loads.`,
    );
  }

  if (!memberApplication) {
    return unevaluated(
      "missing_member_application",
      "Unevaluated (member application unset)",
      `Set ${STRUCT_KEYS.serviceabilityApplication} on beam ${rawMark} or its type to match ${tableResult.table.name}.`,
    );
  }

  const allRows = parseTableRows(tableResult.table);
  const usesCodeEdition = allRows.some((r) => r.codeEdition !== null);
  if (usesCodeEdition && codeResult.status !== "recorded") {
    return unevaluated(
      "missing_code_of_record",
      "Unevaluated (code of record unset)",
      `${tableResult.table.name} filters criteria by code_edition, but ${codeResult.reason}`,
    );
  }

  const matchingRows = allRows.filter((row) => {
    if (row.memberApplication.toLowerCase() !== memberApplication.toLowerCase()) return false;
    if (row.codeEdition !== null && codeOfRecord) {
      return editionMatches(row.codeEdition, codeOfRecord);
    }
    return true;
  });

  if (beamLoad.deflectionInputStatus === "Live incomplete") {
    return unevaluated(
      "missing_deflection_inputs", "Unevaluated (live load incomplete)",
      `Beam ${rawMark} is missing part of its live load. The known total cannot establish a serviceability result.`,
    );
  }
  const spanIn = to(beamLoad.span, "in");
  const totalIn = beamLoad.maxDeflection !== undefined ? to(beamLoad.maxDeflection, "in") : null;
  const liveIn = beamLoad.maxLiveDeflection !== undefined
    ? to(beamLoad.maxLiveDeflection, "in")
    : null;

  const memberCreep = nonnegativeNumberValue(elements, el, STRUCT_KEYS.serviceabilityCreepFactor);
  const isSteel = el.kind === "beam" && el.classId === "struct.beam_steel";
  const citation = tableCitationText(tableResult.table);
  const checks: ServiceabilityCriterionEvaluation[] = [];

  for (const row of matchingRows) {
    let actualIn: number | null = null;
    let creepUsed: number | null = null;
    if (row.loadCase === "live") {
      if (liveIn === null) {
        return unevaluated(
          "missing_deflection_inputs",
          "Unevaluated (live deflection incomplete)",
          `Beam ${rawMark} live-load deflection is ${beamLoad.deflectionInputStatus.toLowerCase()}, so the live-load serviceability criterion cannot be evaluated.`,
        );
      }
      actualIn = liveIn;
    } else if (row.loadCase === "total") {
      if (totalIn === null) {
        return unevaluated(
          "missing_deflection_inputs",
          "Unevaluated (total deflection unavailable)",
          `Beam ${rawMark} total-load deflection is unavailable.`,
        );
      }
      actualIn = totalIn;
    } else {
      // dead_plus_live: creep-aware serviceability deflection apply Kcr to dead load and retain live and equipment loads.
      const kcr = memberCreep ?? row.creepFactor ?? (isSteel ? 0 : null);
      if (kcr === null) {
        return unevaluated(
          "missing_creep_factor",
          "Unevaluated (creep factor Kcr unset)",
          `Beam ${rawMark} requires an explicit creep factor (${STRUCT_KEYS.serviceabilityCreepFactor} or table creep_factor) for dead_plus_live deflection.`,
        );
      }
      if (liveIn === null || totalIn === null) {
        return unevaluated(
          "missing_deflection_inputs",
          "Unevaluated (creep deflection inputs incomplete)",
          `Beam ${rawMark} needs both live and total elastic deflection to evaluate dead_plus_live serviceability.`,
        );
      }
      const combined = combinedBeamDeflection(elements as ModelState["elements"], beamLoad, { dead: kcr, live: 1, equipment: 1 });
      if (combined === undefined) {
        return unevaluated("missing_deflection_inputs", "Unevaluated (combined deflection unavailable)",
          `Beam ${rawMark} needs a complete gravity load combination for this criterion.`);
      }
      actualIn = to(combined, "in");
      creepUsed = kcr;
    }

    const ratioAllowableIn = spanIn / row.maxRatioDenominator;
    const allowableIn = row.maxAbsIn !== null ? Math.min(ratioAllowableIn, row.maxAbsIn) : ratioAllowableIn;
    const absGoverns = row.maxAbsIn !== null && row.maxAbsIn < ratioAllowableIn;
    const utilization = allowableIn > 0 ? actualIn / allowableIn : Number.POSITIVE_INFINITY;
    const loadLabel = row.loadCase === "live" ? "Live" : row.loadCase === "total" ? "Total" : `Kcr=${creepUsed} D + live + equipment`;
    const allowableLabel = absGoverns ? `${row.maxAbsIn?.toFixed(2)} in cap` : `L/${row.maxRatioDenominator}`;

    checks.push({
      loadCase: row.loadCase,
      actualDeflectionIn: actualIn,
      allowableDeflectionIn: allowableIn,
      actualRatio: formatRatio(spanIn, actualIn),
      allowableLabel,
      utilization,
      pass: utilization <= 1 + 1e-9,
      source: `${loadLabel} ${allowableLabel} (${tableResult.table.name}, ${tableResult.layer})`,
      citation,
      creepFactorUsed: creepUsed,
    });
  }

  // Applicable firm/project design limits (length limits on structural beams, e.g. project deflection cap).
  const limitResult = resolvePolicyDesignLimits(policy, {
    quantity: "length",
    discipline: "structure",
    elementClass: el.kind === "beam" ? el.classId : undefined,
  });
  const memberRel = positiveNumberValue(elements, el, STRUCT_KEYS.relativeDeflectionLimit);
  const memberAbsMm = positiveNumberValue(elements, el, STRUCT_KEYS.absoluteDeflectionLimit);
  const totalCap = limitResult.status === "ok" && limitResult.limits.some(({ limit }) => limit.band.max !== undefined);
  if ((memberRel !== null && liveIn === null) || ((totalCap || memberAbsMm !== null) && totalIn === null)) {
    return unevaluated("missing_deflection_inputs", "Unevaluated (deflection limit unchecked)",
      `Beam ${rawMark} lacks the deflection needed to check a member or design limit.`);
  }
  if (limitResult.status === "ok" && totalIn !== null) {
    for (const resolved of limitResult.limits) {
      if (resolved.limit.band.max === undefined) continue;
      const capIn = lengthLimitToInches(resolved.limit.band.max, resolved.limit.unit);
      if (capIn === null || !(capIn > 0)) continue;
      const utilization = totalIn / capIn;
      checks.push({
        loadCase: "total",
        actualDeflectionIn: totalIn,
        allowableDeflectionIn: capIn,
        actualRatio: formatRatio(spanIn, totalIn),
        allowableLabel: `${capIn.toFixed(2)} in (${resolved.limit.label})`,
        utilization,
        pass: utilization <= 1 + 1e-9,
        source: `${resolved.limit.label} (${resolved.layer} design limit)`,
        citation: resolved.limit.citation.source,
        creepFactorUsed: null,
      });
    }
  }

  // Explicit engineer-defined member criteria (struct.serviceability.relative_deflection_limit / absolute_deflection_limit).
  if (memberRel !== null && liveIn !== null) {
    const allowableIn = spanIn / memberRel;
    const utilization = liveIn / allowableIn;
    checks.push({
      loadCase: "live",
      actualDeflectionIn: liveIn,
      allowableDeflectionIn: allowableIn,
      actualRatio: formatRatio(spanIn, liveIn),
      allowableLabel: `L/${memberRel} (member)`,
      utilization,
      pass: utilization <= 1 + 1e-9,
      source: `Live L/${memberRel} (member setting)`,
      citation: null,
      creepFactorUsed: null,
    });
  }
  if (memberAbsMm !== null && totalIn !== null) {
    const allowableIn = memberAbsMm / MM_PER_IN;
    const utilization = totalIn / allowableIn;
    checks.push({
      loadCase: "total",
      actualDeflectionIn: totalIn,
      allowableDeflectionIn: allowableIn,
      actualRatio: formatRatio(spanIn, totalIn),
      allowableLabel: `${allowableIn.toFixed(2)} in (member)`,
      utilization,
      pass: utilization <= 1 + 1e-9,
      source: `Total ${allowableIn.toFixed(2)} in (member setting)`,
      citation: null,
      creepFactorUsed: null,
    });
  }

  if (checks.length === 0) {
    return unevaluated(
      "no_matching_criterion",
      "Unevaluated (no matching criterion)",
      `No row in "${tableResult.table.name}" matches member application "${memberApplication}"${codeOfRecord ? ` for ${codeOfRecord.instrument} ${codeOfRecord.edition}` : ""}.`,
    );
  }

  const governing = checks.reduce((worst, next) => (next.utilization > worst.utilization ? next : worst), checks[0] as ServiceabilityCriterionEvaluation);
  const allPass = checks.every((c) => c.pass);
  return {
    ...base,
    status: allPass ? "pass" : "fail",
    missingDataState: null,
    statusLabel: allPass ? "Pass" : "Fail",
    reason: null,
    governing,
    checks,
  };
}

/** Lint rule evaluating beam serviceability through the shared policy context. */
export function beamServiceabilityRule(packId: string): RuleDef {
  return {
    id: BEAM_SERVICEABILITY_RULE_ID,
    version: BEAM_SERVICEABILITY_RULE_VERSION,
    pack: packId,
    severity: "error",
    title: "Structural beam serviceability deflection check against firm/project policy criteria",
    scope: "element",
    kinds: ["beam"],
    reads: [...STRUCTURAL_SERVICEABILITY_READ_KINDS],
    policyDeps: STRUCTURAL_SERVICEABILITY_POLICY_DEPS,
    limits: `Simple spans with modeled dead, live and equipment loads. Snow and wind are outside this check. Firm/project lookup_table in slot "${STRUCTURAL_DEFLECTION_LIMITS_SLOT}", applicable design_limit records, and member struct.serviceability.* criteria.`,
    notChecked: {
      skips(model, el) {
        if (el.kind !== "beam") return false;
        const beamLoad = beamLoadMap(model.elements, model.settings.connectorToleranceMm).get(el.id);
        return Boolean(beamLoad?.loadCounted && !hasExplicitServiceabilityInputs(model.elements, el));
      },
      words(count) {
        return `${count} loaded beam${count === 1 ? "" : "s"} lack explicit serviceability application/criteria (set ${STRUCT_KEYS.serviceabilityApplication} and configure a ${STRUCTURAL_DEFLECTION_LIMITS_SLOT} policy table to check them).`;
      },
    },
    run(ctx, el) {
      if (el.kind !== "beam") return;
      const optedIn = hasExplicitServiceabilityInputs(ctx.model.elements, el);
      const tablePresent =
        ctx.policy?.availability === "ready" &&
        ((ctx.policy.lookupTables.project?.some((t) => t.slot === STRUCTURAL_DEFLECTION_LIMITS_SLOT) ?? false) ||
          (ctx.policy.lookupTables.firm?.some((t) => t.slot === STRUCTURAL_DEFLECTION_LIMITS_SLOT) ?? false) ||
          (ctx.policy.invalidLookupTables?.some((t) => t.slot === STRUCTURAL_DEFLECTION_LIMITS_SLOT) ?? false));
      // Only check beams that opted into serviceability or when the project/firm policy defines a deflection table.
      if (!optedIn && !tablePresent) return;

      const evalResult = evaluateBeamServiceability(ctx.model.elements, el, ctx.policy, ctx.model.settings.connectorToleranceMm);
      if (evalResult.status === "pass") return;

      const level = el.placement?.levelId ? ctx.model.elements[el.placement.levelId] : undefined;
      const levelName = level?.kind === "level" ? level.name : ctx.levelNameOf(el);
      const zMm = (level?.kind === "level" ? level.elevationMm : 0) + (el.placement?.kind === "line" ? el.placement.startOffsetMm : 0);
      const at = { level: levelName, x_ft: el.start.x / FT_MM, y_ft: el.start.y / FT_MM, z_ft: zMm / FT_MM };

      if (evalResult.status === "fail" && evalResult.governing) {
        const g = evalResult.governing;
        ctx.emit({
          rule: BEAM_SERVICEABILITY_RULE_ID,
          severity: "error",
          elementIds: [el.id],
          at,
          message: `Beam ${evalResult.mark} deflection ${g.actualDeflectionIn.toFixed(2)} in (${g.actualRatio}) exceeds ${g.allowableDeflectionIn.toFixed(2)} in (${g.allowableLabel}, util ${g.utilization.toFixed(2)}) — ${g.source}.`.slice(0, 220),
          fix: { tool: "bim_run_script", hint: "Increase beam stiffness (section Ix), shorten span, or review project serviceability criteria." },
        });
        return;
      }

      // Never pass silently when unevaluated (unavailable_library, missing_table, invalid_table, or missing inputs).
      ctx.emit({
        rule: BEAM_SERVICEABILITY_RULE_ID,
        severity: "warning",
        elementIds: [el.id],
        at,
        message: `Beam ${evalResult.mark} serviceability ${evalResult.statusLabel.toLowerCase()}: ${evalResult.reason ?? "missing criteria"}`.slice(0, 220),
        fix: { tool: "bim_run_script", hint: `Configure a valid firm/project lookup_table in slot "${STRUCTURAL_DEFLECTION_LIMITS_SLOT}" and set ${STRUCT_KEYS.serviceabilityApplication}.` },
      });
    },
  };
}

const serviceabilityReadInputSchema = z.strictObject({
  beamId: z.string().trim().min(1).max(200).optional(),
});

const refuse = (refused: string): PackRefusal => ({ refused });

export interface StructuralServiceabilityReadResult {
  readonly policyScopeKey: string | null;
  readonly policyRevision: string | null;
  readonly policyAvailability: "ready" | "unavailable" | "absent";
  readonly tableStatus: PolicyLookupTableResult["status"];
  readonly tableSlot: typeof STRUCTURAL_DEFLECTION_LIMITS_SLOT;
  readonly tableName: string | null;
  readonly tableLayer: "project" | "firm" | null;
  readonly tableCitation: string | null;
  readonly tableReason: string | null;
  readonly codeOfRecord: PolicyCodeOfRecordEntry | null;
  readonly beams: readonly BeamServiceabilityEvaluation[];
}

/** Read-only pack read (`ctx.read("structural.serviceability")`) using the host's shared PolicyContext. */
export const STRUCTURAL_SERVICEABILITY_READ: PackReadDef = {
  id: STRUCTURAL_SERVICEABILITY_READ_ID,
  label: "Structural: policy-driven beam serviceability deflection evaluation against firm/project lookup_table (struct.deflection_limits), design_limit, code_of_record.structural, and explicit member criteria. Never ships copyrighted tables and distinguishes unavailable_library, missing_table, and invalid_table.",
  run(model: ModelState, rawInput: unknown, scope?: PackReadScope): StructuralServiceabilityReadResult | PackRefusal {
    const parsed = serviceabilityReadInputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
      return refuse(`${STRUCTURAL_SERVICEABILITY_READ_ID} input is invalid: ${details}.`);
    }
    if (!scope) {
      return refuse("The host must confirm the model read scope before evaluating structural serviceability.");
    }
    const missing = missingLoadPathReadKinds(model.elements, scope, STRUCTURAL_SERVICEABILITY_READ_KINDS);
    if (missing.length > 0) {
      return refuse(
        `To evaluate structural serviceability, include ${missing.map((k) => `"${k}"`).join(", ")} in reads.kinds or set reads.all to true.`,
      );
    }

    const policy = scope.policy;
    const tableResult = resolvePolicyLookupTable(policy, STRUCTURAL_DEFLECTION_LIMITS_SLOT, {
      validate: validateStructuralDeflectionTable,
    });
    const codeResult = resolvePolicyCodeOfRecord(policy, model.elements, STRUCTURAL_CODE_OF_RECORD_KEY);

    const allBeams = elementsOfKind(model.elements, "beam");
    const requestedId = parsed.data.beamId;
    const targetBeams = requestedId ? allBeams.filter((b) => b.id === requestedId) : allBeams;
    if (requestedId && targetBeams.length === 0) {
      return refuse(`Beam "${requestedId}" was not found in this model.`);
    }

    const resolvedTable = tableResult.status === "ok" ? tableResult.table : tableResult.status === "invalid_table" ? tableResult.table : undefined;
    const resolvedLayer: "project" | "firm" | null = tableResult.status === "ok" ? tableResult.layer : tableResult.status === "invalid_table" ? (tableResult.layer ?? null) : null;

    return {
      policyScopeKey: policy?.scopeKey ?? null,
      policyRevision: policy?.revision ?? null,
      policyAvailability: policy ? policy.availability : "absent",
      tableStatus: tableResult.status,
      tableSlot: STRUCTURAL_DEFLECTION_LIMITS_SLOT,
      tableName: resolvedTable ? resolvedTable.name : null,
      tableLayer: resolvedLayer,
      tableCitation: tableResult.status === "ok" ? tableCitationText(tableResult.table) : null,
      tableReason: tableResult.status === "ok" ? null : tableResult.reason,
      codeOfRecord: codeResult.status === "recorded" ? codeResult.entry : null,
      beams: targetBeams.map((beam) =>
        evaluateBeamServiceability(model.elements, beam, policy, model.settings.connectorToleranceMm),
      ),
    };
  },
};
