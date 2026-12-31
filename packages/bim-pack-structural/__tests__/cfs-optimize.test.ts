/**
 * @jest-environment node
 *
 * Lighter steel framing looked for among stated choices. What passes is what the framing's own engine passes: these
 * tests are about which combinations are made, which are left out and why, how the rest are ranked, and what putting
 * one on the model changes. Loads, strengths and products are synthetic.
 */
import { DEFAULT_SETTINGS, planCommit, playCopy, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { structural, type SteelFramingComparison } from "@permitzip/bim-script";
import { cfsDeckOf, cfsKeptSearch, cfsWallOf, stockWaste } from "../src";
import { CFS_OPTIONS_SHEET } from "../src/cfs/cfs-options-sheet";
import { ask, CARRIES, compare, connections, HOLDS, S, SUPPLY, SETTLED, steelFloor, steelWall, strength, wallSpec } from "./fixtures/steel-choices";
import { edit, failure, FT, IN, roof, ROOF_DESIGN, run } from "./fixtures/steel-deck";

const MM = (inches: number) => inches * IN;
const by = (r: SteelFramingComparison, words: string) => { const c = r.candidates.find((x) => x.label.startsWith(words)); if (!c) throw new Error(`no ${words}: ${r.candidates.map((x) => x.label).join(" / ")}`); return c; };
const ranked = (r: SteelFramingComparison) => r.candidates.map((c) => [c.standing, c.label, c.amounts.weightLb]);
const WALL = { studs: { from: "generic" as const }, spacingsMm: [MM(12), MM(16), MM(24)], carries: CARRIES };
const FLOOR = { joists: ["1000S162-54", "1000S162-68", "1000S162-97"], spacingsMm: [MM(12), MM(16), MM(24)], carries: CARRIES };
const WIND = { studAxialLb: 100, transversePsf: 35, servicePsf: 35 };

describe("choosing", () => {
  it("passes over lighter studs that fail in bearing for a heavier one that passes", async () => {
    const r = await compare(await steelWall({}, WIND), "SW", WALL);
    const best = r.candidates[0]!;
    expect([r.outcome, best.label, best.standing]).toEqual(["change", '600S162-43, at 24", track 600T125-43', "feasible"]);
    expect(r.recommended).toBe(best.id);
    const lighter = r.candidates.filter((c) => c.amounts.weightLb! < best.amounts.weightLb!);
    expect(lighter).toHaveLength(2);
    for (const c of lighter) { expect(c.standing).toBe("failed"); expect(c.governs).toMatchObject({ check: expect.stringMatching(/reaction on the web/i) }); expect(c.governs!.ratio).toBeGreaterThan(1); }
    // Nine were heavier than the lightest that passes, so they were weighed and left.
    expect(r.searched).toMatchObject({ possible: 12, made: 12, checked: 3, heavier: 9, unchecked: 0, exhaustive: true });
    expect(r.searched.said).toMatch(/weren't listed were not looked at/);
  });

  it("weighs every member it lays out, and only once each", async () => {
    const m = await steelWall();
    const r = await compare(m, "SW", { studs: ["600S162-54"], spacingsMm: [MM(16)] });
    const c = by(r, '600S162-54, at 16"');
    const read = cfsWallOf(m.elements, m.elements.SW!)!;
    // The same framing as the model's: its members by gross section area and 490 lb per cubic foot.
    const area: Record<string, number> = { "600S162-54": 0.556, "600T125-54": 0.491, "800S162-54": 0.67, "150U050-54": 0.13 };
    const hand = read.members.reduce((n, x) => n + (area[x.designation]! / 144) * 490 * (x.lengthMm / FT), 0);
    expect(c.amounts.members).toBe(read.members.length);
    expect(c.amounts.weightLb! / hand).toBeCloseTo(1, 1);
    expect(r.current.amounts).toEqual(c.amounts);
  });

  it("gives each choice the weight, result and governing check of the same framing drawn from the start", async () => {
    const all = { most: { checked: 60 }, closePercent: 50 };
    const flat = (c: SteelFramingComparison["current"]) => ({ standing: c.standing, weightLb: c.amounts.weightLb, members: c.amounts.members, governs: c.governs });
    const wall = await compare(await steelWall({}, WIND), "SW", { studs: ["600S162-33", "600S162-43", "600S162-54"], spacingsMm: [MM(12), MM(16), MM(24)], carries: CARRIES, ...all });
    expect(wall.searched).toMatchObject({ made: 9, exhaustive: true });
    for (const c of wall.candidates) {
      const [, mil, at] = /^600S162-(\d\d), at (\d\d)"/.exec(c.label)!;
      const drawn = await steelWall({ stud: `600S162-${mil}`, track: `600T125-${mil}`, spacingMm: MM(Number(at)) }, { ...WIND, studAxialLb: (100 * Number(at)) / 16 });
      expect([c.label, flat(c)]).toEqual([c.label, flat((await compare(drawn, "SW", { studs: [`600S162-${mil}`], carries: { steel: SUPPLY } })).current)]);
    }
    const floor = await compare(await steelFloor(), "SF", { ...FLOOR, ...all });
    for (const c of floor.candidates) {
      const [, mil, at] = /^1000S162-(\d\d), at (\d\d)"/.exec(c.label)!;
      const drawn = await steelFloor({}, { joist: `1000S162-${mil}`, rim: `1000T200-${mil}`, spacingMm: MM(Number(at)) });
      expect([c.label, flat(c)]).toEqual([c.label, flat((await compare(drawn, "SF", { joists: [`1000S162-${mil}`], carries: { steel: SUPPLY } })).current)]);
    }
    expect(Math.min(wall.candidates.length, floor.candidates.length)).toBeGreaterThan(4);
  }, 60_000);

  it("finds by checking everything what it finds by stopping early", async () => {
    for (const [m, id, search] of [[await steelWall({}, WIND), "SW", WALL], [await steelFloor(), "SF", FLOOR]] as const) {
      const [early, all] = [await compare(m, id, search), await compare(m, id, { ...search, closePercent: 50, most: { checked: 300 } })];
      const best = all.candidates.filter((c) => c.standing === "feasible").sort((a, b) => a.amounts.weightLb! - b.amounts.weightLb!)[0]!;
      expect(early.candidates.find((c) => c.standing === "feasible")!.id).toBe(best.id);
      expect(all.searched.checked).toBeGreaterThan(early.searched.checked);
    }
  });

  it("ranks the same whatever order the choices come in, and on every run", async () => {
    const m = await steelWall();
    const one = await compare(m, "SW", { ...WALL, closePercent: 50 });
    const again = await compare({ ...m, elements: { ...m.elements } } as ModelState, "SW", { ...WALL, closePercent: 50 });
    const turned = await compare(m, "SW", { studs: ["600S162-68", "600S162-54", "600S162-43", "600S162-33"], spacingsMm: [MM(24), MM(12), MM(16)], carries: CARRIES, closePercent: 50 });
    expect(again).toEqual(one);
    expect(ranked(turned)).toEqual(ranked(one));
    expect(turned.recommended).toBe(one.recommended);
  });

  it("finds the same framing in a metric project and says it in millimetres", async () => {
    const m = await steelWall();
    const metric = { ...m, settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" as const } } as ModelState;
    const [a, b] = [await compare(m, "SW", WALL), await compare(metric, "SW", { ...WALL, spacingsMm: [300, 400, 600] })];
    const same = await compare(metric, "SW", WALL);
    expect([same.recommended, same.candidates[0]!.amounts]).toEqual([a.recommended, a.candidates[0]!.amounts]);
    expect(same.candidates[0]!.label).toContain("at 610 mm");
    expect(b.candidates[0]!.label).toContain("at 600 mm");
  });

  it("chooses otherwise under the Direct Strength Method, and governs otherwise under LRFD", async () => {
    const q = { studs: ["600S162-33", "600S162-43", "600S162-54"], spacingsMm: [MM(16), MM(24)], carries: CARRIES };
    const load = { studAxialLb: 1200 };
    const ewm = await compare(await steelWall({}, load), "SW", q);
    const dsm = await compare(await steelWall({}, { ...load, directStrength: {} }), "SW", q);
    expect([ewm.strengthMethod, ewm.candidates[0]!.label.slice(0, 18)]).toEqual(["Effective Width Method", '600S162-33, at 24"']);
    expect([dsm.strengthMethod, dsm.candidates[0]!.label.slice(0, 18)]).toEqual(["Direct Strength Method", '600S162-33, at 16"']);
    expect(by(dsm, '600S162-33, at 24"')).toMatchObject({ standing: "failed", governs: { check: "Compression with bending" } });
    const lrfd = await compare(await steelWall({}, { method: "LRFD", studAxialLb: 1700, transversePsf: 24 }), "SW", q);
    expect([lrfd.method, lrfd.current.governs!.target, ewm.method, ewm.current.governs!.target]).toEqual(["LRFD", "Kings at D1", "ASD", "Header at D1"]);
  });

  it("keeps the framing as it is when nothing that passes is lighter", async () => {
    const r = await compare(await steelFloor(), "SF", FLOOR);
    expect(r).toMatchObject({ outcome: "keep", recommended: null, current: { standing: "feasible" } });
    // 24 in apart each joist carries half as much again: bending governs, and 68 mil isn't enough either.
    const [at16, at24] = [by(r, '1000S162-54, at 16"'), by(r, '1000S162-54, at 24"')];
    expect(at16.standing).toBe("feasible");
    expect(at24).toMatchObject({ standing: "failed", governs: { target: "Joists", check: "Bending that compresses the top flange" } });
    expect(by(r, '1000S162-68, at 24"').standing).toBe("failed");
  });

  it("says that nothing passes, and what stops it", async () => {
    const r = await compare(await steelFloor({ patternPsf: 200, service: { steadyPsf: 0, patternPsf: 200, spanOver: 360, source: S } }), "SF", FLOOR);
    expect(r).toMatchObject({ outcome: "none", recommended: null, close: [] });
    expect(r.why).toMatch(/^Nothing listed passes/);
    expect(r.stops[0]!.what).toMatch(/Joists|Tail joists|Headers|Trimmers/);
    expect(r.candidates.every((c) => c.standing !== "feasible" && c.reasons.length > 0)).toBe(true);
  });

  it("shows what else passes at nearly the same weight and how it differs", async () => {
    const r = await compare(await steelWall({}, { studAxialLb: 1200 }), "SW", { ...WALL, closePercent: 50 });
    expect(r.close.length).toBeGreaterThan(0);
    expect(r.close[0]!.heavierLb).toBeGreaterThan(0);
    expect(r.close[0]!.differs.join("; ")).toMatch(/at 16"; \d+ more pieces; worst ratio/);
  });
});

describe("what governs", () => {
  it("lets deflection rule out a floor that is strong enough", async () => {
    const r = await compare(await steelFloor({ patternPsf: 25, service: { steadyPsf: 0, patternPsf: 25, spanOver: 720, source: S } }), "SF", FLOOR);
    expect(by(r, '1000S162-68, at 24"')).toMatchObject({ standing: "failed", governs: { target: "Joists", check: "Deflection" }, reasons: [expect.stringMatching(/^Joists: deflection at 1\.\d\d$/)] });
  });

  it("lets a connection rule it out", async () => {
    const r = await compare(await steelFloor({ connections: connections({ header_trimmer: strength(60) }) }), "SF", FLOOR);
    expect(r.outcome).toBe("none");
    expect(r.candidates.every((c) => c.reasons.some((x) => /header to trimmer/i.test(x)))).toBe(true);
  });

  it("checks each choice of bridging with the bracing claimed for it", async () => {
    const strap = (...at: number[]) => ({ widthIn: 1.5, mils: 43, rowsMm: at.map(MM) });
    const held = (topIn: number) => ({ topIn, bottomIn: "held", source: S });
    const m = await steelFloor({ bracing: held(48) }, { bridging: strap(48, 96, 144) });
    const r = await compare(m, "SF", { bridgings: [{ name: "three rows", bridging: strap(48, 96, 144), bracing: held(48) }, { name: "one row", bridging: strap(96), bracing: held(96) }, { name: "none", bridging: null, bracing: held(192) }, { name: "none, still claimed", bridging: null }], carries: CARRIES });
    expect(r.candidates.map((c) => [c.label.slice(9), c.standing])).toEqual([["three rows", "feasible"], ["none, still claimed", "incomplete"], ["none", "failed"], ["one row", "failed"]]);
    expect(r.candidates[1]!.reasons[0]).toMatch(/count braces every 48 in along the joists. No rows are drawn/);
    expect(r.candidates[3]!.governs).toMatchObject({ target: "Joists", check: expect.stringMatching(/^Bending/) });
  });
});

describe("what the engineer stated for the framing as it is", () => {
  it("moves a stud's load with the spacing only on the engineer's word", async () => {
    const m = await steelWall({}, { studAxialLb: 900 });
    const q = { spacingsMm: [MM(16), MM(24)], carries: CARRIES };
    const wide = by(await compare(m, "SW", q), 'at 24"');
    const p = await ask(m, (ctx) => structural.previewSteelFraming(ctx, "SW", wide.id, q));
    expect(p.settings).toEqual(expect.arrayContaining([{ what: "Spacing", from: 'at 16"', to: 'at 24"' }, { what: "Stated load on each stud", from: "900 lb", to: "1350 lb" }]));
    expect(p.reactions).toEqual([{ at: "each common stud", beforeLb: 900, afterLb: 1350, upliftBeforeLb: 0, upliftAfterLb: 0 }]);
    const { studLoad: _, ...rest } = CARRIES;
    const silent = by(await compare(m, "SW", { ...q, carries: rest }), 'at 24"');
    expect([silent.standing, silent.reasons.join(" ")]).toEqual(["incomplete", expect.stringMatching(/carries.studLoad/)]);
    // The older list takes the load up too, and never says that a new spacing fits.
    const old = await ask(m, (ctx) => structural.steelWallOptions(ctx, "SW", [{ name: "as is" }, { name: "wide", spacingMm: MM(24) }]));
    const [is, was] = [old.find((o) => o.name === "wide")!, wide.governs!];
    expect([is.verdict, is.reasons.join(" ")]).toEqual(["open", expect.stringMatching(/stated on each stud/)]);
    expect(is.governs!.ratio).toBeCloseTo(was.ratio, 6);
  });

  it("asks where strong thin sheet comes from", async () => {
    const wall = await compare(await steelWall(), "SW", { studs: ["600S162-43"], carries: { evidence: HOLDS } });
    expect(wall.candidates[0]!.reasons).toEqual([expect.stringMatching(/^Not known to be available: 600S162-43 with Fy 50 and Fu 65 ksi, 600T125-43 with Fy 50 and Fu 65 ksi\. .*about supply, not a limit on its strength/)]);
    const graded = await compare(await steelWall(), "SW", { studs: ["600S162-43"], steels: [{ name: "Grade 33", fyKsi: 33, fuKsi: 45, trackFuKsi: 45, source: S }], carries: { evidence: HOLDS } });
    expect(graded.candidates[0]).toMatchObject({ standing: "feasible", sections: expect.arrayContaining([expect.objectContaining({ designation: "600S162-43", fyKsi: 33 })]) });
  });

  it("won't move loads that belong to a numbered member", async () => {
    const m = await steelFloor({ members: { J3: { points: [{ atMm: 2000, loadLb: 100 }], source: S } } });
    const named = cfsDeckOf(m.elements, m.elements.SF!)!.settings.design!.members;
    expect(Object.keys(named)).toEqual(["J3"]);
    expect(by(await compare(m, "SF", { spacingsMm: [MM(12)], carries: CARRIES }), 'at 12"').reasons.join(" ")).toMatch(/J3 by name/);
  });
});

describe("products and machines", () => {
  const product = { designation: "600S162-54", maker: "TEST", fyKsi: 50, fuKsi: 65, source: "TEST sheet", dimensions: {} };
  it("sets apart generic sections, products nobody checked and those somebody did", async () => {
    const of = async (status: "verified" | "unverified", require?: { verifiedProducts: boolean }) => {
      const m = await steelWall({}, {}, { products: [{ ...product, status, ...(status === "verified" ? { checked: { on: "2026-12-30", record: "Synthetic record", how: "document" as const } } : {}) }] as never });
      return (await compare(m, "SW", { studs: { from: "products" }, carries: CARRIES, ...(require ? { require } : {}) })).candidates[0]!;
    };
    const [open, good] = [await of("unverified"), await of("verified")];
    expect([open.standing, open.reasons.join(" ")]).toEqual(["incomplete", expect.stringMatching(/not verified against its maker/)]);
    expect(good.standing).toBe("feasible");
    expect(good.sections.map((x) => [x.designation, x.evidence])).toEqual(expect.arrayContaining([["600S162-54", "verified product"], ["800S162-54", "generic"]]));
    // Asked for, every section has to be one, the header and the track too.
    expect(await of("verified", { verifiedProducts: true })).toMatchObject({ standing: "failed", reasons: expect.arrayContaining([expect.stringMatching(/^800S162-54 is a generic section/)]) });
  });

  it("never takes a machine for one that can when a limit isn't known", async () => {
    const m = await steelWall();
    const machine = { machine: "TEST mill", kinds: ["stud", "track", "channel"], source: "TEST manual", status: "verified" as const, websIn: [6, 8, 1.5], flangesIn: [1.625, 1.25, 0.5], lipIn: 0.5, mils: [43, 54] };
    const of = async (rollFormer: object, studs = ["600S162-54", "600S162-68"]) => (await compare(m, "SW", { studs, carries: CARRIES, closePercent: 50, require: { rollFormer } } as never)).candidates;
    const { lipIn: _, ...unknown } = machine;
    expect((await of(unknown)).map((c) => [c.label.slice(0, 10), c.standing])).toEqual([["600S162-54", "incomplete"], ["600S162-68", "failed"]]);
    expect((await of(unknown))[0]!.reasons.join(" ")).toMatch(/TEST mill makes \w+-54 is unknown: its lip is not stated/);
    expect((await of(unknown))[1]!.reasons[0]).toMatch(/TEST mill can't make 600S162-68: no 68 mil steel/);
  });
});

describe("limits", () => {
  it("says when it stopped short", async () => {
    const m = await steelWall({}, WIND);
    const few = await compare(m, "SW", { ...WALL, most: { checked: 2 } });
    expect([few.outcome, few.searched.exhaustive, few.searched.unchecked]).toEqual(["none", false, 10]);
    expect(few.why).toMatch(/^Partial search. No checked choice passes/);
    expect(few.searched.said).toMatch(/10 more were not checked \(most.checked\), so a lighter one may be among them.*not the whole/);
    const cut = await compare(m, "SW", { ...WALL, most: { combinations: 5 } });
    expect(cut.searched).toMatchObject({ possible: 12, made: 5, exhaustive: false });
    expect(cut.why).toMatch(/^Partial search.*remain unchecked/);
  });

  it("refuses what it can't choose, by name", async () => {
    const m = await steelFloor();
    const no = (search: object, set = "SF", model = m) => failure(model, (ctx) => void structural.optimizeSteelFraming(ctx, set, search as never));
    expect(await no({})).toMatch(/lists nothing to choose from/);
    expect(await no({ studs: ["600S162-54"] })).toMatch(/studs/);
    expect(await no({ girders: { G1: { sizes: ["1000S250-97"] } } })).toMatch(/no girder G1/);
    expect(await no({ joists: { from: "generic", depthsIn: [23] } })).toMatch(/No section matches/);
    expect(await no({ joists: ["1000S162-54"] }, "FL9")).toMatch(/no steel framing set FL9/);
    const bare = await edit(await steelFloor(), (ctx) => { structural.steelFloor(ctx, { floor: "FL2", layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: MM(16), directionDeg: 0, supports: ["wW-1", "wE-1"] } }); });
    expect(await no({ joists: ["1000S162-68"] }, "SF", bare)).toMatch(/states no loads/);
  });

  it("keeps what can't be framed apart from what fails", async () => {
    const r = await compare(await steelFloor(), "SF", { joists: ["1000S162-54"], headers: ["800S162-54"], carries: CARRIES });
    expect(r.candidates[0]).toMatchObject({ standing: "unsupported", reasons: expect.arrayContaining([expect.stringMatching(/8 in deep/)]) });
  });

  it("packs stock by hand", () => {
    // 10, 8, 6 and 2 ft in 12 ft lengths: 10 + 2, 8, 6. Three lengths, 26 of 36 ft used.
    const at = (ft: number) => ({ role: "stud", designation: "600S162-54", lengthMm: ft * FT });
    expect(stockWaste([at(10), at(8), at(6), at(2)], [12 * FT]).percent).toBeCloseTo((100 * 10) / 36, 6);
    // 20 ft lengths take 10 + 8 + 2 and 6: 40 ft. 12 ft lengths are the better buy.
    expect(stockWaste([at(10), at(8), at(6), at(2)], [20 * FT, 12 * FT]).boughtMm).toBeCloseTo(36 * FT, 6);
    expect(stockWaste([at(6), { ...at(6), designation: "800S162-54" }], [12 * FT]).percent).toBeCloseTo(50);
    expect(stockWaste([at(0)], [12 * FT])).toMatchObject({ percent: null, why: expect.stringMatching(/positive/) });
    expect(stockWaste([at(13)], [12 * FT])).toMatchObject({ percent: null, why: expect.stringMatching(/longer than any stock/) });
  });
});

describe("roofs", () => {
  const settled = { spec: { design: { ...ROOF_DESIGN, ...SETTLED } as never } };
  it("chooses rafters, spacing and ridge together, and says what the walls get", async () => {
    const m = await roof(settled);
    const q = { rafters: { from: "generic" as const }, spacingsMm: [MM(16), MM(24)], ridge: { sizes: ["1200S250-97", "1200S250-68", "1000S250-97"] }, carries: CARRIES };
    const r = await compare(m, "SR", q);
    expect([r.outcome, r.candidates[0]!.label]).toEqual(["change", '800S162-43, at 24", ridge 1000S250-97']);
    // The lightest ridge fails where it sits on its posts.
    expect(r.candidates.filter((c) => c.label.endsWith("1200S250-68") && c.standing === "failed")).not.toHaveLength(0);
    const p = await ask(m, (ctx) => structural.previewSteelFraming(ctx, "RF", r.recommended!, q, ));
    expect(p.weightLb).toBeCloseTo(p.after.amounts.weightLb! - p.before.amounts.weightLb!, 6);
    expect(p.weightLb).toBeLessThan(0);
    expect(p.reactions.map((x) => x.at)).toEqual(expect.arrayContaining(["wS-1", "wN-1"]));
    expect(p.settings.map((x) => x.what)).toEqual(["Rafters", "Ridge"]);
  });
  it("frames hips and valleys through the same engine", async () => {
    const r = await compare(await roof({ ...settled, form: "hip" }), "SR", { rafters: ["800S162-54", "800S162-68"], hip: { sizes: ["800S250-97", "800S250-68"] }, carries: CARRIES });
    // Its hips run past the walls, and nobody says that their ends are held.
    expect(r.candidates.map((c) => c.standing)).toEqual(Array(4).fill("unsupported"));
    expect(r.stops[0]!.what).toMatch(/freeEndHeld/);
  });
});

describe("putting one on", () => {
  const same = (a: ModelState, b: ModelState) => expect(b.elements).toEqual(a.elements);
  it("changes nothing to compare or preview, and what it says to apply, once", async () => {
    const m = await steelWall({}, WIND);
    const before = JSON.stringify(m.elements);
    const read = cfsWallOf(m.elements, m.elements.SW!)!;
    const r = await compare(m, "SW", WALL);
    const p = await ask(m, (ctx) => structural.previewSteelFraming(ctx, "W-1", r.recommended!, WALL));
    expect(JSON.stringify(m.elements)).toBe(before);
    expect(cfsWallOf(m.elements, m.elements.SW!)).toBe(read);
    const { model } = await run(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: WALL, keep: true }); });
    const now = cfsWallOf(model.elements, model.elements.SW!)!;
    expect([now.settings.layout!.stud, now.settings.layout!.track, now.settings.layout!.spacingMm, now.settings.design!.studAxialLb]).toEqual(["600S162-43", "600T125-43", MM(24), 150]);
    // The model is what the preview said it would be.
    expect(now.members.length).toBe(p.after.amounts.members);
    expect(now.members.length).toBe(read.members.length + p.members.added.length - p.members.removed.length);
    // Compared again from there, the same one is lightest, and the model has it.
    const again = await compare(model, "SW");
    expect([again.outcome, again.current.amounts.weightLb]).toEqual(["keep", r.candidates[0]!.amounts.weightLb]);
    expect(again.candidates.map((c) => [c.standing, c.amounts.weightLb])).toEqual(r.candidates.map((c) => [c.standing, c.amounts.weightLb]));
    // Put back, the wall is the wall it was.
    const back = await edit(model, (ctx) => { structural.steelWall(ctx, wallSpec("W-1", {}, WIND)); structural.keepSteelFramingSearch(ctx, "SW", null); });
    same(m, { ...back, elements: { ...back.elements } });
  });

  it("is one change, and one undo puts the framing, its acceptance and its results back", async () => {
    const m = await edit(await steelWall({}, WIND), (ctx) => structural.acceptSteelWall(ctx, "SW"));
    const r = await compare(m, "SW", WALL);
    const { output } = await run(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: WALL, keep: true }); });
    const commands = output.kind === "edits" ? output.batches : [];
    expect(commands).toHaveLength(1);
    const log: Changeset[] = [];
    const save = (head: ModelState, command: Command): ModelState => {
      const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `undo-${log.length}`, baseRevision: head.revision, actor: { id: "a", name: "A", kind: "human" }, command }, () => "2026-12-30T00:00:00.000Z", log));
      if (!d.ok) throw new Error(d.error.message);
      log.push(d.changeset);
      return d.model;
    };
    const applied = save(m, commands[0]!);
    expect(cfsWallOf(applied.elements, applied.elements.SW!)!).toMatchObject({ choice: "stale", settings: { layout: { stud: "600S162-43" } } });
    const undone = save(applied, { type: "undo", revision: applied.revision });
    // Every value and every other element: only the set's own count of its revisions moves on.
    const plain = (x: ModelState) => Object.fromEntries(Object.entries(x.elements).map(([id, e]) => [id, { ...e, version: 0, authoredRev: {} }]));
    expect(plain(undone)).toEqual(plain(m));
    expect(cfsWallOf(undone.elements, undone.elements.SW!)!.choice).toBe("current");
    expect(ranked(await compare(undone, "SW", WALL))).toEqual(ranked(r));
  });

  it("makes an acceptance stale, and keeps it for when the framing is put back", async () => {
    const m = await edit(await steelWall({}, WIND), (ctx) => structural.acceptSteelWall(ctx, "SW"));
    expect(cfsWallOf(m.elements, m.elements.SW!)!.choice).toBe("current");
    const r = await compare(m, "SW", WALL);
    expect((await ask(m, (ctx) => structural.previewSteelFraming(ctx, "SW", r.recommended!, WALL))).outstanding.join(" ")).toMatch(/puts that acceptance out of date/);
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: WALL }); });
    expect(cfsWallOf(next.elements, next.elements.SW!)!.choice).toBe("stale");
    const back = await edit(next, (ctx) => { structural.steelWall(ctx, wallSpec("W-1", {}, WIND)); });
    expect(cfsWallOf(back.elements, back.elements.SW!)!.choice).toBe("current");
  });

  it("refuses one that doesn't pass, and anything compared from other framing", async () => {
    const m = await steelWall({}, WIND);
    const r = await compare(m, "SW", WALL);
    const put = (model: ModelState, id: string) => failure(model, (ctx) => { structural.applySteelFraming(ctx, "SW", { id, basis: r.basis, search: WALL }); });
    expect(await put(m, r.candidates.find((c) => c.standing === "failed")!.id)).toMatch(/doesn't pass \(failed\)/);
    expect(await put(m, "c00000000")).toMatch(/no combination c00000000/);
    // More wind, another door, another edition: each is another comparison.
    const windier = await edit(m, (ctx) => { structural.steelWall(ctx, wallSpec("W-1", {}, { ...WIND, transversePsf: 45 })); });
    expect(await put(windier, r.recommended!)).toMatch(/has changed since this was compared/);
    const harder = await compare(windier, "SW", WALL);
    expect([harder.basis === r.basis, harder.candidates[0]!.label === r.candidates[0]!.label && harder.candidates[0]!.governs!.ratio === r.candidates[0]!.governs!.ratio]).toEqual([false, false]);
  });

  it("requires the comparison basis even in an untyped script, while preview remains read-only", async () => {
    const m = await steelWall({}, WIND);
    const q = { studs: ["600S162-43"], spacingsMm: [MM(24)], carries: CARRIES };
    const r = await compare(m, "SW", q);
    const id = r.recommended!;
    expect(id).toBeTruthy();
    const p = await ask(m, (ctx) => structural.previewSteelFraming(ctx, "SW", id, q));
    expect(p.after.standing).toBe("feasible");
    expect(p.reactions).toContainEqual(expect.objectContaining({ at: "each common stud", beforeLb: 100, afterLb: 150 }));
    const missing = { id, search: q } as unknown as Parameters<typeof structural.applySteelFraming>[2];
    expect(await failure(m, (ctx) => { structural.applySteelFraming(ctx, "SW", missing); })).toMatch(/basis/i);
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { ...missing, basis: r.basis }); });
    expect(cfsWallOf(next.elements, next.elements.SW!)!.settings.design!.studAxialLb).toBe(150);
  });

  it("keeps a full six-steel search readable on the model and its sheet", async () => {
    const m = await steelWall();
    const steels = Array.from({ length: 6 }, (_, i) => ({ name: "Grade 33 #" + i, fyKsi: 33, fuKsi: 45, trackFuKsi: 45, source: S }));
    const q = { studs: ["600S162-54", "600S162-43"], steels, carries: CARRIES };
    const r = await compare(m, "SW", q);
    expect(r.recommended).toBeTruthy();
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: q, keep: true }); });
    expect(cfsKeptSearch(next.elements.SW!).kept?.search.steels).toEqual(steels);
    expect((await compare(next, "SW")).searched.possible).toBe(12);
    expect(JSON.stringify(CFS_OPTIONS_SHEET.build(next, { subjectId: "SW" } as Parameters<typeof CFS_OPTIONS_SHEET.build>[1]))).toContain("AS FIRST DRAWN");
  });

  it("does not overwrite the user's bridging named as first drawn", async () => {
    const m = await steelWall({}, WIND);
    const bridgings = [{ name: "as first drawn", bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 1220 } }];
    const q = { studs: ["600S162-43"], spacingsMm: [MM(24)], bridgings, carries: CARRIES };
    const r = await compare(m, "SW", q);
    expect(r.recommended).toBeTruthy();
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: q, keep: true }); });
    expect(cfsKeptSearch(next.elements.SW!).kept?.search.bridgings).toEqual(bridgings);
    expect((await compare(next, "SW")).searched.possible).toBe(1);
    expect(JSON.stringify(CFS_OPTIONS_SHEET.build(next, { subjectId: "SW" } as Parameters<typeof CFS_OPTIONS_SHEET.build>[1]))).toContain("AS FIRST DRAWN");
  });

  it("lists the steel and bridging it had, once others are put on", async () => {
    const steels = [{ name: "Grade 33", fyKsi: 33, fuKsi: 45, trackFuKsi: 45, source: S }];
    const m = await steelWall();
    const q = { studs: ["600S162-54", "600S162-43"], steels, carries: CARRIES };
    const r = await compare(m, "SW", q);
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: q, keep: true }); });
    // Named, so that a schedule can still work out what it had.
    expect(CFS_OPTIONS_SHEET.build(next, { subjectId: "SW" } as Parameters<typeof CFS_OPTIONS_SHEET.build>[1])).toMatchObject({ sections: [expect.objectContaining({ rows: expect.arrayContaining([expect.arrayContaining([expect.stringMatching(/^AS FIRST DRAWN/)])]) }), expect.anything()] });
    expect(cfsKeptSearch(next.elements.SW!).kept).toMatchObject({ first: { steel: "as first drawn", stud: "600S162-54" }, search: { steels: [{ name: "Grade 33" }, { name: "as first drawn", fyKsi: 50 }] } });
  });
});

describe("on a sheet and in a guest's copy", () => {
  const sheet = (m: ModelState) => { const r = CFS_OPTIONS_SHEET.build(m, { subjectId: "SW" } as Parameters<typeof CFS_OPTIONS_SHEET.build>[1]); if ("refused" in r) throw new Error(r.refused); return r; };
  it("prints what it had, what it has and why the others don't pass, from the model as it is", async () => {
    const m = await steelWall({}, WIND);
    const r = await compare(m, "SW", WALL);
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: WALL, keep: true }); });
    const [choices, why, looked] = sheet(next).sections!;
    const rows = (choices as unknown as { rows: string[][] }).rows;
    expect(rows.find((x) => x[0]!.startsWith("AS FIRST DRAWN"))).toEqual([expect.stringContaining('600S162-54, at 16"'), expect.stringMatching(/ lb$/), expect.any(String), expect.any(String), expect.any(String), "PASSES"]);
    expect(rows.find((x) => x[0]!.startsWith("IN THE MODEL"))![0]).toContain('600S162-43, at 24"');
    expect((why as unknown as { rows: string[][] }).rows.every((x) => /reaction on the web/i.test(x[1]!))).toBe(true);
    expect(JSON.stringify(looked)).toMatch(/Now, against first drawn.*less steel/);
    // A set with no search says so rather than print an empty table.
    expect(CFS_OPTIONS_SHEET.build(m, { subjectId: "SW" } as Parameters<typeof CFS_OPTIONS_SHEET.build>[1])).toMatchObject({ refused: expect.stringMatching(/keeps no choices/) });
  });

  it("gives a guest none of the choices, their sources or their results", async () => {
    const SECRET = "Private quote 5519";
    const m = await edit(await steelWall(), (ctx) => { structural.keepSteelFramingSearch(ctx, "SW", { studs: ["600S162-43"], carries: { ...CARRIES, steel: [{ section: "600S162-43", fyKsi: 50, fuKsi: 65, source: SECRET }] } }); });
    expect(JSON.stringify(m.elements)).toContain(SECRET);
    const guest = playCopy(m).model as ModelState;
    expect(JSON.stringify(guest)).not.toMatch(/Private quote|cfs_search/);
    expect(await failure(guest, (ctx) => void structural.optimizeSteelFraming(ctx, "SW", { studs: ["600S162-43"] }))).toMatch(/no loads|drawing only|can't|no steel framing/);
  });
});
