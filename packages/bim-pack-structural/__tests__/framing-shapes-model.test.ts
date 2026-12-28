/**
 * @jest-environment node
 *
 * Framing that isn't square: a floor with a curved edge, an opening with an angled edge, a sloped floor, walls with a
 * raked top, and what stands on a roof (a dormer's face and cheek, a point load). Every number is worked by hand.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, playCopy, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, measuredValue, PARTS_PACK_VALUES_FEATURE, WALLS_SURFACE_BINDING_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type FrameFloorSpec, type FrameWallSpec, type GravityTransferSpec, type ScriptContext } from "@permitzip/bim-script";
import { floorFramingOf, gravityTransferOf, lateralSystemOf, roofFramingOf, savedRoofPartIds, STRUCTURAL_MATERIAL, WALL_FRAMING_BODY, wallFramingOf } from "../src";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, WALLS_SURFACE_BINDING_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text"];
const { ft, in: inch } = units;
const IN = 25.4;
const LB = 4.4482216152605;
const lb = (n: number) => n / LB;

async function run(body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const model: ModelState = { modelId: "framing-shapes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:framing-shapes" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 400));
  let cur = model;
  withUpgradePolicy(() => true, () => { for (const cmd of output.batches as readonly Command[]) { const r = executeCommand(cur, cmd); if (!r.ok) throw new Error(r.error.message); cur = { ...r.model, revision: (cur.revision + 1) as Revision }; } });
  return cur;
}
const bad = (findings: readonly { readonly severity: string; readonly message: string; readonly incomplete?: boolean }[]) => findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);
const at = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
type Pts = readonly (readonly [number, number])[];

/** A 16 ft x 12 ft floor on 2x10 joists running east at 16 in. on two 2x6 walls. */
const floor = (points: Pts, over: Partial<FrameFloorSpec> = {}, holes: readonly Pts[] = [], after?: (ctx: ScriptContext) => void) => run((ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
  for (const [id, x] of [["wW", 2.75], ["wE", 189.25]] as const) building.wall(ctx, { id, level: "L1", from: at(x, 0), to: at(x, 144), thickness: inch(5.5), height: inch(110) });
  building.floor(ctx, { id: "FL2", level: "L2", points: points.map(([x, y]) => at(x, y)), thickness: inch(0.75), ...(holes.length ? { holes: holes.map((h) => h.map(([x, y]) => at(x, y))) } : {}) });
  structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], id: "FF", ...over });
  after?.(ctx);
});
const floorOf = (m: ModelState) => floorFramingOf(m.elements, m.elements.FF!, "imperial")!;
const RECT: Pts = [[0, 0], [192, 0], [192, 144], [0, 144]];
const pathOf = (m: ModelState) => gravityTransferOf(m.elements, m.elements.GT!, "imperial")!;
const transfer = (ctx: ScriptContext, spec: GravityTransferSpec) => structural.gravityTransfer(ctx, { id: "GT", ...spec });

describe("a floor with a curved edge", () => {
  // The east edge bows out 2 ft over 12 ft: a 10 ft radius about (192 + 24 - 120, 72), in 12 straight pieces of 6.144°.
  const HALF = Math.asin(0.6);
  const arc: Pts = Array.from({ length: 13 }, (_, i) => { const a = -HALF + (2 * HALF * i) / 12; return [96 + 120 * Math.cos(a), 72 + 120 * Math.sin(a)] as const; });
  const points: Pts = [[0, 0], ...arc, [0, 144]];
  const over: Partial<FrameFloorSpec> = { cantilevers: [{ over: "wE-1", backspan: ft(6) }] };
  /** The edge, on its straight pieces, at y. */
  const edge = (y: number) => { const i = arc.findIndex((p, k) => k > 0 && y <= p[1] + 1e-9); const [a, b] = [arc[i - 1]!, arc[i]!]; return a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]); };

  it("is refused until its rim is stated, and says what to state", async () => {
    const r = floorOf(await floor(points, over));
    expect(r.members).toHaveLength(0);
    expect(bad(r.findings).join(" ")).toContain("struct.floor_curved_rim");
  });

  it("cuts the rim in the edge's straight pieces and each joist to the piece in front of it", async () => {
    const m = await floor(points, { ...over, curvedRim: "segments" });
    const r = floorOf(m);
    expect(floorOf(playCopy(m).model).members).toEqual(r.members);
    expect(bad(r.findings)).toEqual([]);
    expect(r.findings.map((f) => f.code)).toContain("curved-rim");
    const chord = 2 * 120 * Math.sin(HALF / 12);
    expect(r.members.filter((m) => (m.role === "rim_joist" || m.role === "band_joist") && m.lengthMm / IN < 16)).toHaveLength(12);
    expect(chord).toBeCloseTo(12.86, 2);
    // The joist at y = 64 in.: each side ends on the rim's inside face, 1.5 in. in from the edge square to the piece there.
    const j = r.members.find((m) => m.key === "J5:wW-1>wE-1") ?? r.members.find((m) => m.role === "joist" && Math.abs((m.outline[0]!.y + m.outline[2]!.y) / 2 / IN - 64) < 0.1)!;
    for (const y of [63.25, 64.75]) {
      const corner = Math.max(...j.outline.filter((p) => Math.abs(p.y / IN - y) < 0.01).map((p) => p.x)) / IN;
      const i = arc.findIndex((p, k) => k > 0 && y <= p[1]);
      const [a, b] = [arc[i - 1]!, arc[i]!];
      const slope = (b[0] - a[0]) / (b[1] - a[1]);
      expect(corner).toBeCloseTo(edge(y) - 1.5 * Math.hypot(1, slope), 1);
    }
  });
});

describe("an opening with an angled edge", () => {
  // Its west edge runs from (60, 36) to (84, 108): 1 in 3 off square.
  const hole: Pts = [[60, 36], [120, 36], [120, 108], [84, 108]];
  const sizes = { headerPlies: 2, trimmerPlies: 2 } as const;

  it("is framed square, with a warning, unless it is told to follow", async () => {
    const r = floorOf(await floor(RECT, sizes, [hole]));
    expect(bad(r.findings)).toEqual([]);
    expect(r.findings.map((f) => f.code)).toContain("opening-squared");
    expect(r.members.some((m) => m.key.startsWith("hole1-edge"))).toBe(false);
  });

  it("bears a point load only where the angled header is, not on the void beside it", async () => {
    const load = (x: number, y: number) => floor(RECT, { ...sizes, openings: { hole1: { follow: true } } }, [hole], (ctx) => transfer(ctx, { framing: ["FF"], floorLoads: { dead: { psf: 10, source: "test: stated" } }, addedLoads: [{ id: "unit", on: "FF", case: "dead", lb: 480, point: at(x, y), source: "test: stated" }] }));
    const errors = (m: ModelState) => pathOf(m).findings.filter((f) => f.code === "added-load" && f.severity === "error");
    // The edge is at x = 72 where y = 72, and the header lies behind it. 8 in. into the hole is on nothing.
    expect(errors(await load(71.2, 72))).toEqual([]);
    expect(errors(await load(80, 72)).map((f) => f.message).join(" ")).toMatch(/is on no member of FF/);
  });

  it("gets a header along the edge and short joists to it, and carries every pound to the walls", async () => {
    const m = await floor(RECT, { ...sizes, openings: { hole1: { follow: true } } }, [hole], (ctx) => transfer(ctx, { framing: ["FF"], floorLoads: { dead: { psf: 10, source: "test: stated" } } }));
    const r = floorOf(m);
    expect(bad(r.findings)).toEqual([]);
    expect(r.findings.map((f) => f.code)).not.toContain("opening-squared");
    const skew = r.members.filter((x) => x.key.startsWith("hole1-edge"));
    expect(skew).toHaveLength(1);
    expect([...skew[0]!.bearsOn!].sort()).toEqual(["H-hole1", "hole1-trimmer-b"]);
    // Down its middle, half its 1.5 in. off the edge: from the west header's face at x = 60 to the north trimmer's at y = 108.
    const off = 0.75 * Math.hypot(1, 1 / 3);
    expect(skew[0]!.spanMm! / IN).toBeCloseTo(Math.hypot(24 - off, 72 - 3 * off), 1);
    // The edge is at 60 + (y - 36) / 3; the header is 1.5 in. square to it, 1.581 along a joist. At 48 the piece is under 4 in.
    const infill = r.members.filter((x) => x.role === "tail_joist" && x.bearsOn?.includes(skew[0]!.key)).map((x) => x.spanMm! / IN).sort((a, b) => a - b);
    const run = (y: number) => (y - 36) / 3 - 1.5 * Math.hypot(1, 1 / 3);
    expect(infill).toHaveLength(3);
    [64, 80, 96].forEach((y, i) => expect(infill[i]).toBeCloseTo(run(y), 1));
    // 192 ft² less the hole's 24 ft², at 10 psf.
    const e = pathOf(m).result.equilibrium;
    expect(lb(e.applied.dead)).toBeCloseTo(1680, -1);
    expect(Math.abs(lb(e.residual.dead))).toBeLessThan(0.01);
    const byWall = pathOf(m).result.walls.reduce((s, w) => s + w.received.dead, 0);
    expect(lb(byWall)).toBeCloseTo(lb(e.applied.dead), 1);
  });

  it("carries a point on the skew header but refuses one inside the opening in the same bounding box", async () => {
    const load = async (x: number) => {
      let told: ReturnType<typeof structural.gravityTransferOf> | undefined;
      const m = await floor(RECT, { ...sizes, openings: { hole1: { follow: true } } }, [hole], (ctx) => {
        transfer(ctx, { framing: ["FF"], floorLoads: { dead: { psf: 10, source: "test: stated" } },
          addedLoads: [{ id: "unit", on: "FF", case: "dead", lb: 480, point: at(x, 72), source: "test: stated" }] });
        told = structural.gravityTransferOf(ctx, "GT");
      });
      const read = pathOf(m);
      return { read, told: told!, reactions: lb(read.result.walls.reduce((sum, w) => sum + w.received.dead, 0)) };
    };
    // At y = 72 the opening starts at x = 72. The bare floor delivers (192 - 24) x 10 lb.
    const over = await load(80);
    expect(over.read.findings).toContainEqual(expect.objectContaining({ code: "added-load", severity: "error" }));
    expect(over.told).toMatchObject({ complete: false, findings: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/not carried/) })]) });
    expect(over.reactions).toBeCloseTo(1680, -1);
    const on = await load(71.2);
    expect(on.read.findings.some((f) => f.code === "added-load")).toBe(false);
    expect(on.told.findings.some((f) => /not carried/.test(f.message))).toBe(false);
    expect(on.reactions - over.reactions).toBeCloseTo(480, 1);
  });

  it("refuses to follow a corner that hangs from nothing", async () => {
    const r = floorOf(await floor(RECT, { ...sizes, openings: { hole1: { follow: true } } }, [[[60, 36], [120, 36], [90, 60], [120, 108], [60, 108]]]));
    expect(bad(r.findings).join(" ")).toMatch(/corner inside the square frame/);
  });
});

/** A 16 ft x 13 ft plane rising 3 in 12 north on 2x10s at 16 in., on a low wall (y = 1.75 in.) and a high one (142.25 in.). */
const DV = 9.25 * Math.sqrt(1 + 0.25 ** 2);
const BASE = 96 + DV - 1.5 - 0.25 * 12;
const under = (y: number) => BASE + 0.25 * (y + 12);
const plane = (kind: "roof" | "floor", spec: Partial<GravityTransferSpec>, more?: (ctx: ScriptContext) => void) => run((ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.wall(ctx, { id: "wLo", level: "L1", from: at(0, 1.75), to: at(192, 1.75), thickness: inch(3.5), height: inch(96) });
  building.wall(ctx, { id: "wHi", level: "L1", from: at(0, 142.25), to: at(192, 142.25), thickness: inch(3.5), height: inch(under(140.5) - DV + 1.5) });
  const points = [at(0, -12), at(192, -12), at(192, 144), at(0, 144)];
  if (kind === "roof") building.roof(ctx, { id: "RF", level: "L1", points, form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(0.5), baseOffset: inch(BASE) });
  else building.floor(ctx, { id: "RF", level: "L1", points, thickness: inch(0.75), baseOffset: inch(BASE + 0.75), slope: { directionDeg: 90, pitch: 0.25 } });
  structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x10", spacing: inch(16), supports: ["wLo-1", "wHi-1"], id: "RFF" });
  more?.(ctx);
  transfer(ctx, { framing: ["RFF"], ...spec });
});
const wallDead = (m: ModelState, id: string) => lb(pathOf(m).result.walls.find((w) => w.id === id)?.received.dead ?? 0);

describe("a sloped floor", () => {
  it("is framed as rafters and carries the floor's loads on plan", async () => {
    const m = await plane("floor", { floorLoads: { live: { psf: 40, source: "test: stated" } } });
    const r = roofFramingOf(m.elements, m.elements.RFF!)!;
    expect(bad(r.findings)).toEqual([]);
    expect(r.members.filter((x) => x.role === "rafter")).toHaveLength(13);
    const guest = playCopy(m).model;
    expect(roofFramingOf(guest.elements, guest.elements.RFF!)?.members).toEqual(r.members);
    const p = pathOf(m);
    expect(p.framing).toEqual([expect.objectContaining({ id: "RFF", kind: "floor" })]);
    // 16 ft x 13 ft x 40 psf.
    expect(lb(p.result.equilibrium.applied.floor_live)).toBeCloseTo(8320, -1);
    expect(lb(p.result.equilibrium.applied.roof_live)).toBe(0);
  });

  it.each(["shed", "ramp"])("keeps live and snow on their own joined planes with %s first", async (first) => {
    const model = await run((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const points = (y: number) => [at(0, y), at(192, y), at(192, y + 156), at(0, y + 156)];
      building.wall(ctx, { id: "wLo", level, from: at(0, 1.75), to: at(192, 1.75), thickness: inch(3.5), height: inch(96) });
      building.wall(ctx, { id: "wHi", level, from: at(0, 286.25), to: at(192, 286.25), thickness: inch(3.5), height: inch(96) });
      building.roof(ctx, { id: "shed", level, points: points(-12), form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(0.5), baseOffset: inch(BASE) });
      building.floor(ctx, { id: "ramp", level, points: points(144), thickness: inch(0.75), baseOffset: inch(BASE + 0.75), slope: { directionDeg: 270, pitch: 0.25 } });
      structural.frameRoof(ctx, { roof: first, ridge: { kind: "board", size: "2x10" }, joined: { roofs: [first === "shed" ? "ramp" : "shed"], valley: "rafters", valleySize: "2-2x10" }, rafterSize: "2x10", spacing: inch(16), supports: ["wLo-1", "wHi-1"], id: "RFF" });
      structural.saveRoofFraming(ctx, "RFF");
      transfer(ctx, { framing: ["RFF"], floorLoads: { live: { psf: 40, source: "test" } }, roofLoads: { snow: { psf: 25, source: "test" } } });
    });
    const path = pathOf(model);
    const framing = roofFramingOf(model.elements, model.elements.RFF!)!;
    expect(bad(framing.findings)).toEqual([]);
    expect(path.findings.filter(f => f.code === "no-loads")).toEqual([]);
    // Each surface has 16 x 13 square feet. Check the saved model, not the input specification.
    expect(lb(path.result.equilibrium.applied.floor_live)).toBeCloseTo(8320, -1);
    expect(lb(path.result.equilibrium.applied.snow)).toBeCloseTo(5200, -1);
    expect(framing.saved).toBe(true);
    for (const member of path.nodes) {
      if (member.kind !== "span" || !(member.ownLoad.snow || member.ownLoad.floor_live)) continue;
      const ramp = (member.a.y + member.b.y) / 2 > 144 * IN;
      expect(member.loadIds).toEqual([ramp ? "floor.floor_live" : "roof.snow"]);
      expect(ramp ? member.ownLoad.snow : member.ownLoad.floor_live).toBe(0);
    }
    const reopened = JSON.parse(JSON.stringify(model)) as ModelState;
    expect(pathOf(reopened).result.equilibrium.applied).toEqual(path.result.equilibrium.applied);
    const guest = playCopy(model).model;
    // Once saved, guests see the individual parts, never a second set of live rafters.
    const parts = savedRoofPartIds(model.elements, "RFF");
    expect(parts).toHaveLength(framing.members.length);
    for (const id of parts) expect(guest.elements[id]?.kind).toEqual(model.elements[id]!.kind);
    expect(roofFramingOf(guest.elements, guest.elements.RFF!)?.members).toHaveLength(0);
  });

  it("is refused by the level floor framing, which says how to frame it", async () => {
    const m = await plane("floor", { floorLoads: { live: { psf: 40, source: "test: stated" } } }, (ctx) => structural.frameFloor(ctx, { floor: "RF", joistSize: "2x10", spacing: inch(16), direction: 90, supports: ["wLo-1", "wHi-1"], id: "FF" }));
    expect(bad(floorOf(m).findings).join(" ")).toContain("structural.frameRoof");
  });
});

describe("what stands on a roof", () => {
  const dead = { roofLoads: { dead: { psf: 10, source: "test: stated" } } };
  // The two walls stand 72 in. either side of y = 72, so a load centred there is shared in half.
  it("a dormer's face wall is carried by the rafters under it", async () => {
    const bare = await plane("roof", dead);
    const m = await plane("roof", { ...dead, addedLoads: [{ id: "face", on: "D-1", case: "dead", plf: 100, source: "test: stated" }] }, (ctx) => {
      building.wall(ctx, { id: "D", level: "L1", from: at(8, 72), to: at(184, 72), thickness: inch(3.5), height: ft(4), base: { offset: inch(under(72) + 0.5) } });
    });
    const p = pathOf(m);
    expect(p.findings.filter((f) => f.severity === "error" && f.ids.includes("D-1"))).toEqual([]);
    const on = p.edges.filter((e) => e.from === "D-1");
    expect(on.length).toBeGreaterThan(8);
    expect(on.every((e) => e.to.includes("RFF"))).toBe(true);
    const added = 100 * (176 / 12);
    expect(wallDead(m, "wLo-1") - wallDead(bare, "wLo-1")).toBeCloseTo(added / 2, 0);
    expect(wallDead(m, "wHi-1") - wallDead(bare, "wHi-1")).toBeCloseTo(added / 2, 0);
  });

  it("a dormer's cheek stands at the roof's own height all along the rafter under it", async () => {
    const bare = await plane("roof", dead);
    const m = await plane("roof", { ...dead, addedLoads: [{ id: "cheek", on: "D-1", case: "dead", plf: 100, source: "test: stated" }] }, (ctx) => {
      building.wall(ctx, { id: "D", level: "L1", from: at(96, 48), to: at(96, 96), thickness: inch(3.5), height: ft(4) });
      building.setWallBase(ctx, "D-1", { offset: inch(under(48) + 0.5), endOffset: inch(under(96) + 0.5) });
    });
    const p = pathOf(m);
    expect(p.findings.filter((f) => f.severity === "error" && f.ids.includes("D-1"))).toEqual([]);
    const on = p.edges.filter((e) => e.from === "D-1");
    expect(new Set(on.map((e) => e.to)).size).toBe(1);
    expect(wallDead(m, "wLo-1") - wallDead(bare, "wLo-1")).toBeCloseTo(200, 0);
    expect(wallDead(m, "wHi-1") - wallDead(bare, "wHi-1")).toBeCloseTo(200, 0);
  });

  it("a point load is on the rafter under it, or shared by the two either side; off the framing it is an error", async () => {
    const load = (x: number, y: number) => plane("roof", { ...dead, addedLoads: [{ id: "unit", on: "RFF", case: "dead", lb: 480, point: at(x, y), source: "test: stated" }] });
    const bare = await plane("roof", dead);
    const m = await load(100.75, 72);
    expect(wallDead(m, "wLo-1") - wallDead(bare, "wLo-1")).toBeCloseTo(240, 0);
    // 4 in. of 16 past the rafter centred at 96.75: three quarters there, a quarter on the one at 112.75.
    const at72 = (id: string, model: ModelState) => pathOf(model).result.spans.filter((s) => s.pointLoads.length > 0).map((s) => [s.label, Math.round(lb(s.pointLoads.reduce((n, q) => n + q.load.dead, 0)))] as const).find(([l]) => l.includes(id))?.[1];
    expect([at72("R7", m), at72("R8", m)]).toEqual([360, 120]);
    expect(bad(pathOf(await load(300, 72)).findings).join(" ")).toMatch(/is on no member of RFF/);
  });
});

/** A gable end wall, 24 ft along y under a roof rising 6 in 12 to its ridge at 12 ft, its underside 96 in. up at the eaves. */
const gable = (over: Partial<FrameWallSpec> = {}, more?: (ctx: ScriptContext) => void) => run((ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.roof(ctx, { id: "RF", level: "L1", points: [at(0, 0), at(240, 0), at(240, 288), at(0, 288)], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(6), baseOffset: inch(96) });
  building.wall(ctx, { id: "G", level: "L1", from: at(6, 0), to: at(6, 288), thickness: inch(5.5), top: "roof" });
  more?.(ctx);
  structural.frameWall(ctx, { wall: "G-1", id: "WF", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, ...over });
});
const wallOf = (m: ModelState) => wallFramingOf(m.elements, m.elements.WF!, "imperial")!;
/** The plates' underside at u: two 1.5 in. plates, plumb, under the slope. */
const plateUnder = (u: number) => 96 + 0.5 * Math.min(u, 288 - u) - 3 * Math.sqrt(1.25);

describe("a wall with a raked top", () => {
  it("weighs the gable above the common panel and deducts the opening only once", async () => {
    const build = (opening: boolean) => gable({}, (ctx) => {
      if (opening) building.wallOpening(ctx, { wall: "G-1", along: inch(144), sill: inch(0), width: ft(3), height: ft(7), mark: "D1" });
      structural.lateralSystem(ctx, {
        id: "LS", basis: { basis: "asd", source: "Synthetic" },
        diaphragms: [{ id: "RF", distribution: "flexible", forces: {} }],
        lines: [{ id: "A", direction: "y", supports: "RF", walls: [{ wall: "G-1", type: "T" }] }],
        wallTypes: { T: {} },
        options: { loads: { seismic: { cs: 0.1, k: 1, floorPsf: 20, roofPsf: 15, wallPsf: 10, source: "Synthetic" } } },
      });
    });
    const model = await build(false);
    const wall = model.elements["G-1"];
    if (wall?.kind !== "wall") throw new Error("missing wall");
    const { bodyProfile: _profile, ...flat } = wall;
    const read = (model: ModelState) => lateralSystemOf(model.elements, model.elements.LS!, "imperial")!;
    const force = (model: ModelState) => read(model).settings.diaphragms[0]!.forces.x?.seismic?.lb;
    const base = force({ ...model, elements: { ...model.elements, "G-1": { ...flat, height: 96 * IN } } });
    // 480 sf roof at 15 psf. Only the upper half of the wall weight goes to the roof.
    expect(base).toBeCloseTo((480 * 15 + 192 * 10 / 2) * 0.1, 0);
    expect(force(model)).toBeCloseTo((480 * 15 + 264 * 10 / 2) * 0.1, 0);
    expect(force(await build(true))).toBeCloseTo((480 * 15 + (264 - 21) * 10 / 2) * 0.1, 1);

    // A separate 8 ft radius quarter circle under RF contributes weight without resisting on line A.
    const curved = (x: number) => {
      const start = { x: (x + 96) * IN, y: 48 * IN }, end = { x: x * IN, y: 144 * IN };
      const placement = { kind: "path" as const, levelId: asElementId("L1"), start, segments: [{ kind: "arc" as const, to: end, bulge: Math.tan(Math.PI / 8) }], startStationMm: 5000, offsetMm: 0, lateral: "center" as const };
      const arc = { ...flat, id: asElementId("arc"), start, end, height: 96 * IN, placement };
      return { ...model, elements: { ...model.elements, arc } } satisfies ModelState;
    };
    const local = curved(48);
    expect(force(local)).toBeCloseTo(852 + 16 * Math.PI, 1);
    expect(measuredValue(local.elements, "arc", "qto.area_net")).toBeCloseTo(32 * Math.PI * 0.3048 ** 2, 5);
    expect(read(local).dependsOn).toContain("arc");
    const remote = curved(1200);
    expect(force(remote)).toBeCloseTo(852, 1);
    expect(read(remote).dependsOn).not.toContain("arc");
    const badProfile = { ...local, elements: { ...local.elements, arc: { ...local.elements.arc, bodyProfile: [
      { atMm: 0, baseMm: 0, topMm: 96 * IN }, { atMm: 500, baseMm: 0, topMm: 96 * IN },
    ] } } };
    expect(force(badProfile)).toBeUndefined();
    expect(read(badProfile).findings).toContainEqual(expect.objectContaining({ code: "loads-wall-unmeasured", ids: ["arc"] }));
  });
  it("slopes its plates, mitred at the peak, and bevels each stud to them", async () => {
    const model = await gable();
    const r = wallOf(model);
    const drawn = WALL_FRAMING_BODY.solids(model.elements.WF!, { elements: model.elements, floorMm: 0 } as Parameters<typeof WALL_FRAMING_BODY.solids>[1])!;
    expect(drawn).toHaveLength(r.members.length);
    expect(drawn.some((part) => part.shape.form === "prisms")).toBe(true);
    expect(drawn.every((part) => part.materialId === STRUCTURAL_MATERIAL.framingLumber && part.resolvedSection)).toBe(true);
    expect(bad(r.findings)).toEqual([]);
    const plates = r.members.filter((m) => m.role === "top_plate");
    expect(plates.map((p) => p.key).sort()).toEqual(["top-1-rake-1", "top-1-rake-2", "top-2-rake-1", "top-2-rake-2"]);
    const upper = plates.find((p) => p.key === "top-2-rake-1")!;
    expect(upper.tops!.map((z) => z / IN)).toEqual([expect.closeTo(96, 1), expect.closeTo(168, 1)]);
    // 144 in. of run, plus what the square plate needs for the plumb cut.
    expect(upper.lengthMm / IN).toBeCloseTo(144 * Math.sqrt(1.25) + 0.75, 1);
    for (const s of r.members.filter((m) => m.role === "stud")) {
      const tops = s.tops ?? [s.z1, s.z1];
      expect(tops[0] / IN).toBeCloseTo(Math.min(plateUnder(s.u0 / IN), plateUnder(s.u0 / IN)), 1);
      expect(tops[1] / IN).toBeCloseTo(plateUnder(s.u1 / IN), 1);
    }
    expect(r.members.filter((m) => m.role === "stud").length).toBeGreaterThan(15);
  });

  it("frames an opening under the slope, and says which header is too high for it", async () => {
    const door = (y: number, high = 84) => gable({}, (ctx) => building.wallOpening(ctx, { wall: "G-1", along: inch(y), sill: inch(0), width: ft(3), height: inch(high), mark: "D1" }));
    const ok = wallOf(await door(140));
    expect(bad(ok.findings)).toEqual([]);
    expect(ok.members.filter((m) => m.role === "header").length).toBeGreaterThan(0);
    expect(ok.members.some((m) => m.role === "cripple" && m.z0 / IN > 90 && m.tops)).toBe(true);
    const low = wallOf(await door(24, 94));
    expect(bad(low.findings).join(" ")).toMatch(/header reaches .* above the underside of the sloped top plates/);
    expect(low.complete).toBe(false);
  });

  it("keeps the full header span at the flat plate underside and refuses it when the sloping plates cross it", async () => {
    const opening = (height: number) => gable({}, (ctx) => building.wallOpening(ctx, {
      wall: "G-1", along: inch(144), sill: inch(0), width: inch(24), height: inch(height), mark: "D1",
    }));
    const fits = wallOf(await opening(140));
    const headers = fits.members.filter((m) => m.role === "header");
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) expect(header.lengthMm / IN).toBeCloseTo(27, 1);
    // 155.75 + 9.25 = 165, the flat underside of two plates at 168 in.
    const high = wallOf(await opening(155.75));
    expect(high.complete).toBe(false);
    expect(bad(high.findings).join(" ")).toMatch(/header reaches .* above the underside/);
    expect(high.members.some((m) => m.role === "header")).toBe(false);
  });

  it("refuses splices stated for a level plate", async () => {
    const r = wallOf(await gable({ plateSplices: { lap: ft(4), lower: [ft(6)] } }));
    expect(bad(r.findings).join(" ")).toMatch(/for a level plate/);
  });

  it("goes out of date when the roof's pitch changes, and saves as sloped parts", async () => {
    const m = await gable({}, undefined);
    const saved = await gable({}, undefined).then(() => run((ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.roof(ctx, { id: "RF", level: "L1", points: [at(0, 0), at(240, 0), at(240, 288), at(0, 288)], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(6), baseOffset: inch(96) });
      building.wall(ctx, { id: "G", level: "L1", from: at(6, 0), to: at(6, 288), thickness: inch(5.5), top: "roof" });
      structural.frameWall(ctx, { wall: "G-1", id: "WF", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
      structural.saveWallFraming(ctx, "WF");
    }));
    const r = wallOf(saved);
    expect(r.stale).toBe(false);
    const parts = Object.values(saved.elements).filter((e) => e.kind === "part");
    expect(parts).toHaveLength(r.members.length);
    expect(parts.some((p) => (p as { mount?: string }).mount === "on_side")).toBe(true);
    const steeper = { ...saved, elements: { ...saved.elements, "G-1": { ...saved.elements["G-1"]!, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 2438 }, { atMm: 3658, baseMm: 0, topMm: 4600 }, { atMm: 7315, baseMm: 0, topMm: 2438 }] } } } as ModelState;
    expect(wallOf(steeper).stale).toBe(true);
    expect(wallOf(m).signature).toBe(r.signature);
  });
});

describe("a girder in a beam pocket", () => {
  /** A 3-2x10 girder down the middle of the floor, each end in a pocket of a 2x6 wall, `bearing` inches up. */
  const pocketed = (bearing: number) => floor(RECT, {}, [], (ctx) => {
    for (const [id, y] of [["wS", 2.75], ["wN", 141.25]] as const) {
      building.wall(ctx, { id, level: "L1", from: at(5.5, y), to: at(186.5, y), thickness: inch(5.5), height: inch(110) });
      building.footing(ctx, { level: "L1", at: at(96, y), width: inch(200), depth: inch(20), thickness: inch(10), baseOffset: inch(-10) });
      structural.frameWall(ctx, { wall: `${id}-1`, id: `F${id}`, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, beamPockets: [{ id: "B1", at: inch(90.5), beamWidth: inch(4.5), beamDepth: inch(9.25), bearing: inch(bearing), plies: 3 }] });
    }
    // The girder bears on the walls its pockets are in, so they are listed too.
    structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1", "wS-1", "wN-1"], girders: [{ id: "G1", through: at(96, 72), size: "3-2x10" }], id: "FF" });
    transfer(ctx, { framing: ["FF"], floorLoads: { live: { psf: 40, source: "SAMPLE" } } });
  });

  it("brings its load down the studs under the pocket", async () => {
    const path = pathOf(await pocketed(100.75));
    expect(path.findings.filter((f) => f.code === "pocket-height")).toEqual([]);
    const packs = path.result.walls.flatMap((w) => w.packs);
    expect(packs.map((p) => p.packId)).toEqual(["pocket-B1", "pocket-B1"]);
    // Joists run from the wall's centre, 2.75 in. in, to the girder at 96 in.: 40 psf x 96 in. x 45.25 / 93.25 from each
    // side over 12 ft, half to each end.
    for (const p of packs) expect(lb(p.load.floor_live)).toBeCloseTo((40 * 12 * 96 * 45.25) / 93.25 / 12, 0);
  });

  it("is an error when the girder isn't at the pocket's bearing", async () => {
    const path = pathOf(await pocketed(97));
    expect(path.findings.filter((f) => f.code === "pocket-height").map((f) => f.message).join(" ")).toMatch(/above the bearing of pocket B1/);
    expect(path.complete).toBe(false);
  });
});
