/**
 * @jest-environment node
 *
 * Vertical statics of the lateral system, worked by hand and by a separate free body.
 *
 * The house is the residential-gravity-transfer example (24 ft square, two stories, stacked walls, a floor and a roof
 * whose dead loads come down the same walls) with a lateral system linked to its transfer. Every roof load on an
 * upper wall reaches the wall below it as well, so counting each dead load once is the point. The free body below
 * takes both storeys of the north wall as one piece, from where the framing lands on them, and never reads a
 * segment's dead load or a chord handed down.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetBaseScene, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, levelOf, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type LateralSystemSpec, type ScriptContext } from "@permitzip/bim-script";
import house from "../../bim-script/examples/residential-gravity-transfer";
import { gravityTransferOf, gravityTransferSets, LATERAL_SHEET_ID, STRUCTURAL_LOADING_STANDARD_KEY, lateralSystemOf, lateralSystems, segmentOverturning, type LateralSystemRead } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const LB = 4.4482216152605;
const FT = 304.8;
const lb = (n: number) => n / LB;
const { mm } = units;
const SAMPLE = "SAMPLE stated by the test";
const empty = (): ModelState => ({ modelId: "lateral-equilibrium", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:lateral-eq" }));
  if (output.kind !== "edits") throw new Error(`script refused: ${JSON.stringify(output).slice(0, 600)}`);
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches as readonly Command[]) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const readOf = (m: ModelState): LateralSystemRead => lateralSystemOf(m.elements, lateralSystems(m.elements)[0]!, "imperial")!;

describe("a segment's chords as a free body", () => {
  // 8 ft high, 10 ft long, chords 6 in. in: arm 9 ft. In lb and ft.
  const seg = (V: number, dead: readonly (readonly [P: number, x: number])[], f: number, e = 0.5) => {
    const r = segmentOverturning({ shear: V * LB, heightMm: 8 * FT, lengthMm: 10 * FT, offsetMm: e * FT, dead: { force: dead.reduce((t, [p]) => t + p, 0) * LB, moment: dead.reduce((t, [p, x]) => t + p * x, 0) * LB * FT }, deadFactor: f });
    if (!r.ok) throw new Error(r.why);
    // The start lifts, then the end.
    const ways = [[r.deadAt[0] - r.couple, r.deadAt[1] + r.couple], [r.deadAt[0] + r.couple, r.deadAt[1] - r.couple]].map((w) => w.map(lb));
    return { r, ways };
  };

  it("overturning above the stabilizing moment: 9000 lb-ft against 0.6·1000 lb at mid-length", () => {
    const { r, ways } = seg(1125, [[1000, 5]], 0.6);
    // M/d = 9000/9 = 1000; each chord has 300 of dead load.
    expect(ways[0]![0]).toBeCloseTo(-700, 6);
    expect(ways[0]![1]).toBeCloseTo(1300, 6);
    expect(ways[1]![0]).toBeCloseTo(1300, 6);
    expect(ways[1]![1]).toBeCloseTo(-700, 6);
    expect(lb(r.tension)).toBeCloseTo(700, 6);
    expect(lb(r.compression)).toBeCloseTo(1300, 6);
    expect(r.resisting / LB / FT).toBeCloseTo(300 * 9, 6);
  });

  it("overturning below the stabilizing moment: no uplift, and the surplus stays on the lifting chord", () => {
    const { r, ways } = seg(1125, [[5000, 5]], 0.6);
    expect(ways[0]![0]).toBeCloseTo(500, 6);
    expect(ways[0]![1]).toBeCloseTo(2500, 6);
    expect(r.tension).toBe(0);
    // Down in all: 3000 = 0.6·5000. A lifting chord clamped to zero would lose 500 of it.
    expect(ways[0]![0]! + ways[0]![1]!).toBeCloseTo(3000, 6);
  });

  it("no dead load factor leaves the lateral couple alone", () => {
    const { r, ways } = seg(1125, [[5000, 5]], 0);
    expect(ways[0]).toEqual([expect.closeTo(-1000, 6), expect.closeTo(1000, 6)]);
    expect(lb(r.tension)).toBeCloseTo(1000, 6);
  });

  it("a load off the middle holds one end down more than the other", () => {
    // 900 lb at 2 ft: 1.5 ft from the start chord of 9: 750 there, 150 at the far chord.
    const { r, ways } = seg(1125, [[900, 2]], 1);
    expect(ways[0]![0]).toBeCloseTo(750 - 1000, 6);
    expect(ways[1]![1]).toBeCloseTo(150 - 1000, 6);
    expect(lb(r.tension)).toBeCloseTo(850, 6);
    expect(lb(r.compression)).toBeCloseTo(1750, 6);
    // Moments about the start chord, both ways: dead 900·1.5, overturning 9000 one way and the other.
    expect(ways[0]![1]! * 9).toBeCloseTo(900 * 1.5 + 9000, 6);
    expect(ways[1]![1]! * 9).toBeCloseTo(900 * 1.5 - 9000, 6);
  });
});

describe("two stories with a linked gravity transfer: each dead load once", () => {
  const FACTOR = 0.6;
  const OFFSET_IN = 3;
  const WALL_PSF = 10;
  let built: ModelState;
  const w: Record<string, BimElement & { kind: "wall" }> = {};
  const spec = (gt: string | null, o: { factor?: number; upperAspect?: number; wx?: number } = {}): LateralSystemSpec => {
    const forces = (x: number, y: number) => ({ x: { wind: { lb: x, source: SAMPLE } }, y: { wind: { lb: y, source: SAMPLE } } });
    const line = (id: string, direction: "x" | "y", supports: string, wall: string, type = "SW") => ({ id, direction, supports, walls: [{ wall, type }] });
    const roof = Object.values(built.elements).find((e) => (e.kind as string) === "architecture.roof")!.id;
    const floor = Object.values(built.elements).find((e) => e.kind === "slab")!.id;
    const type = { wallDead: { psf: WALL_PSF, source: SAMPLE } };
    return {
      basis: { basis: "asd", source: SAMPLE },
      diaphragms: [{ id: roof, distribution: "flexible", forces: forces(o.wx ?? 24_000, 9_000) }, { id: floor, distribution: "flexible", forces: forces(2_600, 3_200) }],
      lines: [
        line("RA", "x", roof, w.s2!.id, "UP"), line("RB", "x", roof, w.n2!.id), line("R1", "y", roof, w.w2!.id), line("R2", "y", roof, w.e2!.id),
        line("FA", "x", floor, w.s1!.id), line("FB", "x", floor, w.n1!.id), line("F1", "y", floor, w.w1!.id), line("F2", "y", floor, w.e1!.id),
      ],
      wallTypes: { SW: type, UP: { ...type, ...(o.upperAspect ? { maxAspect: { ratio: o.upperAspect, source: SAMPLE } } : {}) } },
      options: { deadFactor: { factor: o.factor ?? FACTOR, source: SAMPLE }, holdDownOffsetIn: { in: OFFSET_IN, source: SAMPLE }, ...(gt ? { gravityTransfer: gt } : {}) },
    };
  };
  const system = async (gt: boolean, o: Parameters<typeof spec>[1] = {}) => readOf(await run(built, (ctx) => { structural.lateralSystem(ctx, spec(gt ? gravityTransferSets(built.elements)[0]!.id : null, o)); }));
  const transfer = () => gravityTransferOf(built.elements, gravityTransferSets(built.elements)[0]!, "imperial")!.result;

  beforeAll(async () => {
    built = await runOn(empty(), house);
    for (const el of Object.values(built.elements)) {
      if (el.kind !== "wall") continue;
      w[el.id] = el;
    }
    const walls = Object.values(w);
    const pick = (lv: string, x: boolean, first: boolean) => walls
      .filter((el) => levelOf(built.elements, el)?.name === lv && (Math.abs(el.end.x - el.start.x) > Math.abs(el.end.y - el.start.y)) === x)
      .sort((a, b) => (x ? a.start.y - b.start.y : a.start.x - b.start.x))[first ? 0 : 1]!;
    for (const [k, n] of [["1", "GT Level 1"], ["2", "GT Level 2"]] as const) {
      w[`s${k}`] = pick(n, true, true); w[`n${k}`] = pick(n, true, false); w[`w${k}`] = pick(n, false, true); w[`e${k}`] = pick(n, false, false);
    }
  }, 90_000);

  /** Dead load the framing puts on a wall, lb and ft from its start: from the transfer's edges off members and posts, never off a wall. */
  const framingOn = (wall: BimElement & { kind: "wall" }) => {
    const ids = new Set(transfer().walls.map((x) => x.id));
    return transfer().edges.filter((e) => e.to === wall.id && !ids.has(e.from)).map((e) => [lb(e.load.dead), Math.hypot(e.at.x - wall.start.x, e.at.y - wall.start.y) / FT] as const);
  };

  it("the north wall's two storeys as one free body: the base chords, both ways", async () => {
    const r = await system(true);
    const n1 = w.n1!; const n2 = w.n2!;
    const b = 24; const e = OFFSET_IN / 12; const d = b - 2 * e;
    const [h1, h2] = [n1.height / FT, n2.height / FT];
    // The roof's 24,000 lb: half to each of two lines. The floor's 2,600 lb is spread over its 24 ft square less the
    // 4 ft x 7 ft stair opening centred 6.5 ft from its south edge, so its centre is nearer the north line, by the
    // lever rule between lines 2.75 in. in from each edge: 1331 lb.
    const centre = (24 * 24 * 12 - 4 * 7 * 6.5) / (24 * 24 - 4 * 7);
    const floorNorth = (2_600 * (centre - 2.75 / 12)) / (24 - 5.5 / 12);
    const M = 12_000 * h2 + (12_000 + floorNorth) * h1;
    const loads = [...framingOn(n1), ...framingOn(n2), [WALL_PSF * (h1 + h2) * b, b / 2] as const];
    const D = FACTOR * loads.reduce((t, [p]) => t + p, 0);
    const about = FACTOR * loads.reduce((t, [p, x]) => t + p * (x - e), 0);
    expect(framingOn(n2).length).toBeGreaterThan(10);
    // Moments about the start chord give the end's, down positive; the forces add up to D.
    const end = [(about + M) / d, (about - M) / d] as const;
    const got = (which: string) => r.chords.find((c) => c.caseId === "x-wind" && c.from === `FB-${n1.id}-1:${which}`)!.vertical;
    const atEnd = got("end"); const atStart = got("start");
    const west = n1.start.x < n1.end.x;
    expect(lb(west ? atEnd.asStated : atEnd.reversed)).toBeCloseTo(end[0], 2);
    expect(lb(west ? atEnd.reversed : atEnd.asStated)).toBeCloseTo(end[1], 2);
    expect(lb(west ? atStart.asStated : atStart.reversed)).toBeCloseTo(D - end[0], 2);
    expect(lb(west ? atStart.reversed : atStart.asStated)).toBeCloseTo(D - end[1], 2);
    // Uplift at the base, and more than when the roof's dead load is counted in both storeys: the unsafe direction.
    const T = lb(r.demands.find((x) => x.segmentId === `FB-${n1.id}-1` && x.caseId === "x-wind")!.tension);
    expect(T).toBeCloseTo(-Math.min(...end, D - end[0], D - end[1]), 2);
    const roofDead = framingOn(n2).reduce((t, [p]) => t + p, 0);
    expect(roofDead).toBeGreaterThan(1_000);
    expect((M / d) - D / 2 - (FACTOR * roofDead) / 2).toBeLessThan(T - 200);
  });

  it("a floor with a neck says where its shear is greatest", async () => {
    // The stair's floor keeps 8 ft of its depth from 20 to 22 ft up the plan, near the north line: less than the 24 ft its lines have.
    const floor = Object.values(built.elements).find((e) => e.kind === "slab")!;
    const corner = (k: "x" | "y") => Math.min(...(floor as BimElement & { kind: "slab" }).outline.map((p) => p[k]));
    const at = (x: number, y: number) => ({ x: corner("x") + x * FT, y: corner("y") + y * FT });
    const necked: ModelState = { ...built, elements: { ...built.elements, [floor.id]: { ...floor, outline: [at(0, 0), at(24, 0), at(24, 20), at(8, 20), at(8, 22), at(24, 22), at(24, 24), at(0, 24)] } as BimElement } };
    // The floor's own 26,000 lb, and next to nothing from the roof: a load handed down right at a line crosses no neck.
    const sole = spec(null, { wx: 100 });
    const loaded: LateralSystemSpec = { ...sole, diaphragms: sole.diaphragms.map((d) => (d.id === floor.id ? { ...d, forces: { x: { wind: { lb: 26_000, source: SAMPLE } } } } : d)) };
    const said = (m: ModelState) => run(m, (ctx) => { structural.lateralSystem(ctx, loaded); }).then((x) => readOf(x).findings.filter((f) => f.code === "diaphragm-section" && f.ids.includes(floor.id)).map((f) => f.message));
    expect(await said(necked)).toEqual([expect.stringMatching(/where it is 8'-0" deep: [\d.,]+ plf/)]);
    expect(await said(built)).toEqual([]);
  });

  it("every dead load that comes down the walls is in the footings' reactions exactly once, both ways", async () => {
    const r = await system(true);
    // Every piece counts (no aspect limit), so every load a wall carries is taken: what the transfer's walls hand to
    // the footings, and the walls' own weight over the full-height pieces.
    const t = transfer();
    const ids = new Set(t.walls.map((x) => x.id));
    const down = t.edges.filter((x) => x.toKind === "foundation" && ids.has(x.from)).reduce((s, x) => s + x.load.dead, 0);
    const own = r.segments.reduce((s, x) => s + WALL_PSF * LB * (x.lengthMm / FT) * (x.heightMm / FT), 0);
    for (const e of r.equilibrium) {
      expect(lb(e.vertical.dead)).toBeCloseTo(FACTOR * lb(down + own), 1);
      for (const way of ["asStated", "reversed"] as const) {
        expect(lb(e.vertical.residual[way])).toBeCloseTo(0, 3);
        expect(lb(e.vertical.unresolved[way])).toBeCloseTo(0, 3);
        expect(lb(r.foundations.filter((f) => f.caseId === e.caseId).reduce((s, f) => s + f.vertical[way], 0))).toBeCloseTo(FACTOR * lb(down + own), 1);
      }
      expect(lb(r.foundations.filter((f) => f.caseId === e.caseId).reduce((s, f) => s + f.vertical.dead, 0))).toBeCloseTo(FACTOR * lb(down + own), 1);
    }
    // The lateral part of every vertical force changes sign with the case; the dead load does not.
    for (const c of r.chords) expect(c.vertical.asStated - c.vertical.dead).toBeCloseTo(-(c.vertical.reversed - c.vertical.dead), 3);
  });

  it("a load over an upper piece that is not counted is taken once, by the counted wall below", async () => {
    // The upper south wall's window leaves 12 ft and 8 ft pieces, 8 ft high: a limit of 0.9 leaves the 8 ft one out.
    const all = await system(true);
    const some = await system(true, { upperAspect: 0.9 });
    const out = some.segments.filter((s) => s.lineId === "RA" && !s.counted);
    expect(out.map((s) => Math.round(s.lengthMm / FT))).toEqual([8]);
    // Only that piece's own weight is gone: its rafters' load now holds down the wall below it.
    const own = FACTOR * WALL_PSF * (out[0]!.lengthMm / FT) * (out[0]!.heightMm / FT);
    const dead = (r: LateralSystemRead) => lb(r.equilibrium.find((e) => e.caseId === "x-wind")!.vertical.dead);
    expect(dead(all) - dead(some)).toBeCloseTo(own, 1);
    const lower = (r: LateralSystemRead) => lb(r.segments.filter((s) => s.lineId === "FA").reduce((t, s) => t + s.dead.force, 0));
    expect(lower(some)).toBeGreaterThan(lower(all) + 200);
  });

  it("no dead load factor: the footings' vertical forces add up to nothing; no link: only the walls' weight", async () => {
    const bare = await system(true, { factor: 0 });
    for (const e of bare.equilibrium) {
      expect(e.vertical.dead).toBe(0);
      expect(lb(e.vertical.atFoundations.asStated)).toBeCloseTo(0, 3);
    }
    const unlinked = await system(false);
    for (const s of unlinked.segments) {
      expect(lb(s.dead.force)).toBeCloseTo(WALL_PSF * (s.lengthMm / FT) * (s.heightMm / FT), 3);
      expect(s.dead.moment / s.dead.force).toBeCloseTo(s.lengthMm / 2, 3);
    }
  });

  it("a sheet holding only the lateral calculation redraws when the ASCE 7 record is made, though it was drawn before", async () => {
    const drawnOn = await run(built, (ctx) => { structural.lateralSystem(ctx, spec(null)); });
    const block = { template: "Lateral system schedule", subjectId: lateralSystems(drawnOn.elements)[0]!.id, calc: { template: LATERAL_SHEET_ID } };
    const add = (m: ModelState, ...cmds: unknown[]) => withUpgradePolicy(() => true, () => (cmds as Command[]).reduce((cur, c) => { const r = executeCommand(cur, c); if (!r.ok) throw new Error(r.error.message); return { ...r.model, revision: (cur.revision + 1) as Revision }; }, m));
    const sheet = add(drawnOn, { type: "create_sheet", sheetId: "S1", number: "S-1", name: "LATERAL", discipline: "structure" }, { type: "add_field_block", itemId: "calc-1", sheetId: "S1", at: { x: 40, y: 24 }, textSize: 1.6, block });
    const text = (m: ModelState) => JSON.stringify(buildSheetBaseScene(m, "S1", { projectName: "P" }).primitives);
    const before = text(sheet);
    const recorded = add(sheet, { type: "record_determination", determinationId: "det-asce", subject: { kind: "model" }, key: STRUCTURAL_LOADING_STANDARD_KEY, title: "Structural Code of Record — ASCE 7-22", value: "ASCE 7-22", inputs: [{ key: "standard", value: "ASCE 7" }, { key: "edition", value: "2022" }, { key: "source_reference", value: "SAMPLE" }], reasoning: "Test record.", decidedBy: "Test Engineer", decidedAt: "2026-12-01T12:00:00Z" });
    expect(readOf(recorded).codeOfRecord).not.toEqual(readOf(sheet).codeOfRecord);
    expect(text(recorded)).not.toBe(before);
  });

  it("a small wind: the dead load outweighs the overturning, no hold-down is drawn, and the surplus still reaches the footings", async () => {
    const r = await system(true, { wx: 100 });
    const d = r.demands.find((x) => x.segmentId === `RB-${w.n2!.id}-1` && x.caseId === "x-wind")!;
    expect(d.tension).toBe(0);
    const v = r.chords.filter((c) => c.caseId === "x-wind" && c.from.startsWith(`RB-${w.n2!.id}-1:`)).map((c) => c.vertical);
    expect(v).toHaveLength(2);
    for (const x of v) { expect(x.asStated).toBeGreaterThan(0); expect(x.reversed).toBeGreaterThan(0); }
    expect(lb(v[0]!.asStated + v[1]!.asStated)).toBeCloseTo(lb(d.dead), 3);
  });
});

describe("a segment past the edge of its diaphragm, and a base on two things", () => {
  /** A floor 6 m along x and 1 m past each of two lines 6 m apart, in metres; the south line is `south`, pieces of wall along y = 0. */
  const model = (south: readonly (readonly [number, number])[], o: { hole?: readonly [number, number]; upper?: { floor: readonly [number, number]; wall: readonly [number, number]; footing?: readonly [number, number] } } = {}) => run(empty(), (ctx) => {
    const m = (x: number, y: number) => ({ x: mm(x * 1000), y: mm(y * 1000) });
    const l1 = building.level(ctx, { name: "L1", elevation: mm(0) });
    const l2 = building.level(ctx, { name: "L2", elevation: mm(2700) });
    const l3 = building.level(ctx, { name: "L3", elevation: mm(5400) });
    const wall = (level: string, a: readonly [number, number], b: readonly [number, number]) => building.wall(ctx, { level, from: m(...a), to: m(...b), thickness: mm(140), height: mm(2600) });
    const strip = (level: string, x0: number, x1: number, y0: number, y1: number) => building.footing(ctx, { level, at: m((x0 + x1) / 2, (y0 + y1) / 2), width: mm((x1 - x0) * 1000), depth: mm((y1 - y0) * 1000), thickness: mm(250), mark: "F" });
    const slab = (level: string, x0: number, x1: number, hole?: readonly [number, number]) => building.floor(ctx, { level, thickness: mm(25), points: [m(x0, -1), m(x1, -1), m(x1, 7), m(x0, 7)], ...(hole ? { holes: [[m(hole[0], -0.6), m(hole[1], -0.6), m(hole[1], 0.6), m(hole[0], 0.6)]] } : {}) });
    const [f0, f1] = o.upper?.floor ?? [0, 6];
    const d2 = slab(l2, f0, f1, o.hole);
    const line = (id: string, direction: "x" | "y", supports: string, walls: readonly string[]) => ({ id, direction, supports, walls: walls.map((x) => ({ wall: x, type: "T" })) });
    const a = south.map(([x0, x1]) => wall(l1, [x0, 0], [x1, 0]));
    const b = wall(l1, [0, 6], [6, 6]);
    strip(l1, -1, 12, -0.4, 0.4); strip(l1, -1, 12, 5.6, 6.4);
    const wind = (n: number) => ({ x: { wind: { lb: n / LB, source: SAMPLE } } });
    const lines = [line("A", "x", d2, a), line("B", "x", d2, [b])];
    const diaphragms = [{ id: d2, distribution: "flexible" as const, forces: wind(10_000) }];
    if (o.upper) {
      const [x0, x1] = o.upper.wall;
      const d3 = slab(l3, x0, x1);
      lines.push(line("UA", "x", d3, [wall(l2, [x0, 0], [x1, 0])]), line("UB", "x", d3, [wall(l2, [x0, 6], [x1, 6])]));
      if (o.upper.footing) { strip(l2, ...o.upper.footing, -0.4, 0.4); strip(l2, ...o.upper.footing, 5.6, 6.4); }
      diaphragms.push({ id: d3, distribution: "flexible" as const, forces: wind(8_000) });
    }
    structural.lateralSystem(ctx, { basis: { basis: "asd", source: SAMPLE }, diaphragms, lines, wallTypes: { T: {} } });
  }).then(readOf);
  const line = (r: LateralSystemRead, id: string) => r.lines.find((l) => l.id === id)!;
  const shear = (r: LateralSystemRead, id: string) => r.demands.find((d) => d.segmentId === id && d.caseId === "x-wind")?.shear;

  it("wholly past the edge: not counted, said so, and the line's 5 kN goes to the segment under the floor", async () => {
    const r = await model([[0, 3], [7, 10]]);
    const [near, far] = line(r, "A").segments;
    expect([near!.counted, far!.counted]).toEqual([true, false]);
    expect(far!.why).toMatch(/none of it is under diaphragm/);
    expect(r.findings.filter((f) => f.code === "segment-off-diaphragm").map((f) => f.message).join()).toMatch(/would need a drag strut/);
    // Half of 10 kN: all of it on 3 m. Shared over both it would be 2.5 kN, half the demand.
    expect(shear(r, near!.id)).toBeCloseTo(5_000, 3);
    expect(shear(r, far!.id)).toBeUndefined();
    expect(line(r, "A").countedLengthMm).toBeCloseTo(3000, 3);
    expect(r.equilibrium[0]!.residual).toBeCloseTo(0, 6);
  });

  it("abutting the edge is still past it", async () => {
    expect(line(await model([[0, 3], [6, 9]]), "A").segments.map((s) => s.counted)).toEqual([true, false]);
  });

  it("partly past the edge: counted whole, the length past it reported, and the collector worked out", async () => {
    const r = await model([[0, 3], [4, 8]]);
    expect(line(r, "A").segments.map((s) => s.counted)).toEqual([true, true]);
    expect(r.findings.filter((f) => f.code === "segment-past-diaphragm")).toHaveLength(1);
    const [near, far] = line(r, "A").segments;
    expect(shear(r, near!.id)).toBeCloseTo((5_000 * 3) / 7, 3);
    expect(shear(r, far!.id)).toBeCloseTo((5_000 * 4) / 7, 3);
    // In evenly over 6 m, out evenly over 7 m of wall (0 to 3 and 4 to 8). At 6 m: 5000 in, 5000·5/7 out: 1428.6 N drags out along the plate.
    const c = r.lineResults.find((x) => x.lineId === "A")!.collector!;
    expect(c.force).toBeCloseTo(5_000 * (1 - 5 / 7), 1);
    expect(c.at).toBeCloseTo(6000, 0);
  });

  it("wholly under a hole: not counted", async () => {
    const r = await model([[0, 2], [3, 5]], { hole: [2.5, 5.5] });
    expect(line(r, "A").segments.map((s) => s.counted)).toEqual([true, false]);
    // All of the line's force is on the segment under the floor.
    expect(shear(r, line(r, "A").segments[0]!.id)).toBeCloseTo(Math.abs(r.lineResults.find((x) => x.lineId === "A")!.force), 3);
  });

  it("an upper wall half on the floor and half on a footing splits its base shear by length", async () => {
    // The floor stops at 6 m; the upper wall runs from 3 m to 9 m, its last 3 m on a footing at that level.
    const r = await model([[0, 6]], { upper: { floor: [0, 6], wall: [3, 9], footing: [6.1, 9.5] } });
    const ua = line(r, "UA");
    expect(ua.standsOn.kind).toBe("mixed");
    expect(ua.segments[0]!.base.map((b) => [b.on.kind, Math.round(b.share * 100)])).toEqual([["diaphragm", 50], ["foundation", 50]]);
    // 4 kN on UA: 2 kN onto the floor with its own 5 kN half, 2 kN to the footing.
    expect(r.lineResults.find((x) => x.lineId === "A")!.force).toBeCloseTo(5_000 + 4_000 * ua.segments[0]!.base[0]!.share, 1);
    expect(r.equilibrium[0]!.applied).toBeCloseTo(18_000, 3);
    expect(r.equilibrium[0]!.atFoundations).toBeCloseTo(18_000, 3);
    expect(r.equilibrium[0]!.residual).toBeCloseTo(0, 6);
  });

  it("an upper wall past the floor's edge with nothing under the rest: its sill takes all its shear back to the floor", async () => {
    const r = await model([[0, 6]], { upper: { floor: [0, 6], wall: [3, 7] } });
    expect(line(r, "UA").segments[0]!.base).toEqual([{ share: 1, on: { kind: "diaphragm", id: line(r, "A").diaphragmId } }]);
    expect(r.lineResults.find((x) => x.lineId === "A")!.force).toBeCloseTo(9_000, 1);
  });
});
