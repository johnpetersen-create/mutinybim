/**
 * Cold-formed steel framing at a chosen member count: separate bays, each with
 * a framed wall and its door, a framed floor on two walls, or a gable roof on
 * two walls and a ridge, all designed. A measurement to plan from, not a gate
 * row: nothing here has a budget.
 *
 *   node --expose-gc --import tsx scripts/perf/mutinybim/cfs-framing.ts --kind=wall --members=1000 [--samples=5] [--varied] [--counts] [--direct] [--published]
 *
 * Bays are alike unless --varied, which gives each its own loads (and a wall its
 * own height), so nothing worked out for one bay's loads serves another.
 * Run one size per process, alone on the machine. --counts records how often
 * the engine's functions run, by V8's own call counts. It slows them, so take
 * no times from that run. Prints one `@@perf-result` JSON line.
 */
import { Session } from "node:inspector";
import { building, structural, units, type ScriptContext } from "@permitzip/bim-script";
import type { BimElement, ModelState, UnitSystem } from "@permitzip/bim-kernel";
import { cfsDeckOf, cfsSectionProperties, cfsWallOf, isCfsDeck, isCfsWall } from "@permitzip/bim-pack-structural";
import { CFS_DECK_BODIES, CFS_DECK_PLAN_GRAPHICS, cfsDeckSheet } from "../../../packages/bim-pack-structural/src/cfs/cfs-deck-views";
import { CFS_WALL_BODY, CFS_WALL_PLAN_GRAPHICS, cfsWallSheet } from "../../../packages/bim-pack-structural/src/cfs/cfs-wall-views";
import { DESIGN, edit, empty, floor, roof, ROOF_DESIGN, withCodes } from "../../../packages/bim-pack-structural/__tests__/fixtures/steel-deck";
import { emit, memoryMB, round } from "./lib";

type Elements = Record<string, BimElement>;
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const kind = (["floor", "roof"] as const).find((k) => k === arg("kind", "wall")) ?? "wall";
const target = Number(arg("members", "1000"));
const samples = Number(arg("samples", "5"));
const counting = args.includes("--counts");
const varied = args.includes("--varied");
/** The Direct Strength Method in place of the Effective Width Method. */
const method = args.includes("--direct") ? { directStrength: {} } : {};
/** A selected product for the stud or joist, with printed properties to compare with its sizes. The figures are this program's own, so they agree. */
const published = (designation: string, areaIn2: number, ixIn4: number, cwIn6: number) => (args.includes("--published") ? { products: [{ designation, maker: "Synthetic", fyKsi: 50, fuKsi: 65, source: "Synthetic", status: "unverified" as const, selected: true, published: { areaIn2, ixIn4, cwIn6, edition: "S100-16" as const, source: "Synthetic" } }] } : {});
const { ft, in: inch } = units;

const wallBay = async (): Promise<ModelState> => withCodes(await edit(empty(), (ctx: ScriptContext) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const wall = building.wall(ctx, { id: "W", level: "L1", from: { x: ft(0), y: ft(0) }, to: { x: ft(24), y: ft(0) }, thickness: inch(6.125), height: ft(9) });
  building.wallOpening(ctx, { id: "O", wall, along: ft(8), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
  structural.steelWall(ctx, {
    wallId: wall, id: "SW", ...published("600S162-54", 0.556, 2.86, 1.34), layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1 },
    design: { ...method, method: "ASD", combination: "synthetic", loadSource: "Synthetic loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic steel", studAxialLb: 500, transversePsf: 15, servicePsf: 10, spanOver: 240, headerPlf: { "*": 300 } },
  } as Parameters<typeof structural.steelWall>[1]);
}));

const isSet = (el: BimElement): boolean => (kind === "wall" ? isCfsWall(el) : isCfsDeck(el));
const read = (els: Elements, el: BimElement, units?: UnitSystem) => (kind === "wall" ? cfsWallOf(els, el, units) : cfsDeckOf(els, el, units));
const designOf = (r: ReturnType<typeof read>): unknown => (r && "design" in r ? r.design : r && "rows" in r ? r.rows : null);
const shift = (v: unknown, from: ReadonlySet<string>, tag: string, dx: number, dy: number): unknown => {
  if (typeof v === "string") { let s = v; for (const id of from) s = s === id ? `${id}${tag}` : s.replaceAll(`"${id}"`, `"${id}${tag}"`); return s; }
  if (Array.isArray(v)) return v.map((x) => shift(x, from, tag, dx, dy));
  if (v && typeof v === "object") {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, from, tag, dx, dy)]));
    return typeof o.x === "number" && typeof o.y === "number" ? { ...o, x: o.x + dx, y: o.y + dy } : o;
  }
  return v;
};

/** The bay's own live or wind load, a little more on each, and a wall's own height. */
const vary = (el: BimElement, i: number): BimElement => {
  if (kind === "wall" && el.kind === "wall") return { ...el, height: el.height + (i % 97) * 3 };
  if (!isSet(el) || el.kind !== "component") return el;
  const own = (v: unknown): unknown => (typeof v === "string" ? v.replace(/("(?:patternPsf|transversePsf|studAxialLb)":)(\d+)/g, (_m, name: string, n: string) => `${name}${(Number(n) + i * 0.013).toFixed(3)}`) : v);
  return { ...el, values: Object.fromEntries(Object.entries(el.values ?? {}).map(([k, v]) => [k, own(v)])) } as BimElement;
};

const deckBay = async (): Promise<ModelState> => (kind === "roof"
  ? roof({ spec: { design: { ...ROOF_DESIGN, ...method }, ...published("800S162-54", 0.67, 5.86, 2.5) } })
  : floor({ spec: { design: { ...DESIGN, ...method }, ...published("1000S162-54", 0.783, 9.95, 4.2) } }));

const main = async (): Promise<void> => {
  const bay = (kind === "wall" ? await wallBay() : await deckBay()).elements as Elements;
  const own = new Set(Object.values(bay).filter((e) => e.kind !== "level" && !String(e.id).startsWith("det-")).map((e) => e.id));
  const bayRead = read(bay, Object.values(bay).find(isSet) as BimElement);
  const perBay = bayRead?.members.length ?? 0;
  if (!perBay || !(designOf(bayRead) as unknown[] | null)?.length) throw new Error("the bay has no framing or no design");
  const bays = Math.ceil(target / perBay);
  const built: Elements = { ...bay };
  for (let i = 1; i < bays; i++) for (const id of own) { const el = shift(bay[id], own, `#${i}`, (i % 25) * 20_000, Math.floor(i / 25) * 20_000) as BimElement; built[el.id] = varied ? vary(el, i) : el; }
  const text = JSON.stringify(built);

  const timed = <T>(f: () => T): [number, T] => { const t = performance.now(); const out = f(); return [performance.now() - t, out]; };
  const values: Record<string, number[]> = {};
  const add = (k: string, v: number): void => { (values[k] ??= []).push(v); };
  const session = counting ? new Session() : null;
  const post = (method: string, params?: object): unknown => { let got: unknown; session?.post(method, params, (e, r) => { if (e) throw e; got = r; }); return got; };
  const calls: Record<string, Record<string, number>> = {};
  // What a kept answer saves is counted where it is worked out: grossOf, bendingAt, distortionalAt, inertiaAt, beamOf, reactionsOf.
  const NAMES = new Set(["grossOf", "bendingAt", "distortionalAt", "inertiaAt", "beamOf", "reactionsOf", "cfsGross", "distortionalStress", "globalColumnStress", "effectiveArea", "effectiveBending", "axialCompression", "strongAxisBending", "directBending", "directCompression", "checkCfsMember", "checkCfsBeam", "solveBeams", "designCfsWall", "designCfsDeck", "frameCfsWall", "layFloor", "layRoof"]);
  const counted = <T>(step: string, f: () => T): [number, T] => {
    if (!session) return timed(f);
    post("Profiler.takePreciseCoverage");
    const out = timed(f);
    const { result } = post("Profiler.takePreciseCoverage") as { result: { url: string; functions: { functionName: string; ranges: { count: number; startOffset: number; endOffset: number }[] }[] }[] };
    const mine: Record<string, number> = {};
    // The compiler names each export's getter after its function too: those are a few characters long, so left out.
    for (const s of result) if (s.url.includes("/cfs/")) for (const fn of s.functions) if (NAMES.has(fn.functionName) && (fn.ranges[0]?.endOffset ?? 0) - (fn.ranges[0]?.startOffset ?? 0) > 60) mine[fn.functionName] = (mine[fn.functionName] ?? 0) + (fn.ranges[0]?.count ?? 0);
    calls[step] = mine;
    return out;
  };
  if (session) { session.connect(); post("Profiler.enable"); post("Profiler.startPreciseCoverage", { callCount: true, detailed: false }); }

  const all = (els: Elements, units?: UnitSystem) => Object.values(els).filter(isSet).map((el) => read(els, el, units));
  const changed = (a: readonly unknown[], b: readonly unknown[]): number => a.filter((x, i) => x !== b[i]).length;
  const facts = { bays, members: 0, elements: 0, readsAfterUnrelated: 0, designsAfterUnrelated: 0, designsAfterRelated: 0 };
  let after = 0;
  // The code is warmed on one bay first, so the first size measured doesn't pay for compiling.
  for (let i = 0; i < 20; i++) { const copy = JSON.parse(JSON.stringify(bay)) as Elements; all(copy); }
  // One shape's properties, a hundred times: a Z with sloped lips.
  if (!counting) for (let n = 0; n < samples + 5; n++) { const [ms] = timed(() => { for (let i = 0; i < 100; i++) cfsSectionProperties({ kind: "z", webIn: 8 + i / 100, flangeIn: 2.5, lipIn: 0.9, lipAngleDeg: 50, thicknessIn: 0.0713, radiusIn: 0.107, source: "Synthetic" }); }); if (n >= 5) add("hundred_sections", ms); }
  for (let n = 0; n < samples; n++) {
    const [load, els] = timed(() => JSON.parse(text) as Elements);
    add("load", load);
    const [first, reads] = counted("first", () => all(els));
    add("first", first);
    facts.members = reads.reduce((s, r) => s + (r?.members.length ?? 0), 0);
    facts.elements = Object.keys(els).length;
    add("repeat", counted("repeat", () => all(els))[0]);
    // The sheets and checks read in the model's units, and the drawing reads in none: each in turn, twice.
    add("units_mix", counted("units_mix", () => { for (const units of ["metric", undefined, "metric", undefined] as const) all(els, units); })[0]);
    all(els);
    // A new, far wall: every elements object is new, and no framing depends on it.
    const anyWall = Object.values(els).find((e) => e.kind === "wall") as BimElement;
    const elsewhere = shift({ ...anyWall, id: "elsewhere" }, new Set(), "", -1e6, -1e6) as BimElement;
    const more: Elements = { ...els, elsewhere };
    const [unrelated, reread] = counted("unrelated", () => all(more));
    add("unrelated", unrelated);
    facts.readsAfterUnrelated = changed(reads, reread);
    facts.designsAfterUnrelated = changed(reads.map(designOf), reread.map(designOf));
    // One bay's wall is 6 in taller (a wall set), or one of a floor's walls moves in.
    const id = Object.values(more).find((e) => e.kind === "wall" && String(e.id).endsWith("#1"))?.id ?? anyWall.id;
    const was = more[id] as BimElement & { height?: number };
    const edited: Elements = { ...more, [id]: (kind === "wall" ? { ...was, height: (was.height ?? 0) + 152.4 } : shift(was, new Set(), "", 25.4, 0)) as BimElement };
    const [related, again] = counted("related", () => all(edited));
    add("related", related);
    facts.designsAfterRelated = changed(reread.map(designOf), again.map(designOf));
    // And put back, as an undo does.
    add("undo", counted("undo", () => all(more))[0]);
    all(edited);
    const model = { ...empty(), elements: edited } as ModelState;
    const sets = Object.values(edited).filter(isSet);
    const bodies = kind === "wall" ? [CFS_WALL_BODY] : CFS_DECK_BODIES;
    const plans = kind === "wall" ? [CFS_WALL_PLAN_GRAPHICS] : CFS_DECK_PLAN_GRAPHICS;
    const ctx = { elements: edited, floorMm: 0, detail: "fine" } as never;
    add("solids", timed(() => sets.map((el) => bodies.find((b) => b.classId === (el as { classId?: string }).classId)?.solids(el, ctx) ?? []))[0]);
    add("plan", timed(() => sets.map((el) => plans.find((b) => b.classId === (el as { classId?: string }).classId)?.planGraphics(el, ctx) ?? []))[0]);
    add("schedules", timed(() => sets.map((el) => (kind === "wall" ? cfsWallSheet : cfsDeckSheet)(model, { subjectId: el.id } as never)))[0]);
    global.gc?.();
    after = memoryMB().heap;
  }
  // The engine's own count of what it kept, where it keeps one.
  const kept: unknown = (() => { try { return (require("../../../packages/bim-pack-structural/src/cfs/cfs-kept") as { cfsKeptCounts(): unknown }).cfsKeptCounts(); } catch { return null; } })();
  emit({
    suite: "batch", network: "in-process", participants: 1,
    workload: { kind, target, varied, ...facts, samples, bytes: text.length, heapAfterMB: round(after), peakRssMB: round(process.resourceUsage().maxRSS / 1024), ...(kept ? { kept } : {}), ...(counting ? { calls } : {}) } as never,
    samples: counting ? [] : Object.entries(values).map(([k, v]) => ({ metric: `struct.cfs.${kind}.${k}`, values: v.map((x) => round(x)) })),
  });
};
void main();
