// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { activePackSet, withDefaultModelStatePacks, type PackSet } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, isNotChecked, LintEngine, type Finding } from "@permitzip/bim-lint";
import type { BlockDependencyDef, PackRefusal, RuleDef } from "@permitzip/bim-pack/runtime";
import { DECK_RULES } from "./decks";
import { ENERGY_REMODEL_RULES } from "./energy-remodel";
import { auditWithExtractedBase, ENVELOPE_THERMAL_CHECK_RULE, UA_AUDIT_CACHE_KEY } from "./energy-remodel/energy";
import { RESIDENTIAL_LINT, RESIDENTIAL_SCREENING_SHEET_ID } from "./ids";
import { INTERIOR_RULES } from "./interiors";
import { ROOF_FOUNDATION_RULES } from "./roofing-foundation";
import { ENVELOPE_LINT_RULES } from "./rules/envelope-rules";
import { IRC_LINT_RULES } from "./rules/irc-rules";
import { additionalReads, sheetDependency, sheetReads } from "./sheet-reads";

export { RESIDENTIAL_SCREENING_SHEET_ID };
export const RESIDENTIAL_RULES = [
  ...ENVELOPE_LINT_RULES, ...IRC_LINT_RULES, ...DECK_RULES, ...INTERIOR_RULES, ...ROOF_FOUNDATION_RULES, ...ENERGY_REMODEL_RULES,
];

const statuses = ["pass", "warning", "error", "not checked"] as const;

function incomplete(finding: Finding) {
  if (isNotChecked(finding) || finding.severity === "info") return true;
  // Missing clear openings and approach dimensions are themselves warnings.
  if (finding.rule === RESIDENTIAL_LINT.egressWindow || finding.rule === RESIDENTIAL_LINT.safetyGlazing) return false;
  return finding.severity === "warning" && /\b(?:not checked|unstated)\b/i.test(finding.message);
}

function statusOf(findings: readonly Finding[], count: number): typeof statuses[number] {
  // A failed check is reported as a warning by the engine. Actual warnings
  // (including unstated egress and glazing inputs) still count as warnings.
  if (findings.some((f) => !incomplete(f) && f.severity === "error")) return "error";
  if (findings.some((f) => !incomplete(f) && f.severity === "warning")) return "warning";
  return findings.length || !count ? "not checked" : "pass";
}

function screen(model: ModelState): CalcSheetSpec {
  const { audit, effectiveSnapshot: snapshot } = auditWithExtractedBase(model, false);
  const skipped = new Map<string, number>();
  const targets = new Map<string, number>();
  const rules = RESIDENTIAL_RULES.map((rule): RuleDef => ({
    ...rule,
    run(ctx, el) {
      if (rule === ENVELOPE_THERMAL_CHECK_RULE) ctx.once(UA_AUDIT_CACHE_KEY, () => audit);
      rule.run(ctx, el, (outcome?: "unchecked") => {
        const counts = outcome === "unchecked" ? skipped : targets;
        counts.set(rule.id, (counts.get(rule.id) ?? 0) + 1);
      });
    },
  }));
  const engine = new LintEngine(rules);
  engine.build(model);
  const enabled = new Set(engine.availability(DEFAULT_LINT_CONFIG).filter((row) => row.available).map((row) => row.rule));
  const findings = engine.check({ config: DEFAULT_LINT_CONFIG });
  const rows = rules.map(({ id }) => {
    const count = targets.get(id) ?? 0;
    const unchecked = skipped.get(id) ?? 0;
    const found = findings.filter((f) => f.rule === id);
    const status = enabled.has(id) ? statusOf(found, unchecked ? 0 : count) : "not checked";
    const scope = !enabled.has(id) ? "Disabled" : found.some(isNotChecked) ? "Check failed"
      : unchecked ? `${count} checked, ${unchecked} unchecked`
      : found.some(incomplete) ? "Incomplete check"
      : !count ? "No applicable subjects" : `${count} subject${count === 1 ? "" : "s"}`;
    return [id, status, String(found.length), scope];
  });

  const metric = unitSystemOf(model) === "metric";
  const ua = (value: number) => (metric ? value * 0.527528 : value).toFixed(2);
  const reasonText = (id: string, reason: string) => {
    const detail = reason.replace(`Recorded Total UA tradeoff determination ${id} `, "");
    // The audit reports failing values in its study units. The current totals
    // above already use the drawing units.
    if (metric && detail.includes("Btu/")) return detail.split(" (")[0] ?? detail;
    if (metric && detail.startsWith("states proposed UA")) return "Recorded proposed UA exceeds the reference.";
    if (metric && detail.startsWith("states UA totals")) return "Recorded totals differ from the current model.";
    return detail;
  };
  const { thresholds } = snapshot;
  return {
    template: RESIDENTIAL_SCREENING_SHEET_ID,
    title: "Residential energy and IRC screening",
    reads: sheetReads(model.elements),
    inputs: statuses.map((status) => ({
      key: status.replace(" ", "_"), label: status.charAt(0).toUpperCase() + status.slice(1), unit: "1",
      bind: { from: "typed", value: rows.filter((row) => row[1] === status).length }, basis: `of ${rows.length} rules`,
    })),
    lookups: [], steps: [], checks: [],
    sections: [
      {
        title: "Energy envelope", headers: ["Input", "Model"],
        rows: [
          ["Climate zone", snapshot.governingClimateZone ?? "not stated"],
          ["Provision set", thresholds.provisionSetId],
          ["Provision", thresholds.provisionLabel],
          ["Jurisdiction", thresholds.jurisdictionMatched ?? "not stated"],
          ...thresholds.notes.map((note) => ["Provision note", note]),
          ...(snapshot.hasConflictingClimateDeterminations || snapshot.climateZones.length > 1
            ? [["Conflicting climate zones", snapshot.climateZones.join(", ")]] : []),
          ["SHA-384 fingerprint", audit.fingerprintStatus],
          ["Recorded UA pass", audit.uaPassed ? "Yes" : "No"],
          ["Missing thermal data", String(snapshot.missingThermalIds.length)],
          ["Unchecked slab edges", String(snapshot.uncheckedSlabEdgeIds.length)],
          ["Overlapping cuts", String(snapshot.overlappingHostIds.length)],
        ],
      },
      {
        title: "Total UA", headers: ["Proposed", "Reference", "Unit", "Envelope"],
        rows: [[ua(snapshot.totalUaProposed), ua(snapshot.totalUaReference), metric ? "W/K" : "Btu/(h*degF)",
          snapshot.complete ? "Complete" : "Incomplete"]],
      },
      {
        title: "Invalid determinations", headers: ["Record", "Reason"],
        rows: [...audit.invalidByRecordId].map(([id, reason]) => [id, reasonText(id, reason)]),
      },
      { title: "Residential screening", headers: ["Rule", "Status", "Findings", "Scope/Notes"], rows },
    ],
    citations: [{ section: "Screening check only. Compare against local amendments and product instructions." }],
    result: { key: "pass", label: "Rules that passed" },
  };
}

let drawingScreening = false;
const memo = new WeakMap<ModelState, { packs: PackSet; spec: CalcSheetSpec }>();

export function residentialScreeningSheetSpec(model: ModelState, request: CalcSheetBuildRequest = {}): CalcSheetSpec | PackRefusal {
  if (model.partialRead) return { refused: "Residential screening needs the whole model. Set reads: { all: true }." };
  if (request.subjectId !== undefined && !isLiveElement(model.elements[request.subjectId])) {
    return { refused: "The selected screening subject is missing or deleted." };
  }
  if (drawingScreening) return { refused: "Residential screening is already running." };
  drawingScreening = true;
  try {
    return withDefaultModelStatePacks(model, () => {
      const packs = activePackSet();
      const cached = memo.get(model);
      if (cached?.packs === packs) return cached.spec;
      const spec = screen(model);
      memo.set(model, { packs, spec });
      return spec;
    });
  } finally {
    drawingScreening = false;
  }
}

export const RESIDENTIAL_SCREENING_SHEET: CalcSheetTemplateRow = {
  id: RESIDENTIAL_SCREENING_SHEET_ID, label: "Residential energy and IRC screening",
  discipline: "architecture", build: residentialScreeningSheetSpec, additionalReads,
};
export const RESIDENTIAL_SCREENING_BLOCK_DEPENDENCY: BlockDependencyDef = sheetDependency(RESIDENTIAL_SCREENING_SHEET_ID);
