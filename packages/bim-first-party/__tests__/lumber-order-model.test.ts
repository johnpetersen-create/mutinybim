/**
 * @jest-environment node
 *
 * A lumber order on the example's framed room: every member of the framing in
 * the plan or listed as left out, wood kept apart, plates joined only where
 * the engineer says, and what is reported when something is missing.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, GRAPH_DETERMINATIONS_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  isRoofFraming, LUMBER_ORDER_BLOCK_DEPENDENCY, LUMBER_ORDER_RULE_ID, lumberOrderOf, lumberOrders, lumberOrderSheet, lumberOrderValues, readLumberOrderSettings, roofFramingOf, wallFramingOf,
  type LumberOrderInput, type LumberOrderRead,
} from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/lumber-order";
import roofExample from "../../bim-script/examples/wood-roof-framing";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:lumber-order" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  return withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model));
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const empty: ModelState = { modelId: "lumber", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const IN = 25.4;

let room: ModelState;
let order = "";
beforeAll(async () => { room = await runOn(empty, example); order = lumberOrders(room.elements)[0]!.id; }, 90_000);
const read = (m: ModelState): LumberOrderRead => lumberOrderOf(m.elements, m.elements[order]!)!;
const stated = () => readLumberOrderSettings(room.elements[order]!).settings!;
const having = (patch: Partial<LumberOrderInput>): ModelState => {
  const r = lumberOrderValues({ ...stated(), ...patch });
  if ("refused" in r) throw new Error(r.refused);
  return { ...room, elements: { ...room.elements, [order]: { ...room.elements[order]!, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as BimElement } };
};
const codes = (m: ModelState) => read(m).findings.map((f) => f.code);
const rules = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === LUMBER_ORDER_RULE_ID); };

/** Every member once: whole, in parts that add up to it, or left out. */
function reconciles(m: ModelState) {
  const r = read(m);
  const want = new Map<string, number>(readLumberOrderSettings(m.elements[order]!).settings!.sets.flatMap((s) => wallFramingOf(m.elements, m.elements[s]!)!.members.map((x) => [`${s}/${x.key}`, x.lengthMm] as const)));
  const got = new Map<string, number>();
  const cut: string[] = [];
  for (const g of r.groups) {
    for (const p of g.pieces) got.set(`${p.set}/${p.member}`, (got.get(`${p.set}/${p.member}`) ?? 0) + p.lengthMm);
    cut.push(...g.patterns.flatMap((p) => p.pieces));
    expect(g.netMm + g.kerfMm + g.offcutMm).toBeCloseTo(g.boughtMm, 1);
    expect(g.buy.reduce((n, b) => n + b.count * b.stockMm, 0)).toBeCloseTo(g.boughtMm, 3);
    expect(g.patterns.reduce((n, p) => n + p.count, 0)).toBe(g.buy.reduce((n, b) => n + b.count, 0));
  }
  for (const l of r.leftOut) got.set(`${l.piece.set}/${l.piece.member}`, l.piece.lengthMm);
  expect(new Set(cut).size).toBe(cut.length);
  expect(cut).toHaveLength(r.groups.reduce((n, g) => n + g.pieces.length, 0));
  expect([...got.keys()].sort()).toEqual([...want.keys()].sort());
  for (const [k, v] of got) expect(Math.abs(v - want.get(k)!)).toBeLessThanOrEqual(IN / 32 + 1e-6);
  expect(r.count.framing).toBe(want.size);
  expect(r.count.whole + r.count.joined + r.count.leftOut).toBe(r.count.framing);
}

describe("lumber order", () => {
  it("puts every member of the framing in the plan, once", () => {
    reconciles(room);
    expect(read(room)).toMatchObject({ complete: true, leftOut: [] });
    expect(rules(room)).toEqual([]);
  });
  it("keeps treated plates, studs and headers on their own sticks", () => {
    const r = read(room);
    expect(r.groups.map((g) => [g.material.id, g.size])).toEqual([["studs and plates", "2x6"], ["bottom plates", "2x6"], ["headers", "2x10"]]);
    expect(new Set(r.groups[1]!.pieces.map((p) => p.role))).toEqual(new Set(["bottom_plate"]));
    expect(r.groups[0]!.pieces.some((p) => p.role === "bottom_plate")).toBe(false);
  });
  it("counts nominal board feet of what is bought", () => {
    const g = read(room).groups[2]!;
    expect(g.boardFeet).toBeCloseTo(((2 * 10) / 12) * (g.boughtMm / 304.8), 6);
  });
  it("adds the spare sticks the engineer states, rounded up, and leaves the plan alone", () => {
    const plain = read(room).groups[0]!;
    const g = read(having({ materials: stated().materials.map((x) => ({ ...x, spare: { percent: 5, source: "Test" } })) })).groups[0]!;
    expect(plain.buy.every((b) => b.spare === 0)).toBe(true);
    expect(plain.orderedBoardFeet).toBeCloseTo(plain.boardFeet!, 9);
    expect(g.buy).toEqual(plain.buy.map((b) => ({ ...b, spare: Math.ceil(b.count / 20) })));
    expect(g).toMatchObject({ boughtMm: plain.boughtMm, patterns: plain.patterns });
    expect(g.orderedBoardFeet! - g.boardFeet!).toBeCloseTo(g.buy.reduce((n, b) => n + (b.spare * b.stockMm) / 304.8, 0), 6);
  });
  it("joins 24 ft plates above half-stock minimum and refuses impossible cuts", () => {
    const order = (minPieceIn: number, stock: number) => read(having({
      materials: stated().materials.map((m) => ({ ...m, stockIn: [stock] })),
      joined: { source: "test plate", roles: ["top_plate"], minPieceIn },
    }));
    const lengths = (result: LumberOrderRead) => result.groups.flatMap((g) => g.pieces)
      .filter((p) => p.role === "top_plate" && p.part).map((p) => Math.round(p.lengthMm / IN));
    // The framing adds or deducts the wall thickness where the plates lap.
    for (const [min, max] of [[120, 192], [94, 120]] as const) {
      const pieces = lengths(order(min, max));
      expect(pieces.length).toBeGreaterThan(0);
      expect(pieces.every((n) => n >= min && n <= max)).toBe(true);
    }
    const impossible = order(150, 192);
    expect(lengths(impossible)).toEqual([]);
    expect(impossible.leftOut.some((x) => x.why === "too_long" && x.piece.role === "top_plate")).toBe(true);
  });

  it("joins only what the engineer allows, never from a piece shorter than they say", () => {
    const parts = read(room).groups.flatMap((g) => g.pieces).filter((p) => p.part);
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) { expect(p.role).toMatch(/plate/); expect(p.lengthMm).toBeGreaterThanOrEqual(48 * IN - 0.01); }
    const { joined: _, ...bare } = stated();
    const m = having({ ...bare, joined: undefined });
    expect(codes(m)).toContain("too-long");
    expect(read(m)).toMatchObject({ complete: false });
    expect(read(m).leftOut.every((l) => l.why === "too_long")).toBe(true);
    reconciles(m);
    expect(rules(m)).toHaveLength(1);
  });
  it("lists pieces whose wood isn't stated, and orders none for them", () => {
    const m = having({ materials: stated().materials.filter((x) => x.id !== "headers") });
    expect(codes(m)).toContain("material-unstated");
    expect(read(m).groups.some((g) => g.size === "2x10")).toBe(false);
    reconciles(m);
  });
  it("lets a later entry go over an earlier one, by role and by set", () => {
    const [first] = stated().sets;
    const m = having({ materials: [...stated().materials, { ...stated().materials[0]!, id: "south", grade: "No. 1", sets: [first!] }] });
    const g = read(m).groups.find((x) => x.material.id === "south")!;
    expect(new Set(g.pieces.map((p) => p.set))).toEqual(new Set([first]));
    expect(g.pieces.some((p) => p.role === "bottom_plate")).toBe(true);
    reconciles(m);
  });
  it("follows the framing: a taller wall needs longer sticks", () => {
    const wall = Object.values(room.elements).find((e) => e.kind === "wall")!.id;
    const m: ModelState = { ...room, elements: { ...room.elements, [wall]: { ...room.elements[wall]!, height: 10 * 304.8 } as BimElement } };
    expect(read(m).groups[0]!.netMm).toBeGreaterThan(read(room).groups[0]!.netMm);
    reconciles(m);
  });
  it("reports a set that is gone, one bought twice, and settings it can't read", async () => {
    const [gone] = stated().sets;
    const without: ModelState = { ...room, elements: Object.fromEntries(Object.entries(room.elements).filter(([id]) => id !== gone)) };
    expect(codes(without)).toContain("set-lost");
    const twice = await run(room, (ctx) => { structural.lumberOrder(ctx, stated()); });
    expect(codes(twice)).toContain("ordered-twice");
    expect(codes({ ...room, elements: { ...room.elements, [order]: { ...room.elements[order]!, values: { "struct.lumber_order": "{" } } as BimElement } })).toEqual(["unreadable"]);
  });
  it("refuses an order with no lengths, and one for something that isn't framing", async () => {
    expect(lumberOrderValues({ ...stated(), materials: [{ ...stated().materials[0]!, stockIn: [] }] })).toHaveProperty("refused");
    const wall = Object.values(room.elements).find((e) => e.kind === "wall")!.id;
    await expect(run(room, (ctx) => { structural.lumberOrder(ctx, { ...stated(), sets: [wall] }); })).rejects.toThrow(/is not a wood wall, floor or roof framing set/);
  });
  /** One floor on two walls, framed as given, and an order for it. */
  const floorOrder = async (joist: Partial<Parameters<typeof structural.frameFloor>[1]>): Promise<LumberOrderRead> => {
    const m = await run(empty, (ctx) => {
      const l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
      const l2 = building.level(ctx, { name: "L2", elevation: ft(10) });
      const walls = [0, 12].map((y) => building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(y) }, to: { x: ft(16), y: ft(y) }, thickness: inch(5.5), height: inch(110) }));
      const floor = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }] });
      const set = structural.frameFloor(ctx, { floor, spacing: inch(16), direction: 90, supports: walls, ...joist });
      structural.lumberOrder(ctx, { sets: [set], kerfIn: 0.125, materials: [{ id: "joists", sizes: ["2x10"], species: "SPF", grade: "No. 2", stockIn: [144, 192], source: "Test list" }] });
    });
    return lumberOrderOf(m.elements, lumberOrders(m.elements)[0]!)!;
  };
  it("orders floor framing", async () => {
    const r = await floorOrder({ joistSize: "2x10" });
    expect(r.groups).toHaveLength(1);
    expect(r.count.leftOut).toBe(0);
    expect(r.groups[0]!.pieces.filter((p) => p.role === "joist").length).toBeGreaterThan(10);
  });
  it("leaves engineered joists to their maker", async () => {
    const r = await floorOrder({ joistProduct: { kind: "lvl", label: "1.75x9.25 SAMPLE", manufacturer: "SAMPLE", width: inch(1.75), depth: inch(9.25) }, rimSize: "2x10" });
    expect(r.leftOut.length).toBeGreaterThan(10);
    expect(r.leftOut.every((l) => l.why === "not_sawn" && l.piece.role !== "rim")).toBe(true);
    expect(r.findings.map((f) => f.code)).toContain("not-sawn");
  });
  it("orders rafters at the stick their sloped ends need", async () => {
    const roof = await runOn(empty, roofExample);
    const set = Object.values(roof.elements).find(isRoofFraming)!;
    const m = await run(roof, (ctx) => { structural.lumberOrder(ctx, { sets: [set.id], kerfIn: 0.125, materials: [{ id: "roof", sizes: ["2x8", "2x12", "6x6"], species: "SPF", grade: "No. 2", stockIn: [96, 144, 192, 240, 480], source: "Test list" }] }); });
    const r = lumberOrderOf(m.elements, lumberOrders(m.elements)[0]!)!;
    const members = roofFramingOf(roof.elements, set)!.members;
    expect(r.count).toMatchObject({ framing: members.length, whole: members.length, leftOut: 0 });
    const longest = (role: string, of: readonly { role: string; lengthMm: number }[]) => Math.max(...of.filter((x) => x.role === role).map((x) => x.lengthMm));
    // Plumb cuts at 6 in 12 on a 7-1/4 in. deep rafter take depth x slope more stick than the member's own length.
    const more = longest("rafter", r.groups.flatMap((g) => g.pieces)) - longest("rafter", members);
    expect(Math.abs(more - 7.25 * 25.4 * (6 / 12))).toBeLessThan(2.6);
  });
  it("prints the order, and redraws when the framing changes", () => {
    const s = lumberOrderSheet(room, { subjectId: order } as never);
    expect(JSON.stringify(s)).toContain("SAMPLE framing notes S-001");
    const out = new Set<BimElement["id"]>();
    expect(LUMBER_ORDER_BLOCK_DEPENDENCY.collect(room.elements, room.elements[order]!.id, out)).toBe(true);
    expect([...out].map(String)).toEqual(expect.arrayContaining(stated().sets));
  });
});
