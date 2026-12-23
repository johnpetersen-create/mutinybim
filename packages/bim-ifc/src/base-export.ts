import { IMPORTED_MATERIAL_COLOR, MESH_FILE_KIND, canonicalJson, importElementId, landImport, meshFileBodies, planIfcImport, withUpgradePolicy, type BimElement, type Connection, type ImportSource, type ImportStorey, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, moveInFile, objectWords, type BaseMove, type BaseObject, type BasePlacement } from "./base-moves";
import { exportIfc } from "./export";
import { readIfcSource, type IfcReadOptions } from "./import";
import { bytesOfText, textOfBytes } from "./step-patch";

export { IfcBaseRefusal, type BaseObject, type BasePlacement } from "./base-moves";
export { StepPatchError } from "./step-patch";

/**
 * Write a model back onto the IFC file it was imported from: the file's own bytes, with new placements for the
 * objects a person moved. The proof that nothing else changed is the import itself. The file is imported again
 * beside the rest of the model, and every record is compared field by field with the one the model holds. A
 * difference that isn't a plain move stops the export and names the object.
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
}

export interface IfcBaseExportReport {
  /** Objects with a new place, as the file names them. */
  readonly moved: readonly BaseObject[];
  /** Objects placed relative to a moved one that stayed where they were. */
  readonly stayed: readonly BaseObject[];
  /** Converted objects no longer in the model. They are still in the file. */
  readonly missing: readonly BaseObject[];
  /** Other records of the import no longer in the model: levels, types, property sets, materials and layer sets. Still in the file. */
  readonly missingRecords: readonly string[];
  /** Converted objects found just as they were imported. */
  readonly unchanged: number;
  /** Objects the import left in the file: taken from it as they are, not checked. */
  readonly linked: number;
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
 * by itself (`classSource`) follows the other fields; one a person or the file set is compared.
 */
function changedFields(now: Fields, was: Fields): string[] {
  const out: string[] = [];
  const recognised = now.classSource === "recognised" && (was.classId === undefined || was.classSource === "recognised");
  for (const key of keysOf(now, was)) {
    if (SKIPPED.has(key)) continue;
    if ((key === "position" && now.kind === "opening") || (key === "classId" && recognised)) continue;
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
  return [p.ifcGlobalId, ...(Array.isArray(p.ifcPartGlobalIds) ? p.ifcPartGlobalIds : [])].filter((id): id is string => typeof id === "string");
};
/** The materials and layer sets, by record id, that the imported records use. They carry no mark of the import. */
function catalogUsed(own: readonly BimElement[], elements: ModelState["elements"]): ReadonlySet<string> {
  const catalog = new Map<unknown, BimElement & { readonly kind: "service_catalog" }>(Object.values(elements).flatMap((el) => (el.kind === "service_catalog" && !gone(el) ? [[fields(el.entry).id, el] as const] : [])));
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
/** Why a record of the model's own stops the export. Nothing says whether it is older than the import. */
const notInFile = (kind: string): string => (kind === "site"
  ? "the true north or shared coordinates are set in the model, before or after the import, and the file doesn't have them"
  : "in the model, but not in the file");

/** The levels by name, without the names more than one of them has. */
function levelsByName(m: ModelState): ReadonlyMap<string, string> {
  const ids = new Map<string, string | null>();
  for (const el of Object.values(m.elements)) if (el.kind === "level" && !gone(el)) ids.set(el.name, ids.has(el.name) ? null : el.id);
  return new Map([...ids].flatMap(([name, id]) => (id === null ? [] : [[name, id] as const])));
}

/** The level a record stands on: the one it points to, or for a wall the one its partition names. */
function levelIdOf(now: Fields, was: Fields, namesNow: ReadonlyMap<string, string>, namesWere: ReadonlyMap<string, string>): string | null {
  const id = now.levelId ?? fields(now.placement).levelId ?? namesNow.get(String(fields(now.partition).level)) ?? namesWere.get(String(fields(was.partition).level));
  return typeof id === "string" ? id : null;
}

const heightOff = (mm: number, storey: ImportStorey): boolean => Math.abs(mm - storey.elevationMm) > 0.1;

/** How a level of the model's own differs from the file's storey it stands for, or null. */
function levelOff(level: BimElement | undefined, storey: ImportStorey): string | null {
  if (level?.kind !== "level" || gone(level)) return null;
  const height = heightOff(level.elevationMm, storey) ? `at ${tidy(storey.elevationMm)} mm, not ${tidy(level.elevationMm)} mm` : null;
  const name = level.name.trim() === storey.name.trim() ? null : `"${storey.name}"`;
  return name || height ? `Level "${level.name}" is ${[name, height].filter(Boolean).join(" ")} in the file` : null;
}

/** Whether a material differs only because an import made it before files' colours were read: still grey, and unmarked. */
function colourNotRead(now: Fields, was: Fields): boolean {
  return was.displayColorOnly === true && now.displayColorOnly === undefined && now.opacity === undefined && now.color === IMPORTED_MATERIAL_COLOR
    && keysOf(now, was).every((k) => ["color", "opacity", "displayColorOnly"].includes(k) || equal(now[k], was[k]));
}

/** The one way most of the records differ, when it isn't about where they are: an importer that read less gives that. */
function sameWay(ways: readonly string[]): { readonly by: string; readonly n: number } | null {
  const tally = new Map<string, number>();
  for (const by of ways) tally.set(by, (tally.get(by) ?? 0) + 1);
  for (const [by, n] of tally) {
    if (n >= 3 && n * 2 >= ways.length && by !== "" && !by.split(", ").some((k) => WHERE.has(k) || k.startsWith("material."))) return { by, n };
  }
  return null;
}
const WHERE: ReadonlySet<string> = new Set(["start", "end", "position", "outline", "holes", "placement", "offset", "offsetMm", "rotationDeg", "levelId", "partition", "elevationMm"]);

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

/** Export `model` onto `base`. Throws `IfcBaseRefusal` (or `StepPatchError`) when it can't be done exactly; nothing is half written. */
export function exportIfcOntoBase(input: IfcBaseExportInput): IfcBaseExportResult {
  const { model, base, placement } = input;
  const own = Object.values(model.elements).filter((el) => /^imp\.[^.]+\./.test(el.id));
  const keys = new Set(own.map((el) => el.id.split(".")[1]));
  const sources = new Set(own.flatMap((el) => provenance(fields(el)).source ?? []));
  const [key] = keys;
  const [source] = sources;
  if (key === undefined || typeof source !== "string") throw new IfcBaseRefusal("Nothing in this model was imported from an IFC file, so there is no file to write it back onto. Export it without --base.");
  if (keys.size > 1 || sources.size > 1) throw new IfcBaseRefusal(`This model holds objects from ${Math.max(keys.size, sources.size)} imported files, or from two versions of one. Only a model with one import can be written back onto its file.`);
  const imported = `imp.${key}.`;

  // ------------------------------------------------------------ import the file again, beside everything else
  const rest: ModelState = {
    ...model,
    elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => !id.startsWith(imported))),
    connections: model.connections.filter((c) => !c.a.elementId.startsWith(imported) && !c.b.elementId.startsWith(imported)),
  };
  const referenceId = own.map((el) => provenance(fields(el)).ifcReferenceId).find((id) => typeof id === "string");
  const levelReference = own.map((el) => (el.kind === "level" ? el.source?.referenceId : undefined)).find((id) => id !== undefined);
  const meshFiles = Object.values(model.elements).some((el) => String(el.kind) === MESH_FILE_KIND);
  const used = catalogUsed(own, rest.elements);
  const { products, storeys, storeyOf, unread, files, again, remade } = withUpgradePolicy(() => true, () => {
    // The bytes read as the app reads them when it imports (a letter that isn't UTF-8 becomes a question mark there too).
    const read = readBase(new TextDecoder("utf-8", { fatal: false }).decode(base), { sourceId: source, label: labelOf(own.map(fields)), disciplines: [], ...(placement ? { placement } : {}) });
    const importBeside = (leftOut: ReadonlySet<string>) => {
      const beside: ModelState = { ...rest, elements: Object.fromEntries(Object.entries(rest.elements).filter(([id]) => !leftOut.has(id))) };
      const plan = planIfcImport(read, { model: beside, referenceId: typeof referenceId === "string" ? referenceId : levelReference ?? "", sourceKey: key, ...(meshFiles ? { meshFiles: true } : {}) });
      return { files: plan.meshFiles, again: landImport(beside, plan.records).model, remade: leftOut };
    };
    // Materials and layer sets the import made are left out, so that it makes them again to compare. One it doesn't
    // make was the model's own before the import, which used it: then that one has to be there.
    const first = importBeside(used);
    const made = new Set([...used].filter((id) => first.again.elements[id]));
    return {
      products: new Map(read.products.map((p) => [p.sourceId, { globalId: p.sourceId, entity: p.entity, name: p.name || null }])),
      storeys: read.storeys,
      storeyOf: new Map(read.products.map((p) => [p.sourceId, p.storeyId])),
      unread: read.unreadable.reduce((n, u) => n + u.count, 0),
      ...(made.size === used.size ? first : importBeside(made)),
    };
  });
  if (!own.some((el) => again.elements[el.id])) throw new IfcBaseRefusal("Nothing in this model came from this IFC file. Give the file it was imported from.");
  const words = (el: Fields): string => {
    if (isRecord(el.set)) return `property set "${String(el.set.name).slice(0, 80)}" (${String(el.id)})`;
    if (isRecord(el.entry)) return `${String(el.entry.type).replace(/_/g, " ")} "${String(el.entry.name ?? el.entry.id).slice(0, 80)}"`;
    const product = globalIdsOf(el).map((id) => products.get(id)).find((p) => p !== undefined);
    const name = [el.name, el.mark, isRecord(el.definition) ? el.definition.name : undefined].find((v) => typeof v === "string" && v !== "");
    return product ? objectWords(product) : `${String(el.kind).replace(/_/g, " ")}${typeof name === "string" ? ` "${name.slice(0, 80)}"` : ""} (${String(el.id)})`;
  };

  // ------------------------------------------------------------ compare, record by record
  const refused: Array<{ object: string; why: string }> = [];
  const missing: Fields[] = [];
  const moves = new Map<string, { readonly move: BaseMove | null; readonly el: Fields }>();
  const byId = new Map<string, BaseMove | null>();
  const pairs: Array<readonly [Vec2, Vec2]> = [];
  /** Records whose mark of the import differs, and by which other fields. */
  const marksOff: Array<{ readonly level: string | null; readonly by: string }> = [];
  /** The file's storeys that each level of the model's own stands for. */
  const standsFor = new Map<string, Set<string>>();
  /** The name each of those levels had when the import wrote it on its walls and rooms, when it isn't its name now. */
  const calledThen = new Map<string, string>();
  /** The levels on which a record reads the same and only its mark differs: `update_level` renames the level on them too. */
  const renamed = new Set<string>();
  const [namesNow, namesWere] = [levelsByName(model), levelsByName(again)];
  /** Materials left grey, and for each object the file gives one plain material whether the model misses it. */
  let grey = 0;
  const plain: boolean[] = [];
  let placeProved = false;
  let noted = 0;
  let stretched = 0;
  const wasMade = Object.values(again.elements).filter((el) => el.id.startsWith(imported));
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
    // An edit never touches where a record came from, so a difference there is the file's, the link's or the importer's.
    const asImported = !changed.includes("provenance");
    if (!asImported) marksOff.push({ level: levelIdOf(now, was, namesNow, namesWere), by: whatChanged(now, was, changed.filter((k) => k !== "provenance")) });
    if (fields(was.values)["material.id"] !== undefined) plain.push(fields(now.values)["material.id"] === undefined);
    const [storey, level] = [globalIdsOf(was).map((id) => storeyOf.get(id)).find((id) => id), levelIdOf(now, was, namesNow, namesWere)];
    if (storey && level && !level.startsWith(imported) && !(asImported && changed.length > 0)) standsFor.set(level, (standsFor.get(level) ?? new Set()).add(storey));
    const [named, names] = [fields(now.partition).level, fields(was.partition).level];
    if (level && !level.startsWith(imported) && typeof named === "string" && named !== names && !namesNow.has(named)) calledThen.set(level, named);
    if (level && changed.length === 1 && !asImported) renamed.add(level);
    const [a, b] = [anchorOf(was), anchorOf(now)];
    // A hosted opening is measured along its wall, so it doesn't show where the link is.
    if (a && b && was.kind !== "opening" && globalIdsOf(was).length > 0) {
      pairs.push([a, b]);
      if (changed.length === 0 || (asImported && provenance(was).ifcSetsOf !== undefined)) placeProved = true;
    }
    let move = moveOf(now, was, changed);
    if (was.kind === "opening" && changed.every((k) => k === "offset")) move = openingMove(now, was, fieldsOf(model.elements[String(was.hostId)] ?? held), byId.get(String(was.hostId)) ?? null);
    if (move === "changed") {
      if (JOINED.has(made.kind) && changed.every((k) => ["start", "end", "outline", "placement"].includes(k))) stretched += 1;
      const users = globalIdsOf(was).length > 0 ? [] : own.filter((el) => el.id !== made.id && JSON.stringify(el).includes(`"${made.id}"`)).slice(0, 5).map((el) => words(fieldsOf(el)));
      refused.push({ object: words(was), why: `changed: ${whatChanged(now, was, changed)}${users.length > 0 ? `; used by ${users.join(", ")}` : ""}` });
      continue;
    }
    byId.set(made.id, move);
    for (const id of globalIdsOf(was)) {
      const other = moves.get(id);
      if (other && !equal(other.move, move) && !(other.move && move && shiftedBy(other.move, move, { x: 0, y: 0 }))) refused.push({ object: words(was), why: "the file has it as one object, and its pieces moved apart in the model" });
      moves.set(id, { move, el: was });
    }
  }

  for (const id of remade) {
    const [held, made] = [model.elements[id], again.elements[id]];
    if (!held || !made || gone(held)) continue;
    const [now, was] = [fieldsOf(held), fieldsOf(made)];
    const changed = changedFields(now, was);
    if (changed.length === 0) continue;
    if (colourNotRead(fields(now.entry), fields(was.entry))) grey += 1;
    refused.push({ object: words(now), why: `changed: ${whatChanged(now, was, changed)}, or the model had its own before the import` });
  }

  const better = placeProved ? null : betterPlacement(pairs, placement);
  if (better !== null) throw new IfcBaseRefusal(`Every object is off by the same shift, so the link seems to have been placed elsewhere when it was imported. Try --base-placement ${better} (x, y, z in metres, then degrees), or read the link's exact place in the app. If you moved every object yourself, this can't be told from a link that was moved, and it can't be exported this way yet.`);
  // Not something a person changed, as far as can be told, so it isn't called that.
  const differ = refused.slice(0, 5).map((o) => ({ ...o, why: o.why.replace(/^changed: /, "differs in: ") }));
  const levelWords = [...standsFor].flatMap(([id, ids]) => storeys.filter((s) => ids.has(s.sourceId)).flatMap((s) => {
    const level = model.elements[id];
    const then = calledThen.get(id);
    if (level?.kind !== "level" || gone(level)) return [`the level that was "${s.name}" in the file (${id}) is gone`];
    return [
      ...(then !== undefined ? [`level "${level.name}" was called "${then}"`] : renamed.has(id) && level.name.trim() !== s.name.trim() ? [`level "${level.name}" is called "${s.name}" in the file`] : []),
      ...(heightOff(level.elevationMm, s) ? [`level "${level.name}" is at ${tidy(level.elevationMm)} mm, and the file has it at ${tidy(s.elevationMm)} mm`] : []),
    ];
  }));
  // An import made before colours were read gives every such object no material at all, never only some.
  const colours = grey + (plain.every((misses) => misses) ? plain.length : 0);
  const older = (n: number, what: string, more: string) => new IfcBaseRefusal(
    `An older version of MutinyBIM probably imported this file${more}: ${what} ${n === 1 ? "differs" : "differ"} from it in the same way. What was read then can't be told from what was edited since, so no file was written. Import the original again into a new model and make your changes there, or export without --base, which writes a new file.`, differ);
  if (colours > 0) throw older(colours, `${count(colours, "object or material", "objects and materials")}`, ", before material colours were read");
  if (marksOff.length > 0) {
    const onLevels = marksOff.filter(({ level }) => standsFor.has(level ?? "")).length;
    const start = `${marksOff.length} of the ${count(wasMade.length - missing.length, "imported object")} still in the model don't read back from this file as they were imported.`;
    if (levelWords.length > 0 && onLevels * 2 >= marksOff.length) throw new IfcBaseRefusal(`${start} The likely reason is a level changed after the import, which changes how everything on it reads: ${listed(levelWords)}. Undo that, then export again. If no level was changed, this isn't the file that was imported, or the link was placed elsewhere (--base-placement), or another version of MutinyBIM imported it.`, differ);
    const alike = sameWay(marksOff.map((m) => m.by));
    if (alike) throw older(alike.n, `${count(alike.n, "object")} (${alike.by})`, ", or the file was edited since");
    throw new IfcBaseRefusal(`${start} Either this isn't the file that was imported, or it was edited since, or the link was placed elsewhere (--base-placement), or another version of MutinyBIM imported it, or a level or material the model had before the import was changed.`, differ);
  }
  if (!placeProved && pairs.length > 0) throw new IfcBaseRefusal("Not one object is where the file has it, so nothing shows that this is the file, and the place, it was imported from. Check the file and --base-placement.", refused.slice(0, 5));

  // ------------------------------------------------------------ what the file doesn't have
  for (const el of own) if (!again.elements[el.id] && !gone(el)) refused.push({ object: words(fieldsOf(el)), why: "this file doesn't give this object" });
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
  const unwritten = new Map<string, BimElement[]>();
  const emptyLevels: string[] = [];
  const addLevel = (id: string, storeyId: string) => standsFor.set(id, (standsFor.get(id) ?? new Set()).add(storeyId));
  for (const el of Object.values(rest.elements)) {
    // A material or layer set the imported objects use was there before the import, or was compared above.
    if (gone(el) || String(el.kind) === MESH_FILE_KIND || used.has(el.id)) continue;
    const record = fieldsOf(el);
    const from = provenance(record).ifcGlobalId;
    if (typeof from === "string" && products.has(from)) refused.push({ object: words(record), why: `a copy (${el.id}); only the original is in the file` });
    else if (el.kind === "level") {
      const taken = (storey: string) => [...standsFor.values()].some((ids) => ids.has(storey));
      for (const s of storeys) if (!taken(s.sourceId) && !again.elements[importElementId(key, s.sourceId)] && (el.source?.storeyId === s.sourceId || el.name.trim() === s.name.trim())) addLevel(el.id, s.sourceId);
      if (!standsFor.has(el.id) && !wasMade.some((o) => JSON.stringify(o).includes(`"${el.id}"`))) emptyLevels.push(el.name);
    } else if (written.report.globalIds[el.id] !== undefined) refused.push({ object: words(record), why: notInFile(el.kind) });
    else unwritten.set(el.kind, [...(unwritten.get(el.kind) ?? []), el]);
  }
  // The export doesn't say which records it reads without giving them a GlobalId (grid lines, the site), so it is
  // asked: a kind whose records make no difference to the file isn't in it.
  const idsOf = (els: Iterable<readonly BimElement[]>): ReadonlySet<string> => new Set([...els].flat().map((el) => el.id));
  const matters = unwritten.size > 0 && ordinary(idsOf(unwritten.values())).text !== written.text;
  const alone = new Set(matters && unwritten.size > 1 ? [...unwritten].flatMap(([kind, els]) => (ordinary(idsOf([els])).text === written.text ? [] : [kind])) : []);
  const notIncluded: Record<string, number> = {};
  for (const [kind, els] of unwritten) {
    // When none makes a difference alone but all of them together do, any of them may be the one.
    if (!matters || (alone.size > 0 && !alone.has(kind))) notIncluded[kind] = els.length;
    else for (const el of els) refused.push({ object: words(fieldsOf(el)), why: notInFile(kind) });
  }
  const levelsOff = [...standsFor].flatMap(([id, ids]) => storeys.filter((s) => ids.has(s.sourceId)).flatMap((s) => levelOff(model.elements[id], s) ?? []));
  if (refused.length > 0) {
    const joined = stretched > 0 ? " Moving a wall also stretches the walls, slabs and ceilings joined to it, and those count as changed too." : "";
    throw new IfcBaseRefusal(`${count(refused.length, "change")} can't be written onto the original file yet; only moved objects can.${joined} No file was written.`, refused);
  }

  // ------------------------------------------------------------ write
  const wanted = new Map([...moves].flatMap(([id, { move }]) => (move ? [[id, move] as const] : [])));
  const done = wanted.size > 0 ? moveInFile(textOfBytes(base), wanted, new Set(moves.keys()), placement) : null;
  const objects = (els: readonly Fields[]): BaseObject[] => els.flatMap((el) => {
    const [id] = globalIdsOf(el);
    return id === undefined ? [] : [products.get(id) ?? { globalId: id, entity: String(el.kind), name: null }];
  });
  const away = objects(missing);
  // A material or layer set the import would make, and that isn't in the model, was deleted.
  const unmade = Object.values(again.elements).filter((el) => !el.id.startsWith(imported) && gone(model.elements[el.id]));
  const awayRecords = [...missing.filter((el) => globalIdsOf(el).length === 0), ...unmade.map(fieldsOf)].map(words);
  const converted = new Set(wasMade.flatMap((el) => globalIdsOf(fieldsOf(el))));
  return {
    bytes: done ? bytesOfText(done.text) : base,
    report: {
      moved: [...wanted.keys()].map((id) => products.get(id) ?? { globalId: id, entity: "object", name: null }),
      stayed: done?.stayed ?? [],
      missing: away,
      missingRecords: awayRecords,
      unchanged: moves.size - wanted.size,
      linked: [...products.keys()].filter((id) => !converted.has(id)).length + unread,
      changedRecords: done?.changedRecords ?? 0,
      addedRecords: done?.addedRecords ?? 0,
      notIncluded,
      warnings: [
        ...(away.length > 0 ? [`${count(away.length, "object")} no longer in the model ${away.length === 1 ? "is" : "are"} still in the file: ${listed(away.map(objectWords))}.`] : []),
        ...(awayRecords.length > 0 ? [`${count(awayRecords.length, "level, type, property set or material", "levels, types, property sets or materials")} of the import no longer in the model ${awayRecords.length === 1 ? "is" : "are"} still in the file: ${listed(awayRecords)}.`] : []),
        ...(levelsOff.length > 0 ? [`${listed(levelsOff)}. The file keeps its own.`] : []),
        ...(done && done.stayed.length > 0 ? [`${count(done.stayed.length, "object")} placed relative to a moved one stayed where ${done.stayed.length === 1 ? "it was" : "they were"}: ${listed(done.stayed.map(objectWords))}.`] : []),
        ...(done && done.staleRelations > 0 ? [`${count(done.staleRelations, "room boundary or wall connection record")} of a moved object ${done.staleRelations === 1 ? "is" : "are"} as before the move.`] : []),
        ...(emptyLevels.length > 0 ? [`${count(emptyLevels.length, "level")} with nothing on ${emptyLevels.length === 1 ? "it isn't" : "them aren't"} in the file: ${listed(emptyLevels)}.`] : []),
        ...(noted > 0 ? [`Locks and notes on how settled the values are changed on ${count(noted, "object")}; IFC files don't carry them.`] : []),
        ...(Object.keys(notIncluded).length > 0 ? [`Not in the file, as in any IFC export: ${listed(Object.entries(notIncluded).map(([kind, n]) => `${n} ${kind.replace(/_/g, " ")}`))}.`] : []),
        "Changes to the project's settings aren't checked and aren't in the file.",
      ],
    },
  };
}

const listed = (items: readonly string[]): string => `${items.slice(0, 10).join(", ")}${items.length > 10 ? ` and ${items.length - 10} more` : ""}`;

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
