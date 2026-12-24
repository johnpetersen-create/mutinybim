import { DEFAULT_SETTINGS, GLOBAL_PARTITION, MESH_FILE_KIND, canonicalJson, keptSetsCurrent, keptSetsOf, landImport, meshFileBodies, planIfcImport, withUpgradePolicy, withoutIfcImports, type BimElement, type Connection, type ImportSource, type ImportStorey, type ModelState, type PlanImportOptions, type Vec2 } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, moveInFile, objectWords, type BaseMove, type BaseObject, type BasePlacement } from "./base-moves";
import { RecordContradicted, UNREADABLE, hasRecord, placeText, rememberedImport, samePlace, type ImportThen } from "./base-record";
import { exportIfc } from "./export";
import { readIfcSource, type IfcReadOptions } from "./import";
import { bytesOfText, textOfBytes } from "./step-patch";

export { IfcBaseRefusal, type BaseObject, type BasePlacement } from "./base-moves";
export { StepPatchError } from "./step-patch";

/**
 * Write a model back onto the IFC file it was imported from: the file's own bytes, with new placements for the
 * objects a person moved. The proof that nothing else changed is the import itself. The file is imported again
 * beside the model's own levels and materials only, with the default settings and without its phases, groups and
 * locks, so nothing else a person changed can change what the file gives. Every record is then compared field by field
 * with the one the model holds. A difference that isn't a plain move stops the export and names the object; a level or
 * material that was there for the import to use is compared with the file's and named when it differs.
 *
 * The importer changes between versions, so an object nobody touched can read differently from the same file. The mark
 * the import left on it (`keptSetsCurrent`) shows it is untouched. It goes through when it is still where the file has
 * it, has the same property sets, and the file only gives more for it now. Anything else that an edit can't be told
 * from needs `keepOriginal`.
 *
 * A model whose import left a record of itself (`ifc_import`) needs less guessing. The file has to be the one the record
 * names, the link's place comes from it, and the file is imported again beside the levels and materials as they were
 * then. So what changed since is told from what was there before, and an edit from another reading (`base-record.ts`).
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
  /** The import's record shows this is the very file that was read, so the linked objects weren't edited in it since. */
  readonly sameFile?: true;
  readonly changedRecords: number;
  readonly addedRecords: number;
  /** Records of the model, by kind, that aren't from the file and that an IFC export doesn't write either. */
  readonly notIncluded: Readonly<Record<string, number>>;
  readonly warnings: readonly string[];
}

export interface IfcBaseExportResult {
  readonly bytes: Uint8Array;
  readonly report: IfcBaseExportReport;
}

/** Two positions this close, mm, are one: every edit rounds to a thousandth, so a move there and back can end this far off. */
const ROUNDING_MM = 0.002;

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
 * The fields that differ. Four are left out, because an edit always shows in another field that is compared:
 * `version` and `authoredRev` (when it was edited), `schemaVersion` (the record's layout, which MutinyBIM raises
 * by itself) and an opening's `position` (worked out from its host and its offset). A class MutinyBIM recognised
 * by itself (`classSource`) follows the other fields; one a person or the file set is compared. A level or a part
 * type without a partition is the same as one with the global partition: importers differ in which they write.
 */
function changedFields(now: Fields, was: Fields): string[] {
  const out: string[] = [];
  const recognised = now.classSource === "recognised" && (was.classId === undefined || was.classSource === "recognised");
  for (const key of keysOf(now, was)) {
    if (SKIPPED.has(key)) continue;
    if ((key === "position" && now.kind === "opening") || (key === "classId" && recognised)) continue;
    if (key === "partition" && now.kind === was.kind && (was.kind === "level" || was.kind === "part_type") && equal(now[key] ?? GLOBAL_PARTITION, was[key] ?? GLOBAL_PARTITION)) continue;
    if (!equal(key === "provenance" ? withoutBasis(now[key]) : now[key], key === "provenance" ? withoutBasis(was[key]) : was[key])) out.push(key);
  }
  return out;
}

const withoutBasis = (v: unknown): unknown => (isRecord(v) ? { ...v, basis: undefined } : v);
const notesDiffer = (now: Fields, was: Fields): boolean =>
  NOTES.some((key) => !equal(now[key] ?? null, was[key] ?? null)) || !equal((isRecord(now.provenance) && now.provenance.basis) || null, (isRecord(was.provenance) && was.provenance.basis) || null);

/** Pairs of numbers that aren't a place in plan, by field name: they stay as they are when the object moves. */
const NOT_PLACES: ReadonlySet<string> = new Set(["size"]);

/** Whether `now` is `was` with every plan point in it shifted by `d`, and nothing else different. */
function shiftedBy(now: unknown, was: unknown, d: Vec2): boolean {
  const [a, b] = [vec(now), vec(was)];
  if (a && b) return Math.abs(a.x - b.x - d.x) <= ROUNDING_MM && Math.abs(a.y - b.y - d.y) <= ROUNDING_MM && equal({ ...fields(now), x: 0, y: 0 }, { ...fields(was), x: 0, y: 0 });
  if (Array.isArray(now) && Array.isArray(was)) return now.length === was.length && now.every((v, i) => shiftedBy(v, was[i], d));
  if (isRecord(now) && isRecord(was)) return keysOf(now, was).every((k) => (NOT_PLACES.has(k) ? equal(now[k], was[k]) : shiftedBy(now[k], was[k], d)));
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

const provenance = (el: Fields): Fields => fields(el.provenance);
const gone = (el: BimElement | undefined): boolean => !el || ("deleted" in el && el.deleted === true);
const globalIdsOf = (el: Fields): string[] => {
  const p = provenance(el);
  const parts: readonly unknown[] = Array.isArray(p.ifcPartGlobalIds) ? p.ifcPartGlobalIds : [];
  return [p.ifcGlobalId, ...parts].filter((id): id is string => typeof id === "string");
};
/** The materials and layer sets among `from`, by record id, that the imported records use. They carry no mark of the import. */
function catalogUsed(own: readonly BimElement[], from: readonly BimElement[]): ReadonlySet<string> {
  const catalog = new Map<unknown, BimElement & { readonly kind: "service_catalog" }>(from.flatMap((el) => (el.kind === "service_catalog" ? [[fields(el.entry).id, el] as const] : [])));
  const used = new Set<string>();
  const look = (v: unknown): void => {
    if (typeof v === "string") {
      const el = catalog.get(v);
      if (!el || used.has(el.id)) return;
      used.add(el.id);
      look(el.entry);
    } else if (typeof v === "object" && v !== null) Object.values(v).forEach(look);
  };
  for (const el of own) look(fields(el).values);
  return used;
}

const count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
/** Why a record of the model's own stops the export. Only the import's record says whether it is older than the import. */
function notInFile(el: BimElement, then: ImportThen | undefined): string {
  // The record keeps these alone; of the others, such as walls, it doesn't say.
  if (then && (el.kind === "organization" || el.kind === "grid" || el.kind === "site")) return `${then.isChangedSince(el) ? "changed" : "added"} since the import, and the file doesn't have it`;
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

/** Two heights this close, mm, are one. */
const SAME_HEIGHT_MM = 0.1;
const heightOff = (mm: number, storey: ImportStorey): boolean => Math.abs(mm - storey.elevationMm) > SAME_HEIGHT_MM;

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
 * is the same import without them: where one record names the model's, the other names the file's.
 */
function reusedOff(imported: readonly BimElement[], alone: ModelState, again: ModelState): string[] {
  const byId = (m: ModelState) => new Map<unknown, Fields>(Object.values(m.elements).flatMap((el) => (el.kind === "service_catalog" ? [[fields(el.entry).id, fields(el.entry)] as const] : [])));
  const [mine, files] = [byId(again), byId(alone)];
  const off = new Map<unknown, string>();
  const seen = new Set<unknown>();
  /** Whether `a` is `b`, where a name of one of the model's materials stands for the file's. */
  const same = (a: unknown, b: unknown): boolean => {
    const [own, given] = [mine.get(a), files.get(b)];
    if (typeof a === "string" && own && given) {
      if (!seen.has(a)) {
        seen.add(a);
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
  return [...off.values()];
}

/** The fields that say where an object is. */
const WHERE: ReadonlySet<string> = new Set(["start", "end", "position", "outline", "holes", "placement", "offset", "offsetMm", "rotationDeg", "levelId", "partition", "elevationMm", "hostId", "kind"]);

/** The records an import makes for its objects to use: they carry no mark of it, so an edit to one can't be told. */
const UNMARKED: ReadonlySet<string> = new Set(["service_catalog", "part_type", "ifc_set", MESH_FILE_KIND]);
const unmarked = (el: BimElement): boolean => UNMARKED.has(el.kind);

/** Whether `was` says everything `now` does, and maybe more. */
const saysMore = (now: unknown, was: unknown): boolean =>
  now === undefined || (isRecord(now) && isRecord(was) ? Object.keys(now).every((k) => saysMore(now[k], was[k])) : equal(now, was));

/**
 * How far above its level the file has an object that has no `placement` in the model, mm. A wall, a slab and a room
 * without one stand on their level. Null when nothing says where it stood: another kind, a room from before rooms kept
 * their height, or a place that says more than a height.
 */
function aboveLevel(now: Fields, was: Fields, changed: readonly string[]): number | null {
  const missing = changed.filter((k) => WHERE.has(k));
  if (missing.length === 0) return 0;
  const at = fields(was.placement);
  const line = was.kind === "wall" && at.kind === "line";
  if (missing.some((k) => k !== "placement") || !(line || ((was.kind === "slab" || (was.kind === "room" && now.heightMm !== undefined)) && at.kind === "area"))) return null;
  const offsets = (line ? [at.startOffsetMm, at.endOffsetMm] : [at.offsetMm]).map(Number);
  const most = offsets.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
  if (Math.abs(most) > ROUNDING_MM) return most;
  return most === 0 && at.holes === undefined ? 0 : null;
}

/** The link's place that would put every object where the model has it, when one does: metres and degrees, as the app keeps it. */
function betterPlacement(pairs: ReadonlyArray<readonly [was: Vec2, now: Vec2]>, link: BasePlacement | undefined): string | null {
  const first = pairs[0];
  if (!first) return null;
  const far = (p: readonly [Vec2, Vec2]) => Math.hypot(p[0].x - first[0].x, p[0].y - first[0].y);
  const last = pairs.reduce((a, b) => (far(b) > far(a) ? b : a), first);
  if (far(last) < 100) return null;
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
    if (Math.hypot(o.x, o.y) < 0.3 && Math.abs(a) < 1e-6) return null;
    const from = spin({ x: link?.dx ?? 0, y: link?.dy ?? 0 });
    return [...[from.x + o.x, from.y + o.y, link?.dz ?? 0].map((v) => Number((v / 1000).toFixed(4)) + 0), deg + 0].join(",");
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

function readBase(text: string, opts: IfcReadOptions): ImportSource {
  try {
    return readIfcSource(text, opts);
  } catch (err) {
    throw new IfcBaseRefusal(`The --base file can't be read as IFC (${err instanceof Error ? err.message : String(err)}).`);
  }
}

const JOINED = new Set(["wall", "slab", "ceiling"]);

/** What the import's record adds: the model as it was then, and where the link sat. */
interface FromRecord {
  readonly then?: ImportThen;
  /** What the records say, for telling later edits when `then` can't be gone by. */
  readonly facts: readonly ImportThen[];
  /** The place comes from the record. */
  readonly place: boolean;
  /** Another place was asked for than the one the record has, `kept`. */
  readonly elsewhere?: { readonly asked: BasePlacement; readonly kept: BasePlacement | undefined };
}

/** Export `model` onto `base`. Throws `IfcBaseRefusal` (or `StepPatchError`) when it can't be done exactly; nothing is half written. */
export function exportIfcOntoBase(input: IfcBaseExportInput): IfcBaseExportResult {
  const { key, source } = theImport(withoutIfcImports(input.model));
  const imported = `imp.${key}.`;
  const said = rememberedImport(input.model.elements, imported, source, input.base);
  if (!said) return hasRecord(input.model.elements, imported) ? unfit(UNREADABLE, "", () => ontoBase(input)) : ontoBase(input);
  const { placement: asked, ...rest } = input;
  const at = said.place?.at;
  const elsewhere = said.place && asked && !samePlace(asked, at) ? { elsewhere: { asked, kept: at } } : {};
  const { facts } = said;
  let why = typeof said.then === "string" ? said.then : "";
  if (typeof said.then !== "string" && said.place) {
    try {
      return ontoBase({ ...rest, ...(at ? { placement: at } : {}) }, { then: said.then, facts, place: true, ...elsewhere });
    } catch (err) {
      // What nobody touched doesn't read back beside what the record says.
      if (!(err instanceof RecordContradicted)) throw err;
      why = err.message;
    }
  }
  const placement = elsewhere.elsewhere || !said.place ? asked : at;
  const still = facts.length === 0 ? " Only its digest was used, and it is this file's." : ` What it says of the file${said.place ? ", the link's place" : ""} and later edits still counts.`;
  return unfit(why, still, () => ontoBase({ ...rest, ...(placement ? { placement } : {}) }, { facts, place: said.place !== null, ...elsewhere }));
}

/** An export that couldn't go by the import's record: its report or its error says why. */
function unfit(why: string, still: string, run: () => IfcBaseExportResult): IfcBaseExportResult {
  const note = `The import's record doesn't fit, so the export went on without it: ${why}.${still}`;
  try {
    const { bytes, report } = run();
    return { bytes, report: { ...report, warnings: [note, ...report.warnings] } };
  } catch (err) {
    throw err instanceof IfcBaseRefusal ? new IfcBaseRefusal(`${err.message} ${note}`, err.objects) : err;
  }
}

/** The one import a model holds: its key in the ids, and what its objects say they came from. */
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

function ontoBase(input: IfcBaseExportInput, said?: FromRecord): IfcBaseExportResult {
  const { base, placement } = input;
  const then = said?.then;
  const model = withoutIfcImports(input.model);
  const { own, key, source } = theImport(model);
  const imported = `imp.${key}.`;

  // ------------------------------------------------------------ import the file again, beside everything else
  // Only what the import itself uses of a model: its levels, its materials and layer sets, and its add-ons.
  const mine = Object.values(model.elements).filter((el) => !el.id.startsWith(imported));
  const catalog = mine.filter((el) => el.kind === "service_catalog" && !gone(el));
  const neutral: ModelState = {
    ...model,
    settings: { ...DEFAULT_SETTINGS, ...(model.settings.packs ? { packs: model.settings.packs } : {}), ...(then?.record.toleranceMm === undefined ? {} : { connectorToleranceMm: then.record.toleranceMm }) },
    elements: {},
    connections: [],
  };
  const referenceId = own.map((el) => provenance(fields(el)).ifcReferenceId).find((id) => typeof id === "string");
  const levelReference = own.map((el) => (el.kind === "level" ? el.source?.referenceId : undefined)).find((id) => id !== undefined);
  const meshFiles = then ? then.record.meshFiles === true : Object.values(model.elements).some((el) => String(el.kind) === MESH_FILE_KIND);
  // The levels to import beside, and what gives what lands its phase and group.
  const levelsBeside = then ? [...then.met.values()].filter((el) => el.kind === "level") : mine.filter((el) => el.kind === "level" && !gone(el));
  const standIns = then?.organization() ?? [];
  const { products, storeys, storeyOf, unread, files, again, alone, reused } = withUpgradePolicy(() => true, () => {
    // The bytes read as the app reads them when it imports (a letter that isn't UTF-8 becomes a question mark there too).
    const read = readBase(new TextDecoder("utf-8", { fatal: false }).decode(base), { sourceId: source, label: then?.record.label ?? labelOf(own.map(fields)), disciplines: [], ...(placement ? { placement } : {}) });
    const importBeside = (materials: readonly BimElement[]) => {
      const beside: ModelState = { ...neutral, elements: Object.fromEntries([...levelsBeside, ...standIns, ...materials].map((el) => [el.id, el])) };
      const plan = planIfcImport(read, { model: beside, referenceId: typeof referenceId === "string" ? referenceId : levelReference ?? "", sourceKey: key, ...(meshFiles ? { meshFiles: true } : {}), ...(then ? importedWith(then) : {}) });
      const landed = landImport(beside, plan.records).model;
      const again = standIns.length === 0 ? landed : { ...landed, elements: Object.fromEntries(Object.entries(landed.elements).filter(([id]) => !standIns.some((el) => el.id === id))) };
      return { files: plan.meshFiles, again, beside };
    };
    const facts = {
      products: new Map(read.products.map((p) => [p.sourceId, { globalId: p.sourceId, entity: p.entity, name: p.name || null }])),
      storeys: read.storeys,
      storeyOf: new Map(read.products.map((p) => [p.sourceId, p.storeyId])),
      unread: read.unreadable.reduce((n, u) => n + u.count, 0),
    };
    if (then) {
      // The record holds the materials and layer sets the import used of the model's own, or whose names it wanted.
      const all = importBeside([...then.met.values()].filter((el) => el.kind === "service_catalog"));
      if (!then.storeysHold(read, all.beside, key)) throw new RecordContradicted("the file's storeys don't go on the levels it says");
      // Also through a layer set the import made: it can name one of the model's materials.
      const reused = new Set([...catalogUsed(Object.values(all.again.elements).filter((el) => el.id.startsWith(imported)), Object.values(all.again.elements))].filter((id) => then.met.has(id)));
      const without = reused.size === 0 ? all : importBeside([...then.met.values()].filter((el) => el.kind === "service_catalog" && !reused.has(el.id)));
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
  if (!own.some((el) => again.elements[el.id])) throw new IfcBaseRefusal("Nothing in this model came from this IFC file. Give the file it was imported from.");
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
  const byId = new Map<string, BaseMove | null>();
  /** Differences from the file that `keepOriginal` lets through. */
  const unsure: Array<{ object: string; why: string }> = [];
  /** Known edits among them, which only the import's record can tell. */
  let known = 0;
  const knownEdits: string[] = [];
  /** Levels the import made that were edited since, when the file isn't read beside the levels of then. */
  const levelEdits: string[] = [];
  const markEdited = (object: string, why: string): void => {
    unsure.push({ object, why });
    knownEdits.push(object);
    known += 1;
  };
  const editedSince = (object: string, how: string): void => markEdited(object, `edited since the import: differs in ${how}`);
  /** The objects among them. */
  const unsureIds = new Set<string>();
  /** Untouched objects the file puts elsewhere than when it was imported. */
  const placedOff: Array<{ object: string; why: string }> = [];
  const readsMore: string[] = [];
  /** Objects like the file's by all their own fields, whose mark, property sets or source aren't. */
  const onlyMark: Array<{ object: string; why: string }> = [];
  const pairs: Array<readonly [Vec2, Vec2]> = [];
  /** Records whose mark of the import differs: by which other fields, and whether the file still gives the same data for them. */
  const marksOff: Array<{ readonly object: string; readonly by: string; readonly sameData: boolean }> = [];
  /** Those the file gives the same data for, and objects that are no longer as they were imported: the level they stand on may say why. */
  const offLevel: Fields[] = [];
  const editedHere: Fields[] = [];
  /** Levels of the import with another height and nothing else: where they are in `refused`. */
  const heightOnly = new Map<string, number>();
  let placeProved = false;
  /** An object nobody touched is where the file has it. */
  let untouchedThere = false;
  let noted = 0;
  let stretched = 0;
  const wasMade = Object.values(again.elements).filter((el) => el.id.startsWith(imported));
  // Objects land in the phase and the group that were active then. When none is there, those weren't it.
  for (const field of ["phaseCreated", "groupId"] as const) {
    const given = wasMade.filter((el) => el[field] !== undefined && !gone(model.elements[el.id]));
    if (then && given.length > 0 && !given.some((el) => model.elements[el.id]?.[field] === el[field])) throw new RecordContradicted(`no object has the ${field === "groupId" ? "group" : "phase"} it says was active`);
  }
  const levels = Object.values(again.elements).flatMap((el) => (el.kind === "level" ? [then?.levelNow(el) ?? el] : []));
  const namesThen = then?.namesThen(Object.values(again.elements)) ?? new Map<string, string>();
  // A wall's mark covers the doors and windows in it, so one that slid is put back to check its wall.
  const unslid: Record<string, BimElement> = { ...model.elements };
  for (const made of wasMade) {
    const held = unslid[made.id];
    if (made.kind === "opening" && held?.kind === "opening") unslid[made.id] = { ...held, offset: made.offset };
  }
  /** Whether an object is as it landed: its mark says so, or for one without a mark the import's record. */
  const asLanded = (el: BimElement): boolean => (then ? then.unedited(el, again.elements[el.id], unslid, namesThen) : keptSetsCurrent(el, unslid));
  const facts = said?.facts ?? [];
  /** Whether a record is one the import made and was edited since, as every record of the import has it. */
  const madeThenEdited = (el: BimElement): boolean => facts.length > 0 && facts.every((f) => f.record.made?.[el.id] !== undefined && !f.asMade(el, unslid));
  /** An untouched object reads back at the place the file was read at, or shows the link sat elsewhere. */
  let placeByMark: "here" | "elsewhere" | null = null;
  /** A record nobody edited that the file gives otherwise now: this version reads it so. */
  const rereads: string[] = [];
  /**
   * Whether an object's mark fits once its phase and group are left out. The import marks an object before it gives it
   * the active ones, so this can't tell an object put there since from one imported while they were active.
   */
  const phaseOnly = (el: BimElement): boolean => !asLanded(el) && keptSetsCurrent({ ...el, phaseCreated: undefined, groupId: undefined }, unslid);
  // A shared property set is compared on its own, so the objects that name it are read with the file's.
  const withSets = { ...model.elements, ...Object.fromEntries(wasMade.flatMap((el) => (String(el.kind) === "ifc_set" ? [[el.id, el] as const] : []))) };
  /** Whether the file still gives an object the same source and property sets. */
  const sameData = (held: BimElement, made: BimElement): boolean => {
    const [a, b] = [held, made].map((el) => ({ ...provenance(fieldsOf(el)), basis: 0, ifcSets: 0, ifcSetsOf: 0 }));
    return equal(a, b) && equal(keptSetsOf(held, withSets), keptSetsOf(made, again.elements));
  };
  const levelsHeld = Object.values(model.elements).filter((el) => el.kind === "level" && !gone(el));
  /**
   * The level an object stands on in the model, when it is at the height of the object's storey in the file. The mark
   * holds a level's name only, and another level can have that name by now. (Renaming a level renews the marks of the
   * untouched objects on it, so the new name alone doesn't show here; `levelOff` reports it.)
   */
  const levelAtStorey = (now: Fields): string | null => {
    const storey = storeys.find((s) => globalIdsOf(now).some((id) => storeyOf.get(id) === s.sourceId));
    const level = levelsHeld.find((l) => l.id === levelIdOf(now, levelsHeld));
    // The record says which level the storey went on. One raised or lowered since is looked at apart.
    if (then) return storey && level && then.storeys[storey.sourceId] === level.id ? level.id : null;
    return storey && level?.kind === "level" && !heightOff(level.elevationMm, storey) ? level.id : null;
  };
  /** Whether an untouched object is where the file has it: on the same level, at its height, and nowhere else by its own fields. A door goes by its wall. */
  const inPlace = (now: Fields, was: Fields, changed: readonly string[]): boolean =>
    changed.every((k) => !WHERE.has(k) || now[k] === undefined) && (was.kind === "opening" || (levelAtStorey(now) !== null && levelAtStorey(now) === levelIdOf(was, levels)));
  // Walls first: a door's place follows its wall's.
  for (const made of wasMade.sort((a, b) => Number(a.kind === "opening") - Number(b.kind === "opening"))) {
    const was = fieldsOf(made);
    const held = model.elements[made.id];
    if (held === undefined || gone(held)) {
      missing.push(was);
      continue;
    }
    const now = fieldsOf(held);
    const changed = changedFields(now, was);
    if (notesDiffer(now, was)) noted += 1;
    const plainRecord = globalIdsOf(was).length === 0;
    if (then && plainRecord && changed.length > 0) {
      if (then.asMade(held, unslid)) {
        rereads.push(words(was));
        continue;
      }
      if (made.kind === "level" || unmarked(made)) {
        editedSince(words(now), `${whatChanged(now, was, changed)}${changed.includes("name") ? ` (it was "${String(was.name)}")` : ""}`);
        continue;
      }
    }
    // An edit never touches where a record came from, so a difference there is the file's, the link's or the importer's.
    if (!then && !plainRecord && made.kind !== "opening" && anchorOf(was) && placeByMark !== "here" && asLanded(held)) {
      if (changed.length === 0) placeByMark = "here";
      else if (changed.some((k) => WHERE.has(k))) placeByMark = "elsewhere";
    }
    if (!then && plainRecord && changed.length > 0 && madeThenEdited(held)) {
      const how = whatChanged(now, was, changed);
      if (unmarked(made)) {
        editedSince(words(now), how);
        continue;
      }
      if (made.kind === "level") {
        const before = changed.includes("name") ? ` (it was "${String(was.name)}")` : "";
        refused.push({ object: words(now), why: `edited since the import: differs in ${how}${before}` });
        levelEdits.push(`${words(now)}${before}`);
        if (changed.every((k) => k === "elevationMm")) heightOnly.set(made.id, refused.length - 1);
        continue;
      }
    }
    const asImported = !changed.includes("provenance");
    const facts = changed.filter((k) => k !== "provenance");
    const marked = provenance(now).ifcSetsOf !== undefined;
    const same = changed.length > 0 && sameData(held, made);
    const untouched = same && asLanded(held) && inPlace(now, was, changed);
    if (!asImported && !untouched) {
      // Its mark is there and no longer fits, so it was edited here, whatever the file gives for it now.
      if (same && marked && facts.length > 0 && !asLanded(held)) {
        const differs = `differs from the file in: ${whatChanged(now, was, facts)}`;
        refused.push({ object: words(was), why: phaseOnly(held) ? `${differs}; apart from its phase and group it is as it was imported` : `no longer as it was imported; ${differs}` });
        if (!phaseOnly(held)) editedHere.push(now);
        continue;
      }
      marksOff.push({ object: words(was), by: whatChanged(now, was, facts), sameData: same });
      if (same) offLevel.push(now);
      // Only the doors in it differ, or its property sets.
      if (facts.length === 0) {
        onlyMark.push({ object: words(was), why: same ? "the doors or windows in it differ, or the name of its level" : "its property sets or source differ" });
        continue;
      }
    }
    const [a, b] = [anchorOf(was), anchorOf(now)];
    // A hosted opening is measured along its wall, so it doesn't show where the link is.
    if (a && b && was.kind !== "opening" && globalIdsOf(was).length > 0) {
      pairs.push([a, b]);
      if (changed.length === 0 || untouched || (asImported && provenance(was).ifcSetsOf !== undefined) || then?.asMade(made, again.elements)) placeProved = true;
      if (untouched || (changed.length === 0 && asLanded(held))) untouchedThere = true;
    }
    // One the import made that this version reads at another height: `raised` says so when something stands on it.
    if (!then && made.kind === "level" && changed.length === 1 && changed[0] === "elevationMm") heightOnly.set(made.id, refused.length);
    let move = untouched ? null : moveOf(now, was, changed);
    if (untouched) {
      const above = aboveLevel(now, was, changed);
      if (above) placedOff.push({ object: words(was), why: `the file has it ${tidy(Math.abs(above))} mm ${above > 0 ? "above" : "below"} its level, and it stood on it when it was imported` });
      else if (above === 0 && facts.length > 0 && facts.every((k) => saysMore(now[k], was[k]))) readsMore.push(...globalIdsOf(was).slice(0, 1));
      else if (facts.length > 0) {
        unsure.push({ object: words(was), why: `untouched here, but differs from the file in: ${whatChanged(now, was, facts)}` });
        for (const id of globalIdsOf(was)) unsureIds.add(id);
      }
      if (was.kind === "opening") move = byId.get(String(was.hostId)) ?? null;
    } else if (was.kind === "opening" && changed.every((k) => k === "offset")) move = openingMove(now, was, fieldsOf(model.elements[String(was.hostId)] ?? held), byId.get(String(was.hostId)) ?? null);
    if (move === "changed") {
      if (JOINED.has(made.kind) && changed.every((k) => ["start", "end", "outline", "placement"].includes(k))) stretched += 1;
      const users = !plainRecord ? [] : own.filter((el) => el.id !== made.id && JSON.stringify(el).includes(`"${made.id}"`)).slice(0, 5).map((el) => words(fieldsOf(el)));
      // A level the records don't all have as made, so nothing says who changed it.
      const heights = said && made.kind === "level" && held.kind === "level" && changed.includes("elevationMm") ? ` (level "${held.name}" is at ${tidy(held.elevationMm)} mm, and the file has it at ${tidy(made.elevationMm)} mm)` : "";
      (plainRecord && unmarked(made) ? unsure : refused).push({ object: words(was), why: `${plainRecord && unmarked(made) ? "differs in" : "changed"}: ${whatChanged(now, was, changed)}${heights}${users.length > 0 ? `; used by ${users.join(", ")}` : ""}` });
      continue;
    }
    byId.set(made.id, move);
    for (const id of globalIdsOf(was)) {
      const other = moves.get(id);
      if (other && !equal(other.move, move) && !(other.move && move && shiftedBy(other.move, move, { x: 0, y: 0 }))) refused.push({ object: words(was), why: "the file has it as one object, and its pieces moved apart in the model" });
      moves.set(id, { move, el: was });
    }
  }

  // The model's own that the import used, against the copies its record keeps.
  const metNow = facts.flatMap((f) => [...f.met.values()].filter((el) => el.kind === "service_catalog"));
  const usedOfMet = then ? reused : catalogUsed([...own, ...wasMade], [...Object.values(again.elements), ...metNow, ...catalog]);
  const editedOwn = new Set<string>();
  for (const id of new Set(metNow.map((el) => String(el.id)))) {
    const copies = facts.map((f) => f.met.get(id));
    if (!usedOfMet.has(id) || copies.some((was) => !was || gone(was))) continue;
    const held = model.elements[id];
    const offs = copies.flatMap((was) => {
      if (!was) return [];
      const [now, before] = [held && !gone(held) ? fieldsOf(held) : null, fieldsOf(was)];
      const changed = now ? changedFields(now, before) : [];
      return now && changed.length === 0 ? [] : [{ now, before, changed }];
    });
    const [off] = offs;
    if (!off || offs.length < copies.length) continue;
    editedOwn.add(id);
    if (off.now) editedSince(words(off.now), whatChanged(off.now, off.before, off.changed));
    else markEdited(words(off.before), "the import used it, and it was deleted since");
  }

  // What else the import makes, without a mark of the import on it: materials, layer sets, mesh files.
  const beside = Object.values(again.elements).filter((el) => !el.id.startsWith(imported) && el.kind !== "level" && !reused.has(el.id) && !(then ? then.met.has(el.id) : el.kind === "service_catalog" && alone.elements[el.id] === model.elements[el.id]));
  const unmade: Fields[] = [];
  for (const made of beside) {
    if (!then && editedOwn.has(made.id)) continue;
    const held = model.elements[made.id];
    if (!held || gone(held)) {
      unmade.push(fieldsOf(made));
      continue;
    }
    const [now, was] = [fieldsOf(held), fieldsOf(made)];
    const changed = changedFields(now, was);
    if (changed.length === 0) continue;
    if (then?.asMade(held, unslid)) rereads.push(words(now));
    else if (madeThenEdited(held)) editedSince(words(now), whatChanged(now, was, changed));
    else unsure.push({ object: words(now), why: `differs in: ${whatChanged(now, was, changed)}, or the model had its own before the import` });
  }

  // A material or layer set the objects use that reading the file again neither makes nor uses, under that id.
  const usedAgain = catalogUsed(wasMade, Object.values(again.elements));
  const notLedTo = new Set([...catalogUsed(own, catalog), ...reused].filter((id) => !usedAgain.has(id)));
  for (const id of notLedTo) {
    if (!then && editedOwn.has(id)) continue;
    const el = model.elements[id];
    if (el && then?.asMade(el, unslid)) rereads.push(words(fieldsOf(el)));
    else if (el && madeThenEdited(el)) markEdited(words(fieldsOf(el)), "edited since the import, and reading the file again doesn't lead to it");
    else if (el) unsure.push({ object: words(fieldsOf(el)), why: "imported objects use it, and reading this file again doesn't lead to it" });
  }

  // Without the setting of then, a level the import made isn't made again when another has its name by now.
  const levelsNotMade = new Set(then ? [] : own.filter((el) => el.kind === "level" && !gone(el) && !again.elements[el.id] && madeThenEdited(el)).map((el) => el.id));
  for (const id of levelsNotMade) {
    const el = model.elements[id];
    if (el?.kind === "level") levelEdits.push(`${words(fieldsOf(el))}${el.source && el.source.storeyName !== el.name ? ` (its storey in the file is "${el.source.storeyName}")` : ""}`);
  }
  // And a material or layer set it made that nothing uses any more isn't compared with the file.
  if (!then) {
    for (const el of catalog) {
      if (!editedOwn.has(el.id) && !notLedTo.has(el.id) && !beside.some((b) => b.id === el.id) && madeThenEdited(el)) markEdited(words(fieldsOf(el)), "edited since the import");
    }
  }

  if (then && marksOff.length + placedOff.length > 0) {
    const off = [...marksOff, ...placedOff];
    throw new RecordContradicted(`${count(off.length, "imported object")} ${off.length === 1 ? "doesn't" : "don't"} read back beside the levels and materials it kept: ${listed(off.map((o) => o.object))}`);
  }
  if (then && !placeProved && pairs.length > 0) throw new RecordContradicted("not one object is where the file has it, with the link where it says");
  if (said?.elsewhere && (then || placeByMark !== "here")) {
    throw new IfcBaseRefusal(`The import kept where the link sat: ${placeText(said.elsewhere.kept)} (x, y, z in metres, then degrees)${then && untouchedThere ? ", and what nobody touched reads back there" : ""}. --base-placement says ${placeText(said.elsewhere.asked)}${then ? "" : ", and no untouched object shows that it sat there"}. Leave it out. No file was written.`);
  }
  // Without the setting of then, a level of the model's own is compared with the copies the record keeps.
  /** Whether the import made a level at `mm`, as `every` record of it or as one says. */
  const madeAt = (id: string, mm: number, how: "some" | "every"): boolean => {
    const [held, made] = [model.elements[id], again.elements[id]];
    return held?.kind === "level" && facts[how]((f) => f.madeAtHeight(held, mm, made?.kind === "level" ? made : undefined, unslid));
  };
  /** A level the import made, which the file has at `mm` now. */
  const levelMade = (id: string, mm: number): LevelThen => ({ id, heights: [mm], reread: madeAt(id, heightOf(model.elements[id]) ?? NaN, "some"), known: madeAt(id, mm, "every") });
  const { raised, asFile, unsettled, nudged } = then
    ? { raised: levelsRaised(model, [...own, ...wasMade], levelsHeld, levels, levels.map((el) => (then.met.has(el.id) ? { id: el.id, heights: [el.elevationMm], reread: false, known: true } : levelMade(el.id, el.elevationMm)))), asFile: [], unsettled: [], nudged: [] }
    : raisedByRecord(model, facts, [...own, ...wasMade], levelsHeld, levels, storeys, levelMade);
  if (raised.length > 0 && !then) {
    const twice = new Set(raised.flatMap((l) => heightOnly.get(l.id) ?? []));
    refused.splice(0, refused.length, ...refused.filter((_, i) => !twice.has(i)));
  }
  refused.unshift(...raised.map(({ object, why }) => ({ object, why })));
  // A raised level is known, so what follows needn't guess.
  const guessing = then !== undefined || raised.length === 0;
  const nowAsFile = asFile.length === 0 ? "" : `The import's record has ${listed(asFile, "; ")}. The file has ${asFile.length === 1 ? "it" : "them"} at the height ${asFile.length === 1 ? "it has" : "they have"} now.`;
  const recordShows = (edits: readonly string[]): string =>
    `${nowAsFile && ` ${nowAsFile}`}${unsettled.length > 0 ? ` The import's records disagree on a level's height: ${listed(unsettled, "; ")}. If you changed that since the import, that may be why.` : ""}${!then && edits.length > 0 ? ` The import's record shows ${edits.length === 1 ? "this was" : "these were"} edited since: ${listed(edits)}.` : ""}`;
  const shown = recordShows([...levelEdits, ...knownEdits]);

  const better = placeProved || !guessing ? null : betterPlacement(pairs, placement);
  if (better !== null && said?.place && placeByMark !== "elsewhere") {
    throw new IfcBaseRefusal(`Every object is off by the same shift from where the import kept the link: ${placeText(placement)} (x, y, z in metres, then degrees). If you moved every object yourself, that can't be told from a link that was moved, and it can't be exported this way yet. No file was written.${shown}`);
  }
  if (better !== null && said) {
    throw new IfcBaseRefusal(`Every object is off by the same shift, so the link seems to have been placed elsewhere when it was imported${said.place ? ` than the import's record says: ${placeText(placement)}` : ""}. Try --base-placement ${better} (x, y, z in metres, then degrees). If you moved every object yourself, this can't be told from a link that was moved, and it can't be exported this way yet. No file was written.${shown}`);
  }
  if (better !== null) throw new IfcBaseRefusal(`Every object is off by the same shift, so the link seems to have been placed elsewhere when it was imported. Try --base-placement ${better} (x, y, z in metres, then degrees), or read the link's exact place in the app. That is right only if the link was moved or turned in the app: if it wasn't, the file was edited since the import, so give the file that was imported. If you moved every object yourself, this can't be told from a link that was moved, and it can't be exported this way yet.`);
  // Not something a person changed, as far as can be told, so it isn't called that.
  const differ = [...onlyMark, ...refused].slice(0, 5).map((o) => ({ ...o, why: o.why.replace(/^changed: /, "differs in: ") }));
  // The model's own levels the file's storeys were put on: where the import puts the objects of each storey.
  const standsFor = new Set<string>();
  const levelsOff = storeys.flatMap((storey) => {
    const on = wasMade.filter((el) => el.kind !== "opening").map(fieldsOf).filter((el) => globalIdsOf(el).some((id) => storeyOf.get(id) === storey.sourceId)).map((el) => levelIdOf(el, levels)).find((id) => id !== null);
    const level = levels.find((l) => l.id === on);
    if (!level || level.id.startsWith(imported)) return [];
    standsFor.add(level.id);
    const how = levelOff(level, storey);
    const before = facts[0]?.met.get(level.id);
    return how === null ? [] : [before?.kind === "level" && before.name !== level.name ? `${how} (renamed since the import; it was "${before.name}")` : how];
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
  // Too little to call the level raised, and enough to show on what stands on it.
  const heightsKept = facts.length > 0 && !facts.some((f) => f.record.leftOut?.includes("met"));
  const nudge = nudged.length > 0 ? `, or a level was raised or lowered a little since: ${listed(nudged, "; ")}` : heightsKept ? "" : ", or a level was raised or lowered a little since";
  if (placedOff.length > 0 && guessing) throw new IfcBaseRefusal(said ? `The original file has ${count(placedOff.length, "object")} at another height than when it was imported, and nobody moved ${placedOff.length === 1 ? "it" : "them"} in the model. It is the file that was imported, so another version of MutinyBIM read it${nudge}. No file was written.${shown}` : `The original file has ${count(placedOff.length, "object")} at another height than when it was imported, and nobody moved ${placedOff.length === 1 ? "it" : "them"} in the model: the file was edited since the import, or another version of MutinyBIM read it. Give the file that was imported. No file was written.`, placedOff);
  // A door edited in a wall that reads differently now takes the wall's mark with it; the door says why.
  if (marksOff.length > 0 && guessing && (refused.length === 0 || levelsOff.length > 0 || marksOff.some((m) => m.by !== "" || !m.sameData))) {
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
      throw new IfcBaseRefusal(`${start} The file gives the same data for them, so the likely reason is a level changed after the import${reason} Otherwise ${said?.place ? "" : "the link was placed elsewhere (--base-placement), or "}another version of MutinyBIM imported the file.${shown}`, differ);
    }
    if (said) throw new IfcBaseRefusal(`${start} It is the file that was imported, so ${said.place ? "" : "the link was placed elsewhere (--base-placement), or "}another version of MutinyBIM imported it, or a level or material the model had before the import was changed or deleted. No file was written. Import it again into a new model and make your changes there, or export without --base, which writes a new file.${shown}`, differ);
    throw new IfcBaseRefusal(`${start} Either this isn't the file that was imported, or it was edited since, or the link was placed elsewhere (--base-placement), or another version of MutinyBIM imported it, or a level or material the model had before the import was changed or deleted. No file was written. If the file is the right one, import it again into a new model and make your changes there, or export without --base, which writes a new file.`, differ);
  }
  if (!placeProved && pairs.length > 0 && guessing) throw new IfcBaseRefusal(said && !said.place ? `Not one object is where the file has it. It is the file that was imported, so the link was placed elsewhere (--base-placement), or every object was moved. No file was written.${shown}` : said ? `Not one object is where the file has it, with the link where the import kept it: ${placeText(placement)} (x, y, z in metres, then degrees). No file was written.${shown}` : "Not one object is where the file has it, so nothing shows that this is the file, and the place, it was imported from. Check the file and --base-placement.", refused.slice(0, 5));

  // ------------------------------------------------------------ what the file doesn't have
  const notAgain = own.filter((el) => !again.elements[el.id] && !gone(el));
  const inFile = new Set(notAgain.length === 0 ? [] : [...textOfBytes(base).matchAll(/=\s*IFC\w+\s*\(\s*'([0-9A-Za-z_$]{22})'/gi)].map((m) => m[1]));
  for (const el of notAgain) {
    const record = fieldsOf(el);
    const ids = globalIdsOf(record);
    if (NOTES.some((key) => record[key] !== undefined)) noted += 1;
    // The importer can stop making something, or make it otherwise. The object has to be untouched, in the file, and on its storey.
    if (then && ids.length === 0 && then.asMade(el, unslid)) {
      rereads.push(words(record));
      continue;
    }
    const kept = ids.length > 0 ? asLanded(el) && ids.every((id) => inFile.has(id)) && (el.kind === "opening" || levelAtStorey(record) !== null) : unmarked(el);
    const edited = ids.length > 0 && provenance(record).ifcSetsOf !== undefined && !asLanded(el) && !phaseOnly(el) ? ", and it is no longer as it was imported: it was moved or edited here" : "";
    const placed = ids.length > 0 && phaseOnly(el) ? `, and it has a phase or group the file doesn't (${["phaseCreated", "groupId"].filter((k) => record[k] !== undefined).join(", ")})` : "";
    (kept ? unsure : refused).push({ object: words(record), why: `${levelsNotMade.has(el.id) ? "edited since the import, and " : ""}reading this file again doesn't give this object${edited}${placed}` });
    if (edited) editedHere.push(record);
    if (kept) for (const id of ids) {
      moves.set(id, { move: el.kind === "opening" ? byId.get(el.hostId) ?? null : null, el: record });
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
  for (const [digest, bytes] of files ?? []) if (!meshFileBodies.has(digest)) meshFileBodies.add(digest, bytes);
  const ordinary = (without: ReadonlySet<string>) => exportIfc({
    model: without.size === 0 ? model : { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => !without.has(id))) },
    project: { id: model.modelId, name: model.modelId }, timeStamp: "2026-01-01T00:00:00Z", fileName: "check.ifc",
  });
  const written = ordinary(new Set());
  // What was in the model before the import isn't the file's to have. The rest is compared without it.
  const older = then ? mine.filter((el) => !gone(el) && then.isOlder(el)) : [];
  const olderIds = new Set(older.map((el) => el.id));
  const plain = older.length > 0 ? ordinary(olderIds) : written;
  const olderKinds = new Map<string, BimElement[]>();
  for (const el of older) {
    const kind = el.kind === "organization" ? el.entry.type : el.kind;
    olderKinds.set(kind, [...(olderKinds.get(kind) ?? []), el]);
  }
  const alsoOlder = plain.text === written.text ? [] : [...olderKinds.values()].filter((els) => ordinary(new Set(els.map((el) => el.id))).text !== written.text);
  const leftOut = (plain.text !== written.text && alsoOlder.length === 0 ? [...olderKinds.values()] : alsoOlder).flat().map(olderWords);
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
  const materialsOff = reusedOff(wasMade, alone, again);
  if (refused.length > 0) {
    const joined = stretched > 0 ? " Moving a wall also stretches the walls, slabs and ceilings joined to it, and those count as changed too." : "";
    const active = !then && refused.some((o) => /\b(phaseCreated|groupId)\b/.test(o.why)) ? " If you didn't put them in that phase or group, another phase or group was the active one when the file was imported, which can't be told from an edit." : "";
    // With the names of then, only one renamed more than once can still be the reason.
    const under = levelsUnder(editedHere).filter((l) => !then || [...namesThen.keys()].some((name) => name !== namesThen.get(name) && levelsHeld.some((h) => h.id === l.id && h.kind === "level" && h.name === name))).map((l) => l.how);
    const level = under.length > 0 ? ` An object moved before its level was renamed or raised also counts as changed, and that may be so here: ${listed(under, "; ")}. If you changed that since the import, change it back for the export.` : "";
    const blame = !guessing && refused.length > raised.length ? ` The ${raised.some((l) => !l.edited) ? (raised.length === 1 ? "level at another height comes" : "levels at another height come") : raised.length === 1 ? "level that was raised or lowered comes" : "levels that were raised or lowered come"} first in the list, and the other changes may only follow from ${raised.length === 1 ? "it" : "them"}.` : "";
    throw new IfcBaseRefusal(`${count(refused.length, "change")} can't be written onto the original file yet; only moved objects can.${joined}${active}${level}${blame}${recordShows(knownEdits)} If you didn't make these changes, ${said ? "" : "the file may have been edited since the import, or "}another version of MutinyBIM imported it.${unsure.length > 0 && !input.keepOriginal ? ` ${count(unsure.length, "more difference")} would need --keep-original.` : ""} No file was written.`, refused);
  }
  if (said && unsure.length > 0 && !input.keepOriginal) {
    const others = unsure.length - known;
    const what = [...(known > 0 ? [`${known} edited since the import`] : []), ...(others > 0 ? [then ? `${others} read differently by this version of MutinyBIM` : `${others} that can't be told from an edit, made in the model or read differently by another version of MutinyBIM`] : [])].join(", ");
    throw new IfcBaseRefusal(`${count(unsure.length, "difference")} can't be written onto the original file yet: ${what}. To keep the file's own version of ${unsure.length === 1 ? "it" : "them"} and leave out any edit to ${unsure.length === 1 ? "it" : "them"}, add --keep-original. No file was written.`, unsure);
  }
  if (unsure.length > 0 && !input.keepOriginal) throw new IfcBaseRefusal(`${count(unsure.length, "difference")} from the original file can't be told from an edit: made in the model, made in the file, or read differently by another version of MutinyBIM. To keep the file's own version of ${unsure.length === 1 ? "it" : "them"} and leave out any edit to ${unsure.length === 1 ? "it" : "them"}, add --keep-original. No file was written.`, unsure);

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
      keptOriginal: unsure.map((o) => `${o.object}: ${o.why}`),
      missing: away,
      missingRecords: awayRecords,
      unchanged: [...moves.keys()].filter((id) => !wanted.has(id) && !unsureIds.has(id)).length,
      linked: [...products.keys()].filter((id) => !converted.has(id)).length + unread,
      ...(said ? { sameFile: true as const } : {}),
      changedRecords: done?.changedRecords ?? 0,
      addedRecords: done?.addedRecords ?? 0,
      notIncluded,
      warnings: [
        ...(said?.elsewhere ? [`The import's record has the link at ${placeText(said.elsewhere.kept)}, but objects nobody touched read back with it at ${placeText(placement)} (--base-placement: x, y, z in metres, then degrees), so that place was used.`] : placement && said?.place ? [`The link sat at ${placeText(placement)} (x, y, z in metres, then degrees) when the file was imported, as the import kept it.`] : placement && said ? [`Compared with the link placed at ${placeText(placement)} (--base-placement: x, y, z in metres, then degrees), because ${said.facts.length > 0 ? "the import's records disagree on where it sat" : "the import's record couldn't be used for that"}.`] : placement ? [`Compared with the link placed at ${[placement.dx, placement.dy, placement.dz].map((v) => tidy(v / 1000)).join(",")},${placement.rotationDeg} (--base-placement: x, y, z in metres, then degrees). If the link wasn't there in the app when the file was imported, this isn't the file that was imported, or it was edited since.`] : []),
        ...(unsure.length > 0 ? [`Kept as the original file has ${unsure.length === 1 ? "it" : "them"}, so any edit to ${unsure.length === 1 ? "it" : "them"} isn't in the file: ${unsure.map((o) => o.object).join(", ")}.`] : []),
        ...(more.length > 0 ? [`The file gives more for ${count(more.length, "object")} nobody touched in the model than when it was imported: another version of MutinyBIM read it${said ? "" : ", or the file was edited since"}. ${more.length === 1 ? "It is" : "They are"} as the file has ${more.length === 1 ? "it" : "them"}: ${listed(more.map(objectWords))}.`] : []),
        ...(rereads.length > 0 ? [`Not edited since the import, but this version of MutinyBIM reads ${rereads.length === 1 ? "it" : "them"} otherwise: ${listed(rereads)}. The file keeps its own.`] : []),
        ...(older.some((el) => el.kind === "site") ? ["Of the site, only the true north and shared coordinates were compared with the import. Its other settings, such as its location, coordinate system, survey point and working angle, weren't, and they aren't in the file."] : []),
        ...(leftOut.length > 0 ? [`In the model since before the import, so not in the file: ${listed(leftOut)}.`] : []),
        ...(away.length > 0 ? [`${count(away.length, "object")} not in the model (not brought in by the import, or deleted since) ${away.length === 1 ? "is" : "are"} still in the file: ${listed(away.map(objectWords))}.`] : []),
        ...(awayRecords.length > 0 ? [`${count(awayRecords.length, "level, type, property set or material", "levels, types, property sets or materials")} not in the model (not brought in by the import, or deleted since) ${awayRecords.length === 1 ? "is" : "are"} still in the file: ${listed(awayRecords)}.`] : []),
        ...(missing.length > 0 && unusedMaterials.length > 0 ? [`No object uses ${unusedMaterials.join(", ")}, so ${unusedMaterials.length === 1 ? "it wasn't" : "they weren't"} compared with the file. If a deleted object did, an edit to ${unusedMaterials.length === 1 ? "it" : "them"} isn't in the file.`] : []),
        ...(levelsOff.length > 0 ? [`${listed(levelsOff, "; ")}. The file keeps its own.`] : []),
        ...(nowAsFile ? [nowAsFile] : []),
        ...(done && done.stayed.length > 0 ? [`${count(done.stayed.length, "object")} placed relative to a moved one stayed where ${done.stayed.length === 1 ? "it was" : "they were"}: ${listed(done.stayed.map(objectWords))}.`] : []),
        ...(done && done.staleRelations > 0 ? [`${count(done.staleRelations, "room boundary or wall connection record")} of a moved object ${done.staleRelations === 1 ? "is" : "are"} as before the move.`] : []),
        ...(materialsOff.length > 0 ? [`The import used ${count(materialsOff.length, "material or layer set", "materials or layer sets")} the model already had, and ${materialsOff.length === 1 ? "it isn't" : "they aren't"} as the file has ${materialsOff.length === 1 ? "it" : "them"}${then ? "" : ", before or since"}: ${listed(materialsOff)}. The file keeps its own.`] : []),
        ...(otherLevels.length > 0 ? [`No object of the import stands on ${count(otherLevels.length, "level")} of the model, so ${otherLevels.length === 1 ? "it wasn't" : "they weren't"} compared with the file: ${listed(otherLevels)}.`] : []),
        ...(noted > 0 || locksSet(mine) ? ["Locks and notes on how settled the values are aren't in the file; IFC files don't carry them."] : []),
        ...(model.settings.packs?.length && !(then && samePacks(then, model)) ? [`The file was read again with the model's add-ons as they are now (${listed(model.settings.packs.map((p) => p.id))}), so a change to those since the import can't be seen.`] : []),
        ...(Object.keys(notIncluded).length > 0 ? [`Not in the file, as in any IFC export: ${listed(Object.entries(notIncluded).map(([kind, n]) => `${n} ${kind.replace(/_/g, " ")}`))}.`] : []),
        "Changes to the project's settings aren't checked and aren't in the file.",
      ],
    },
  };
}

/** What the import was told besides the model. */
const importedWith = ({ record }: ImportThen): Partial<PlanImportOptions> => ({
  referenceId: record.provenance.ifcReferenceId,
  ...(record.slopeGroups ? { reviewedPipeSlopeGroups: record.slopeGroups } : {}),
  ...(record.blocked ? { blockedPartDisciplines: new Map(record.blocked.map((id) => [id, "the server couldn't save it when the file was imported"])) } : {}),
});

const samePacks = ({ record }: ImportThen, model: ModelState): boolean => {
  const said = (packs: readonly { readonly id: string; readonly version: string }[] = []) => packs.map((p) => `${p.id} ${p.version}`).sort();
  return equal(said(record.packs), said(model.settings.packs));
};

/** `edited`: it was raised or lowered since. Otherwise this version reads it at another height, or that can't be ruled out. */
interface Raised { readonly id: string; readonly object: string; readonly why: string; readonly edited: boolean }

/**
 * A level at the heights it had when the file was imported: more than one when the records disagree. One the import
 * made is at the height the file has now: `known` when that was its height then, and `reread` when nobody raised or
 * lowered it since. With neither, its height then isn't known.
 */
interface LevelThen { readonly id: string; readonly heights: readonly number[]; readonly reread: boolean; readonly known: boolean }

const heightOf = (el: BimElement | undefined): number | null => (el?.kind === "level" && !gone(el) ? el.elevationMm : null);
const heightsText = (heights: readonly number[]): string => [...new Set(heights.map(tidy))].join(" and ");

/** The levels imported objects stand on, by the model or by the file. `levels` are the ones `objects` read from the file stand on. */
const stoodOn = (model: ModelState, objects: readonly BimElement[], held: readonly BimElement[], levels: readonly BimElement[]): ReadonlySet<string | null> =>
  new Set(objects.filter((el) => el.kind !== "level" && !gone(model.elements[el.id])).flatMap((el) => [levelIdOf(fields(model.elements[el.id]), held), levelIdOf(fields(el), levels)]));

/** Levels at another height than the import had them, with objects of it on them. The file has those objects at the old height, and nothing here moves a storey. */
function levelsRaised(model: ModelState, objects: readonly BimElement[], held: readonly BimElement[], levels: readonly BimElement[], were: readonly LevelThen[]): Raised[] {
  const off = were.flatMap((was) => {
    const now = model.elements[was.id];
    return now?.kind === "level" && !gone(now) && was.heights.length > 0 && was.heights.every((h) => Math.abs(now.elevationMm - h) > SAME_HEIGHT_MM) ? [{ ...was, now }] : [];
  });
  if (off.length === 0) return [];
  const stood = stoodOn(model, objects, held, levels);
  return off.filter(({ id }) => stood.has(id)).map(({ id, heights, reread, known, now }) => {
    const [then, at] = [heightsText(heights), tidy(now.elevationMm)];
    const how = heights.every((h) => now.elevationMm > h) ? "raised" : heights.every((h) => now.elevationMm < h) ? "lowered" : "raised or lowered";
    const object = `level "${now.name}"`;
    if (!known && !reread) return { id, object, why: `at ${at} mm with imported objects on it, and the file has it at ${then} mm. The height it had when it was imported isn't known`, edited: false };
    const why = reread
      ? `not raised or lowered since the import, but this version of MutinyBIM reads it at ${then} mm, and the import had it at ${at} mm`
      : then.includes(" and ") ? `${how} since the import, to ${at} mm (the import's records disagree on where it was: ${then} mm)` : `${how} since the import, from ${then} to ${at} mm`;
    return { id, object, why: `${why}, with imported objects on it`, edited: !reread };
  });
}

/**
 * The same when the file wasn't imported beside the levels of then: the heights come from the records' copies, or for
 * a level the import made from the file. Beside it, levels that don't stop the export: at its storey's height by now,
 * which loses nothing (`asFile`), at one of two heights the records have (`unsettled`), or hardly moved (`nudged`).
 */
function raisedByRecord(model: ModelState, facts: readonly ImportThen[], objects: readonly BimElement[], held: readonly BimElement[], levels: readonly BimElement[], storeys: readonly ImportStorey[], levelMade: (id: string, mm: number) => LevelThen): { readonly raised: Raised[]; readonly asFile: string[]; readonly unsettled: string[]; readonly nudged: string[] } {
  // The import makes a level at its storey's height.
  const made = objects.flatMap((el): LevelThen[] => {
    const storey = el.kind === "level" && facts.length > 0 && facts.every((f) => f.record.made?.[el.id] !== undefined) ? storeys.find((s) => s.sourceId === el.source?.storeyId) : undefined;
    return storey ? [levelMade(el.id, storey.elevationMm)] : [];
  }).filter((el, i, all) => all.findIndex((other) => other.id === el.id) === i);
  const met = [...(facts[0]?.met.keys() ?? [])].flatMap((id): LevelThen[] => {
    const heights = facts.flatMap((f) => heightOf(f.met.get(id)) ?? []);
    return heights.length === facts.length ? [{ id, heights, reread: false, known: true }] : [];
  });
  const all = levelsRaised(model, objects, held, levels, [...met, ...made]);
  const isFiles = ({ id }: Raised): boolean => {
    const its = storeys.filter((s) => facts.some((f) => f.storeys[s.sourceId] === id));
    const now = heightOf(model.elements[id]);
    return its.length > 0 && now !== null && its.every((s) => !heightOff(now, s));
  };
  const stood = stoodOn(model, objects, held, levels);
  const near = [...met, ...made].flatMap(({ id, heights, reread, known }) => {
    const now = model.elements[id];
    if (now?.kind !== "level" || gone(now) || reread || !stood.has(id) || !heights.some((h) => Math.abs(now.elevationMm - h) <= SAME_HEIGHT_MM)) return [];
    return [{ heights, known, at: now.elevationMm, name: `level "${now.name}"` }];
  });
  return {
    raised: all.filter((l) => !isFiles(l)),
    asFile: all.filter(isFiles).map((l) => `${l.object} ${l.why}`),
    unsettled: near.filter(({ heights, at }) => heights.some((h) => Math.abs(at - h) > SAME_HEIGHT_MM)).map(({ name, heights, at }) => `${name} at ${heightsText(heights)} mm, and it is at ${tidy(at)} mm now`),
    nudged: near.filter(({ heights, at }) => heights.every((h) => h !== at && Math.abs(at - h) <= SAME_HEIGHT_MM)).map(({ name, heights, at, known }) => (known ? `${name}, from ${heights[0]} to ${at} mm` : `${name} is at ${at} mm, and the file has it at ${heights[0]} mm`)),
  };
}

/** A record from before the import, as the report names it. */
const olderWords = (el: BimElement): string => (el.kind === "site"
  ? "the true north and shared coordinates"
  : el.kind === "grid" ? `grid line "${el.label}"` : `${String(fields(fields(el).entry).type ?? el.kind).replace(/_/g, " ")} "${String(fields(fields(el).entry).name ?? el.id).slice(0, 80)}"`);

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
