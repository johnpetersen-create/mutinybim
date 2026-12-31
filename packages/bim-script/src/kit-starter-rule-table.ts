// SPDX-License-Identifier: Apache-2.0
import type { DocumentEvidenceAnchor, RecordLink } from "@permitzip/bim-kernel";
import type { ValueBasis } from "@permitzip/bim-kernel/basis";
import {
  resolveStarterRuleTable as kernelResolveStarterRuleTable,
  type ResolvedStarterRuleEntry,
  type StarterRuleEntry,
  type StarterRuleEntryBasis,
  type StarterRuleOverride,
  type StarterRuleProvenanceRow,
  type StarterRuleScalar,
  type StarterRuleTable,
  type StarterRuleTableHeader,
  type StarterRuleTableResolution,
  type StarterRuleUnitSystem,
} from "@permitzip/bim-kernel/policy";
import type { StarterRuleTableItem } from "@permitzip/bim-library";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { withWorkingEdits } from "./working";

export type {
  ResolvedStarterRuleEntry,
  StarterRuleEntry,
  StarterRuleEntryBasis,
  StarterRuleOverride,
  StarterRuleProvenanceRow,
  StarterRuleScalar,
  StarterRuleTable,
  StarterRuleTableHeader,
  StarterRuleTableItem,
  StarterRuleTableResolution,
  StarterRuleUnitSystem,
};

export interface ResolveStarterRuleTableSpec {
  readonly overrides?: Readonly<Record<string, StarterRuleOverride>>;
  readonly targetUnitSystem?: StarterRuleUnitSystem;
}

export interface StarterRuleSubjectSpec {
  readonly kind: "model" | "space" | "zone" | "element";
  readonly id?: string;
}

export interface ApplyStarterRuleTableSpec {
  readonly id?: string;
  readonly subject?: StarterRuleSubjectSpec;
  readonly overrides?: Readonly<Record<string, StarterRuleOverride>>;
  readonly targetUnitSystem?: StarterRuleUnitSystem;
  readonly decidedBy: string;
  readonly decidedAt?: string;
  readonly publicNote?: string;
  readonly links?: readonly RecordLink[];
  readonly evidence?: readonly DocumentEvidenceAnchor[];
  readonly elementIds?: readonly string[];
  /** Optional map of `{ [elementFieldKey]: ruleEntryKey }` to stamp per-field `ValueBasis` on `elementIds`. */
  readonly elementKeyMap?: Readonly<Record<string, string>>;
  readonly confidence?: "high" | "medium" | "low";
}

export interface ApplyStarterRuleTableResult {
  readonly determinationId: string;
  readonly resolution: StarterRuleTableResolution;
  readonly basisStampedElementIds: readonly string[];
  readonly basisWritesCount: number;
}

const RESOLVE_KEYS = knownOptionKeys<ResolveStarterRuleTableSpec>({
  overrides: true,
  targetUnitSystem: true,
});

const OVERRIDE_KEYS = knownOptionKeys<StarterRuleOverride>({
  value: true,
  unit: true,
  basis: true,
  source: true,
  note: true,
});

const SUBJECT_KEYS = knownOptionKeys<StarterRuleSubjectSpec>({
  kind: true,
  id: true,
});

const APPLY_KEYS = knownOptionKeys<ApplyStarterRuleTableSpec>({
  id: true,
  subject: true,
  overrides: true,
  targetUnitSystem: true,
  decidedBy: true,
  decidedAt: true,
  publicNote: true,
  links: true,
  evidence: true,
  elementIds: true,
  elementKeyMap: true,
  confidence: true,
});

const KNOWN_SUBJECT_KINDS = new Set<string>(["model", "space", "zone", "element"]);
const MAX_DETERMINATION_INPUTS = 50;
const MAX_STAMPED_ELEMENTS = 500;

function validateOverrideOptions(overrides: unknown, caller: string): void {
  if (overrides === undefined) return;
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new ScriptRunError(`${caller}: overrides must be an object keyed by rule entry key.`);
  }
  for (const [key, raw] of Object.entries(overrides)) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ScriptRunError(`${caller}: override for "${key}" must be an object with { value, basis?, source?, note?, unit? }.`);
    }
    assertKnownOptions(raw as Record<string, unknown>, OVERRIDE_KEYS, `${caller} override "${key}"`);
  }
}

function tableOverallBasis(resolution: StarterRuleTableResolution): ValueBasis {
  const rank = (maturity: string): number => {
    if (maturity === "assumed") return 1;
    if (maturity === "rule_of_thumb") return 2;
    return 3;
  };
  let weakest: ValueBasis | undefined;
  for (const entry of resolution.entries) {
    if (!weakest || rank(entry.valueBasis.maturity) < rank(weakest.maturity)) {
      weakest = entry.valueBasis;
    }
  }
  const maturity = weakest?.maturity ?? "selected";
  const confidence = weakest?.confidence ?? "high";
  const ref = `${resolution.table.key}@r${resolution.table.revision}: ${resolution.table.name}`.slice(0, 500);
  return { maturity, source: { kind: "person", ref }, confidence };
}

function buildReasoning(resolution: StarterRuleTableResolution): string {
  const parts: string[] = [
    `Applied firm starter rule table "${resolution.table.name}" (${resolution.table.key}, rev ${resolution.table.revision}, template ${resolution.table.templateKey}) with ${resolution.entries.length} resolved entries.`,
  ];
  if (resolution.overridesApplied.length > 0) {
    const details = resolution.entries
      .filter((e) => e.origin === "caller_override")
      .map((e) => `${e.key}=${String(e.value)}${e.unit ? ` ${e.unit}` : ""} (${e.source}${e.note ? `; ${e.note}` : ""})`)
      .join(", ");
    parts.push(`Caller overrides (${resolution.overridesApplied.length}): ${details}.`);
  } else {
    parts.push("No caller overrides applied; all values come from the reviewed firm table.");
  }
  if (resolution.unverifiedKeys.length > 0) {
    parts.push(`Entries requiring review (${resolution.unverifiedKeys.length}): ${resolution.unverifiedKeys.join(", ")}.`);
  } else {
    parts.push("All resolved entries are firm standards, code minimums, or owner-brief values.");
  }
  return parts.join(" ").slice(0, 2000);
}

/**
 * Read-only resolution of a firm's reviewed `StarterRuleTableItem` against optional
 * caller overrides and target unit system. Validates table and overrides fail-closed
 * and stages zero model edits.
 */
export function resolveStarterRuleTableHelper(
  _ctx: ScriptContext,
  table: StarterRuleTableItem | StarterRuleTable,
  spec?: ResolveStarterRuleTableSpec,
): StarterRuleTableResolution {
  if (spec !== undefined) {
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptRunError("documents.resolveStarterRuleTable: spec must be an object with { overrides?, targetUnitSystem? }.");
    }
    assertKnownOptions(spec, RESOLVE_KEYS, "documents.resolveStarterRuleTable");
    validateOverrideOptions(spec.overrides, "documents.resolveStarterRuleTable");
  }
  try {
    return kernelResolveStarterRuleTable(table, spec);
  } catch (err) {
    throw new ScriptRunError(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Resolves a firm's reviewed `StarterRuleTableItem`, stages a Storybook `determination`
 * pinning `libraryTemplateRef: { id, revision, contentHash? }`, and optionally stamps
 * `set_element_basis` onto target `elementIds` as one atomic previewable edit.
 */
export function applyStarterRuleTableHelper(
  ctx: ScriptContext,
  table: StarterRuleTableItem | StarterRuleTable,
  spec: ApplyStarterRuleTableSpec,
): ApplyStarterRuleTableResult {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("documents.applyStarterRuleTable: spec must be an object with { decidedBy, overrides?, subject?, ... }.");
  }
  assertKnownOptions(spec, APPLY_KEYS, "documents.applyStarterRuleTable");
  validateOverrideOptions(spec.overrides, "documents.applyStarterRuleTable");

  if (spec.subject !== undefined) {
    if (spec.subject === null || typeof spec.subject !== "object" || Array.isArray(spec.subject)) {
      throw new ScriptRunError('documents.applyStarterRuleTable: subject must be { kind: "model" | "space" | "zone" | "element", id? }.');
    }
    assertKnownOptions(spec.subject, SUBJECT_KEYS, "documents.applyStarterRuleTable subject");
    if (!KNOWN_SUBJECT_KINDS.has(spec.subject.kind)) {
      throw new ScriptRunError(`documents.applyStarterRuleTable: subject.kind "${String(spec.subject.kind)}" must be one of model, space, zone, element.`);
    }
  }
  const subject: StarterRuleSubjectSpec = spec.subject ?? { kind: "model" };
  if (["space", "zone", "element"].includes(subject.kind) && (typeof subject.id !== "string" || !subject.id.trim())) {
    throw new ScriptRunError(`documents.applyStarterRuleTable: subject with kind "${subject.kind}" requires a non-empty string id. Pass subject: { kind: "${subject.kind}", id: "..." }, or { kind: "model" } to record it for the whole model.`);
  }
  if (typeof spec.decidedBy !== "string" || !spec.decidedBy.trim()) {
    throw new ScriptRunError("documents.applyStarterRuleTable: decidedBy must be a non-empty string naming who applied this starter rule table.");
  }
  if (spec.confidence !== undefined && spec.confidence !== "high" && spec.confidence !== "medium" && spec.confidence !== "low") {
    throw new ScriptRunError('documents.applyStarterRuleTable: confidence must be "high", "medium", or "low".');
  }

  let elementIds: string[] = [];
  if (spec.elementIds !== undefined) {
    if (!Array.isArray(spec.elementIds)) {
      throw new ScriptRunError("documents.applyStarterRuleTable: elementIds must be an array of element ids.");
    }
    if (spec.elementIds.length > MAX_STAMPED_ELEMENTS) {
      throw new ScriptRunError(`documents.applyStarterRuleTable: elementIds has ${spec.elementIds.length} entries, exceeding the maximum of ${MAX_STAMPED_ELEMENTS}.`);
    }
    const seen = new Set<string>();
    for (const rawId of spec.elementIds) {
      if (typeof rawId !== "string" || !rawId.trim()) {
        throw new ScriptRunError("documents.applyStarterRuleTable: every entry in elementIds must be a non-empty string.");
      }
      const trimmed = rawId.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        elementIds.push(trimmed);
      }
    }
  }

  let keyMapEntries: [string, string][] = [];
  if (spec.elementKeyMap !== undefined) {
    if (spec.elementKeyMap === null || typeof spec.elementKeyMap !== "object" || Array.isArray(spec.elementKeyMap)) {
      throw new ScriptRunError("documents.applyStarterRuleTable: elementKeyMap must be an object mapping element field keys to starter rule keys.");
    }
    keyMapEntries = Object.entries(spec.elementKeyMap);
    if (keyMapEntries.length > 0 && elementIds.length === 0) {
      throw new ScriptRunError("documents.applyStarterRuleTable: elementKeyMap requires a non-empty elementIds list.");
    }
    for (const [fieldKey, ruleKey] of keyMapEntries) {
      if (!fieldKey.trim() || typeof ruleKey !== "string" || !ruleKey.trim()) {
        throw new ScriptRunError("documents.applyStarterRuleTable: elementKeyMap keys and rule keys must be non-empty strings.");
      }
    }
  }

  let resolution: StarterRuleTableResolution;
  try {
    resolution = kernelResolveStarterRuleTable(table, {
      ...(spec.overrides !== undefined ? { overrides: spec.overrides } : {}),
      ...(spec.targetUnitSystem !== undefined ? { targetUnitSystem: spec.targetUnitSystem } : {}),
    });
  } catch (err) {
    throw new ScriptRunError(err instanceof Error ? err.message : String(err));
  }

  for (const [fieldKey, ruleKey] of keyMapEntries) {
    if (!Object.hasOwn(resolution.basisByKey, ruleKey)) {
      throw new ScriptRunError(`documents.applyStarterRuleTable: elementKeyMap["${fieldKey}"] names rule key "${ruleKey}", which is not in starter rule table "${resolution.table.key}".`);
    }
  }

  const determinationId = spec.id?.trim() || ctx.id("det");
  const prioritized = [
    ...resolution.entries.filter((e) => e.origin === "caller_override"),
    ...resolution.entries.filter((e) => e.origin === "firm_table"),
  ].slice(0, MAX_DETERMINATION_INPUTS);

  const inputs = prioritized.map((entry) => ({
    key: entry.key,
    value: entry.value,
    ...(entry.unit ? { unit: entry.unit } : {}),
  }));

  const publicNote = (spec.publicNote?.trim() || resolution.summary).slice(0, 1000);
  const confidence = spec.confidence ?? (resolution.unverifiedKeys.length === 0 ? "high" : "medium");

  const normalizedSubject =
    subject.kind === "model"
      ? { kind: "model" as const }
      : { kind: subject.kind, id: (subject.id ?? "").trim() };

  const determinationCommand = {
    type: "record_determination" as const,
    determinationId,
    subject: normalizedSubject,
    key: resolution.table.key.slice(0, 120),
    title: resolution.table.name,
    value: resolution.summary.slice(0, 400),
    ...(inputs.length > 0 ? { inputs } : {}),
    reasoning: buildReasoning(resolution),
    publicNote,
    ...(spec.links && spec.links.length > 0 ? { links: [...spec.links] } : {}),
    ...(spec.evidence && spec.evidence.length > 0 ? { evidence: [...spec.evidence] } : {}),
    libraryTemplateRef: {
      id: resolution.table.id,
      revision: resolution.table.revision,
      ...(resolution.table.contentHash ? { contentHash: resolution.table.contentHash } : {}),
    },
    decidedBy: spec.decidedBy.trim(),
    ...(spec.decidedAt ? { decidedAt: spec.decidedAt } : {}),
    ...(resolution.table.edition ? { edition: resolution.table.edition } : {}),
    confidence,
  };

  let basisWritesCount = 0;
  const stageAll = () => {
    ctx.edit(determinationCommand);
    if (elementIds.length > 0) {
      if (keyMapEntries.length > 0) {
        for (const elementId of elementIds) {
          for (const [fieldKey, ruleKey] of keyMapEntries) {
            const basis = resolution.basisByKey[ruleKey];
            if (!basis) continue;
            ctx.edit({ type: "set_element_basis", elementId, key: fieldKey, basis });
            basisWritesCount += 1;
          }
        }
      } else {
        const overallBasis = tableOverallBasis(resolution);
        for (const elementId of elementIds) {
          ctx.edit({ type: "set_element_basis", elementId, basis: overallBasis });
          basisWritesCount += 1;
        }
      }
    }
  };

  if (elementIds.length > 0) {
    withWorkingEdits(ctx, "documents.applyStarterRuleTable", stageAll);
  } else {
    stageAll();
  }

  return {
    determinationId,
    resolution,
    basisStampedElementIds: elementIds,
    basisWritesCount,
  };
}
