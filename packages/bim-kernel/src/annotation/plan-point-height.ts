import { ceilingsAt } from "../ceilings/ceiling-index";
import { isOpenToStructure } from "../ceilings/read";
import { resolveViewProps } from "../documents";
import { levelElements, planCutHeightMm, visibleViewLevelElements } from "../drawing/view-visibility";
import { hostVoidsOf } from "../hosting/voids";
import { viewReadsGround } from "../layout/view-graphics-point";
import { modelLevels, SITE_LEVEL_MM, siteLevelOf, viewLevelNames, viewModelLevel } from "../levels";
import { displayContextOf } from "../organization/model";
import { phaseStandingOf } from "../organization/standing";
import { buildingStories, isRoofDatumLevel } from "../routing/levels-across";
import { roomBody, roomFloorPlacement } from "../spaces/room-body";
import { containsPoint, outlineAreaMm2, roomsOfSpace } from "../spaces/space-geometry";
import { spaceAt } from "../spaces/space-index";
import type { Space } from "../spaces/types";
import { elementsOfKind } from "../store";
import { elementLevel } from "../surfaces/faces";
import { standingTopsAt } from "../surfaces/surfaces-at";
import type { BimElement, Connection, Level, ModelState, Room, Vec2, ViewElement } from "../types";

/**
 * How high a plan is at a point, for a spot elevation with no height of its
 * own to print: tied to nothing, or to a room. One answer for a point, so two
 * spots at one place never disagree. A floor plan reads the floor it shows
 * there, a roof plan the roof, and a ceiling plan the ceiling.
 */

type Model = Pick<ModelState, "elements"> & Partial<Pick<ModelState, "connections">>;
type Whole = Pick<ModelState, "elements" | "connections">;

/** Levels this close are one floor, mm. */
const SAME_FLOOR_MM = 5;
/** One list, so an index kept by it is built once. */
const NO_CONNECTIONS: readonly Connection[] = [];

/**
 * A height in project mm, `"ground"` where the plan shows the site and the
 * caller reads the ground there, or null where the plan shows nothing whose
 * height is known. `room` is the one a spot is tied to.
 */
export function planPointHeightMm(model: Model, rawView: ViewElement, at: Vec2, room?: Room | Space): number | "ground" | null {
  const view = { ...rawView, props: resolveViewProps(model.elements, rawView).props };
  if (viewReadsGround(view)) return "ground";
  const whole = { ...model, connections: model.connections ?? NO_CONNECTIONS };
  const level = viewModelLevel(whole, view.props?.level, view.props?.levelElevationMm);
  if (view.viewType === "ceiling_plan") return level ? ceilingShownAt(whole, view, level, at) : null;
  // A plan of no level in particular shows them all, and the ground.
  if (!level) {
    if (view.props?.level) return null;
    const tied = room && ownLevel(model, room);
    return tied ? roomFloorAt(whole, view, at, new Set([tied.name])) : "ground";
  }
  const floor = floorShownAt(whole, view, level, at);
  if (floor === "opening") return null;
  const names = viewLevelNames(whole, view.props?.level, view.props?.levelElevationMm);
  return floor ?? (names && roomFloorAt(whole, view, at, names)) ?? (isAtGrade(whole, level) ? "ground" : null);
}

/** The level an element is placed on, else the one it is filed under. Null when the model has neither. */
export function ownLevel(model: Model, el: BimElement): Level | null {
  return elementLevel(model.elements, el) ?? viewModelLevel(model, el.partition?.level);
}

/** The height of a room's or space's own floor, mm above project zero. Null when it names no level. */
export function areaFloorMm(model: Model, area: Room | Space): number | null {
  const level = ownLevel(model, area);
  return level ? level.elevationMm + (area.kind === "room" ? roomBody(area).floorOffsetMm : 0) : null;
}

/** The top of the floor or roof the plan shows on its own level, `"opening"` where the point is in a hole through it, else null. */
function floorShownAt(model: Whole, view: ViewElement, level: Level, at: Vec2): number | "opening" | null {
  // A floor plan looks down from its cut, so a roof over it isn't what the point is on. A roof plan looks down on everything.
  const cut = isRoofDatumLevel(level) ? Infinity : level.elevationMm + planCutHeightMm(view);
  const tops = standingTopsAt(model, at, cut);
  if (tops.length === 0) return null;
  const shown = standingShown(model, view, tops.map((t) => t.element));
  const here = tops.filter((t) => shown.has(t.element.id));
  const standing = phaseStandingOf(model, displayContextOf(view));
  const cutThrough = (id: string) => hostVoidsOf(model.elements, id, standing).some((v) => containsPoint(v.profile, at));
  const solid = here.filter((t) => !t.opening && !cutThrough(t.element.id));
  if (solid.length > 0) return Math.max(...solid.map((t) => t.topMm));
  return here.length > 0 ? "opening" : null;
}

/** The underside of the lowest ceiling a ceiling plan shows at a point: the one seen from below. */
function ceilingShownAt(model: Whole, view: ViewElement, level: Level, at: Vec2): number | null {
  const over = modelLevels(model)
    .filter((l) => Math.abs(l.elevationMm - level.elevationMm) < SAME_FLOOR_MM)
    .flatMap((l) => ceilingsAt(model.elements, l.id, at)
      .filter((c) => !isOpenToStructure(c))
      .map((c) => ({ id: c.ceilingId, z: l.elevationMm + c.heightMm })));
  const shown = standingShown(model, view, over.flatMap((c) => model.elements[c.id] ?? []));
  const heights = over.filter((c) => shown.has(c.id)).map((c) => c.z);
  return heights.length > 0 ? Math.min(...heights) : null;
}

/** The floor of the smallest room at a point on the plan's level, for where no floor is drawn. A room is a place, so it counts whether or not the plan draws it. */
function roomFloorAt(model: Whole, view: ViewElement, at: Vec2, names: ReadonlySet<string>): number | null {
  const standing = phaseStandingOf(model, displayContextOf(view));
  // Editing a room's floor can leave the imported outline and partition behind.
  const roomSize = (room: Room): number => {
    const placement = roomFloorPlacement(room);
    const level = placement ? model.elements[placement.levelId] : ownLevel(model, room);
    if (level?.kind !== "level" || !names.has(level.name) || !stands(standing.of(room))) return Infinity;
    const ring = placement?.outline ?? room.outline;
    if (ring.length < 3 || !containsPoint(ring, at) || placement?.holes?.some((hole) => containsPoint(hole, at))) return Infinity;
    return outlineAreaMm2(ring);
  };
  const accept = (space: Space): boolean => stands(standing.of(space)) &&
    (space.bounds.kind !== "rooms" || roomsOfSpace(model.elements, space).some((room) => Number.isFinite(roomSize(room))));
  let selected: Space | null = null;
  for (const l of modelLevels(model)) if (names.has(l.name)) selected ??= spaceAt(model.elements, l.id, at, accept);
  if (selected && selected.bounds.kind !== "rooms") return areaFloorMm(model, selected);
  // A space following rooms can span several floor offsets. Use the room at the arrow.
  const rooms = selected ? roomsOfSpace(model.elements, selected) : elementsOfKind(model.elements, "room");
  let area: Room | null = null;
  let least = Infinity;
  for (const room of rooms) {
    const size = roomSize(room);
    if (size < least) [area, least] = [room, size];
  }
  return area && areaFloorMm(model, area);
}

const stands = (standing: string): boolean => standing === "existing" || standing === "new";

/** Which of these the plan shows on its own level and stand in its phase: not one it hides, demolishes or builds later. */
function standingShown(model: Whole, view: ViewElement, candidates: readonly BimElement[]): ReadonlySet<string> {
  if (candidates.length === 0) return new Set();
  const state = model as ModelState;
  const standing = phaseStandingOf(model, displayContextOf(view));
  const shown = visibleViewLevelElements(state, view, new Set(candidates.map((el) => el.id)));
  const own = levelElements(state, view, shown);
  return new Set(own.filter((el) => stands(standing.of(el))).map((el) => el.id));
}

/** Whether the ground is what a point off the building is on: the plan is of the level the site stands on, and no other floor could be that level too. */
function isAtGrade(model: Whole, level: Level): boolean {
  const floors = buildingStories(modelLevels(model));
  const site = siteLevelOf(floors);
  if (!site || Math.abs(level.elevationMm - site.elevationMm) >= SAME_FLOOR_MM) return false;
  return !floors.some((l) => Math.abs(l.elevationMm) < SITE_LEVEL_MM && Math.abs(l.elevationMm - site.elevationMm) >= SAME_FLOOR_MM);
}
