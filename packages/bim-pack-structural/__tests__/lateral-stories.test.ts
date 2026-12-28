/**
 * @jest-environment node
 *
 * SDPWS-2021 beyond wall by wall, on the two-story example house: walls with openings taken whole, story drift with
 * the diaphragm in it, open fronts (4.2.6), torsional irregularity (4.2.5), story strength (4.1.8), toe-nails (4.1.10)
 * and the sloped chords of its gable roof.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, structural, type ScriptContext } from "@permitzip/bim-script";
import house from "../../bim-script/examples/residential-lateral-system";
import { lateralSystemOf, lateralSystems, type LateralSettings } from "../src";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stories" }));
  if (out.kind !== "edits") throw new Error(JSON.stringify(out).slice(0, 500));
  return apply(model, out.batches);
}
const run = (m: ModelState, body: (ctx: ScriptContext) => void) => runOn(m, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const record = {
  type: "record_determination", determinationId: "det-sdpws", subject: { kind: "model" }, key: "code_of_record.structural.sdpws", title: "SDPWS 2021", value: "SDPWS 2021",
  inputs: [{ key: "instrument", value: "SDPWS" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test: IBC 2024 Chapter 35" }],
  reasoning: "Test record.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
} as unknown as Command;

const S = "test value";
const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: S };
const wall = { panel: "WSP", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 4, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g: { value: 0.5, source: S }, nominal: { plf: 900, source: S }, ga: { kipsPerIn: 15, source: S }, chord, anchorSlip: { in: 0.125, source: S } };
const deck = { panel: "WSP", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 24, g: { value: 0.5, source: S }, nominal: { x: { plf: 600, ga: 6, source: S }, y: { plf: 600, ga: 6, source: S } }, chord, splices: [] };
const DRIFT = { wind: { maxRatio: 0.0025, source: S }, seismic: { maxRatio: 0.02, cd: 4, ie: 1, source: S } };

let stated: ModelState;
beforeAll(async () => { stated = apply(await runOn({ modelId: "stories", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, house), [record]); }, 90_000);
const read = (m: ModelState) => lateralSystemOf(m.elements, lateralSystems(m.elements)[0]!, "imperial")!;
type Change = { type?: object; wall?: object; upper?: object; method?: Record<string, "perforated" | "ftao">; options?: object; rigid?: boolean; semi?: boolean; eccentric?: boolean; only?: string; chordCapacity?: object; lines?: (ls: LateralSettings["lines"]) => LateralSettings["lines"] };
const restate = (c: Change) => run(stated, (ctx) => {
  const s = read(stated).settings;
  const { unitShear: _u, ...rest } = s.wallTypes.SW1!;
  const sw = { ...rest, sdpws: { ...wall, ...c.wall }, ...c.type };
  const lines = s.lines.filter((l) => !c.only || l.supports === c.only).map((l) => ({ ...l, walls: l.walls.map((w) => ({ ...w, type: c.upper && l.id.startsWith("R") ? "SW2" : "SW1", ...(c.method?.[l.id] ? { method: c.method[l.id] } : {}) })) }));
  structural.lateralSystem(ctx, {
    id: read(stated).id, basis: { basis: "strength", source: S }, lines: c.lines ? c.lines(lines) : lines,
    diaphragms: s.diaphragms.filter((d) => !c.only || d.id === c.only).map(({ allowable: _a, eccentricity: _e, ...d }) => ({ ...d, distribution: c.semi ? "semi_rigid" as const : c.rigid ? "rigid" as const : "flexible" as const, ...(c.eccentric ? { eccentricity: { ratio: 0.05, source: S } } : {}), ...(c.chordCapacity ? { chordCapacity: c.chordCapacity } : {}), sdpws: deck })) as never,
    wallTypes: { SW1: sw, ...(c.upper ? { SW2: { ...sw, sdpws: { ...wall, ...c.upper } } } : {}) } as never,
    options: { ...s.options, seismicDesignCategory: { sdc: "D", source: S }, drift: DRIFT, ...c.options } as never,
  });
});
const checks = (r: ReturnType<typeof read>, what: string) => r.capacity.filter((c) => c.what === what);
const slabId = () => Object.values(stated.elements).find((e) => e.kind === "slab")!.id;

describe("walls with openings taken whole", () => {
  it("a perforated wall: vmax, uplift and drift by hand, and the building still balances", async () => {
    const r = read(await restate({ method: { RA: "perforated" }, type: { plateUplift: { plf: 400, source: S } } }));
    const s = r.segments.find((x) => x.lineId === "RA")!;
    // 27 ft x 8 ft with a 4 x 4 ft window: Co = 216 / (3 x 16 + 23 x 8) = 0.931, Σb = 23 ft.
    const co = 216 / 232;
    expect(s.whole).toMatchObject({ method: "perforated" });
    expect(s.effectiveMm / 304.8).toBeCloseTo(co * 23, 4);
    const d = r.demands.find((x) => x.segmentId === s.id && x.caseId === "x-wind")!;
    // The roof's wind is 2,400 lb on two lines not quite symmetric about it.
    const V = d.shear / 4.4482216152605;
    expect(d.unitShear / (4.4482216152605 / 304.8)).toBeCloseTo(V / (co * 23), 6);
    // Uplift V h / (Co Σb), with no dead load counted against it.
    expect(d.tension / 4.4482216152605).toBeCloseTo((V * 8) / (co * 23), 4);
    expect(checks(r, "plate_uplift").every((c) => c.status === "ok" && c.demand > 0)).toBe(true);
    const v = V / (co * 23);
    expect(r.deflections.find((x) => x.segmentId === s.id && x.kind === "wind")?.total).toBeCloseTo((8 * v * 512) / (1_400_000 * 16.5 * 23) + (v * 8) / 15000 + (8 * 0.125) / 23, 6);
    for (const e of r.equilibrium) { expect(Math.abs(e.residual)).toBeLessThan(0.1); expect(Math.abs(e.vertical.residual.asStated)).toBeLessThan(0.1); }
    expect(r.findings.some((f) => f.code === "perforated-posts")).toBe(true);
  });
  it("its plate anchorage not stated is said, not passed", async () => {
    expect(checks(read(await restate({ method: { RA: "perforated" } })), "plate_uplift").every((c) => c.status === "not_stated")).toBe(true);
  });
  it("over 2,435 plf nominal, or sharing its line, it is refused", async () => {
    const high = read(await restate({ method: { RA: "perforated" }, wall: { nominal: { plf: 2500, source: S }, edgeFramingIn: 3 } }));
    expect(checks(high, "unit_shear").filter((c) => c.subject.includes("perforated")).map((c) => c.status)).toEqual(["refused", "refused"]);
    const shared = read(await restate({ method: { RA: "perforated" }, lines: (ls) => ls.filter((l) => l.id !== "RB").map((l) => (l.id === "RA" ? { ...l, walls: [...l.walls, { ...ls.find((x) => x.id === "RB")!.walls[0]! }] } : l)) }));
    expect(shared.findings.some((f) => f.code === "sdpws-whole-shares" && f.severity === "error")).toBe(true);
  });
  it("force transfer: straps checked, and the wall's drift by APA T555 once its anchor slip says for what uplift", async () => {
    const r = read(await restate({ method: { RA: "ftao" }, type: { openingStrap: { lb: 50, source: S } } }));
    const strap = checks(r, "opening_strap").find((c) => c.kind === "wind")!;
    const V = r.demands.find((x) => x.segmentId === strap.subject && x.caseId === "x-wind")!.shear / 4.4482216152605;
    // v above and below = (V h / L) / (h - ho) over 4 ft of opening, shared 10 to 13 ft: the 13 ft side has the most.
    expect(strap.demand).toBeCloseTo((((V * 8) / 27 / 4) * 4 * 13) / 23, 3);
    expect(strap.status).toBe("over");
    expect(checks(r, "drift").filter((c) => c.subject === strap.subject).every((c) => c.status === "refused" && /atLb/.test(c.how ?? ""))).toBe(true);
    expect(checks(r, "story_drift").filter((c) => c.subject.includes("(x)")).some((c) => c.status === "refused")).toBe(true);
    const slip = read(await restate({ method: { RA: "ftao" }, type: { openingStrap: { lb: 5000, source: S } }, wall: { anchorSlip: { in: 0.125, atLb: 2000, source: S } } }));
    const drift = checks(slip, "drift").filter((c) => c.subject === strap.subject);
    expect(drift.map((c) => c.status)).toEqual(["ok", "ok"]);
    expect(drift[0]?.how).toMatch(/APA T555/);
  });
  it("a door in a force transfer wall refuses the method: the wall resists nothing until it is restated", async () => {
    const r = read(await restate({ method: { FA: "ftao" } }));
    expect(r.segments.find((s) => s.lineId === "FA")).toMatchObject({ counted: false, why: expect.stringContaining("reaches the floor") });
    expect(r.complete).toBe(false);
  });
});

describe("assemblies past the panel tables, read from the model", () => {
  it("a stair hole in the floor: the shear beside it, and the tie along its edges against what is stated", async () => {
    const floor = stated.elements[slabId()] as unknown as { placement: { outline: { x: number; y: number }[] } } & Record<string, unknown>;
    const xs = floor.placement.outline.map((p) => p.x), ys = floor.placement.outline.map((p) => p.y);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const hole = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ x: cx + a! * 1000, y: cy + b! * 1000 }));
    const cut = (m: ModelState): ModelState => ({ ...m, elements: { ...m.elements, [slabId()]: { ...floor, placement: { ...floor.placement, holes: [hole] } } as never } });
    const open = read(cut(await restate({ only: slabId() })));
    const beside = checks(open, "diaphragm_opening");
    expect(beside.length).toBeGreaterThan(0);
    expect(beside.every((c) => c.demand > 0 && c.capacity !== null)).toBe(true);
    expect(checks(open, "opening_tie").map((c) => c.status)).toEqual(checks(open, "opening_tie").map(() => "not_stated"));
    // A 2 m wide opening: its tie is the shear beside it over half that width.
    const o = open.openings[0]!;
    expect(o.tie).toBeCloseTo((o.shear * o.lengthMm) / 2, 6);
    expect(read(await restate({ only: slabId() })).openings).toEqual([]);
  });
  it("gypsum board walls alone: refused seismic in SDC E, and in D held to their own aspect ratio", async () => {
    const gypsum = { panel: "GWB", thicknessIn: 0.5, nail: { size: "5d cooler", edgeIn: 7, fieldIn: 7 }, blocked: true, nominal: { plf: 250, source: S }, gypsum: { endJointsStaggered: true, edgeDistanceIn: 0.375 } };
    const status = (r: ReturnType<typeof read>, kind: string) => checks(r, "unit_shear").filter((c) => c.kind === kind).map((c) => c.how ?? "");
    const e = read(await restate({ wall: gypsum, options: { seismicDesignCategory: { sdc: "E", source: S } } }));
    expect(checks(e, "unit_shear").filter((c) => c.kind === "seismic").every((c) => c.status === "refused")).toBe(true);
    expect(checks(e, "unit_shear").some((c) => c.kind === "wind" && c.capacity !== null)).toBe(true);
    const d = read(await restate({ wall: gypsum }));
    expect(status(d, "seismic").some((h) => /2:1 of Table 4.3.3/.test(h)) || checks(d, "unit_shear").some((c) => c.kind === "seismic" && c.capacity !== null)).toBe(true);
  });
});

describe("semi-rigid diaphragms (SDPWS 4.1.7.3)", () => {
  it("each line takes the larger of the flexible and the rigid answer, and every case still balances", async () => {
    const most = (r: ReturnType<typeof read>, id: string) => Math.max(...r.lineResults.filter((x) => x.lineId === id).map((x) => Math.abs(x.force)));
    const [flexible, rigid, both] = [read(await restate({ only: slabId() })), read(await restate({ only: slabId(), rigid: true, eccentric: true })), read(await restate({ only: slabId(), semi: true, eccentric: true }))];
    for (const l of both.lines) expect(most(both, l.id)).toBeCloseTo(Math.max(most(flexible, l.id), most(rigid, l.id)), 3);
    // Neither idealization is the larger on every line.
    expect(both.lines.some((l) => most(rigid, l.id) > most(flexible, l.id) + 1)).toBe(true);
    expect(both.cases.map((c) => c.id)).toEqual(expect.arrayContaining(["x-wind/f", "x-wind+e/r", "x-wind-e/r"]));
    for (const e of both.equilibrium) expect(Math.abs(e.residual)).toBeLessThan(0.1);
  });
});

describe("stories", () => {
  it("flexible: the walls and the diaphragm's mid-span add, and seismic is amplified", async () => {
    const r = read(await restate({ only: slabId() }));
    const d = r.storyDrifts.find((x) => x.caseId === "x-seismic")!;
    expect(d.where).toMatch(/^mid-span/);
    expect(d.diaphragm).toBeCloseTo(r.diaphragmDeflections.find((x) => x.dir === "x" && x.kind === "seismic")!.total, 9);
    expect(d.total).toBeCloseTo(d.walls + d.diaphragm, 12);
    expect(checks(r, "story_drift").find((c) => c.subject.endsWith("x-seismic"))?.demand).toBeCloseTo(4 * d.total, 9);
  });
  it("a wall line above on the floor refuses the diaphragm's equation, so the story's drift too", async () => {
    const r = read(await restate({}));
    expect(checks(r, "story_drift").find((c) => c.subject === `${slabId()} (x) x-wind`)).toMatchObject({ status: "refused", how: expect.stringContaining("shear wall line above") });
  });
  it("a story weaker than the one above is over in SDC D; the exception and the other categories are not", async () => {
    const strong = { nominal: { plf: 1700, source: S }, edgeFramingIn: 3 };
    const weak = checks(read(await restate({ upper: strong, wall: { nominal: { plf: 200, source: S } } })), "story_strength");
    expect(weak.length).toBe(2);
    expect(weak.some((c) => c.status === "over")).toBe(true);
    const spare = checks(read(await restate({ upper: strong })), "story_strength");
    expect(spare.every((c) => c.status === "ok")).toBe(true);
    expect(spare.some((c) => c.source?.endsWith("exception"))).toBe(true);
    expect(checks(read(await restate({ upper: strong, options: { seismicDesignCategory: { sdc: "C", source: S } } })), "story_strength")).toEqual([]);
  });
  it("toe-nails over 205 plf of LRFD seismic shear are over, in SDC D only", async () => {
    const t = checks(read(await restate({ type: { toeNailed: true } })), "toe_nail");
    expect(t.length).toBeGreaterThan(4);
    expect(t.every((c) => c.capacity === 205)).toBe(true);
    expect(checks(read(await restate({ type: { toeNailed: true }, options: { seismicDesignCategory: { sdc: "B", source: S } } })), "toe_nail")).toEqual([]);
  });
});

describe("open fronts and torsion", () => {
  /** The second floor alone, run `ft` past its east wall. */
  const past = async (ft: number, c: Change) => {
    const m = await restate({ only: slabId(), ...c });
    const slab = m.elements[slabId()]!;
    if (slab.kind !== "slab") throw new Error("slab");
    const x1 = Math.max(...slab.outline.map((p) => p.x));
    return read({ ...m, elements: { ...m.elements, [slab.id]: { ...slab, outline: slab.outline.map((p) => (p.x === x1 ? { ...p, x: x1 + ft * 304.8 } : p)) } } });
  };
  it("6 ft or less is the exception; more is refused where the diaphragm is flexible", async () => {
    const small = await past(5, {});
    expect(small.findings.some((f) => f.code === "open-front-exempt")).toBe(true);
    expect(checks(small, "cantilever_aspect")).toEqual([]);
    const big = await past(12, {});
    expect(checks(big, "cantilever_aspect")[0]).toMatchObject({ status: "refused", how: expect.stringContaining("semi-rigid or rigid") });
    expect(big.complete).toBe(false);
  });
  it("rigid, its aspect, length and edge drift are checked, with the overhang's own deflection", async () => {
    const r = await past(12, { rigid: true, eccentric: true });
    const aspect = checks(r, "cantilever_aspect")[0]!;
    expect(aspect.demand).toBeCloseTo((12 + 2.75 / 12) / 24, 3);
    // Its far edge moves under 1.2 times the average for seismic load, so 1.5:1.
    expect(r.storyDrifts.filter((d) => d.dir === "y" && d.kind === "seismic").every((d) => (d.torsionRatio ?? 9) < 1.2)).toBe(true);
    expect(aspect).toMatchObject({ status: "ok", capacity: 1.5 });
    expect(checks(r, "torsional_aspect").filter((c) => c.subject.endsWith("(y)"))).toEqual([]);
    expect(checks(r, "cantilever_length")[0]).toMatchObject({ status: "ok", capacity: 35 });
    const edge = r.storyDrifts.find((d) => d.dir === "y" && d.where.startsWith("the open edge"))!;
    expect(edge.diaphragm).toBeGreaterThan(0);
    expect(edge.walls).toBeGreaterThan(0);
    // At 25 ft it is torsionally irregular: 1:1 for one story, which 25.2 ft over 24 ft is past.
    const irregular = await past(25, { rigid: true, eccentric: true });
    expect(checks(irregular, "cantilever_aspect")[0]).toMatchObject({ status: "over", capacity: 1 });
    expect(checks(irregular, "torsional_aspect").find((c) => c.subject.endsWith("(y)"))).toMatchObject({ status: "ok", capacity: 1.5 });
    const far = await past(40, { rigid: true, eccentric: true });
    expect(checks(far, "cantilever_length")[0]?.status).toBe("over");
    expect(checks(far, "cantilever_aspect")[0]?.status).toBe("over");
  });
  it("without a stated eccentricity a rigid diaphragm's torsional irregularity is unknown, so it refuses", async () => {
    const r = await past(12, { rigid: true });
    expect(checks(r, "cantilever_aspect")[0]).toMatchObject({ status: "refused", how: expect.stringContaining("eccentricity") });
  });
});

it("a gable's sloped edge chords carry the plan force over the slope's cosine", async () => {
  const r = read(await restate({ chordCapacity: { lb: 100000, source: S } }));
  const roof = r.diaphragms.find((d) => d.kind === "roof")!;
  // 6 in 12 up from south to north faces: the gable ends' chords, which run in y, serve load in x.
  expect(roof.chordSlope?.x).toBeCloseTo(0.5, 3);
  expect(roof.chordSlope?.y).toBeCloseTo(0, 3);
  const wind = checks(r, "chord").find((c) => c.subject === roof.id && c.kind === "wind")!;
  const plan = (dir: string) => Math.max(...r.spans.filter((s) => s.diaphragmId === roof.id && s.dir === dir && s.caseId.includes("wind")).map((s) => s.chord)) / 4.4482216152605;
  expect(wind.demand).toBeCloseTo(Math.max(plan("x") * Math.hypot(1, 0.5), plan("y")), 6);
  expect(r.findings.some((f) => f.code === "chord-sloped")).toBe(true);
});
