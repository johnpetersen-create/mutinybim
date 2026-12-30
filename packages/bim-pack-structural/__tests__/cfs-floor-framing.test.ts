/**
 * @jest-environment node
 *
 * Steel floor framing read against a model, built with the script kit: a 16 ft x 12 ft floor on two 5-1/2 in walls,
 * with 1000S162-54 joists at 16 in and a 4 ft x 3 ft hole. Loads, sizes and strengths are synthetic.
 */
import { asElementId, fieldProviderRegistry, playCopy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, checks, parts as partKit, routes, structural, units, type SteelFloorSpec } from "@permitzip/bim-script";
import { houseFramingCommands, proposeHouseFraming, cfsDeckMemberId, cfsGross, floorFramingOf, planCfsDeckSave, savedCfsDeckPartIds, parseCfsDesignation } from "../src";
import { cfsDeckStrips } from "../src/cfs/cfs-deck-design";
import { CFS_DECK_CLASH_RULE_ID } from "../src/cfs/cfs-deck-lint";
import { CFS_DECK_BODIES, CFS_DECK_PLAN_GRAPHICS, cfsDeckSheet, cfsDeckTakeoff } from "../src/cfs/cfs-deck-views";
import { shaftCommand, withShafts } from "./fixtures/floor-shaft-pack";
import { DESIGN, apply, edit, errorsOf, failure, floor, ft, FT, HOLE, IN, inch, keysOf, read, row, run, wall, WALL_TOP } from "./fixtures/steel-deck";

const codes = (r: ReturnType<typeof read>) => r.findings.map((f) => f.code);
const GIRDER: NonNullable<NonNullable<SteelFloorSpec["layout"]>["girders"]>[number] = { id: "G1", x: 8 * FT, y: 6 * FT, size: "1000S250-97", plies: 2, postsMm: [0, 6 * FT, 12 * FT], post: "600S162-54", postPlies: 2, postBaseMm: 0 };

describe("layout", () => {
  it("refuses repeated bridging, blocking and post stations in the floor layout", async () => {
    const m = await floor({ skipFrame: true });
    const refuse = (extra: Partial<SteelFloorSpec["layout"]>) => failure(m, (ctx) => void structural.steelFloor(ctx, {
      floor: "FL2", layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 406.4, directionDeg: 0, supports: ["wW-1", "wE-1"], ...extra },
    }));
    expect(await refuse({ bridging: { widthIn: 1.5, mils: 43, rowsMm: [1000, 1000] } })).toMatch(/Bridging rows must be distinct/);
    expect(await refuse({ blockingRowsMm: [1000, 1000] })).toMatch(/Blocking rows must be distinct/);
    expect(await refuse({ girders: [{ ...GIRDER, postsMm: [0, 1000, 0] }] })).toMatch(/Post positions must be distinct/);
  });

  it("lays joists, rim and band track, headers, trimmers and tails from the floor and its hole", async () => {
    const r = read(await floor(), "SF");
    expect(errorsOf(r)).toEqual([]);
    expect(r.complete).toBe(true);
    const by = (role: string) => r.members.filter((m) => m.role === role);
    // Joists at 16 in: 1 to 8, with 4 and 5 cut by the hole (4 ft to 7 ft) and 3 taken by its trimmer at 48 in.
    expect(by("joist").map((m) => m.key.split(":")[0])).toEqual(["J1", "J2", "J6", "J7", "J8"]);
    expect(by("tail_joist")).toHaveLength(4);
    expect(by("trimmer")).toHaveLength(4);
    expect(by("header")).toHaveLength(4);
    expect([by("rim_track").length, by("band_track").length]).toEqual([2, 2]);
    const j1 = by("joist")[0]!;
    // 16 ft less two 0.0566 in webs of rim track.
    expect(j1.lengthMm / IN).toBeCloseTo(192 - 2 * 0.0566, 1);
    expect(j1.zMin / IN).toBeCloseTo(WALL_TOP, 3);
    expect(j1.zMax / IN).toBeCloseTo(119.25, 3);
    expect(j1.supports.map((s) => [s.id, s.end])).toEqual([["wW-1", "seat"], ["wE-1", "seat"]]);
    // The header is the hole's 3 ft, less nothing: it runs between the trimmers' faces, hung at both ends.
    expect(by("header")[0]!.lengthMm / IN).toBeCloseTo(36, 1);
    expect(by("header")[0]!.supports.map((s) => s.end)).toEqual(["hung", "hung"]);
    // A pair stands back to back: its webs face each other.
    expect(by("trimmer").map((m) => m.web)).toEqual([-1, 1, 1, -1]);
  });

  it("frames a hosted shaft exactly like the same drawn opening and rejects overlapping voids", async () => {
    const drawn = await floor(), plain = await floor({ holes: [] });
    withShafts(() => {
      const shaft = (id: string, x: number) => shaftCommand(id, "FL2", "L2", { x: x * IN, y: 66 * IN }, 48 * IN, 36 * IN);
      const before = read(plain, "SF");
      const host = apply(plain, [shaft("SH1", 144)]);
      const result = read(host, "SF");
      expect(result.members).toEqual(read(drawn, "SF").members);
      expect(result.dependsOn).toContain("SH1");
      expect(result.rows).not.toBe(before.rows);
      expect(result.rows).toEqual(read(drawn, "SF").rows);
      expect(read(plain, "SF").rows).toEqual(before.rows);
      const both = read(apply(host, [shaft("SH2", 150)]), "SF");
      expect(codes(both)).toContain("openings-overlap");
      expect(both.members).toEqual([]);
    });
  });

  it("draws each section as its web, flanges and lips, not a box", async () => {
    const r = read(await floor(), "SF");
    const j = r.members.find((m) => m.role === "joist")!;
    expect(j.pieces).toHaveLength(5);
    const across = (p: (typeof j.pieces)[number]) => { const y = p.outline.map((q) => q.y); return Math.max(...y) - Math.min(...y); };
    const area = j.pieces.reduce((sum, p) => sum + across(p) * (p.z1 - p.z0), 0) / IN ** 2;
    const shape = parseCfsDesignation("1000S162-54");
    if (!shape.ok) throw new Error(shape.reason);
    // Square bends hold a little more steel than round ones, and a solid 1-5/8 x 10 would be 30 times as much.
    expect(area).toBeGreaterThan(cfsGross(shape.shape).areaIn2);
    expect(area).toBeLessThan(cfsGross(shape.shape).areaIn2 * 1.05);
    const track = r.members.find((m) => m.role === "rim_track")!;
    expect(track.pieces).toHaveLength(3);
    // The track wraps the joists: its inside is their depth.
    expect(track.dropMm / IN).toBeCloseTo(10 + 2 * 0.0566, 2);
  });

  it("lays out from either end", async () => {
    // 12 ft 4 in wide, so the two ends give different joists.
    const outline = [[0, 0], [16, 0], [16, 12 + 1 / 3], [0, 12 + 1 / 3]] as const;
    const walls = (ctx: Parameters<typeof wall>[0]) => { wall(ctx, "wW", [2.75, 0], [2.75, 148]); wall(ctx, "wE", [189.25, 0], [189.25, 148]); };
    const at = async (layoutFrom: "min" | "max") => read(await floor({ holes: [], outline, walls, layout: { layoutFrom } }), "SF").members.filter((m) => m.role === "joist").map((m) => Math.round((m.a.y / IN) * 100) / 100).sort((a, b) => a - b);
    const [low, high] = [await at("min"), await at("max")];
    expect(low[0]).toBeCloseTo(16, 1);
    expect(148 - (high[high.length - 1] ?? 0)).toBeCloseTo(16, 1);
    expect(low).not.toEqual(high);
  });

  it("runs the joists the other way when asked", async () => {
    const walls = (ctx: Parameters<typeof wall>[0]) => { wall(ctx, "wS", [0, 2.75], [192, 2.75]); wall(ctx, "wN", [0, 141.25], [192, 141.25]); };
    const r = read(await floor({ walls, layout: { directionDeg: 90, supports: ["wS-1", "wN-1"] } }), "SF");
    expect(errorsOf(r)).toEqual([]);
    const j = r.members.find((m) => m.role === "joist")!;
    expect(Math.abs(j.a.x - j.b.x)).toBeLessThan(1e-6);
    expect(j.lengthMm / IN).toBeCloseTo(144 - 0.113, 1);
  });

  it("frames a floor turned 30 degrees the same as one that isn't", async () => {
    const turn = (x: number, y: number) => ({ x: x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6), y: x * Math.sin(Math.PI / 6) + y * Math.cos(Math.PI / 6) });
    const straight = read(await floor({ holes: [] }), "SF");
    const p = (x: number, y: number): [number, number] => { const q = turn(x, y); return [q.x, q.y]; };
    const m = await floor({ holes: [], outline: [p(0, 0), p(16, 0), p(16, 12), p(0, 12)], walls: (ctx) => { wall(ctx, "wW", p(2.75, 0), p(2.75, 144)); wall(ctx, "wE", p(189.25, 0), p(189.25, 144)); }, layout: { directionDeg: 30 } });
    const turned = read(m, "SF");
    expect(errorsOf(turned)).toEqual([]);
    const shape = (r: typeof turned) => r.members.map((x) => [x.key, Math.round(x.lengthMm), Math.round(x.zMin)]);
    expect(shape(turned)).toEqual(shape(straight));
    const at = turned.members.find((x) => x.key.startsWith("J1:"))!;
    const was = straight.members.find((x) => x.key.startsWith("J1:"))!;
    const q = turn(was.a.x, was.a.y);
    expect([at.a.x, at.a.y]).toEqual([expect.closeTo(q.x, 0), expect.closeTo(q.y, 0)]);
  });

  it("frames an L-shaped floor over a wall at its inside corner", async () => {
    const outline = [[0, 0], [16, 0], [16, 6], [8, 6], [8, 12], [0, 12]] as const;
    const walls = (ctx: Parameters<typeof wall>[0]) => { wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [189.25, 0], [189.25, 72]); wall(ctx, "wM", [93.25, 72], [93.25, 144]); };
    const r = read(await floor({ holes: [], outline, walls, layout: { supports: ["wW-1", "wE-1", "wM-1"] } }), "SF");
    expect(errorsOf(r)).toEqual([]);
    const lengths = new Set(r.members.filter((m) => m.role === "joist").map((m) => Math.round(m.lengthMm / IN)));
    expect([...lengths].sort((a, b) => a - b)).toEqual([96, 192]);
    // Six edges, six tracks.
    expect(r.members.filter((m) => m.role === "rim_track" || m.role === "band_track")).toHaveLength(6);
  });

  it("carries the joists on a girder of two sections on posts, cut or continuous over it", async () => {
    const cut = read(await floor({ holes: [], layout: { girders: [GIRDER] } }), "SF");
    expect(errorsOf(cut)).toEqual([]);
    // Legacy saved steel layouts include the walls read at the girder elevation.
    expect(cut.signature).toBe("fd096756");
    expect(cut.members.filter((m) => m.key.startsWith("J1:")).map((m) => m.supports.map((s) => s.id))).toEqual([["wW-1", "G1"], ["G1", "wE-1"]]);
    const girder = cut.members.filter((m) => m.role === "girder");
    expect(girder).toHaveLength(4);
    // Dropped: its top is the joists' underside.
    expect(girder[0]!.zMax / IN).toBeCloseTo(WALL_TOP, 3);
    expect(cut.members.filter((m) => m.role === "post")).toHaveLength(6);
    const over = read(await floor({ holes: [], layout: { girders: [GIRDER], continuous: true } }), "SF");
    expect(over.members.find((m) => m.key.startsWith("J1:"))!.supports.map((s) => s.id)).toEqual(["wW-1", "G1", "wE-1"]);
  });

  it("seats a steel girder in a flat stepped wall pocket at its underside, independent of a short step at joist height", async () => {
    const base = await floor({
      holes: [],
      layout: { supports: ["wW-1", "wE-1", "stemS-1"], girders: [{ ...GIRDER, postsMm: [6 * FT, 12 * FT] }] },
      walls: (ctx) => {
        wall(ctx, "wW", [2.75, 0], [2.75, 144]);
        wall(ctx, "wE", [189.25, 0], [189.25, 144]);
        wall(ctx, "stemS", [0, 4], [192, 4], WALL_TOP);
      },
    });
    const stem = base.elements["stemS-1"];
    if (stem?.kind !== "wall") throw new Error("stemS-1 is not a wall");
    const stepped: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "stemS-1": {
          ...stem,
          bodyProfile: [
            { atMm: 0, baseMm: 0, topMm: WALL_TOP * IN },
            { atMm: IN, baseMm: 0, topMm: WALL_TOP * IN },
            { atMm: IN, baseMm: 0, topMm: (WALL_TOP - 4) * IN },
            { atMm: 92 * IN, baseMm: 0, topMm: (WALL_TOP - 4) * IN },
            { atMm: 92 * IN, baseMm: 0, topMm: (WALL_TOP - 10) * IN },
            { atMm: 100 * IN, baseMm: 0, topMm: (WALL_TOP - 10) * IN },
            { atMm: 100 * IN, baseMm: 0, topMm: (WALL_TOP - 4) * IN },
            { atMm: 192 * IN, baseMm: 0, topMm: (WALL_TOP - 4) * IN },
          ],
        },
      },
    };
    const r = read(stepped, "SF");
    expect(errorsOf(r)).toEqual([]);
    expect(codes(r)).not.toContain("support-not-bearing");
    expect(r.members.find((m) => m.key === "G1-p1-1")?.supports[0]).toMatchObject({ id: "stemS-1", end: "seat", bearingMm: 139.7 });
  });

  it("uses the framing post's own bearing even when a beam is named post", async () => {
    // Dropped beam literally named "post" at girder underside keeps its element id (never rewritten to G1:post).
    const onNamedBeam = read(await floor({
      holes: [],
      layout: { supports: ["wW-1", "wE-1", "post"], girders: [{ ...GIRDER, postsMm: [6 * FT, 12 * FT] }] },
      walls: (ctx) => {
        wall(ctx, "wW", [2.75, 0], [2.75, 144]);
        wall(ctx, "wE", [189.25, 0], [189.25, 144]);
        building.beam(ctx, { id: "post", level: "L1", from: { x: ft(1), y: inch(1.75) }, to: { x: ft(15), y: inch(1.75) }, width: inch(3.5), depth: inch(10), startOffset: inch(WALL_TOP - 10), endOffset: inch(WALL_TOP - 10) });
      },
    }), "SF");
    expect(errorsOf(onNamedBeam)).toEqual([]);
    expect(codes(onNamedBeam)).not.toContain("support-not-bearing");
    expect(onNamedBeam.members.find((m) => m.key === "G1-p1-1")?.supports).toMatchObject([
      { id: "post", end: "seat", bearingMm: 88.9 },
      { id: "G1:post", end: "seat", bearingMm: 76.2, atMm: 1790.7 },
    ]);
    expect(onNamedBeam.members.find((m) => m.key === "G1-p1-2")?.supports).toMatchObject([
      { id: "G1:post", end: "seat", bearingMm: 76.2, atMm: 38.1 },
      { id: "G1:post", end: "seat", bearingMm: 152.4, atMm: 1752.6 },
    ]);
  });

  it("reports an unused dropped wall and an unsupported girder when they miss each other", async () => {
    const missedWall = read(await floor({
      holes: [],
      layout: { supports: ["wW-1", "wE-1", "stemMiss-1"], girders: [{ ...GIRDER, postsMm: [6 * FT, 12 * FT] }] },
      walls: (ctx) => {
        wall(ctx, "wW", [2.75, 0], [2.75, 144]);
        wall(ctx, "wE", [189.25, 0], [189.25, 144]);
        wall(ctx, "stemMiss", [0, -10], [192, -10], WALL_TOP - 10);
      },
    }), "SF");
    expect(missedWall.complete).toBe(false);
    expect(codes(missedWall)).toEqual(expect.arrayContaining(["girder-unsupported", "support-not-bearing"]));
  });

  it("hangs an L-shaped floor's joists on a flush wide flange past its inside corner, and sits them on a dropped one", async () => {
    const outline = [[0, 0], [16, 0], [16, 6], [8, 6], [8, 12], [0, 12]] as const;
    // A W10x33 is 7.96 in wide. Its flange stops 0.02 in short of the inside corner's edge.
    const at = async (drop: number) => read(await floor({
      holes: [], outline, layout: { supports: ["wW-1", "wE-1", "B1"] }, spec: { design: { ...DESIGN, connections: { joist_beam: { availableLb: 1000, source: "Synthetic test strength" } } } },
      walls: (ctx) => { wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [189.25, 0], [189.25, 72]); building.beam(ctx, { id: "B1", level: "L2", from: { x: inch(92), y: ft(0) }, to: { x: inch(92), y: ft(12) }, section: "W10X33", baseOffset: inch(-0.75 - drop) }); },
    }), "SF");
    const flush = await at(0);
    expect(errorsOf(flush)).toEqual([]);
    const ends = (r: typeof flush) => [...new Set(r.members.filter((m) => m.role === "joist").flatMap((m) => m.supports.filter((x) => x.id === "B1").map((x) => x.end)))];
    expect(ends(flush)).toEqual(["hung"]);
    // Cut to the flange, not to the middle of the beam.
    expect(flush.members.find((m) => m.key.startsWith("J1:"))!.lengthMm / IN).toBeCloseTo(92 - 7.96 / 2 - 0.0566, 1);
    // The sliver of floor past the flange is not a 6 ft wide strip on the joist beside the corner: no joist brings more than half of its own 8 ft bay, 24 in wide.
    const joint = row(flush, "Connection: Joist hung on a beam");
    expect(joint.status).toBe("ok");
    expect(joint.checks[0]!.demand! / (55 * 2)).toBeLessThan(4.25);
    const dropped = await at(10);
    expect(errorsOf(dropped)).toEqual([]);
    expect([ends(dropped), dropped.rows.some((x) => x.target === "Connection: Joist hung on a beam")]).toEqual([["seat"], false]);
    // Neither flush nor under the joists: it carries nothing, and the joists over it are reported.
    const between = await at(4);
    expect([between.complete, codes(between).includes("support-not-bearing")]).toEqual([false, true]);
  });

  it("says when the bracing the checks count is not in the rows drawn, measured from the supports", async () => {
    const design = { ...DESIGN, bracing: { topIn: "held", bottomIn: 48, source: "Synthetic test bracing" } } as const;
    const gap = async (rowsMm: number[]) => read(await floor({ holes: [], spec: { design }, layout: rowsMm.length ? { blockingRowsMm: rowsMm } : {} }), "SF").findings.find((f) => f.code === "bracing-not-drawn")?.message;
    expect(await gap([])).toMatch(/No rows are drawn between supports, which leaves up to 18\d in/);
    expect(await gap([96 * IN])).toMatch(/rows of bridging and blocking drawn leave up to 9\d in/);
    expect(await gap([49, 96, 143].map((x) => x * IN))).toBeUndefined();
    // A row drawn is there, bay by bay.
    const r = read(await floor({ holes: [], layout: { blockingRowsMm: [96 * IN], blockingAtSupports: true } }), "SF");
    expect(r.members.filter((m) => m.role === "blocking").length).toBeGreaterThan(5);
  });

  it("doubles and skips single joists by number", async () => {
    const r = read(await floor({ holes: [], layout: { joists: { "2": { double: true }, "5": { skip: true } } } }), "SF");
    expect(r.members.filter((m) => /^J2b?:/.test(m.key)).map((m) => [m.beam.split(":")[0], m.plies])).toEqual([["J2", 2], ["J2", 2]]);
    expect(r.members.some((m) => m.key.startsWith("J5"))).toBe(false);
    expect(row(r, "Joists").members.length).toBeGreaterThan(0);
  });
});

describe("what can't be framed", () => {
  it.each([
    ["no wall under one end", { layout: { supports: ["wW-1"] } }, /support/i],
    ["a wall that is too low", { walls: (ctx: Parameters<typeof wall>[0]) => { wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [189.25, 0], [189.25, 144], 90); } }, /wE-1/],
    ["a header deeper than the joists", { layout: { header: "1200S162-54" } }, /12 in deep/],
    ["a track that doesn't fit", { layout: { rim: "800T200-54" } }, /800T200-54/],
    ["a stud for the rim", { layout: { rim: "1000S162-54" } }, /is a stud/],
    ["holes too close for the steel between them", { holes: [HOLE(), HOLE(10, 7.1, 14, 9)] }, /hole[12]/],
    ["no header plies stated", { layout: { headerPlies: undefined } }, /how many C-sections/],
  ])("says so: %s", async (_name, o, words) => {
    const r = read(await floor(o as Parameters<typeof floor>[0]), "SF");
    expect(r.complete).toBe(false);
    expect(r.unresolved[0]).toMatch(/framing incomplete|not framed/);
    expect(r.findings.map((f) => f.message).join(" ")).toMatch(words);
  });

  it("refuses to accept or save a floor it could not frame", async () => {
    const m = await floor({ layout: { supports: ["wW-1"] } });
    expect(await failure(m, (ctx) => void structural.saveSteelFloor(ctx, "FL2"))).toMatch(/incomplete/);
    expect(await failure(m, (ctx) => structural.acceptSteelFloor(ctx, "FL2"))).toMatch(/open/);
  });

  it("keeps a steel floor through a whole-house wood proposal, even if steel was added after preview", async () => {
    // The 2x10 wood preview bears at 110 inches. A later steel set uses 10-inch joists.
    const plain = await floor({ holes: [], skipFrame: true, walls: (ctx) => {
      wall(ctx, "wW", [2.75, 0], [2.75, 144], 110);
      wall(ctx, "wE", [189.25, 0], [189.25, 144], 110);
    } });
    const steel = await floor({ holes: [] });
    const spec = { floors: { joistSize: "2x10", spacingMm: 16 * IN, maxSpanMm: 18 * FT } };
    const old = proposeHouseFraming(plain.elements, spec);
    expect(houseFramingCommands(plain.elements, old, () => "wood")).toHaveLength(1);
    expect(proposeHouseFraming(steel.elements, spec)).toMatchObject([{ action: "keep", framingId: "SF" }]);
    expect(houseFramingCommands(steel.elements, old, () => "wood")).toEqual([]);
  });

  it("will not frame one floor in both wood and steel, whichever comes first", async () => {
    const steel = await floor({ holes: [] });
    const wood = { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], rimSize: "2x10" };
    expect(await failure(steel, (ctx) => void structural.frameFloor(ctx, wood))).toMatch(/steel/);
    const bare = await floor({ holes: [], skipFrame: true, walls: (ctx) => { wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [189.25, 0], [189.25, 144]); } });
    const framed = await edit(bare, (ctx) => void structural.frameFloor(ctx, wood));
    expect(await failure(framed, (ctx) => void structural.steelFloor(ctx, { floor: "FL2", layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 406.4, directionDeg: 0, supports: ["wW-1", "wE-1"] } }))).toMatch(/wood/);
    // Both in one model, as an import or a merge can leave it: neither frames the floor, and each says why.
    const woodSet = Object.values(framed.elements).find((e) => "classId" in e && e.classId === "struct.floor_framing")!;
    const both = { ...steel, elements: { ...steel.elements, [woodSet.id]: woodSet } };
    expect([read(both, "SF").members, codes(read(both, "SF"))]).toEqual([[], ["framed-in-wood"]]);
    const theirs = floorFramingOf(both.elements, woodSet)!;
    expect([theirs.members, theirs.findings.map((f) => f.code)]).toEqual([[], ["framed-in-steel"]]);
  });

  it("says a second set on the same floor frames nothing", async () => {
    const m = await floor();
    const set = m.elements["SF"]!;
    const twin = { ...m, elements: { ...m.elements, SF2: { ...set, id: "SF2" as typeof set.id } } };
    expect(read(twin, "SF2")).toMatchObject({ duplicateOf: "SF", members: [], complete: false });
    expect(codes(read(twin, "SF"))).toContain("framed-twice");
  });
});

describe("loads and checks", () => {
  it("shares the whole floor out once: the strips' area is the floor's less its hole", async () => {
    for (const o of [{}, { holes: [] }, { layout: { girders: [GIRDER] } }]) {
      const r = read(await floor(o), "SF");
      const holes = "holes" in o ? 0 : 12;
      const outline = [{ x: 0, y: 0 }, { x: 16 * FT, y: 0 }, { x: 16 * FT, y: 12 * FT }, { x: 0, y: 12 * FT }];
      const total = [...cfsDeckStrips(r.members, { regions: [{ id: "floor", outline, openings: holes ? [[{ x: 10 * FT, y: 4 * FT }, { x: 14 * FT, y: 4 * FT }, { x: 14 * FT, y: 7 * FT }, { x: 10 * FT, y: 7 * FT }]] : [] }] }).values()]
        .reduce((sum, b) => sum + [...b.strips, ...b.ends.filter((e) => e !== null && e !== undefined)].reduce((a, x) => a + x.widthMm * (x.to - x.from), 0), 0) / FT ** 2;
      // Beside a header the trimmer and the tail both take the strip over it: a little more than the floor, never less.
      expect(total).toBeGreaterThan(192 - holes - 0.05);
      expect(total).toBeLessThan((192 - holes) * 1.01);
    }
  });

  it("brings the whole steady load to the walls and post feet", async () => {
    for (const o of [{ holes: [] }, {}, { holes: [], layout: { girders: [GIRDER] } }]) {
      const r = read(await floor(o), "SF");
      expect(r.supportLoads.reduce((sum, x) => sum + (x.steadyLb ?? 0), 0) / (15 * ("holes" in o ? 192 : 180))).toBeCloseTo(1, 1);
    }
  });

  it("checks a joist by the cold-formed engine: the worst joist carries 24 in of floor", async () => {
    const r = read(await floor(), "SF");
    const j = row(r, "Joists");
    expect(j.status).toBe("ok");
    // Its span is centre to centre of bearing, and J1 has the floor from the edge to midway to J2: 24 in of 55 psf.
    const span = (186.5 - 0) / 12;
    expect(j.spansFt[0]).toBeCloseTo(span, 1);
    expect(j.reactions[0]!.mostLb).toBeCloseTo((55 * 2 * 16) / 2, -1);
    expect(j.checks.map((c) => c.label).join(" ")).toMatch(/Bending.*Shear/);
    expect(j.checks.some((c) => c.key === "deflection")).toBe(true);
  });

  it("carries the tails to the headers, and the headers to the trimmers", async () => {
    const r = read(await floor(), "SF");
    const tail = row(r, "Tail joists");
    // 9.5 ft of tail between its bearing and its header, 16 in (and half a gap) wide.
    expect(tail.reactions.map((x) => x.id)).toEqual(["wW-1", "H-hole1"]);
    const header = row(r, "Headers at hole1");
    expect(header.reactions.map((x) => x.id).sort()).toEqual(["hole1-trimmer-a", "hole1-trimmer-b"]);
    expect(row(r, "Connection: Header to trimmer").status).toBe("not_checked");
  });

  it("keeps missing loads, connection strengths and unstated items open", async () => {
    const none = read(await floor({ spec: { design: undefined } }), "SF");
    expect([none.complete, none.engineering, none.rows.length]).toEqual([true, "none", 0]);
    expect(codes(none)).toContain("no-loads");
    const r = read(await floor(), "SF");
    expect(r.engineering).toBe("open");
    expect(row(r, "Connection: Tail to header").why).toMatch(/connections.tail_header/);
    expect(r.items.filter((i) => i.status === "open").length).toBeGreaterThan(3);
    // Accepting a floor with open items takes a reason, and says it was given.
    const m = await floor();
    expect(await failure(m, (ctx) => structural.acceptSteelFloor(ctx, "SF"))).toMatch(/open/);
    const taken = read(await edit(m, (ctx) => structural.acceptSteelFloor(ctx, "SF", { despite: "Synthetic: settled on another sheet" })), "SF");
    expect([taken.choice, codes(taken).includes("accepted-open")]).toEqual(["current", true]);
  });

  it("is complete only when every connection and item is settled, and goes stale when a load changes", async () => {
    const stated = { availableLb: 2000, upliftLb: 500, source: "Synthetic test strength" };
    const design = { ...DESIGN, bracing: { topIn: "held", bottomIn: "held", source: "Synthetic" }, connections: { tail_header: stated, header_trimmer: stated }, separately: { edges: "Synthetic note", supports: "Synthetic note", diaphragm: "Synthetic note", built_up: "Synthetic note", other_loads: "Synthetic note", vibration: "Synthetic note" } } as const;
    const m = await edit(await floor({ spec: { design } }), (ctx) => structural.acceptSteelFloor(ctx, "SF"));
    const r = read(m, "SF");
    expect([r.engineering, r.unresolved, r.choice]).toEqual(["complete", [], "current"]);
    const saved = await edit(m, (ctx) => void structural.saveSteelFloor(ctx, "SF"));
    expect(read(saved, "SF").engineering).toBe("complete");
    const cut = apply(saved, [{ type: "delete_elements", ids: [r.members[0]!.id], policy: "disconnect" } as Command]);
    expect(read(cut, "SF")).toMatchObject({ engineering: "open", complete: true, stale: true });
    expect(read(cut, "SF").unresolved.join(" ")).toContain("Saved steel parts");
    const layout: SteelFloorSpec["layout"] = { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 406.4, directionDeg: 0, supports: ["wW-1", "wE-1"], headerPlies: 2, trimmerPlies: 2 };
    const heavier = read(await edit(m, (ctx) => void structural.steelFloor(ctx, { floor: "FL2", layout, design: { ...design, patternPsf: 50 } })), "SF");
    expect(heavier.choice).toBe("stale");
    // So does what the braces are said to hold, and a stiffener. The same design said again changes nothing.
    const again = async (more: object) => read(await edit(m, (ctx) => void structural.steelFloor(ctx, { floor: "FL2", layout, design: { ...design, ...more } as never })), "SF").choice;
    const holds = { strengthLb: 900, connectionLb: 500, membersPerAnchor: 10, anchorLb: 1500, source: "Synthetic" };
    const stiffener = { designation: "350S162-97", fyKsi: 50, lengthIn: 9.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, source: "Synthetic" };
    const joist = r.members.find((x) => x.role === "joist")!.beam;
    expect([await again({}), await again({ bracing: { ...design.bracing, holds } }), await again({ stiffeners: { [joist]: stiffener } })]).toEqual(["current", "stale", "stale"]);
    // A wall moved in changes the spans, and so the acceptance.
    const moved = read(await edit(m, (ctx) => ctx.edit({ type: "set_element_thickness", elementIds: ["FL2"], thicknessMm: 19 } as never)), "SF");
    expect(moved.choice).toBe("stale");
  });

  it("reports a joist over its strength instead of passing it", async () => {
    const r = read(await floor({ spec: { design: { ...DESIGN, patternPsf: 200 } } }), "SF");
    expect([row(r, "Joists").status, r.engineering]).toEqual(["over", "over"]);
    expect(codes(r)).toContain("design-over");
  });

  it("uses a selected product's own size and strength, and says it is unverified", async () => {
    const product = { designation: "1000S162-54", maker: "Synthetic Maker", productId: "SYN-1", source: "Synthetic sheet", status: "unverified", selected: true, dimensions: { flangeIn: 2 }, fyKsi: 33, fuKsi: 45 } as const;
    const plain = read(await floor({ holes: [] }), "SF");
    const own = read(await floor({ holes: [], spec: { products: [product] } }), "SF");
    expect(plain.members.find((m) => m.role === "joist")!.widthMm / IN).toBeCloseTo(1.625, 3);
    expect(own.members.find((m) => m.role === "joist")!.widthMm / IN).toBeCloseTo(2, 3);
    expect(own.signature).not.toBe(plain.signature);
    const bend = (r: typeof own) => row(r, "Joists").checks.find((c) => c.key === "sagging")!.ratio!;
    expect(bend(own)).toBeGreaterThan(bend(plain));
    expect(own.unresolved.join(" ")).toMatch(/not verified/);
  });
});

describe("the model around it", () => {
  it("keeps member ids over unrelated edits and repeats, and reworks them when the floor changes", async () => {
    const m = await floor();
    const r = read(m, "SF");
    expect(new Set(r.members.map((x) => x.id)).size).toBe(r.members.length);
    expect(r.members.every((x) => x.id === cfsDeckMemberId("SF", x.key))).toBe(true);
    const again = read(await edit(m, (ctx) => void building.wall(ctx, { id: "far", level: "L1", from: { x: ft(40), y: ft(0) }, to: { x: ft(50), y: ft(0) }, thickness: inch(5.5), height: ft(8) })), "SF");
    expect([again.signature, again.members.map((x) => x.id)]).toEqual([r.signature, r.members.map((x) => x.id)]);
    // Two extra feet of floor at the far side adds joists and keeps the first ones.
    const longer = read(await floor({ outline: [[0, 0], [16, 0], [16, 14], [0, 14]], walls: (ctx) => { wall(ctx, "wW", [2.75, 0], [2.75, 168]); wall(ctx, "wE", [189.25, 0], [189.25, 168]); } }), "SF");
    expect(longer.signature).not.toBe(r.signature);
    expect(keysOf(longer)).toEqual(expect.arrayContaining(keysOf(r).filter((k) => k.startsWith("J") || k.startsWith("hole1"))));
  });

  it("saves as parts that sit where the framing was drawn, saves again in place, and says when they are stale", async () => {
    const m = await floor();
    const r = read(m, "SF");
    const saved = await edit(m, (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    expect(savedCfsDeckPartIds(saved.elements, "SF")).toEqual(r.members.map((x) => x.id).sort());
    expect(read(saved, "SF")).toMatchObject({ saved: true, stale: false });
    const body = CFS_DECK_BODIES[0]!;
    expect(body.solids(saved.elements["SF"]!, { elements: saved.elements } as never)).toEqual([]);
    const twice = await run(saved, (ctx) => void structural.saveSteelFloor(ctx, "SF"));
    expect(Object.keys(twice.model.elements).sort()).toEqual(Object.keys(saved.elements).sort());
    const plan = planCfsDeckSave(m.elements, m.elements["SF"]!, "L2");
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.placed).toHaveLength(r.members.length);
    const moved = await edit(saved, (ctx) => ctx.edit({ type: "set_element_thickness", elementIds: ["FL2"], thicknessMm: 25 } as never));
    expect(read(moved, "SF").stale).toBe(true);
    const back = await edit(saved, (ctx) => void structural.unsaveSteelFloor(ctx, "SF"));
    expect(savedCfsDeckPartIds(back.elements, "SF")).toEqual([]);
    expect(read(back, "SF").saved).toBe(false);
  });

  it("checks the phases a saved member must cover, without rejecting an earlier start", async () => {
    const saved = await edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    const id = read(saved, "SF").members.find((m) => m.role === "joist")!.id;
    const later = apply(saved, [{ type: "create_phase", phaseId: "later", name: "Later" }]);
    const altered = (command: Command) => read(apply(later, [command]), "SF").stale;
    expect(altered({ type: "set_element_phases", ids: [id], phaseCreated: "phase-existing" })).toBe(false);
    expect(altered({ type: "set_element_phases", ids: [id], phaseCreated: "later" })).toBe(true);
    expect(altered({ type: "demolish_elements", ids: [id] })).toBe(true);
  });

  it("checks the physical saved members even when the framing inputs have not changed", async () => {
    const saved = await edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    const original = read(saved, "SF");
    const id = original.members.find((m) => m.role === "joist")!.id;
    const part = saved.elements[id];
    if (part?.kind !== "part") throw new Error("missing saved joist");
    expect(original.stale).toBe(false);
    expect(original.dependsOn).toEqual(expect.arrayContaining([id, part.levelId, part.typeId]));
    const copy = { ...part, id: asElementId("copied-joist") };
    const parts = { ...saved.elements, [copy.id]: copy, [id]: { ...part, rotationDeg: part.rotationDeg + 360 + 1e-12 } };
    expect(read({ ...saved, elements: parts }, "SF").stale).toBe(false);
    const plan = planCfsDeckSave(parts, saved.elements.SF!, "L2");
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.replaced).not.toContain(copy.id);
    for (const cmd of [
      { type: "delete_elements", ids: [id], policy: "disconnect" },
      { type: "set_element_class", elementIds: [id], classId: null },
      { type: "set_element_class", elementIds: [id], classId: "struct.cfs_post" },
      { type: "move_elements", ids: [id], delta: { x: 0, y: IN } },
      { type: "move_elements", ids: [id], delta: { x: 0, y: 0 }, dzMm: IN },
    ] as Command[]) {
      const changed = apply(saved, [cmd]);
      const current = read(changed, "SF");
      expect(current).toMatchObject({ signature: original.signature, saved: true, stale: true });
      expect(codes(current)).toContain("saved-stale");
      const repaired = await edit(changed, (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
      expect(read(repaired, "SF").stale).toBe(false);
      expect(repaired.elements[id]).toMatchObject({ classId: part.classId, position: part.position, offsetMm: part.offsetMm });
    }
  });

  it("refuses a replacement solid model even if the steel type still lists its original extrusions", async () => {
    const saved = await edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    const part = saved.elements[read(saved, "SF").members.find((m) => m.role === "joist")!.id];
    if (part?.kind !== "part") throw new Error("missing saved joist");
    const type = saved.elements[part.typeId];
    if (type?.kind !== "part_type") throw new Error("missing member type");
    const cube = partKit.part("Test cube", { type: "5 mm", category: "generic" });
    cube.box({ length: units.mm(5), width: units.mm(5), height: units.mm(5) });
    const { model } = cube.build();
    if (!model) throw new Error("missing solid model");
    const definition = { ...type.definition, model };
    const changed = apply(saved, [{ type: "save_part_types", types: [{ typeId: type.id, definition }] }]);
    expect(read(changed, "SF").stale).toBe(true);
    expect(planCfsDeckSave(changed.elements, saved.elements.SF!, "L2")).toMatchObject({ ok: false, reason: expect.stringContaining(type.id) });
  });

  it("never reports a modified steel section as current or reuses its altered shape on save", async () => {
    const saved = await edit(await floor(), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    const id = read(saved, "SF").members[0]!.id;
    const part = saved.elements[id];
    if (part?.kind !== "part") throw new Error("missing saved member");
    const type = saved.elements[part.typeId];
    if (type?.kind !== "part_type") throw new Error("missing member type");
    const definition = { ...type.definition, geometry: type.definition.geometry.slice(1) };
    const changed = { ...saved, elements: { ...saved.elements, [type.id]: { ...type, definition } } };
    expect(read(changed, "SF").stale).toBe(true);
    expect(planCfsDeckSave(changed.elements, saved.elements.SF!, "L2")).toMatchObject({ ok: false, reason: expect.stringContaining(type.id) });
  });

  it("finds a duct and a beam through the joists, and not the walls that carry them", async () => {
    const m = await edit(await floor({ holes: [] }), (ctx) => {
      routes.along(ctx, { id: "duct", level: "L1", domain: "duct", size: routes.round(inch(6)), height: inch(114), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: ft(6), y: ft(1) }, { x: ft(6), y: ft(11) }] });
      building.beam(ctx, { id: "BX", level: "L1", from: { x: ft(10), y: ft(2) }, to: { x: ft(10), y: ft(10) }, width: inch(5.5), depth: inch(6), material: "architecture.wood", baseOffset: inch(111) } as never);
      // Clear of the steel, under the joists.
      routes.along(ctx, { id: "low", level: "L1", domain: "duct", size: routes.round(inch(6)), height: inch(100), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: ft(4), y: ft(1) }, { x: ft(4), y: ft(11) }] });
    });
    const res = await run(m, (ctx) => ctx.report("clashes", checks.clashes(ctx, { onlyRules: [CFS_DECK_CLASH_RULE_ID] })));
    const found = (res.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[] }[]).map((f) => f.elementIds.find((x) => x !== "SF"));
    expect(found.some((x) => x === "BX")).toBe(true);
    expect(found.some((x) => x?.startsWith("duct"))).toBe(true);
    expect(found.filter((x) => x !== "BX" && !x?.startsWith("duct"))).toEqual([]);
  });

  it("draws on a plan, and prints a cut list, takeoff and schedule", async () => {
    const m = await floor();
    const r = read(m, "SF");
    const plan = CFS_DECK_PLAN_GRAPHICS[0]!.planGraphics(m.elements["SF"]!, { elements: m.elements, detail: "fine" } as never) ?? [];
    expect(plan.length).toBeGreaterThan(r.members.length);
    expect(CFS_DECK_PLAN_GRAPHICS[0]!.planGraphics(m.elements["SF"]!, { elements: m.elements, detail: "coarse" } as never)).toEqual([]);
    const shape = parseCfsDesignation("1000S162-54");
    if (!shape.ok) throw new Error(shape.reason);
    const joists = cfsDeckTakeoff(r).find((x) => x.designation === "1000S162-54")!;
    const feet = r.members.filter((x) => x.designation === "1000S162-54").reduce((sum, x) => sum + x.lengthMm, 0) / FT;
    expect(joists.weightLb).toBeCloseTo(feet * cfsGross(shape.shape).weightLbPerFt, 3);
    const sheet = cfsDeckSheet(m, { subjectId: "SF" } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.title).toMatch(/strength not fully checked/);
    expect(JSON.stringify(sheet.sections)).toMatch(/NOT SETTLED/);
  });

  it("tells the Inspector what is framed and what is open", async () => {
    const shown = (m: Awaited<ReturnType<typeof floor>>): Record<string, unknown> => withModelStatePacks(m, () => Object.fromEntries(
      fieldProviderRegistry().fieldsFor("struct.cfs_floor_framing").filter((f) => f.group === "Steel framing").map((f) => [f.label, f.read!(m.elements.SF!, { elements: m.elements })])));
    const m = await floor();
    expect(shown(m)).toMatchObject({ Section: "1000S162-54", Pieces: String(read(m, "SF").members.length), Layout: "Complete", Acceptance: "Not accepted", "Saved parts": "None" });
    const saved = await edit(m, (ctx) => void structural.saveSteelFloor(ctx, "SF"));
    expect(shown(saved)["Saved parts"]).toBe("Up to date");
    expect(shown(playCopy(saved).model)["Saved parts"]).toContain("Not verified");
    const guest = shown(playCopy(m).model);
    expect([guest.Section, guest["Open items"], guest.Acceptance]).toEqual(["1000S162-54", null, null]);
    expect(guest.Engineering).toContain("this copy shares the drawing only");
    expect(JSON.stringify(guest)).not.toMatch(/Synthetic/);
  });

  it("gives a guest the drawing and none of the loads, products or sources", async () => {
    const product = { designation: "1000S162-54", maker: "Synthetic Maker", productId: "SYN-1", source: "Synthetic sheet", status: "verified", selected: true, dimensions: { flangeIn: 2 }, fyKsi: 33, fuKsi: 45 } as const;
    const m = await floor({ spec: { products: [product], rollFormer: undefined }, layout: { coating: "SECRET-G90" } });
    const copy = playCopy(m).model;
    const text = JSON.stringify(copy.elements);
    for (const word of ["Synthetic Maker", "SYN-1", "Synthetic sheet", "Synthetic test", "D + L", "SECRET-G90", "patternPsf", "fyKsi"]) expect(text).not.toContain(word);
    const shape = (r: ReturnType<typeof read>) => r.members.map((x) => [x.key, x.pieces, x.lengthMm]);
    const theirs = read(copy, "SF");
    expect(shape(theirs)).toEqual(shape(read(m, "SF")));
    expect([theirs.settings.drawingOnly, theirs.engineering]).toEqual([true, "none"]);
    const saved = playCopy(await edit(m, (ctx) => void structural.saveSteelFloor(ctx, "SF"))).model;
    expect(read(saved, "SF")).toMatchObject({ members: [], stale: false });
    expect(codes(read(saved, "SF"))).toEqual(["no-loads"]);
  });
});
