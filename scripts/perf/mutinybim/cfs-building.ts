/**
 * How long choosing a building's steel framing together takes. A measurement
 * to plan from, not a gate row: nothing here has a budget.
 *
 *   node --expose-gc --import tsx scripts/perf/mutinybim/cfs-building.ts --stories=2 [--openings=1] [--studs=3] [--samples=3]
 *
 * One case per process, alone on the machine. Two bearing walls, a joist floor
 * for each story over the first and a tied gable, 16 ft by 24 ft. Each story
 * has its own floor load. "first" is the first comparison in the process, after
 * the framing and the path have been read once. "again" is the same one,
 * "unrelated" follows an edit to a grid line, "local" a change to one lower
 * wall's own wind and "above" a change to the snow on the roof. "read" is the
 * path and every set, after the snow changes. Prints one `@@perf-result` line.
 */
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, structural, type SteelBuildingSearch, type SteelFloorSpec, type SteelRoofSpec } from "@permitzip/bim-script";
import { cfsDeckOf, cfsWallOf, compareCfsBuilding, gravityTransferOf } from "@permitzip/bim-pack-structural";
import { FLOOR_LOADS, onPath, ROOF_LOADS } from "../../../packages/bim-pack-structural/__tests__/fixtures/steel-building";
import { CARRIES, S, SETTLED } from "../../../packages/bim-pack-structural/__tests__/fixtures/steel-choices";
import { DESIGN, EAVE_WALL, edit, empty, ft, IN, inch, PLUMB, ROOF_DESIGN, withCodes } from "../../../packages/bim-pack-structural/__tests__/fixtures/steel-deck";
import { emit, memoryMB, round } from "./lib";

const arg = (name: string, fallback: number): number => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const [stories, openings, sizes, samples] = [arg("stories", 2), arg("openings", 1), arg("studs", 3), arg("samples", 3)];
const [WIDE, LONG] = [192, 288];
const TALL = 120;
const ids = Array.from({ length: stories }, (_, i) => i + 1);

const build = async (): Promise<ModelState> => withCodes(await edit(empty(), (ctx) => {
  for (const n of ids) building.level(ctx, { id: `L${n}`, name: `Level ${n}`, elevation: inch(TALL * (n - 1)) });
  const ring = (x0: number, x1: number) => [[x0, 0], [x1, 0], [x1, LONG], [x0, LONG]].map(([x, y]) => ({ x: inch(x ?? 0), y: inch(y ?? 0) }));
  for (const n of ids) for (const [w, x] of [["w", 2.75], ["e", WIDE - 2.75]] as const) {
    building.wall(ctx, { id: `${w}${n}`, level: `L${n}`, from: { x: inch(x), y: inch(0) }, to: { x: inch(x), y: inch(LONG) }, thickness: inch(5.5), height: inch(n === stories ? EAVE_WALL : TALL - 10.75) });
    if (w === "w") for (let k = 0; k < openings; k++) building.wallOpening(ctx, { wall: `w${n}-1`, along: inch((LONG * (k + 0.5)) / openings), sill: inch(36), width: inch(30), height: inch(40), mark: `W${n}${k}` });
  }
  for (const n of ids.slice(1)) {
    building.floor(ctx, { id: `FL${n}`, level: `L${n}`, points: ring(0, WIDE), thickness: inch(0.75) });
    structural.steelFloor(ctx, { floor: `FL${n}`, id: `SF${n}`, design: { ...DESIGN, ...SETTLED } as SteelFloorSpec["design"], layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: [`w${n - 1}-1`, `e${n - 1}-1`], headerPlies: 2, trimmerPlies: 2 } });
  }
  building.roof(ctx, { id: "RF", level: `L${stories}`, points: ring(-12, WIDE + 12), form: "gable", slopeDirectionDeg: 0, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(EAVE_WALL + PLUMB - 6) } as Parameters<typeof building.roof>[1]);
  structural.steelRoof(ctx, { roof: "RF", id: "SR", design: ROOF_DESIGN as SteelRoofSpec["design"], layout: { rafter: "800S162-54", spacingMm: 16 * IN, supports: [`w${stories}-1`, `e${stories}-1`], headerPlies: 2, trimmerPlies: 2, ridge: { size: "800S162-54", plies: 1, postsMm: [] }, ties: { size: "600S162-54" } } as SteelRoofSpec["layout"] });
  for (const [n, x] of [["f1", 2.75], ["f2", WIDE - 2.75]] as const) building.footing(ctx, { level: "L1", at: { x: inch(x), y: inch(LONG / 2) }, width: ft(2), depth: inch(LONG + 24), thickness: inch(10), classId: "struct.footing_pad", mark: n });
  for (const n of ids) for (const w of ["w", "e"]) structural.steelWall(ctx, onPath(`${w}${n}-1`, `S${w}${n}`, { stud: "600S250-97", track: "600T125-97", header: "1000S250-97" }));
  structural.gravityTransfer(ctx, { id: "GT", framing: [...ids.slice(1).map((n) => `SF${n}`), "SR"], floorLoads: { ...FLOOR_LOADS, live: { psf: 40, source: S } }, roofLoads: ROOF_LOADS });
}));

const STUDS = ["600S162-43", "600S162-54", "600S162-68", "600S250-54", "600S250-68", "600S250-97"].slice(-Math.max(2, sizes));
const studs = { studs: STUDS, carries: CARRIES };
const walls = ids.flatMap((n) => [`Sw${n}`, `Se${n}`]);
const SEARCH: SteelBuildingSearch = {
  sets: {
    ...Object.fromEntries(ids.slice(1).map((n) => [`SF${n}`, { joists: ["1000S162-54", "1000S162-68", "1000S200-68"], spacingsMm: [16 * IN, 24 * IN], carries: CARRIES }])),
    ...Object.fromEntries(walls.map((w) => [w, w.startsWith("Sw") && openings ? { ...studs, headers: ["800S162-68", "800S200-97", "1000S250-97"] } : studs])),
  },
  groups: [{ name: "every wall", sets: walls }],
};
const middle = (v: readonly number[]): number => round([...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0, 1);

const main = async (): Promise<void> => {
  const model = await build();
  const path = (m: ModelState): BimElement => { const p = m.elements.GT; if (!p) throw new Error("no path"); return p; };
  const read = (m: ModelState) => withModelStatePacks(m, () => {
    const r = gravityTransferOf(m.elements, path(m), "imperial");
    const pieces = [...Object.keys(SEARCH.sets), "SR"].reduce((n, id) => { const el = m.elements[id]; return el ? n + ((id.startsWith("S") && cfsWallOf(m.elements, el, "imperial")) || cfsDeckOf(m.elements, el, "imperial"))!.members.length : n; }, 0);
    if (!r || r.result.missing.length) throw new Error(`the path is not whole: ${JSON.stringify(r?.result.missing.slice(0, 2))}`);
    return pieces;
  });
  const compared = (m: ModelState) => withModelStatePacks(m, () => { const r = compareCfsBuilding(m.elements, path(m), SEARCH, "imperial"); if ("refused" in r) throw new Error(r.refused); return r; });
  // One stored number of one element, a little more each time.
  const edited = (id: string, name: string, i: number): ModelState => {
    const el = model.elements[id];
    let n = 0;
    const more = (v: unknown): unknown => (typeof v === "string" ? v.replace(new RegExp(`(${name}[^0-9]*)([\\d.]+)`), (_m, a: string, was: string) => { n += 1; return `${a}${(Number(was) + i * 0.013).toFixed(3)}`; }) : v);
    if (el?.kind !== "component") throw new Error(`no ${id}`);
    const values = Object.fromEntries(Object.entries(el.values ?? {}).map(([k, v]) => [k, more(v)]));
    if (!n) throw new Error(`no ${name} in ${id}: ${JSON.stringify(el.values).slice(0, 600)}`);
    return { ...model, elements: { ...model.elements, [id]: { ...el, values } as BimElement } };
  };
  const time = <T>(f: () => T): [number, T] => { const t = performance.now(); const out = f(); return [performance.now() - t, out]; };
  const each = (f: (i: number) => unknown): number => middle(Array.from({ length: samples }, (_, i) => time(() => f(i + 1))[0]));
  const pieces = read(model);
  const before = memoryMB();
  const [first, r] = time(() => compared(model));
  const peakRss = round(process.memoryUsage().rss / 1e6, 1);
  const after = memoryMB();
  const again = each(() => compared(model));
  const withGrid = (i: number): ModelState => ({ ...model, elements: { ...model.elements, GRID: { id: "GRID", kind: "grid", label: `G${i}` } as unknown as BimElement } });
  const unrelated = each((i) => compared(withGrid(i)));
  const local = each((i) => compared(edited("Se1", '"transversePsf":', i)));
  const above = each((i) => compared(edited("GT", '"?snow"?', i)));
  const readAfter = each((i) => read(edited("GT", '"?snow"?', i + 100)));
  const { said: _said, ...searched } = r.searched;
  emit({
    suite: "batch", network: "in-process", participants: 1,
    workload: { stories, openings, studs: STUDS.length, pieces, samples, ...searched, outcome: r.outcome, weightLb: round(r.configurations[0]?.weightLb ?? 0, 0), memoryMB: { before, after, end: memoryMB(), rssAfterFirst: peakRss } },
    samples: Object.entries({ first, again, unrelated, local, above, read: readAfter }).map(([k, v]) => ({ metric: `struct.cfs.building.${k}`, values: [round(v, 1)] })),
  });
};
void main();
