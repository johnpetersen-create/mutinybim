/**
 * @jest-environment node
 *
 * Runs through wood framing against the 2021 IRC's cutting, boring and
 * notching limits (R602.6, R602.6.1, R502.8.1, R502.8.2, P2603.2.1): the
 * limits by hand, a run's cut in a member's box, and the live checks on a
 * framed wall and floor.
 */
import { asElementId, elementTypeOf, elementTypeValue, elementValueSource, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { cutBoxesOf, cutOf, cutsTooClose, framingCutsOf, framingCutsSheetSpec, judgeCut, judgeEngineered, woodOrderOf, woodOrderSheetSpec, type CutBox, type CutMember, type MemberCut, FRAMING_KEYS } from "@permitzip/bim-pack-structural";
import { building, defineScript, routes, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const { ft, in: inch } = units;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cuts" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

const STUD: CutMember = { kind: "stud", depthIn: 5.5, thicknessIn: 1.5, lengthIn: 92, bearing: "bearing", exterior: null };
const JOIST: CutMember = { kind: "joist", depthIn: 9.25, thicknessIn: 1.5, lengthIn: 144, bearing: null, exterior: null };
const PARTITION: CutMember = { ...STUD, bearing: "non_bearing", exterior: false };
const bore = (from: number, to: number, more: Partial<MemberCut> = {}): MemberCut => ({ shape: "bore", from, to, alongFrom: 40, alongTo: 40 + to - from, round: true, ...more });
const notch = (deep: number, along: [number, number], edge: "top" | "bottom" = "top"): MemberCut => ({ shape: "notch", from: 0, to: deep, alongFrom: along[0], alongTo: along[1], round: true, edge });

describe("the limits by hand", () => {
  it.each<[string, CutMember, MemberCut, string]>([
    ["2.2 in in a 5.5 in bearing stud is 40%", STUD, bore(1.65, 3.85), "ok"],
    ["3.3 in is 60%: doubled studs", STUD, bore(1.1, 4.4), "review"],
    ["the same in an interior nonbearing wall", PARTITION, bore(1.1, 4.4), "ok"],
    ["the same in an exterior nonbearing wall: doubled studs (R602.6 item 2)", { ...PARTITION, exterior: true }, bore(1.1, 4.4), "review"],
    ["the same where nobody said if the wall is exterior", { ...PARTITION, exterior: null }, bore(1.1, 4.4), "review"],
    ["a duct 75% of the stud's depth is over, round or not", STUD, bore(0.7, 4.825, { round: false }), "over"],
    ["a duct 1/2 in from the edge is over too", STUD, bore(0.5, 2, { round: false }), "over"],
    ["a duct within both has no diameter to judge", STUD, bore(1.65, 3.85, { round: false }), "review"],
    ["over 40% by 0.005 in still needs doubled studs", STUD, bore(1.65, 3.855), "review"],
    ["over 60% by 0.005 in", PARTITION, bore(1.1, 4.405), "over"],
    ["5/8 in from the edge", STUD, bore(0.625, 2), "ok"],
    ["0.005 in under 5/8 in from the edge", STUD, bore(0.62, 2), "over"],
    ["3.4 in is over 60%", STUD, bore(1.05, 4.45), "over"],
    ["1/2 in from the edge", STUD, bore(0.5, 1.5), "over"],
    ["a 25% notch", STUD, notch(1.375, [40, 41]), "ok"],
    ["a 35% notch in a bearing stud", STUD, notch(1.925, [40, 41]), "over"],
    ["the same with bearing not stated", { ...STUD, bearing: null }, notch(1.925, [40, 41]), "review"],
    ["a 35% notch in an interior nonbearing stud", PARTITION, notch(1.925, [40, 41]), "ok"],
    ["the same in an exterior nonbearing wall", { ...PARTITION, exterior: true }, notch(1.925, [40, 41]), "over"],
    ["a 41% notch anywhere", PARTITION, notch(2.27, [40, 41]), "over"],
    ["half of a top plate", { ...STUD, kind: "top_plate" }, notch(2.75, [40, 42]), "ok"],
    ["more than half needs a tie", { ...STUD, kind: "top_plate" }, notch(3, [40, 42]), "review"],
    ["but not in an interior nonbearing wall", { ...PARTITION, kind: "top_plate" }, notch(3, [40, 42]), "not_covered"],
    ["a bottom plate has no limit", { ...STUD, kind: "bottom_plate" }, notch(3, [40, 42]), "not_covered"],
    ["3.08 in is a third of a 2x10", JOIST, bore(3, 6.08), "ok"],
    ["3.2 in is over it", JOIST, bore(3, 6.2), "over"],
    ["1.9 in from the bottom", JOIST, bore(1.9, 3.9), "over"],
    ["a 1.5 in notch in the outer third", JOIST, notch(1.5, [20, 23]), "ok"],
    ["1.6 in is over a sixth", JOIST, notch(1.6, [20, 23]), "over"],
    ["in the middle third", JOIST, notch(1.5, [60, 63]), "over"],
    ["3.2 in long is over a third of the depth", JOIST, notch(1.5, [20, 23.2]), "over"],
    ["2.3 in at the end is within a quarter", JOIST, notch(2.3, [0, 6]), "ok"],
    ["a 4x notched on its bottom", { ...JOIST, thicknessIn: 3.5 }, notch(1.5, [20, 23], "bottom"), "over"],
    ["an I-joist asks for its maker's word", { ...JOIST, kind: "engineered" }, bore(3, 5), "insufficient"],
    ["steel isn't held to the wood limits, however small the hole", { ...JOIST, kind: "steel" }, bore(4, 5), "insufficient"],
    ["a rectangular hole has no diameter", JOIST, bore(3, 6, { round: false }), "review"],
  ])("%s", (_name, member, cut, status) => { expect(judgeCut(member, cut).status).toBe(status); });
  it("says what isn't stated, and cites the roof's own clause", () => {
    expect(judgeCut({ ...STUD, bearing: "non_bearing" }, bore(1.1, 4.4)).why).toMatch(/whether this wall is exterior or interior isn't stated/);
    expect(judgeCut({ ...STUD, bearing: null }, bore(1.1, 4.4)).why).toMatch(/whether this wall is bearing and whether it is exterior or interior isn't stated/);
    expect(judgeCut({ ...STUD, exterior: null }, bore(1.1, 4.4)).why).not.toMatch(/isn't stated/);
    expect(judgeCut({ ...JOIST, roof: true }, bore(3, 6.2)).clause).toBe("R802.7.1");
    expect(judgeCut({ ...JOIST, kind: "engineered", roof: true }, bore(3, 5)).clause).toBe("R802.7.2");
    expect(cutsTooClose("joist", bore(3, 5), bore(3, 5, { alongFrom: 43.5, alongTo: 45.5 }), undefined, true)).toMatch(/R802\.7\.1/);
  });
  it("two cuts in one member", () => {
    expect(cutsTooClose("joist", bore(3, 5), bore(3, 5, { alongFrom: 43.5, alongTo: 45.5 }))).toMatch(/1.5 in from another hole/);
    expect(cutsTooClose("joist", bore(3, 5), bore(3, 5, { alongFrom: 44, alongTo: 46 }))).toBeNull();
    expect(cutsTooClose("stud", bore(2, 4), notch(1, [41, 42]))).toMatch(/same section as a notch/);
    expect(cutsTooClose("stud", bore(2, 4), notch(1, [43, 44]))).toBeNull();
  });
});

describe("a run in a member's box", () => {
  // A joist along y, 1.5 in thick along x, 9.25 in deep, its bottom at z 0.
  const box: CutBox = { key: "j", role: "joist", size: "2x10", kind: "joist", bearing: null, corner: { x: 0, y: 0, z: 0 }, l: { x: 0, y: 1, z: 0 }, d: { x: 0, y: 0, z: 1 }, t: { x: 1, y: 0, z: 0 }, length: 144 * 25.4, depth: 9.25 * 25.4, thickness: 1.5 * 25.4 };
  type Line = Parameters<typeof cutOf>[1];
  const line = (a: number[], b: number[], w: number, h = w): Line => {
    const [p, q] = [a, b].map(([x = 0, y = 0, z = 0]) => ({ x: x * 25.4, y: y * 25.4, z: z * 25.4 })) as [Line["a"], Line["b"]];
    const l = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
    return { a: p, b: q, dir: { x: (q.x - p.x) / l, y: (q.y - p.y) / l, z: (q.z - p.z) / l }, round: h === w, w: w * 25.4, h: h * 25.4 };
  };
  const cut = (l: Line) => { const c = cutOf(box, l); return c && [c.shape, ...[c.cut.from, c.cut.to, c.cut.alongFrom, c.cut.alongTo].map((v) => Math.round(v * 100) / 100)]; };
  it("square through it, and at 45 degrees, which is 1.41 times as long along it", () => {
    expect(cut(line([-20, 60, 4.625], [20, 60, 4.625], 2))).toEqual(["bore", 3.62, 5.63, 59, 61]);
    const skew = cutOf(box, line([-20, 40, 4.625], [20, 80, 4.625], 2))!.cut;
    // 1.414 in each side of the axis, which itself drifts by the thickness.
    expect(skew.alongTo - skew.alongFrom).toBeCloseTo(2 * Math.SQRT2 + 1.5 - 2 / 25.4, 1);
    expect(skew.to - skew.from).toBeCloseTo(2, 5);
  });
  it("checks clear wood between round bores and reports a skew face outside a round-only chart", () => {
    const a = cutOf(box, line([-20, 60, 3.75], [20, 60, 3.75], 4))!.cut;
    const b = cutOf(box, line([-20, 63.75, 5.75], [20, 63.75, 5.75], 4))!.cut;
    expect(cutsTooClose("joist", a, b)).toMatch(/0\.25 in from another hole/);
    const judge = (cut: MemberCut) => judgeEngineered(
      { label: "TJ", product: "i_joist", maker: "Sample", depthMm: box.depth, lengthMm: box.length, bearingMm: [50, 50] },
      cut, [], [{ members: ["TJ"], shape: "round", max_mm: 60, from_support_mm: 300, spacing_mm: 200, flange_mm: 35, source: "Sample", revision: "A" }],
      (mm) => mm.toFixed(1) + " mm",
    );
    const skew = cutOf(box, line([-20, 40, 4.625], [20, 80, 4.625], 50 / 25.4))!.cut;
    expect(judge(skew)).toMatchObject({ status: "insufficient", why: expect.stringContaining("70.7 mm") });
    expect(judge(cutOf(box, line([-20, 60, 4.625], [20, 60, 4.625], 50 / 25.4))!.cut).status).toBe("ok");
  });
  it("a notch, a severed joist, contact and a miss", () => {
    expect(cut(line([-20, 60, 0], [20, 60, 0], 2))).toEqual(["notch", 0, 1, 59, 61]);
    expect(cut(line([-20, 60, 4], [20, 60, 4], 12))?.[0]).toBe("severed");
    expect(cut(line([-20, 60, -1], [20, 60, -1], 2))).toBeNull();
    expect(cut(line([-20, 60, 4], [-0.01, 60, 4], 2))).toBeNull();
  });
  it("lengthwise: along inside it, or down its depth; beside it is not a cut", () => {
    expect(cut(line([0.75, 20, 4], [0.75, 80, 4], 1))?.[0]).toBe("lengthwise");
    expect(cut(line([0.75, 60, -20], [0.75, 60, 30], 1))?.[0]).toBe("lengthwise");
    expect(cut(line([-0.5, 20, 4], [-0.5, 80, 4], 1))).toBeNull();
    expect(cut(line([0.75, 60, 12], [0.75, 60, 30], 1))).toBeNull();
  });
});

const RULES = ["struct.framing_cut_limits", "struct.framing_cut_review"];
const found = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return e.check({ config: { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1 } }).filter((f) => RULES.includes(f.rule)); };
const irc: Command = {
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
} as Command;

describe("a framed wall, floor and roof", () => {
  const ids: Record<string, string> = {};
  let house: ModelState;
  const pipe = (ctx: ScriptContext, name: string, size: number, a: [number, number, number], b: [number, number, number]) => routes.along(ctx, {
    level: ids.l1!, domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: `s-${name}`, kind: "domestic_cold_water", name }, height: inch(a[2]), points: [{ ...at(a[0], a[1]), height: inch(a[2]) }, { ...at(b[0], b[1]), height: inch(b[2]) }],
  }).segment(1);
  beforeAll(async () => {
    house = apply(await run({ modelId: "cuts", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
      ids.l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
      ids.l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
      const wall = (y: number) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) });
      const [south, north] = [wall(0), wall(12)];
      const deck = building.floor(ctx, { level: ids.l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
      ids.wall = structural.frameWall(ctx, { wall: south, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing" });
      ids.floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north] });
    }), [irc]);
  }, 60_000);

  it("places every member's box where the framing is: 2x6 studs 5.5 in deep across the wall, 2x10 joists 9.25 in deep upright", () => {
    const studs = cutBoxesOf(house.elements, house.elements[ids.wall!]!).boxes.filter((b) => b.kind === "stud");
    expect(studs.length).toBeGreaterThan(10);
    for (const s of studs) expect([Math.round(s.depth * 10) / 10, Math.round(s.thickness * 10) / 10, Math.abs(Math.round(s.d.y))]).toEqual([139.7, expect.closeTo(38.1, 0), 1]);
    const joists = cutBoxesOf(house.elements, house.elements[ids.floor!]!).boxes.filter((b) => b.role === "joist");
    for (const j of joists) expect([Math.round(j.depth * 10) / 10, j.corner.z / 25.4]).toEqual([expect.closeTo(235, 0), 98]);
  });
  it("a pipe within the limits is read, not reported; past them it is an error with what to do", async () => {
    // Studs at 16 in from 2 ft to 9 ft: 2'-8", 4', 5'-4", 6'-8" and 8'.
    const good = await run(house, (ctx) => { ids.a = pipe(ctx, "A", 1, [2, 0, 40], [9, 0, 40]); });
    const read = framingCutsOf(good.elements, good.elements[ids.wall!]!)!;
    expect(read.groups).toMatchObject([{ runId: ids.a, status: "ok", options: [] }]);
    expect(read.groups[0]!.cuts).toHaveLength(5);
    // Copper type L, nominal 1 in: 1.125 in outside, so 2.19 in to each edge.
    expect([read.groups[0]!.cuts[0]!.cutMm / 25.4, read.groups[0]!.cuts[0]!.edgeMm / 25.4].map((v) => Math.round(v * 1000) / 1000)).toEqual([1.125, expect.closeTo(2.188, 2)]);
    expect(found(good)).toEqual([]);

    const bad = await run(house, (ctx) => { ids.b = pipe(ctx, "B", 4, [2, 0, 40], [9, 0, 40]); });
    const [f, ...rest] = found(bad);
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ rule: RULES[0], severity: "error", elementIds: [ids.wall, ids.b].sort() });
    expect(f?.message).toMatch(/and 4 more: hole 4.13 in, 75% of the stud's depth: over 60% \(IRC R602.6\)/);
    expect(framingCutsOf(bad.elements, bad.elements[ids.wall!]!)!.groups[0]!.options.map((o) => o.owner)).toEqual(["trade", "structural", "trade"]);
  });
  it("near an edge it asks for shield plates, and through the joists' bottom it is over", async () => {
    const near = await run(house, (ctx) => { pipe(ctx, "C", 0.5, [2, 0.12, 40], [9, 0.12, 40]); });
    expect(found(near).map((f) => `${f.rule}: ${f.message}`)).toEqual([expect.stringMatching(/^struct.framing_cut_review: .*P2603.2.1.*shield plate/)]);
    const low = await run(house, (ctx) => { pipe(ctx, "D", 2, [2, 6, 100.2], [9, 6, 100.2]); });
    expect(found(low)[0]?.message).toMatch(/from the bottom: 2 in is the least \(IRC R502.8.1\)/);
    expect(found(low)[0]?.fix).toMatchObject({ hint: expect.stringMatching(/^keep its center/) });
  });
  it("a wall's own answer on being exterior decides a 48% hole in a nonbearing wall", async () => {
    const bored = await run(house, (ctx) => { ids.h = pipe(ctx, "H", 2.5, [2, 0, 40], [9, 0, 40]); });
    const set = bored.elements[ids.wall!] as Extract<ModelState["elements"][string], { kind: "component" }>;
    const wallId = cutBoxesOf(bored.elements, set).wallId!;
    const read = (external: boolean | undefined, inherited?: boolean, deleted = false) => {
      const wall = bored.elements[wallId]!;
      if (wall.kind !== "wall") throw new Error("Expected framed wall");
      const wallType = {
        id: asElementId("type-ext"), kind: "element_type" as const, version: 1, authoredRev: {}, name: "Exterior test",
        values: { "architecture.is_external": inherited ?? false }, ...(deleted ? { deleted: true } : {}),
      };
      const framed = { ...wall, ...(inherited !== undefined ? { typeId: wallType.id } : {}),
        values: { ...wall.values, ...(external === undefined ? {} : { "architecture.is_external": external }) } };
      const elements = { ...bored.elements, [set.id]: { ...set, values: { ...set.values, [FRAMING_KEYS.bearing]: "non_bearing" } },
        [wallType.id]: wallType, [wallId]: framed };
      if (deleted) {
        expect(elementTypeOf(elements, framed)).toBeNull();
        expect(elementTypeValue(elements, framed, "architecture.is_external")).toBe(external);
        expect(elementValueSource(elements, framed, "architecture.is_external").typeValue).toBeUndefined();
      }
      return framingCutsOf(elements, elements[set.id]!)!.groups[0]!.status;
    };
    // Copper type L, nominal 2-1/2 in: 2.625 in outside, 48% of a 2x6.
    expect([read(undefined, false, true), read(false, true, true)]).toEqual(["review", "ok"]);
    expect([read(undefined, false), read(undefined, true), read(true, false), read(false, true)]).toEqual(["ok", "review", "review", "ok"]);
    expect([read(true), read(false), read(undefined)]).toEqual(["review", "ok", "review"]);
  });
  it("a riser through the plates touches no stud, and one inside a stud is a clash", async () => {
    const riser = await run(house, (ctx) => { ids.r = pipe(ctx, "R", 2, [3.4, 0, 10], [3.4, 0, 97.9]); });
    const cuts = framingCutsOf(riser.elements, riser.elements[ids.wall!]!)!.groups.flatMap((g) => g.cuts);
    expect(new Set(cuts.map((c) => c.role))).toEqual(new Set(["top_plate"]));
    const inside = await run(house, (ctx) => { pipe(ctx, "S", 1, [4, 0, 10], [4, 0, 80]); });
    expect(found(inside)[0]?.message).toMatch(/it runs along inside the member/);
  });
  it("without a confirmed IRC 2021 it judges no limit, but still reports a joist cut right through", async () => {
    const bare = { ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([k]) => k !== "det-irc")) } as ModelState;
    const over = await run(bare, (ctx) => { pipe(ctx, "B", 4, [2, 0, 40], [9, 0, 40]); });
    expect(framingCutsOf(over.elements, over.elements[ids.wall!]!)!.groups[0]).toMatchObject({ status: "not_checked" });
    // Said once, as missing information, and never as a pass or a failure.
    expect(found(over)).toMatchObject([{ rule: RULES[1], severity: "warning", message: expect.stringMatching(/Insufficient information: not judged/) }]);
    const through = await run(bare, (ctx) => { routes.along(ctx, { level: ids.l1!, domain: "duct", size: routes.round(inch(14)), system: { id: "sa", kind: "supply_air", name: "SA" }, height: inch(102.6), points: [{ ...at(2, 6), height: inch(102.6) }, { ...at(9, 6), height: inch(102.6) }] }); });
    expect(found(through)[0]).toMatchObject({ severity: "error", message: expect.stringMatching(/cuts the member right through/) });
  });
  it("reads a sloped rafter square to its slope: a 2x8 at 6 in 12 is 7.25 in deep", async () => {
    const m = await run(house, (ctx) => {
      for (const y of [0, 12]) ids[`u${y}`] = building.wall(ctx, { level: ids.l2!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: ft(8) });
      const shell = building.roof(ctx, { level: ids.l2!, points: [at(0, -1), at(16, -1), at(16, 13), at(0, 13)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: ft(8.2) });
      ids.roof = structural.frameRoof(ctx, { roof: shell, rafterSize: "2x8", spacing: inch(24), supports: [ids.u0!, ids.u12!], ridge: { kind: "board", size: "2x10" } });
    });
    const rafter = cutBoxesOf(m.elements, m.elements[ids.roof!]!).boxes.find((b) => b.role === "rafter")!;
    expect([rafter.depth, rafter.thickness].map((v) => Math.round(v))).toEqual([184, 38]);
    expect(rafter.l.z).toBeCloseTo(0.4472, 3);
    // Halfway along the rafter, at the middle of its depth.
    const mid = (k: "x" | "y" | "z") => rafter.corner[k] + rafter.l[k] * rafter.length / 2 + rafter.d[k] * rafter.depth / 2 + rafter.t[k] * rafter.thickness / 2;
    const p = { x: mid("x"), y: mid("y"), z: mid("z") };
    const hit = cutOf(rafter, { a: { ...p, x: p.x - 500 }, b: { ...p, x: p.x + 500 }, dir: { x: 1, y: 0, z: 0 }, round: true, w: 50.8, h: 50.8 })!;
    expect([hit.shape, hit.cut.to - hit.cut.from, (hit.cut.from + hit.cut.to) / 2]).toEqual(["bore", expect.closeTo(2, 5), expect.closeTo(3.625, 1)]);
  });

  it("prints each run with its result, and what each side can do about one that is over", async () => {
    const bad = await run(house, (ctx) => { pipe(ctx, "B", 4, [2, 0, 40], [9, 0, 40]); });
    const sheet = framingCutsSheetSpec(bad, { subjectId: ids.wall! } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.title).toBe("Services through wood framing: 1 read, 1 prohibited or a clash");
    expect(sheet.sections?.[0]?.rows[0]?.slice(0, 2)).toEqual(["B", "Prohibited cut"]);
    expect(new Set(sheet.sections?.[1]?.rows.map((r) => r[1]))).toEqual(new Set(["Trade", "Structural"]));
    expect(framingCutsSheetSpec(bad, { subjectId: ids.l1! } as never)).toMatchObject({ refused: expect.any(String) });
  });

  it("lumber: two joists to a 24 ft board and one to a 12 ft, every piece counted once", () => {
    const joists = (stockFeet: number[]) => woodOrderOf(house.elements, [ids.floor!], { stockFeet });
    const lengths = joists([24]).pieces.map((p) => p.lengthMm / 25.4);
    const [long, short] = [lengths.filter((v) => v > 144), lengths.filter((v) => v <= 144)];
    // The 16 ft rims take a board each; the joists, under 12 ft, go two to a 24 ft board with an 1/8 in cut between.
    expect([long.length, short.every((v) => v > 96 && v * 2 + 0.125 <= 288)]).toEqual([2, true]);
    expect(joists([24]).stock.reduce((n, r) => n + r.count, 0)).toBe(2 + Math.ceil(short.length / 2));
    expect(joists([12, 16]).stock.map((r) => [r.stockFt, r.count])).toEqual([[16, 2], [12, short.length]]);
    // 2x10: 1.667 board feet to the foot.
    expect(joists([12, 16]).boardFeet).toBeCloseTo(((2 * 16 + 12 * short.length) * 20) / 12, 6);
    expect(joists([12]).tooLong).toMatchObject([{ size: "2x10", count: 2 }]);
    const all = woodOrderOf(house.elements, [ids.wall!, ids.floor!]);
    expect(all.cuts.reduce((n, r) => n + r.count, 0)).toBe(all.pieces.length);
    expect(woodOrderOf(house.elements, [ids.l1!, "gone"]).notes).toHaveLength(2);
    expect(woodOrderSheetSpec(house, { subjectId: ids.floor! } as never)).toMatchObject({ template: "struct.wood_cut_list" });
  });
  it("steel joists are not judged by the wood limits, nor listed as wood", async () => {
    const steel = await run(house, (ctx) => {
      const deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, 20), at(16, 20), at(16, 32), at(0, 32)] });
      const wall = (y: number) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) });
      ids.steel = structural.frameFloor(ctx, { floor: deck, joistSize: "1000S162-54", spacing: inch(16), direction: 90, supports: [wall(20), wall(32)] });
      ids.p = pipe(ctx, "P", 1, [2, 26, 103], [9, 26, 103]);
    });
    const cuts = framingCutsOf(steel.elements, steel.elements[ids.steel!]!)!.groups.flatMap((g) => g.cuts);
    expect(cuts.length).toBeGreaterThan(3);
    for (const c of cuts) expect(c).toMatchObject({ size: "1000S162-54", status: "insufficient", clause: "", why: expect.stringMatching(/cold-formed steel/), missing: expect.stringMatching(/1000S162-54/) });
    const order = woodOrderOf(steel.elements, [ids.steel!]);
    expect([order.pieces, order.engineered, order.boardFeet]).toEqual([[], [], 0]);
    expect(order.notes).toContainEqual(expect.stringMatching(/cold-formed steel pieces \(1000S162-54\) are not in this wood list/));
  });
});
