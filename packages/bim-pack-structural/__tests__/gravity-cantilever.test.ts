// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A cantilevered floor carried down: 14 ft of 2x10s at 16 in. over a wall
 * centred at 11 ft, an outside wall standing near the free end. Every expected
 * reaction is statics by hand on one joist: bearings at 2.75 in. and 132 in.
 * (129.25 in. apart), the floor from 0 to 168 in.
 */
import { beforeAll, describe, expect, it } from "@jest/globals";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { floorMemberGeometryOf, gravityTransferOf, pathMemberGeometry } from "../src";
import { studLoads } from "../src/gravity-transfer/path-members";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE];
const { ft, in: inch } = units;
const LB = 4.4482216152605;

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:gravity-cantilever" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 400));
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(res.error.message);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
interface Over { readonly wall?: number; readonly girder?: boolean; readonly backspan?: number; readonly hole?: boolean; readonly angled?: boolean }
const house = ({ wall = 0, girder = false, backspan = 8, hole = false, angled = false }: Over) => run({ modelId: "cantilever", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
  for (const [id, x] of [["wW", 2.75], ["wC", 132]] as const) building.wall(ctx, { id, level: "L1", from: { x: inch(x), y: ft(0) }, to: { x: inch(x), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
  building.floor(ctx, { id: "FL2", level: "L2", thickness: inch(0.75), points: [{ x: ft(0), y: ft(0) }, { x: ft(14), y: ft(0) }, { x: ft(angled ? 12.5 : 14), y: ft(12) }, { x: ft(0), y: ft(12) }], ...(hole ? { holes: [[{ x: ft(3), y: ft(4) }, { x: ft(3), y: ft(7) }, { x: ft(6), y: ft(7) }, { x: ft(6), y: ft(4) }]] } : {}) });
  structural.frameFloor(ctx, {
    id: "FF1", floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wC-1"], headerPlies: 2, trimmerPlies: 2, cantilevers: [{ over: "wC-1", backspan: ft(backspan) }],
    ...(girder ? { girders: [{ id: "G1", through: { x: inch(66), y: ft(6) }, size: "3-2x10", posts: [ft(0), ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }] } : {}),
  });
  if (wall) building.wall(ctx, { id: "wUp", level: "L2", from: { x: inch(165.25), y: ft(0) }, to: { x: inch(165.25), y: ft(12) }, thickness: inch(5.5), height: ft(8) });
  structural.gravityTransfer(ctx, {
    id: "GT", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } },
    ...(wall ? { addedLoads: [{ id: "w", on: "wUp-1", case: "dead", plf: wall, source: "test: the wall and what it carries" }] } : {}),
  });
});
const readOf = (m: ModelState) => gravityTransferOf(m.elements, m.elements.GT!, "imperial")!;
const joist = (m: ModelState, label: string) => readOf(m).result.spans.find((s) => s.label.startsWith(label))!;
const lifts = (m: ModelState) => readOf(m).findings.filter((f) => f.code === "end-lifts" && f.message.startsWith("J4"));

describe("a cantilevered floor on the gravity path", () => {
  let plain: ModelState;
  let loaded: ModelState;
  beforeAll(async () => { plain = await house({}); loaded = await house({ wall: 200 }); }, 60_000);

  it("puts the load past the support on the overhang", () => {
    // 10 psf x 16 in. = 13.333 plf over 14 ft = 186.67 lb at 84 in.: 186.67 x (84 - 2.75) / 129.25 = 117.35 lb on wC.
    const j = joist(plain, "J4:");
    expect(j.spanMm / 25.4).toBeCloseTo(129.25, 3);
    expect(j.reactionB.dead / LB).toBeCloseTo(117.35, 1);
    expect(j.reactionA.dead / LB).toBeCloseTo(186.67 - 117.35, 1);
    expect(lifts(plain)).toEqual([]);
    const eq = readOf(plain).result.equilibrium;
    // 14 ft x 12 ft x 10 psf.
    expect(eq.applied.dead / LB).toBeCloseTo(1680, 1);
    expect(Math.abs(eq.residual.dead)).toBeLessThan(0.01);
  });

  it("gives the studs at the back the load with nothing on the overhang, and says so", () => {
    // 53.33 plf over 14 ft is 746.67 lb, 277.30 lb of it at wW with every span loaded. The 3 ft past wC lifts wW by 160 x 18 / 129.25 = 22.28 lb.
    const read = readOf(plain);
    const back = (r: typeof read.result) => r.spans.find((s) => s.label.startsWith("J4:"))!.reactionA.floor_live / LB;
    expect(back(read.result)).toBeCloseTo(277.3, 1);
    expect(back(read.heaviest)).toBeCloseTo(277.3 + 22.28, 1);
    const stud = studLoads(read.heaviest.walls.find((w) => w.id === "wW-1")!, 406.4)[0]!;
    expect(stud.floor_live).toBeGreaterThan(studLoads(read.result.walls.find((w) => w.id === "wW-1")!, 406.4)[0]!.floor_live * 1.05);
    expect(read.findings.filter((f) => f.code === "pattern-load").map((f) => f.message)).toEqual([expect.stringMatching(/^\d+ supports? carr/)]);
  });

  it("carries a wall near the free end on the overhang, and says what lifts behind it", () => {
    // The wall's 2,400 lb comes down as ten 240 lb loads 14.4 in. apart (none longer than 400 mm), each shared by the joists
    // beside it. J4, at 64 in., gets 36 + 228 + 12 = 276 lb by the lever rule, from those at 50.4, 64.8 and 79.2 in.
    // At 165.25 in., 33.25 in. past wC, it lifts wW by 276 x 33.25 / 129.25 = 71.00 lb.
    const j = joist(loaded, "J4:");
    expect(j.pointLoads.reduce((s, p) => s + p.load.dead, 0) / LB).toBeCloseTo(276, 1);
    expect(j.reactionA.dead / LB).toBeCloseTo(69.32 - 71, 1);
    // Live load on the 3 ft past wC alone: 53.33 plf x 3 ft = 160 lb at 18 in. past: 22.28 lb up. With the dead load, 23.96 lb up; with live load everywhere, nothing lifts.
    expect(j.reactionA.floor_live).toBeGreaterThan(0);
    const [f] = lifts(loaded);
    expect(f?.severity).toBe("warning");
    expect(f?.message).toMatch(/^J4:wW-1>wC-1>free lifts off wW-1 when live load is on its cantilever only \(0\.02 kip net, with its dead load on\)/);
  });

  it("gives the member's design its real length, supports and loads", () => {
    const j = joist(loaded, "J4:");
    const g = pathMemberGeometry(loaded.elements, loaded.elements.GT!, `beam:${j.id}`);
    if (!("kind" in g) || g.kind !== "beam") throw new Error(JSON.stringify(g));
    // From the west bearing (2.75 in.; the end over the wall is not an overhang) to the floor's edge.
    expect(g.geometry.supports.map((s) => s.at_ft)).toEqual([0, 10.771]);
    expect(g.geometry.length_ft).toBeCloseTo((168 - 2.75) / 12, 2);
    const wall = g.geometry.loads.filter((l) => l.kind === "point" && l.at_ft > 11);
    expect(wall.length).toBeGreaterThan(0);
    for (const l of wall) if (l.kind === "point") expect(l.at_ft).toBeCloseTo((165.25 - 2.75) / 12, 1);
    // The simple-span design refuses it and says where to go.
    expect(floorMemberGeometryOf(loaded.elements, loaded.elements.FF1!, "J4:wW-1>wC-1>free")).toEqual({ refused: expect.stringMatching(/cantilevers past its support: this design is for a simple span/) });
  });

  it("is continuous over a girder nearer than its backspan, with every load found again", async () => {
    const m = await house({ girder: true, backspan: 8, wall: 200 });
    const j = joist(m, "J4:");
    expect(j.between).toHaveLength(1);
    expect(j.between[0]?.target.kind).toBe("node");
    expect((j.between[0]!.station) / 25.4).toBeCloseTo(66 - 2.75, 2);
    const total = j.reactionA.dead + j.reactionB.dead + j.between[0]!.reaction.dead;
    expect(total / LB).toBeCloseTo(186.67 + 276, 1);
    expect(Math.abs(readOf(m).result.equilibrium.residual.dead)).toBeLessThan(0.01);
    // Cut at the girder instead where 5 ft back is enough.
    expect(joist(await house({ girder: true, backspan: 5 }), "J4:G1").between).toEqual([]);
  });

  it("takes the hole and the angled edge out of the load, and nothing else", async () => {
    // (14 + 12.5) / 2 x 12 = 159 sq ft, less 3 x 3 = 9: 150 sq ft at 10 psf.
    const m = await house({ hole: true, angled: true });
    const eq = readOf(m).result.equilibrium;
    expect(eq.applied.dead / LB).toBeCloseTo(1500, 0);
    expect(Math.abs(eq.residual.dead)).toBeLessThan(0.01);
    // The trimmer's two plies end apart on the angled edge and are still one member.
    expect(readOf(m).result.spans.filter((s) => s.role === "trimmer").map((s) => s.label).sort()).toEqual([expect.stringMatching(/^hole1-trimmer-a\d:.*\(2-2x10\)$/), expect.stringMatching(/^hole1-trimmer-b\d:.*\(2-2x10\)$/)]);
  });
});
