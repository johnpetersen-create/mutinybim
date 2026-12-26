import { elementClass } from "../categories/element";
import { isRegisteredDiscipline } from "../disciplines/registry";
import { modelStatePackSet, withPackSet } from "../packs/scope";
import { avatarOf } from "../part-model/avatar";
import { levelOf, ownLevelId } from "../fields/providers/level-room";
import { ORGANIZATION_ZONE } from "../organization/model";
import { GLOBAL_LEVEL } from "../partition";
import { elementKindTable, kernelKindRow } from "../registry/element-kind-point";
import { asElementId } from "../types";
import { elementKeys, elementsOfKind } from "../store";
import type { BimElement, ModelSettings, ModelState, ParamValue, Partition } from "../types";
import { soundsLeft } from "./game";
import { hasOutsideFile, playPartType, wordsIn } from "./part-type";
import type { KindPlayFace, PlayContext } from "./face";
import { neverSeen, playValues } from "./values";

/** Every guest's copy says it is this model, so the project's own id stays behind. */
export const PLAY_MODEL_ID = "play";

export interface PlayLeftOut {
  /** Records of kinds that could be part of the building and don't say what a walk needs of them, and placed parts whose drawing can't be read here, by kind. */
  readonly kinds: Readonly<Record<string, number>>;
  /** Placed parts drawn all or partly from a file guests can't fetch. */
  readonly fileParts: number;
  /** Pictures on finishes that are files or addresses. */
  readonly pictures: number;
  /** Sounds of the starting view's game that are at an address. */
  readonly sounds: number;
}

export interface PlayCopy {
  readonly model: ModelState;
  readonly startViewId: string | null;
  readonly leftOut: PlayLeftOut;
  /** What following the next edit needs, so that it never reads the whole model. For `updatePlayCopy` alone. */
  readonly following: Following;
}

interface Following {
  /** Which records in the copy were made reading this one, and which read all of the model. */
  readonly readers: Map<string, Set<string>>;
  readonly readsAll: Set<string>;
  /** How many placed parts are of each type. */
  readonly placed: Map<string, number>;
  readonly left: Map<string, Left>;
  readonly levels: Map<string, string>;
  /** Records that don't say by id which level they are on, so what the levels are called decides it. */
  readonly byLevelName: Set<string>;
}

interface Left {
  readonly kind?: string;
  readonly fileParts: number;
  readonly pictures: number;
  readonly sounds: number;
}

/** What an edit changes in a guest's copy. Empty when they can't tell it happened. */
export interface PlayChange {
  readonly put: readonly BimElement[];
  readonly removed: readonly string[];
}

/** Records made before whoever is making the copy hears again, so a big model never holds up other people's messages. */
const SLICE = 4;

/** undefined: nobody has said what a walk needs of this kind. False: someone has, and it is nothing. */
function faceOf(kind: string): KindPlayFace | false | undefined {
  const row = kernelKindRow(kind) ?? elementKindTable().row(kind);
  if (row?.play !== undefined) return row.play;
  // A sheet, a note or a check is never part of the building. An add-on's own body might be.
  return row?.nature === "document" || row?.nature === "record" || row?.nature === "intent" || neverSeen(kind) ? false : undefined;
}

/** The view guests start in: the one asked for, else the arrival view a script saved for them. Null: the 3D model as everyone else opens it. */
export function playStartView(model: Pick<ModelState, "elements">, wanted?: string | null): string | null {
  const named = (id: string | null | undefined) => {
    const view = id ? model.elements[asElementId(id)] : undefined;
    return view?.kind === "view" && view.viewType === "three_d" && !view.deleted && !view.props?.workingFor ? view.id : null;
  };
  return named(wanted) ?? named("guest-start");
}

/** Levels go by id here, because their names stay behind. A discipline somebody made up for the project is drawn like any general one. */
function partitionFor(el: BimElement, elements: ModelState["elements"], byLevelName: Set<string>): Partition {
  const own = el.partition?.discipline;
  const discipline = own !== undefined && isRegisteredDiscipline(own) ? own : "general";
  if (el.partition?.zone === ORGANIZATION_ZONE) return { level: GLOBAL_LEVEL, zone: ORGANIZATION_ZONE, discipline };
  if (el.partition?.level === GLOBAL_LEVEL) return { level: GLOBAL_LEVEL, zone: "Z1", discipline };
  const level = levelOf(elements, el)?.id;
  if (level === undefined || level !== ownLevelId(el)) byLevelName.add(el.id);
  return { level: level ?? GLOBAL_LEVEL, zone: "Z1", discipline };
}

/** Some kinds are marked as removed and kept. */
const gone = (el: BimElement): boolean => "deleted" in el && Boolean(el.deleted);

function projected(el: BimElement, face: KindPlayFace, ctx: PlayContext, model: ModelState, byLevelName: Set<string>): BimElement | null {
  // A removed setting still says that the built-in one is off. Anything else removed is gone.
  if (gone(el) && el.kind !== "organization") return null;
  const extra = face.shape?.(el, ctx);
  if (extra === null) return null;
  const out: Record<string, unknown> = { id: el.id, kind: el.kind, version: el.version, authoredRev: {}, partition: partitionFor(el, model.elements, byLevelName) };
  for (const key of ["groupId", "phaseCreated", "phaseDemolished", "typeId", "schemaVersion", ...face.fields]) {
    const value: unknown = Reflect.get(el, key);
    if (value !== undefined) out[key] = value;
  }
  // What it is, said once: recognising it can read names that stay behind.
  const cls = elementClass(ctx.elements, el);
  if (cls) out.classId = cls;
  if ("values" in el && el.values) out.values = playValues(el.values as Readonly<Record<string, ParamValue>>);
  return Object.assign(out, face.blank, extra) as Record<string, unknown> & BimElement;
}

function leftOf(el: BimElement, face: KindPlayFace | false | undefined, model: ModelState, ctx: Omit<PlayContext, "elements">): Left | null {
  const { startViewId, viewWords } = ctx;
  if (face === undefined) return { kind: el.kind, fileParts: 0, pictures: 0, sounds: 0 };
  if (!face || gone(el)) return null;
  const type = typeOfPlaced(el);
  const def = type === undefined ? undefined : model.elements[asElementId(type)];
  if (def?.kind === "part_type" && def.definition.model && !playPartType(def.definition, viewWords).definition.model) return { kind: el.kind, fileParts: 0, pictures: 0, sounds: 0 };
  const fileParts = def?.kind === "part_type" && hasOutsideFile(def.definition) ? 1 : 0;
  const pictures = face.picturesLeft?.(el, ctx) ?? 0;
  const sounds = el.id === startViewId && el.kind === "view" && el.props?.walkGame ? soundsLeft(el.props.walkGame) : 0;
  return fileParts + pictures + sounds > 0 ? { fileParts, pictures, sounds } : null;
}

function leftOutOf(left: ReadonlyMap<string, Left>): PlayLeftOut {
  const kinds: Record<string, number> = {};
  let fileParts = 0;
  let pictures = 0;
  let sounds = 0;
  for (const one of left.values()) {
    if (one.kind !== undefined) kinds[one.kind] = (kinds[one.kind] ?? 0) + 1;
    fileParts += one.fileParts;
    pictures += one.pictures;
    sounds += one.sounds;
  }
  return { kinds, fileParts, pictures, sounds };
}

/** The type of a part that stands somewhere. */
const typeOfPlaced = (el: BimElement | undefined): string | undefined => (el?.kind === "part" && !el.planned && !gone(el) ? el.typeId : undefined);

function count(placed: Map<string, number>, type: string | undefined, by: 1 | -1): void {
  if (type !== undefined) placed.set(type, (placed.get(type) ?? 0) + by);
}

const levelName = (el: BimElement | undefined): string | undefined => (el?.kind === "level" && !gone(el) ? el.name : undefined);
const levelNames = (elements: ModelState["elements"]) => new Map(elementsOfKind(elements, "level").flatMap((l) => (gone(l) ? [] : [[l.id as string, l.name] as const])));

/** Makes one record of the copy at a time, noting what each one read on the way. */
function maker(model: ModelState, startViewId: string | null, { readers, readsAll, placed, left, byLevelName }: Following): (id: string) => BimElement | null {
  let reading = "";
  const note = (key: string | symbol) => {
    if (typeof key !== "string" || key === reading) return;
    const known = readers.get(key);
    if (known) known.add(reading);
    else readers.set(key, new Set([reading]));
  };
  const noted = new Proxy(model.elements, {
    get(target, key) {
      note(key);
      const value: unknown = Reflect.get(target, key);
      return value;
    },
    has(target, key) {
      note(key);
      return Reflect.has(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      if (!readsAll.has(reading)) note(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys(target) {
      readsAll.add(reading);
      return Reflect.ownKeys(target);
    },
  });
  const view = startViewId === null ? undefined : model.elements[asElementId(startViewId)];
  const viewWords = wordsIn(view?.kind === "view" ? view.props : undefined);
  const usesType = (id: string) => {
    const type = model.elements[asElementId(id)];
    return viewWords.has(id) || (placed.get(id) ?? 0) > 0 || (type?.kind === "part_type" && avatarOf(type.definition) !== null);
  };
  const ctx = { startViewId, viewWords, usesType };
  return (id) => {
    reading = id;
    const el = model.elements[asElementId(id)];
    const face = el && faceOf(el.kind);
    const without = el && leftOf(el, face, model, ctx);
    if (without) left.set(id, without);
    else left.delete(id);
    if (!el || !face) return null;
    // Which of its hosts an opening's level comes from.
    if (el.kind === "opening") note(el.hostId);
    // `updatePlayCopy` and `needsNew` know what the starting view reads, so it needs no notes.
    return projected(el, face, { ...ctx, elements: el.kind === "view" ? model.elements : noted }, model, byLevelName);
  };
}

/** A copy's own settings: how to read it. Who approves, and which rules govern, stay behind. */
function playSettings({ minStraightMm, tapEndClearanceMm, minTapSpacingMm, connectorToleranceMm, packs, unitSystem }: ModelSettings): ModelSettings {
  return { minStraightMm, tapEndClearanceMm, minTapSpacingMm, connectorToleranceMm, ...(packs ? { packs } : {}), ...(unitSystem ? { unitSystem } : {}) };
}

/**
 * The model as someone with a guest link may have it, made a slice at a time.
 * A guest's copy is the same model to the viewer: its walls, parts, doors,
 * mechanisms and games work as they do for the people who made it.
 */
export function* makePlayCopy(model: ModelState, wantedView?: string | null): Generator<undefined, PlayCopy> {
  const startViewId = playStartView(model, wantedView);
  const elements: Record<string, BimElement> = Object.create(null) as Record<string, BimElement>;
  const following: Following = { readers: new Map(), readsAll: new Set(), placed: new Map(), left: new Map(), levels: levelNames(model.elements), byLevelName: new Set() };
  for (const part of elementsOfKind(model.elements, "part")) count(following.placed, typeOfPlaced(part), 1);
  const make = maker(model, startViewId, following);
  const all = elementKeys(model.elements);
  const packs = modelStatePackSet(model);
  for (let from = 0; from < all.length; from += SLICE) {
    // Other work runs between slices, and may be about a model with other add-ons.
    withPackSet(packs, () => {
      for (const id of all.slice(from, from + SLICE)) {
        const own = make(id);
        if (own) elements[id] = own;
      }
    });
    yield;
  }
  return {
    model: { modelId: PLAY_MODEL_ID, revision: model.revision, elements, connections: [], settings: playSettings(model.settings) },
    startViewId,
    leftOut: leftOutOf(following.left),
    following,
  };
}

/** Fields that say an edit happened and nothing a walk shows. */
const says = (el: BimElement | undefined): string => (el ? JSON.stringify({ ...el, version: 0 }) : "");

/** Whether an edit reaches further than the records that read the ones it changed: the starting view, a level that is gone, or which add-ons are on. */
function needsNew({ startViewId, model: own, following: { levels } }: PlayCopy, model: ModelState, ids: ReadonlySet<string>): boolean {
  if (JSON.stringify(playSettings(model.settings)) !== JSON.stringify(own.settings)) return true;
  const view = startViewId === null ? undefined : model.elements[asElementId(startViewId)];
  const template = view?.kind === "view" ? view.props?.viewTemplateId : undefined;
  if ((startViewId !== null && ids.has(startViewId)) || (template !== undefined && ids.has(template))) return true;
  for (const id of ids) {
    const el = model.elements[asElementId(id)];
    if (levels.has(id) && levelName(el) === undefined) return true;
    const had = own.elements[asElementId(id)];
    if ([el, had].some((one) => one?.kind === "organization" && one.entry.type === "addon")) return true;
  }
  return false;
}

/**
 * The copy after an edit, and what guests are told about it: never who made
 * the edit, how, or that something they don't have changed. Null when a new
 * copy is needed instead (`needsNew`). The one given is changed in place, so
 * an edit costs what it touched however big the building is. If this throws,
 * the one given is no good any more either.
 */
export function updatePlayCopy(copy: PlayCopy, model: ModelState, changedIds: Iterable<string>): { readonly copy: PlayCopy; readonly change: PlayChange } | null {
  const { startViewId, following } = copy;
  const { readers, readsAll, placed, left, levels, byLevelName } = following;
  const changed = new Set(changedIds);
  if (needsNew(copy, model, changed)) return null;
  const elements = copy.model.elements as Record<string, BimElement>;
  const ids = new Set([...changed, ...readsAll]);
  for (const id of changed) {
    for (const reader of readers.get(id) ?? []) ids.add(reader);
    const called = levelName(model.elements[asElementId(id)]);
    if (called !== undefined && called !== levels.get(id)) {
      levels.set(id, called);
      for (const one of byLevelName) ids.add(one);
      if (startViewId !== null) ids.add(startViewId);
    }
    const was = typeOfPlaced(elements[id]);
    const is = typeOfPlaced(model.elements[asElementId(id)]);
    if (was === is) continue;
    count(placed, was, -1);
    count(placed, is, 1);
    // The first of a type brings it, and the last takes it away.
    for (const type of [was, is]) if (type !== undefined) ids.add(type);
  }
  const make = maker(model, startViewId, following);
  const put: BimElement[] = [];
  const removed: string[] = [];
  const leftBefore = [...ids].map((id) => left.get(id));
  withPackSet(modelStatePackSet(model), () => {
    for (const id of ids) {
      const own = make(id);
      const had = elements[id];
      if (own && says(own) !== says(had)) put.push(own);
      if (!own && had) removed.push(id);
    }
  });
  for (const el of put) elements[el.id] = el;
  for (const id of removed) delete elements[id];
  const leftOut = [...ids].some((id, i) => left.get(id) !== leftBefore[i]) ? leftOutOf(left) : copy.leftOut;
  return { copy: { ...copy, leftOut, model: { ...copy.model, revision: model.revision } }, change: { put, removed } };
}

/** The same copy, all at once. */
export function playCopy(model: ModelState, wantedView?: string | null): PlayCopy {
  const making = makePlayCopy(model, wantedView);
  for (let step = making.next(); ; step = making.next()) if (step.done) return step.value;
}
