import { DEFAULT_SETTINGS, GLOBAL_PARTITION, MESH_FILE_KIND, canonicalJson, flatSlabTopOffsetMm, hasPointPairAtLeast, hostedCuts, importedAssetRefs, keptFlowWarning, keptSetsCurrent, keptSetsFingerprint, keptSetsOf, landImport, localBounds, meshFileBodies, meshFileBodyOf, meshFileIdsOf, meshFileDigestsOf, meshFileInfoOf, partBaseMm, partToWorld, partTypeIsSlab, placedGeometry, planBoxOf, planIfcImport, rotatePlanVector, sharedKeptSetIds, withUpgradePolicy, withoutGroupPhasesAndStage, withoutIfcImports, type BimElement, type Connection, type ImportSource, type ImportStorey, type ModelState, type PartInstance, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, moveInFile, objectWords, type BaseMove, type BaseObject, type BasePlacement } from "./base-moves";
import { RecordContradicted, chosenPlace, placeText, rememberedImport, samePlace, type ImportThen, type Remembered } from "./base-record";
import { exportIfc } from "./export";
import { isProductClass, readIfcStepSource, schemaEntity, type IfcReadOptions } from "./import/read-products";
import { readStep, rootedEntities, type StepFile } from "./read";
import { bytesOfText, textOfBytes } from "./step-patch";

export { IfcBaseRefusal, type BaseObject, type BasePlacement } from "./base-moves";
export { StepPatchError } from "./step-patch";

/**
 * Write a model back onto the IFC file it was imported from: the file's own bytes, with new placements for the
 * objects a person moved. The proof that nothing else changed is the import itself. The file is imported again
 * beside the model's own levels and materials only, with the recorded routing limits or their defaults and without its phases, groups and
 * locks, so nothing else a person changed can change what the file gives. Every record is then compared field by field
 * with the one the model holds. A difference that isn't a plain move stops the export and names the object; a level or
 * material that was there for the import to use is compared with the file's and named when it differs.
 *
 * The importer changes between versions, so an object nobody touched can read differently from the same file. The mark
 * the import left on it (`keptSetsCurrent`) shows it is untouched. It goes through when it is still where the file has
 * it, has the same property sets, and the file only gives more for it now. Anything else that an edit can't be told
 * from needs `keepOriginal`.
 *
 * An import that left a record of itself (`ifc_import`, read in `base-record.ts`) leaves less to guess: the file has to
 * be the one it names, the link's place comes from it, and the file is imported again beside the levels and materials
 * as they were then. More goes through than without it only where it shows that a thing wasn't touched.
 *
 * What this can't see: a linked object (one the import left in the file) has nothing in the model to compare with, so
 * it is taken from the file as it is.
 */

export interface IfcBaseExportInput {
  readonly model: ModelState;
  /** The IFC file the model was imported from. */
  readonly base: Uint8Array;
  /** How the link sat in the model when it was imported, mm and degrees. Absent: where the file has it. */
  readonly placement?: BasePlacement;
  /**
   * Keep the file's own version of what reads differently from it now, where that isn't shown to be an edit: materials,
   * layer sets, types and property sets, which carry no mark of their import, and objects whose mark shows they are
   * untouched. Absent: those stop the export.
   */
  readonly keepOriginal?: boolean;
}

export interface IfcBaseExportReport {
  /** Objects with a new place, as the file names them. */
  readonly moved: readonly BaseObject[];
  /** Objects placed relative to a moved one that stayed where they were. */
  readonly stayed: readonly BaseObject[];
  /** Objects untouched in the model for which the file gives more now than when it was imported. */
  readonly readsMore: readonly BaseObject[];
  /** What differs from the file, and was left as the file has it because `keepOriginal` was given. */
  readonly keptOriginal: readonly string[];
  /** Objects the import makes that aren't in the model: not brought in when it ran, or deleted since. They are still in the file. */
  readonly missing: readonly BaseObject[];
  /** Other records the import makes that aren't in the model: levels, types, property sets, materials and layer sets. Still in the file. */
  readonly missingRecords: readonly string[];
  /** Converted objects that are as they were imported, without the ones in `keptOriginal`. */
  readonly unchanged: number;
  /** Objects the import left in the file: taken from it as they are, not checked. */
  readonly linked: number;
  /** The import's record shows this is the very file that was read, so nothing was edited in it since. */
  readonly sameFile?: true;
  readonly changedRecords: number;
  readonly addedRecords: number;
  /** Records of the model, by kind, that aren't from the file and that an ordinary IFC export doesn't write either. */
  readonly notIncluded: Readonly<Record<string, number>>;
  readonly warnings: readonly string[];
}

export interface IfcBaseExportResult {
  readonly bytes: Uint8Array;
  readonly report: IfcBaseExportReport;
}

/** Two positions this close, mm, are one: every edit rounds to a thousandth, so a move there and back can end this far off. */
const ROUNDING_MM = 0.002;
/** The coarsest an importer has rounded a place to, mm: an untouched object this near is where the file has it. */
const IMPORT_ROUNDING_MM = 0.1;

type Fields = Readonly<Record<string, unknown>>;

const equal = (a: unknown, b: unknown): boolean => a === b || (a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b));
const isRecord = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const fields = (v: unknown): Fields => (isRecord(v) ? v : {});
/** The record as it is saved, so a value that isn't there and one that is undefined read alike. */
const fieldsOf = (el: BimElement): Fields => fields(JSON.parse(JSON.stringify(el)));
const vec = (v: unknown): Vec2 | null => (isRecord(v) && typeof v.x === "number" && typeof v.y === "number" ? { x: v.x, y: v.y } : null);

/**
 * Notes about a record that no IFC export writes: a lock, and how settled the values are. A difference is reported,
 * not refused.
 */
const NOTES = ["locked", "valueBasis"] as const;

const keysOf = (a: Fields, b: Fields): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])];
const SKIPPED: ReadonlySet<string> = new Set(["version", "authoredRev", "schemaVersion", "classSource", ...NOTES]);

/**
 * The fields that differ. Five are left out, because an edit always shows in another field or object that is compared:
 * `version` and `authoredRev` (when it was edited), `schemaVersion` (the record's layout, which MutinyBIM raises
 * by itself), an opening's `position` (worked out from its host and its offset) and a run's `flow` (the sum of the
 * loads beyond it). A class MutinyBIM recognised by itself (`classSource`) follows the other fields, and no class
 * means it is recognised when it is asked for; one a person or the file set is compared. A level or a part type
 * without a partition is the same as one with the global partition: importers differ in which they write.
 */
function changedFields(now: Fields, was: Fields): string[] {
  const out: string[] = [];
  const own = (el: Fields): boolean => el.classId !== undefined && el.classSource !== "recognised";
  const recognised = !own(now) && !own(was);
  for (const key of keysOf(now, was)) {
    if (SKIPPED.has(key)) continue;
    if ((key === "position" && now.kind === "opening") || (key === "flow" && now.kind === "run_segment") || (key === "classId" && recognised)) continue;
    if (key === "partition" && now.kind === was.kind && (was.kind === "level" || was.kind === "part_type") && equal(now[key] ?? GLOBAL_PARTITION, was[key] ?? GLOBAL_PARTITION)) continue;
    if (key === "provenance" ? !sameOrigin(now[key], was[key]) : !equal(now[key], was[key])) out.push(key);
  }
  return out;
}

/**
 * Whether two records say they came from the same place, whatever `apart` holds. Imports from before the file's own
 * subtype was kept (`ifcSubtype`) don't have it. A drain's slope at import depends on the model's slope rules, which
 * this reading doesn't have; its ends are compared. No edit removes it, so a record without one isn't different for that.
 */
function sameOrigin(now: unknown, was: unknown, apart: Fields = {}): boolean {
  const older = isRecord(now) && now.ifcSubtype === undefined ? { ifcSubtype: undefined } : {};
  const [a, b] = [now, was].map((v) => (isRecord(v) ? { ...v, basis: undefined, ifcFlowAtImport: undefined, ifcSlopeAtImport: undefined, ...older, ...apart } : v));
  return equal(a, b);
}
const notesDiffer = (now: Fields, was: Fields): boolean =>
  NOTES.some((key) => !equal(now[key] ?? null, was[key] ?? null)) || !equal((isRecord(now.provenance) && now.provenance.basis) || null, (isRecord(was.provenance) && was.provenance.basis) || null);

/** Pairs of numbers that aren't a place in plan, by field name: they stay as they are when the object moves. */
const NOT_PLACES: ReadonlySet<string> = new Set(["size"]);

/** Whether `now` is `was` with every plan point in it shifted by `d`, give or take `off` mm, and nothing else different. */
function shiftedBy(now: unknown, was: unknown, d: Vec2, off = ROUNDING_MM): boolean {
  const [a, b] = [vec(now), vec(was)];
  if (a && b) return Math.abs(tidy(a.x - b.x - d.x)) <= off && Math.abs(tidy(a.y - b.y - d.y)) <= off && equal({ ...fields(now), x: 0, y: 0 }, { ...fields(was), x: 0, y: 0 });
  if (Array.isArray(now) && Array.isArray(was)) return now.length === was.length && now.every((v, i) => shiftedBy(v, was[i], d, off));
  if (isRecord(now) && isRecord(was)) return keysOf(now, was).every((k) => (NOT_PLACES.has(k) ? equal(now[k], was[k]) : shiftedBy(now[k], was[k], d, off)));
  return equal(now, was);
}

/** Whether the whole record went along: every plan point it holds, in a field known here or not, except in `apart`. */
const wentAlong = (now: Fields, was: Fields, d: Vec2, apart: readonly string[]): boolean =>
  keysOf(now, was).every((k) => SKIPPED.has(k) || k === "classId" || k === "provenance" || apart.includes(k) || shiftedBy({ [k]: now[k] }, { [k]: was[k] }, d));

/** The kinds that move whole, and the fields of theirs that say where. */
const PLAN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  wall: ["start", "end", "placement"],
  slab: ["outline", "placement"],
  ceiling: ["outline", "holes", "reference", "grid", "placement"],
  "architecture.roof": ["outline", "placement"],
  component: ["position", "placement"],
  part: ["position", "offsetMm", "rotationDeg"],
};

/** The first plan point a record holds. */
function anchorOf(el: Fields): Vec2 | null {
  const at = isRecord(el.placement) ? el.placement : {};
  return [el.start, el.position, el.outline, at.start, at.position, at.outline].map((v) => vec(Array.isArray(v) ? v[0] : v)).find((v) => v !== null) ?? null;
}

const tidy = (v: number): number => Math.round(v * 1e6) / 1e6;

/** How far the sides of a slab that was squared off could reach past the flat face its outline was taken from. */
const SIDES_PAST_MM = 10;
type Vec3 = readonly [number, number, number];

/**
 * How far a slab's box is from that of the part the file gives for it now, mm, in plan and in height: both in the part's own plan
 * frame, where a turned link changes nothing, with their middles in plan. Null when nothing says how big the part is.
 */
function boxesApart(slab: Slab, part: PartInstance, levels: readonly BimElement[], again: ModelState): { readonly planMm: number; readonly upMm: number; readonly was: Vec2; readonly now: Vec2 } | null {
  const levelId = levelIdOf(fields(slab), levels);
  const [type, level] = [again.elements[part.typeId], levels.find((l) => l.id === levelId)];
  if (type?.kind !== "part_type" || level?.kind !== "level") return null;
  // A mesh has no solids of its own. Its file's record says how big it is.
  const body = meshFileBodyOf(type.definition);
  const solids = body ? [] : placedGeometry(type, part);
  const box = body ? meshFileInfoOf(again.elements[body.fileId])?.bounds : solids.length > 0 ? localBounds(solids) : undefined;
  if (!box) return null;
  const base = partBaseMm(again, part);
  const was: [Vec3, Vec3] = [[box.min[0], box.min[1], base + box.min[2]], [box.max[0], box.max[1], base + box.max[2]]];
  const top = level.elevationMm + flatSlabTopOffsetMm(slab);
  const plan = planBoxOf(slab.outline.map((p) => rotatePlanVector({ x: p.x - part.position.x, y: p.y - part.position.y }, -part.rotationDeg)));
  const now: [Vec3, Vec3] = [[plan.minX, plan.minY, top - slab.thickness], [plan.maxX, plan.maxY, top]];
  const middle = ([a, b]: readonly [Vec3, Vec3]): Vec2 => partToWorld(part, { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 });
  const [x, y, upMm] = ([0, 1, 2] as const).map((axis) => Math.max(Math.abs(now[0][axis] - was[0][axis]), Math.abs(now[1][axis] - was[1][axis]))) as [number, number, number];
  return { planMm: Math.max(x, y), upMm, was: middle(was), now: middle(now) };
}

/** The plain move that turns `was` into `now`, `null` when nothing moved, or "changed" when it isn't a plain move. */
function moveOf(now: Fields, was: Fields, changed: readonly string[]): BaseMove | null | "changed" {
  if (changed.length === 0) return null;
  const plan = PLAN_FIELDS[String(was.kind)];
  if (!plan || !changed.every((k) => plan.includes(k))) return "changed";
  const [to, from] = [anchorOf(now), anchorOf(was)];
  if (!to || !from) return "changed";
  const d = { x: tidy(to.x - from.x), y: tidy(to.y - from.y) };
  const part = was.kind === "part";
  const z = part ? tidy(Number(now.offsetMm) - Number(was.offsetMm)) : 0;
  const turnDeg = part ? tidy((((Number(now.rotationDeg) - Number(was.rotationDeg)) % 360) + 360) % 360) % 360 : 0;
  // The app moves a component's `position` and leaves a point placement as it was.
  const stale = was.kind === "component" && isRecord(was.placement) && was.placement.kind === "point" && equal(now.placement, was.placement);
  if (!shiftedBy(now.position, was.position, d)) return "changed";
  // Any other point of a part that turned would have to turn with it, which nothing here can show.
  const others = turnDeg === 0 ? d : { x: NaN, y: NaN };
  if (!wentAlong(now, was, others, part ? ["position", "offsetMm", "rotationDeg"] : stale ? ["placement"] : [])) return "changed";
  if (Math.abs(d.x) <= ROUNDING_MM && Math.abs(d.y) <= ROUNDING_MM && Math.abs(z) <= ROUNDING_MM && turnDeg === 0) return null;
  return { by: { ...d, z }, turnDeg, about: turnDeg === 0 ? { x: 0, y: 0 } : from };
}

/** Whether only the place differs, and by no more than an import has rounded one. An opening's is its offset along its wall. */
const roundingApart = (now: Fields, was: Fields, changed: readonly string[]): boolean =>
  changed.length > 0 && changed.every((k) => (was.kind === "opening" && k === "offset") || k === "offsetMm"
    ? Math.abs(tidy(Number(now[k]) - Number(was[k]))) <= IMPORT_ROUNDING_MM
    : WHERE.has(k) && shiftedBy(now[k], was[k], { x: 0, y: 0 }, IMPORT_ROUNDING_MM));

const provenance = (el: Fields): Fields => fields(el.provenance);
const gone = (el: BimElement | undefined): boolean => !el || ("deleted" in el && el.deleted === true);
const globalIdsOf = (el: Fields): string[] => {
  const p = provenance(el);
  const parts: readonly unknown[] = Array.isArray(p.ifcPartGlobalIds) ? p.ifcPartGlobalIds : [];
  return [p.ifcGlobalId, ...parts].filter((id): id is string => typeof id === "string");
};
/** The materials and layer sets among `from`, by record id, that the imported records name, and what those are made of. They carry no mark of the import. */
function catalogUsed(own: readonly BimElement[], from: readonly BimElement[]): ReadonlySet<string> {
  const catalog = new Map<string, BimElement>(from.flatMap((el) => (el.kind === "service_catalog" ? [[el.id, el] as const] : [])));
  const elements = Object.fromEntries(catalog);
  const used = new Set<string>();
  const follow = (el: BimElement): void => {
    for (const id of importedAssetRefs(el, elements)) {
      const named = catalog.get(id);
      if (!named || used.has(id)) continue;
      used.add(id);
      follow(named);
    }
  };
  own.forEach(follow);
  return used;
}

const count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
/** Why a record of the model's own stops the export. Only the import's record says whether it is older than the import. */
function notInFile(el: BimElement, then: ImportThen | undefined): string {
  const since = then?.before(el);
  if (since) return `${since} since the import, and the file doesn't have it`;
  return el.kind === "site"
    ? "the true north or shared coordinates are set in the model, before or after the import, and the file doesn't have them"
    : "in the model, but not in the file";
}

/** The level an imported record stands on: the one it points to, or for a wall the one its partition names. */
function levelIdOf(el: Fields, levels: readonly BimElement[]): string | null {
  const id = el.levelId ?? fields(el.placement).levelId;
  if (typeof id === "string") return id;
  return levels.find((l) => l.kind === "level" && l.name === fields(el.partition).level)?.id ?? null;
}

const heightOff = (mm: number, storey: ImportStorey): boolean => Math.abs(mm - storey.elevationMm) > 0.1;

/** How close in height the import takes a level of the model for a storey, when no level has the storey's name, mm. */
const SAME_FLOOR_MM = 50;

/**
 * Levels of the model's own that have the name of another storey of the file, and how each differs from its own storey
 * (or, with none at its height, from the one whose name it has). The import goes by the name first, so what stands on
 * that other storey then goes to the wrong level.
 */
function nameTakers(own: readonly BimElement[], storeys: readonly ImportStorey[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const level of own) {
    if (level.kind !== "level") continue;
    const off = (s: ImportStorey) => Math.abs(s.elevationMm - level.elevationMm);
    const named = storeys.filter((s) => sameName(s.name, level.name));
    const heights = named.map((s) => s.elevationMm);
    // Storeys of one name at several heights: the import goes by height there.
    if (!named[0] || Math.max(...heights) - Math.min(...heights) > SAME_FLOOR_MM || named.some((s) => off(s) <= SAME_FLOOR_MM)) continue;
    const its = storeys.filter((s) => off(s) <= SAME_FLOOR_MM).sort((a, b) => off(a) - off(b))[0];
    const how = levelOff(level, its ?? named[0]);
    if (how) out.set(level.id, how);
  }
  return out;
}

/** Whether the import puts a storey on a level by its height whatever its name: nothing else is there, and no storey has that name. */
function nameIsFree(level: BimElement, storey: ImportStorey, held: readonly BimElement[], storeys: readonly ImportStorey[]): boolean {
  const near = held.filter((l) => l.kind === "level" && Math.abs(l.elevationMm - storey.elevationMm) <= SAME_FLOOR_MM);
  return level.kind === "level" && near.length === 1 && near[0]?.id === level.id && !heightOff(level.elevationMm, storey) && level.buildingStory !== false && !storeys.some((s) => sameName(s.name, level.name));
}

/** Names the import takes for one. */
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** How a level of the model's own differs from the file's storey it stands for, or null. */
function levelOff(level: BimElement | undefined, storey: ImportStorey): string | null {
  if (level?.kind !== "level" || gone(level)) return null;
  const raised = heightOff(level.elevationMm, storey);
  const name = level.name.trim() === storey.name.trim() ? null : `named "${storey.name}"`;
  // The one other thing a person can set on a level.
  const story = level.buildingStory === false;
  if (!raised && !story) return name && `Level "${level.name}" is ${name} in the file`;
  const [here, there] = [[raised && `at ${tidy(level.elevationMm)} mm`, story && "not a building storey"], [name, raised && `at ${tidy(storey.elevationMm)} mm`, story && "as a building storey"]].map((list) => list.filter(Boolean).join(" and "));
  return `Level "${level.name}" is ${here}; the file has it ${there}`;
}

/**
 * How the model's own materials and layer sets, where the import used them, differ from what the file gives. `alone`
 * is the same import without them: where one record names the model's, the other names the file's. `compared` has the
 * entries that the file has something to compare with.
 */
function reusedOff(imported: readonly BimElement[], alone: ModelState, again: ModelState): { readonly off: string[]; readonly compared: ReadonlySet<unknown> } {
  const byId = (m: ModelState) => new Map<unknown, Fields>(Object.values(m.elements).flatMap((el) => (el.kind === "service_catalog" ? [[fields(el.entry).id, fields(el.entry)] as const] : [])));
  const [mine, files] = [byId(again), byId(alone)];
  const off = new Map<unknown, string>();
  const seen = new Set<unknown>();
  const compared = new Set<unknown>();
  /** Whether `a` is `b`, where a name of one of the model's materials stands for the file's. */
  const same = (a: unknown, b: unknown): boolean => {
    const [own, given] = [mine.get(a), files.get(b)];
    if (typeof a === "string" && own && given) {
      if (!seen.has(a)) {
        seen.add(a);
        compared.add(own);
        const keys = keysOf(own, given).filter((k) => k !== "id" && !same(own[k], given[k]));
        if (keys.length > 0) off.set(a, `${String(own.type).replace(/_/g, " ")} "${String(own.name ?? a).slice(0, 80)}" (${keys.join(", ")})`);
      }
      return true;
    }
    if (Array.isArray(a) && Array.isArray(b)) return a.map((v, i) => same(v, b[i])).every(Boolean) && a.length === b.length;
    if (isRecord(a) && isRecord(b)) return keysOf(a, b).map((k) => same(a[k], b[k])).every(Boolean);
    return equal(a, b);
  };
  for (const el of imported) same(fields(el).values, fields(alone.elements[el.id]).values);
  return { off: [...off.values()], compared };
}

/** The fields that say where an object is. */
const WHERE: ReadonlySet<string> = new Set(["start", "end", "position", "outline", "holes", "placement", "offset", "offsetMm", "rotationDeg", "levelId", "partition", "elevationMm", "hostId", "kind"]);

/** What a person assigns an object to. No mark of an import holds them, so only comparing them shows an edit. */
const ASSIGNED: readonly string[] = ["groupId", "phaseCreated", "phaseDemolished", "constructionStageId"];

/** What an import makes for its objects to use or be in: it carries no mark of it, so only the import's record tells an edit to one. */
const UNMARKED: ReadonlySet<string> = new Set(["service_catalog", "part_type", "mep_system", "ifc_set", MESH_FILE_KIND]);
const unmarked = (el: BimElement): boolean => UNMARKED.has(el.kind);

/** Whether `was` says everything `now` does, and maybe more. */
const saysMore = (now: unknown, was: unknown): boolean =>
  now === undefined || (isRecord(now) && isRecord(was) ? Object.keys(now).every((k) => saysMore(now[k], was[k])) : equal(now, was));

/** Whether a run in the file has every branch the model's has, and maybe more: a fitting on its side can be read now that wasn't at the import. */
function moreBranches(field: string, now: unknown, was: unknown): boolean {
  if (field !== "branches" || !Array.isArray(now) || !Array.isArray(was)) return false;
  const given = [...(was as readonly unknown[])];
  return now.every((id) => {
    const at = given.indexOf(id);
    return at >= 0 && given.splice(at, 1).length === 1;
  });
}

/** The mark an object with openings in it got before marks held the margins cut around those. */
const olderMark = (el: BimElement, elements: ModelState["elements"]): string | undefined => {
  const cuts = hostedCuts(elements, el.id);
  return cuts.length === 0 ? undefined : keptSetsFingerprint(el, cuts.map((cut) => ({ ...fields(cut), cut: undefined })));
};

/**
 * `now` with the mark of `made`, when it has the older mark of just that: the same import, before marks held the
 * margins. Those are in the opening's own record, which is compared by itself.
 */
function withMarkOf(now: Fields, made: BimElement, again: ModelState): Fields {
  const [mark, plain] = [provenance(now).ifcSetsOf, withoutGroupPhasesAndStage(made)];
  if (mark === undefined || !keptSetsCurrent(plain, again.elements) || mark !== olderMark(plain, again.elements)) return now;
  return { ...now, provenance: { ...provenance(now), ifcSetsOf: provenance(fields(made)).ifcSetsOf } };
}

/**
 * What landing gives, with the older mark where the model has that. Landing takes a joint to a refused record off what
 * it was joined to, and renews the mark of that. Before it did, the object kept the mark it was planned with, though
 * nobody edited it. Everything else of the two is compared as ever.
 */
function withMarksAsHeld(landed: ModelState, planned: readonly BimElement[], held: ModelState["elements"]): ModelState {
  const older = planned.flatMap((was) => {
    const made = landed.elements[was.id];
    const mark = provenance(fields(was)).ifcSetsOf;
    if (!made || typeof mark !== "string" || provenance(fields(made)).ifcSetsOf === mark || provenance(fields(held[was.id])).ifcSetsOf !== mark) return [];
    return [[was.id, { ...made, provenance: { ...provenance(fields(made)), ifcSetsOf: mark } } as BimElement] as const];
  });
  return older.length === 0 ? landed : { ...landed, elements: { ...landed.elements, ...Object.fromEntries(older) } };
}

/**
 * How far above its level the file has an object that has no `placement` in the model, mm. A wall, a slab and a room
 * without one stand on their level. Null when nothing says where it stood: another kind, a room from before rooms kept
 * their height, or a place that says more than a height.
 */
function aboveLevel(now: Fields, was: Fields, changed: readonly string[]): number | null {
  const missing = changed.filter((k) => WHERE.has(k));
  if (missing.length === 0) return 0;
  // It says where it stood itself.
  if (now.placement !== undefined) return null;
  const at = fields(was.placement);
  const line = was.kind === "wall" && at.kind === "line";
  if (missing.some((k) => k !== "placement") || !(line || ((was.kind === "slab" || (was.kind === "room" && now.heightMm !== undefined)) && at.kind === "area"))) return null;
  const offsets = (line ? [at.startOffsetMm, at.endOffsetMm] : [at.offsetMm]).map(Number);
  const most = offsets.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
  if (Math.abs(most) > ROUNDING_MM) return most;
  return most === 0 && at.holes === undefined ? 0 : null;
}

/** The app shows where the link is now, which is where it was at the import only if nobody moved it since. */
const EXACT_PLACE = "read the link's exact place in the app (Linked models, Adjust position), if it wasn't moved since the import";

type LinkShift = readonly [x: number, y: number, z: number, turnDeg: number];

/** Which of `shifts` are the most that agree, by index: to 1 mm, on grids half a step apart, so that no group is split by where a step ends. */
function largestAlike(shifts: readonly LinkShift[]): readonly number[] {
  let most: readonly number[] = [];
  for (let grid = 0; grid < 8; grid += 1) {
    const at = new Map<string, number[]>();
    shifts.forEach(([x, y, z, turnDeg], i) => {
      // Equal origin shifts do not imply the same transform. moveOf already normalized the turn.
      const step = [x, y, z].map((v, axis) => Math.round(v + ((grid >> axis) & 1) / 2)).join() + "," + turnDeg;
      const alike = at.get(step);
      if (alike) alike.push(i);
      else at.set(step, [i]);
    });
    for (const alike of at.values()) if (alike.length > most.length) most = alike;
  }
  return most;
}

/** The link's place that would put every object where the model has it, when one does: metres and degrees, as the app keeps it. `up`: how far above it they all are, mm. */
function betterPlacement(pairs: ReadonlyArray<readonly [was: Vec2, now: Vec2]>, link: BasePlacement | undefined, up = 0): string | null {
  const first = pairs[0];
  if (!first) return null;
  const far = (p: readonly [Vec2, Vec2]) => Math.hypot(p[0].x - first[0].x, p[0].y - first[0].y);
  const last = pairs.reduce((a, b) => (far(b) > far(a) ? b : a), first);
  // The first point may lie between two centres that meet the required separation.
  if (far(last) < 100 && !hasPointPairAtLeast(pairs.map(([was]) => was), 100)) return null;
  const angle = (i: 0 | 1) => Math.atan2(last[i].y - first[i].y, last[i].x - first[i].x);
  const measured = ((angle(1) - angle(0)) * 180) / Math.PI + (link?.rotationDeg ?? 0);
  // Objects keep their place to a tenth of a millimetre or so, so the roundest numbers that fit are the ones it was given.
  for (const digits of [0, 1, 2, 3, 4, 5]) {
    const deg = Number((((measured + 540) % 360) - 180).toFixed(digits));
    const a = ((deg - (link?.rotationDeg ?? 0)) * Math.PI) / 180;
    const spin = (p: Vec2): Vec2 => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });
    const off = pairs.map(([was, now]) => ({ x: now.x - spin(was).x, y: now.y - spin(was).y }));
    const o = { x: off.reduce((s, v) => s + v.x, 0) / off.length, y: off.reduce((s, v) => s + v.y, 0) / off.length };
    if (off.some((v) => Math.hypot(v.x - o.x, v.y - o.y) > 0.3)) continue;
    // The place that was tried already.
    if (Math.hypot(o.x, o.y, up) < 0.3 && Math.abs(a) < 1e-6) return null;
    const from = spin({ x: link?.dx ?? 0, y: link?.dy ?? 0 });
    return [...[from.x + o.x, from.y + o.y, (link?.dz ?? 0) + up].map((v) => Number((v / 1000).toFixed(4)) + 0), deg + 0].join(",");
  }
  return null;
}

/** The link's label, when a level the import made has it in its name (a file with two storeys called the same). */
function labelOf(records: readonly Fields[]): string {
  for (const el of records) {
    if (el.kind !== "level" || !isRecord(el.source) || typeof el.name !== "string") continue;
    const own = String(el.source.storeyName).trim();
    const label = el.name.startsWith(`${own} (`) ? /^\((.+)\)(?: \d+)?$/.exec(el.name.slice(own.length + 1))?.[1] : undefined;
    if (label) return label;
  }
  return "";
}

function readBase(text: string, opts: IfcReadOptions): { read: ImportSource; file: StepFile } {
  try {
    const file = readStep(text);
    return { read: readIfcStepSource(file, opts), file };
  } catch (err) {
    throw new IfcBaseRefusal(`The --base file can't be read as IFC (${err instanceof Error ? err.message : String(err)}).`);
  }
}

const JOINED = new Set(["wall", "slab", "ceiling"]);

/** Export `model` onto `base`. Throws `IfcBaseRefusal` (or `StepPatchError`) when it can't be done exactly; nothing is half written. */
export function exportIfcOntoBase(input: IfcBaseExportInput): IfcBaseExportResult {
  // The meshes this reads are held for a model of its own, so none stay behind in one somebody has open.
  const drawnAs = globalThis.crypto.randomUUID();
  const close = Object.values(input.model.elements).some((el) => el.kind === MESH_FILE_KIND) ? meshFileBodies.open(drawnAs) : undefined;
  try {
    return byRecord(input, drawnAs);
  } finally {
    close?.();
  }
}

const keptPlaces = (places: Remembered["places"]): string => [...new Set(places.map(placeText))].join(" or ");

/** The export by the import's record. When there is none to go by, just the export without one. */
function byRecord(input: IfcBaseExportInput, drawnAs: string): IfcBaseExportResult {
  const { key, source } = theImport(withoutIfcImports(input.model));
  const said = rememberedImport(input.model.elements, `imp.${key}.`, source, input.base);
  if (said === null) return ontoBase(input, drawnAs);
  if (said === "damaged") return noting("The model's record of this import is damaged, or of another version of the linked model, so the export went on as if there were none.", () => ontoBase(input, drawnAs));
  const { then, places } = said;
  const { placement: asked, ...rest } = input;
  const kept = keptPlaces(places);
  const at = asked ? chosenPlace(places, asked, kept) : places[0];
  const agreed = places.every((p) => samePlace(p, at));
  let why = typeof then === "string" ? then : "";
  if (typeof then !== "string") {
    try {
      return ontoBase({ ...rest, ...(at ? { placement: at } : {}) }, drawnAs, then);
    } catch (err) {
      if (!(err instanceof RecordContradicted)) throw err;
      why = err.message;
    }
  }
  // A record the model contradicts may be wrong about the link too. Otherwise its place is tried, and checked as one that is given.
  const placement = asked || (typeof then === "string" && agreed) ? at : undefined;
  // One object that happens to lie right for the file's own place would be enough to take that, and move all others.
  if (!asked && !placement && !places.every((p) => samePlace(p))) throw new IfcBaseRefusal(`This is the file that was imported, but the import's record can't be gone by for where the link sat: ${why}. It has the link at ${kept} (x, y, z in metres, then degrees). Give the place it sat at with --base-placement${places.length > 1 ? "; no other than these is taken" : ""}. No file was written.`);
  return noting(`This is the file that was imported, but the rest of the import's record can't be gone by, so the export went on without it: ${why}. It has the link at ${kept}, and no other --base-placement is taken.`, () => ontoBase({ ...rest, ...(placement ? { placement } : {}) }, drawnAs, undefined, places));
}

/** An export whose report, or whose refusal, also says `note`. */
function noting(note: string, run: () => IfcBaseExportResult): IfcBaseExportResult {
  try {
    const { bytes, report } = run();
    return { bytes, report: { ...report, warnings: [note, ...report.warnings] } };
  } catch (err) {
    throw err instanceof IfcBaseRefusal ? new IfcBaseRefusal(`${err.message} ${note}`, err.objects) : err;
  }
}

/** The one import a model holds: its objects, its key in their ids, and what they say they came from. */
function theImport(model: ModelState): { readonly own: readonly BimElement[]; readonly key: string; readonly source: string } {
  const own = Object.values(model.elements).filter((el) => /^imp\.[^.]+\./.test(el.id));
  const keys = new Set(own.map((el) => el.id.split(".")[1]));
  const sources = new Set(own.flatMap((el) => provenance(fields(el)).source ?? []));
  const [key] = keys;
  const [source] = sources;
  if (key === undefined || typeof source !== "string") throw new IfcBaseRefusal("Nothing in this model was imported from an IFC file, so there is no file to write it back onto. Export it without --base.");
  if (keys.size > 1 || sources.size > 1) throw new IfcBaseRefusal(`This model holds objects from ${Math.max(keys.size, sources.size)} imported files, or from two versions of one. Only a model with one import can be written back onto its file.`);
  return { own, key, source };
}

/** `places` is where the records of this very file have the link. Without them, nothing shows that it is the file that was imported. */
function ontoBase(input: IfcBaseExportInput, drawnAs: string, then?: ImportThen, places?: Remembered["places"]): IfcBaseExportResult {
  const { base, placement } = input;
  const sameFile = then !== undefined || places !== undefined;
  /** Whether the link was put where every record has it. */
  const asKept = places?.every((p) => samePlace(p, placement)) ?? false;
  const model = withoutIfcImports(input.model);
  const { own, key, source } = theImport(model);
  const imported = `imp.${key}.`;

  // ------------------------------------------------------------ import the file again, beside everything else
  // Replay the original limits. Using today's settings can make an unchanged joint look edited.
  const mine = Object.values(model.elements).filter((el) => !el.id.startsWith(imported));
  const catalog = mine.filter((el) => el.kind === "service_catalog" && !gone(el));
  const neutral: ModelState = {
    ...model,
    settings: {
      ...DEFAULT_SETTINGS,
      ...(model.settings.packs ? { packs: model.settings.packs } : {}),
      connectorToleranceMm: then?.record.toleranceMm ?? DEFAULT_SETTINGS.connectorToleranceMm,
      minStraightMm: then?.record.minStraightMm ?? DEFAULT_SETTINGS.minStraightMm,
      tapEndClearanceMm: then?.record.tapEndClearanceMm ?? DEFAULT_SETTINGS.tapEndClearanceMm,
      minTapSpacingMm: then?.record.minTapSpacingMm ?? DEFAULT_SETTINGS.minTapSpacingMm,
    },
    elements: {},
    connections: [],
  };
  const referenceId = own.map((el) => provenance(fields(el)).ifcReferenceId).find((id) => typeof id === "string");
  const levelReference = own.map((el) => (el.kind === "level" ? el.source?.referenceId : undefined)).find((id) => id !== undefined);
  const meshFiles = Object.values(model.elements).some((el) => String(el.kind) === MESH_FILE_KIND);
  // The levels to import beside, and what gives what lands its phase and group.
  const levelsBeside = then ? [...then.met.values()].filter((el) => el.kind === "level") : mine.filter((el) => el.kind === "level" && !gone(el));
  const standIns = then?.organization() ?? [];
  const { products, storeys, storeyOf, unread, files, again, alone, reused, file } = withUpgradePolicy(() => true, () => {
    // The bytes read as the app reads them when it imports (a letter that isn't UTF-8 becomes a question mark there too).
    const { read, file } = readBase(new TextDecoder("utf-8", { fatal: false }).decode(base), { sourceId: source, label: then?.record.label || labelOf(own.map(fields)), disciplines: [], ...(placement ? { placement } : {}) });
    const importBeside = (materials: readonly BimElement[]) => {
      const beside: ModelState = { ...neutral, elements: Object.fromEntries([...levelsBeside, ...standIns, ...materials].map((el) => [el.id, el])) };
      const plan = planIfcImport(read, { model: beside, referenceId: typeof referenceId === "string" ? referenceId : levelReference ?? "", sourceKey: key, ...(then ? then.options() : meshFiles ? { meshFiles: true } : {}) });
      const landed = withMarksAsHeld(landImport(beside, plan.records).model, plan.records, model.elements);
      const again: ModelState = standIns.length === 0 ? landed : { ...landed, elements: Object.fromEntries(Object.entries(landed.elements).filter(([id]) => !standIns.some((el) => el.id === id))) };
      return { files: plan.meshFiles, again, beside };
    };
    const facts = {
      file,
      products: new Map(read.products.map((p) => [p.sourceId, { globalId: p.sourceId, entity: p.entity, name: p.name || null }])),
      storeys: read.storeys,
      storeyOf: new Map(read.products.map((p) => [p.sourceId, p.storeyId])),
      unread: read.unreadable.reduce((n, u) => n + u.count, 0),
    };
    if (then) {
      // The record holds the materials and layer sets the import used of the model's own, or whose names it wanted.
      const own = [...then.met.values()].filter((el) => el.kind === "service_catalog");
      const all = importBeside(own);
      if (!then.storeysHold(read, all.beside, key)) throw new RecordContradicted("the file's storeys don't go on the levels it says");
      // Also through a layer set the import made: it can name one of the model's materials.
      const made = Object.values(all.again.elements);
      const reused = new Set([...catalogUsed(made.filter((el) => el.id.startsWith(imported)), made)].filter((id) => then.met.has(id)));
      const without = reused.size === 0 ? all : importBeside(own.filter((el) => !reused.has(el.id)));
      return { ...facts, files: all.files, again: then.withNamesNow(all.again), alone: without.again, reused };
    }
    // The materials and layer sets the objects use are left out, so that the import makes them again to compare. One it
    // doesn't make was the model's own before the import, which used it: then that one has to be there.
    let used = catalogUsed(own, catalog);
    let alone = importBeside(catalog.filter((el) => !used.has(el.id)));
    // Objects that were deleted used some too.
    for (;;) {
      const more = catalogUsed(Object.values(alone.again.elements).filter((el) => el.id.startsWith(imported)), catalog.filter((el) => !used.has(el.id)));
      if (more.size === 0) break;
      used = new Set([...used, ...more]);
      const out = used;
      alone = importBeside(catalog.filter((el) => !out.has(el.id)));
    }
    const reused = new Set([...used].filter((id) => !alone.again.elements[id]));
    return {
      ...facts,
      ...(reused.size === 0 ? alone : importBeside(catalog.filter((el) => !used.has(el.id) || reused.has(el.id)))),
      alone: alone.again,
      reused,
    };
  });
  /** What an object that reading the file again doesn't give came in by, when a person chose its product or size then. */
  const chosen = (el: BimElement): string => (provenance(fieldsOf(el)).importChoices !== undefined ? "its product or size was chosen when it was imported, and this export can't choose it again" : "");
  if (!own.some((el) => again.elements[el.id])) {
    const picked = own.filter((el) => chosen(el) !== "");
    if (picked.length > 0) throw new IfcBaseRefusal("Reading this file again gives nothing this model has, and it holds pipes whose product or size was chosen when they were imported. Such a model can't be written back onto its file yet. Export it without --base.", picked.map((el) => ({ object: `pipe (${el.id})`, why: chosen(el) })));
    throw new IfcBaseRefusal(sameFile ? "Reading this file again gives nothing this model has: another version of MutinyBIM imported it. Export it without --base." : "Nothing in this model came from this IFC file. Give the file it was imported from.");
  }
  const words = (el: Fields): string => {
    if (isRecord(el.set)) return `property set "${String(el.set.name).slice(0, 80)}" (${String(el.id)})`;
    if (isRecord(el.entry)) return `${String(el.entry.type).replace(/_/g, " ")} "${String(el.entry.name ?? el.entry.id ?? el.id).slice(0, 80)}"`;
    const product = globalIdsOf(el).map((id) => products.get(id)).find((p) => p !== undefined);
    const name = [el.name, el.mark, isRecord(el.definition) ? el.definition.name : undefined].find((v) => typeof v === "string" && v !== "");
    return product ? objectWords(product) : `${String(el.kind).replace(/_/g, " ")}${typeof name === "string" ? ` "${name.slice(0, 80)}"` : ""} (${String(el.id)})`;
  };

  // ------------------------------------------------------------ compare, record by record
  const refused: Array<{ object: string; why: string }> = [];
  const missing: Fields[] = [];
  const moves = new Map<string, { readonly move: BaseMove | null; readonly el: Fields }>();
  // A single file object can back several records, including historical openings no longer made by the importer.
  const claim = (id: string, move: BaseMove | null, el: Fields): void => {
    const other = moves.get(id);
    if (!other) moves.set(id, { move, el });
    else if (!equal(other.move, move) && !(other.move && move && shiftedBy(other.move, move, { x: 0, y: 0 }))) {
      refused.push({ object: words(el), why: `the file has it as one object, and its pieces moved apart in the model: ${String(other.el.id)} and ${String(el.id)}` });
    }
  };
  const byId = new Map<string, BaseMove | null>();
  /** Differences from the file that `keepOriginal` lets through. */
  const unsure: Array<{ object: string; why: string }> = [];
  /** Edits the import's record shows, which it lets through too. */
  const edits: Array<{ object: string; why: string }> = [];
  const editedSince = (object: string, why: string): void => void edits.push({ object, why });
  /** What the import's record shows nobody edited, and this version reads otherwise. */
  const rereads: string[] = [];
  /** The objects among `unsure`. */
  const unsureIds = new Set<string>();
  /** Untouched objects the file puts elsewhere than when it was imported. */
  const placedOff: Array<{ object: string; why: string }> = [];
  const readsMore: string[] = [];
  const flowWarnings: string[] = [];
  /** Objects like the file's by all their own fields, whose mark, property sets or source aren't. */
  const onlyMark: Array<{ object: string; why: string }> = [];
  const pairs: Array<readonly [Vec2, Vec2]> = [];
  /** Records whose mark of the import differs: by which other fields, and whether the file still gives the same data for them. */
  const marksOff: Array<{ readonly by: string; readonly sameData: boolean }> = [];
  /** Those the file gives the same data for, and objects that are no longer as they were imported: the level they stand on may say why. */
  const offLevel: Fields[] = [];
  const editedHere: Fields[] = [];
  let placeProved = false;
  /** Whether something nobody can have moved there shows it: a mark that fits. Without one, an object can also have been moved to where the file has it. */
  let surelyProved = false;
  let unmarkedInPlace = 0;
  /** Objects that are elsewhere than in the file, each with the move of the whole link that would put it there. */
  const elsewhere: Array<{ readonly pair: readonly [Vec2, Vec2]; readonly shift: LinkShift }> = [];
  /** The middles of squared-off slabs whose box is where the file has it, and whether another is but for its sides. */
  const boxesFit: Vec2[] = [];
  let nearlyFits = false;
  let noted = 0;
  let stretched = 0;
  const wasMade = Object.values(again.elements).filter((el) => el.id.startsWith(imported));
  const levels = Object.values(again.elements).flatMap((el) => (el.kind === "level" ? [then?.levelNow(el) ?? el] : []));
  // A wall's mark covers the doors and windows in it, so one that slid is put back to check its wall.
  const unslid: Record<string, BimElement> = { ...model.elements };
  for (const made of wasMade) {
    const held = unslid[made.id];
    if (made.kind === "opening" && held?.kind === "opening") unslid[made.id] = { ...held, offset: made.offset };
  }
  /**
   * Whether an object's mark of the import fits. One from before marks held the margins of the openings fits in that
   * form too, when nobody changed those: each is as the file gives it, or the opening's own mark, which holds them, fits.
   */
  const markFits = (el: BimElement): boolean => {
    if (keptSetsCurrent(el, unslid)) return true;
    const mark = provenance(fields(el)).ifcSetsOf;
    if (mark === undefined || mark !== olderMark(el, unslid)) return false;
    const given = new Map(hostedCuts(again.elements, el.id).map((cut) => [fields(cut).id, fields(cut).cut]));
    return hostedCuts(unslid, el.id).map(fields).every((cut) => {
      const opening = unslid[String(cut.id)];
      return equal(cut.cut, given.get(cut.id)) || (opening !== undefined && keptSetsCurrent(opening, unslid));
    });
  };
  /**
   * Whether an object is as it landed. The import's record also has a fingerprint of one without a mark, and says which
   * phase and group were given: another one shows as a difference from what the file gives.
   */
  const asLanded = (el: BimElement): boolean => markFits(el) || (then !== undefined && (then.asMade(el, unslid) || markFits(withoutGroupPhasesAndStage(el))));
  /** For what the import made without a mark, whether its record tells an edit from another reading. Noted when it does. */
  const toldByRecord = (el: BimElement, changed: readonly string[], how: string): boolean => {
    // The fingerprint holds neither of these.
    if (!then?.knows(el) || changed.includes("partition") || changed.includes("provenance")) return false;
    if (then.asMade(el, unslid)) rereads.push(words(fieldsOf(el)));
    else editedSince(words(fieldsOf(el)), how);
    return true;
  };
  /**
   * Whether an object's mark fits once its group, phases and construction stage are left out. No mark holds them: the
   * active group and phase are given after it is made, and it leaves out what an import rule gave. So this can't tell
   * one a person gave since from one the import gave.
   */
  const assignedOnly = (el: BimElement): boolean => !markFits(el) && markFits(withoutGroupPhasesAndStage(el));
  /** Those an object has, or that differ from what the file gives, by field. */
  const assigned = (el: Fields, changed: readonly string[] = []): string => ASSIGNED.filter((key) => el[key] !== undefined || changed.includes(key)).join(", ");
  // A shared property set is compared on its own, so the objects that name it are read with the file's.
  const withSets = { ...model.elements, ...Object.fromEntries(wasMade.flatMap((el) => (String(el.kind) === "ifc_set" ? [[el.id, el] as const] : []))) };
  /** Whether the file gives an object the same property sets. One that names a shared set the model doesn't have, or had deleted, doesn't have the same. */
  const sameSets = (held: BimElement, made: BimElement): boolean =>
    equal(keptSetsOf(held, withSets), keptSetsOf(made, again.elements)) && sharedKeptSetIds(held).every((id) => withSets[id] !== undefined && !gone(withSets[id]));
  /** Whether the file still gives an object the same source and property sets. */
  const sameData = (held: BimElement, made: BimElement): boolean =>
    sameOrigin(provenance(fieldsOf(held)), provenance(fieldsOf(made)), { ifcSets: 0, ifcSetsOf: 0 }) && sameSets(held, made);
  /** The property sets an object lists, one by one in its order: a shared one as its record holds it, or null without one. */
  const setsListed = (el: Fields, elements: Readonly<Record<string, BimElement>>): readonly unknown[] => {
    const { ifcSets } = provenance(el);
    return (Array.isArray(ifcSets) ? ifcSets : []).map((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.shared !== "string") return entry;
      const record = elements[entry.shared];
      return record === undefined || gone(record) || String(record.kind) !== "ifc_set" ? null : (fields(record).set ?? null);
    });
  };
  /**
   * Whether two objects' sources differ only in where the same property sets are stored. The import keeps a set that one
   * object uses on that object, and a set that several use as a record of its own. So a set moves to a record once this
   * version makes another object that uses it, though nobody edited it. Each is compared by itself: `keptSetsOf` merges
   * those of one name, which would hide an edit to a value another overrides.
   */
  const setsStoredElsewhere = (now: Fields, was: Fields): boolean =>
    sameOrigin(provenance(now), provenance(was), { ifcSets: 0 }) && equal(setsListed(now, withSets), setsListed(was, again.elements));
  const levelsHeld = Object.values(model.elements).filter((el) => el.kind === "level" && !gone(el));
  /**
   * The level an object stands on in the model, when it is at the height of the object's storey in the file. The mark
   * holds a level's name only, and another level can have that name by now. (Renaming a level renews the marks of the
   * untouched objects on it, so the new name alone doesn't show here; `levelOff` reports it.)
   */
  const levelAtStorey = (now: Fields): string | null => {
    const storey = storeys.find((s) => globalIdsOf(now).some((id) => storeyOf.get(id) === s.sourceId));
    const level = levelsHeld.find((l) => l.id === levelIdOf(now, levelsHeld));
    // The record says which level the storey went on. One raised or lowered since is refused by itself.
    if (then) return storey && level && then.storeys[storey.sourceId] === level.id ? level.id : null;
    return storey && level?.kind === "level" && !heightOff(level.elevationMm, storey) ? level.id : null;
  };
  /** Whether an untouched object is where the file has it: on the same level, at its height, and nowhere else by its own fields. A door goes by its wall. */
  const inPlace = (now: Fields, was: Fields, changed: readonly string[]): boolean =>
    changed.every((k) => !WHERE.has(k) || now[k] === undefined || shiftedBy(now[k], was[k], { x: 0, y: 0 }, IMPORT_ROUNDING_MM)) && (was.kind === "opening" || (levelAtStorey(now) !== null && levelAtStorey(now) === levelIdOf(was, levels)));
  /** Those of `ASSIGNED` that aren't as the import gave them. Without its record, any at all: nothing says which were active then. */
  const reassigned = (held: BimElement): boolean => (then ? !then.assignedThen(held) : withoutGroupPhasesAndStage(held) !== held);
  /**
   * A slab this version keeps in its exact shape, as a part, where an earlier one squared off its slanted edges: whether
   * it is as it was imported, but for its group or phase, or edited since. Null when that can't be told, or its source or
   * property sets aren't the file's. The two records have few fields alike, so everything an edit can touch is asked for
   * by itself.
   */
  const squaredOff = (held: BimElement, made: BimElement): "untouched" | "assigned" | "edited" | null => {
    if (held.kind !== "slab" || made.kind !== "part") return null;
    const [now, was] = [fieldsOf(held), fieldsOf(made)];
    // A part has no subtype of its own: it is written back as its type says.
    if (!sameOrigin(provenance(now), provenance(was), { ifcSets: 0, ifcSetsOf: 0, ifcSubtype: 0 })) return null;
    if (!sameSets(held, made)) return null;
    const marked = provenance(now).ifcSetsOf !== undefined;
    if (!marked && then?.record.made?.[held.id] === undefined) return null;
    if (!asLanded(held) && !assignedOnly(held)) return then?.asMade(then.asAssigned(held), unslid) ? "assigned" : "edited";
    if (reassigned(held)) return "assigned";
    const level = levelsHeld.find((l) => l.id === levelAtStorey(now));
    if (level?.kind !== "level") return null;
    // The record's fingerprint leaves the partition out: its level and zone are compared. Its discipline follows the
    // class the import took, which differs for a part, and nothing in the app changes it.
    return marked || equal({ ...fields(now.partition), discipline: 0 }, { ...fields(was.partition), level: level.name, discipline: 0 }) ? "untouched" : "edited";
  };
  const slabs = new Map<string, "untouched" | "assigned" | "edited">();
  /** The types and mesh files that come with those parts: the model has no use for them. */
  const withExact = new Set<string>();
  for (const made of wasMade) {
    const held = model.elements[made.id];
    const type = made.kind === "part" ? again.elements[made.typeId] : undefined;
    if (type?.kind !== "part_type") continue;
    if (held !== undefined && !gone(held)) {
      const how = squaredOff(held, made);
      if (how === null) continue;
      slabs.set(made.id, how);
    } else if (!partTypeIsSlab(type)) continue;
    for (const id of [type.id, ...meshFileIdsOf(type.definition)]) withExact.add(id);
  }
  // Walls first: a door's place follows its wall's.
  for (const made of wasMade.sort((a, b) => Number(a.kind === "opening") - Number(b.kind === "opening"))) {
    const was = fieldsOf(made);
    const held = model.elements[made.id];
    if (held === undefined || gone(held)) {
      if (!withExact.has(made.id)) missing.push(was);
      continue;
    }
    // A slab and the part it is now hold different points, so their boxes say where each is.
    const apart = held.kind === "slab" && made.kind === "part" ? boxesApart(held, made, levelsHeld, again) : null;
    const slab = slabs.get(made.id);
    if (slab !== undefined) {
      const now = fieldsOf(held);
      if (NOTES.some((key) => now[key] !== undefined)) noted += 1;
      const sameHeight = apart !== null && apart.upMm <= IMPORT_ROUNDING_MM;
      const matches = sameHeight && apart.planMm <= IMPORT_ROUNDING_MM;
      const near = sameHeight && apart.planMm <= SIDES_PAST_MM + IMPORT_ROUNDING_MM;
      // Sides that reach past the flat face shift the middle, which says nothing about the link.
      if (apart && (matches || !near || then)) pairs.push([apart.was, apart.now]);
      if (matches && slab !== "edited") boxesFit.push(apart.was);
      else if (then && near && slab !== "edited") nearlyFits = true;
      if (slab !== "untouched") {
        refused.push({ object: words(was), why: slab === "edited" ? "no longer as it was imported: it was edited here" : `apart from ${assigned(now, ASSIGNED.filter((key) => !equal(now[key], was[key])))} it is as it was imported` });
        continue;
      }
      // The record shows that this is the very file, so the slab is in it as it was.
      // Another height can be a level that was raised since, which is told below.
      if (then && apart && apart.planMm > SIDES_PAST_MM + IMPORT_ROUNDING_MM) {
        marksOff.push({ by: "placement", sameData: true });
        continue;
      }
      if (then) rereads.push(words(was));
      else if (!matches) {
        marksOff.push({ by: "placement", sameData: true });
        offLevel.push(now);
        refused.push({ object: words(was), why: apart ? `its box in the file is up to ${tidy(Math.ceil(Math.max(apart.planMm, apart.upMm) * 10) / 10)} mm from the slab's${near ? `, which may be its sides: they could reach up to ${SIDES_PAST_MM} mm past its flat face` : ""}` : "nothing says how big it is in the file" });
        continue;
      } else {
        unsure.push({ object: words(was), why: "untouched here, but this version of MutinyBIM reads its exact shape, and the model has it squared off: only the box round it was compared with the file" });
        for (const id of globalIdsOf(was)) unsureIds.add(id);
      }
      byId.set(made.id, null);
      for (const id of globalIdsOf(was)) claim(id, null, was);
      continue;
    }
    const warning = keptFlowWarning(held);
    if (warning) flowWarnings.push(`${words(was)}: ${warning}`);
    const now = withMarkOf(fieldsOf(held), made, again);
    const differing = changedFields(now, was);
    const changed = differing.includes("provenance") && setsStoredElsewhere(now, was) ? differing.filter((k) => k !== "provenance") : differing;
    if (notesDiffer(now, was)) noted += 1;
    if (changed.length > 0 && unmarked(made) && toldByRecord(held, changed, `differs in ${whatChanged(now, was, changed)}`)) continue;
    // An edit never touches where a record came from, so a difference there is the file's, the link's or the importer's.
    const asImported = !changed.includes("provenance");
    const facts = changed.filter((k) => k !== "provenance");
    const marked = provenance(now).ifcSetsOf !== undefined;
    const same = changed.length > 0 && sameData(held, made);
    // The mark fits just as well once one of these is taken off, so it doesn't show that nobody did.
    const reassigned = changed.some((k) => ASSIGNED.includes(k));
    const fits = asLanded(held);
    const untouched = same && fits && !reassigned && inPlace(now, was, changed);
    if (!asImported && !untouched) {
      // Its mark is there and no longer fits, or can't show the edit, so it was edited here, whatever the file gives for it now.
      if (same && marked && facts.length > 0 && (!fits || reassigned)) {
        const only = fits || assignedOnly(held);
        const differs = `differs from the file in: ${whatChanged(now, was, facts)}`;
        refused.push({ object: words(was), why: only ? `${differs}; apart from ${assigned(now, changed)} it is as it was imported` : `no longer as it was imported; ${differs}` });
        if (!only) editedHere.push(now);
        continue;
      }
      marksOff.push({ by: whatChanged(now, was, facts), sameData: same });
      if (same) offLevel.push(now);
      // Only the doors in it differ, or its property sets.
      if (facts.length === 0) {
        onlyMark.push({ object: words(was), why: same ? "the doors or windows in it differ, or the name of its level" : "its property sets or source differ" });
        continue;
      }
    }
    const [a, b] = apart ? [apart.was, apart.now] : [anchorOf(was), anchorOf(now)];
    // A hosted opening is measured along its wall, so it doesn't show where the link is.
    if (a && b && was.kind !== "opening" && globalIdsOf(was).length > 0) {
      pairs.push([a, b]);
      if (changed.length === 0 || untouched || (asImported && provenance(was).ifcSetsOf !== undefined) || then?.asMade(made, again.elements)) placeProved = true;
      if (untouched || (asImported && provenance(was).ifcSetsOf !== undefined)) surelyProved = true;
      else if (changed.length === 0) unmarkedInPlace += 1;
    }
    let move = untouched ? null : moveOf(now, was, changed);
    if (untouched) {
      const above = aboveLevel(now, was, changed);
      if (above) placedOff.push({ object: words(was), why: `the file has it ${tidy(Math.abs(above))} mm ${above > 0 ? "above" : "below"} its level, and it stood on it when it was imported` });
      else if (above === 0 && facts.length > 0 && facts.every((k) => saysMore(now[k], was[k]) || moreBranches(k, now[k], was[k]))) readsMore.push(...globalIdsOf(was).slice(0, 1));
      else if (facts.length > 0) {
        unsure.push({ object: words(was), why: `untouched here, but differs from the file in: ${whatChanged(now, was, facts)}` });
        for (const id of globalIdsOf(was)) unsureIds.add(id);
      }
      if (was.kind === "opening") move = byId.get(String(was.hostId)) ?? null;
    } else if (was.kind === "opening" && changed.every((k) => k === "offset")) move = openingMove(now, was, fieldsOf(model.elements[String(was.hostId)] ?? held), byId.get(String(was.hostId)) ?? null);
    // Without a mark, a place this near can be the import's rounding or a person's nudge.
    const slid = was.kind !== "opening" || Math.abs(Number(now.offset) - Number(was.offset)) > ROUNDING_MM;
    if (!marked && move !== null && slid && roundingApart(now, was, changed)) {
      unsure.push({ object: words(was), why: `within ${IMPORT_ROUNDING_MM} mm of the file's place: rounded by the import, or moved here` });
      for (const id of globalIdsOf(was)) unsureIds.add(id);
      if (was.kind !== "opening") {
        placeProved = true;
        unmarkedInPlace += 1;
      }
      move = was.kind === "opening" ? byId.get(String(was.hostId)) ?? null : null;
    }
    if (move === "changed") {
      if (JOINED.has(made.kind) && changed.every((k) => ["start", "end", "outline", "placement"].includes(k))) stretched += 1;
      const plainRecord = globalIdsOf(was).length === 0;
      const users = !plainRecord ? [] : own.filter((el) => el.id !== made.id && JSON.stringify(el).includes(`"${made.id}"`)).slice(0, 5).map((el) => words(fieldsOf(el)));
      // A system can have a GlobalId of its own, and is only what its objects are in.
      const untold = unmarked(made) && (plainRecord || made.kind === "mep_system");
      (untold ? unsure : refused).push({ object: words(was), why: `${untold ? "differs in" : "changed"}: ${whatChanged(now, was, changed)}${users.length > 0 ? `; used by ${users.join(", ")}` : ""}` });
      continue;
    }
    byId.set(made.id, move);
    if (move && a && b && was.kind !== "opening" && globalIdsOf(was).length > 0) {
      const turned = rotatePlanVector(a, move.turnDeg);
      elsewhere.push({ pair: [a, b], shift: [b.x - turned.x, b.y - turned.y, move.by.z, move.turnDeg] });
    }
    for (const id of globalIdsOf(was)) claim(id, move, was);
  }

  // The model's own that the import used, or that its objects use by now, against the copies its record keeps.
  const usedNow = catalogUsed(own, catalog);
  for (const id of then ? new Set([...reused, ...usedNow]) : []) {
    const was = then?.met.get(id);
    const held = model.elements[id];
    if (!was) continue;
    if (!held || gone(held)) refused.push({ object: words(fieldsOf(was)), why: "the import used it, and it was deleted since" });
    else {
      const [now, before] = [fieldsOf(held), fieldsOf(was)];
      const changed = changedFields(now, before);
      if (changed.length > 0) editedSince(words(now), `differs in ${whatChanged(now, before, changed)}`);
    }
  }
  const levelEdits: string[] = [];
  if (then) {
    // Objects stand on it in the model or by the file. The file has those at the old height, and nothing here moves a storey.
    const stoodOn = new Set([...own.map((el) => levelIdOf(fieldsOf(el), levelsHeld)), ...wasMade.map((el) => levelIdOf(fieldsOf(el), levels))]);
    for (const { id, object, how, moves: takesAlong } of then.levelsEdited()) {
      if (takesAlong && stoodOn.has(id)) refused.unshift({ object, why: `${how}, with imported objects on it` });
      else levelEdits.push(`${object}: ${how}`);
    }
  }

  // What else the import makes, without a mark of the import on it: materials, layer sets, mesh files.
  const beside = Object.values(again.elements).filter((el) => !el.id.startsWith(imported) && el.kind !== "level" && !reused.has(el.id) && !(then ? then.met.has(el.id) : el.kind === "service_catalog" && alone.elements[el.id] === model.elements[el.id]));
  const unmade: Fields[] = [];
  for (const made of beside) {
    const held = model.elements[made.id];
    if (!held || gone(held)) {
      if (!withExact.has(made.id)) unmade.push(fieldsOf(made));
      continue;
    }
    const [now, was] = [fieldsOf(held), fieldsOf(made)];
    const changed = changedFields(now, was);
    if (changed.length === 0 || toldByRecord(held, changed, `differs in ${whatChanged(now, was, changed)}`)) continue;
    unsure.push({ object: words(now), why: `differs in: ${whatChanged(now, was, changed)}, or the model had its own before the import` });
  }

  // A material or layer set the objects use that reading the file again neither makes nor uses, under that id.
  const usedAgain = catalogUsed(wasMade, Object.values(again.elements));
  const notLedTo = new Set([...usedNow, ...reused].filter((id) => !usedAgain.has(id)));
  for (const id of notLedTo) {
    const el = model.elements[id];
    // One of the model's own is compared with its copy above.
    if (el && !then?.met.has(id) && !toldByRecord(el, [], "and reading this file again doesn't lead to it")) unsure.push({ object: words(fieldsOf(el)), why: "imported objects use it, and reading this file again doesn't lead to it" });
  }

  // Turned round its middle, by a half or for a square a quarter, a box is the same box. So one of them, or several round
  // one middle, shows where the link sat only when nothing would be written as moved.
  const [middle] = boxesFit;
  const apartEnough = hasPointPairAtLeast(boxesFit, 100);
  if (apartEnough) surelyProved = true;
  if (apartEnough || ((middle !== undefined || nearlyFits) && ![...moves.values()].some((m) => m.move))) placeProved = true;
  const noneInPlace = middle !== undefined || nearlyFits ? "only the box of a slab is where the file has it, which a turned link can leave as it is" : "not one object is where the file has it";

  if (then && marksOff.length + placedOff.length > 0) {
    const off = [...onlyMark, ...placedOff].map((o) => o.object);
    throw new RecordContradicted(`${count(marksOff.length + placedOff.length, "imported object")} ${marksOff.length + placedOff.length === 1 ? "doesn't" : "don't"} read back beside the levels and materials it kept${off.length > 0 ? `, such as ${listed(off)}` : ""}`);
  }
  if (then && !placeProved && pairs.length > 0) throw new RecordContradicted(`${noneInPlace}, with the link there`);
  // Without the record, no more than objects without a mark shows the link's place.
  const placeUnsure = !sameFile && placeProved && !surelyProved;
  const together = placeUnsure && !placement ? largestAlike(elsewhere.map((o) => o.shift)).flatMap((i) => elsewhere[i] ?? []) : [];
  const stayed = unmarkedInPlace + boxesFit.length;
  const likelier = together.length > stayed ? betterPlacement(together.map((o) => o.pair), undefined, together[0]?.shift[2]) : null;
  if (likelier !== null) {
    // Marks that don't fit speak against 0,0,0,0, and it would stop there.
    const orMoved = marksOff.length === 0;
    throw new IfcBaseRefusal(`${together.length} imported objects are moved or turned together from where the file has them, and only ${stayed} ${stayed === 1 ? "is" : "are"} in place.${orMoved ? " Nothing in the model shows whether the link was moved or the objects were." : ""} The link's place is where the linked IFC sat in the model when it was imported. If the link was moved or turned before the import, try --base-placement ${likelier} (x, y, z in metres, then degrees), or ${EXACT_PLACE}. That number is wrong if those objects were also moved in the model.${orMoved ? " If the link was never moved, and you moved those objects together, give --base-placement 0,0,0,0." : ""} No file was written.`);
  }
  const better = placeProved ? null : betterPlacement(pairs, placement);
  if (better !== null && places) throw new IfcBaseRefusal(`Every object is off by the same shift${asKept ? " from where the file has it with the link where the import kept it" : `. If the link sat at ${keptPlaces(places)}, give that with --base-placement`}. If you moved every object yourself, it can't be exported this way yet. No file was written.`);
  if (better !== null) throw new IfcBaseRefusal(`Every object is off by the same shift, so the link seems to have been placed elsewhere when it was imported. Try --base-placement ${better} (x, y, z in metres, then degrees), or ${EXACT_PLACE}. That number is right only if the link was moved or turned in the app: if it wasn't, the file was edited since the import, so give the file that was imported. If you moved every object yourself, this can't be told from a link that was moved, and it can't be exported this way yet.`);
  // Not something a person changed, as far as can be told, so it isn't called that.
  const differ = [...onlyMark, ...refused].slice(0, 5).map((o) => ({ ...o, why: o.why.replace(/^changed: /, "differs in: ") }));
  // The model's own levels the file's storeys were put on: where the import puts the objects of each storey.
  const standsFor = new Set<string>();
  const levelsOff = storeys.flatMap((storey) => {
    const on = wasMade.filter((el) => el.kind !== "opening").map(fieldsOf).filter((el) => globalIdsOf(el).some((id) => storeyOf.get(id) === storey.sourceId)).map((el) => levelIdOf(el, levels)).find((id) => id !== null);
    const level = levels.find((l) => l.id === on);
    if (!level || level.id.startsWith(imported)) return [];
    standsFor.add(level.id);
    return levelOff(level, storey) ?? [];
  });
  /** How the levels these objects stand on in the model differ from their storeys in the file. A door goes by its wall. */
  const levelsUnder = (objects: readonly Fields[]) => {
    const seen = new Map<string, { readonly id: string; readonly byImport: boolean; readonly free: boolean; readonly how: string }>();
    for (const el of objects) {
      const storey = storeys.find((s) => globalIdsOf(el).some((id) => storeyOf.get(id) === s.sourceId));
      if (!storey) continue;
      const held = el.kind === "opening" ? model.elements[String(el.hostId)] : model.elements[String(el.id)];
      // A wall names its level only, and two can have that name by now: then the one nearest the storey.
      const offBy = (l: BimElement): number => (l.kind === "level" ? Math.abs(l.elevationMm - storey.elevationMm) : 0);
      const level = held && [...levelsHeld].sort((a, b) => offBy(a) - offBy(b)).find((l) => levelIdOf(fieldsOf(held), [l]) === l.id);
      const how = levelOff(level, storey);
      if (level && how !== null) seen.set(level.id, { id: level.id, byImport: level.id.startsWith(imported), free: nameIsFree(level, storey, levelsHeld, storeys), how });
    }
    return [...seen.values()];
  };
  if (placedOff.length > 0) throw new IfcBaseRefusal(`The original file has ${count(placedOff.length, "object")} at another height than when it was imported, and nobody moved ${placedOff.length === 1 ? "it" : "them"} in the model: ${sameFile ? "another version of MutinyBIM read it" : "the file was edited since the import, or another version of MutinyBIM read it. Give the file that was imported"}. No file was written.`, placedOff);
  // A door edited in a wall that reads differently now takes the wall's mark with it; the door says why.
  if (marksOff.length > 0 && (refused.length === 0 || levelsOff.length > 0 || marksOff.some((m) => m.by !== "" || !m.sameData))) {
    const start = `${marksOff.length} of the ${count(wasMade.length - missing.length, "imported object")} still in the model don't read back from this file as they were imported.`;
    // One the import made was as the file has it. One the model had may have been otherwise before the import.
    const sure = storeys.flatMap((storey) => {
      const made = wasMade.find((el) => el.kind === "level" && el.source?.storeyId === storey.sourceId);
      return (made && levelOff(model.elements[made.id], storey)) ?? [];
    });
    const takers = nameTakers(levelsHeld.filter((l) => !l.id.startsWith(imported)), storeys);
    if ((levelsOff.length > 0 || sure.length > 0 || takers.size > 0) && marksOff.every((m) => m.sameData)) {
      const ownUnder = (objects: readonly Fields[]) => levelsUnder(objects).filter((l) => !l.byImport);
      // When the levels under them are as in the file, another one took the name or the place of theirs.
      const under = ownUnder(offLevel);
      const beneath = under.length > 0 || sure.length > 0 ? under : ownUnder(own.map(fieldsOf));
      // One that took another storey's name comes first. Beside it, a level whose own name changes nothing isn't to blame.
      const maybe = [
        ...[...takers].map(([id, how]) => beneath.find((l) => l.id === id)?.how ?? how),
        ...beneath.filter((l) => !takers.has(l.id) && !(takers.size > 0 && l.free)).map((l) => l.how),
      ];
      const reason = sure.length > 0
        ? `: ${listed(sure, "; ")}. Undo that, then export again.${maybe.length > 0 ? ` These differ too, maybe since before the import: ${listed(maybe, "; ")}.` : ""}`
        : `. What differs: ${listed(maybe.length > 0 ? maybe : levelsOff, "; ")}. If you changed that since the import, change it back, then export again.`;
      throw new IfcBaseRefusal(`${start} The file gives the same data for them, so the likely reason is a level changed after the import${reason} Otherwise ${asKept ? "" : "the link was placed elsewhere (--base-placement), or "}another version of MutinyBIM imported the file.`, differ);
    }
    throw new IfcBaseRefusal(`${start} Either ${sameFile ? "" : "this isn't the file that was imported, or it was edited since, or "}${asKept ? "" : "the link was placed elsewhere (--base-placement), or "}another version of MutinyBIM imported it, or a level or material the model had before the import was changed or deleted. No file was written. ${sameFile ? "Import it" : "If the file is the right one, import it"} again into a new model and make your changes there, or export without --base, which writes a new file.`, differ);
  }
  const sentence = noneInPlace.replace(/^./, (c) => c.toUpperCase());
  if (!placeProved && pairs.length > 0) throw new IfcBaseRefusal(sameFile ? `${sentence}, so nothing shows that the link sat there.` : `${sentence}, so nothing shows that this is the file, and the place, it was imported from. Check the file and --base-placement, and ${EXACT_PLACE}.`, refused.slice(0, 5));

  // ------------------------------------------------------------ what the file doesn't have
  const notAgain = own.filter((el) => !again.elements[el.id] && !gone(el));
  // A product without a body, such as a historical opening, can still be in the file. Its GlobalId must
  // name exactly one parsed root. A comment or a property set bearing the same text cannot stand in for it.
  const inFile = new Set<string>();
  const records = new Map<string, number>();
  if (notAgain.length > 0) {
    for (const { id, globalId, type } of rootedEntities(file)) {
      const had = records.get(globalId) ?? 0;
      if (had > 0) inFile.delete(globalId);
      else if (products.has(globalId) || ((file.entities.get(id)?.args.length ?? 0) >= 7 && isProductClass(schemaEntity(type)))) inFile.add(globalId);
      records.set(globalId, had + 1);
    }
  }
  for (const el of notAgain) {
    const record = fieldsOf(el);
    const ids = globalIdsOf(record);
    if (NOTES.some((key) => record[key] !== undefined)) noted += 1;
    if (unmarked(el) && toldByRecord(el, [], "and reading this file again doesn't give it")) continue;
    // The importer can stop making something, or make it otherwise. The object has to be untouched, in the file, and on its storey.
    const kept = ids.length > 0 ? asLanded(el) && then?.assignedThen(el) !== false && ids.every((id) => inFile.has(id)) && (el.kind === "opening" || levelAtStorey(record) !== null) : unmarked(el);
    const edited = ids.length > 0 && provenance(record).ifcSetsOf !== undefined && !markFits(el) && !assignedOnly(el) ? ", and it is no longer as it was imported: it was moved or edited here" : "";
    const off = ids.find((id) => !inFile.has(id));
    const named = off === undefined ? 0 : records.get(off) ?? 0;
    const unnamed = off === undefined ? "" : `, and ${named === 0 ? "nothing in the file has its GlobalId" : named === 1 ? "what has its GlobalId in the file isn't an object" : `${named} records of the file have its GlobalId`}`;
    const placed = ids.length > 0 && assignedOnly(el) ? `, and apart from ${assigned(record)} it is as it was imported` : "";
    (kept ? unsure : refused).push({ object: words(record), why: `reading this file again doesn't give this object${chosen(el) && `: ${chosen(el)}`}${unnamed}${edited}${placed}` });
    if (edited) editedHere.push(record);
    if (kept) for (const id of ids) {
      claim(id, el.kind === "opening" ? byId.get(el.hostId) ?? null : null, record);
      unsureIds.add(id);
    }
  }
  const lost = new Set(missing.map((el) => String(el.id)));
  const joins = (list: readonly Connection[]) => new Map(list.filter((c) => [c.a, c.b].some((r) => r.elementId.startsWith(imported)) && ![c.a, c.b].some((r) => lost.has(r.elementId))).map((c) => [canonicalJson([c.a, c.b].map((r) => canonicalJson(r)).sort()), c]));
  const [joinsNow, joinsWere] = [joins(model.connections), joins(again.connections)];
  for (const [k, c] of [...joinsNow, ...joinsWere]) {
    if (joinsNow.has(k) && joinsWere.has(k)) continue;
    const end = (id: string): string => {
      const el = model.elements[id];
      return el ? words(fieldsOf(el)) : id;
    };
    refused.push({ object: end(c.a.elementId), why: `${joinsNow.has(k) ? "newly connected to" : "no longer connected to"} ${end(c.b.elementId)}` });
  }
  // What an ordinary export would write is its own to say. It draws imported meshes, whose files this import has just made.
  for (const digest of meshFileDigestsOf(model.elements)) {
    const bytes = files?.get(digest) ?? meshFileBodies.file(model.modelId, digest);
    if (bytes) meshFileBodies.add(drawnAs, digest, bytes);
  }
  const drawn: ModelState = { ...model, modelId: drawnAs };
  const ordinary = (without: ReadonlySet<string>) => exportIfc({
    model: without.size === 0 ? drawn : { ...drawn, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => !without.has(id))) },
    project: { id: model.modelId, name: model.modelId }, timeStamp: "2026-01-01T00:00:00Z", fileName: "check.ifc",
  });
  const written = ordinary(new Set());
  // What the model had before the import isn't the file's to have. The rest is compared without it.
  const older = mine.filter((el) => !gone(el) && then?.before(el) === "same");
  const olderIds = new Set<string>(older.map((el) => el.id));
  const plain = older.length > 0 ? ordinary(olderIds) : written;
  const leftOut = older.filter((el) => el.kind !== "organization" || el.entry.type !== "settings").map((el) => (el.kind === "site" ? "the true north and shared coordinates" : el.kind === "grid" ? `grid line "${el.label}"` : words(fieldsOf(el))));
  const unwritten = new Map<string, BimElement[]>();
  const otherLevels: string[] = [];
  for (const el of mine) {
    // Compared above, or below with the file's (`reusedOff`).
    if (gone(el) || olderIds.has(el.id) || reused.has(el.id) || notLedTo.has(el.id) || beside.some((b) => b.id === el.id)) continue;
    const record = fieldsOf(el);
    const from = provenance(record).ifcGlobalId;
    if (typeof from === "string" && products.has(from)) refused.push({ object: words(record), why: `a copy (${el.id}); only the original is in the file` });
    else if (el.kind === "level") {
      if (!standsFor.has(el.id)) otherLevels.push(el.name);
    } else if (written.report.globalIds[el.id] !== undefined) refused.push({ object: words(record), why: notInFile(el, then) });
    else unwritten.set(el.kind, [...(unwritten.get(el.kind) ?? []), el]);
  }
  // The export doesn't say which records it reads without giving them a GlobalId (grid lines, the site), so it is
  // asked: a kind whose records make no difference to the file isn't in it.
  const idsOf = (els: Iterable<readonly BimElement[]>): ReadonlySet<string> => new Set([...olderIds, ...[...els].flat().map((el) => el.id)]);
  const matters = unwritten.size > 0 && ordinary(idsOf(unwritten.values())).text !== plain.text;
  const matter = new Set(matters && unwritten.size > 1 ? [...unwritten].flatMap(([kind, els]) => (ordinary(idsOf([els])).text === plain.text ? [] : [kind])) : []);
  const notIncluded: Record<string, number> = {};
  for (const [kind, els] of unwritten) {
    // When none makes a difference alone but all of them together do, any of them may be the one.
    if (!matters || (matter.size > 0 && !matter.has(kind))) notIncluded[kind] = els.length;
    else refused.push(...els.slice(0, 1).map((el) => ({ object: `${els.length > 1 ? `${els.length} ${kind.replace(/_/g, " ")} records, such as ` : ""}${words(fieldsOf(el))}`, why: notInFile(el, then) })));
  }
  const unusedMaterials = (unwritten.get("service_catalog") ?? []).map((el) => words(fieldsOf(el)));
  const { off: materialsOff, compared } = reusedOff(wasMade, alone, again);
  // Such as one that only a column's material text names.
  const notCompared = [...reused].filter((id) => !notLedTo.has(id)).flatMap((id) => model.elements[id] ?? []).map(fieldsOf).filter((el) => !compared.has(fields(again.elements[String(el.id)]).entry)).map(words);
  if (refused.length > 0) {
    const joined = stretched > 0 ? " Moving a wall also stretches the walls, slabs and ceilings joined to it, and those count as changed too." : "";
    const active = !then && refused.some((o) => /\b(phaseCreated|groupId)\b/.test(o.why)) ? " If you didn't put them in that phase or group, another phase or group was the active one when the file was imported, which can't be told from an edit." : "";
    const picked = notAgain.some((el) => chosen(el) !== "") ? " The model holds pipes whose product or size was chosen when they were imported. This export can't choose them again, so what came in with them counts as changed too." : "";
    const under = then ? [] : levelsUnder(editedHere).map((l) => l.how);
    const level = under.length > 0 ? ` An object moved before its level was renamed or raised also counts as changed, and that may be so here: ${listed(under, "; ")}. If you changed that since the import, change it back for the export.` : "";
    throw new IfcBaseRefusal(`${count(refused.length, "change")} can't be written onto the original file yet; only moved objects can.${joined}${active}${level}${picked} If you didn't make these changes, ${sameFile ? "" : "the file may have been edited since the import, or "}another version of MutinyBIM imported it.${unsure.length + edits.length > 0 && !input.keepOriginal ? ` ${count(unsure.length + edits.length, "more difference")} would need --keep-original.` : ""} No file was written.`, refused);
  }
  if (then && unsure.length + edits.length > 0 && !input.keepOriginal) {
    const what = [...(edits.length > 0 ? [`${edits.length} edited since the import`] : []), ...(unsure.length > 0 ? [`${unsure.length} either edited or read differently by this version of MutinyBIM`] : [])].join(", ");
    const them = unsure.length + edits.length === 1 ? "it" : "them";
    throw new IfcBaseRefusal(`${count(unsure.length + edits.length, "difference")} from the original file can't be written onto it yet: ${what}. To keep the file's own version of ${them} and leave out any edit to ${them}, add --keep-original. No file was written.`, [...edits.map(({ object, why }) => ({ object, why: `edited since the import: ${why}` })), ...unsure]);
  }
  if (unsure.length > 0 && !input.keepOriginal) throw new IfcBaseRefusal(`${count(unsure.length, "difference")} from the original file can't be told from an edit: made in the model, ${sameFile ? "" : "made in the file, "}or read differently by another version of MutinyBIM. To keep the file's own version of ${unsure.length === 1 ? "it" : "them"} and leave out any edit to ${unsure.length === 1 ? "it" : "them"}, add --keep-original.${placement && !sameFile ? ` A rounded --base-placement can cause this too, so give the link's exact place first: ${EXACT_PLACE}.` : ""} No file was written.`, unsure);

  // ------------------------------------------------------------ write
  const wanted = new Map([...moves].flatMap(([id, { move }]) => (move ? [[id, move] as const] : [])));
  const done = wanted.size > 0 ? moveInFile(textOfBytes(base), wanted, new Set(moves.keys()), placement) : null;
  const objects = (els: readonly Fields[]): BaseObject[] => els.flatMap((el) => {
    const [id] = globalIdsOf(el);
    return id === undefined ? [] : [products.get(id) ?? { globalId: id, entity: String(el.kind), name: null }];
  });
  const away = objects(missing);
  const awayRecords = [...missing.filter((el) => globalIdsOf(el).length === 0), ...unmade].map(words);
  const converted = new Set([...wasMade.flatMap((el) => globalIdsOf(fieldsOf(el))), ...moves.keys()]);
  const more = readsMore.flatMap((id) => products.get(id) ?? []);
  return {
    bytes: done ? bytesOfText(done.text) : base,
    report: {
      moved: [...wanted.keys()].map((id) => products.get(id) ?? { globalId: id, entity: "object", name: null }),
      stayed: done?.stayed ?? [],
      readsMore: more,
      keptOriginal: [...edits.map((o) => `${o.object}: edited in the model, and not in the new file: ${o.why}`), ...unsure.map((o) => `${o.object}: ${o.why}`)],
      missing: away,
      missingRecords: awayRecords,
      unchanged: [...moves.keys()].filter((id) => !wanted.has(id) && !unsureIds.has(id)).length,
      linked: [...products.keys()].filter((id) => !converted.has(id)).length + unread,
      ...(sameFile ? { sameFile: true as const } : {}),
      changedRecords: done?.changedRecords ?? 0,
      addedRecords: done?.addedRecords ?? 0,
      notIncluded,
      warnings: [
        ...flowWarnings,
        ...(edits.length + levelEdits.length > 0 ? [`Edited in the model, and not in the new file: ${[...edits.map((o) => `${o.object}: ${o.why}`), ...levelEdits].join("; ")}.`] : []),
        ...(placement && sameFile ? [`The link sat at ${placeText(placement)} (x, y, z in metres, then degrees) when the file was imported, as the import kept it.`] : placement ? [`Compared with the link placed at ${[placement.dx, placement.dy, placement.dz].map((v) => tidy(v / 1000)).join(",")},${placement.rotationDeg} (--base-placement: x, y, z in metres, then degrees). If the link wasn't there in the app when the file was imported, this isn't the file that was imported, or it was edited since.${placeUnsure && elsewhere.length > 0 ? " Nothing certain in the model shows that it was there. If it wasn't, objects nobody touched are written as moved, and real moves can be missing." : ""}`] : []),
        ...(placeUnsure && !placement && elsewhere.length > 0 ? [`The link was taken to sit at 0,0,0,0, and nothing certain in the model shows that. If it was moved or turned before the import, ${EXACT_PLACE}, and export again with it: --base-placement x,y,z,degrees (metres, then degrees).`] : []),
        ...(unsure.length > 0 ? [`Kept as the original file has ${unsure.length === 1 ? "it" : "them"}, so any edit to ${unsure.length === 1 ? "it" : "them"} isn't in the file: ${unsure.map((o) => o.object).join(", ")}.`] : []),
        ...(more.length > 0 ? [`The file gives more for ${count(more.length, "object")} nobody touched in the model than when it was imported: another version of MutinyBIM read it${sameFile ? "" : ", or the file was edited since"}. ${more.length === 1 ? "It is" : "They are"} as the file has ${more.length === 1 ? "it" : "them"}: ${listed(more.map(objectWords))}.`] : []),
        ...(rereads.length > 0 ? [`Not edited since the import, but this version of MutinyBIM reads ${rereads.length === 1 ? "it" : "them"} otherwise: ${listed(rereads)}. The file keeps its own.`] : []),
        ...(leftOut.length > 0 ? [`In the model since before the import, so not in the file: ${listed(leftOut)}.${older.some((el) => el.kind === "site") ? " The site's other settings, such as its location and survey point, weren't compared, and they aren't in the file." : ""}`] : []),
        ...(away.length > 0 ? [`${count(away.length, "object")} not in the model (not brought in by the import, or deleted since) ${away.length === 1 ? "is" : "are"} still in the file: ${listed(away.map(objectWords))}.`] : []),
        ...(awayRecords.length > 0 ? [`${count(awayRecords.length, "level, type, property set or material", "levels, types, property sets or materials")} not in the model (not brought in by the import, or deleted since) ${awayRecords.length === 1 ? "is" : "are"} still in the file: ${listed(awayRecords)}.`] : []),
        ...(missing.length > 0 && unusedMaterials.length > 0 ? [`No object uses ${unusedMaterials.join(", ")}, so ${unusedMaterials.length === 1 ? "it wasn't" : "they weren't"} compared with the file. If a deleted object did, an edit to ${unusedMaterials.length === 1 ? "it" : "them"} isn't in the file.`] : []),
        ...(levelsOff.length > 0 ? [`${listed(levelsOff, "; ")}. The file keeps its own.`] : []),
        ...(done && done.stayed.length > 0 ? [`${count(done.stayed.length, "object")} placed relative to a moved one stayed where ${done.stayed.length === 1 ? "it was" : "they were"}: ${listed(done.stayed.map(objectWords))}.`] : []),
        ...(done && done.staleRelations > 0 ? [`${count(done.staleRelations, "room boundary or wall connection record")} of a moved object ${done.staleRelations === 1 ? "is" : "are"} as before the move.`] : []),
        ...(materialsOff.length > 0 ? [`The import used ${count(materialsOff.length, "material or layer set", "materials or layer sets")} the model already had, and ${materialsOff.length === 1 ? "it isn't" : "they aren't"} as the file has ${materialsOff.length === 1 ? "it" : "them"}${then ? "" : ", before or since"}: ${listed(materialsOff)}. The file keeps its own.`] : []),
        ...(notCompared.length > 0 ? [`Imported objects use ${count(notCompared.length, "material or layer set", "materials or layer sets")} of the model's own that ${notCompared.length === 1 ? "wasn't" : "weren't"} compared with the file: ${listed(notCompared)}. An edit to ${notCompared.length === 1 ? "it" : "them"} isn't in the file.`] : []),
        ...(otherLevels.length > 0 ? [`No object of the import stands on ${count(otherLevels.length, "level")} of the model, so ${otherLevels.length === 1 ? "it wasn't" : "they weren't"} compared with the file: ${listed(otherLevels)}.`] : []),
        ...(noted > 0 || locksSet(mine) ? ["Locks and notes on how settled the values are aren't in the file; IFC files don't carry them."] : []),
        ...(model.settings.packs?.length && !then?.samePacks(model) ? [`The file was read again with the model's add-ons as they are now (${listed(model.settings.packs.map((p) => p.id))}), so a change to those since the import can't be seen.`] : []),
        ...(Object.keys(notIncluded).length > 0 ? [`Not in the file, as in an ordinary IFC export: ${listed(Object.entries(notIncluded).map(([kind, n]) => `${n} ${kind.replace(/_/g, " ")}`))}.`] : []),
        ...(notIncluded.construction_stage ? ["Only an export that asks for the work schedule writes construction stages, and that can't be done onto the original file."] : []),
        "Changes to the project's settings aren't checked and aren't in the file.",
      ],
    },
  };
}

/** Whether an object, a category or a group is locked. */
const locksSet = (els: readonly BimElement[]): boolean => els.some((el) => {
  const entry = el.kind === "organization" && !gone(el) ? fields(el.entry) : {};
  return entry.locked === true || [entry.lockedElementIds, entry.lockedCategories].some((ids) => Array.isArray(ids) && ids.length > 0);
});

const listed = (items: readonly string[], between = ", "): string => `${items.slice(0, 10).join(between)}${items.length > 10 ? ` and ${items.length - 10} more` : ""}`;

/** An opening moves with its wall, and slides along it by the change of its offset. */
function openingMove(now: Fields, was: Fields, wall: Fields, host: BaseMove | null): BaseMove | null | "changed" {
  const along = tidy(Number(now.offset) - Number(was.offset));
  if (Math.abs(along) <= ROUNDING_MM) return host;
  const [a, b] = [vec(wall.start), vec(wall.end)];
  const length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
  if (!a || !b || length === 0) return "changed";
  const by = host?.by ?? { x: 0, y: 0, z: 0 };
  return { by: { x: by.x + ((b.x - a.x) / length) * along, y: by.y + ((b.y - a.y) / length) * along, z: by.z }, turnDeg: 0, about: { x: 0, y: 0 }, slid: true };
}

/** The changed fields in words, one level down for the values a record holds. */
function whatChanged(now: Fields, was: Fields, changed: readonly string[]): string {
  return changed.flatMap((key) => {
    const [a, b] = [now[key], was[key]];
    if (key !== "values" && key !== "entry") return [key];
    const [x, y] = [a, b].map((v) => fields(v)) as [Fields, Fields];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !equal(x[k], y[k]));
  }).join(", ");
}
