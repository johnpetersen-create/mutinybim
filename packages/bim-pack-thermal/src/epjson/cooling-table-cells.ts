// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { known } from "./known";

/**
 * Where each cell of a published cooling table comes from.
 *
 * A table is stored and simulated as a full grid of airflow × entering wet
 * bulb × entering dry bulb × outdoor temperature, and makers don't print one:
 *
 * - A wet bulb above the dry bulb can't happen, so the maker leaves it blank.
 *   It is filled only because the grid must be full.
 * - A reheat table can be printed at one dry bulb with the maker's own
 *   correction to others.
 * - A cell that can exist and is blank is refused, unless the author asks for
 *   it to be extrapolated. Then it is an estimate, and stays marked as one.
 */

export type CellOrigin = "published" | "makers_correction" | "impossible" | "extrapolated";

/** The four axes, each ascending. Cells run in row-major order, outdoor temperature fastest. */
export interface CoolingGrid {
  readonly airflowCfm: readonly number[];
  readonly ewbF: readonly number[];
  readonly edbF: readonly number[];
  readonly odbF: readonly number[];
}
export interface CoolingCell {
  readonly airflowCfm: number;
  readonly ewbF: number;
  readonly edbF: number;
  readonly odbF: number;
}
export interface CellCapacity {
  readonly totalBtuh: number;
  readonly sensibleBtuh: number;
  readonly compressorKw?: number;
}

const KEYS = ["airflowCfm", "ewbF", "edbF", "odbF"] as const;
type Position = readonly [number, number, number, number];

export const canExist = (c: Pick<CoolingCell, "ewbF" | "edbF">): boolean => c.ewbF <= c.edbF;
export const cellCount = (g: CoolingGrid): number => KEYS.reduce((n, k) => n * g[k].length, 1);
/** Cells that can exist, counted without visiting them: a sparse import can describe millions. */
export const possibleCount = (g: CoolingGrid): number =>
  g.airflowCfm.length * g.odbF.length * g.ewbF.reduce((n, ewbF) => n + g.edbF.filter((edbF) => canExist({ ewbF, edbF })).length, 0);

export function* cellsOf(g: CoolingGrid): Generator<CoolingCell> {
  for (const airflowCfm of g.airflowCfm) for (const ewbF of g.ewbF) for (const edbF of g.edbF) for (const odbF of g.odbF) yield { airflowCfm, ewbF, edbF, odbF };
}
export function cellWords(c: CoolingCell, metric = false): string {
  const air = metric ? `${convert(c.airflowCfm, "cfm", "L/s").toFixed(0)} L/s` : `${c.airflowCfm} cfm`;
  const [wb, db, outdoors] = [c.ewbF, c.edbF, c.odbF].map((f) => (metric ? `${convert(f, "degF", "degC").toFixed(1)} °C` : `${f} °F`));
  return `${air}, ${wb} wb, ${db} db, ${outdoors} outdoors`;
}

const indexOf = (g: CoolingGrid, p: Position): number => ((p[0] * g.ewbF.length + p[1]) * g.edbF.length + p[2]) * g.odbF.length + p[3];
function positionOf(g: CoolingGrid, index: number): Position {
  const o = g.odbF.length;
  const d = g.edbF.length;
  const w = g.ewbF.length;
  return [Math.floor(index / (o * d * w)), Math.floor(index / (o * d)) % w, Math.floor(index / o) % d, index % o];
}
const cellAt = (g: CoolingGrid, p: Position): CoolingCell => ({ airflowCfm: known(g.airflowCfm[p[0]], "an airflow"), ewbF: known(g.ewbF[p[1]], "a wet bulb"), edbF: known(g.edbF[p[2]], "a dry bulb"), odbF: known(g.odbF[p[3]], "an outdoor temperature") });

type Values = readonly (CellCapacity | undefined)[];

/** Two cells on one line of the grid and how far past the nearer one the wanted cell is, as a share of their spacing. Under 0 when it lies between them. */
interface Line {
  readonly from: CellCapacity;
  readonly to: CellCapacity;
  readonly t: number;
  readonly reach: number;
}

/** The two nearest filled cells along one axis: one on each side when there are, else the two nearest on one side. */
function lineAlong(g: CoolingGrid, values: Values, at: Position, axis: 0 | 1 | 2 | 3): Line | null {
  const ticks = g[KEYS[axis]];
  const swap = (i: number): Position => [axis === 0 ? i : at[0], axis === 1 ? i : at[1], axis === 2 ? i : at[2], axis === 3 ? i : at[3]];
  const filled = ticks.flatMap((x, i) => {
    const v = values[indexOf(g, swap(i))];
    return i !== at[axis] && v ? [{ x, v }] : [];
  });
  const x = known(ticks[at[axis]], "an axis value");
  const below = filled.filter((c) => c.x < x).reverse();
  const above = filled.filter((c) => c.x > x);
  const [a, b] = below[0] && above[0] ? [below[0], above[0]] : below.length > 1 ? [below[1], below[0]] : [above[0], above[1]];
  if (!a || !b) return null;
  const t = (x - a.x) / (b.x - a.x);
  return { from: a.v, to: b.v, t, reach: Math.max(t - 1, -t) };
}

/** A straight line through two cells. Sensible never passes total, and a coil that only cools keeps some. Null when total or power would reach zero. */
function onLine({ from, to, t }: Line, cools: boolean): CellCapacity | null {
  const mix = (a: number, b: number): number => a + (b - a) * t;
  const totalBtuh = mix(from.totalBtuh, to.totalBtuh);
  const sensible = Math.min(totalBtuh, mix(from.sensibleBtuh, to.sensibleBtuh));
  const compressorKw = from.compressorKw === undefined || to.compressorKw === undefined ? undefined : mix(from.compressorKw, to.compressorKw);
  if (!(totalBtuh > 0) || (compressorKw !== undefined && !(compressorKw > 0))) return null;
  return { totalBtuh, sensibleBtuh: cools ? Math.max(Math.min(1, totalBtuh), sensible) : sensible, ...(compressorKw !== undefined ? { compressorKw } : {}) };
}

/**
 * Every blank cell that can exist, worked out from published cells only, on
 * the axis where it reaches least past them. Or the first that can't be.
 */
export function extrapolateMissing(g: CoolingGrid, published: Values, cools: boolean): { readonly values: Values; readonly extrapolated: readonly number[] } | string {
  const values = [...published];
  const extrapolated: number[] = [];
  let index = -1;
  for (const cell of cellsOf(g)) {
    index += 1;
    if (published[index] || !canExist(cell)) continue;
    const at = positionOf(g, index);
    // Capacity is closest to straight in outdoor temperature, then wet bulb, so a tie goes to them.
    const lines = ([3, 1, 0, 2] as const).flatMap((axis) => lineAlong(g, published, at, axis) ?? []);
    const best = lines.reduce<Line | null>((a, b) => (a && a.reach <= b.reach ? a : b), null);
    const got = best && onLine(best, cools);
    if (!got) return `${cellWords(cell)} can't be extrapolated: ${best ? "the published cells next to it lead to no capacity" : "no two published cells are in line with it"}. Give its published value.`;
    values[index] = got;
    extrapolated.push(index);
  }
  return { values, extrapolated };
}

/**
 * Fills the cells whose wet bulb is above their dry bulb. They are never a
 * real condition, but conditions near saturation are interpolated between them
 * and real cells, so they carry on the straight line of the two dry bulbs above
 * them. With one dry bulb above, the line of the wet bulbs below; failing both,
 * that one value.
 */
export function fillImpossible(g: CoolingGrid, possible: Values, cools: boolean): readonly CellCapacity[] {
  let index = -1;
  return [...cellsOf(g)].map((cell) => {
    index += 1;
    const own = possible[index];
    if (own) return own;
    if (canExist(cell)) throw new Error(`${cellWords(cell)} is blank.`);
    const at = positionOf(g, index);
    for (const axis of [2, 1] as const) {
      const line = lineAlong(g, possible, at, axis);
      const got = line && onLine(line, cools);
      if (got) return got;
    }
    const above = g.edbF.findIndex((edbF) => edbF >= cell.ewbF);
    return known(possible[indexOf(g, [at[0], at[1], above, at[3]])], "the nearest dry bulb that can exist");
  });
}

/** Sensible heat of 1 cfm of standard air per °F, Btu/h: the constant makers print with this correction, stated at sea level. */
export const STANDARD_AIR_BTUH_PER_CFM_F = 1.08;

/** A maker's correction from the one dry bulb a table is printed at: how much of the air passes the coil untouched, at each airflow. */
export interface DryBulbCorrection {
  readonly tableDryBulbF: number;
  readonly bypassFactors: readonly { readonly airflowCfm: number; readonly factor: number }[];
}

/** Sensible at another dry bulb by the maker's correction, before it is held at total. */
export const correctedSensible = (sensibleBtuh: number, cell: Pick<CoolingCell, "airflowCfm" | "edbF">, tableDryBulbF: number, factor: number): number =>
  sensibleBtuh + STANDARD_AIR_BTUH_PER_CFM_F * cell.airflowCfm * (1 - factor) * (cell.edbF - tableDryBulbF);

/** Neighbouring airflows with the same published capacity in every row while other neighbours differ: usually one column printed or typed twice. */
export function repeatedAirflows(g: CoolingGrid, values: readonly CellCapacity[], origins: readonly CellOrigin[]): readonly (readonly [number, number])[] {
  const per = g.ewbF.length * g.edbF.length * g.odbF.length;
  const pairs = g.airflowCfm.slice(1).map((above, i) => {
    let compared = 0;
    let same = true;
    for (let k = 0; k < per && same; k += 1) {
      const [low, high] = [i * per + k, (i + 1) * per + k];
      if (origins[low] !== "published" || origins[high] !== "published") continue;
      compared += 1;
      same = values[low]?.totalBtuh === values[high]?.totalBtuh && values[low]?.sensibleBtuh === values[high]?.sensibleBtuh;
    }
    return { flows: [known(g.airflowCfm[i], "an airflow"), above] as const, compared, same };
  }).filter((p) => p.compared > 0);
  return pairs.some((p) => !p.same) ? pairs.filter((p) => p.same).map((p) => p.flows) : [];
}

/** What a table holds beyond published cells. A table that is all published has none of this. */
export interface CoolingTableCells {
  /** One per cell, in the table's own order. */
  readonly origins: readonly CellOrigin[];
  readonly correction?: DryBulbCorrection;
  /** Corrected cells whose sensible would have passed total and is held at it. */
  readonly heldAtTotal: number;
  readonly repeatedAirflows: readonly (readonly [number, number])[];
}

/** The kinds of cell a value between grid points is read from. */
export function originsAround(g: CoolingGrid, origins: readonly CellOrigin[], at: CoolingCell): ReadonlySet<CellOrigin> {
  const sides = KEYS.map((key) => {
    const ticks = g[key];
    const v = at[key];
    // The last digit of a converted temperature is not a step into the next cell.
    const on = ticks.findIndex((x) => Math.abs(x - v) <= 1e-6 * Math.max(1, Math.abs(x)));
    if (on >= 0) return [on];
    const above = ticks.findIndex((x) => x > v);
    return above < 0 ? [ticks.length - 1] : above === 0 ? [0] : [above - 1, above];
  }) as [number[], number[], number[], number[]];
  const out = new Set<CellOrigin>();
  for (const f of sides[0]) for (const w of sides[1]) for (const d of sides[2]) for (const o of sides[3]) out.add(known(origins[indexOf(g, [f, w, d, o])], "a cell's origin"));
  return out;
}

export const cellOf = (g: CoolingGrid, index: number): CoolingCell => cellAt(g, positionOf(g, index));
