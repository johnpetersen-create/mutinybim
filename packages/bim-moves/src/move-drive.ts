import { DEFAULT_DRIVE_FORWARD_DEG, driveOf, elementsOfKind, mountPoint, partToWorld, type DrivePose, type LoadPlace, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, growAabb, p3, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { depthOf, goesDeeper } from "./goes-deeper";
import { moveHeldPieces } from "./move-held-part";
import { boxed, loadReader, moved, openForks, placeOf, type DriveForks } from "./move-load";
import { bodyReader, nonphysical } from "./moves";
import { slideContactInterval } from "./slide-contact";
import { sweepTurn } from "./turn-contact";

/** What a step meets first. `share` of the step is proven free of it. `loadId`: the load on its forks meets it, and no piece of the part itself. */
export interface DriveStop { readonly obstacleId: string; readonly piece: string; readonly share: number; readonly loadId?: string }
/**
 * Someone at the wheel of a part, asked step by step while they drive. Poses are from where the part was placed, as the
 * kernel's drive has them. A stop is proven: an exact piece goes into an exact solid. Null says nothing at all, least of
 * all "clear": what can't be read exactly, and anything not named in `nearIds`, is left to the caller's own check.
 * A load on its forks is one more piece of it, and one set down is in the way where it now stands (`loads`, by id).
 */
export interface DriveCheck {
  step(from: DrivePose, to: DrivePose, values: PartInstance["values"], upMm: number, nearIds: Iterable<string>, loads?: ReadonlyMap<string, LoadPlace>): DriveStop | null;
  /** Null when it has no forks that can be read exactly: then it lifts nothing. */
  readonly forks: DriveForks | null;
}

/** Pressed in less than this, two faces only touch. Tires and boxes stand on floors and slide along walls. */
const TOUCH_MM = 0.01;
/** In something by more than this already: it was put there, so it may drive out. */
const INSIDE_MM = 1;
/** How far short of the contact it stops. */
const SHORT_MM = 0.001;
/** Deeper by less than this is only rounding. */
const ROUNDING_MM = 1e-6;
const UP = p3(0, 0, 1);
const ORIGIN = p3(0, 0, 0);

interface Piece { readonly name: string; readonly solid: Convex; readonly loadId?: string }
interface Placed extends Piece { readonly box: Aabb }

/** Turned about the vertical through `about`, then moved. */
function carried(c: Convex, about: P3, deg: number, by: P3): Convex {
  const t = deg * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t);
  const turned = ({ x, y, z }: P3) => p3(cos * x - sin * y, sin * x + cos * y, z);
  return {
    points: c.points.map((p) => {
      const { x, y, z } = turned(p3(p.x - about.x, p.y - about.y, p.z));
      return p3(about.x + x + by.x, about.y + y + by.y, z + by.z);
    }),
    normals: c.normals.map(turned), edges: c.edges.map(turned),
  };
}

/** The share of the step after which it goes into the solid. Null when it doesn't. `deeper` looks for it deeper than this on the way from a share on, and `meets` finds where they first touch. */
function goesIn({ mm: parked, overlapMm }: ReturnType<typeof depthOf>, lengthMm: number, deeper: (thanMm: number, from: number) => boolean, meets: () => number | null): number | null {
  if (overlapMm > INSIDE_MM) return null;
  // Touching already: it may slide along or drive away, but go no deeper.
  if (parked > -SHORT_MM * 2) return deeper(Math.max(TOUCH_MM, parked + ROUNDING_MM), 0) ? 0 : null;
  const met = meets();
  return met === null || !deeper(TOUCH_MM, met) ? null : Math.max(0, met - SHORT_MM / lengthMm);
}

/** Read a placed part to drive in this model. Null when it can't be driven or isn't upright. Each thing near it is read once, when it is first near. */
export function openDrive(model: ModelState, partId: string): DriveCheck | null {
  const part = model.elements[partId], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
  if (part?.kind !== "part" || type?.kind !== "part_type") return null;
  const { definition } = type, drive = driveOf(definition), up = mountPoint(part.mount, [0, 0, 1]);
  if (!drive || up[2] !== 1) return null;
  const read = bodyReader(model, elementsOfKind(model.elements, "level"));

  const forward = (drive.forwardDeg ?? DEFAULT_DRIVE_FORWARD_DEG) * Math.PI / 180;
  const [fx, fy] = mountPoint(part.mount, [Math.cos(forward), Math.sin(forward), 0]);
  const ahead = partToWorld({ position: { x: 0, y: 0 }, rotationDeg: part.rotationDeg }, { x: fx, y: fy });
  const about = p3(part.position.x, part.position.y, 0);
  const inWorld = (x: number, y: number) => p3(ahead.x * x - ahead.y * y, ahead.y * x + ahead.x * y, 0);

  let held: { readonly key: string; readonly pieces: readonly Piece[] } | null = null;
  /** The exact solids it is made of with its joints at these values. Rounded ones only bound it, so they never stop it. */
  const piecesAt = (values: PartInstance["values"]): readonly Piece[] => {
    const key = JSON.stringify(values);
    if (held?.key === key) return held.pieces;
    const now = { ...part, values: { ...part.values, ...values } };
    const saved = definition.model ? moveHeldPieces(model, now, definition) : null;
    const whole = saved ? null : read(now, false);
    const pieces = saved ? saved.filter((p) => !p.round).map(({ name, solid }) => ({ name, solid }))
      : whole?.grade === "exact" ? whole.pieces.map((solid) => ({ name: drive.name, solid })) : [];
    held = { key, pieces };
    return pieces;
  };

  const loadIn = loadReader(model, read);
  /** What it is made of and what it has on its forks. */
  const allAt = (values: PartInstance["values"], loads: ReadonlyMap<string, LoadPlace> | undefined): readonly Piece[] => {
    const pieces = piecesAt(values);
    if (!loads?.size) return pieces;
    return [...pieces, ...[...loads].flatMap(([loadId, { on, at }]) => {
      const place = on === partId ? forks?.onForks(values, at) : null, own = place && loadIn(loadId);
      return place && own?.exact ? own.solids.map(({ solid }): Piece => ({ name: loadId, solid: moved(solid, place), loadId })) : [];
    })];
  };
  /** Loads that were set down, where they stand. The same solids until one is set down again. */
  const setDown = new WeakMap<LoadPlace, readonly { readonly solid: Convex; readonly box: Aabb }[]>();
  const standing = (id: string, place: LoadPlace) => {
    let known = setDown.get(place);
    if (!known) {
      const own = loadIn(id);
      setDown.set(place, (known = own?.exact ? own.solids.map(({ solid }) => boxed(moved(solid, place.at))) : []));
    }
    return known;
  };

  const solids = new Map<string, readonly { readonly solid: Convex; readonly box: Aabb }[]>();
  const solidsOf = (id: string) => {
    let known = solids.get(id);
    if (!known) {
      const e = model.elements[id], load = loadIn(id);
      if (e && load?.exact) known = load.solids.map(({ solid }) => boxed(moved(solid, placeOf(model, e as PartInstance))));
      else {
        const body = e && !nonphysical.has(e.kind) ? read(e, true) : null;
        known = body?.grade === "exact" ? body.pieces.map(boxed) : [];
      }
      solids.set(id, known);
    }
    return known;
  };

  const forks = openForks({
    model, part, definition, drive, solidsOf, loadIn,
    poseMat: ({ xMm, yMm, headingDeg }, upMm) => {
      const t = headingDeg * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t), { x, y } = inWorld(xMm, yMm);
      return [cos, sin, 0, 0, -sin, cos, 0, 0, 0, 0, 1, 0, about.x + x - cos * about.x + sin * about.y, about.y + y - sin * about.x - cos * about.y, upMm, 1];
    },
  });

  return {
    forks,
    step(from, to, values, upMm, nearIds, loads) {
      const turnDeg = to.headingDeg - from.headingDeg, turn = turnDeg * Math.PI / 180;
      const start = inWorld(from.xMm, from.yMm), by = inWorld(to.xMm - from.xMm, to.yMm - from.yMm);
      const distance = Math.hypot(by.x, by.y);
      if (distance === 0 && turnDeg === 0) return null;
      const pieces = allAt(values, loads).map(({ solid, ...piece }): Placed => {
        const now = carried(solid, about, from.headingDeg, p3(start.x, start.y, upMm));
        return { ...piece, solid: now, box: aabbOfPoints(now.points) };
      });
      // Any level move with a turn in it is one turn, about a centre square to the middle of the way.
      const here = p3(about.x + start.x, about.y + start.y, 0), k = turn === 0 ? 0 : 0.5 / Math.tan(turn / 2);
      const centre = p3(here.x + by.x / 2 - k * by.y, here.y + by.y / 2 + k * by.x, 0);
      const direction = distance > 0 ? p3(by.x / distance, by.y / distance, 0) : ORIGIN;

      let first: DriveStop | null = null;
      const near = [
        ...[...new Set(nearIds)].filter((id) => id !== partId && !loads?.has(id)).map((id) => [id, solidsOf(id)] as const),
        ...[...loads ?? []].filter(([, { on }]) => on === null).map(([id, place]) => [id, standing(id, place)] as const),
      ];
      for (const piece of pieces) {
        const reach = Math.max(...piece.solid.points.map((p) => Math.hypot(p.x - here.x, p.y - here.y)));
        const lengthMm = distance + reach * Math.abs(turn);
        const moved = (share: number) => (turnDeg === 0 ? carried(piece.solid, ORIGIN, 0, p3(by.x * share, by.y * share, 0)) : carried(piece.solid, centre, turnDeg * share, ORIGIN));
        // An arc bows from its chord by no more than an eighth of its radius times its angle squared, and never up or down.
        const bow = turnDeg === 0 ? 0 : Math.max(...piece.solid.points.map((p) => Math.hypot(p.x - centre.x, p.y - centre.y))) * turn ** 2 / 8;
        const way = { poseAt: moved, goesMm: lengthMm, bowMm: (n: P3) => bow * Math.hypot(n.x, n.y) };
        const swept = growAabb(aabbOfPoints([...piece.solid.points, ...moved(1).points]), 1 + lengthMm * Math.abs(turn));
        for (const [obstacleId, bodies] of near) for (const { solid, box } of bodies) {
          if (!aabbOverlap(box, swept)) continue;
          const share = goesIn(depthOf(piece.solid, solid), lengthMm, (thanMm, from) => goesDeeper(way, solid, thanMm, from) !== null, () => {
            if (turnDeg === 0) {
              const span = slideContactInterval(piece.solid, solid, direction, distance);
              return span && span[0] / distance;
            }
            const met = sweepTurn(piece.solid, solid, centre, UP, 0, turnDeg, 0);
            if (met.state === "clear") return null;
            return met.state === "blocked" ? Math.min(met.loDeg / turnDeg, met.hiDeg / turnDeg) : met.travelDeg / Math.abs(turnDeg);
          });
          if (share !== null && share < (first?.share ?? Infinity)) first = { obstacleId, piece: piece.name, share, ...(piece.loadId === undefined ? {} : { loadId: piece.loadId }) };
        }
      }
      return first;
    },
  };
}
