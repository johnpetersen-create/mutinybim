// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, RuleDef } from "@permitzip/bim-pack/runtime";
import type { ClassPlanGraphicsRow } from "@permitzip/bim-kernel";
import { printableCalcText as print } from "../calc-words";
import { readWoodDesignRecord, woodDesignRecords } from "../wood-design/design-record";
import { adoptedValues, copiedValuesIn, isMemberCatalog, memberValuesIssue, MEMBER_CATALOG_CLASS, readMemberCatalog, type MemberCatalogIssue } from "./member-catalog";
import type { MemberValueSet } from "../wood-member/member-material";
import type { HoleTable } from "./hole-rules";

/** Who uses a wood member catalog, the sheet that prints it, and the check that reads it. */

type Elements = Readonly<Record<string, BimElement>>;
export interface MemberCatalogUse { readonly design: string; readonly framing: string; readonly member: string; readonly record: string; readonly status: string; readonly issue: MemberCatalogIssue | null }

/** The saved wood designs that hold a copy of this catalog's records, and whether the copy still is the record. */
export function memberCatalogUses(elements: Elements, catalogId: string): MemberCatalogUse[] {
  return woodDesignRecords(elements).flatMap((r) => {
    const seen = new Set<string>();
    return copiedValuesIn(r.input).flatMap(({ set, from }) => {
      if (from?.catalog !== catalogId || seen.has(from.record)) return [];
      seen.add(from.record);
      return [{ design: r.id, framing: r.framingId, member: r.memberKey ?? r.openingId ?? "studs", record: from.record, status: r.status, issue: memberValuesIssue(elements, set) }];
    });
  });
}

/** What a value set states, in words: the design values, or an I-joist's resistances. */
export function memberValueWords(set: MemberValueSet): string {
  if (set.family === "i_joist") return `Depth (in.) ${set.depth_in}: Mr ${set.moment_ftlb} ft-lb, Vr ${set.shear_lb} lb, EI ${set.ei_lb_in2} lb-in2, K ${set.shear_stiffness_lb} lb; end reaction ${set.end_reactions.map((r) => `${r.lb} lb on bearing (in.) ${r.bearing_in}${r.web_stiffeners ? " with stiffeners" : ""}`).join(", ")}`;
  if (set.family === "glulam") return `Fbx+ ${set.fbx_pos_psi}, ${set.fbx_neg_psi === undefined ? "Fbx- not given" : `Fbx- ${set.fbx_neg_psi}`}, Fvx ${set.fvx_psi}, Fc-perp,x ${set.fc_perp_x_psi}, Ex ${set.ex_psi}, Ex,min ${set.ex_min_psi} psi`;
  return `Fb ${set.fb_psi}, Fv ${set.fv_psi}, Fc ${set.fc_psi}, Fc-perp ${set.fc_perp_psi}, E ${set.e_psi}, Emin ${set.emin_psi} psi`;
}
const sizeWords = (set: MemberValueSet): string =>
  set.family === "sawn_lumber" ? Object.keys(set.size_factors).join(", ") : set.family === "glulam" ? "as ordered" : set.family === "i_joist" ? `${set.depth_in} x ${set.flange_width_in}` : `${set.thicknesses_in.join(", ")} by ${Object.keys(set.volume_factors).join(", ")}`;
const holeRow = (name: string, t: HoleTable, r: HoleTable["rows"][number]): string[] => [
  print(name), r.depthIn === undefined ? "all" : `${r.depthIn}`, r.shape, r.shape === "rectangular" ? `${r.maxHeightIn} high x ${r.maxWidthIn ?? "?"}` : `${r.maxHeightIn}`,
  `${r.minFromSupportIn}, ${t.measuredFrom.replace("_", " ")} to ${t.measuredTo.replace("_", " ")}`, r.maxSpanFt === undefined ? "any" : `${r.maxSpanFt}`,
  [t.minSpacing.inches === undefined ? "" : `${t.minSpacing.inches}`, t.minSpacing.timesLarger === undefined ? "" : `${t.minSpacing.timesLarger} x the larger hole`].filter(Boolean).join(" and "), print(r.zone ?? "-"),
];

export const MEMBER_CATALOG_SHEET_ID = "struct.wood_member_catalog";
const HOW = { typed_from_document: "typed from the document by the engineer", file_from_maker: "a file the maker supplied", licensed_dataset: "a licensed dataset" } as const;

export function memberCatalogSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!el || !isMemberCatalog(el)) return { refused: "Pick a wood member catalog for this block." };
  const { catalog, problems } = readMemberCatalog(el);
  if (!catalog) return { refused: `Wood member catalog ${el.id} can't be read: ${problems.join("; ")}.` };
  const { source } = catalog;
  const records = Object.entries(catalog.records).sort(([a], [b]) => a.localeCompare(b));
  const uses = memberCatalogUses(model.elements, el.id);
  const holes = records.flatMap(([name, r]) => { const t = r.holes; return t ? t.rows.map((row) => holeRow(name, t, row)) : []; });
  return {
    template: MEMBER_CATALOG_SHEET_ID,
    title: `Wood member catalog ${el.id}: ${print(source.maker)}, ${print(source.document)}, ${print(source.revision)}`,
    inputs: [{ key: "records", label: "Records entered", unit: "1", bind: { from: "typed", value: records.length }, basis: HOW[source.obtained.how] }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: `${print(source.document)}, ${print(source.revision)}`, note: `Values are as entered: ${print(source.obtained.statement)}.${source.validUntil ? ` The document gives ${print(source.validUntil)} as its last date.` : ""}${source.supersededBy ? ` SUPERSEDED BY ${print(source.supersededBy)}.` : ""} Compare them with the document itself.` },
      { section: "Use", note: "A design uses a copy of a record. A new revision changes no saved design: it marks each one that used the older record." },
    ],
    sections: [
      { title: "Records (as entered)", headers: ["Record", "Family", "Values", "Sizes, in.", "Limitations", "Table", "Compared"], rows: records.map(([name, r]) => {
        const set = adoptedValues(el.id, catalog, name);
        return [print(name), r.values.family.replace("_", " "), set ? print(memberValueWords(set)) : "-", set ? print(sizeWords(set)) : "-", print((r.limitations ?? []).join("; ") || "none stated"), print(r.table), r.verification.status === "compared_with_document" ? r.verification.on : "NOT COMPARED"];
      }) },
      ...(holes.length ? [{ title: "Holes the maker allows, in. (as entered)", headers: ["Record", "Depth", "Shape", "Largest", "From a support", "Span up to, ft", "Between holes", "Zone"], rows: holes }] : []),
      { title: "Saved designs that used it", headers: ["Design", "Member", "Record", "Design status", "Against this catalog"], rows: uses.length ? uses.map((u) => [u.design, print(u.member), print(u.record), u.issue?.stale ? `STALE, was ${u.status}` : u.status, print(u.issue?.message ?? "same as the record")]) : [["none", "-", "-", "-", "-"]] },
    ],
    result: { key: "records", label: "Records entered (a transcription, not a rating by this program)" },
  };
}
export const MEMBER_CATALOG_SHEET: CalcSheetTemplateRow = { id: MEMBER_CATALOG_SHEET_ID, label: "Wood member catalog records and uses", discipline: "structure", subjectKinds: ["component"], build: (model, request) => memberCatalogSheetSpec(model, request) };
export const MEMBER_CATALOG_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: MEMBER_CATALOG_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isMemberCatalog(el)) return false;
    out.add(el.id);
    for (const u of memberCatalogUses(elements, id)) { const design = elements[u.design]; if (design) out.add(design.id); }
    return true;
  },
  couldRead: (elements, id, candidate) => isMemberCatalog(elements[id]) && readWoodDesignRecord(candidate) !== null,
};

/**
 * `struct.wood_member_catalog_review`: a catalog that can't be read, or one a newer document replaces. What that means
 * for each saved design is `struct.wood_design_review`'s to say, at the design.
 */
export const MEMBER_CATALOG_REVIEW_RULE_ID = "struct.wood_member_catalog_review";
export const memberCatalogReviewRule = (pack: string): RuleDef => ({
  id: MEMBER_CATALOG_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Wood member catalog that can't be read, or whose document is superseded",
  scope: "element", kinds: ["component"], dependencyIds: () => [],
  limits: "Reads what was entered. It can't tell a wrong value from a right one, or whether a newer document exists.",
  run(ctx, el) {
    if (!isMemberCatalog(el)) return;
    const { catalog, problems } = readMemberCatalog(el);
    const p = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
    const emit = (subject: string, severity: "error" | "warning", message: string) => ctx.emit({
      rule: MEMBER_CATALOG_REVIEW_RULE_ID, severity, elementIds: [el.id], subject, at: { level: p?.levelId ?? "", x_ft: (p?.position.x ?? 0) / 304.8, y_ft: (p?.position.y ?? 0) / 304.8, z_ft: 0 }, message: message.slice(0, 160),
      fix: { tool: "bim_run_script", hint: "Compare the new document with structural.woodProductChanges, then write it with structural.woodProductCatalog" },
    });
    if (!catalog) emit("unreadable", "error", `Wood member catalog ${el.id} can't be read: ${problems[0] ?? "nothing is stated"}.`);
    else if (catalog.source.supersededBy) emit("superseded", "warning", `Wood member catalog ${el.id}: ${catalog.source.document} (${catalog.source.revision}) is superseded by ${catalog.source.supersededBy}.`);
  },
});

/** A catalog is a record, not a thing in the building: no plan draws it. */
export const MEMBER_CATALOG_PLAN_GRAPHICS: ClassPlanGraphicsRow = { classId: MEMBER_CATALOG_CLASS, label: "Wood member catalog", planGraphics: () => [] };
