import { displayContextOf, elementInCrop, elementValues, hostIdOf, hostVoidsOf, isLiveElement, isOpenToStructure, loadAnchorOf, phaseStandingOf, resolveViewProps, roomFloorPlacement, stageMembersOf, typicalOfGroup, view3dShownElements, visibleViewLevelElements, zoneBoundsOf, type BimElement, type ModelState, type PhaseStanding, type ViewElement, type ViewType } from "@permitzip/bim-kernel";
import { ExportTargetError, exportRecordEvidenceIds, registerBuiltinExportTarget, registerBuiltinImportSource, type ExportApproximation, type ExportScope, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput, type ImportSourceDef } from "@permitzip/bim-kernel/formats";
import { IFC4_ARCHITECTURE_SCHEMA, Ifc4ArchitectureRefusal } from "./schema-ifc4-architecture";
import { IFC_SCHEMA, exportIfc4Architecture, IfcSelectionIdentityError, IfcSelectionShapeError, exportIfc, reportIfc, reportIfc4Architecture, exportIfcSelection, ifcSelectionIdentityClash, partitionLevels, skippedKinds, type IfcExportReport } from "./export";
import type { IfcWorkScheduleReport } from "./work-schedule";
import { readIfcSource } from "./import";
import { BCF_EXPORT_TARGET } from "./bcf";

/**
 * IFC on the kernel's format points (round 11 C11): the first reader on
 * `IMPORT_SOURCE_POINT` and the first writer on `EXPORT_TARGET_POINT`. Both
 * call the existing reader and writer, so a file read or a whole model written
 * through a point is exactly what `readIfcSource` / `exportIfc` give. An
 * `elements`, `level`, or `view` scope writes only the selected slabs, walls
 * and what is cut in them, rooms, ceilings, parts, run segments and fittings,
 * with their storeys and the site context.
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

/** The kinds a scoped IFC export writes. A door, window or opening goes with the wall it is cut in. */
const SELECTABLE_KINDS: ReadonlySet<BimElement["kind"]> = new Set(["slab", "run_segment", "wall", "opening", "room", "ceiling", "part", "run_fitting"]);

/** View types that show 3D building elements (unlike schedules, drafting details, profiles or charts). */
const MODEL_VIEW_TYPES: ReadonlySet<ViewType> = new Set(["floor_plan", "ceiling_plan", "section", "elevation", "three_d"]);

const quoted = (ids: readonly string[]) => ids.map((id) => `"${id}"`).join(", ");

/** Resolve an element's storey id matching the writer's own level rules. */
function elementLevelId(el: BimElement, getPartitionLevel: () => ReturnType<typeof partitionLevels>): string | null | undefined {
  const roomFloor = el.kind === "room" ? roomFloorPlacement(el) : undefined;
  return el.kind === "slab" && el.placement !== undefined ? el.placement?.levelId
    : roomFloor ? roomFloor.levelId
    : el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "ceiling" ? el.levelId
    : getPartitionLevel()(el);
}

/** True when an element can be included in an automatic `level` or `view` IFC subset. */
function isScopeEligible(model: ModelState, el: BimElement): boolean {
  if ("deleted" in el && el.deleted) return false;
  if (!SELECTABLE_KINDS.has(el.kind)) return false;
  if (typicalOfGroup(model.elements, el.groupId)) return false;
  if (el.kind === "part" && el.planned) return false;
  if (el.kind === "ceiling" && isOpenToStructure(el)) return false;
  return true;
}

/** Close a scoped candidate list so hosts always include their cut openings and openings always include their host. */
function buildScopedRecords(model: ModelState, candidates: readonly BimElement[], getPartitionLevel: () => ReturnType<typeof partitionLevels>, standing?: PhaseStanding): BimElement[] {
  const chosen = new Map<string, BimElement>();
  const addWithLevel = (el: BimElement): boolean => {
    if (!isScopeEligible(model, el)) return false;
    const levelId = elementLevelId(el, getPartitionLevel);
    const level = levelId ? model.elements[levelId] : undefined;
    if (!isLiveElement(level) || level.kind !== "level" || !Number.isFinite(level.elevationMm)) return false;
    chosen.set(el.id, el);
    return true;
  };
  for (const el of candidates) addWithLevel(el);
  // Visit added hosts too: a visible door can pull in a hidden wall with other cuts.
  // Pair only the openings that physically cut the host in this view's phase.
  for (const el of chosen.values()) {
    for (const v of hostVoidsOf(model.elements, el.id, standing)) {
      const cut = model.elements[v.elementId];
      if (cut && !chosen.has(cut.id)) addWithLevel(cut);
    }
    const hostId = hostIdOf(el);
    if (hostId && !chosen.has(hostId) && hostVoidsOf(model.elements, hostId, standing).some((v) => v.elementId === el.id)) {
      const host = model.elements[hostId];
      if (host) addWithLevel(host);
    }
  }
  const records = new Map<string, BimElement>();
  for (const el of [...chosen.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const levelId = elementLevelId(el, getPartitionLevel);
    const level = levelId ? model.elements[levelId] : undefined;
    if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) continue;
    records.set(level.id, level);
    records.set(el.id, el);
  }
  return [...records.values()];
}

/** Collect visible candidates for a model view using the kernel's own visibility and crop primitives. */
function viewCandidates(model: ModelState, view: ViewElement): BimElement[] {
  if (view.viewType === "three_d" && view.props?.camera3d) {
    return view3dShownElements(model, view);
  }
  const visible = visibleViewLevelElements(model, view);
  const cropped =
    view.viewType === "section" ||
    view.viewType === "elevation" ||
    view.props?.cropView !== false;
  if (!cropped) return visible;
  const inCrop = elementInCrop(model, view);
  return visible.filter((el) => inCrop(el) === true);
}

/**
 * The exact records a scoped export writes: each chosen product and its level, checked before anything is
 * written. A level can hold other buildings; it gives the chosen product its storey but never adds products
 * in an `elements` scope. A host and what is cut in it are written together, so a wall is never written
 * uncut and a door never without its wall.
 */
function selectedRecords({ model, scope }: Pick<ExportTargetInput, "model" | "scope">): BimElement[] | undefined {
  if (scope.kind === "model") return undefined;
  let levelOf: ReturnType<typeof partitionLevels> | undefined;
  const getPartitionLevel = () => (levelOf ??= partitionLevels(model));

  if (scope.kind === "level") {
    const level = model.elements[scope.levelId];
    if (!isLiveElement(level) || level.kind !== "level" || !Number.isFinite(level.elevationMm)) {
      throw new ExportTargetError(`Level "${scope.levelId}" was not found in the model. Nothing was written.`);
    }
    const onLevel = elementValues(model.elements).filter(
      (el) => isScopeEligible(model, el) && elementLevelId(el, getPartitionLevel) === level.id,
    );
    const records = buildScopedRecords(model, onLevel, getPartitionLevel);
    if (records.every((el) => el.kind === "level")) {
      throw new ExportTargetError(`Level "${level.name}" has no exportable elements for IFC. Nothing was written.`);
    }
    return records;
  }

  if (scope.kind === "view") {
    const view = model.elements[scope.viewId];
    if (view?.kind !== "view" || view.deleted) {
      throw new ExportTargetError(`View "${scope.viewId}" was not found in the model. Nothing was written.`);
    }
    if (!MODEL_VIEW_TYPES.has(view.viewType)) {
      throw new ExportTargetError(`View "${view.name}" is a ${view.viewType.replace(/_/g, " ")} view and has no model elements to write to IFC. Choose a floor plan, ceiling plan, section, elevation or 3D view. Nothing was written.`);
    }
    const resolved = view.props?.viewTemplateId ? { ...view, props: resolveViewProps(model.elements, view).props } : view;
    const standing = phaseStandingOf(model, displayContextOf(resolved));
    const records = buildScopedRecords(model, viewCandidates(model, resolved), getPartitionLevel, standing);
    if (records.every((el) => el.kind === "level")) {
      throw new ExportTargetError(`View "${view.name}" shows no exportable elements for IFC. Nothing was written.`);
    }
    return records;
  }

  if (scope.kind !== "elements" || scope.ids.length === 0) throw new ExportTargetError("Select one or more slab, wall, opening, room, ceiling, part, run segment or fitting ids for IFC. Nothing was written.");
  const records = new Map<string, BimElement>();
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
    const levelId = elementLevelId(el, getPartitionLevel);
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

function defaultIfcFileName(input: ExportTargetInput): string {
  if (input.fileName?.trim()) return input.fileName;
  const clean = (s: string) => s.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "export";
  const base = input.project.number ?? input.project.name;
  if (input.scope.kind === "level") {
    const lv = input.model.elements[input.scope.levelId];
    const name = lv?.kind === "level" ? lv.name : input.scope.levelId;
    return `${base}-${clean(name)}.ifc`;
  }
  if (input.scope.kind === "view") {
    const v = input.model.elements[input.scope.viewId];
    const name = v?.kind === "view" ? v.name : input.scope.viewId;
    return `${base}-${clean(name)}.ifc`;
  }
  return `${base}.ifc`;
}

function scopeLabel(model: ModelState, scope: ExportScope): string {
  if (scope.kind === "level") {
    const lv = model.elements[scope.levelId];
    return ` from level "${lv?.kind === "level" ? lv.name : scope.levelId}"`;
  }
  if (scope.kind === "view") {
    const v = model.elements[scope.viewId];
    return ` from view "${v?.kind === "view" ? v.name : scope.viewId}"`;
  }
  return "";
}

/**
 * Build a fail-closed single-storey model for bounded IFC4 export (`scope: { level }`):
 * keeps the target level, site/organization context, EVERY live product/spatial element on
 * that level (including unsupported kinds so the IFC4 gate refuses them rather than dropping
 * them), and the systems, part types and connections referenced by those elements.
 */
function ifc4LevelModel(model: ModelState, levelId: string, include4d = false): ModelState {
  const level = model.elements[levelId];
  if (!isLiveElement(level) || level.kind !== "level" || !Number.isFinite(level.elevationMm)) {
    throw new ExportTargetError(`Level "${levelId}" was not found in the model. Nothing was written.`);
  }
  const getPartitionLevel = partitionLevels(model);
  const kept: Record<string, BimElement> = { [level.id]: level };
  const site = model.elements.site;
  if (isLiveElement(site) && site.kind === "site") kept[site.id] = site;
  const onThisLevel = (el: BimElement): boolean => {
    if (el.kind === "zone") {
      const b = zoneBoundsOf(el);
      if (b.kind === "outline") return b.levelId === level.id;
      if (b.kind === "spaces") return b.spaceIds.some((sid) => {
        const sp = model.elements[sid];
        return isLiveElement(sp) && elementLevelId(sp, () => getPartitionLevel) === level.id;
      });
      if (b.kind === "derived") {
        const h = model.elements[b.hostId];
        return isLiveElement(h) && elementLevelId(h, () => getPartitionLevel) === level.id;
      }
      return false;
    }
    if (el.kind === "load_point") {
      const a = loadAnchorOf(el);
      if (a.kind === "point") return a.levelId === level.id;
      if (a.kind === "space") {
        const sp = model.elements[a.id];
        return isLiveElement(sp) && elementLevelId(sp, () => getPartitionLevel) === level.id;
      }
      if (a.kind === "zone") {
        const z = model.elements[a.id];
        return isLiveElement(z) && z.kind === "zone" && onThisLevel(z);
      }
      if (a.kind === "part" || a.kind === "run_end") {
        const host = model.elements[a.kind === "part" ? a.partId : a.hostId];
        return isLiveElement(host) && elementLevelId(host, () => getPartitionLevel) === level.id;
      }
      return false;
    }
    return elementLevelId(el, () => getPartitionLevel) === level.id;
  };
  const systemIds = new Set<string>();
  const partTypeIds = new Set<string>();
  const wallIds = new Set<string>();
  for (const el of elementValues(model.elements)) {
    if (!isLiveElement(el)) continue;
    if (el.kind === "organization" || (include4d && el.kind === "construction_stage")) {
      kept[el.id] = el;
      continue;
    }
    if (el.kind === "site" || el.kind === "level" || el.kind === "mep_system" || el.kind === "part_type") continue;
    if (!onThisLevel(el)) continue;
    kept[el.id] = el;
    if (el.kind === "wall") wallIds.add(el.id);
    if (el.kind === "run_segment" || el.kind === "run_fitting") systemIds.add(el.systemId);
    if (el.kind === "part") partTypeIds.add(el.typeId);
  }
  // Keep any opening hosted on a wall of this level even if its partition disagrees, so the IFC4 gate catches the mismatch.
  for (const el of elementValues(model.elements)) {
    if (!isLiveElement(el) || el.kind !== "opening" || kept[el.id]) continue;
    if (wallIds.has(el.hostId)) kept[el.id] = el;
  }
  for (const sid of systemIds) {
    const sys = model.elements[sid];
    if (isLiveElement(sys)) kept[sys.id] = sys;
  }
  for (const tid of partTypeIds) {
    const pt = model.elements[tid];
    if (isLiveElement(pt)) kept[pt.id] = pt;
  }
  const connections = model.connections.filter((c) => Object.hasOwn(kept, c.a.elementId) || Object.hasOwn(kept, c.b.elementId));
  return { ...model, elements: kept, connections };
}

type IfcWriteResult = ReturnType<typeof exportIfc> | ReturnType<typeof exportIfc4Architecture>;
type IfcReportResult = ReturnType<typeof reportIfc> | ReturnType<typeof reportIfc4Architecture>;

/** Runs the writer for one target input, refusing in the target's words; `write` and `report` share it, so they can't disagree. */
function writeForTarget(input: ExportTargetInput, reportOnly = false) {
  const schema = input.options?.schema;
  if (schema !== undefined && schema !== IFC4_ARCHITECTURE_SCHEMA && schema !== IFC_SCHEMA) {
    throw new ExportTargetError("IFC schema must be IFC4 or IFC4X3_ADD2.");
  }
  const include4d = input.options?.include4d === true;
  if (schema === IFC4_ARCHITECTURE_SCHEMA) {
    if (input.scope.kind !== "model" && input.scope.kind !== "level") {
      throw new ExportTargetError("IFC4 requires the whole model or one level. Nothing was written.");
    }
  }
  const records = schema === IFC4_ARCHITECTURE_SCHEMA ? undefined : selectedRecords(input);
  const targetModel = schema === IFC4_ARCHITECTURE_SCHEMA && input.scope.kind === "level"
    ? ifc4LevelModel(input.model, input.scope.levelId, include4d)
    : input.model;
  const opts = {
    model: targetModel,
    project: input.project,
    timeStamp: input.timeStamp,
    ...(input.fileName !== undefined ? { fileName: input.fileName } : {}),
    ...(input.author !== undefined ? { author: input.author } : {}),
    ...(input.organization !== undefined ? { organization: input.organization } : {}),
    ...(input.options?.recordEvidenceIds !== undefined ? { recordEvidenceIds: exportRecordEvidenceIds(input.options.recordEvidenceIds) } : {}),
    ...(include4d ? { include4d: true } : {}),
  };
  const strictSelection = input.scope.kind === "elements";
  let result: IfcWriteResult | IfcReportResult;
  try {
    result = schema === IFC4_ARCHITECTURE_SCHEMA
      ? (reportOnly ? reportIfc4Architecture(opts) : exportIfc4Architecture(opts))
      : records ? exportIfcSelection(opts, records, { strictShapes: strictSelection })
      : reportOnly ? reportIfc(opts)
      : exportIfc(opts);
  } catch (error) {
    if (error instanceof Ifc4ArchitectureRefusal) throw new ExportTargetError(error.message);
    if (error instanceof IfcSelectionIdentityError) throw new ExportTargetError(`${error.message} Check the whole export report. Nothing was written.`);
    if (error instanceof IfcSelectionShapeError) throw new ExportTargetError(`IFC could not write "${error.elementId}": it has no shape to write. Fix or redraw it, then export again. Nothing was written.`);
    throw error;
  }
  const c = result.report.counts;
  const writtenProducts = records ? records.filter((el) => el.kind !== "level" && Object.hasOwn(result.report.globalIds, el.id)) : [];
  if (strictSelection) {
    const missed = records?.filter((el) => !Object.hasOwn(result.report.globalIds, el.id)).map((el) => el.id) ?? [];
    if (missed.length > 0) {
      throw new ExportTargetError(`IFC could not write ${missed.map((id) => `"${id}"`).join(", ")}. Nothing was written.`);
    }
  } else if (records && writtenProducts.length === 0) {
    throw new ExportTargetError(`IFC could not write any elements${scopeLabel(input.model, input.scope)}. Nothing was written.`);
  }
  const chosen = records ? writtenProducts.length : 0;
  // What the chosen products bring with them: their insulation, and the pieces a truss or other assembly is made of.
  const { coverings = 0, pieces = 0 } = result.report.carried ?? {};
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const summary = records
    ? `${plural(chosen, "chosen product")}${coverings > 0 ? ` and ${plural(coverings, "covering")} they carry` : ""}${pieces > 0 ? `${coverings > 0 ? "," : ""} and ${plural(pieces, "piece")} they are made of` : ""}${scopeLabel(input.model, input.scope)} on ${plural(c.storeys, "storey")}, with the site`
    : `${c.elements} elements${scopeLabel(input.model, input.scope)} on ${c.storeys} storeys, ${c.spaces} spaces, ${c.zones} zones and ${c.systems} systems`;
  let report: IfcExportReport<typeof IFC_SCHEMA | typeof IFC4_ARCHITECTURE_SCHEMA> = result.report;
  let ws = report.workSchedule;
  // For level-scoped IFC4 exports, `targetModel` was narrowed to one storey before calling `writeWorkSchedule`.
  // Count any staged elements from the full model that were outside that storey so `membersNotInFile` is honest.
  if (ws && ws.stages > 0 && targetModel !== input.model) {
    const fullMembers = stageMembersOf(input.model.elements);
    let outsideScope = 0;
    for (const [stageId, ids] of fullMembers.byStage) {
      if (!Object.hasOwn(report.globalIds, stageId)) continue;
      for (const id of ids) {
        if (input.model.elements[id] !== undefined && targetModel.elements[id] === undefined) outsideScope++;
      }
    }
    if (outsideScope > 0) {
      ws = { ...ws, membersNotInFile: ws.membersNotInFile + outsideScope };
      report = { ...report, workSchedule: ws };
    }
  }
  const fourD = ws ? workScheduleWords(ws) : null;
  const warnings = fourD ? [...report.warnings, ...fourD.warnings] : report.warnings;
  return {
    bytes: "bytes" in result && ArrayBuffer.isView(result.bytes) ? new Uint8Array(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength) : undefined,
    report,
    skipped: skippedKinds(report.skipped),
    summary: `${summary}${fourD ? `; ${fourD.summary}` : ""}${warnings.length > 0 ? `; ${warnings.length} things to look at` : ""}`,
    warnings,
    counts: {
      ...c,
      ...(ws
        ? {
            workSchedules: ws.workSchedules,
            tasks: ws.tasks,
            milestones: ws.milestones,
            ...(ws.nestedTasks > 0 ? { nestedTasks: ws.nestedTasks } : {}),
            ...(ws.baselineTasks > 0 ? { baselineTasks: ws.baselineTasks } : {}),
            taskSequences: ws.sequences,
            taskAssignments: ws.assignments,
          }
        : {}),
    },
  };
}

export const IFC_EXPORT_TARGET: ExportTargetDef<IfcTargetOutput> = {
  id: "ifc",
  label: "IFC",
  extension: ".ifc",
  mediaType: "application/x-step",
  scopes: ["model", "level", "view", "elements"],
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
    const { bytes, report, summary, skipped, warnings, counts } = writeForTarget(input);
    if (!bytes) throw new ExportTargetError("The IFC writer returned no download.");
    return {
      bytes,
      fileName: defaultIfcFileName(input),
      summary,
      warnings,
      counts,
      byEntity: { ...report.byEntity },
      skipped,
      schema: report.schema,
      ...(report.notes ? { notes: report.notes } : {}),
      coverage: report.coverage,
      approximated: exportApproximations(report),
      report,
      ...(report.recordEvidence ? { recordEvidence: report.recordEvidence } : {}),
    };
  },
  // Use the finished graph directly when the requested schema and scope support it.
  report: (input) => {
    const { report: r, summary, skipped, warnings, counts } = writeForTarget(input, true);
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

/** The work schedule(s) in a sentence, and each stage or link they could not write in full as a thing to look at. */
function workScheduleWords(ws: IfcWorkScheduleReport): { readonly summary: string; readonly warnings: readonly string[] } {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const detail = [
    n(ws.milestones, "milestone"),
    ...(ws.nestedTasks > 0 ? [n(ws.nestedTasks, "nested segment task")] : []),
    ...(ws.baselineTasks > 0 ? [n(ws.baselineTasks, "baseline task")] : []),
  ].join(", ");
  const head = ws.workSchedules > 1 ? `${ws.workSchedules} work schedules (planned and baseline)` : "a work schedule";
  const summary = ws.workSchedules === 0
    ? "no construction stages to write as a work schedule"
    : `${head} of ${n(ws.tasks, "task")} (${detail}), ${n(ws.sequences, "link")} and ${n(ws.assignments, "assigned product")}`;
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
