/**
 * @jest-environment node
 *
 * Steel framing chosen together along a gravity path. The search is held to every combination tried one by one, and
 * to what the model itself says once a configuration is on it.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { structural } from "@permitzip/bim-script";
import { cfsDeckOf, cfsWallOf, gravityTransferOf } from "../src";
import { cfsBuildingChange, cfsSetsOnPath, compareCfsBuilding, previewCfsBuilding, type CfsBuildingComparison } from "../src/cfs/cfs-building";
import type { CfsBuildingSearch } from "../src/cfs/cfs-building-search";
import { cfsTakeoff } from "../src/cfs/cfs-wall-views";
import { cfsDeckTakeoff } from "../src/cfs/cfs-deck-views";
import { onPath, TAKEDOWN, twoStories } from "./fixtures/steel-building";
import { CARRIES, S } from "./fixtures/steel-choices";
import { apply, edit } from "./fixtures/steel-deck";

type M = ModelState;
const studs = (...x: string[]) => ({ studs: x, carries: CARRIES });
const got = <T extends object>(r: T | { readonly refused: string }): T => { if ("refused" in r) throw new Error(String(r.refused)); return r; };
const compare = (m: M, q: CfsBuildingSearch): CfsBuildingComparison => got(compareCfsBuilding(m.elements, m.elements.GT!, q, "imperial"));
const best = (r: CfsBuildingComparison) => { const c = r.configurations.find((x) => x.id === r.recommended); if (!c) throw new Error(r.why); return c; };
const put = (m: M, q: CfsBuildingSearch, id: string, basis: string): M => apply(m, got(cfsBuildingChange(m.elements, m.elements.GT!, q, id, basis, "imperial")).sets.map((s) => ({ type: "set_element_values", elementIds: [s.set], values: { ...s.values } })));
/** What the model says by itself: every set complete and passing, and the weight of its steel. */
const says = (m: M, sets: readonly string[]) => {
  const reads = sets.map((id) => { const el = m.elements[id]!; const w = cfsWallOf(m.elements, el, "imperial"); const d = w ? null : cfsDeckOf(m.elements, el, "imperial"); return { over: (w?.design ?? d!.rows).some((r) => r.status !== "ok"), lb: (w ? cfsTakeoff(w) : cfsDeckTakeoff(d!)).reduce((s, t) => s + (t.weightLb ?? 0), 0) }; });
  return { passes: !reads.some((r) => r.over), lb: reads.reduce((s, r) => s + r.lb, 0) };
};

const valuesOf = (m: M, id: string) => { const el = m.elements[id]; return (el?.kind === "component" ? el.values : undefined) ?? {}; };
const HEADERS = ["800S162-54", "800S162-68", "1000S162-68"];
const FLOOR = { joists: ["1000S162-54", "1000S162-68", "1000S162-97"], spacingsMm: [406.4, 609.6], carries: CARRIES };
const ALL: CfsBuildingSearch = { sets: { SF: FLOOR, S1: { ...studs("600S162-33", "600S162-43", "600S162-54"), headers: HEADERS }, S3: studs("600S162-33", "600S162-43"), S2: studs("600S162-33", "600S162-43"), S4: studs("600S162-33", "600S162-43") } };

let m: M;
beforeAll(async () => { m = await twoStories({ rafterIn: 16 }); }, 60_000);

describe("framing chosen together", () => {
  it("reads which sets are on the path, and what each stands under", () => {
    expect(cfsSetsOnPath(m.elements, m.elements.GT!).map((s) => [s.set, s.over])).toEqual([["SF", []], ["SR", []], ["S3", ["SR"]], ["S1", ["S3", "SF"]], ["S4", ["SR"]], ["S2", ["S4", "SF"]]]);
  });
  it("finds the lightest that passes, and the model says the same once it is on", () => {
    const r = compare(m, ALL);
    expect(r.outcome).toBe("change");
    expect(r.searched.exhaustive).toBe(true);
    // The roof is over the walls and not searched, so it is neither weighed nor changed.
    expect(r.order).toEqual(["SF", "S3", "S1", "S4", "S2"]);
    const after = says(put(m, ALL, r.recommended!, r.basis), r.order);
    expect(after.passes).toBe(true);
    expect(after.lb).toBeCloseTo(best(r).weightLb!, 6);
    expect(r.current.weightLb).toBeCloseTo(says(m, r.order).lb, 6);
  });
  it("is the lightest of every combination, tried one by one in the model", () => {
    const q: CfsBuildingSearch = { sets: { SF: { ...FLOOR, joists: ["1000S162-54", "1000S162-97"] }, S1: { ...studs("600S162-33", "600S162-54"), headers: ["800S162-54", "800S162-68"] }, S3: studs("600S162-33", "600S162-43") } };
    const r = compare(m, q);
    const every = ["1000S162-54", "1000S162-97"].flatMap((joist) => [406.4, 609.6].flatMap((spacingsMm) => ["600S162-33", "600S162-54"].flatMap((low) => ["800S162-54", "800S162-68"].flatMap((header) => ["600S162-33", "600S162-43"].map((high) => ({
      sets: { SF: { ...FLOOR, joists: [joist], spacingsMm: [spacingsMm] }, S1: { ...studs(low), headers: [header] }, S3: studs(high) },
    }))))));
    expect(every).toHaveLength(32);
    const passing = every.flatMap((one) => {
      // One choice each, so the search has nothing to choose: this is one combination, whole.
      const c = compare(m, { sets: one.sets });
      expect(c.searched.possible).toBe(1);
      return c.recommended || c.outcome === "keep" ? [best({ ...c, recommended: c.recommended ?? c.configurations[0]!.id }).weightLb!] : [];
    });
    expect(passing.length).toBeGreaterThan(1);
    expect(passing.length).toBeLessThan(32);
    expect(best(r).weightLb).toBeCloseTo(Math.min(...passing), 6);
  }, 60_000);
  it("comes out the same twice, and in whatever order the sets are listed", () => {
    const turned: CfsBuildingSearch = { sets: Object.fromEntries(Object.entries(ALL.sets).reverse()) };
    expect(compare({ ...m, elements: { ...m.elements } }, turned)).toEqual(compare(m, ALL));
  });
});

describe("a lighter floor that costs more under it", () => {
  it("weighs the whole of it: 17 lb off the joists puts more on the walls' track than it holds", () => {
    const walls = studs("600S162-43", "600S162-54");
    const r = compare(m, { sets: { SF: { joists: ["1000S162-54", "1000S200-68"], spacingsMm: [406.4, 609.6], carries: CARRIES }, S1: { ...walls, headers: ["800S162-68", "800S162-97"] }, S2: walls } });
    const apart = r.configurations.find((c) => c.name.startsWith("Each set's own"))!;
    const floor = (c: typeof apart) => c.sets.find((s) => s.set === "SF")!;
    expect(floor(apart).label).toBe('1000S200-68, at 24", rim 1000T200-68');
    expect(floor(apart).standing).toBe("feasible");
    expect(floor(best(r)).weightLb! - floor(apart).weightLb!).toBeCloseTo(16.6, 1);
    // Joists at 24 in land between studs at 16 in, 1.5 times the load on each.
    expect(apart.standing).toBe("failed");
    expect(apart.why).toMatch(/w1-1: Top track under its loads: .* at 4\.49.*e1-1: Top track/);
    expect(floor(best(r)).label).toBe('1000S162-54, at 16"');
    expect(best(r).weightLb!).toBeGreaterThan(apart.weightLb!);
  });
});

describe("one stud for all", () => {
  const q: CfsBuildingSearch = { ...ALL, groups: [{ name: "Every wall", sets: ["S1", "S2", "S3", "S4"] }] };
  it("gives every size the walls share, what it weighs, and what it adds", () => {
    const r = compare(m, q);
    expect(new Set(best(r).sets.flatMap((s) => (s.studs ? [s.studs.section] : []))).size).toBe(1);
    const [g] = r.groups;
    expect(g?.options.map((o) => o.value)).toEqual(["600S162-33", "600S162-43"]);
    expect(g?.options[0]?.weightLb).toBeCloseTo(best(r).weightLb!, 6);
    expect(r.groupsAddLb).toBeGreaterThanOrEqual(0);
  });
  it("counts kings and jacks apart from the common studs", () => {
    const low = best(compare(m, q)).sets.find((s) => s.set === "S1")!.studs!;
    expect([low.kings, low.jacks, low.ends]).toEqual([2, 2, 2]);
    expect(low.common).toBeGreaterThan(4);
  });
  it("forces none: where the only shared size fails in one wall it says which, and what passes without it", () => {
    const r = compare(m, { sets: { S1: studs("600S162-54"), S3: studs("600S162-54", "600S162-33") }, groups: [{ name: "West", sets: ["S1", "S3"] }] });
    expect(r.outcome).toBe("none");
    expect(r.recommended).toBeNull();
    expect(r.groups[0]?.options).toEqual([expect.objectContaining({ value: "600S162-54", weightLb: null, configuration: null, why: expect.stringMatching(/w1-1 .*Header at D1/) })]);
  });
});

describe("what isn't settled", () => {
  it("recommends nothing where the evidence for a change is missing", () => {
    const r = compare(m, { sets: { S3: { studs: ["600S162-33"] } } });
    expect(r.outcome).toBe("none");
    expect(r.why).toMatch(/Nothing listed passes/);
    expect(r.searched.incomplete).toBeGreaterThan(0);
  });
  it("leaves a wall with loads stated by hand open, since nothing over it reaches it", async () => {
    const hand = await edit(m, (ctx) => { structural.steelWall(ctx, onPath("w1-1", "S1", { header: "800S162-68" }, { takedown: undefined, studAxialLb: 600, headerPlf: { "*": 500 }, headerServicePlf: { "*": 500 } })); });
    const r = compare(hand, { sets: { S3: studs("600S162-33") } });
    expect(r.current.sets.find((s) => s.set === "S1")).toMatchObject({ standing: "incomplete", reasons: [expect.stringMatching(/stated by hand/)] });
    expect(r.outcome).toBe("none");
  });
  it("won't take a floor's own checks for less than the path puts on it", async () => {
    const more = await edit(m, (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing: ["SF", "SR"], floorLoads: { dead: { psf: 25, source: S }, live: { psf: 40, source: S } }, roofLoads: { dead: { psf: 12, source: S }, snow: { psf: 25, source: S } } }); });
    const floor = compare(more, ALL).current.sets.find((s) => s.set === "SF")!;
    expect(floor.standing).toBe("incomplete");
    expect(floor.reasons.join()).toMatch(/for 55 psf \(D \+ L\), and the path's loads come to 65\.0 psf by D \+ L/);
  });
  it("finds the joist a wall set in from the one below stands on, and doesn't pass it", async () => {
    const off = await twoStories({ rafterIn: 16, offsetIn: 24 });
    const floor = compare(off, { sets: { SF: { joists: ["1000S162-97"], carries: CARRIES } } }).current.sets.find((s) => s.set === "SF")!;
    expect(floor.standing).not.toBe("feasible");
    expect(floor.reasons.join()).toMatch(/w2-1 over it/);
  });
  it("says that a path with no footings is not a whole building", async () => {
    const bare = await twoStories({ rafterIn: 16, footings: false });
    const r = compare(bare, ALL);
    expect(r.open.join()).toMatch(/not a complete building design/);
    expect(r.outcome).toBe("none");
  });
  it("always says what it doesn't work out", () => {
    expect(compare(m, ALL).notWorkedOut.join(" ")).toMatch(/Lateral loads.*Foundations.*Dead loads.*Uplift/s);
  });
  it("says when it stopped short, and never calls that the lightest", () => {
    const r = compare(m, { ...ALL, most: { checked: 9, combinations: 100 } });
    expect(r.searched.exhaustive).toBe(false);
    expect(r.searched.evaluated).toBe(9);
    expect(`${r.why} ${r.searched.said}`).toMatch(/may be missed/);
    expect(r.why).not.toMatch(/The lightest that passes|Nothing listed passes|nothing listed that passes is lighter/);
    expect(r.groupsAddLb).toBeNull();
  });
});

describe("a preview and a change", () => {
  it("keeps its answer through an edit to something no framing stands on, and works it out again when a support, a load or a level changes", () => {
    const q: CfsBuildingSearch = { sets: { S3: studs("600S162-33", "600S162-43") } };
    const first = compare(m, q);
    const noted = apply(m, [{ type: "create_sheet", sheetId: "SH", number: "S-1", name: "NOTES" }]);
    expect(noted.elements).not.toBe(m.elements);
    expect(compare(noted, q)).toBe(first);
    const other = (x: M) => { const r = compare(x, q); expect(r).not.toBe(first); return r; };
    other(apply(m, [{ type: "delete_elements", ids: ["f1"], policy: "disconnect" }]));
    other(apply(m, [{ type: "create_element", elementId: "B9", levelId: "L2", kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: { x: 0, y: 1000 }, end: { x: 4000, y: 1000 } }, values: { "struct.section": "W10X33" } } as Parameters<typeof apply>[1][number]]));
    // Back where it was, it comes out as it did.
    expect(compare(m, q)).toEqual(first);
  });
  it("previews without touching the model, with each wall's worst stud and what reaches the footings", () => {
    const was = JSON.stringify(m.elements);
    const r = compare(m, ALL);
    const p = got(previewCfsBuilding(m.elements, m.elements.GT!, ALL, r.recommended!, "imperial", r.basis));
    expect(JSON.stringify(m.elements)).toBe(was);
    expect(p.weightLb).toBeCloseTo(best(r).weightLb! - r.current.weightLb!, 6);
    expect(p.sets.map((s) => s.set)).toContain("S1");
    // The same loads reach the same footings: only the steel between them changes.
    expect(p.reactions.map((x) => [x.id, x.beforeLb])).toEqual([["f1", { D: 4218, L: 3840, S: 2700 }], ["f2", { D: 4378, L: 3840, S: 2700 }]]);
    for (const x of p.reactions) expect(x.afterLb).toEqual(x.beforeLb);
  });
  it("refuses once anything on the path has changed, a wall it wasn't asked about too", async () => {
    const r = compare(m, ALL);
    const change = (n: M) => cfsBuildingChange(n.elements, n.elements.GT!, ALL, r.recommended!, r.basis, "imperial");
    expect(change(m)).not.toHaveProperty("refused");
    const heavier = await edit(m, (ctx) => { structural.steelWall(ctx, onPath("e2-1", "S4", {}, { takedown: { ...TAKEDOWN, ownWeight: { psf: 20, source: S } } })); });
    expect(change(heavier)).toEqual({ refused: expect.stringMatching(/has changed since this was compared/) });
    const more = await edit(m, (ctx) => { structural.gravityTransfer(ctx, { id: "GT", framing: ["SF", "SR"], floorLoads: { dead: { psf: 15, source: S }, live: { psf: 40, source: S } }, roofLoads: { dead: { psf: 12, source: S }, snow: { psf: 30, source: S } } }); });
    expect(change(more)).toEqual({ refused: expect.stringMatching(/has changed/) });
    expect(cfsBuildingChange(m.elements, m.elements.GT!, ALL, r.recommended!, "", "imperial")).toEqual({ refused: expect.stringMatching(/basis/) });
  });
  it("puts on nothing that doesn't pass", () => {
    const q: CfsBuildingSearch = { sets: { S1: { ...studs("600S162-54"), headers: ["800S162-54"] } } };
    const r = compare(m, q);
    const failing = cfsBuildingChange(m.elements, m.elements.GT!, q, r.current.id, r.basis, "imperial");
    expect(failing).toHaveProperty("refused");
  });
  it("puts an accepted wall out of date by a change over it, and undoing the change brings it back", async () => {
    const plain = await twoStories({ rafterIn: 16, door: false });
    const accepted = await edit(plain, (ctx) => { for (const id of ["S1", "S2"]) structural.acceptSteelWall(ctx, id); });
    // Studs at 12 in over the ones at 16.
    const q: CfsBuildingSearch = { sets: { S3: { studs: ["600S162-54"], tracks: ["600T125-97"], spacingsMm: [304.8], carries: CARRIES } } };
    const r = compare(accepted, q);
    const id = r.recommended ?? r.configurations[0]?.id;
    if (!id) throw new Error(r.why);
    const choice = (n: M, set: string) => cfsWallOf(n.elements, n.elements[set]!)!.choice;
    expect([choice(accepted, "S1"), choice(accepted, "S2")]).toEqual(["current", "current"]);
    const p = got(previewCfsBuilding(accepted.elements, accepted.elements.GT!, q, id, "imperial", r.basis));
    expect(p.outstanding.join()).toMatch(/w1-1: its sizes were accepted for what it carries now/);
    expect(p.walls.map((w) => w.set)).toContain("S1");
    const after = put(accepted, q, id, r.basis);
    expect([choice(after, "S1"), choice(after, "S2")]).toEqual(["stale", "current"]);
    const dead = (n: M) => gravityTransferOf(n.elements, n.elements.GT!)!.result.equilibrium.applied.dead;
    expect(dead(after)).toBeCloseTo(dead(accepted), 3);
    // One undo puts the set's values back.
    const undone = apply(after, [{ type: "set_element_values", elementIds: ["S3"], values: Object.fromEntries(Object.keys({ ...valuesOf(after, "S3"), ...valuesOf(accepted, "S3") }).map((k) => [k, valuesOf(accepted, "S3")[k] ?? null])) }]);
    expect([choice(undone, "S1"), choice(undone, "S2")]).toEqual(["current", "current"]);
  });
});

describe("a search that can't be read", () => {
  it.each([
    [{ sets: {} }, /names no set/], [{ sets: { nope: {} } }, /not steel framing on path GT/], [{ sets: { S1: { joists: ["1000S162-54"] } } }, /S1: .*joists/], [{ sets: { S1: studs("600S162-54") }, groups: [{ name: "G", sets: ["S1", "zz"] }] }, /Group G names zz/], [{ sets: { S1: studs("600S162-54") }, cost: 1 }, /cost/i],
  ])("refuses %j", (q, why) => {
    expect(compareCfsBuilding(m.elements, m.elements.GT!, q as never)).toEqual({ refused: expect.stringMatching(why) });
  });
});
