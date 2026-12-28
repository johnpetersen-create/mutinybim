import { elementLevel } from "../surfaces/faces";
import type { RunPoint } from "../routing/types";
import type { BimElement } from "../types";
import { inArea, type WalkArea } from "./areas";
import type { WalkGame, WalkPlace } from "./game";
import type { WalkHearing } from "./hearing";
import { DEFAULT_WALK_RADIUS_MM } from "./place";
import { WalkSight } from "./sight";

/** A game's own names, looked up in one model. */
export interface BoundWalkGame {
  /** The element each part name stands for. */
  readonly parts: ReadonlyMap<string, string>;
  readonly places: ReadonlyMap<string, WalkArea>;
  /** The floor under each part, for whatever happens at it without saying where. */
  readonly under: ReadonlyMap<string, RunPoint>;
  readonly aisles: readonly (readonly RunPoint[])[];
  /** What stands between people in this model. */
  readonly sight: WalkSight;
  /** The places that say how far sound carries in them, the smallest first. */
  readonly hearing: readonly { readonly area: WalkArea; readonly hearing: WalkHearing }[];
  /** Names with nothing behind them, in words. */
  readonly missing: readonly string[];
}

interface Frame {
  readonly at: RunPoint;
  readonly turnDeg: number;
}

const ORIGIN: Frame = { at: { x: 0, y: 0, z: 0 }, turnDeg: 0 };

/** Where an element people can use stands on its floor, and which way it is turned. Null for one with no single spot. */
function frameOf(elements: Readonly<Record<string, BimElement>>, el: BimElement): Frame | null {
  const host = el.kind === "opening" ? elements[el.hostId] : undefined;
  const floor = elementLevel(elements, host ?? el);
  if (!floor) return null;
  if (el.kind === "part") return { at: { ...el.position, z: floor.elevationMm }, turnDeg: el.rotationDeg };
  if (el.kind !== "opening") return null;
  const turnDeg = host?.kind === "wall" ? (Math.atan2(host.end.y - host.start.y, host.end.x - host.start.x) * 180) / Math.PI : 0;
  return { at: { ...el.position, z: floor.elevationMm }, turnDeg };
}

function inFrame({ at, turnDeg }: Frame, p: { readonly x: number; readonly y: number; readonly z?: number }): RunPoint {
  if (turnDeg === 0) return { x: at.x + p.x, y: at.y + p.y, z: at.z + (p.z ?? 0) };
  const turn = (turnDeg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return { x: at.x + p.x * cos - p.y * sin, y: at.y + p.x * sin + p.y * cos, z: at.z + (p.z ?? 0) };
}

/**
 * Look a game's names up, once, when it is about to be played. It costs the
 * names in the table, never the model: each is read by id.
 */
export function bindWalkGame(game: WalkGame, elements: Readonly<Record<string, BimElement>>): BoundWalkGame {
  const missing: string[] = [];
  const floors = new Map<string, Frame>();
  for (const [name, id] of Object.entries(game.bindings.levels ?? {})) {
    const el = id === null ? undefined : elements[id];
    if (el?.kind === "level") floors.set(name, { at: { x: 0, y: 0, z: el.elevationMm }, turnDeg: 0 });
    else missing.push(`level "${name}"`);
  }
  const parts = new Map<string, string>();
  const frames = new Map<string, Frame>();
  for (const [name, id] of Object.entries(game.bindings.parts ?? {})) {
    const el = id === null ? undefined : elements[id];
    if (!el) {
      missing.push(`part "${name}"`);
      continue;
    }
    parts.set(name, el.id);
    const frame = frameOf(elements, el);
    if (frame) frames.set(name, frame);
  }
  const from = (p: { readonly level?: string; readonly part?: string }) =>
    p.part !== undefined ? frames.get(p.part) : p.level !== undefined ? floors.get(p.level) : ORIGIN;
  const area = (p: WalkPlace): WalkArea | null => {
    const frame = from(p);
    if (!frame) return null;
    const { radiusMm, sizeMm, turnDeg = 0 } = p;
    return { at: inFrame(frame, p), ...(sizeMm ? { sizeMm } : radiusMm !== undefined ? { radiusMm } : {}), turnDeg: frame.turnDeg + turnDeg, ...(p.turnDeg !== undefined ? { faces: true } : {}) };
  };
  const places = new Map<string, WalkArea>();
  const heard: { readonly area: WalkArea; readonly hearing: WalkHearing }[] = [];
  for (const [name, place] of Object.entries(game.bindings.places ?? {})) {
    const found = place && area(place);
    if (found) {
      places.set(name, found);
      if (place?.hearing) heard.push({ area: found, hearing: place.hearing });
    } else missing.push(`place "${name}"`);
  }
  const aisles = (game.bindings.aisles ?? []).flatMap((line) => {
    const frame = from(line);
    return frame ? [line.points.map((p) => inFrame(frame, p))] : [];
  });
  return { parts, places, under: new Map([...frames].map(([name, { at }]) => [name, at])), aisles, hearing: heard.sort((a, b) => floorOf(a.area) - floorOf(b.area)), sight: new WalkSight(elements), missing };
}

function floorOf({ sizeMm, radiusMm = DEFAULT_WALK_RADIUS_MM }: WalkArea): number {
  return sizeMm ? sizeMm.x * sizeMm.y : Math.PI * radiusMm * radiusMm;
}

/** Up to this far over a place's floor someone is still in the room: jumping, or up a ladder. */
const ROOM_MM = 2500;

/** How far sound carries to someone whose feet are here: as the smallest place they are in says, or else the game. */
export function hearingAt(game: WalkGame, bound: Pick<BoundWalkGame, "hearing">, feet: RunPoint): WalkHearing | undefined {
  const here = bound.hearing.find(({ area }) => inArea(area, feet.z > area.at.z && feet.z <= area.at.z + ROOM_MM ? { ...feet, z: area.at.z } : feet));
  return here?.hearing ?? game.hearing;
}
