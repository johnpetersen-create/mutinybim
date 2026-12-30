import { hostIdOf, hostVoidsOf, isLiveElement, isOpenToStructure, roomFloorPlacement, typicalOfGroup, type BimElement } from "@permitzip/bim-kernel";
import { ExportTargetError, exportRecordEvidenceIds, registerBuiltinExportTarget, registerBuiltinImportSource, type ExportApproximation, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput, type ImportSourceDef } from "@permitzip/bim-kernel/formats";
import { IFC4_ARCHITECTURE_SCHEMA, Ifc4ArchitectureRefusal } from "./schema-ifc4-architecture";
import { IFC_SCHEMA, exportIfc4Architecture, IfcSelectionIdentityError, IfcSelectionShapeError, exportIfc, reportIfc, exportIfcSelection, ifcSelectionIdentityClash, partitionLevels, skippedKinds, type IfcExportReport } from "./export";
import type { IfcWorkScheduleReport } from "./work-schedule";
import { readIfcSource } from "./import";
import { BCF_EXPORT_TARGET } from "./bcf";

/**
 * IFC on the kernel's format points (round 11 C11): the first reader on
 * `IMPORT_SOURCE_POINT` and the first writer on `EXPORT_TARGET_POINT`. Both
 * call the existing reader and writer, so a file read or a whole model written
 * through a point is exactly what `readIfcSource` / `exportIfc` give. An
 * `elements` scope writes only the chosen slabs, walls and what is cut in them,
 * rooms, ceilings, parts, run segments and fittings, with their storeys and the site context.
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

/** The kinds an `elements` scope can name, for now. A door, window or opening goes with the wall it is cut in. */
const SELECTABLE_KINDS: ReadonlySet<BimElement["kind"]> = new Set(["slab", "run_segment", "wall", "opening", "room", "ceiling", "part", "run_fitting"]);

const quoted = (ids: readonly string[]) => ids.map((id) => `"${id}"`).join(", ");

/**
 * The exact records an `elements` scope writes: each chosen product and its level, checked before anything is
 * written. A level can hold other buildings; it gives the chosen product its storey but never adds products. A host
 * and what is cut in it are chosen together, so a wall is never written uncut and a door never without its wall.
 */
function selectedRecords({ model, scope }: Pick<ExportTargetInput, "model" | "scope">): BimElement[] | undefined {
  if (scope.kind === "model") return undefined;
  if (scope.kind !== "elements" || scope.ids.length === 0) throw new ExportTargetError("Select one or more slab, wall, opening, room, ceiling, part, run segment or fitting ids for IFC. Nothing was written.");
  const records = new Map<string, BimElement>();
  let levelOf: ReturnType<typeof partitionLevels> | undefined;
  for (const id of scope.ids) {
    const el = model.elements[id];
    if (!isLiveElement(el) || el.id !== id || !SELECTABLE_KINDS.has(el.kind)) {
      throw new ExportTargetError(`IFC can write chosen slabs, walls and what is cut in them, rooms, ceilings, parts, run segments and fittings only, for now. "${id}" is not one. Nothing was written.`);
    }
    if (typicalOfGroup(model.elements, el.groupId)) {
      throw new ExportTargetError(`"${id}" is a copy inside a repeated group. Choose the group's own piece, or export the whole model. Nothing was written.`);
    }
    if (el.kind === "part" && el.planned) {
      throw new ExportTargetError(`"${id}" is planned and not placed yet, so it has no shape to write. Place it, then export again. Nothing was written.`);
    }
    if (el.kind === "ceiling" && isOpenToStructure(el)) {
      throw new ExportTargetError(`"${id}" is open to structure and has no ceiling to write. Remove it from the selection. Nothing was written.`);
    }
    // An explicit but stale placement must still fail, even if the partition names a valid floor.
    const roomFloor = el.kind === "room" ? roomFloorPlacement(el) : undefined;
    const levelId = el.kind === "slab" && el.placement !== undefined ? el.placement?.levelId
      : roomFloor ? roomFloor.levelId
      : el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "ceiling" ? el.levelId
      : (levelOf ??= partitionLevels(model))(el);
    const level = levelId ? model.elements[levelId] : undefined;
    if (!isLiveElement(level) || level.kind !== "level" || !Number.isFinite(level.elevationMm)) {
      throw new ExportTargetError(`"${id}" has no valid level. Put it on a level, then export again. Nothing was written.`);
    }
    records.set(level.id, level);
    records.set(id, el);
  }
  const chosen = new Set<string>(scope.ids);
  for (const id of scope.ids) {
    const left = hostVoidsOf(model.elements, id).map((v) => v.elementId).filter((cut) => !chosen.has(cut));
    if (left.length > 0) {
      throw new ExportTargetError(`"${id}" has ${quoted(left)} cut in it. Choose ${left.length === 1 ? "it" : "them"} too, so "${id}" is written cut as it is in the model. Nothing was written.`);
    }
    const host = hostIdOf(model.elements[id]);
    if (host && !chosen.has(host) && hostVoidsOf(model.elements, host).some((v) => v.elementId === id)) {
      throw new ExportTargetError(`"${id}" is cut in "${host}", which isn't chosen. Choose "${host}" too. Nothing was written.`);
    }
  }
  return [...records.values()];
}

type IfcWriteResult = ReturnType<typeof exportIfc> | ReturnType<typeof exportIfc4Architecture>;

/** Runs the writer for one target input, refusing in the target's words; `write` and `report` share it, so they can't disagree. */
function writeForTarget(input: ExportTargetInput, reportOnly = false) {
  const records = selectedRecords(input);
  const opts = {
    model: input.model,
    project: input.project,
    timeStamp: input.timeStamp,
    ...(input.fileName !== undefined ? { fileName: input.fileName } : {}),
    ...(input.author !== undefined ? { author: input.author } : {}),
    ...(input.organization !== undefined ? { organization: input.organization } : {}),
    ...(input.options?.recordEvidenceIds !== undefined ? { recordEvidenceIds: exportRecordEvidenceIds(input.options.recordEvidenceIds) } : {}),
    ...(input.options?.include4d === true ? { include4d: true } : {}),
  };
  const schema = input.options?.schema;
  if (input.options?.include4d === true && (schema === IFC4_ARCHITECTURE_SCHEMA || records)) {
    throw new ExportTargetError("The construction stages (include4d) are written in a whole-model IFC4X3_ADD2 export only. Nothing was written.");
  }
  if (schema !== undefined && schema !== IFC4_ARCHITECTURE_SCHEMA && schema !== IFC_SCHEMA) {
    throw new ExportTargetError("IFC schema must be IFC4 or IFC4X3_ADD2.");
  }
  if (schema === IFC4_ARCHITECTURE_SCHEMA && records) throw new ExportTargetError("IFC4 requires the whole model.");
  let result: IfcWriteResult | ReturnType<typeof reportIfc>;
  try {
    result = schema === IFC4_ARCHITECTURE_SCHEMA ? exportIfc4Architecture(opts) : records ? exportIfcSelection(opts, records) : reportOnly ? reportIfc(opts) : exportIfc(opts);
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
  // What the chosen products bring with them: their insulation, and the pieces a truss or other assembly is made of.
  const { coverings = 0, pieces = 0 } = result.report.carried ?? {};
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const summary = records
    ? `${plural(chosen, "chosen product")}${coverings > 0 ? ` and ${plural(coverings, "covering")} they carry` : ""}${pieces > 0 ? `${coverings > 0 ? "," : ""} and ${plural(pieces, "piece")} they are made of` : ""} on ${plural(c.storeys, "storey")}, with the site`
    : `${c.elements} elements on ${c.storeys} storeys, ${c.spaces} spaces, ${c.zones} zones and ${c.systems} systems`;
  const ws = "workSchedule" in result.report ? result.report.workSchedule : undefined;
  const fourD = ws ? workScheduleWords(ws) : null;
  const warnings = fourD ? [...result.report.warnings, ...fourD.warnings] : result.report.warnings;
  return {
    result,
    skipped: skippedKinds(result.report.skipped),
    summary: `${summary}${fourD ? `; ${fourD.summary}` : ""}${warnings.length > 0 ? `; ${warnings.length} things to look at` : ""}`,
    warnings,
    counts: { ...c, ...(ws ? { workSchedules: ws.workSchedules, tasks: ws.tasks, milestones: ws.milestones, taskSequences: ws.sequences, taskAssignments: ws.assignments } : {}) },
  };
}

export const IFC_EXPORT_TARGET: ExportTargetDef<IfcTargetOutput> = {
  id: "ifc",
  label: "IFC",
  extension: ".ifc",
  mediaType: "application/x-step",
  scopes: ["model", "elements"],
  checkSelection(input) {
    const records = selectedRecords(input);
    // Generated GlobalIds come from the project, so a clash with an imported ID can be seen only once the host says
    // which project it writes under. The writer still refuses one this missed (#2786).
    if (!records || !input.project) return;
    // The writer never reads a clock; no ID depends on the stamp.
    const clash = ifcSelectionIdentityClash({ model: input.model, project: { id: input.project.id, name: "" }, timeStamp: "1970-01-01T00:00:00Z" }, records);
    if (!clash) return;
    throw new ExportTargetError(clash.holderId
      ? `IFC can't write "${clash.elementId}": the GlobalId it would get, ${clash.globalId}, already belongs to "${clash.holderId}". Nothing was written.`
      : `IFC can't write "${clash.elementId}": the whole IFC export could not assign it a GlobalId. Check the whole export report. Nothing was written.`);
  },
  write: (input) => {
    const { result, summary, skipped, warnings, counts } = writeForTarget(input);
    if (!("bytes" in result)) throw new ExportTargetError("The IFC writer returned no download.");
    return {
      bytes: result.bytes,
      fileName: input.fileName ?? `${input.project.number ?? input.project.name}.ifc`,
      summary,
      warnings,
      counts,
      byEntity: { ...result.report.byEntity },
      skipped,
      schema: result.report.schema,
      ...(result.report.notes ? { notes: result.report.notes } : {}),
      coverage: result.report.coverage,
      approximated: exportApproximations(result.report),
      report: result.report,
      ...(result.report.recordEvidence ? { recordEvidence: result.report.recordEvidence } : {}),
    };
  },
  // Use the finished graph directly when the requested schema and scope support it.
  report: (input) => {
    const { result, summary, skipped, warnings, counts } = writeForTarget(input, true);
    const r = result.report;
    return {
      summary,
      warnings,
      counts,
      elementIdentities: r.globalIds,
      byEntity: { ...r.byEntity },
      skipped,
      schema: r.schema,
      notes: r.notes ?? [],
      coverage: r.coverage,
      approximated: exportApproximations(r),
    };
  },
};

/** The writer's approximations in the kernel's words: the IFC class is the file's own class name. */
function exportApproximations(report: IfcExportReport<string>): ExportApproximation[] {
  return report.approximated.map((a) => ({ elementId: a.elementId, entity: a.ifcClass, kind: a.kind, why: a.why }));
}

/** The work schedule in a sentence, and each stage or link it could not write in full as a thing to look at. */
function workScheduleWords(ws: IfcWorkScheduleReport): { readonly summary: string; readonly warnings: readonly string[] } {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const summary = ws.workSchedules === 0
    ? "no construction stages to write as a work schedule"
    : `a work schedule of ${n(ws.tasks, "task")} (${n(ws.milestones, "milestone")}), ${n(ws.sequences, "link")} and ${n(ws.assignments, "assigned product")}`;
  const warnings = [
    ...ws.undated.map((t) => `${t.stageId}: construction stage "${t.name}" is written as a task with no task time because ${t.why}. Give it planned dates, then export again.`),
    ...ws.linksLeftOut.map((l) => `${l.stageId}: its link to "${l.predecessorId}" is left out of the work schedule because ${l.why}.`),
    ...(ws.membersNotInFile > 0 ? [`${n(ws.membersNotInFile, "element")} assigned to a construction stage ${ws.membersNotInFile === 1 ? "is" : "are"} not a product in this file, so no task names ${ws.membersNotInFile === 1 ? "it" : "them"}.`] : []),
  ];
  return { summary, warnings };
}

registerBuiltinImportSource(IFC_IMPORT_SOURCE);
registerBuiltinExportTarget(IFC_EXPORT_TARGET);
// Questions as BCF 3.0 topics, with the GlobalIds this IFC writer gives the same model.
registerBuiltinExportTarget(BCF_EXPORT_TARGET);
