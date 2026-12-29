import { documentIndex, type ViewCommand } from "../commands/views";
import { datumRow } from "../datums/point";
import { derivedId } from "../derived-id";
import { DEFAULT_CUT_HEIGHT_MM, DEFAULT_PLAN_SCALE } from "../documents";
import { kindRowOf } from "../kinds/rows";
import { canonicalJson } from "../canonical";
import { gridHeadSettings } from "../annotation/grid-heads";
import { modelLevels, normalizeLevelName, SAME_FLOOR_MM } from "../levels";
import { partitionOf } from "../partition";
import { elementValues, isLiveElement } from "../store";
import { asElementId, type BimElement, type Level, type ModelState, type ViewElement } from "../types";
import type { Rect } from "../view-extents";
import { elementInCrop } from "./element-in-crop";
import { elementPlanBox, type PlanBox } from "./plan-bounds";
import { visibleViewLevelElements } from "./view-visibility";
import { availableViewName, floorPlanName } from "./view-name";

/**
 * A floor plan for each floor that needs one, as `create_view` commands: the
 * import's "Make a floor plan for each floor" and a script's
 * `documents.floorPlans` both ask this. It only decides; `create_view` stays
 * the one owner of what a view may be.
 *
 * - A floor needs a plan when something asked about stands on it and the plan
 *   would draw it, at the cut and range the plan really gets. A plan that
 *   opens empty is worse than none.
 * - A floor that already has a floor plan gets no second one. Two levels are
 *   one floor when they are at one height, never because their names are alike:
 *   "Level -1" and "Level 1" are two floors.
 * - A plan's id comes from its level's, so a plan someone renamed, moved to
 *   another level or deleted is still found and never made again.
 * - Every new plan shares one box, as the New floor plan window gives them, so
 *   they line up floor to floor.
 */

/** Space round the work, as the New floor plan window leaves. */
const MARGIN_MM = 3000;
/** Work with this much empty ground before the rest may be a stray object. */
const FAR_APART_MM = 100_000;
/** And it is when it is a single object, or a group of no more than this share of the objects and this many. */
const STRAY_SHARE = 0.01;
const STRAYS_TOGETHER = 10;
/** What puts no lines on a floor plan: it looks down, so never a ceiling, and of a room only the name. Text alone is an empty plan (`view-shows-nothing`). */
const NO_LINES: ReadonlySet<string> = new Set(["ceiling", "room"]);
/** Objects of a floor tried before all the others. */
const FIRST_FEW = 16;
/** The longest level name a view stores (`viewPropsPatch.level`). */
const VIEW_LEVEL_MAX_CHARS = 40;

export interface FloorPlansAsk {
  /** The objects that ask for a plan of their floor. */
  readonly elementIds: Iterable<string>;
  /** Levels to answer for even when none of the objects stands on them, by id. */
  readonly levelIds?: Iterable<string>;
  /** Why none of the objects stands on a level, by its id, where the caller knows better than "nothing stands on it". */
  readonly emptyReasons?: ReadonlyMap<string, string>;
  /** Levels whose plan was made and then deleted, by id, for a model that came without its deleted records. */
  readonly removedLevelIds?: Iterable<string>;
  /** Work the model only links to, which the plans should take in as well. */
  readonly linked?: Iterable<PlanBox>;
}

export interface PassedOverFloor {
  readonly level: string;
  readonly reason: string;
}

export interface LevelFloorPlans {
  /** Lowest floor first. */
  readonly commands: readonly Extract<ViewCommand, { readonly type: "create_view" }>[];
  /** Floors that got no plan, and why. A floor that already has one isn't listed. */
  readonly passedOver: readonly PassedOverFloor[];
  /** Objects too far from the rest for the plans to reach. */
  readonly strays: number;
}

export function levelFloorPlans(model: ModelState, ask: FloorPlansAsk): LevelFloorPlans {
  const levels = modelLevels(model).sort((a, b) => a.elevationMm - b.elevationMm || (a.id < b.id ? -1 : 1));
  const onLevel = new Map<string, Set<string>>();
  for (const id of ask.elementIds) {
    const el = model.elements[id];
    if (!el || !standsInPlan(el)) continue;
    const name = partitionOf(el).level;
    const ids = onLevel.get(name);
    if (ids) ids.add(id);
    else onLevel.set(name, new Set([id]));
  }
  const asked = new Set(ask.levelIds);
  const removed = new Set(ask.removedLevelIds);
  const { views } = documentIndex(model);
  const taken = new Set(views.filter((v) => !v.deleted).map((v) => v.name.trim().toLowerCase()));
  const covered = new Set<string>();
  const unclear = new Map<string, string>();
  for (const v of views) {
    if (v.deleted || v.viewType !== "floor_plan" || !v.props?.level) continue;
    const of = floorsOfPlan(levels, v.props.level, v.props.levelElevationMm);
    for (const name of of.sure) covered.add(name);
    for (const name of of.maybe) if (!unclear.has(name)) unclear.set(name, v.name);
  }

  const commands: Extract<ViewCommand, { readonly type: "create_view" }>[] = [];
  const passedOver: PassedOverFloor[] = [];
  let shared: SharedBox | null | undefined;
  for (const level of levels) {
    if (covered.has(level.name) || !(onLevel.has(level.name) || asked.has(level.id))) continue;
    // Two levels at one height are one floor, with one plan.
    const floor = levelsAt(levels, level.elevationMm);
    for (const name of floor) covered.add(name);
    const viewId = planIdOf(level);
    const pass = (reason: string) => void passedOver.push({ level: level.name, reason });
    // Made before, whatever became of it: a deleted plan stays deleted.
    if (levels.some((l) => {
      if (!floor.has(l.name)) return false;
      const plan = model.elements[planIdOf(l)];
      return removed.has(l.id) || (plan?.kind === "view" && plan.viewType === "floor_plan");
    })) continue;
    if (model.elements[viewId]) {
      pass("another record already has the id for its floor plan");
      continue;
    }
    if (level.name.length > VIEW_LEVEL_MAX_CHARS) {
      pass(`its name is longer than the ${VIEW_LEVEL_MAX_CHARS} characters a view can keep`);
      continue;
    }
    const ids = new Set([...floor].flatMap((name) => [...(onLevel.get(name) ?? [])]));
    if (ids.size === 0) {
      pass(ask.emptyReasons?.get(level.id) ?? "nothing stands on it");
      continue;
    }
    const other = unclear.get(level.name);
    if (other !== undefined) {
      pass(`"${other}" may be its plan already: it is of a level with a name like this one, and doesn't say at what height`);
      continue;
    }
    shared ??= sharedBox(model, ask.linked ?? []);
    if (!shared) {
      pass("nothing has usable plan bounds");
      continue;
    }
    const seen = drawnOn(model, level, shared.crop, ids);
    if (seen !== "drawn") {
      pass(seen === "outside" ? "everything on it is far from the rest of the building" : "what stands on it draws no lines in a floor plan");
      continue;
    }
    const name = availableViewName(floorPlanName(level.name), taken);
    if (!name) {
      pass("its plan's name is taken");
      continue;
    }
    taken.add(name.toLowerCase());
    commands.push({
      type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: { ...shared.crop.min }, max: { ...shared.crop.max } },
      props: { scale: DEFAULT_PLAN_SCALE, level: level.name, levelElevationMm: level.elevationMm },
    });
  }
  return { commands, passedOver, strays: commands.length > 0 || passedOver.length > 0 ? shared?.strays ?? 0 : 0 };
}

/** The names of the levels at this height: one floor. */
function levelsAt(levels: readonly Level[], elevationMm: number): ReadonlySet<string> {
  return new Set(levels.filter((l) => Math.abs(l.elevationMm - elevationMm) < SAME_FLOOR_MM).map((l) => l.name));
}

/**
 * The floors a floor plan is of, by level name. It names its level, by name or (older plans) by id; when the model has no
 * such level any more, its stored height says which. With neither, a level whose name is only alike may be the one.
 */
function floorsOfPlan(levels: readonly Level[], ref: string, elevationMm: number | undefined): { readonly sure: ReadonlySet<string>; readonly maybe: ReadonlySet<string> } {
  const none: ReadonlySet<string> = new Set();
  const own = levels.find((l) => l.name === ref) ?? levels.find((l) => l.id === ref);
  if (own) return { sure: new Set([own.name, ...levelsAt(levels, own.elevationMm)]), maybe: none };
  if (elevationMm !== undefined) return { sure: levelsAt(levels, elevationMm), maybe: none };
  // A name without a Latin letter or digit normalizes to nothing, which is like no other name.
  const like = normalizeLevelName(ref);
  return { sure: none, maybe: like ? new Set(levels.filter((l) => normalizeLevelName(l.name) === like).map((l) => l.name)) : none };
}

const PLAN_ID_PREFIX = "floor-plan-";
const planIdOf = (level: Level): string => derivedId(`${PLAN_ID_PREFIX}${level.id}`);

/** What a made plan may hold, besides its own name, box and settings. */
const MADE_PLAN_KEYS: ReadonlySet<string> = new Set(["id", "kind", "version", "authoredRev", "partition", "groupId", "phaseCreated", "name", "viewType", "cropMin", "cropMax", "props"]);

/**
 * Whether this is a plan made here that nobody has edited since: its id, name and settings are the ones it was made
 * with, and no edit is stamped on it. Every edit of a view stamps the field it sets (`authoredRev`), and the stamp
 * stays through undo and catching up with Main; `version` starts again there, so it can't say. Only the box is free.
 * An add-on's own default on a new view can't be known here, so any further setting must be as on `other`, the copy it is
 * compared with.
 */
export function isUneditedFloorPlan(el: BimElement | null, other: ViewElement): el is ViewElement {
  if (el?.kind !== "view" || el.deleted || el.viewType !== "floor_plan" || !el.id.startsWith(PLAN_ID_PREFIX) || !el.props?.level) return false;
  if (Object.keys(el.authoredRev).length > 0 || Object.keys(el).some((key) => !MADE_PLAN_KEYS.has(key))) return false;
  const { level, levelElevationMm, gridHeads, scale, cutHeightMm, viewDepthMm, detailLevel, discipline, ...further } = el.props;
  const name = floorPlanName(level);
  if (el.name !== name && !(el.name.startsWith(`${name} `) && /^[1-9]\d?$/.test(el.name.slice(name.length + 1)))) return false;
  if (gridHeads !== undefined && canonicalJson(gridHeads) !== canonicalJson(gridHeadSettings(true))) return false;
  if (levelElevationMm === undefined || other.props?.levelElevationMm === undefined || Math.abs(levelElevationMm - other.props.levelElevationMm) >= SAME_FLOOR_MM) return false;
  if (scale !== DEFAULT_PLAN_SCALE || cutHeightMm !== DEFAULT_CUT_HEIGHT_MM || viewDepthMm !== 0 || detailLevel !== "medium" || discipline !== undefined) return false;
  const others = new Map<string, unknown>(Object.entries(other.props ?? {}));
  return Object.entries(further).every(([key, value]) => others.has(key) && canonicalJson(value) === canonicalJson(others.get(key)));
}

/** Whether the plan made for this level was since deleted. */
export function floorPlanRemoved(model: ModelState, level: Level): boolean {
  const plan = model.elements[planIdOf(level)];
  return plan?.kind === "view" && plan.viewType === "floor_plan" && !isLiveElement(plan);
}

/** A physical thing with a place in plan: not a level, grid or reference plane, a type or a document. */
function standsInPlan(el: BimElement): boolean {
  return !("deleted" in el && el.deleted) && kindRowOf(el.kind)?.nature === "physical" && !datumRow(el.kind);
}

/** Does the plan `create_view` makes for this level draw one of these? */
function drawnOn(model: ModelState, level: Level, crop: Rect, ids: ReadonlySet<string>): "drawn" | "outside" | "nothing" {
  const plan: ViewElement = {
    id: asElementId("floor-plan"), kind: "view", version: 0, authoredRev: {}, name: "", viewType: "floor_plan", cropMin: crop.min, cropMax: crop.max,
    props: { scale: DEFAULT_PLAN_SCALE, cutHeightMm: DEFAULT_CUT_HEIGHT_MM, viewDepthMm: 0, level: level.name, levelElevationMm: level.elevationMm },
  };
  const inCrop = elementInCrop(model, plan);
  const all = [...ids];
  let outside = false;
  // One drawn object settles it, and nearly every floor has one among the first few.
  for (const some of [all.slice(0, FIRST_FEW), all.slice(FIRST_FEW)]) {
    if (some.length === 0) continue;
    for (const el of visibleViewLevelElements(model, plan, new Set(some))) {
      if (NO_LINES.has(el.kind)) continue;
      const shows = inCrop(el);
      if (shows) return "drawn";
      if (shows === false) outside = true;
    }
  }
  return outside ? "outside" : "nothing";
}

interface SharedBox {
  readonly crop: Rect;
  readonly strays: number;
}

/** One box round the work on every floor, plus the margin. Null when nothing has a place in plan. */
function sharedBox(model: ModelState, linked: Iterable<PlanBox>): SharedBox | null {
  const boxes: PlanBox[] = [];
  const take = (box: PlanBox | null) => {
    if (box && [box.minX, box.minY, box.maxX, box.maxY].every(Number.isFinite)) boxes.push(box);
  };
  for (const el of elementValues(model.elements)) if (standsInPlan(el)) take(elementPlanBox(model, el));
  for (const box of linked) take(box);
  const kept = withoutStrays(boxes);
  const [first] = kept;
  if (!first) return null;
  const all = kept.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }), first);
  return {
    crop: {
      min: { x: Math.floor(all.minX - MARGIN_MM), y: Math.floor(all.minY - MARGIN_MM) },
      max: { x: Math.ceil(all.maxX + MARGIN_MM), y: Math.ceil(all.maxY + MARGIN_MM) },
    },
    strays: boxes.length - kept.length,
  };
}

/**
 * The boxes without the few that stand far from all the rest: an object left
 * at the survey origin would shrink every plan to a dot. A group of more than
 * STRAYS_TOGETHER is a building, however far. O(n log n).
 */
function withoutStrays(boxes: readonly PlanBox[]): readonly PlanBox[] {
  const few = Math.min(STRAYS_TOGETHER, Math.max(1, Math.floor(boxes.length * STRAY_SHARE)));
  const clusters = apart(boxes, "minX", "maxX").flatMap((part) => apart(part, "minY", "maxY"));
  const kept = clusters.filter((part) => part.length > few);
  return kept.length > 0 ? kept.flat() : boxes;
}

function apart(boxes: readonly PlanBox[], low: "minX" | "minY", high: "maxX" | "maxY"): PlanBox[][] {
  const out: PlanBox[][] = [];
  let reach = -Infinity;
  for (const box of [...boxes].sort((a, b) => a[low] - b[low])) {
    const last = out.at(-1);
    if (last && box[low] - reach <= FAR_APART_MM) last.push(box);
    else out.push([box]);
    reach = Math.max(reach, box[high]);
  }
  return out;
}
