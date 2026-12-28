/**
 * @jest-environment node
 *
 * Roof uplift down the load path, on the example's one-story house and on a
 * truss roof: the forces against hand arithmetic, what is reported when
 * something is missing, and the connectors checked for it.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  connectorSetOf, connectorSets, connectorSettingValues, gravityTransferSets, readRoofUpliftSettings, ROOF_UPLIFT_BLOCK_DEPENDENCY, ROOF_UPLIFT_PATH_RULE_ID, ROOF_UPLIFT_PLAN_GRAPHICS, ROOF_UPLIFT_REVIEW_RULE_ID, roofUpliftOf, roofUpliftSets, roofUpliftSheet, roofUpliftValues, upliftChecksOf,
  type RoofUpliftInput, type RoofUpliftRead,
} from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/roof-uplift-to-connectors";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:roof-uplift" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  return withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model));
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const empty: ModelState = { modelId: "uplift", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const LB = 4.4482216152605;
const lb = (n: number) => n / LB;

let house: ModelState;
let set = "";
let framing = "";
let south = "";
beforeAll(async () => {
  house = await runOn(empty, example);
  set = roofUpliftSets(house.elements)[0]!.id;
  framing = stated().cases[0]!.roofs[0]!.framing;
  south = stated().wallWeight[0]!.wall;
}, 90_000);
const stated = () => readRoofUpliftSettings(house.elements[set]!).settings!;
const read = (m: ModelState): RoofUpliftRead => roofUpliftOf(m.elements, m.elements[set]!)!;
const withInput = (patch: Partial<RoofUpliftInput>, m: ModelState = house): ModelState => {
  const r = roofUpliftValues({ ...stated(), ...patch });
  if ("refused" in r) throw new Error(r.refused);
  return { ...m, elements: { ...m.elements, [set]: { ...m.elements[set]!, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as BimElement } };
};
const joint = (r: RoofUpliftRead, id: string) => r.joints.find((j) => j.id === id)!;
const codes = (m: ModelState) => read(m).findings.map((f) => f.code);
const rules = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return new Set(e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.roof_uplift")).map((f) => f.rule)); };

describe("forces, against hand arithmetic", () => {
  // 24 psf on 16 in.: 32 plf on plan over 13 ft (a 12 in. tail and 144 in. to the ridge) = 416 lb. The wall's middle is
  // 2.75 in. in and the ridge beam's face 141.75 in., 139 in. apart; the load's middle is at 66 in.
  const eave = (416 * (141.75 - 66)) / 139;
  it("puts a rafter's uplift on its wall and its ridge beam by statics, less the factored dead load", () => {
    const a = joint(read(house), `${framing}/R8-f0/a`).forces[0]!;
    expect(lb(a.wind)).toBeCloseTo(eave, 0);
    expect(lb(a.dead)).toBeCloseTo(eave / 3, 0);
    expect(lb(a.net)).toBeCloseTo(0.6 * eave - (0.6 * eave) / 3, 0);
    expect(lb(joint(read(house), `${framing}/R8-f0/b`).forces[0]!.wind)).toBeCloseTo(416 - eave, 0);
  });
  it("takes the rafters over the window to its jambs, and counts only the solid wall's weight there", () => {
    // Rafters at 112.75, 128.75, 144.75, 160.75 and 176.75 in.; the window runs from 108 to 180 in.
    const left = [112.75, 128.75, 144.75, 160.75, 176.75].reduce((t, x) => t + (eave * (180 - x)) / 72, 0);
    const jamb = read(house).joints.filter((j) => j.in === south && j.jamb && j.kind === "wall_top").sort((a, b) => a.at.x - b.at.x)[0]!;
    expect(lb(jamb.forces[0]!.wind)).toBeCloseTo(left, 0);
    const base = joint(read(house), jamb.id.replace("/top", "/base")).forces[0]!;
    // The last rafter before the window is at 96.75 in.: half way from it to the jamb is 5.625 in. of wall, at 64 plf.
    expect(lb(base.dead - jamb.forces[0]!.dead)).toBeCloseTo((64 * 5.625) / 12, 0);
  });
  it("loses nothing on the way to the footings", () => {
    for (const b of read(house).balance) {
      const row = (what: string) => b.rows.find((r) => r.what === what)!;
      expect(row("foundations").wind).toBeCloseTo(row("applied").wind, 3);
      for (const w of ["nothing", "residual"]) expect(Math.abs(row(w).wind) + Math.abs(row(w).dead)).toBeLessThan(0.01);
    }
    expect(lb(read(house).balance[0]!.rows[0]!.wind)).toBeCloseTo(24 * 24 * 26, 0);
  });
  it("keeps each case apart: the edge zone governs only where it is", () => {
    const r = read(house);
    expect(joint(r, `${framing}/R2-f0/a`).worst.case).toBe("W2 edge");
    expect(joint(r, `${framing}/R8-f0/a`).worst.case).toBe("W1");
    expect(joint(r, `${framing}/R2-f0/a`).forces[1]!.wind / joint(r, `${framing}/R2-f0/a`).forces[0]!.wind).toBeCloseTo(60 / 24, 6);
  });
  it("combines at strength level when asked", () => {
    const r = read(withInput({ basis: "strength" }));
    const f = joint(r, `${framing}/R8-f0/a`).forces[0]!;
    expect(r.combination).toBe("1.0W - 0.9D");
    expect(f.net).toBeCloseTo(f.wind - 0.9 * f.dead, 6);
  });
});

describe("what is missing or wrong", () => {
  it("counts no dead load when none is stated, and says so", () => {
    const m = withInput({ resistingDead: [], wallWeight: [] });
    expect(codes(m)).toContain("no-resisting-dead");
    expect(read(m).joints.every((j) => j.forces.every((f) => f.dead === 0))).toBe(true);
  });
  it("reports uplift left unstated, stated on what isn't there, and on no path", () => {
    const only = withInput({ cases: [{ name: "W1", roofs: [{ framing, psf: 24, source: "Test load", members: ["R1-f0", "R99-f0"] }] }] });
    expect(codes(only)).toEqual(expect.arrayContaining(["uplift-unstated", "member-lost"]));
    expect(read(only).complete).toBe(false);
    expect(codes(withInput({ cases: [{ name: "W1", roofs: [{ framing: "gone", psf: 24, source: "Test load" }] }] }))).toContain("framing-lost");
    expect(codes(withInput({ gravityTransfer: "gone" }))).toEqual(["path-lost"]);
    expect(codes(withInput({ wallWeight: [{ wall: "gone", plf: 10, source: "Test weight" }] }))).toContain("wall-lost");
  });
  it("combines nothing without a confirmed loading standard", () => {
    const m: ModelState = { ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([, e]) => e.kind !== "determination")) };
    expect(codes(m)).toEqual(["no-loading-standard"]);
    expect(read(m).joints).toEqual([]);
    expect(rules(m)).toContain(ROOF_UPLIFT_PATH_RULE_ID);
  });
  it("reports uplift with no footing under it, and a footing that lifts", () => {
    const pad = Object.values(house.elements).find((e) => e.kind === "component" && e.values?.mark === "P1")!;
    const m: ModelState = { ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([id]) => id !== pad.id)) };
    expect(read(m).findings.find((f) => f.code === "uplift-lost")?.severity).toBe("error");
    expect(rules(m)).toContain(ROOF_UPLIFT_PATH_RULE_ID);
    expect(codes(withInput({ footings: undefined } as never))).toContain("footing-lifts");
    expect(rules(house)).toEqual(new Set([ROOF_UPLIFT_REVIEW_RULE_ID]));
  });
  it("refuses settings that make no sense", async () => {
    expect(roofUpliftValues({ gravityTransfer: "g", basis: "asd" })).toHaveProperty("refused");
    expect(roofUpliftValues({ ...stated(), cases: [{ name: "W1", roofs: [{ framing, psf: -5, source: "Test load" }] }] })).toHaveProperty("refused");
    await expect(run(house, (ctx) => { structural.roofUplift(ctx, { ...stated(), gravityTransfer: framing }); })).rejects.toThrow(/not a gravity transfer set/);
    const broken: ModelState = { ...house, elements: { ...house.elements, [set]: { ...house.elements[set]!, values: { "struct.roof_uplift": "{" } } as BimElement } };
    expect(codes(broken)).toEqual(["unreadable"]);
  });
});

describe("connectors", () => {
  const cset = (m: ModelState) => connectorSetOf(m.elements, connectorSets(m.elements)[0]!)!;
  const scope = () => cset(house).settings.scope;
  it("checks each for the net uplift, by its own case", () => {
    const c = cset(house);
    expect(c.connections.map((x) => [x.id, x.status, x.choice])).toEqual([["UP1", "ok", "current"], ["UP2", "ok", "current"], ["UP3", "ok", "current"], ["UP4", "ok", "current"]]);
    const worst = joint(read(house), `${framing}/R2-f0/a`).worst;
    const k = c.connections[0]!.checks.filter((x) => x.point === `${framing}/R2-f0/a`).sort((a, b) => b.demand.lb - a.demand.lb)[0]!;
    expect(k.demand).toMatchObject({ direction: "up", basis: "asd", duration: 1.6 });
    expect(k.demand.lb).toBeCloseTo(lb(worst.net), 3);
    expect(k.ratio).toBeCloseTo(lb(worst.net) / 500, 3);
  });
  it("goes stale when the uplift changes, and over when it is too much", () => {
    const more = withInput({ cases: [{ name: "W1", roofs: [{ framing, psf: 200, source: "Test load" }] }] });
    expect(cset(more).connections[0]).toMatchObject({ status: "over", choice: "stale" });
  });
  it("says a joint is held down rather than asking for a demand", () => {
    const none = cset(withInput({ cases: [{ name: "W1", roofs: [{ framing, psf: 5, source: "Test load" }] }] }));
    expect(none.connections.map((x) => x.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(none.findings.map((f) => f.code)).toContain("held-down");
    expect(none.findings.map((f) => f.code)).not.toContain("demand-missing");
  });
  it("won't pass on uplift that can't be read", () => {
    const m = withInput({ gravityTransfer: "gone" });
    expect(cset(m).complete).toBe(false);
    expect(cset(m).findings.map((f) => f.code)).toEqual(expect.arrayContaining(["uplift-incomplete", "uplift-other-path"]));
    const lost: ModelState = { ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([id]) => id !== set)) };
    expect(cset(lost).findings.map((f) => f.code)).toContain("scope-lost");
  });
  it("counts the lifting joints with nothing on them", () => {
    expect(cset(house).findings.find((f) => f.code === "uplift-unconnected")?.message).toMatch(/^7 joints lift with no connector on them: 4 roof member ends, 3 post bases/);
  });
  it("needs its wind load duration", async () => {
    const { duration: _, ...bare } = scope();
    const m = await run(house, (ctx) => { const c = cset(house); structural.connectors(ctx, { id: c.id, scope: bare, library: c.settings.library, connections: c.settings.connections }); });
    expect(cset(m).connections[1]!.status).not.toBe("ok");
  });
});

describe("a truss roof", () => {
  let m: ModelState;
  const build = async (uplift: number | null, basis: "asd" | "strength" = "asd") => run({ ...empty, elements: Object.fromEntries(Object.entries(house.elements).filter(([, e]) => e.kind === "determination")) }, (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const long = [["wS", 1.75], ["wN", 336 - 1.75]] as const;
    const walls = long.map(([id, y]) => building.wall(ctx, { id, level: "L1", from: { x: ft(0), y: inch(y) }, to: { x: ft(8), y: inch(y) }, thickness: inch(3.5), height: ft(9) }));
    for (const [id, y] of long) building.footing(ctx, { id: `f${id}`, level: "L1", at: { x: ft(4), y: inch(y) }, width: ft(9), depth: inch(20), thickness: inch(10) });
    const up = uplift === null ? {} : { uplift: units.of("force", uplift, "lbf") };
    const t = building.woodTruss(ctx, {
      mark: "T1", configuration: "fink", span: ft(28), pitch: 6, heel: inch(9), overhang: inch(16), spacing: inch(24), quantity: 3,
      lumber: { topChord: { size: "2x6", grade: "SP No.2" }, bottomChord: { size: "2x4", grade: "SP No.2" }, webs: { size: "2x4", grade: "SP No.3" } },
      bearings: [{ from: inch(0), width: inch(3.5), ...up }, { from: ft(28 - 3.5 / 12), width: inch(3.5), ...up }], supplier: { name: "Example Truss Co.", job: "EX-1", drawing: "T1" }, source: "Example Truss Co. T1",
    });
    const placed = building.placeWoodTrusses(ctx, { truss: t.type, level: "L1", at: { x: ft(1), y: ft(0) }, rotationDeg: 90, side: "right", height: ft(9), count: 3, spacing: inch(24) });
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: inch(-16) }, { x: ft(8), y: inch(-16) }, { x: ft(8), y: inch(352) }, { x: ft(0), y: inch(352) }], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(109) });
    structural.frameRoof(ctx, { roof: "RF", system: "trusses", trusses: [...placed], supports: walls, id: "RFF" });
    const gt = structural.gravityTransfer(ctx, { framing: ["RFF"], roofLoads: { dead: { psf: 15, source: "Test dead load" } } });
    const id = structural.roofUplift(ctx, { gravityTransfer: gt, basis: "asd", trusses: { framing: ["RFF"], basis, source: "Example Truss Co. T1" }, wallWeight: walls.map((wall) => ({ wall, plf: 60, source: "Test weight" })) });
    structural.connectors(ctx, {
      scope: { roofUplift: id, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } },
      library: { TIE: { origin: "engineer", model: "TEST TIE", source: "Test value", use: ["roof_to_wall"], basis: "asd", capacities: [{ direction: "up", lb: 400, duration: 1.6 }], fasteners: [{ into: "truss", type: "8d", count: 5 }] } },
      connections: [{ id: "T1", at: { uplift: id, trusses: "all" }, product: "TIE" }],
    });
  });
  const up = (x: ModelState) => roofUpliftOf(x.elements, roofUpliftSets(x.elements)[0]!)!;
  beforeAll(async () => { m = await build(310); }, 90_000);
  it("carries each bearing's stated net uplift down its wall, less only the wall's weight", () => {
    const r = up(m);
    expect(r.joints.filter((j) => j.kind === "truss").map((j) => Math.round(lb(j.worst.net)))).toEqual([310, 310, 310, 310, 310, 310]);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    // Trusses at 1, 3 and 5 ft on an 8 ft wall: the middle one has 2 ft of wall, 120 lb.
    const mid = r.joints.filter((j) => j.kind === "wall_base" && j.in.startsWith("wS")).sort((a, b) => a.at.x - b.at.x)[1]!;
    expect(lb(mid.worst.net)).toBeCloseTo(310 - 0.6 * 120, 0);
    expect(lb(r.foundations[0]!.worst.stated)).toBeCloseTo(930, 0);
  });
  it("checks a tie on every truss end", () => {
    const c = connectorSetOf(m.elements, connectorSets(m.elements)[0]!)!.connections[0]!;
    expect([c.points.length, c.status, Math.round(c.worst! * 1000)]).toEqual([6, "ok", 775]);
  });
  it("takes none for granted: unstated uplift and another basis are errors", async () => {
    expect(up(await build(null)).findings.map((f) => f.code)).toContain("truss-uplift-unstated");
    const other = up(await build(310, "strength"));
    expect(other.findings.map((f) => f.code)).toContain("basis-mismatch");
    expect(other.joints).toEqual([]);
  }, 90_000);
});

describe("rafters that run on over a purlin", () => {
  let m: ModelState;
  beforeAll(async () => {
    m = await run(house, (ctx) => {
      const roof = structural.roofFraming(ctx, framing).roof ?? "", walls = stated().wallWeight.slice(0, 2).map((w) => w.wall);
      structural.frameRoof(ctx, {
        id: framing, roof, rafterSize: "2x8", spacing: inch(16), supports: walls, ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(12), inch(288 - 2.75)], postSize: "6x6", postBase: ft(0) },
        purlins: [{ plane: "f0", up: inch(72), size: "2x8", posts: [2, 72, 144, 216, 286].map((x) => inch(x)), postSize: "4x4", postBase: ft(0) }],
      });
      // The two end posts stand over the end walls; the three between them need pads of their own.
      const level = ctx.model.ofKind("level")[0]!.id;
      for (const x of [72, 144, 216]) building.footing(ctx, { level, at: { x: inch(1300 * 12 + x), y: inch(-520 * 12 + 60) }, width: inch(24), depth: inch(24), thickness: inch(10) });
    });
  }, 90_000);
  it("lifts all three supports as a continuous beam does, not as a simple span or as its gravity load", () => {
    const r = read(m), w1 = r.solved[0]!, on = w1.spans.find((n) => n.keys?.includes("R6-f0"))!, got = w1.result.spans.find((n) => n.id === on.id)!;
    // 24 psf on 16 in. of roof, in plan, from the eave to the ridge line, half the beam past the rafter's seat; three moments, with both tails.
    const w = (24 * 16) / 12, f = (mm: number) => mm / 304.8, tail = -f(on.ownPieces![0]!.from), L1 = f(got.between[0]!.station), L2 = f(got.spanMm) - L1, past = f(on.ownPieces![on.ownPieces!.length - 1]!.to) - L1 - L2;
    const Ma = (-w * tail ** 2) / 2, Mc = (-w * past ** 2) / 2, Mb = (-(w * (L1 ** 3 + L2 ** 3)) / 4 - Ma * L1 - Mc * L2) / (2 * (L1 + L2));
    const ra = w * tail + (w * L1) / 2 + (Mb - Ma) / L1, rc = w * past + (w * L2) / 2 + (Mb - Mc) / L2, rb = w * (tail + L1 + L2 + past) - ra - rc;
    expect(Math.min(tail, L1, L2)).toBeGreaterThan(0.9);
    expect(past * 12).toBeCloseTo(2.25, 0);
    expect([got.reactionA, got.between[0]!.reaction, got.reactionB].map((x) => lb(x.snow))).toEqual([ra, rb, rc].map((x) => expect.closeTo(x, 0)));
    const mid = joint(r, `${framing}/R6-f0/m1`);
    expect(lb(mid.forces.find((x) => x.case === "W1")!.wind)).toBeCloseTo(rb, 0);
    expect(mid.to).toMatchObject({ kind: "member" });
  });
  it("loses nothing on the way, and bends each way: up between supports, the other way over them", () => {
    const r = read(m);
    for (const b of r.balance) for (const what of ["residual", "nothing"]) expect(Math.abs(lb(b.rows.find((x) => x.what === what)!.wind))).toBeLessThan(0.5);
    expect(codes(m)).not.toEqual(expect.arrayContaining(["uplift-lost"]));
    const items = upliftChecksOf(m.elements, m.elements[set]!)!.members.find((x) => x.id === "rafters")!.items;
    expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(["Bending up", "Bending over a support or at a tail", "Shear"]));
  });
  it("counts the purlin's seats as joints to be tied, and takes a connector there", () => {
    const place = (end: "between" | "a") => {
      const c = connectorSetOf(m.elements, connectorSets(m.elements)[0]!)!.settings, v = connectorSettingValues({ ...c, connections: [...c.connections.filter((x) => x.id !== "MID"), { id: "MID", at: { framing, members: ["R6-f0"], end }, product: "TIE2" }] } as Parameters<typeof connectorSettingValues>[0]);
      if ("refused" in v) throw new Error(v.refused);
      const id = connectorSets(m.elements)[0]!.id;
      const next = { ...m, elements: { ...m.elements, [id]: { ...m.elements[id]!, values: Object.fromEntries(Object.entries(v.values).filter(([, x]) => x !== null)) } as BimElement } };
      return connectorSetOf(next.elements, next.elements[id]!)!.connections.find((x) => x.id === "MID")!;
    };
    const mid = place("between");
    expect(mid.points.map((p) => p.id)).toEqual([`${framing}/R6-f0/m1`]);
    expect(Math.max(...mid.points[0]!.demands.filter((d) => d.direction === "up").map((d) => d.lb))).toBeCloseTo(lb(joint(read(m), `${framing}/R6-f0/m1`).worst.net), 0);
    expect(place("a").points[0]!.id).toBe(`${framing}/R6-f0/a`);
  });
  it("carries a wind-up load added by hand in every case, and says so", async () => {
    const gt = stated().gravityTransfer, before = lb(read(house).balance[0]!.rows.find((x) => x.what === "applied")!.wind);
    const with_ = await run(house, (ctx) => { const g = structural.gravityTransferOf(ctx, gt); expect(g).toBeTruthy(); structural.gravityTransfer(ctx, { id: gt, framing: [framing], roofLoads: { dead: { psf: 15, source: "SAMPLE" }, roofLive: { psf: 20, source: "SAMPLE" } }, addedLoads: [{ id: "CANOPY", on: south, case: "wind_up", lb: 500, at: ft(3), source: "SAMPLE canopy" }] }); });
    const r = read(with_);
    for (const [i, b] of r.balance.entries()) expect(lb(b.rows.find((x) => x.what === "applied")!.wind) - lb(read(house).balance[i]!.rows.find((x) => x.what === "applied")!.wind)).toBeCloseTo(500, 1);
    expect(before).toBeGreaterThan(0);
    expect(r.findings.map((f) => f.code)).toContain("added-uplift");
  }, 90_000);
});

describe("drawn and printed", () => {
  it("draws a mark at each stud line that lifts, and nothing at coarse detail", () => {
    const ctx = (detail: string) => ({ elements: house.elements, levelId: (house.elements[set] as { placement: { levelId: string } }).placement.levelId, detail, unitSystem: "imperial" }) as never;
    const g = ROOF_UPLIFT_PLAN_GRAPHICS.planGraphics(house.elements[set]!, ctx("medium")) ?? [];
    expect(g.filter((x) => x.form === "line")).toHaveLength(2 * read(house).joints.filter((j) => (j.kind === "wall_base" || j.kind === "post_base") && j.worst.net > 2.2).length);
    expect(ROOF_UPLIFT_PLAN_GRAPHICS.planGraphics(house.elements[set]!, ctx("coarse"))).toEqual([]);
  });
  it("prints every source, and redraws when the framing it reads changes", () => {
    const s = roofUpliftSheet(house, { subjectId: set } as never);
    expect(JSON.stringify(s)).toContain("SAMPLE wind calculation W-1");
    expect("refused" in roofUpliftSheet(house, { subjectId: framing } as never)).toBe(true);
    const out = new Set<BimElement["id"]>();
    expect(ROOF_UPLIFT_BLOCK_DEPENDENCY.collect(house.elements, house.elements[set]!.id, out)).toBe(true);
    for (const id of [framing, south, gravityTransferSets(house.elements)[0]!.id]) expect([...out].map(String)).toContain(id);
  });
});
