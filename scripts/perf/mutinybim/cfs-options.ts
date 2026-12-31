/**
 * How long comparing steel framing takes, on one wall, one floor and one gable
 * roof. A measurement to plan from, not a gate row: nothing here has a budget.
 *
 *   node --expose-gc --import tsx scripts/perf/mutinybim/cfs-options.ts --kind=wall [--exhaustive] [--samples=5]
 *
 * Run one kind per process, alone on the machine. "first" is the first
 * comparison in the process, after the framing has been read once. "again" is
 * the same one, "unrelated" follows an edit to something else and "edited" a
 * change to the framing's own load. "read" and "readAfter" are the framing's
 * own read after such a change, before any comparison and after all of them.
 * Prints one `@@perf-result` JSON line.
 */
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import type { SteelRoofSpec } from "@permitzip/bim-script";
import { cfsDeckOf, cfsWallOf, compareCfsFraming, type CfsSearchInput } from "@permitzip/bim-pack-structural";
import { ROOF_DESIGN, roof } from "../../../packages/bim-pack-structural/__tests__/fixtures/steel-deck";
import { CARRIES, SETTLED, steelFloor, steelWall } from "../../../packages/bim-pack-structural/__tests__/fixtures/steel-choices";
import { emit, memoryMB, round } from "./lib";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const kind = (["floor", "roof"] as const).find((k) => k === arg("kind", "wall")) ?? "wall";
const samples = Number(arg("samples", "5"));
const most = args.includes("--exhaustive") ? { most: { checked: 300 }, closePercent: 50 } : {};
const spacingsMm = [304.8, 406.4, 609.6];
const SEARCH: Record<typeof kind, CfsSearchInput> = {
  wall: { studs: { from: "generic" }, spacingsMm, carries: CARRIES, ...most },
  floor: { joists: { from: "generic" }, spacingsMm, carries: CARRIES, ...most },
  roof: { rafters: { from: "generic" }, spacingsMm, ridge: { sizes: ["1200S250-97", "1200S250-68", "1000S250-97"] }, carries: CARRIES, ...most },
};
const make = { wall: () => steelWall(), floor: () => steelFloor(), roof: () => roof({ spec: { design: { ...ROOF_DESIGN, ...SETTLED } as SteelRoofSpec["design"] } }) };
const middle = (v: readonly number[]): number => round([...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0, 1);
const isSet = (el: BimElement): boolean => el.kind === "component" && el.values?.["struct.cfs_search"] === undefined && Object.keys(el.values ?? {}).some((k) => k.startsWith("struct.cfs_"));

const main = async (): Promise<void> => {
  const model = await make[kind]();
  const set = Object.values(model.elements).find(isSet);
  if (set?.kind !== "component") throw new Error("no framing");
  const read = (m: ModelState) => withModelStatePacks(m, () => (kind === "wall" ? cfsWallOf(m.elements, m.elements[set.id]!, "imperial") : cfsDeckOf(m.elements, m.elements[set.id]!, "imperial")));
  const compared = (m: ModelState) => withModelStatePacks(m, () => compareCfsFraming(m.elements, m.elements[set.id]!, SEARCH[kind], "imperial"));
  // The set's own load, a little more each time.
  const edited = (i: number): ModelState => {
    let n = 0;
    const own = (v: unknown): unknown => (typeof v === "string" ? v.replace(/("(?:patternPsf|transversePsf)":)([\d.]+)/g, (_m, name: string, was: string) => { n += 1; return `${name}${(Number(was) + i * 0.013).toFixed(3)}`; }) : v);
    const el = { ...set, values: Object.fromEntries(Object.entries(set.values ?? {}).map(([k, v]) => [k, own(v)])) } as BimElement;
    if (!n) throw new Error("no load to edit");
    return { ...model, elements: { ...model.elements, [set.id]: el } };
  };
  const time = <T>(f: () => T): [number, T] => { const t = performance.now(); const out = f(); return [performance.now() - t, out]; };
  const each = (from: number, f: (i: number) => unknown): number => middle(Array.from({ length: samples }, (_, i) => time(() => f(from + i))[0]));
  const members = read(model)?.members.length ?? 0;
  const readBefore = each(1, (i) => read(edited(i)));
  const before = memoryMB();
  const [first, result] = time(() => compared(model));
  if ("refused" in result) throw new Error(result.refused);
  const after = memoryMB();
  const again = each(0, () => compared(model));
  const level = Object.values(model.elements).find((e) => e.kind === "level")!;
  const unrelated = each(0, (i) => compared({ ...model, elements: { ...model.elements, [level.id]: { ...level, name: `Level ${i}` } as BimElement } }));
  const own = each(100, (i) => compared(edited(i)));
  const readAfter = each(200, (i) => read(edited(i)));
  emit({
    suite: "batch", network: "in-process", participants: 1,
    workload: { kind, members, samples, ...result.searched, outcome: result.outcome, memoryMB: { before, after, end: memoryMB() } },
    samples: Object.entries({ read: readBefore, first, again, unrelated, edited: own, readAfter }).map(([k, v]) => ({ metric: `struct.cfs.options.${kind}.${k}`, values: [round(v, 1)] })),
  });
};
void main();
