/**
 * A `CoverageContext` over a model, from indexes the kernel already keeps
 * (round 8 step 8b, lane M): the element's review discipline, its class
 * from the class registry (cached per record), its system and service ids,
 * its group, and field filters through the field resolver. Sheet membership
 * is the caller's (a view index); without one, a sheet scope covers nothing,
 * so it can never approve more than the lead meant.
 *
 * Every answer is per element; nothing here scans the model. What part types
 * are drawn from is read once, and only when a stored file is among them.
 */
import { activeCategoryRegistry } from "../categories/registry";
import { elementClass } from "../categories/element";
import { resolveField } from "../fields/resolver";
import { GLOBAL_PARTITION, partitionOf } from "../partition";
import { MESH_FILE_KIND, meshFileIdsOf } from "../part-model/mesh-file";
import { disciplineOfStoredCategory } from "../parts";
import { connectorDomainOf, systemRules } from "../routing/rules";
import type { MepSystem } from "../routing/types";
import { isWalkedService, serviceById } from "../services/registry";
import type { ScheduleValueFilter } from "../schedules/definition";
import { elementsOfKind } from "../store";
import type { BimElement, ModelState, Partition } from "../types";
import type { CoverageContext } from "./types";

function stringField(el: BimElement, key: string): string | null {
  if (!(key in el)) return null;
  const v: unknown = Reflect.get(el, key);
  return typeof v === "string" && v !== "" ? v : null;
}

function filterHolds(value: string | number | boolean | null, text: string, f: ScheduleValueFilter): boolean {
  const want = f.value ?? "";
  switch (f.op) {
    case "present":
      return value !== null && text !== "";
    case "absent":
      return value === null || text === "";
    case "equals":
      return text.toLowerCase() === want.toLowerCase();
    case "not_equals":
      return text.toLowerCase() !== want.toLowerCase();
    case "contains":
      return text.toLowerCase().includes(want.toLowerCase());
    case "greater_than":
    case "less_than": {
      const n = typeof value === "number" ? value : Number(text);
      const w = Number(want);
      if (!Number.isFinite(n) || !Number.isFinite(w)) return false;
      return f.op === "greater_than" ? n > w : n < w;
    }
  }
}

/** Unknown services can draw as generic pipe. That fallback cannot choose a reviewer. */
function routedService(el: MepSystem) {
  const row = serviceById(el.systemKind);
  if (!row?.asSystem || !isWalkedService(row) || row.connector !== connectorDomainOf(el.domain)) return null;
  return systemRules(el.systemKind).domain === el.domain ? row : null;
}

/**
 * The area shown in queries and used for review. Keep transport partitions
 * intact: types are global dependencies and legacy drawings use a default
 * trade. A sheet's free-form browser grouping must never choose an approver.
 * Placed parts keep their explicitly assigned trade, including add-on ids.
 */
export function reviewPartition(el: BimElement): Partition {
  const stored = partitionOf(el);
  // Native systems travel to every level with the global placeholder. Keep explicit trade assignments.
  if (el.kind === "mep_system" && stored.level === GLOBAL_PARTITION.level && stored.zone === GLOBAL_PARTITION.zone && stored.discipline === GLOBAL_PARTITION.discipline) {
    const service = routedService(el);
    if (service) return { ...stored, discipline: service.discipline };
  }
  if (el.kind === "part_type") return { ...stored, discipline: disciplineOfStoredCategory(el.definition.category) };
  if (el.kind === "drawing_item" && el.shape === "markup") return { ...stored, discipline: "documentation" };
  return stored;
}

export interface ModelCoverageOptions {
  /** Sheet ids an element appears on (the caller's view index). */
  readonly sheetsOf?: (el: BimElement) => readonly string[];
}

export function modelCoverageContext(model: Pick<ModelState, "elements">, options: ModelCoverageOptions = {}): CoverageContext {
  const { elements } = model;
  const registry = activeCategoryRegistry();
  // A stored file is reviewed with the part type drawn from it: nobody approves a file by itself.
  let files: Map<string, string> | null = null;
  const fileDiscipline = (id: string) => {
    if (!files) {
      files = new Map();
      for (const type of elementsOfKind(elements, "part_type")) for (const file of meshFileIdsOf(type.definition)) {
        if (!files.has(file)) files.set(file, reviewPartition(type).discipline);
      }
    }
    return files.get(id);
  };
  return {
    disciplineOf: (el) => (String(el.kind) === MESH_FILE_KIND ? fileDiscipline(el.id) : undefined) ?? reviewPartition(el).discipline,
    classOf: (el) => elementClass(elements, el, registry) ?? undefined,
    isA: (classId, ancestor) => classId === ancestor || registry.lineage(classId).includes(ancestor),
    systemsOf: (el) => {
      if (el.kind === "mep_system" && routedService(el)) return [el.id, el.systemKind];
      const out: string[] = [];
      for (const key of ["systemId", "service"]) {
        const v = stringField(el, key);
        if (v) out.push(v);
      }
      const systemId = stringField(el, "systemId");
      const system = systemId ? elements[systemId] : undefined;
      const kind = system ? stringField(system, "systemKind") : null;
      if (kind) out.push(kind);
      return out;
    },
    groupsOf: (el) => (el.groupId ? [el.groupId] : []),
    sheetsOf: options.sheetsOf ?? (() => []),
    matches: (el, f) => {
      const r = resolveField(elements, el.id, f.path);
      return filterHolds(r.value, r.text, f);
    },
  };
}
