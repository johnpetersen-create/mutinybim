import { elementsOfKind, loadPointSystemKind, pipeSegmentOf, runEndOf, type MepSystem, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetCitation, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ipcEdition, nominalLabel } from "@permitzip/bim-calc";
import { isUnknownDrainLoad, sizePipeSystem } from "../calc/plumbing/system-sizing";
import { adoptedPlumbingCode } from "./outfall-audit";

/**
 * Sanitary drain sizing as a live calculation block: what `plumbing.size_system`
 * finds on one drawn sanitary system, on the sheet beside its plan. Fixture
 * units at the outfall, the drains sized, the typical unit load points on the
 * system, the smallest drain needed below a water closet (3 in.: a drawn
 * fixture or a typical load point alike), and the drains that are level,
 * smaller than needed or beyond the sizing table at their slope, and what
 * could not be checked (a fixture with no fixture units, a drain that isn't a
 * listed pipe product, nothing sized at all). The block passes only when
 * every count is zero: unknown is never a pass.
 *
 * It sizes by the plumbing code the project's Code Study adopts and names
 * that code and edition. The code pack holds the 2021 IPC tables (also the
 * Virginia adoption), so it refuses a project with no plumbing code on
 * record, or one whose code those tables don't cover.
 *
 * Each drain is read at the table column its drawn slope meets (the kernel's
 * stored-point tolerance), so a drain laid at the nominal 1/8 or 1/4 in per
 * ft is not counted as beyond the table.
 */

export const SANITARY_SIZING_TEMPLATE_ID = "sanitary_sizing";

function systemOf(model: Pick<ModelState, "elements">, id: string): MepSystem | null {
  const el = model.elements[id];
  if (el?.kind === "mep_system") return el;
  const seg = pipeSegmentOf(model.elements, id);
  const sys = seg ? model.elements[seg.systemId] : undefined;
  return sys?.kind === "mep_system" ? sys : null;
}

export function sanitarySizingSpec(model: Pick<ModelState, "elements">, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  if (!request.subjectId) return { refused: "Pick the sanitary system this sheet sizes" };
  const system = systemOf(model, request.subjectId);
  if (!system || system.systemKind !== "sanitary") return { refused: "Sanitary drain sizing needs a sanitary pipe system" };
  const adopted = adoptedPlumbingCode(model);
  if (!adopted) return { refused: "Record the project's plumbing code in the Code Study first: this sheet sizes by the adopted code and names it" };
  const named = `${adopted.code} ${adopted.edition}`.trim();
  // Match a complete supported title. A separate edition must agree with any year in that title.
  const title = /^(?:(2021)\s+)?(IPC|International Plumbing Code|VPC|Virginia Plumbing Code)(?:\s+(2021))?$/i.exec(adopted.code);
  const virginia = title?.[2]?.toUpperCase().startsWith("V") ?? false;
  const edition = adopted.edition || title?.[1] || title?.[3];
  if (!title || edition !== "2021" || (title[1] && title[3])) {
    return { refused: `This project's plumbing code is ${adopted.edition && !adopted.code.includes(adopted.edition) ? named : adopted.code}; this sheet holds the 2021 IPC drain tables only, so it can't size by that code` };
  }
  const codeLabel = adopted.edition && !adopted.code.includes(adopted.edition) ? named : adopted.code;
  const outcome = sizePipeSystem(model as ModelState, system.id, ipcEdition("2021", { code: virginia ? "VPC" : "IPC", libraryText: virginia }));
  if (!outcome.ok) return { refused: outcome.reason };
  const sizing = outcome.sizing;

  const segments = new Set(elementsOfKind(model.elements, "run_segment").filter((s) => s.systemId === system.id).map((s) => s.id as string));
  const typical = elementsOfKind(model.elements, "load_point").filter((lp) => {
    const at = lp.templateKey ? runEndOf(lp) : null;
    return at !== null && at !== undefined && segments.has(at.elementId) && loadPointSystemKind(model.elements, lp) === "sanitary";
  });
  const belowCloset = sizing.proposals.filter((p) => p.belowWaterCloset);
  const smallestBelowCloset = belowCloset.length > 0 ? Math.min(...belowCloset.map((p) => p.proposedIn)) : 0;
  const undersized = sizing.findings.filter((f) => f.code === "undersized_pipe");
  const level = sizing.findings.filter((f) => f.code === "level_drain" && f.severity === "error");
  const beyond = sizing.findings.filter((f) => f.code === "no_size_fits" && f.severity === "error");
  // Not checked: a load the walk couldn't read (an outfall receives, it isn't a load), a drain left unsized, or nothing sized at all.
  const unknownLoads = sizing.findings.filter((f) => isUnknownDrainLoad(model, f));
  const unsized = sizing.findings.filter((f) => f.severity === "warning" && (f.code === "no_size_fits" || f.code === "not_sized_here"));
  const notChecked = unknownLoads.length + unsized.length + (sizing.proposals.length === 0 ? 1 : 0);
  const notCheckedBasis = [
    unknownLoads.length > 0 ? `${unknownLoads.length} load(s) unread` : "",
    unsized.length > 0 ? `${unsized.length} drain(s) not sized` : "",
    sizing.proposals.length === 0 ? "no drain was sized" : "",
  ].filter((t) => t !== "");
  const names = (ids: readonly (string | null)[]) => ids.filter((id): id is string => id !== null).slice(0, 4).join(", ");

  const inputs: CalcSheetInput[] = [
    { key: "dfu", label: "Drainage fixture units at the outfall", unit: "DFU", bind: { from: "typed", value: sizing.totalLoad }, basis: "Fixtures and typical unit load points" },
    { key: "drains", label: "Drains sized", unit: "ea", bind: { from: "typed", value: sizing.proposals.length }, basis: "Each at the column its drawn slope meets" },
    {
      key: "typical_units",
      label: "Typical unit load points on this system",
      unit: "ea",
      bind: { from: "typed", value: typical.length },
      basis: typical.length > 0 ? typical.map((lp) => `${lp.mark || lp.id} (${lp.templateKey})`).slice(0, 4).join(", ") : "None connected",
    },
    {
      key: "min_below_wc",
      label: "Smallest drain needed below a water closet",
      unit: "in",
      bind: { from: "typed", value: smallestBelowCloset },
      basis: belowCloset.length > 0 ? `${belowCloset.length} drains carry one: ${nominalLabel(smallestBelowCloset)} in. least` : "No sized drain carries a water closet",
    },
    { key: "undersized", label: "Drains smaller than needed", unit: "ea", bind: { from: "typed", value: undersized.length }, basis: undersized.length > 0 ? names(undersized.map((f) => f.elementId)) : "None" },
    { key: "level_drains", label: "Level drains without fall", unit: "ea", bind: { from: "typed", value: level.length }, basis: level.length > 0 ? names(level.map((f) => f.elementId)) : "None" },
    { key: "beyond_table", label: "Drains beyond the sizing table at their slope", unit: "ea", bind: { from: "typed", value: beyond.length }, basis: beyond.length > 0 ? names(beyond.map((f) => f.elementId)) : "None" },
    { key: "not_checked", label: "Loads or drains not checked", unit: "ea", bind: { from: "typed", value: notChecked }, basis: notChecked > 0 ? `${notCheckedBasis.join("; ")}: ${names([...unknownLoads, ...unsized].map((f) => f.elementId)) || system.name}` : "None" },
  ];

  const citations: CalcSheetCitation[] = [
    { section: `${codeLabel}: Tables 710.1(1) and 710.1(2); 704.1 and 704.2`, note: "A drawn slope reads the table column it meets. A stack is sized by its total and by the most entering one branch interval. 3 in. least below a water closet, drawn or in a typical unit." },
  ];

  return {
    template: SANITARY_SIZING_TEMPLATE_ID,
    title: `Sanitary drain sizing: ${system.name}`,
    inputs,
    lookups: [],
    steps: [
      { key: "passes", label: "Sanitary sizing passes (1=yes, 0=no)", formula: "{undersized} + {level_drains} + {beyond_table} + {not_checked} <= 0", unit: "1" },
    ],
    checks: [],
    citations,
    result: { key: "passes", label: "Sanitary sizing passes (1=yes, 0=no)" },
  };
}

export const SANITARY_SIZING_TEMPLATE: CalcSheetTemplateRow = {
  id: SANITARY_SIZING_TEMPLATE_ID,
  label: "Sanitary drain sizing",
  discipline: "plumbing",
  subjectKinds: ["mep_system"],
  build: (model, request) => sanitarySizingSpec(model, request),
};
