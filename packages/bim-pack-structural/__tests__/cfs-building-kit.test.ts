/**
 * @jest-environment node
 *
 * Steel framing chosen together, through what a person uses: the script calls, the schedule, the model check and
 * the copy a guest gets.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { checks, structural, type SteelBuildingSearch, type SteelBuildingComparison } from "@permitzip/bim-script";
import { cfsDeckOf, cfsKeptBuilding, cfsWallOf, compareCfsBuilding } from "../src";
import { CFS_BUILDING_SHEET } from "../src/cfs/cfs-building-sheet";
import { onPath, twoStories } from "./fixtures/steel-building";
import { CARRIES, wallSpec } from "./fixtures/steel-choices";
import { apply, failure, run } from "./fixtures/steel-deck";

type M = ModelState;
const studs = (...x: string[]) => ({ studs: x, carries: CARRIES });
const SEARCH: SteelBuildingSearch = { sets: { S1: { ...studs("600S162-43", "600S162-54"), headers: ["800S162-54", "800S162-68"] }, S3: studs("600S162-33", "600S162-43") } };
const values = (m: M, id: string) => { const el = m.elements[id]; return (el?.kind === "component" ? el.values : undefined) ?? {}; };
const ask = async <T>(m: M, f: (ctx: Parameters<Parameters<typeof run>[1]>[0]) => T): Promise<T> => { const got: T[] = []; await run(m, (ctx) => { got.push(f(ctx)); ctx.report("asked", true); }); if (!got.length) throw new Error("nothing came back"); return got[0]!; };
const compare = (m: M, q?: SteelBuildingSearch): Promise<SteelBuildingComparison> => ask(m, (ctx) => structural.optimizeSteelBuilding(ctx, "GT", q));

let m: M;
beforeAll(async () => { m = await twoStories({ rafterIn: 16 }); }, 60_000);

describe("through the script kit", () => {
  it("compares and previews without an edit, then puts every set on in one run", async () => {
    const sets = await ask(m, (ctx) => structural.steelSetsOnPath(ctx, "GT"));
    expect(sets.find((s) => s.set === "S1")?.over).toEqual(["S3", "SF"]);
    const looked = await run(m, (ctx) => { const r = structural.optimizeSteelBuilding(ctx, "GT", SEARCH); structural.previewSteelBuilding(ctx, "GT", r.recommended!, SEARCH); ctx.report("looked", true); });
    expect(looked.output.kind === "edits" ? looked.output.batches : []).toEqual([]);
    const r = await compare(m, SEARCH);
    const put = await run(m, (ctx) => { structural.applySteelBuilding(ctx, "GT", { id: r.recommended!, basis: r.basis, search: SEARCH, keep: true }); });
    // One run is one revision, so one undo takes all of it back.
    expect(put.output.kind).toBe("edits");
    for (const id of ["S1", "S3"]) expect(values(put.model, id)).not.toEqual(values(m, id));
    for (const id of ["S2", "S4", "SF", "SR"]) expect(values(put.model, id)).toEqual(values(m, id));
    expect(cfsKeptBuilding(put.model.elements.GT!).kept).toMatchObject({ search: SEARCH, first: { S1: { first: { stud: "600S162-54" } }, S3: { first: { stud: "600S162-54" } } } });
    // The kept search is read without being given, and finds nothing lighter now.
    const again = await compare(put.model);
    expect(again.outcome).toBe("keep");
    expect(again.current.weightLb).toBeCloseTo(r.configurations.find((c) => c.id === r.recommended)!.weightLb!, 6);
  }, 60_000);
  it("refuses a path that isn't one, a search that isn't kept and a comparison that is out of date", async () => {
    expect(await failure(m, (ctx) => { structural.optimizeSteelBuilding(ctx, "S1"); })).toMatch(/no gravity transfer set S1. There is GT/);
    expect(await failure(m, (ctx) => { structural.optimizeSteelBuilding(ctx, "GT"); })).toMatch(/keeps no search/);
    const r = await compare(m, SEARCH);
    const other = await twoStories({ rafterIn: 24 });
    expect(await failure(other, (ctx) => { structural.applySteelBuilding(ctx, "GT", { id: r.recommended!, basis: r.basis, search: SEARCH }); })).not.toBe("");
  }, 60_000);
  it("won't write over another search a wall keeps for its own schedule", async () => {
    const mine = (await run(m, (ctx) => { structural.keepSteelFramingSearch(ctx, "S3", { studs: ["600S162-54"] }); })).model;
    const r = await compare(mine, SEARCH);
    expect(await failure(mine, (ctx) => { structural.applySteelBuilding(ctx, "GT", { id: r.recommended!, basis: r.basis, search: SEARCH }); })).toMatch(/S3 keeps another search/);
  }, 60_000);
});

describe("sizes that have to agree", () => {
  it("says what one stud for every wall adds, where the lower walls need more than the upper", async () => {
    const heavy = await twoStories({ rafterIn: 16, design: { transversePsf: 34 } });
    const each = studs("600S162-33", "600S162-43", "600S162-54", "600S162-68");
    const sets = { S1: { ...each, headers: ["800S162-68"] }, S2: each, S3: each, S4: each };
    const free = await compare(heavy, { sets });
    const one = await compare(heavy, { sets, groups: [{ name: "every wall", sets: ["S1", "S2", "S3", "S4"] }] });
    const lightest = (r: SteelBuildingComparison) => (r.outcome === "keep" ? r.current : r.configurations.find((c) => c.id === r.recommended)!).weightLb!;
    expect(one.groupsAddLb).toBeGreaterThan(0);
    expect(one.groupsAddLb).toBeCloseTo(lightest(one) - lightest(free), 6);
    // The weight is the steel's own: nothing is added to it for being different.
    expect(one.configurations.map((c) => c.weightLb)).toContainEqual(expect.closeTo(lightest(free), 6));
  }, 60_000);
});

describe("LRFD", () => {
  it("is chosen by its own combinations, and the model agrees", async () => {
    const lrfd = await twoStories({ rafterIn: 16, design: { method: "LRFD" } });
    const [a, l] = [await compare(m, SEARCH), await compare(lrfd, SEARCH)];
    const id = l.recommended ?? "current";
    const after = id === "current" ? lrfd : (await run(lrfd, (ctx) => { structural.applySteelBuilding(ctx, "GT", { id, basis: l.basis, search: SEARCH }); })).model;
    for (const set of ["S1", "S3"]) {
      const w = cfsWallOf(after.elements, after.elements[set]!, "imperial")!;
      expect(w.design.every((r) => r.status === "ok")).toBe(true);
      expect(w.demand && "refused" in w.demand ? w.demand : null).toBeNull();
    }
    expect(l.current.sets.map((s) => s.governs?.ratio)).not.toEqual(a.current.sets.map((s) => s.governs?.ratio));
  }, 60_000);
});

describe("walls framed in something else", () => {
  it("lists what lands on them, claims nothing about them, and still works the steel out", async () => {
    const wood = apply(m, [{ type: "delete_elements", ids: ["S1", "S2"], policy: "disconnect" }]);
    const r = await compare(wood, { sets: { S3: studs("600S162-33", "600S162-43"), S4: studs("600S162-33", "600S162-43") } });
    expect(r.order).not.toContain("S1");
    const at = Object.fromEntries(r.reactions.filter((x) => x.kind === "wall").map((x) => [x.id, x]));
    expect(Object.keys(at).sort()).toEqual(["e1-1", "w1-1"]);
    // Half of 16 ft x 12 ft of floor and of 18 ft x 12 ft of roof lands on each.
    for (const w of Object.values(at)) {
      expect(w.afterLb.L).toBeCloseTo(8 * 12 * 40, 0);
      expect(w.afterLb.S).toBeCloseTo(9 * 12 * 25, 0);
      expect(w.outstanding).toMatch(/own framing's checks have to take this load/);
    }
    expect(r.outcome).toBe("change");
  }, 60_000);
});

describe("the schedule", () => {
  const build = (x: M, subjectId = "GT") => withModelStatePacks(x, () => CFS_BUILDING_SHEET.build(x, { subjectId, options: {} } as Parameters<typeof CFS_BUILDING_SHEET.build>[1]));
  it("compares the kept choices again, against what was drawn first", async () => {
    const r = await compare(m, SEARCH);
    const on = (await run(m, (ctx) => { structural.applySteelBuilding(ctx, "GT", { id: r.recommended!, basis: r.basis, search: SEARCH, keep: true }); })).model;
    const spec = build(on);
    if ("refused" in spec) throw new Error(spec.refused);
    const rows = spec.sections?.find((s) => s.title === "Compared")?.rows ?? [];
    const whole = (lb: number | null) => `${Math.round(lb!).toLocaleString("en-US")} lb`;
    expect(rows[0]).toEqual(["As first drawn", whole(r.current.weightLb), "-", "-", "-"]);
    expect(rows[1]?.slice(0, 2)).toEqual(["IN THE MODEL", whole(r.configurations.find((c) => c.id === r.recommended)!.weightLb)]);
    expect(spec.sections?.map((s) => s.title)).toEqual(expect.arrayContaining(["Each set, as it is in the model", "What reaches what isn't this steel, lb by load case", "What was looked at"]));
    expect(JSON.stringify(spec.citations)).toMatch(/Lateral loads/);
  }, 60_000);
  it("says why there is nothing to show", () => {
    expect(build(m)).toMatchObject({ refused: expect.stringMatching(/keeps no steel framing to compare/) });
    expect(build(m, "S1")).toMatchObject({ refused: expect.stringMatching(/Pick a gravity transfer set/) });
  });
});

describe("struct.cfs_wall_path_loads", () => {
  const found = (x: M) => ask(x, (ctx) => checks.clashes(ctx, { onlyRules: ["struct.cfs_wall_path_loads"] }));
  const byHand = async (wall: string, id: string, studAxialLb: number, plf: number): Promise<M> =>
    (await run(apply(m, [{ type: "delete_elements", ids: [id], policy: "disconnect" }]), (ctx) => { structural.steelWall(ctx, wallSpec(wall, {}, { studAxialLb, headerPlf: { "*": plf }, headerServicePlf: { "*": plf } }, { id })); })).model;
  it("finds the wall whose loads were typed before the floor over it was, and not the ones that follow the path", async () => {
    const f = await found(await byHand("w1-1", "S1", 300, 100));
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
    expect([...f[0]!.elementIds]).toEqual(expect.arrayContaining(["S1", "w1-1", "GT", expect.stringMatching(/^opening-/)]));
    expect(f[0]!.message).toMatch(/on one stud, checked for 0\.30 kip; .* on the header/);
    expect(await found(m)).toEqual([]);
  }, 60_000);
  it("leaves alone a wall typed for as much or more", async () => {
    expect(await found(await byHand("w1-1", "S1", 3000, 2500))).toEqual([]);
    expect(await found(await byHand("e1-1", "S2", 3000, 0))).toEqual([]);
  }, 60_000);
});

it("keeps a comparison's working out of the wall it isn't about", async () => {
  // A wall's own read is the same whether or not anything was compared over it.
  const [before] = [cfsWallOf(m.elements, m.elements.S1!, "imperial")];
  compareCfsBuilding(m.elements, m.elements.GT!, SEARCH, "imperial");
  expect(cfsWallOf(m.elements, m.elements.S1!, "imperial")).toEqual(before);
  expect(cfsDeckOf(m.elements, m.elements.SF!, "imperial")).toBeTruthy();
  expect(onPath("w1-1", "x").design?.takedown?.path).toBe("GT");
});
