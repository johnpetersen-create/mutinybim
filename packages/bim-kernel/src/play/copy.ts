import { hostIdOf, ReadIndex, withElementReads, type ReadSource } from "../elements/reads";
import { elementClass } from "../categories/element";
import { modelStatePackSet, withPackSet } from "../packs/scope";
import { avatarOf } from "../part-model/avatar";
import { parseContentDigest } from "../authorship/canonical";
import { meshFileDigestsIn, meshFileId, meshFileNamed, visualFileNamed } from "../part-model/mesh-file";
import { guestShowOnly, leftOutByShowOnly, showOnlyOf } from "../import/show-only";
import { levelOf, ownLevelId } from "../fields/providers/level-room";
import { spiralSeamOf, spiralSeamValues } from "../routing/fittings/spiral-seam";
import { OPENING_FILL_OFFSET_KEY, openingFillOffsetMm } from "../model";
import { ORGANIZATION_ZONE } from "../organization/model";
import { GLOBAL_LEVEL } from "../partition";
import { elementKindTable, kernelKindRow } from "../registry/element-kind-point";
import { asElementId } from "../types";
import { hostedIds } from "../qto/hosted";
import { elementKeys, elementsOfKind, elementValues } from "../store";
import type { BimElement, ModelSettings, ModelState, ParamValue, Partition } from "../types";
import { storedField } from "../stored-record";
import { answersMarker, Said } from "./answer-record";
import { PlayAnswers } from "./answers";
import { soundsLeft } from "./game";
import { hasOutsideFile, playPartType, type Given } from "./part-type";
import type { KindPlayFace, PlayContext } from "./face";
import { playDiscipline } from "./named";
import { GuestViewUnavailable, hasGame, sharedPlayView, playShown, playViews, readPlayView, standsSomewhere, type KeptInCrop, type PlayView } from "./shown";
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
  /** The view guests were to start in. It may not be there now, and may come back (`playStartView`). */
  readonly wanted: string | null;
  /** The saved views in the copy, the one guests start in first (`playViews`). */
  views: readonly PlayView[];
  readonly kept: KeptInCrop;
  /** What none of those views shows, so that nothing names it. Its light still shines (`Said`). */
  readonly hidden: Set<string>;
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
  readonly said: Said;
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
/** So is one that shows or hides more than this at once. */
const SHOWN_AT_ONCE = 500;

/** undefined: nobody has said what a walk needs of this kind. False: someone has, and it is nothing. */
function faceOf(kind: string): KindPlayFace | false | undefined {
  const row = kernelKindRow(kind) ?? elementKindTable().row(kind);
  if (row?.play !== undefined) return row.play;
  // A sheet, a note or a check is never part of the building. An add-on's own body might be.
  return row?.nature === "document" || row?.nature === "record" || row?.nature === "intent" || neverSeen(kind) ? false : undefined;
}

/** Only a link with no requested or saved arrival view can open the default model. */
export function playStartView(model: Pick<ModelState, "elements">, wanted?: string | null): string | null {
  const view = resolvedStart(model, wanted);
  if (view === undefined) throw new GuestViewUnavailable();
  return view;
}

/** Undefined means that an expected view is unavailable. Null means the default model. */
function resolvedStart(model: Pick<ModelState, "elements">, wanted?: string | null): string | null | undefined {
  const id = wanted ?? "guest-start";
  const view = model.elements[asElementId(id)];
  if (wanted == null && !view) return null;
  if (!sharedPlayView(view) || view.id !== id) return undefined;
  return view.id;
}

const idsOf = (views: readonly PlayView[]): Set<string> => new Set(views.flatMap(({ view }) => (view ? [view.id as string] : [])));

/** Levels go by id here, because their names stay behind. */
function partitionFor(el: BimElement, elements: ModelState["elements"], byLevelName: Set<string>): Partition {
  const discipline = playDiscipline(el.partition?.discipline);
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
  const leftOut = ctx.leftOutOf(el, ctx.elements);
  if (leftOut.length > 0) out.leftOutOf = leftOut;
  // What it is, said once: recognising it can read names that stay behind.
  const cls = elementClass(ctx.elements, el);
  if (cls) out.classId = cls;
  if ("values" in el && el.values) {
    const values = playValues(el.values as Readonly<Record<string, ParamValue>>);
    // The frame can be offset from the hole. Carry only the measured distance on openings.
    if (el.kind === "opening") {
      const offset = openingFillOffsetMm(el);
      if (offset !== null) values[OPENING_FILL_OFFSET_KEY] = offset;
    }
    // Rebuild only the validated dimensions used to draw this run.
    if (el.kind === "run_segment") {
      const seam = spiralSeamOf(el);
      if (seam) Object.assign(values, spiralSeamValues(seam));
    }
    if (cls) addClassValues(values, cls, el, ctx.elements);
    out.values = values;
  }
  return Object.assign(out, face.blank, extra) as Record<string, unknown> & BimElement;
}

function leftOf(el: BimElement, face: KindPlayFace | false | undefined, model: ModelState, ctx: Omit<PlayContext, "elements">, given: Given): Left | null {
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

interface Maker {
  make(id: string): BimElement | null;
  /** What the views' settings now show and the copy lacks, or the other way round, and what other views leave out now. A few reads for each record. */
  reshown(had: (id: string) => BimElement | undefined): string[];
}

/** Makes one record of the copy at a time, noting what each one read on the way. */
function maker(model: ModelState, startViewId: string | null, { views, kept, hidden, readers, omitted, placed, left, byLevelName, files }: Following): Maker {
  const viewIds = idsOf(views);
  const viewWords = new Set(views.flatMap(({ words }) => [...words]));
  const shown = playShown(model, views, kept);
  const usesType = (id: string) => {
    const type = model.elements[asElementId(id)];
    return viewWords.has(id) || (placed.get(id) ?? 0) > 0 || (type?.kind === "part_type" && avatarOf(type.definition) !== null);
  };
  /** The records of mesh files that decided whether the one being made is drawn whole. */
  const asked = new Set<string>();
  /** Whether the model's own record names this mesh file, which is what lets it be given out. */
  const given: Given = (digest, look) => {
    if (!parseContentDigest(digest)) return false;
    asked.add(meshFileId(digest));
    return (look ? visualFileNamed(model.elements, digest) : meshFileNamed(model.elements, digest)) !== null;
  };
  const sent = (id: string) => {
    const el = model.elements[asElementId(id)];
    return el !== undefined && shown.sent(el);
  };
  const narrowed = views.flatMap(({ view }) => (view && showOnlyOf(view.props) ? [view] : []));
  const leftOutOf = (el: BimElement, elements: ModelState["elements"]) =>
    narrowed.filter(({ props }) => leftOutByShowOnly(elements, props, el)).map(({ id }) => guestShowOnly(id));
  const ctx = { startViewId, viewIds, viewWords, usesType, sent, leftOutOf };
  const make = (id: string): BimElement | null => {
    asked.clear();
    const stored = model.elements[asElementId(id)];
    if (!stored) {
      left.delete(id);
      hidden.delete(id);
      omitted.delete(id);
      readers.put(id, null);
      files.put(id, null);
      return null;
    }
    // Each answer gets its own view so a cached lookup never hides a second reader.
    const { result: own, reads } = withElementReads(model.elements, (elements) => {
      const el = shown.sent(stored, elements) ? stored : undefined;
      if (el) hidden.delete(id);
      else hidden.add(id);
      const face = el && faceOf(el.kind);
      const without = el && leftOf(el, face, model, ctx, given);
      if (without) left.set(id, without);
      else left.delete(id);
      if (!el || !face) return null;
      // `updatePlayCopy` and `reachOf` know what the views read, so they need no notes.
      if (el.kind === "view") return projected(el, face, { ...ctx, elements: model.elements }, model, byLevelName);
      // An opening's level comes from its host, read by partitionFor on the original model.
      if (el.kind === "opening") void elements[el.hostId];
      for (const file of asked) void elements[asElementId(file)];
      return projected(el, face, { ...ctx, elements }, model, byLevelName);
    });
    readers.put(id, reads);
    if (!own || stored.kind !== own.kind || hostIdOf(stored) !== hostIdOf(own)) omitted.set(id, { kind: stored.kind, hostId: hostIdOf(stored) });
    else omitted.delete(id);
    files.put(id, own);
    return own;
  };
  const reshown = (had: (id: string) => BimElement | undefined) => {
    const out: string[] = [];
    for (const el of elementValues(model.elements)) {
      if (!standsSomewhere(el.kind) || !faceOf(el.kind) || gone(el) || (el.kind === "part" && el.planned)) continue;
      const own = had(el.id);
      const { result: other, reads } = withElementReads(model.elements, (elements) => {
        if (shown.mayShow(el, elements) !== (own !== undefined)) return true;
        if (!own) return false;
        // A view id can contain a comma. Compare the actual ids, never their joined text.
        const said = storedField(own, "leftOutOf"), previous = Array.isArray(said) ? said : [];
        const next = leftOutOf(el, elements);
        return previous.length !== next.length || next.some((id, at) => previous[at] !== id);
      });
      readers.add(el.id, reads);
      if (other) out.push(el.id);
    }
    return out;
  };
  return { make, reshown };
}

const isType = (model: ModelState, id: string): boolean => model.elements[asElementId(id)]?.kind === "part_type";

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
  const following: Following = {
    wanted: wantedView ?? null, views: playViews(model.elements, startViewId), kept: new Map(), hidden: new Set(), answers, said: new Said(model.modelId), readers: new ReadIndex(), omitted: new Map(),
    placed: new Map(), left: new Map(), levels: levelNames(model.elements), byLevelName: new Set(), files: new Files(),
  };
  const { make } = maker(model, startViewId, following);
  // Types come last: which ones a guest needs follows from the parts they get.
  const all = [...elementKeys(model.elements)].filter((id) => !isType(model, id));
  for (const type of elementsOfKind(model.elements, "part_type")) all.push(type.id);
  for (let from = 0; from < all.length; from += SLICE) {
    // Other work runs between slices, and may be about a model with other add-ons.
    withPackSet(packs, () => {
      for (const id of all.slice(from, from + SLICE)) {
        const own = make(id);
        if (!own) continue;
        elements[id] = own;
        count(following.placed, typeOfPlaced(own), 1);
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
        if (answer) following.said.put(...answer);
      }
    });
    yield;
  }
  // Only now is it known which hidden things give light.
  const said = following.said.ids();
  for (let from = 0; from < said.length; from += SLICE) {
    for (const id of said.slice(from, from + SLICE)) {
      const own = following.said.forGuests(id, following.hidden);
      if (own) elements[own.id] = own;
    }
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

/** What decides, for everything at once, whether a view shows it. */
const SHOWN_BY: readonly string[] = ["group", "phase", "phase_filter", "settings"];

/**
 * How far an edit reaches. "all": another copy is needed, because the edit
 * changes where guests start, what one of their views crops to, what a game
 * says or whether there is one, a level is gone or moved in or out of a crop,
 * or other add-ons are on. "shown": their views may show or hide anything now.
 * A list: they may show or hide these, besides the records that read the ones
 * it changed.
 */
function reachOf({ startViewId, model: own, following }: PlayCopy, model: ModelState, ids: ReadonlySet<string>): "all" | "shown" | readonly string[] {
  if (JSON.stringify(playSettings(model.settings)) !== JSON.stringify(own.settings)) return "all";
  const { views, levels, wanted } = following;
  if (resolvedStart(model, wanted) !== startViewId) return "all";
  const others = new Set<string>();
  let shown = false;
  const next: PlayView[] = [];
  for (const had of views) {
    const id = had.view?.id;
    const template = had.view?.props?.viewTemplateId;
    if (id === undefined || !(ids.has(id) || (template !== undefined && ids.has(template)))) {
      next.push(had);
      continue;
    }
    const view = model.elements[id];
    if (!sharedPlayView(view) || (id !== startViewId && !hasGame(view))) return "all";
    if (view.props?.viewTemplateId !== undefined && !model.elements[view.props.viewTemplateId]) return "all";
    const now = readPlayView(model.elements, id);
    if (now.key !== had.key) return "all";
    next.push(now);
    if (now.settings !== had.settings) shown = true;
    for (const one of had.hidden) if (!now.hidden.has(one)) others.add(one);
    for (const one of now.hidden) if (!had.hidden.has(one)) others.add(one);
  }
  const byLevel = next.some((one) => one.byLevel), viewIds = idsOf(next);
  for (const id of ids) {
    const el = model.elements[asElementId(id)];
    if (hasGame(el) && !viewIds.has(id)) return "all";
    const had = own.elements[asElementId(id)];
    if (levels.has(id) && levelName(el) === undefined) return "all";
    if (byLevel && el?.kind === "level" && (levelName(el) !== levels.get(id) || had?.kind !== "level" || had.elevationMm !== el.elevationMm)) return "all";
    for (const one of [el, had]) {
      if (one?.kind !== "organization") continue;
      if (one.entry.type === "addon") return "all";
      if (SHOWN_BY.includes(one.entry.type)) shown = true;
    }
  }
  following.views = next;
  return shown ? "shown" : [...others];
}

/**
 * The copy after an edit, and what guests are told about it: never who made
 * the edit, how, or that something they don't have changed. Null when a new
 * copy is needed instead (`reachOf`). The one given is changed in place, so
 * an edit costs what it touched however big the building is. If this throws,
 * the one given is no good any more either.
 */
export function updatePlayCopy(copy: PlayCopy, model: ModelState, changedIds: Iterable<string>): { readonly copy: PlayCopy; readonly change: PlayChange } | null {
  const { startViewId, following } = copy;
  const changed = new Set(changedIds);
  const reach = reachOf(copy, model, changed);
  if (reach === "all") return null;
  const { views, readers, omitted, placed, left, levels, byLevelName, kept, hidden, answers, said } = following;
  const packs = modelStatePackSet(model);
  withPackSet(packs, () => answers.change(model.elements));
  if (answers.waiting > MANY_ANSWERS) return null;
  const elements = copy.model.elements as Record<string, BimElement>;
  const { make, reshown } = maker(model, startViewId, following);
  const touched = readers.touchedBy([...changed].map((id) => ({ id, was: omitted.get(id) ?? elements[id], is: model.elements[asElementId(id)] })));
  const ids = new Set([...changed, ...touched]);
  for (const id of changed) {
    const called = levelName(model.elements[asElementId(id)]);
    if (called !== undefined && called !== levels.get(id)) {
      levels.set(id, called);
      for (const one of byLevelName) ids.add(one);
      for (const { view } of views) if (view) ids.add(view.id);
    }
  }
  const other = reach === "shown" ? withPackSet(packs, () => reshown((id) => elements[id])) : reach;
  if (other.length > SHOWN_AT_ONCE) return null;
  for (const id of other) ids.add(id);
  // Whether a door is there can follow from its wall, and the other way round.
  for (const id of [...ids]) {
    const host = hostIdOf(model.elements[asElementId(id)]);
    if (host !== null) ids.add(host);
    for (const inIt of hostedIds(model.elements, id)) ids.add(inIt);
  }
  // A view names what it hides one by one only when a guest has it.
  const things = [...ids];
  for (const { view, hidden: named } of views) if (view && (reach === "shown" || things.some((id) => named.has(id)))) ids.add(view.id);
  for (const answers of kept.values()) for (const id of ids) answers.delete(id);
  const put: BimElement[] = [];
  const removed: string[] = [];
  const plainBefore = answers.plainLamps;
  let leftChanged = false;
  const remake = (id: string) => {
    const before = left.get(id), wasHidden = hidden.has(id);
    const own = make(id);
    const had = elements[id];
    if (left.get(id) !== before) leftChanged = true;
    if (hidden.has(id) !== wasHidden) for (const answer of said.about(id)) about.add(answer);
    const [was, is] = [typeOfPlaced(had), typeOfPlaced(own ?? undefined)];
    if (was !== is) {
      count(placed, was, -1);
      count(placed, is, 1);
      // The first of a type brings it, and the last takes it away.
      for (const type of [was, is]) if (type !== undefined) types.add(type);
    }
    give(id, own);
  };
  /** Which answers are others now, or speak of something that has just been hidden or shown. */
  const about = new Set<string>();
  const give = (id: string, own: BimElement | null) => {
    const had = elements[id];
    // What says the same stays the record guests were sent, so someone who comes back has nothing to draw again.
    if (own && says(own) === says(had)) return;
    if (own) put.push(elements[id] = own);
    else if (had) {
      removed.push(id);
      delete elements[id];
    }
  };
  const types = new Set([...ids].filter((id) => isType(model, id) || elements[id]?.kind === "part_type"));
  withPackSet(packs, () => {
    for (const id of ids) if (!types.has(id)) remake(id);
    for (const id of types) remake(id);
    for (let answer = answers.next(); answer !== undefined; answer = answers.next()) {
      if (answer) for (const id of said.put(...answer)) about.add(id);
    }
  });
  for (const id of about) give(id, said.forGuests(id, hidden));
  const leftOut = leftChanged || plainBefore !== answers.plainLamps ? leftOutOf(following) : copy.leftOut;
  return { copy: { ...copy, leftOut, model: { ...copy.model, revision: model.revision } }, change: { put, removed } };
}

/** The same copy, all at once. */
export function playCopy(model: ModelState, wantedView?: string | null): PlayCopy {
  const making = makePlayCopy(model, wantedView);
  for (let step = making.next(); ; step = making.next()) if (step.done) return step.value;
}
