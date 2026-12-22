import { MESH_FILE_KIND, canonicalJson, landImport, meshFileBodies, planIfcImport, withUpgradePolicy, type BimElement, type Connection, type ImportSource, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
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

/**
 * The fields that differ. Four are left out, because an edit always shows in another field that is compared:
 * `version` and `authoredRev` (when it was edited), `schemaVersion` (the record's layout, which MutinyBIM raises
 * by itself) and an opening's `position` (worked out from its host and its offset). A class MutinyBIM recognised
 * by itself (`classSource`) follows the other fields; one a person or the file set is compared.
 */
function changedFields(now: Fields, was: Fields): string[] {
  const out: string[] = [];
  const recognised = now.classSource === "recognised" && (was.classId === undefined || was.classSource === "recognised");
  for (const key of new Set([...Object.keys(now), ...Object.keys(was)])) {
    if (["version", "authoredRev", "schemaVersion", "classSource", ...NOTES].includes(key)) continue;
    if ((key === "position" && now.kind === "opening") || (key === "classId" && recognised)) continue;
    if (!equal(key === "provenance" ? withoutBasis(now[key]) : now[key], key === "provenance" ? withoutBasis(was[key]) : was[key])) out.push(key);
  }
  return out;
}

const withoutBasis = (v: unknown): unknown => (isRecord(v) ? { ...v, basis: undefined } : v);
const notesDiffer = (now: Fields, was: Fields): boolean =>
  NOTES.some((key) => !equal(now[key] ?? null, was[key] ?? null)) || !equal((isRecord(now.provenance) && now.provenance.basis) || null, (isRecord(was.provenance) && was.provenance.basis) || null);

/** Whether `now` is `was` with every plan point in it shifted by `d`, and nothing else different. */
function shiftedBy(now: unknown, was: unknown, d: Vec2): boolean {
  const [a, b] = [vec(now), vec(was)];
  if (a && b) return Math.abs(a.x - b.x - d.x) <= ROUNDING_MM && Math.abs(a.y - b.y - d.y) <= ROUNDING_MM && equal({ ...(now as Fields), x: 0, y: 0 }, { ...(was as Fields), x: 0, y: 0 });
  if (Array.isArray(now) && Array.isArray(was)) return now.length === was.length && now.every((v, i) => shiftedBy(v, was[i], d));
  if (isRecord(now) && isRecord(was)) return [...new Set([...Object.keys(now), ...Object.keys(was)])].every((k) => shiftedBy(now[k], was[k], d));
  return equal(now, was);
}

/** The fields that say where a record is in plan, for the kinds that move whole: all of them shift alike, or it isn't a plain move. */
const PLAN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  wall: ["start", "end", "placement"],
  slab: ["outline", "placement"],
  ceiling: ["outline", "placement"],
  "architecture.roof": ["outline", "placement"],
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
  const only = (...keys: string[]) => changed.every((k) => keys.includes(k));
  const [to, from] = [anchorOf(now), anchorOf(was)];
  if (!to || !from) return "changed";
  const d = { x: tidy(to.x - from.x), y: tidy(to.y - from.y) };
  const plan = PLAN_FIELDS[String(was.kind)];
  let z = 0;
  let turnDeg = 0;
  if (plan) {
    if (!only(...plan) || !plan.every((key) => shiftedBy(now[key], was[key], d))) return "changed";
  } else if (was.kind === "component") {
    // The app moves `position` and leaves a point placement as it was.
    const point = isRecord(was.placement) && was.placement.kind === "point" && equal(now.placement, was.placement);
    if (!only("position", "placement") || (!point && !shiftedBy(now.placement, was.placement, d))) return "changed";
  } else if (was.kind === "part") {
    if (!only("position", "offsetMm", "rotationDeg")) return "changed";
    z = tidy(Number(now.offsetMm) - Number(was.offsetMm));
    turnDeg = tidy((((Number(now.rotationDeg) - Number(was.rotationDeg)) % 360) + 360) % 360) % 360;
  } else return "changed";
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

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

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
  const { products, storeys, unread, files, again, remade } = withUpgradePolicy(() => true, () => {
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
      storeys: new Set(read.storeys.flatMap((s) => [s.sourceId, s.name.trim()])),
      unread: read.unreadable.reduce((n, u) => n + u.count, 0),
      ...(made.size === used.size ? first : importBeside(made)),
    };
  });
  if (!own.some((el) => again.elements[el.id])) throw new IfcBaseRefusal("Nothing in this model came from this IFC file. Give the file it was imported from.");
  const words = (el: Fields): string => {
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
  let marksOff = 0;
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
    if (!asImported) marksOff += 1;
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
    if (changed.length > 0) refused.push({ object: words(now), why: `changed: ${whatChanged(now, was, changed)}` });
  }

  const better = placeProved ? null : betterPlacement(pairs, placement);
  if (better !== null) throw new IfcBaseRefusal(`Every object is off by the same shift, so the link seems to have been placed elsewhere when it was imported. Try --base-placement ${better} (x, y, z in metres, then degrees), or read the link's exact place in the app. If you moved every object yourself, this can't be told from a link that was moved, and it can't be exported this way yet.`);
  if (marksOff > 0) {
    throw new IfcBaseRefusal(
      `${marksOff} of the ${count(wasMade.length - missing.length, "imported object")} still in the model don't read back from this file as they were imported. Either this isn't the file that was imported, or it was edited since, or the link was placed elsewhere (--base-placement), or another version of MutinyBIM imported it.`,
      refused.slice(0, 5),
    );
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
  const written = exportIfc({ model, project: { id: model.modelId, name: model.modelId }, timeStamp: "2026-01-01T00:00:00Z", fileName: "check.ifc" }).report.globalIds;
  /** A level of the model's own that stands for one of the file's storeys. */
  const storeyLevel = (id: string, name: string, storeyId: string | undefined) => storeys.has(name.trim()) || storeys.has(storeyId ?? "") || wasMade.some((el) => JSON.stringify(el).includes(`"${id}"`));
  const notIncluded: Record<string, number> = {};
  const emptyLevels: string[] = [];
  for (const el of Object.values(rest.elements)) {
    if (gone(el) || String(el.kind) === MESH_FILE_KIND || remade.has(el.id)) continue;
    const record = fieldsOf(el);
    const from = provenance(record).ifcGlobalId;
    if (typeof from === "string" && products.has(from)) refused.push({ object: words(record), why: `a copy (${el.id}); only the original is in the file` });
    else if (el.kind === "level") {
      if (!storeyLevel(el.id, el.name, el.source?.storeyId)) emptyLevels.push(el.name);
    } else if (written[el.id] !== undefined) refused.push({ object: words(record), why: "new in the model; it isn't in the file" });
    else notIncluded[el.kind] = (notIncluded[el.kind] ?? 0) + 1;
  }
  if (refused.length > 0) {
    const joined = stretched > 0 ? " Moving a wall also stretches the walls, slabs and ceilings joined to it, and those count as changed too." : "";
    throw new IfcBaseRefusal(`${count(refused.length, "change")} can't be written onto the original file yet; only moved objects can.${joined} No file was written.`, refused);
  }

  // ------------------------------------------------------------ write
  const wanted = new Map([...moves].flatMap(([id, { move }]) => (move ? [[id, move] as const] : [])));
  const done = wanted.size > 0 ? moveInFile(textOfBytes(base), wanted, new Set(moves.keys()), placement) : null;
  const objects = (els: readonly Fields[]): BaseObject[] => els.flatMap((el) => {
    const [id] = globalIdsOf(el);
    return id === undefined || el.kind === "ifc_set" ? [] : [products.get(id) ?? { globalId: id, entity: String(el.kind), name: null }];
  });
  const away = objects(missing);
  const converted = new Set(wasMade.flatMap((el) => globalIdsOf(fieldsOf(el))));
  return {
    bytes: done ? bytesOfText(done.text) : base,
    report: {
      moved: [...wanted.keys()].map((id) => products.get(id) ?? { globalId: id, entity: "object", name: null }),
      stayed: done?.stayed ?? [],
      missing: away,
      unchanged: moves.size - wanted.size,
      linked: [...products.keys()].filter((id) => !converted.has(id)).length + unread,
      changedRecords: done?.changedRecords ?? 0,
      addedRecords: done?.addedRecords ?? 0,
      notIncluded,
      warnings: [
        ...(away.length > 0 ? [`${count(away.length, "object")} no longer in the model ${away.length === 1 ? "is" : "are"} still in the file: ${listed(away.map(objectWords))}.`] : []),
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
