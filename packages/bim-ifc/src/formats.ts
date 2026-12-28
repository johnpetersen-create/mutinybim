import { typicalOfGroup, type BimElement } from "@permitzip/bim-kernel";
import { ExportTargetError, exportRecordEvidenceIds, registerBuiltinExportTarget, registerBuiltinImportSource, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput, type ImportSourceDef } from "@permitzip/bim-kernel/formats";
import { IFC4_ARCHITECTURE_SCHEMA, Ifc4ArchitectureRefusal } from "./schema-ifc4-architecture";
import { IFC_SCHEMA, exportIfc4Architecture, IfcSelectionIdentityError, IfcSelectionShapeError, exportIfc, exportIfcSelection, legacySlabLevels, skippedKinds, type IfcExportReport } from "./export";
import { readIfcSource } from "./import";
import { BCF_EXPORT_TARGET } from "./bcf";

/**
 * IFC on the kernel's format points (round 11 C11): the first reader on
 * `IMPORT_SOURCE_POINT` and the first writer on `EXPORT_TARGET_POINT`. Both
 * call the existing reader and writer, so a file read or a whole model written
 * through a point is exactly what `readIfcSource` / `exportIfc` give. An
 * `elements` scope writes only the chosen slabs and run segments, with their
 * storeys and the site context.
 */

const STEP_HEADER = /^\uFEFF?\s*ISO-10303-21\s*;/;

export const IFC_IMPORT_SOURCE: ImportSourceDef = {
  id: "ifc",
  label: "IFC",
  extensions: [".ifc"],
  landsIn: ["proposal", "external_author"],
  detect: (head: string) => STEP_HEADER.test(head) && /FILE_SCHEMA\s*\(\s*\(\s*'IFC/i.test(head),
  read: readIfcSource,
};

export interface IfcTargetOutput extends ExportTargetOutput {
  readonly report: IfcExportReport<typeof IFC_SCHEMA | typeof IFC4_ARCHITECTURE_SCHEMA>;
}

/** The kinds an `elements` scope can name, for now. */
const SELECTABLE_KINDS: ReadonlySet<BimElement["kind"]> = new Set(["slab", "run_segment"]);

/**
 * The exact records an `elements` scope writes: each chosen product and its level, checked before anything is
 * written. A level can hold other buildings; it gives the chosen product its storey but never adds products.
 */
function selectedRecords({ model, scope }: Pick<ExportTargetInput, "model" | "scope">): BimElement[] | undefined {
  if (scope.kind === "model") return undefined;
  if (scope.kind !== "elements" || scope.ids.length === 0) throw new ExportTargetError("Select one or more slab or run segment ids for IFC. Nothing was written.");
  const records = new Map<string, BimElement>();
  let legacyLevel: ReturnType<typeof legacySlabLevels> | undefined;
  for (const id of scope.ids) {
    const el = model.elements[id];
    if (!el || el.id !== id || !SELECTABLE_KINDS.has(el.kind)) {
      throw new ExportTargetError(`IFC can write chosen slabs and run segments only, for now. "${id}" is not one. Nothing was written.`);
    }
    if (typicalOfGroup(model.elements, el.groupId)) {
      throw new ExportTargetError(`"${id}" is a copy inside a repeated group. Choose the group's own slab or segment, or export the whole model. Nothing was written.`);
    }
    // An explicit but stale placement must still fail, even if the partition names a valid floor.
    const levelId = el.kind === "slab" && el.placement === undefined
      ? (legacyLevel ??= legacySlabLevels(model))(el)
      : el.kind === "slab" ? el.placement?.levelId : el.kind === "run_segment" ? el.levelId : undefined;
    const level = levelId ? model.elements[levelId] : undefined;
    if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) {
      throw new ExportTargetError(`"${id}" has no valid level. Put it on a level, then export again. Nothing was written.`);
    }
    records.set(level.id, level);
    records.set(id, el);
  }
  return [...records.values()];
}

export const IFC_EXPORT_TARGET: ExportTargetDef<IfcTargetOutput> = {
  id: "ifc",
  label: "IFC",
  extension: ".ifc",
  mediaType: "application/x-step",
  scopes: ["model", "elements"],
  checkSelection(input) { selectedRecords(input); },
  write: (input) => {
    const records = selectedRecords(input);
    const opts = {
      model: input.model,
      project: input.project,
      timeStamp: input.timeStamp,
      ...(input.fileName !== undefined ? { fileName: input.fileName } : {}),
      ...(input.author !== undefined ? { author: input.author } : {}),
      ...(input.organization !== undefined ? { organization: input.organization } : {}),
      ...(input.options?.recordEvidenceIds !== undefined ? { recordEvidenceIds: exportRecordEvidenceIds(input.options.recordEvidenceIds) } : {}),
    };
    const schema = input.options?.schema;
    if (schema !== undefined && schema !== IFC4_ARCHITECTURE_SCHEMA && schema !== IFC_SCHEMA) {
      throw new ExportTargetError("IFC schema must be IFC4 or IFC4X3_ADD2.");
    }
    if (schema === IFC4_ARCHITECTURE_SCHEMA && records) throw new ExportTargetError("IFC4 requires the whole model.");
    let result: ReturnType<typeof exportIfc> | ReturnType<typeof exportIfc4Architecture>;
    try {
      result = schema === IFC4_ARCHITECTURE_SCHEMA ? exportIfc4Architecture(opts) : records ? exportIfcSelection(opts, records) : exportIfc(opts);
    } catch (error) {
      if (error instanceof Ifc4ArchitectureRefusal) throw new ExportTargetError(error.message);
      if (error instanceof IfcSelectionIdentityError) throw new ExportTargetError(`${error.message} Check the whole export report. Nothing was written.`);
      if (error instanceof IfcSelectionShapeError) throw new ExportTargetError(`IFC could not write "${error.elementId}": it has no shape to write. Fix or redraw it, then export again. Nothing was written.`);
      throw error;
    }
    const c = result.report.counts;
    const missed = records?.filter((el) => !Object.hasOwn(result.report.globalIds, el.id)).map((el) => el.id) ?? [];
    if (missed.length > 0) {
      throw new ExportTargetError(`IFC could not write ${missed.map((id) => `"${id}"`).join(", ")}. Nothing was written.`);
    }
    const chosen = records ? records.length - c.storeys : 0;
    const extra = c.elements - chosen;
    const summary = records
      ? `${chosen} chosen product${chosen === 1 ? "" : "s"}${extra > 0 ? ` and ${extra} covering${extra === 1 ? "" : "s"} they carry` : ""} on ${c.storeys} storey${c.storeys === 1 ? "" : "s"}, with the site`
      : `${c.elements} elements on ${c.storeys} storeys, ${c.spaces} spaces, ${c.zones} zones and ${c.systems} systems`;
    return {
      bytes: result.bytes,
      fileName: input.fileName ?? `${input.project.number ?? input.project.name}.ifc`,
      summary: `${summary}${result.report.warnings.length > 0 ? `; ${result.report.warnings.length} things to look at` : ""}`,
      warnings: result.report.warnings,
      counts: { ...c },
      byEntity: { ...result.report.byEntity },
      skipped: skippedKinds(result.report.skipped),
      report: result.report,
      ...(result.report.recordEvidence ? { recordEvidence: result.report.recordEvidence } : {}),
    };
  },
};

registerBuiltinImportSource(IFC_IMPORT_SOURCE);
registerBuiltinExportTarget(IFC_EXPORT_TARGET);
// Questions as BCF 3.0 topics, with the GlobalIds this IFC writer gives the same model.
registerBuiltinExportTarget(BCF_EXPORT_TARGET);
