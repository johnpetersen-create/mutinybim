import { hostIdOf, ReadIndex, withElementReads, type ReadSource } from "../elements/reads";
import { elementClass } from "../categories/element";
import { isRegisteredDiscipline } from "../disciplines/registry";
import { modelStatePackSet, withPackSet } from "../packs/scope";
import { avatarOf } from "../part-model/avatar";
import { parseContentDigest } from "../authorship/canonical";
import { meshFileDigestsIn, meshFileId, meshFileNamed } from "../part-model/mesh-file";
import { levelOf, ownLevelId } from "../fields/providers/level-room";
import { ORGANIZATION_ZONE } from "../organization/model";
import { GLOBAL_LEVEL } from "../partition";
import { elementKindTable, kernelKindRow } from "../registry/element-kind-point";
import { asElementId } from "../types";
import { elementKeys, elementsOfKind } from "../store";
import type { BimElement, ModelSettings, ModelState, ParamValue, Partition } from "../types";
import { answersMarker } from "./answer-record";
import { PlayAnswers } from "./answers";
import { soundsLeft } from "./game";
import { hasOutsideFile, playPartType, wordsIn } from "./part-type";
import type { KindPlayFace, PlayContext } from "./face";
import { addClassValues, neverSeen, playValues } from "./values";

/** Every guest's copy says it is this model, so the project's own id stays behind. */
export const PLAY_MODEL_ID = "play";

export interface PlayLeftOut {
  /** Records of kinds that could be part of the building and don't say what a walk needs of them, and placed parts whose drawing can't be read here, by kind. */
  readonly kinds: Readonly<Record<string, number>>;
  /** Placed parts drawn all or partly from a file guests can't fetch. */
  readonly fileParts: number;
  /** Pictures on finishes that are files or addresses. */
  readonly pictures: number;
  /** Sounds of the games that are at an address. */
  readonly sounds: number;
  /** Lamps that shine as plain ones, because the shape of their light is in a file of the project's. */
  readonly lamps: number;
}

export interface PlayCopy {
  readonly model: ModelState;
  readonly startViewId: string | null;
  readonly leftOut: PlayLeftOut;
  /** The mesh files the part types in this copy are drawn from, by digest: the only ones a guest may ask for. Kept by the edits that follow. */
  readonly meshFiles: ReadonlySet<string>;
  /** What following the next edit needs, so that it never reads the whole model. For `updatePlayCopy` alone. */
  readonly following: Following;
}

interface Following {
  /** The saved views in the copy (`playViews`). */
  readonly viewIds: ReadonlySet<string>;
  readonly readers: ReadIndex;
  /** When a record's kind or host stays behind, keep just that dependency metadata for deletion. */
  readonly omitted: Map<string, ReadSource>;
  /** How many placed parts are of each type. */
  readonly placed: Map<string, number>;
  readonly left: Map<string, Left>;
  readonly levels: Map<string, string>;
  /** Records that don't say by id which level they are on, so what the levels are called decides it. */
  readonly byLevelName: Set<string>;
  /** Which part types in the copy are drawn from each mesh file. */
  readonly files: Files;
  /** What the add-ons say of its lamps, and of what turns off what. */
  readonly answers: PlayAnswers;
}

/** The mesh files of the part types in a copy. A file stays while any of them is drawn from it. */
class Files {
  readonly digests = new Set<string>();
  private readonly byType = new Map<string, readonly string[]>();

  put(id: string, own: BimElement | null): void {
    const had = this.byType.get(id) ?? [];
    const has = own?.kind === "part_type" ? meshFileDigestsIn(own.definition) : [];
    if (had.length === 0 && has.length === 0) return;
    if (has.length > 0) this.byType.set(id, has);
    else this.byType.delete(id);
    for (const digest of has) this.digests.add(digest);
    for (const digest of had) if (![...this.byType.values()].some((used) => used.includes(digest))) this.digests.delete(digest);
  }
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
/** An edit that asks the add-ons again about more than this is followed by a fresh copy, which is made a slice at a time. */
const MANY_ANSWERS = 1000;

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

/** Whether a saved view has a game that anyone in a walk may play. Somebody's own working view stays theirs. */
const hasGame = (el: BimElement | undefined): boolean => el?.kind === "view" && el.viewType === "three_d" && !el.deleted && !el.props?.workingFor && el.props?.walkGame !== undefined;

/** The views that go: where guests start, and every game, which they can play from anywhere in a walk as everyone else can. */
function playViews(model: Pick<ModelState, "elements">, startViewId: string | null): Set<string> {
  const ids = new Set(elementsOfKind(model.elements, "view").filter(hasGame).map((view) => view.id as string));
  if (startViewId !== null) ids.add(startViewId);
  return ids;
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
  if ("values" in el && el.values) {
    const values = playValues(el.values as Readonly<Record<string, ParamValue>>);
    if (cls) addClassValues(values, cls, el, ctx.elements);
    out.values = values;
  }
  return Object.assign(out, face.blank, extra) as Record<string, unknown> & BimElement;
}

function leftOf(el: BimElement, face: KindPlayFace | false | undefined, model: ModelState, ctx: Omit<PlayContext, "elements">, given: (digest: string) => boolean): Left | null {
  const { viewIds, viewWords } = ctx;
  if (face === undefined) return { kind: el.kind, fileParts: 0, pictures: 0, sounds: 0 };
  if (!face || gone(el)) return null;
  const type = typeOfPlaced(el);
  const def = type === undefined ? undefined : model.elements[asElementId(type)];
  if (def?.kind === "part_type" && def.definition.model && !playPartType(def.definition, viewWords).definition.model) return { kind: el.kind, fileParts: 0, pictures: 0, sounds: 0 };
  const fileParts = def?.kind === "part_type" && hasOutsideFile(def.definition, given) ? 1 : 0;
  const pictures = face.picturesLeft?.(el, ctx) ?? 0;
  const sounds = el.kind === "view" && viewIds.has(el.id) && el.props?.walkGame ? soundsLeft(el.props.walkGame) : 0;
  return fileParts + pictures + sounds > 0 ? { fileParts, pictures, sounds } : null;
}

function leftOutOf({ left, answers }: Following): PlayLeftOut {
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
  return { kinds, fileParts, pictures, sounds, lamps: answers.plainLamps };
}

/** The type of a part that stands somewhere. */
const typeOfPlaced = (el: BimElement | undefined): string | undefined => (el?.kind === "part" && !el.planned && !gone(el) ? el.typeId : undefined);

function count(placed: Map<string, number>, type: string | undefined, by: 1 | -1): void {
  if (type !== undefined) placed.set(type, (placed.get(type) ?? 0) + by);
}

const levelName = (el: BimElement | undefined): string | undefined => (el?.kind === "level" && !gone(el) ? el.name : undefined);
const levelNames = (elements: ModelState["elements"]) => new Map(elementsOfKind(elements, "level").flatMap((l) => (gone(l) ? [] : [[l.id as string, l.name] as const])));

/** Makes one record of the copy at a time, noting what each one read on the way. */
function maker(model: ModelState, startViewId: string | null, { viewIds, readers, omitted, placed, left, byLevelName, files }: Following): (id: string) => BimElement | null {
  const viewWords = new Set<string>();
  for (const id of viewIds) {
    const view = model.elements[asElementId(id)];
    // A game's own field names are no words of it: a part's "text" or "role" isn't asked for by a rule that says something.
    if (view?.kind === "view") wordsIn([view.props?.walkGame, view.props?.walkCourse], viewWords, false);
  }
  const usesType = (id: string) => {
    const type = model.elements[asElementId(id)];
    return viewWords.has(id) || (placed.get(id) ?? 0) > 0 || (type?.kind === "part_type" && avatarOf(type.definition) !== null);
  };
  const ctx = { startViewId, viewIds, viewWords, usesType };
  /** The records of mesh files that decided whether the one being made is drawn whole. */
  const asked = new Set<string>();
  /** Whether the model's own record names this mesh file, which is what lets it be given out. */
  const given = (digest: string) => {
    if (!parseContentDigest(digest)) return false;
    asked.add(meshFileId(digest));
    return meshFileNamed(model.elements, digest) !== null;
  };
  const make = (id: string): BimElement | null => {
    asked.clear();
    const el = model.elements[asElementId(id)];
    const face = el && faceOf(el.kind);
    const without = el && leftOf(el, face, model, ctx, given);
    if (without) left.set(id, without);
    else left.delete(id);
    let own: BimElement | null = null;
    if (el && face && el.kind !== "view") {
      // Each answer gets its own view so a cached lookup never hides a second reader.
      const { result, reads } = withElementReads(model.elements, (elements) => {
        // An opening's level comes from its host, read by partitionFor on the original model.
        if (el.kind === "opening") void elements[el.hostId];
        for (const file of asked) void elements[asElementId(file)];
        return projected(el, face, { ...ctx, elements }, model, byLevelName);
      });
      readers.put(id, reads);
      own = result;
    } else {
      readers.put(id, null);
      // `updatePlayCopy` and `needsNew` know what the views read.
      if (el && face) own = projected(el, face, { ...ctx, elements: model.elements }, model, byLevelName);
    }
    if (el && (!own || el.kind !== own.kind || hostIdOf(el) !== hostIdOf(own))) omitted.set(id, { kind: el.kind, hostId: hostIdOf(el) });
    else omitted.delete(id);
    return own;
  };
  return (id) => {
    const own = make(id);
    files.put(id, own);
    return own;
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
  const packs = modelStatePackSet(model);
  const answers = withPackSet(packs, () => new PlayAnswers());
  const following: Following = { viewIds: playViews(model, startViewId), answers, readers: new ReadIndex(), omitted: new Map(), placed: new Map(), left: new Map(), levels: levelNames(model.elements), byLevelName: new Set(), files: new Files() };
  for (const part of elementsOfKind(model.elements, "part")) count(following.placed, typeOfPlaced(part), 1);
  const make = maker(model, startViewId, following);
  const all = elementKeys(model.elements);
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
  const marker = answersMarker();
  elements[marker.id] = marker;
  withPackSet(packs, () => answers.change(model.elements));
  for (let asking = true; asking; ) {
    withPackSet(packs, () => {
      for (let i = 0; i < SLICE && asking; i++) {
        const answer = answers.next();
        asking = answer !== undefined;
        if (answer?.[1]) elements[answer[0]] = answer[1];
      }
    });
    yield;
  }
  return {
    model: { modelId: PLAY_MODEL_ID, revision: model.revision, elements, connections: [], settings: playSettings(model.settings) },
    startViewId,
    leftOut: leftOutOf(following),
    meshFiles: following.files.digests,
    following,
  };
}

/** Fields that say an edit happened and nothing a walk shows. */
const says = (el: BimElement | undefined): string => (el ? JSON.stringify({ ...el, version: 0 }) : "");

/** Whether an edit reaches further than the records that read the ones it changed: a view that goes, a level that is gone, or which add-ons are on. */
function needsNew({ model: own, following: { levels, viewIds } }: PlayCopy, model: ModelState, ids: ReadonlySet<string>): boolean {
  if (JSON.stringify(playSettings(model.settings)) !== JSON.stringify(own.settings)) return true;
  for (const viewId of viewIds) {
    const view = model.elements[asElementId(viewId)];
    const template = view?.kind === "view" ? view.props?.viewTemplateId : undefined;
    if (ids.has(viewId) || (template !== undefined && ids.has(template))) return true;
  }
  for (const id of ids) {
    const el = model.elements[asElementId(id)];
    if (levels.has(id) && levelName(el) === undefined) return true;
    if (hasGame(el)) return true;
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
  const { viewIds, readers, omitted, placed, left, levels, byLevelName, answers } = following;
  const changed = new Set(changedIds);
  if (needsNew(copy, model, changed)) return null;
  const packs = modelStatePackSet(model);
  withPackSet(packs, () => answers.change(model.elements));
  if (answers.waiting > MANY_ANSWERS) return null;
  const elements = copy.model.elements as Record<string, BimElement>;
  const touched = readers.touchedBy([...changed].map((id) => ({ id, was: omitted.get(id) ?? elements[id], is: model.elements[asElementId(id)] })));
  const ids = new Set([...changed, ...touched]);
  for (const id of changed) {
    const called = levelName(model.elements[asElementId(id)]);
    if (called !== undefined && called !== levels.get(id)) {
      levels.set(id, called);
      for (const one of byLevelName) ids.add(one);
      for (const one of viewIds) ids.add(one);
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
  const plainBefore = answers.plainLamps;
  withPackSet(packs, () => {
    for (const id of ids) {
      const own = make(id);
      const had = elements[id];
      if (own && says(own) !== says(had)) put.push(own);
      if (!own && had) removed.push(id);
    }
    for (let answer = answers.next(); answer !== undefined; answer = answers.next()) {
      if (!answer) continue;
      const [id, own] = answer;
      if (own && says(own) !== says(elements[id])) put.push(own);
      if (!own && elements[id]) removed.push(id);
    }
  });
  for (const el of put) elements[el.id] = el;
  for (const id of removed) delete elements[id];
  const leftOut = plainBefore !== answers.plainLamps || [...ids].some((id, i) => left.get(id) !== leftBefore[i]) ? leftOutOf(following) : copy.leftOut;
  return { copy: { ...copy, leftOut, model: { ...copy.model, revision: model.revision } }, change: { put, removed } };
}

/** The same copy, all at once. */
export function playCopy(model: ModelState, wantedView?: string | null): PlayCopy {
  const making = makePlayCopy(model, wantedView);
  for (let step = making.next(); ; step = making.next()) if (step.done) return step.value;
}
