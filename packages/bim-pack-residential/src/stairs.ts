// SPDX-License-Identifier: Apache-2.0
import { asElementId, type Level, type Vec2 } from "@permitzip/bim-kernel";
import { stairGeometry, stairLayout, type StairGeometry, type StairRecord } from "@permitzip/bim-pack-architecture";
import { DECK_PARAM } from "./decks/parameters";
import { readNumberValue, retained, type Elements } from "./geometry";

export interface StairMetrics {
  readonly totalRiseMm: number;
  /** Treads only: landings aren't in it. */
  readonly totalRunMm: number;
  readonly risers: number;
  readonly treads: number;
  readonly riserMm: number;
  readonly treadMm: number;
  readonly widthMm: number;
  readonly flights: readonly {
    readonly start: Vec2;
    readonly end: Vec2;
    readonly z0: number;
    readonly z1: number;
    readonly riseMm: number;
    readonly runMm: number;
  }[];
  /** Foot and arrival above project zero. Null when no level says. */
  readonly z0: number | null;
  readonly z1: number | null;
  /** Where the last flight arrives, in plan. */
  readonly arrivalPoint: Vec2;
}

const level = (id: string, elevationMm: number): Level => ({ id: asElementId(id), kind: "level", version: 1, authoredRev: {}, name: id, elevationMm });

/** A deck stair may climb from grade to a deck with no level of its own. Its stated height stands in for the level above. */
function statedGeometry(elements: Elements, stair: StairRecord): StairGeometry | null {
  const arrival = stair.arrivalSlabId ? elements[stair.arrivalSlabId] : undefined;
  const riseMm = [elements[stair.id], arrival]
    .flatMap((el) => (el && retained(el) ? [readNumberValue(elements, el, DECK_PARAM.deckHeightAboveGradeMm)] : []))
    .find((mm) => mm !== undefined);
  if (riseMm === undefined || riseMm <= 0) return null;
  return stairGeometry({ ...stair, levelId: "grade", topLevelId: "deck" }, { grade: level("grade", 0), deck: level("deck", riseMm) });
}

/** A stair's rise, run, treads and flights as Architecture lays them out. Null when nothing says how high it climbs. */
export function stairMetrics(elements: Elements, stair: StairRecord): StairMetrics | null {
  const base = elements[stair.levelId];
  const z0 = base?.kind === "level" ? base.elevationMm : null;
  const climbs = stairGeometry(stair, elements);
  const geometry = climbs ?? statedGeometry(elements, stair);
  if (!geometry || geometry.treads < 1 || stair.widthMm <= 0) return null;
  const { flights, walkPath } = stairLayout(stair, geometry, z0 ?? 0);
  const [first] = flights;
  if (!first) return null;
  return {
    totalRiseMm: geometry.heightMm,
    totalRunMm: flights.reduce((sum, f) => sum + f.runMm, 0),
    risers: flights.reduce((sum, f) => sum + f.risers, 0),
    treads: flights.reduce((sum, f) => sum + f.treads, 0),
    riserMm: first.riserMm,
    treadMm: first.treadMm,
    widthMm: stair.widthMm,
    flights: flights.map((f) => ({
      start: f.start,
      end: f.end,
      z0: f.z0,
      z1: f.z1,
      riseMm: f.z1 - f.z0,
      runMm: f.runMm,
    })),
    z0,
    z1: climbs && z0 !== null ? z0 + climbs.heightMm : null,
    arrivalPoint: walkPath.at(-1) ?? stair.end,
  };
}
