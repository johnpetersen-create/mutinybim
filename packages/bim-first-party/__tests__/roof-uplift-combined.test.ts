/**
 * @jest-environment node
 *
 * Roof uplift with the shear walls, the members it bends the other way and
 * the footings, on the example's one-story house: against hand arithmetic,
 * and what is refused or left unresolved.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { isLateralSystem, lateralSettingValues, lateralSystemOf, readRoofUpliftSettings, roofUpliftOf, roofUpliftSets, roofUpliftValues, upliftChecksOf, upliftLoadPathOf, type RoofUpliftInput, type UpliftChecksRead } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units } from "@permitzip/bim-script";
import example from "../../bim-script/examples/roof-uplift-to-connectors";

installFirstPartyAddOns();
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
const empty: ModelState = { modelId: "uplift", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const LB = 4.4482216152605;
const lb = (n: number) => n / LB;

let house: ModelState;
/** The example as it ends: panels carry the long walls' uplift. */
let detailed: ModelState;
let set = "";
let south = "";
let lateral = "";
beforeAll(async () => {
  house = await runOn(empty, example);
  set = roofUpliftSets(house.elements)[0]!.id;
  lateral = Object.values(house.elements).find((e) => isLateralSystem(e))!.id;
  south = stated().wallWeight[0]!.wall;
  detailed = house;
  // Most of what follows is with the hold-downs gathering the studs' uplift, one uplift case in both directions.
  house = withInput({ sheathing: undefined, solePlates: undefined, bearing: undefined, cases: stated().cases.map(({ direction: _, ...c }) => c), lateral: { ...stated().lateral!, pairs: [{ case: "W1", direction: "x" }, { case: "W1", direction: "y" }] } });
}, 90_000);
const stated = () => readRoofUpliftSettings(house.elements[set]!).settings!;
const withInput = (patch: { [K in keyof RoofUpliftInput]?: RoofUpliftInput[K] | undefined }, m: ModelState = house): ModelState => {
  const r = roofUpliftValues({ ...readRoofUpliftSettings(m.elements[set]!).settings!, ...patch } as RoofUpliftInput);
  if ("refused" in r) throw new Error(r.refused);
  return { ...m, elements: { ...m.elements, [set]: { ...m.elements[set]!, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as BimElement } };
};
const checks = (m: ModelState): UpliftChecksRead => upliftChecksOf(m.elements, m.elements[set]!)!;
const codes = (m: ModelState) => checks(m).findings.map((f) => f.code);
const pairs = (over: object = {}) => ({ ...stated().lateral!, ...over });
type Lateral = Parameters<typeof lateralSettingValues>[0];
const withLateral = (change: (s: Lateral) => Lateral, m: ModelState = house): ModelState => {
  const r = lateralSettingValues(change(structuredClone(lateralSystemOf(m.elements, m.elements[lateral]!)!.settings) as Lateral));
  if ("refused" in r) throw new Error(r.refused);
  return { ...m, elements: { ...m.elements, [lateral]: { ...m.elements[lateral]!, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as BimElement } };
};
const chord = (m: ModelState, wall: string, end: "start" | "end") => checks(m).chords.find((c) => c.wallId === wall && c.chord.endsWith(`:${end}`))!;

describe("overturning with the roof's uplift", () => {
  it("adds them at each chord, with the dead load counted once", () => {
    // 2,700 lb on the south wall, 18 ft of it solid in two 9 ft lengths, chords 3 in. in: 150 plf by 9 ft by 8 ft over 8.5 ft.
    const c = checks(house).chords.filter((x) => x.wallId === south);
    expect(c).toHaveLength(4);
    for (const x of c) expect(lb(x.worst.overturning)).toBeCloseTo((150 * 9 * 8) / 8.5, 0);
    // What the four chords take of the roof is what the uplift path brings to the wall's footing.
    const w = roofUpliftOf(house.elements, house.elements[set]!)!.solved.find((x) => x.name === "W1")!.result.walls.find((x) => x.id === south)!;
    expect(c.reduce((t, x) => t + x.worst.uplift, 0)).toBeCloseTo(w.leaving.reduce((n, l) => n + 0.6 * l.load.snow - 0.6 * l.load.dead, 0), 1);
  });
  it("loses nothing on the way to the footings, and swaps ends when the wind turns", () => {
    for (const b of checks(house).balance) expect(Math.abs(b.residual)).toBeLessThan(1);
    const [a, b] = [chord(house, south, "start"), chord(house, south, "end")];
    expect(a.worst.name).toBe("W1 with x-wind");
    expect(b.worst.name).toBe("W1 with x-wind reversed");
  });
  it("never adds earthquake or another direction's wind to the uplift", () => {
    for (const c of checks(house).chords) for (const f of c.forces) if (f.kind === "seismic") expect(f.uplift).toBe(0);
    const l = lateralSystemOf(house.elements, house.elements[lateral]!)!, x = chord(house, south, "start");
    expect(x.forces.find((f) => f.kind === "seismic")!.net).toBeCloseTo(l.chords.find((c) => c.from === x.chord && c.caseId === "x-seismic")!.tension, 6);
    expect(x.forces.filter((f) => /y-wind/.test(f.name))).toEqual([]);
  });
  it("brings strength wind to allowable stress by 0.6, and refuses the other way", () => {
    const strength = withLateral((s) => ({ ...s, basis: { basis: "strength", source: "SAMPLE" }, diaphragms: s.diaphragms.map((d) => ({ ...d, forces: { x: { wind: { lb: 5400 / 0.6, source: "SAMPLE" } }, y: { wind: { lb: 5400 / 0.6, source: "SAMPLE" } } } })) }));
    expect(chord(strength, south, "start").worst.net).toBeCloseTo(chord(house, south, "start").worst.net, 3);
    expect(chord(strength, south, "start").holdDown).toBeNull();
    expect(codes(withInput({ basis: "strength", members: undefined }))).toContain("lateral-basis");
    expect(checks(withInput({ basis: "strength", members: undefined })).chords).toEqual([]);
  });
  it("won't pair components wind, a case with no method, or one that isn't there", () => {
    expect(codes(withInput({ lateral: pairs({ pairs: [{ case: "W2 edge", direction: "x" }] }) }))).toEqual(expect.arrayContaining(["pair-components", "pair-missing"]));
    expect(codes(withInput({ cases: stated().cases.map(({ method: _, ...c }) => ({ ...c, method: c.name === "W1" ? undefined : _ })) }))).toContain("pair-method");
    expect(codes(withInput({ lateral: pairs({ pairs: [{ case: "W9", direction: "x" }] }) }))).toContain("pair-lost");
    expect(codes(withInput({ lateral: pairs({ system: "nothing" }) }))).toContain("lateral-lost");
  });
  it("leaves each stud line's own uplift to its strap when straps are said to take it", () => {
    const ties = withInput({ lateral: pairs({ upliftBy: "ties" }) });
    expect(chord(ties, south, "start").worst.uplift).toBeLessThanOrEqual(0);
    expect(chord(ties, south, "start").worst.overturning).toBeCloseTo(chord(house, south, "start").worst.overturning, 6);
  });
  it("is short when the hold-down is, and unresolved when none is stated", () => {
    const small = withLateral((s) => ({ ...s, wallTypes: { SW1: { ...s.wallTypes.SW1!, holdDown: { lb: 1500, source: "SAMPLE" } } } }));
    expect(codes(small)).toContain("chord-over");
    const none = withLateral((s) => { const { holdDown: _, ...t } = s.wallTypes.SW1!; return { ...s, wallTypes: { SW1: t } }; });
    expect(chord(none, south, "start").status).toBe("unresolved");
    expect(upliftLoadPathOf(none.elements, none.elements[set]!)!.unresolved.join(" ")).toMatch(/nothing is stated or chosen/);
  });
});

describe("a pressure worked out from the site", () => {
  it("is ASCE 7's, and follows the speed squared", () => {
    // 0.00256 · Kz 0.85 · 115² · Kd 0.85 = 24.46 psf, by 0.7 + 0.18.
    const p = (m: ModelState) => roofUpliftOf(m.elements, m.elements[set]!)!.pressures.find((x) => x.case === "W3 site")!;
    expect(p(house).psf).toBeCloseTo(24.46 * 0.88, 1);
    expect(p(withInput({ site: { ...stated().site!, speedMph: 230 } })).psf).toBeCloseTo(4 * p(house).psf, 6);
  });
  it("is refused, not guessed, without the site or the method", () => {
    for (const m of [withInput({ site: undefined }), withInput({ cases: stated().cases.map((c) => (c.name === "W3 site" ? { ...c, method: undefined } : c)) as never })]) {
      const r = roofUpliftOf(m.elements, m.elements[set]!)!;
      expect(r.findings.map((f) => f.code)).toContain("pressure-refused");
      expect(r.complete).toBe(false);
    }
  });
  it("takes one of a pressure and a coefficient, and warns of tornado loads", () => {
    const roof = stated().cases[0]!.roofs[0]!;
    expect(roofUpliftValues({ ...stated(), cases: [{ name: "X", roofs: [{ framing: roof.framing, source: "s" }] }] })).toHaveProperty("refused");
    const four = withInput({ site: { ...stated().site!, riskCategory: "IV" } });
    expect(roofUpliftOf(four.elements, four.elements[set]!)!.findings.map((f) => f.code)).toContain("tornado");
  });
});

describe("members bent and pulled up", () => {
  const member = (m: ModelState, id: string) => checks(m).members.find((x) => x.id === id)!;
  const only = (id: string, over: object) => withInput({ members: stated().members!.map((m) => (m.id === id ? { ...m, ...over } : m)) as never });
  it("checks a rafter over its sloped span, wind square to it and dead load plumb", () => {
    // Edge zone: 0.6 · 60 psf up, 0.6 · 8 psf down on plan, at 16 in.; 139 in. on plan at 6/12; Sx 13.14 in³ (2x8).
    const w = (0.6 * 60 - (0.6 * 8) / 1.25) * (16 / 12) / 12, L = 139 * Math.sqrt(1.25), allowed = 900 * 1.6 * 1.2 * 1.15;
    const bend = member(house, "rafters").items.find((i) => i.what === "bending_up")!;
    // The tail beyond the wall would take a little off this; that relief is not counted.
    expect(bend.demand).toBeCloseTo((w * L * L) / 8 / 13.14, 0);
    expect(bend.capacity).toBeCloseTo(allowed, 0);
  });
  it("does not pass what it isn't told: brace, design value, ply fasteners, section", () => {
    for (const [id, over] of [["rafters", { bottomBraceFt: undefined }], ["header", { fb: undefined }], ["header", { pliesLb: undefined }], ["studs", { section: undefined }], ["studs", { ft: undefined }], ["plates", { studSpacingIn: undefined }]] as const) expect([id, over, member(only(id, over), id).status]).toEqual([id, over, "unresolved"]);
  });
  it("is over when it is, and says which", () => {
    const weak = only("rafters", { fb: 300 });
    expect(member(weak, "rafters").status).toBe("over");
    expect(codes(weak)).toContain("member-over");
  });
  it("refuses strength level and a project with no NDS 2018, and reports a member that isn't there", () => {
    expect(codes(withInput({ basis: "strength", lateral: undefined }))).toContain("members-refused");
    const none = { ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([, e]) => !(e.kind === "determination" && JSON.stringify(e).includes("structural.nds")))) } as ModelState;
    expect(codes(none)).toContain("members-refused");
    expect(checks(none).members.every((m) => m.status === "unresolved")).toBe(true);
    expect(codes(only("ridge", { on: { framing: stated().cases[0]!.roofs[0]!.framing, members: ["RB7"] } }))).toContain("member-check-lost");
  });
  it("counts what is bent or pulled up with no check", () => {
    expect(checks(withInput({ members: undefined })).open.join(" ")).toMatch(/bent up, with no member check.*stud lines.*pulled up, with no member check/);
    expect(checks(house).open.join(" ")).not.toMatch(/with no member check/);
  });
});

describe("footings", () => {
  const footing = (m: ModelState, label: string) => checks(m).footings.find((f) => f.label === label)!;
  const item = (m: ModelState, label: string, what: string) => footing(m, label).items.find((i) => i.what === what)!;
  it("holds a post's footing down by 0.6 of its own weight", () => {
    // 30 x 30 x 12 in. at 145 pcf; the ridge post pulls 1,338 lb.
    const p = item(house, "P1", "held_down");
    expect(p.capacity).toBeCloseTo(0.6 * 2.5 * 2.5 * 145, 0);
    expect(p.demand).toBeCloseTo(1338, 0);
    expect(p.status).toBe("over");
    const buried = withInput({ footings: { ...stated().footings!, soilDepthFt: 3 } });
    expect(item(buried, "P1", "held_down").capacity).toBeCloseTo(0.6 * 2.5 * 2.5 * (145 + 300), 0);
    expect(item(buried, "P1", "held_down").status).toBe("ok");
  });
  it("carries the shear to the footing's underside and compares sliding with what is left of its load", () => {
    expect(item(house, "F2", "sliding").demand).toBeCloseTo(2700, 0);
    expect(item(withInput({ footings: { ...stated().footings!, friction: 0.7 } }), "F2", "sliding").capacity).toBeCloseTo(2 * item(house, "F2", "sliding").capacity!, 3);
  });
  it("is unresolved, never passed, with a value missing or none at all", () => {
    const { friction: _f, allowablePsf: _a, ...bare } = stated().footings!;
    expect(item(withInput({ footings: bare }), "F2", "sliding").status).toBe("unresolved");
    expect(item(withInput({ footings: bare }), "F2", "soil").status).toBe("unresolved");
    expect(checks(withInput({ footings: undefined })).footings.every((f) => f.status === "unresolved")).toBe(true);
  });
});

describe("a framed roof opening", () => {
  const build = async (plies: boolean) => {
    const { ft, in: inch } = units, at = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
    return runOn({ ...empty, elements: Object.fromEntries(Object.entries(house.elements).filter(([, e]) => e.kind === "determination")) }, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run(ctx) {
      const level = building.level(ctx, { name: "L", elevation: ft(0) });
      const wall = (y: number) => building.wall(ctx, { level, from: at(0, y), to: at(288, y), thickness: inch(5.5), height: inch(96) });
      const walls = [wall(2.75), wall(285.25)];
      for (const y of [2.75, 285.25]) building.footing(ctx, { level, at: at(144, y), width: inch(312), depth: inch(24), thickness: inch(10) });
      building.footing(ctx, { level, at: at(144, 144), width: inch(30), thickness: inch(12) });
      for (const x of [2.75, 285.25]) building.footing(ctx, { level, at: at(x, 144), width: inch(24), thickness: inch(12) });
      const roof = building.roof(ctx, { level, points: [at(0, -12), at(288, -12), at(288, 300), at(0, 300)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(96 + 7.25 * Math.sqrt(1.25) - 8), holes: [[at(60, 50), at(108, 50), at(108, 90), at(60, 90)]] });
      const framing = structural.frameRoof(ctx, { roof, rafterSize: "2x8", spacing: inch(16), supports: walls, ...(plies ? { headerPlies: 2 as const, trimmerPlies: 2 as const } : {}), ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(12), inch(285.25)], postSize: "6x6", postBase: ft(0) } });
      const transfer = structural.gravityTransfer(ctx, { framing: [framing], roofLoads: { dead: { psf: 15, source: "SAMPLE" }, roofLive: { psf: 20, source: "SAMPLE" } } });
      structural.roofUplift(ctx, { gravityTransfer: transfer, basis: "asd", cases: [{ name: "W1", roofs: [{ framing, psf: 24, source: "SAMPLE" }] }] });
    } }));
  };
  it("is not complete while the framing round the opening isn't stated", async () => {
    const m = await build(false), r = roofUpliftOf(m.elements, roofUpliftSets(m.elements)[0]!)!;
    expect(r.complete).toBe(false);
    expect(r.findings.map((f) => f.code)).toContain("roof-not-framed");
  }, 90_000);
  it("takes the tails to the headers, the headers to the trimmers and the trimmers to their own supports", async () => {
    const m = await build(true);
    const r = roofUpliftOf(m.elements, roofUpliftSets(m.elements)[0]!)!, w1 = r.solved[0]!.result;
    const headers = w1.spans.filter((x) => x.role === "header");
    expect(headers).toHaveLength(2);
    for (const h of headers) {
      const tails = h.pointLoads.reduce((t, p) => t + p.load.snow, 0);
      expect(tails).toBeGreaterThan(0);
      expect(h.reactionA.snow + h.reactionB.snow).toBeCloseTo(tails + h.applied.snow, 3);
      const to = w1.edges.filter((e) => e.from === h.id);
      expect(to.map((e) => w1.spans.find((x) => x.id === e.to)?.role)).toEqual(["trimmer", "trimmer"]);
      expect(to.reduce((n, e) => n + e.load.snow, 0)).toBeCloseTo(h.reactionA.snow + h.reactionB.snow, 3);
    }
    const ends = r.joints.filter((j) => j.kind === "member_end" && /hole1-header/.test(j.id));
    expect(ends.map((e) => e.worst.net > 0)).toEqual([true, true, true, true]);
    // 24 x 26 ft of roof less the 48 x 40 in. hole, at 24 psf, all of it down to the footings.
    expect(lb(w1.equilibrium.applied.snow)).toBeCloseTo((24 * 26 - (48 * 40) / 144) * 24, -1);
    expect(r.balance[0]!.rows.find((x) => x.what === "nothing")!.wind).toBeCloseTo(0, 3);
    expect(upliftChecksOf(m.elements, roofUpliftSets(m.elements)[0]!)!.open.join(" ")).toMatch(/bent up, with no member check/);
  }, 90_000);
});

describe("two footings", () => {
  // F1 runs along the south wall and F3 up the west one; they cross at the corner. Bars through the corner make them one.
  const id = (label: string) => checks(house).footings.find((f) => f.label === label)!.id;
  const join = (over: object = {}) => withInput({ footingJoints: [{ a: id("F1"), b: id("F3"), momentLbFt: 60_000, shearLb: 20_000, basis: "asd", source: "SAMPLE bars", ...over }] as never });
  it("are one body only where the joint is stated, with every load on either", () => {
    const f = checks(join()).footings, one = f.find((x) => x.label.includes(" + "))!, item = (what: string) => one.items.find((i) => i.what === what)!;
    expect(f.filter((x) => x.id === id("F1") || x.id === id("F3") || x === one)).toHaveLength(1);
    expect(item("joint")).toMatchObject({ status: "ok" });
    // F1 is 312 x 24 in. and F3 24 x 264 in.; they share 2.75 x 24 in. at the corner, counted once: a foot of soil at 100 pcf adds 0.6 of 95.54 ft² of it.
    const buried = checks(withInput({ footings: { ...stated().footings!, soilDepthFt: 1 } }, join())).footings.find((x) => x.label.includes(" + "))!.items.find((i) => i.what === "held_down")!;
    expect(buried.capacity! - item("held_down").capacity!).toBeCloseTo(0.6 * 100 * (26 * 2 + 2 * 22 - (2.75 * 24) / 144), 0);
    expect(checks(join()).open.join(" ")).toMatch(/joined: not worked out here/);
  });
  it("part again where the joint can't take it, is at the other level, or closes a ring", () => {
    const jointWith = (over: object) => checks(join(over)).footings.find((x) => x.label.includes(" + "))!.items.find((i) => i.what === "joint")!;
    expect([jointWith({ momentLbFt: 50 }).status, jointWith({ shearLb: 5 }).status]).toEqual(["over", "over"]);
    expect(jointWith({ momentLbFt: 50 }).label).toMatch(/bent/);
    expect(checks(join({ basis: "strength" })).footings.find((x) => x.label.includes(" + "))!.items.find((i) => i.what === "joint")!.why).toMatch(/stated as strength/);
    expect(codes(join({ b: "nothing" }))).toContain("joint-lost");
    const at = (a: string, b: string) => ({ a: id(a), b: id(b), momentLbFt: 60_000, shearLb: 20_000, basis: "asd", source: "SAMPLE" }), ring = withInput({ footingJoints: [at("F1", "F3"), at("F3", "F2"), at("F2", "F4"), at("F4", "F1")] as never });
    expect(checks(ring).footings.find((x) => x.label.includes(" + "))!.items[0]!.why).toMatch(/ring/);
  });
});

describe("a footing of another shape, and a pedestal", () => {
  const pad = (m: ModelState) => checks(m).footings.find((f) => f.label === "P1")!, held = (m: ModelState) => pad(m).items.find((i) => i.what === "held_down")!;
  const change = (m: ModelState, id: string, over: (e: BimElement) => object): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id]!, ...over(m.elements[id]!) } as BimElement } });
  it("weighs a footing by its own outline", () => {
    // 30 x 30 in. with a 15 x 15 in. corner cut off: three quarters of it.
    const h = 15 * 25.4, cut = change(house, pad(house).id, (e) => ({ values: { ...(e as { values?: object }).values, "struct.footing_outline": JSON.stringify([[-h, -h], [h, -h], [h, 0], [0, 0], [0, h], [-h, h]]) } }));
    expect(held(cut).capacity! / held(house).capacity!).toBeCloseTo(0.75, 4);
  });
  it("puts what stands on a pedestal on the footing under it, with the pedestal's weight in place of the soil's", () => {
    // P1 goes 2 ft down with a 12 x 12 in. pedestal on it and 2 ft of soil at 100 pcf: 0.6 x (6.25 x 145 + 6.25 x 200 + 1 x 2 x (145 - 100)) = 1,348 lb.
    const low = change(house, pad(house).id, (e) => { const p = (e as unknown as { placement: { offsetMm?: number } }).placement; return { placement: { ...p, offsetMm: (p.offsetMm ?? 0) - 24 * 25.4 } }; }), p1 = low.elements[pad(house).id] as unknown as { placement: object; levelId?: string };
    const soil = (m: ModelState) => withInput({ footings: { ...stated().footings!, soilDepthFt: 2, soilPcf: 100 } }, m);
    const with_ = soil({ ...low, elements: { ...low.elements, "ped-1": { ...low.elements[pad(house).id]!, ...p1, id: "ped-1", mark: "PD1", category: "pedestal", classId: "struct.pedestal", size: { x: 304.8, y: 304.8 }, values: { "struct.pedestal_height_mm": 609.6 } } as unknown as BimElement } });
    expect(held(with_).demand).toBeCloseTo(1338, 0);
    expect(held(with_).capacity).toBeCloseTo(0.6 * (6.25 * 145 + 6.25 * 200 + 2 * 45), 0);
  });
});

describe("engineered members in the model", () => {
  const as = (over: object) => checks(withInput({ members: stated().members!.map((m) => (m.id === "rafters" ? { ...m, ...over } : m)) as never })).members.find((m) => m.id === "rafters")!;
  const section = { thicknessIn: 1.75, depthIn: 7.25 };
  const glued = { section, cv: 1, cf: undefined };
  it("are not passed upside down without the values that are for it", () => {
    expect(as({ family: "i_joist", section }).status).toBe("unresolved");
    expect(as({ family: "i_joist", section }).items.find((i) => i.why)!.why).toMatch(/maker/);
    expect(as({ family: "glulam", section, cv: 1 }).items.find((i) => i.what === "bending_up")!.why).toMatch(/top/);
    expect(as({ family: "scl", section }).items.find((i) => i.what === "bending_up")!.status).toBe("unresolved");
    expect(as({ family: "scl", section, cv: 1 }).items.find((i) => i.why)!.why).toMatch(/not a size factor/);
    // The same with what each asks for.
    const reversed = { momentLbFt: 2000, shearLb: 900, reactionLb: 700, unbracedFt: 2, webStiffeners: "fitted", eiLbIn2: 2e8, source: "SAMPLE maker" };
    expect(as({ family: "i_joist", section, reversed }).status).toBe("ok");
    expect(as({ family: "glulam", ...glued, fbNeg: 1450 }).status).toBe("ok");
    expect(as({ family: "scl", ...glued }).status).toBe("ok");
  });
});

describe("panels that carry the uplift with the shear", () => {
  const wall = (m: ModelState) => checks(m).walls.find((w) => w.id === south)!;
  const change = (over: object) => withInput(over, detailed);
  it("are compared with the wall's own uplift, foot by foot", () => {
    // Edge zone rafters lift the wall's top at 16 in.; 600 plf nominal / 2.0 x 1.08.
    const p = wall(detailed).items.find((i) => i.what === "sheathing")!, j = checks(detailed).uplift.joints.filter((x) => x.in === south && x.kind === "wall_top" && !x.jamb && x.worst.net > 0);
    expect(p.capacity).toBeCloseTo(324, 6);
    expect(p.demand).toBeCloseTo(Math.max(...j.map((x) => lb(x.worst.net))) / (16 / 12), 0);
  });
  it("leave the hold-downs the overturning alone", () => { for (const c of checks(detailed).chords.filter((x) => x.wallId === south)) expect(c.worst.uplift).toBeLessThanOrEqual(0); });
  it("are not checked with no SDPWS 2021 on record, and leave the jambs to ties", () => {
    const none = { ...detailed, elements: Object.fromEntries(Object.entries(detailed.elements).filter(([, e]) => !(e.kind === "determination" && JSON.stringify(e).includes("structural.sdpws")))) } as ModelState;
    expect(codes(none)).toContain("sheathing-record");
    expect(wall(none).items.find((i) => i.what === "sheathing")!.status).toBe("unresolved");
    expect(upliftLoadPathOf(detailed.elements, detailed.elements[set]!)!.links.some((l) => l.step === "joint" && /at jambs/.test(l.what))).toBe(true);
  });
  it("say so when a wall they name is gone, and refuse a wall named twice or two nominal values", () => {
    const s = readRoofUpliftSettings(detailed.elements[set]!).settings!, x = s.sheathing![0]!;
    expect(codes(change({ sheathing: [{ ...x, walls: ["nothing"] }] }))).toContain("wall-check-lost");
    for (const bad of [[x, x], [{ ...x, nails: { plateFt: 4, shearFt: 2, zLb: 80, cd: 1.6, source: "s" } }], [{ ...x, nominal: undefined }], [{ ...x, thicknessIn: Number.NaN }], [{ ...x, rowSpacingIn: -3 }]]) expect(roofUpliftValues({ ...s, sheathing: bad } as never)).toHaveProperty("refused");
  });
});

describe("the load path", () => {
  const path = (m: ModelState) => upliftLoadPathOf(m.elements, m.elements[set]!)!;
  it("lists every kind of link and resolves only what is checked", () => {
    const p = path(house);
    expect(p.links.map((l) => l.step)).toEqual([...p.links.map((l) => l.step)].sort((a, b) => ["load", "member", "seat", "joint", "wall", "hold_down", "footing"].indexOf(a) - ["load", "member", "seat", "joint", "wall", "hold_down", "footing"].indexOf(b)));
    expect(p.complete).toBe(false);
    expect(p.links.filter((l) => l.step === "joint" && l.status === "ok").every((l) => l.capacity! >= l.demand!)).toBe(true);
  });
  it("reads settings stored before any of this unchanged", () => {
    const old = withInput({ site: undefined, lateral: undefined, members: undefined, footings: undefined, cases: stated().cases.slice(0, 1).map(({ method: _, ...c }) => c) });
    expect(Object.keys((old.elements[set] as { values: object }).values).some((k) => k.includes("checks"))).toBe(false);
    expect(readRoofUpliftSettings(old.elements[set]!).problems).toEqual([]);
    expect(checks(old).open.join(" ")).toMatch(/no lateral system is paired/);
  });
  it("gives the same forces in a metric project", () => {
    const m = upliftChecksOf(house.elements, house.elements[set]!, "metric")!;
    expect(m.chords.map((c) => c.worst.net)).toEqual(checks(house).chords.map((c) => c.worst.net));
  });
});
