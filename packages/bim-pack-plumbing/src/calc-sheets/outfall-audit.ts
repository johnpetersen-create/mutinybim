import { asElementId, recordedModelCode, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetCitation, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { outfallAuditAt } from "../drainage";

/**
 * Gravity outfall & backwater audit as a live calculation block:
 * evaluates every gravity drainage branch reaching the selected outfall
 * (slope toward outfall, invert clearance, per-branch fixture flood-level rim
 * vs. upstream manhole cover, and backwater valve isolation). Code citations
 * follow the model's adopted plumbing code determination (Code Study) rather
 * than hardcoding a single code book.
 */

export const OUTFALL_AUDIT_TEMPLATE_ID = "outfall_audit";

const MM_PER_FT = 304.8;
const roundFt = (mm: number) => Math.round((mm / MM_PER_FT) * 100) / 100;

/** The plumbing code the project's Code Study adopts (`code_of_record.plumbing`), as recorded; null when none is. */
export function adoptedPlumbingCode(model: Pick<ModelState, "elements">): { readonly code: string; readonly edition: string } | null {
  return recordedModelCode(model, "plumbing");
}

export function outfallAuditSpec(model: Pick<ModelState, "elements">, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const outfallId = request.subjectId;
  if (!outfallId) return { refused: "Pick the gravity outfall / sewer manhole this sheet audits" };
  const el = model.elements[outfallId];
  if (el?.kind !== "part") return { refused: "Gravity outfall audit needs a sewer manhole or gravity outfall part" };
  const audit = outfallAuditAt(model as ModelState, asElementId(outfallId));
  if (!audit.outfall) return { refused: `${el.mark || el.id} is not a gravity outfall / sewer connection` };

  const o = audit.outfall;
  const fixtureBranches = audit.branches.filter((b) => b.fixtureMark !== null);
  const fixtureList = fixtureBranches.flatMap((b) => (b.fixtureMark === null ? [] : [b.fixtureMark])).sort();

  let lowestInvertMm: number | null = null;
  for (const b of audit.branches) {
    if (b.downstreamInvertMm !== null && (lowestInvertMm === null || b.downstreamInvertMm < lowestInvertMm)) {
      lowestInvertMm = b.downstreamInvertMm;
    }
  }

  let lowestRimBranch: { readonly rimMm: number; readonly label: string } | null = null;
  for (const b of audit.branches) {
    if (b.floodRimMm === null) continue;
    const label = b.fixtureMark ? `${b.fixtureMark} (${b.levelName ?? "L1"})` : `${b.headSegmentId} (${b.levelName ?? "floor"})`;
    if (lowestRimBranch === null || b.floodRimMm < lowestRimBranch.rimMm) {
      lowestRimBranch = { rimMm: b.floodRimMm, label };
    }
  }

  const lowestFixtureBranch = fixtureBranches.reduce<typeof lowestRimBranch>((acc, b) => {
    if (b.floodRimMm === null) return acc;
    const label = `${b.fixtureMark} (${b.levelName ?? ""})`.trim();
    if (!acc || b.floodRimMm < acc.rimMm) return { rimMm: b.floodRimMm, label };
    return acc;
  }, null);
  const criticalRim = lowestFixtureBranch ?? lowestRimBranch;

  const inputs: CalcSheetInput[] = [
    {
      key: "sewer_invert",
      label: `${o.label} invert elevation`,
      unit: "ft",
      bind: o.invertMm !== null ? { from: "typed", value: roundFt(o.invertMm) } : { from: "field", subjectId: o.elementId, path: "param.sewer_invert" },
      basis: o.invertMm !== null ? "Verified gravity outfall invert" : "Missing — set sewer_invert on outfall",
    },
    {
      key: "sewer_rim",
      label: `${o.label} rim elevation`,
      unit: "ft",
      bind: o.rimMm !== null ? { from: "typed", value: roundFt(o.rimMm) } : { from: "field", subjectId: o.elementId, path: "param.sewer_rim" },
      basis: o.rimMm !== null ? "Next upstream manhole cover rim" : "Missing — set sewer_rim on outfall",
    },
    {
      key: "lowest_invert",
      label: "Arriving sewer invert",
      unit: "ft",
      bind: lowestInvertMm !== null ? { from: "typed", value: roundFt(lowestInvertMm) } : { from: "typed", value: 0 },
      basis: lowestInvertMm !== null ? `Lowest drain invert reaching ${o.label}` : "No connected gravity branches",
    },
    {
      key: "lowest_rim",
      label: "Lowest fixture flood-level rim",
      unit: "ft",
      bind: criticalRim !== null ? { from: "typed", value: roundFt(criticalRim.rimMm) } : { from: "typed", value: 0 },
      basis: criticalRim !== null ? `${criticalRim.label} — fixture flood-level rim` : "No fixtures connected",
    },
    {
      key: "branches",
      label: "Gravity branches audited",
      unit: "ea",
      bind: { from: "typed", value: audit.branches.length },
      basis: fixtureList.length > 0 ? `${fixtureList.length} fixtures (${fixtureList.join(", ")}); vents & cleanouts excluded` : `${audit.branches.length} open branch(es)`,
    },
    {
      key: "findings",
      label: "Open gravity / backwater findings",
      unit: "ea",
      bind: { from: "typed", value: audit.findings.length },
      basis: audit.findings.length === 0 ? "All branches slope down, clear invert, and satisfy backwater isolation" : audit.findings.map((f) => f.code).join(", "),
    },
  ];

  const adopted = adoptedPlumbingCode(model);
  const codeLabel = adopted
    ? adopted.edition && !adopted.code.includes(adopted.edition)
      ? `${adopted.code} ${adopted.edition}`
      : adopted.code
    : "Adopted plumbing code (Code Study)";
  const upperCode = adopted?.code.toUpperCase() ?? "";
  const citations: CalcSheetCitation[] = [
    {
      section: `Gravity drainage & backwater — ${codeLabel}`,
      note:
        upperCode.startsWith("IPC")
          ? "IPC 712.1 (subdrain invert clearance) & IPC 715.1 (backwater protection only for branches with flood-level rim below upstream manhole cover; above-rim branches bypass valve)."
          : upperCode.startsWith("UPC")
            ? "UPC 710.1 (backwater valve on fixtures with flood-level rim below next upstream manhole cover; above-rim branches discharge directly) & UPC 710.2 (ejectors below sewer invert)."
            : "Gravity branches must slope to outfall above invert; fixtures with flood-level rim below next upstream manhole rim require backwater protection while above-rim branches bypass the valve.",
    },
    {
      section: "Multi-branch traversal",
      note: `${audit.branches.length} gravity branch(es) audited on ${o.label}; vent piping and cleanout/VTR terminals excluded.`,
    },
  ];

  return {
    template: OUTFALL_AUDIT_TEMPLATE_ID,
    title: `Gravity outfall & backwater audit — ${o.label}`,
    inputs,
    lookups: [],
    steps: [
      { key: "invert_margin", label: "Invert clearance above outfall", formula: "{lowest_invert} - {sewer_invert}", unit: "ft" },
      { key: "rim_margin", label: "Flood-level rim above manhole cover", formula: "{lowest_rim} - {sewer_rim}", unit: "ft" },
      { key: "passes", label: "Outfall & backwater audit passes (1=yes, 0=no)", formula: "{findings} <= 0", unit: "1" },
    ],
    checks: [],
    citations,
    result: { key: "passes", label: "Outfall audit passes (1=yes, 0=no)" },
  };
}

export const OUTFALL_AUDIT_TEMPLATE: CalcSheetTemplateRow = {
  id: OUTFALL_AUDIT_TEMPLATE_ID,
  label: "Gravity outfall & backwater audit",
  discipline: "plumbing",
  subjectKinds: ["part"],
  build: (model, request) => outfallAuditSpec(model, request),
};
