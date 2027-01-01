// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What goes with steel framing to another choice, and what doesn't (CFS-P5-05). Loads that depend on the framing's
 * geometry are worked out again for each choice, and the building's stay as stated. A strength, a brace, a share of
 * load or a calculation done elsewhere was stated for the framing as it is: it holds for another only where a claim
 * says so for that choice. Otherwise the choice is incomplete, and never passes. Everything stated here is synthetic.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { structural, type SteelFramingComparison, type SteelFramingSearch } from "@permitzip/bim-script";
import { cfsDeckOf, cfsKeptSearch, cfsWallOf } from "../src";
import { cfsDeckTrial } from "../src/cfs/cfs-deck-from-model";
import { CFS_EVIDENCE } from "../src/cfs/cfs-evidence";
import { cfsFramingSettings, readCfsSearch, settingsFor, type CfsChange, type CfsMade } from "../src/cfs/cfs-search";
import { cfsWallTrial } from "../src/cfs/cfs-wall-from-model";
import { ask, CARRIES, compare, connections, HOLDS, S, SUPPLY, steelFloor, steelWall, strength } from "./fixtures/steel-choices";
import { edit, failure, FT, IN } from "./fixtures/steel-deck";

type Candidate = SteelFramingComparison["candidates"][number];
type Claims = NonNullable<NonNullable<SteelFramingSearch["carries"]>["evidence"]>;
type For = Claims[number]["for"];
const MM = (inches: number) => inches * IN;
const WHY = "Synthetic: detail 4";
const claim = (to: For, ...of: string[]): Claims => [{ of, for: to, why: WHY }];
/** Everything but these is said to hold. */
const allBut = (...not: string[]): Claims => claim("listed", ...[...CFS_EVIDENCE].filter((x) => !not.includes(x)));
/** The names a choice still asks for. */
const asked = (c: Candidate) => c.reasons.flatMap((x) => /carries\.evidence, of (.+), says for which/.exec(x)?.[1]?.split(", ") ?? []).sort();
const own = (c: Candidate) => asked(c).filter((x) => !x.startsWith("separately."));
const only = async (m: ModelState, set: string, search: SteelFramingSearch, evidence: Claims = []): Promise<Candidate> =>
  (await compare(m, set, { ...search, carries: { studLoad: S, steel: SUPPLY, ...(evidence.length ? { evidence } : {}) } })).candidates[0]!;
const made = (m: ModelState, set: string, search: object, change: CfsChange): CfsMade => {
  const s = cfsFramingSettings(m.elements[set]!)!.settings;
  const q = readCfsSearch(s.kind, search);
  if ("refused" in q) throw new Error(q.refused);
  const r = settingsFor(s, q, change);
  if ("refused" in r) throw new Error(r.refused);
  return r;
};

describe("loads", () => {
  it("works a joist's load out again for its spacing, from the floor's own load per area", async () => {
    const m = await steelFloor();
    const demand = (inches: number) => {
      const { input } = made(m, "SF", { spacingsMm: [MM(inches)] }, { spacingMm: MM(inches) });
      if (input.kind === "wall") throw new Error("a wall");
      expect(input.deck.design).toMatchObject({ steadyPsf: 15, patternPsf: 40 });
      const r = cfsDeckTrial(m.elements, m.elements.SF!, input.deck);
      if ("refused" in r) throw new Error(r.refused);
      const joists = r.rows.find((x) => x.target === "Joists")!.checks;
      return { total: r.supportLoads.reduce((sum, x) => sum + (x.steadyLb ?? 0), 0), bending: joists.find((c) => c.key === "sagging")!.demand!, tail: r.rows.find((x) => x.target === "Connection: Tail to header")!.checks[0]! };
    };
    const [narrow, now, wide] = [demand(12), demand(16), demand(24)];
    // Joists 16 ft long at 55 psf: the moment is the load per foot of joist times L²/8, so it goes with the spacing.
    expect(now.bending / narrow.bending).toBeCloseTo(16 / 12, 6);
    expect(wide.bending / narrow.bending).toBeCloseTo(2, 6);
    // The hanger's strength is one hanger's, and stays. What it has to hold goes with the spacing.
    expect([narrow, now, wide].map((x) => x.tail.capacity)).toEqual([12_000, 12_000, 12_000]);
    expect(wide.tail.demand!).toBeGreaterThan(narrow.tail.demand! * 1.4);
    // The walls under it get the same floor whatever the spacing: 15 psf on 16 ft by 12 ft less the hole. Where the joists land beside it moves a few pounds.
    for (const x of [narrow, wide]) { expect(x.total).toBeGreaterThan(2500); expect(x.total / now.total).toBeCloseTo(1, 2); }
  });

  it("keeps the load along a wall whatever the studs' spacing, and says when nobody confirmed that it is spread", async () => {
    const lifted = { uplift: { combination: S, source: S, studLb: 120, headerPlf: 30, screws: { size: "No. 10-16", diameterIn: 0.19, count: 2, nominalShearLb: 1500, edgeIn: 0.6, source: S } } };
    const m = await steelWall({}, { studAxialLb: 900 }, { systems: lifted as never });
    const perFoot = (inches: number, said: boolean) => {
      const r = made(m, "SW", { spacingsMm: [MM(inches)], ...(said ? { carries: { studLoad: S } } : {}) }, { spacingMm: MM(inches) });
      if (r.input.kind !== "wall") throw new Error("not a wall");
      const { design, systems } = r.input.wall;
      return { r, along: (design!.studAxialLb! * 12) / inches, up: (systems!.uplift!.studLb! * 12) / inches, transverse: design!.transversePsf, over: [design!.headerPlf, systems!.uplift!.headerPlf] };
    };
    for (const said of [true, false]) for (const inches of [12, 16, 24]) {
      const { r, along, up, transverse, over } = perFoot(inches, said);
      expect([along, up, transverse, over]).toEqual([expect.closeTo(675, 6), expect.closeTo(90, 6), 15, [{ "*": 200 }, 30]]);
      expect(r.unproven.some((x) => /carries\.studLoad/.test(x))).toBe(!said && inches !== 16);
    }
    // Taken up either way, so an unconfirmed load is never a lighter one.
    const trial = perFoot(24, false).r.input;
    const row = trial.kind === "wall" ? cfsWallTrial(m.elements, m.elements.SW!, trial.wall) : { refused: "" };
    expect("refused" in row ? row.refused : row.settings.design!.studAxialLb).toBe(1350);
  });

  it("never drops a load given to one member, and won't call it settled somewhere else", async () => {
    const m = await steelFloor({ members: { J3: { points: [{ atMm: 2000, loadLb: 100 }], source: S } } });
    const c = await only(m, "SF", { spacingsMm: [MM(12)] }, HOLDS);
    expect([c.standing, c.reasons.join(" ")]).toEqual(["incomplete", expect.stringMatching(/J3 by name/)]);
    const { input } = made(m, "SF", { spacingsMm: [MM(12)] }, { spacingMm: MM(12) });
    expect(input.kind === "floor" && input.deck.design!.members).toMatchObject({ J3: { points: [{ loadLb: 100 }] } });
  });
});

describe("another spacing", () => {
  it("asks for bracing and what was settled elsewhere, and not for one connection's strength", async () => {
    const floor = await only(await steelFloor(), "SF", { spacingsMm: [MM(12)] });
    expect([floor.standing, own(floor)]).toEqual(["incomplete", ["bracing", "carrier_bracing"]]);
    expect(asked(floor)).toContain("separately.supports");
    const wall = await only(await steelWall(), "SW", { spacingsMm: [MM(12)] });
    expect([wall.standing, own(wall)]).toEqual(["incomplete", ["bracing"]]);
  });

  it("holds only for the spacings a claim names", async () => {
    const m = await steelFloor();
    const say = (...at: number[]) => claim({ spacingMm: at.map(MM) }, "bracing", "carrier_bracing", ...[...CFS_EVIDENCE].filter((x) => x.startsWith("separately.")));
    const q = { spacingsMm: [MM(12)] };
    const good = await only(m, "SF", q, say(12));
    expect([good.standing, good.carried]).toEqual(["feasible", [expect.stringMatching(/^What braces the members; What braces the beams; .*holds here too: Synthetic: detail 4$/)]]);
    expect((await only(m, "SF", q, say(24))).standing).toBe("incomplete");
  });
});

describe("another section", () => {
  it("doesn't take a stated strength to heavier steel either, unless someone says so", async () => {
    const m = await steelFloor();
    const q = { joists: ["1000S162-68"] };
    const silent = await only(m, "SF", q);
    expect(silent.standing).toBe("incomplete");
    expect(own(silent)).toEqual(["bracing", "carrier_bracing", "header_trimmer", "joist_beam", "pair_ties", "seat", "tail_header"]);
    const but = await only(m, "SF", q, allBut("tail_header"));
    expect([but.standing, asked(but)]).toEqual(["incomplete", ["tail_header"]]);
    // For the joist and the header named, and for both together.
    const both = { joists: ["1000S162-68"], headers: ["1000S162-68"] };
    const say = (...to: For[]) => only(m, "SF", both, [...allBut("tail_header"), ...to.flatMap((x) => claim(x, "tail_header"))]);
    expect(await say({ joist: ["1000S162-68"], header: { leastMils: 54 } })).toMatchObject({ standing: "feasible", carried: expect.arrayContaining([expect.stringMatching(/Connection tail header; .*holds here too/)]) });
    expect(asked(await say({ joist: ["1000S162-97"], header: { leastMils: 54 } }))).toEqual(["tail_header"]);
    expect(asked(await say({ joist: ["1000S162-68"] }))).toEqual(["tail_header"]);
    // Two claims that each answer for half of the change say nothing of both at once.
    expect(asked(await say({ joist: ["1000S162-68"] }, { header: ["1000S162-68"] }))).toEqual(["tail_header"]);
  });

  it("reads a least thickness as the same section in that steel or thicker", async () => {
    const m = await steelFloor();
    const of = async (joist: string, to: { leastMils: number; mostMils?: number }) => own(await only(m, "SF", { joists: [joist] }, [...allBut("tail_header"), ...claim({ joist: to }, "tail_header")]));
    expect(await of("1000S162-68", { leastMils: 54, mostMils: 68 })).toEqual([]);
    expect(await of("1000S162-97", { leastMils: 54 })).toEqual([]);
    expect(await of("1000S162-97", { leastMils: 54, mostMils: 68 })).toEqual(["tail_header"]);
    expect(await of("1000S162-68", { leastMils: 97 })).toEqual(["tail_header"]);
    // Thick enough, and another flange.
    expect(await of("1000S200-68", { leastMils: 54 })).toEqual(["tail_header"]);
  });

  it("asks a wall for its brace, its header's ends, its anchors and its hold-downs", async () => {
    const systems = {
      header: { assembly: "back_to_back", detail: S, webShare: { each: "half", flanges: "fastened", source: S }, fasteners: { spacingIn: 3, gaugeIn: 5, tensionLb: 3000, source: S }, ends: strength(1600) }, openings: { bracedIn: "held", bracingSource: S, end: { availableLb: 900, source: S } },
      anchors: { spacingMm: MM(32), shearLb: 900, tensionLb: 1500, bearingLb: 4000, source: S },
      uplift: { combination: S, source: S, studLb: 60, screws: { size: "No. 10-16", diameterIn: 0.19, count: 2, nominalShearLb: 1500, edgeIn: 0.6, source: S }, offAnchorIn: 4, holdDown: { availableLb: 900, netAreaIn2: 0.3, source: S }, opening: { headerTieLb: 800, holdDownLb: 900, kingNetAreaIn2: 0.3, source: S } },
    };
    delete (systems.header.ends as { upliftLb?: number }).upliftLb;
    const m = await steelWall({}, {}, { systems: systems as never });
    const of = async (q: SteelFramingSearch) => own(await only(m, "SW", q));
    expect(await of({ studs: ["600S162-68"] })).toEqual(["anchors", "bracing", "header_ends", "hold_downs", "opening_bracing", "opening_ties", "opening_track_ends", "web_share"]);
    expect(await of({ spacingsMm: [MM(12)] })).toEqual(["anchor_offset", "bracing", "hold_downs", "opening_bracing"]);
    // Another header, and the same one put together another way: not the load it splits between its webs either.
    expect(await of({ headers: ["800S162-68"] })).toEqual(["header_ends", "header_fasteners", "opening_ties", "web_share"]);
    expect(await of({ headerAssemblies: ["box"] })).toEqual(["header_detail", "header_ends", "header_fasteners", "opening_ties", "web_share"]);
    expect(await of({ jacks: [2] })).toEqual(["header_ends", "opening_ties"]);
  });

  it("sees an opening give up a header of its own", async () => {
    const id = Object.values((await steelWall()).elements).find((e) => e.kind === "opening")!.id;
    const m = await steelWall({ header: "800S162-54", openings: { [id]: { header: "800S162-68" } } }, {}, { systems: { header: { assembly: "box", detail: S, ends: { availableLb: 1600, source: S } } } as never });
    // The wall's usual header is listed, and the only opening doesn't have it.
    expect(own(await only(m, "SW", { headers: ["800S162-54"] }))).toEqual(["header_ends"]);
  });
});

describe("another connection", () => {
  const GIRDER = { id: "G1", x: 8 * FT, y: 6 * FT, size: "1000S250-97", plies: 2 as const, postsMm: [0, 6 * FT, 12 * FT], post: "600S162-54", postPlies: 2 as const, postBaseMm: 0 };
  it("asks for what joins the part that changed, and no more", async () => {
    const m = await steelFloor({}, { girders: [GIRDER] });
    const c = await only(m, "SF", { girders: { G1: { sizes: ["1000S250-68"] } } });
    expect(own(c)).toEqual(["carrier_bracing", "girder_seat", "joist_beam", "pair_ties", "post_ends"]);
  });

  it("goes by a product's document for the steel it covers, and by nothing for the rest", async () => {
    const clip = (limits: object) => ({
      product: { kind: "clip", name: "Synthetic clip", document: "Synthetic C-4", evidence: "calculated", method: "ASD", strengths: { downLb: 9000, upLb: 3000 }, limits: { substrate: "steel", ...limits } },
      installed: { substrate: "steel", supportMils: 54, source: S },
    });
    const of = async (limits: object, q: SteelFramingSearch, layout: object = { header: "1000S162-68", trimmer: "1000S162-68" }) => own(await only(await steelFloor({ connections: connections({ tail_header: clip(limits) }) }, layout), "SF", q)).includes("tail_header");
    // The document's least steel is checked against the joist's own, so a thicker one is its business.
    expect(await of({ memberMils: 54 }, { joists: ["1000S162-68"] })).toBe(false);
    // A header of the joists' own size, stated or not, changes with them.
    expect(await of({ memberMils: 54 }, { joists: ["1000S162-68"] }, {})).toBe(true);
    expect(await of({}, { joists: ["1000S162-68"] })).toBe(true);
    expect(await of({ memberMils: 54 }, { joists: ["1000S200-54"] })).toBe(true);
    // installed describes the header there was.
    expect(await of({ memberMils: 54 }, { headers: ["1000S162-97"] })).toBe(true);
  });

  it("won't put on what was compared with another strength, or with another claim", async () => {
    const m = await steelFloor();
    const q = { joists: ["1000S162-68"], carries: CARRIES };
    const r = await compare(m, "SF", q);
    const id = r.candidates[0]!.id;
    expect(r.candidates[0]!.standing).toBe("feasible");
    const put = (model: ModelState, search: SteelFramingSearch) => failure(model, (ctx) => void structural.applySteelFraming(ctx, "SF", { id, basis: r.basis, search }));
    const weaker = await steelFloor({ connections: connections({ seat: strength(11_000) }) });
    expect(await put(weaker, q)).toMatch(/changed since this was compared/);
    expect(await put(m, { ...q, carries: { ...CARRIES, evidence: allBut("seat") } })).toMatch(/changed since this was compared/);
  });
});

describe("evidence that is missing", () => {
  it("leaves a connection with no strength open, whatever is claimed", async () => {
    const { tail_header: _, ...none } = connections();
    const c = await only(await steelFloor({ connections: none }), "SF", { joists: ["1000S162-68"] }, HOLDS);
    expect([c.standing, c.reasons.join(" ")]).toEqual(["incomplete", expect.stringMatching(/tail to header|tail_header/i)]);
  });

  it("recommends nothing, applies nothing and says what to state", async () => {
    const m = await steelFloor();
    const q = { joists: ["1000S162-68"] };
    const r = await compare(m, "SF", q);
    expect([r.outcome, r.recommended, r.candidates[0]!.standing]).toEqual(["none", null, "incomplete"]);
    expect(r.candidates[0]!.reasons[0]).toMatch(/^Stated for the framing as it is, with nothing to show it holds here \(joists\): What braces the members/);
    expect(await failure(m, (ctx) => void structural.applySteelFraming(ctx, "SF", { id: r.candidates[0]!.id, basis: r.basis, search: q }))).toMatch(/doesn't pass \(incomplete\)/);
  });

  it("doesn't take the old bracing for new bridging that says nothing of it", async () => {
    const strap = { widthIn: 1.5, mils: 43, rowsMm: [MM(48), MM(96), MM(144)] };
    const held = { topIn: 48, bottomIn: "held", source: S };
    const m = await steelFloor({ bracing: held }, { bridging: strap });
    const of = async (more: object) => own(await only(m, "SF", { bridgings: [{ name: "wider strap", bridging: { ...strap, widthIn: 2 }, ...more }] } as SteelFramingSearch));
    expect([await of({}), await of({ bracing: held })]).toEqual([["bracing"], []]);
    // Listed by another name, and what the floor has.
    expect(asked(await only(m, "SF", { bridgings: [{ name: "today's", bridging: strap }] } as SteelFramingSearch))).toEqual([]);
  });

  it("refuses a claim about nothing it knows", async () => {
    const m = await steelFloor();
    const no = (evidence: unknown) => failure(m, (ctx) => void structural.optimizeSteelFraming(ctx, "SF", { joists: ["1000S162-68"], carries: { evidence } } as never));
    expect(await no(claim("listed", "strengths"))).toMatch(/has no "strengths"/);
    expect(await no(claim({ joists: ["1000S162-68"] }, "seat"))).toMatch(/"joists", which is not a choice/);
    expect(await no([{ of: ["seat"], why: WHY }])).toMatch(/for/);
    expect(await no([{ of: ["seat"], for: "listed" }])).toMatch(/why/);
  });
});

describe("once it is on", () => {
  it("keeps the reason with the framing, asked to or not, and leaves the acceptance out of date", async () => {
    const m = await edit(await steelWall({}, { studAxialLb: 100, transversePsf: 35, servicePsf: 35 }), (ctx) => structural.acceptSteelWall(ctx, "SW"));
    const q = { studs: ["600S162-43"], carries: { ...CARRIES, evidence: claim("listed", ...CFS_EVIDENCE) } };
    const r = await compare(m, "SW", q);
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: q }); });
    expect(JSON.stringify(cfsKeptSearch(next.elements.SW!).kept)).toContain(WHY);
    expect(cfsWallOf(next.elements, next.elements.SW!)!.choice).toBe("stale");
    // With no other choice in it, nothing is carried and nothing is kept.
    expect(cfsKeptSearch(m.elements.SW!).kept).toBeNull();
  });

  it("doesn't put its reasons over another search that is kept, unless told to", async () => {
    const wide = { studs: ["600S162-43", "600S162-54"], spacingsMm: [MM(16), MM(24)], carries: CARRIES };
    const m = await edit(await steelWall({}, { studAxialLb: 100, transversePsf: 35, servicePsf: 35 }), (ctx) => structural.keepSteelFramingSearch(ctx, "SW", wide));
    const q = { studs: ["600S162-43"], carries: CARRIES };
    const r = await compare(m, "SW", q);
    const put = (search: SteelFramingSearch | undefined, id: string, basis: string, keep?: boolean) => (ctx: Parameters<Parameters<typeof edit>[1]>[0]) => { structural.applySteelFraming(ctx, "SW", { id, basis, ...(search ? { search } : {}), ...(keep ? { keep } : {}) }); };
    expect(await failure(m, put(q, r.recommended!, r.basis))).toMatch(/keeps another search .* keep: true/);
    expect(cfsKeptSearch((await edit(m, put(q, r.recommended!, r.basis, true))).elements.SW!).kept!.search).toMatchObject({ studs: ["600S162-43"] });
    // The one that is kept needs no telling.
    const own_ = await ask(m, (ctx) => structural.optimizeSteelFraming(ctx, "SW"));
    expect(cfsKeptSearch((await edit(m, put(undefined, own_.recommended!, own_.basis))).elements.SW!).kept!.search).toMatchObject({ spacingsMm: [MM(16), MM(24)] });
  });

  it("asks the older list of wall options the same", async () => {
    const m = await steelWall();
    const rows = await ask(m, (ctx) => structural.steelWallOptions(ctx, "SW", [{ name: "as is" }, { name: "68 mil", stud: "600S162-68", track: "600T125-68" }]));
    expect(rows.map((x) => [x.name, x.verdict])).toEqual([["as is", "fits"], ["68 mil", "open"]]);
    expect(rows[1]!.reasons.join(" ")).toMatch(/\(studs, track\): What the bridging holds|\(studs\): What the bridging holds/);
  });

  it("has a floor and a roof's connections, and every item settled elsewhere, in its list", async () => {
    const floor = cfsDeckOf((await steelFloor()).elements, (await steelFloor()).elements.SF!)!.settings.design!;
    for (const k of [...Object.keys(floor.connections), ...Object.keys(floor.separately).map((x) => `separately.${x}`)]) expect(CFS_EVIDENCE.has(k)).toBe(true);
  });
});
