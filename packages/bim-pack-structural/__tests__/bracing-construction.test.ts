/**
 * @jest-environment node
 *
 * How braced panels are built, and the parts of IRC 2021 R602.10 past a plain
 * house: veneer above the first story, cripple walls, angled walls, mixed
 * methods and lines designed instead. Least values are Table R602.10.4's and
 * the figures' of R602.10.6 (codes.iccsafe.org, and the figures' notes as
 * building departments reprint them, read 2026-12-26). Table lengths are
 * round numbers for the tests; factors are worked by hand beside each.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type WallBracingSpec } from "@permitzip/bim-script";
import { crippleFactors, panelConnections, panelConstruction, type PanelConnection, seismicFactors, veneerRule, wallBracingOf, type ConstructionInput, type PanelConstruction, type WallBracingBasis, type WallBracingLine, type WallBracingStory } from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const source = "test source";

/** A portal frame that meets every item. */
const PF: PanelConstruction = {
  id: "PF", source,
  sheathing: { material: "wood_structural_panel", thicknessIn: 0.4375, faces: 1, overHeader: true, wholeLine: true },
  fasteners: { name: "8d common", eightPenny: true, edgeIn: 3, fieldIn: 3, headerGridIn: 3 },
  header: { material: "wood", widthIn: 3, depthIn: 11.25, overPanels: true, kingNails: 6, topPlateRows: 2, topPlateIn: 3 },
  posts: { size: "2x4", atOpening: 2, atEnd: 2 },
  bolts: { count: 2, diameterIn: 0.625, washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.229 }, fromEndIn: 8 },
  foundation: { on: "concrete", continuous: true, widthIn: 12, depthIn: 12, topBar: 4, bottomBar: 4, lapIn: 15 },
  smallHoldDownLb: 1000,
};
const WSP: PanelConstruction = { id: "WSP", source, sheathing: { material: "wood_structural_panel", thicknessIn: 0.375, faces: 1 }, fasteners: { name: "8d common", eightPenny: true, edgeIn: 6, fieldIn: 12 } };
const input = (over: Partial<ConstructionInput>): ConstructionInput => ({ method: "PFH", stated: PF, framed: null, sdc: "B", storyAbove: false, legFt: 8, lengthIn: 24, besideOpening: true, ...over });
const bad = (over: Partial<ConstructionInput>) => panelConstruction(input(over)).filter((c) => c.status !== "met").map((c) => `${c.key}:${c.status}`);
const but = (change: Partial<PanelConstruction>): PanelConstruction => ({ ...PF, ...change });

describe("how a panel joins the floor and roof, and what is under it (R602.10.8, R602.10.9)", () => {
  const JOINED: PanelConnection = {
    source, bottom: { to: "floor", joists: "perpendicular", member: "rim_or_band", platesByTable: true },
    top: { to: "roof", rafters: "perpendicular", heightIn: 9.25, blocking: "none", platesByTable: true }, support: { on: "foundation" },
  };
  const off = (change: Partial<PanelConnection>, sdc = "B", method: "WSP" | "ABW" = "WSP") => panelConnections({ method, stated: { ...JOINED, ...change }, sdc }).filter((c) => c.status !== "met").map((c) => `${c.key}:${c.status}`);
  const roof = (heightIn: number, blocking: "none" | "between_rafters" | "vertical_panels" | "designed", more = {}) => ({ top: { to: "roof" as const, rafters: "perpendicular" as const, heightIn, blocking, platesByTable: true, ...more } });
  const under = (more: object) => ({ bottom: { to: "floor", joists: "parallel", member: "blocking", platesByTable: true, ...more } as PanelConnection["bottom"] });
  it("nothing stated: nothing said here, and the panel lists it as not verified", () => { expect(panelConnections({ method: "WSP", stated: undefined, sdc: "B" })).toEqual([]); });
  it("the least of each passes; what is left out is missing", () => {
    expect(off({})).toEqual([]);
    expect(panelConnections({ method: "WSP", stated: { source }, sdc: "D1" }).map((c) => `${c.key}:${c.status}`)).toEqual(["bottom:missing", "top:missing", "plate-lap:missing", "support:missing"]);
  });
  it.each([
    ["9-3/8 in to the rafters, no blocking", roof(9.375, "none"), "B", ["top-roof:not_met"]],
    ["9-1/4 in in SDC D0, no blocking", { ...roof(9.25, "none"), lapNails16d: 8 }, "D0", ["top-roof:not_met"]],
    ["15-1/4 in, blocked", roof(15.25, "between_rafters"), "B", []],
    ["15-1/2 in, blocked between rafters only", roof(15.5, "between_rafters"), "B", ["top-roof:not_met"]],
    ["15-1/2 in with vertical blocking panels", roof(15.5, "vertical_panels"), "B", []],
    ["a truss in line, in place of blocking", roof(20, "none", { rafters: "parallel", memberInLine: true }), "B", []],
    ["seven nails at a lap in D2", { ...roof(9, "between_rafters"), lapNails16d: 7 }, "D2", ["plate-lap:not_met"]],
    ["blocking at 16 in under a parallel panel", under({ blocking: { wholeLength: false, fullDepth: true, spacingIn: 16 } }), "B", []],
    ["blocking at 24 in", under({ blocking: { wholeLength: false, fullDepth: true, spacingIn: 24 } }), "B", ["bottom-floor:not_met"]],
    ["blocking of no stated spacing", under({ blocking: { wholeLength: false, fullDepth: true } }), "B", ["bottom-floor:missing"]],
    ["a cantilever deeper than its joists", { support: { on: "cantilever" as const, cantileverIn: 12, joistDepthIn: 9.25, byTable: false } }, "B", ["support:not_met"]],
    ["posts with no design named", { support: { on: "posts_or_piers" as const } }, "B", ["support:not_met"]],
  ])("%s", (_name, change, sdc, expected) => { expect(off(change as Partial<PanelConnection>, sdc)).toEqual(expected); });
  it("an ABW never stands on a masonry stem wall", () => {
    const stem = { support: { on: "masonry_stem" as const, lengthIn: 40, heightIn: 24, thicknessIn: 8, reinforced: true } };
    expect([off(stem), off(stem, "B", "ABW")]).toEqual([[], ["support-method:not_met"]]);
  });
});

describe("a panel's construction, item by item", () => {
  it("the least of each figure passes for every portal and alternate method", () => {
    for (const method of ["PFH", "PFG", "CS-PF"] as const) expect(bad({ method })).toEqual([]);
    const abw = but({ fasteners: { name: "8d box", eightPenny: true, edgeIn: 6, fieldIn: 12 }, bolts: { ...PF.bolts!, diameterIn: 0.5 } });
    expect(bad({ method: "ABW", stated: abw })).toEqual([]);
    // Under a story its edge nails are at 4 in.
    expect(bad({ method: "ABW", stated: abw, storyAbove: true })).toEqual(["edge:not_met"]);
  });
  it.each([
    ["a 2-2x10 header", { header: { ...PF.header!, depthIn: 9.25 } }, ["header:not_met"]],
    ["a steel header", { header: { ...PF.header!, material: "steel" as const } }, ["header:not_met"]],
    ["a header that stops at the jacks", { header: { ...PF.header!, overPanels: false } }, ["header-reach:not_met"]],
    ["5 nails to the king stud, one row to the plate", { header: { ...PF.header!, kingNails: 5, topPlateRows: 1 } }, ["king-nails:not_met", "top-plate:not_met"]],
    ["6 in edge nailing", { fasteners: { ...PF.fasteners!, edgeIn: 6 } }, ["edge:not_met"]],
    ["10d nails", { fasteners: { ...PF.fasteners!, eightPenny: false } }, ["fastener:not_met"]],
    ["no word of the header nails", { fasteners: { name: "8d common", eightPenny: true, edgeIn: 3, fieldIn: 3 } }, ["header-grid:missing"]],
    // The leg is 96 in: its middle 24 in run from 36 to 60 in.
    ["a splice at 35 in", { sheathing: { ...PF.sheathing!, splice: { heightIn: 35, blocked: true } } }, ["splice:not_met"]],
    ["a splice at 60 in", { sheathing: { ...PF.sheathing!, splice: { heightIn: 60, blocked: true } } }, []],
    ["a splice off the blocking", { sheathing: { ...PF.sheathing!, splice: { heightIn: 48, blocked: false } } }, ["splice:not_met"]],
    ["single end posts", { posts: { size: "2x4", atOpening: 2, atEnd: 1 } }, ["posts:not_met"]],
    ["a 1/2 in bolt", { bolts: { ...PF.bolts!, diameterIn: 0.5 } }, ["bolts:not_met"]],
    ["a block stem wall", { foundation: { ...PF.foundation!, on: "masonry" as const } }, ["foundation:not_met"]],
    ["a 10 in deep footing, No. 3 bars", { foundation: { ...PF.foundation!, depthIn: 10, topBar: 3 } }, ["footing:not_met", "bars:not_met"]],
    ["a 900 lb second hold-down", { smallHoldDownLb: 900 }, ["small-hold-down:not_met"]],
  ])("PFH with %s", (_name, change, expected) => { expect(bad({ stated: but(change) })).toEqual(expected); });
  it("3/8 in sheathing is enough for PFH and short for PFG and CS-PF, which ask 7/16 in", () => {
    const thin = but({ sheathing: { ...PF.sheathing!, thicknessIn: 0.375 } });
    expect([bad({ stated: thin }), bad({ method: "PFG", stated: thin }), bad({ method: "CS-PF", stated: thin })]).toEqual([[], ["sheathing:not_met"], ["sheathing:not_met"]]);
  });
  it("SDC D asks for the 3 in square, 0.229 in washer; elsewhere 2 in and 3/16 in do", () => {
    const small = but({ bolts: { ...PF.bolts!, washer: { widthIn: 2, lengthIn: 2, thicknessIn: 0.1875 } } });
    expect([bad({ stated: small }), bad({ stated: small, sdc: "D1" })]).toEqual([[], ["washer:not_met"]]);
  });
  it("nothing stated is missing, never met", () => {
    const none = panelConstruction(input({ stated: undefined }));
    expect(none.length).toBeGreaterThan(15);
    expect(none.every((c) => c.status === "missing" && c.have === null)).toBe(true);
  });
  it("the framing drawn outranks what is stated, and the two must agree", () => {
    const framed = { header: { widthIn: 3, depthIn: 9.25, label: "2-2x10" }, studSize: "2x6", studSpacingIn: 16, atOpening: 3 };
    const checks = panelConstruction(input({ framed }));
    expect(checks.filter((c) => c.status === "not_met").map((c) => [c.key, c.from])).toEqual([["header", "model"], ["posts", "model"]]);
    const right = { ...framed, header: { widthIn: 3, depthIn: 11.25, label: "2-2x12" }, studSize: "2x4" };
    expect(bad({ framed: right })).toEqual([]);
  });
  it("ordinary methods: thickness, spacing and stud spacing by Table R602.10.4", () => {
    const framed = { header: null, studSize: "2x4", studSpacingIn: 24, atOpening: null };
    expect(bad({ method: "WSP", stated: WSP })).toEqual([]);
    expect(bad({ method: "SFB", stated: WSP, framed })).toEqual(["sheathing:not_met", "edge:not_met", "field:not_met", "studs:not_met"]);
    expect(bad({ method: "BV-WSP", stated: { ...WSP, sheathing: { ...WSP.sheathing!, thicknessIn: 0.4375 }, fasteners: { ...WSP.fasteners!, edgeIn: 4 } } })).toEqual(["end-post:missing"]);
    expect(bad({ method: "GB", sdc: "C", stated: { id: "g", source, sheathing: { material: "gypsum_board", thicknessIn: 0.5, faces: 1, glued: true }, fasteners: { name: "screws", eightPenny: false, edgeIn: 7, fieldIn: 7 } } })).toEqual(["glue:not_met"]);
  });
});

const BASIS: WallBracingBasis = { dwelling: { kind: "detached", source }, wind: { mph: 115, exposure: "B", source }, seismic: { sdc: "B", source }, veneer: { kind: "none", source }, dead: { wallPsf: 10, roofPsf: 15, source }, upliftPath: { text: "roof ties", source } };
const D1 = { sdc: "D1" as const, source };
const story = (over: Partial<WallBracingStory> = {}): WallBracingStory => ({ level: "L", supports: "roof", heightFt: 10, eaveToRidgeFt: 10, source, ...over });

describe("veneer above the first story, R602.10.6.5", () => {
  const above = { kind: "above" as const, source };
  const limited = { stories: 2, thicknessIn: 4, gableFt: 6, on: { areaPercent: 25 }, source };
  const rule = (basis: Partial<WallBracingBasis>, methods: Parameters<typeof veneerRule>[2] = ["WSP"], supports: WallBracingStory["supports"] = "roof_1_floor") => { const r = veneerRule({ ...BASIS, veneer: above, ...basis }, story({ supports }), methods, false); return r.why ?? r.factor?.factor ?? null; };
  it("asks nothing in SDC A, B and a detached house in C; 1.5 for a townhouse in C under a floor", () => {
    expect([rule({}), rule({ seismic: { sdc: "C", source } })]).toEqual([null, null]);
    const town = { seismic: { sdc: "C" as const, source }, dwelling: { kind: "townhouse" as const, source } };
    expect([rule(town), rule(town, ["WSP"], "roof")]).toEqual([1.5, 1]);
  });
  it("in SDC D takes BV-WSP, or WSP at 1.2 for limited veneer, and refuses past each limit", () => {
    const d = (l?: object): Partial<WallBracingBasis> => ({ seismic: D1, veneer: { ...above, ...(l ? { limited: { ...limited, ...l } } : {}) } });
    expect([rule(d(), ["BV-WSP"]), rule(d({})), rule(d({}), ["CS-WSP"])]).toEqual([null, 1.2, 1.2]);
    expect(rule(d())).toMatch(/state veneer.limited/);
    expect(rule(d({ thicknessIn: 5.5 }))).toMatch(/over 5 in/);
    expect(rule(d({ on: { areaPercent: 26 } }))).toMatch(/over 25/);
    expect(rule(d({ on: "one_whole_wall" }))).toBe(1.2);
    expect(rule(d({ stories: 3 }))).toMatch(/over 2/);
    expect(rule(d({}), ["PFH"])).toMatch(/BV-WSP/);
    expect(rule({ seismic: D1, dwelling: { kind: "townhouse", source } })).toMatch(/designed/);
    expect(rule({}, ["BV-WSP"])).toMatch(/SDC D0 to D2/);
  });
  it("BV-WSP takes its own table's length, adjusted for line spacing alone", () => {
    // 28 ft lines: 1.2. The 11 ft story, light walls and missing gypsum of Table R602.10.3(4) don't apply.
    const f = seismicFactors({ basis: { ...BASIS, seismic: D1, veneer: above, dead: { wallPsf: 7, roofPsf: 15, source } }, story: story({ heightFt: 11 }), line: { id: "A", direction: "x", walls: [], gypsumInside: false, blocked: false } as unknown as WallBracingLine, methods: ["BV-WSP"], stories: 2, linesInDirection: 2, spacingFt: 28 });
    expect(f.ok && f.product).toBe(1.2);
  });
});

describe("cripple wall factors, R602.10.10", () => {
  const c = { asStory: false, interiorUnsupported: true, continuousFoundation: true, edge4In: true };
  const products = (sdc: WallBracingBasis["seismic"]["sdc"]) => { const f = crippleFactors({ ...BASIS, seismic: { sdc, source } }, c); return [f.wind, f.seismic].map((x) => Math.round(x.reduce((p, k) => p * k.factor, 1) * 10000) / 10000); };
  it("1.15; in D0 and D1 also 1.5 for an unsupported interior line and 0.7 for 4 in edges; D2 keeps the 1.15 on its own row", () => {
    // D1 wind: 1.15 x 0.7 = 0.805. Seismic: 1.15 x 1.5 x 0.7 = 1.2075.
    expect([products("B"), products("D1"), products("D2")]).toEqual([[1.15, 1.15], [0.805, 1.2075], [1.15, 1.15]]);
  });
});

// A 30 ft x 24 ft house on 3 ft cripple walls, its south-east corner cut at 45 degrees: 5 ft each way, 7.07 ft along.
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:brace" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const IRC = {
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test adoption record" }], reasoning: "test", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
} as Command;
const id: Record<string, string> = {};
let house: ModelState;
const build = async (lowFt: number): Promise<ModelState> => {
  const empty: ModelState = { modelId: "bracing-construction", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return apply(await run(empty, (ctx) => {
    const box = (level: string, tag: string, h: number) => {
      const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level, from: { x: ft(a[0]), y: ft(a[1]) }, to: { x: ft(b[0]), y: ft(b[1]) }, thickness: inch(3.5), height: ft(h) });
      for (const [name, a, b] of [["south", [0, 0], [25, 0]], ["cut", [25, 0], [30, 5]], ["east", [30, 5], [30, 24]], ["north", [0, 24], [30, 24]], ["west", [0, 0], [0, 24]]] as [string, [number, number], [number, number]][]) id[`${tag}-${name}`] = wall(a, b);
    };
    id.low = building.level(ctx, { name: "Crawl", elevation: ft(0) });
    id.main = building.level(ctx, { name: "Main", elevation: ft(4) });
    box(id.low, "low", lowFt);
    box(id.main, "main", 8);
  }), [IRC]);
};
beforeAll(async () => { house = await build(3); }, 60_000);
const w = (tag: string, name: string, method = "WSP") => ({ wall: id[`${tag}-${name}`]!, method });
const lines = (tag: string, over: Record<string, Partial<WallBracingLine>> = {}): WallBracingLine[] => ([["S", "x", ["south", "cut"], 24], ["N", "x", ["north"], 24], ["W", "y", ["west"], 30], ["E", "y", ["east", "cut"], 30]] as const)
  .map(([n, direction, walls, spacingFt]) => ({ id: `${tag}${n}`, direction, walls: walls.map((x) => w(tag, x)), wind: { ft: 10, spacingFt, source }, gypsumInside: true, blocked: true, ...over[n] }));
const set = async (over: Partial<WallBracingSpec>, m = house) => { let made = ""; const model = await run(m, (ctx) => { made = structural.wallBracing(ctx, { basis: BASIS, stories: [story({ level: id.main! })], lines: lines("main"), ...over }); }); return { model, read: wallBracingOf(model.elements, model.elements[made]!)! }; };
const codes = (r: { read: { findings: readonly { severity: string; code: string }[] } }) => r.read.findings.filter((f) => f.severity === "error").map((f) => f.code);

describe("walls at an angle, R602.10.1.4", () => {
  it("count their length along one line only, and the line runs to the projected corner", async () => {
    const r = await set({});
    const s = r.read.lines[0]!;
    expect((s.to - s.from) / 304.8).toBeCloseTo(30, 6);
    // 7.07 ft x cos 45 = 5 ft on line S, which is listed first; nothing on line E.
    expect(s.panels.map((p) => p.creditMm / 304.8)).toEqual([expect.closeTo(25, 6), expect.closeTo(5, 6)]);
    expect(r.read.lines[3]!.panels.map((p) => [p.counted, p.why])).toEqual([[false, "counts on line mainS (R602.10.3)"], [true, null]]);
    expect(codes(r)).toEqual([]);
  });
  it("over 8 ft is refused on a line, and is a line of its own", async () => {
    const long = await run(house, (ctx) => { id["main-long"] = building.wall(ctx, { level: id.main!, from: { x: ft(40), y: ft(0) }, to: { x: ft(48), y: ft(8) }, thickness: inch(3.5), height: ft(8) }); });
    const on = lines("main");
    const asPart = await set({ lines: [{ ...on[0]!, walls: [w("main", "south"), w("main", "long")] }, ...on.slice(1)] }, long);
    expect(codes(asPart)).toContain("wall-direction");
    const own = await set({ lines: [...on, { id: "K", direction: "angled", walls: [w("main", "long")], wind: { ft: 4, spacingFt: 20, source }, gypsumInside: true, blocked: true }] }, long);
    expect(codes(own)).toEqual([]);
    // 8 x 1.414 = 11.31 ft. 4 ft x 0.9 for the 8 ft... the story is stated 10 ft: 1.0.
    const k = own.read.lines[4]!;
    expect([k.providedFt, k.requiredFt, k.status]).toEqual([expect.closeTo(11.314, 3), 4, "ok"]);
    expect(own.read.findings.map((f) => f.code)).toContain("angled-spacing");
  });
});

describe("cripple walls under the house, R602.9 and R602.10.10", () => {
  const cripple = { asStory: false, interiorUnsupported: false, continuousFoundation: true };
  const both = (over: Partial<typeof cripple> = {}, low: Record<string, Partial<WallBracingLine>> = {}, basis: Partial<WallBracingBasis> = {}) => set({ basis: { ...BASIS, ...basis }, stories: [story({ level: id.main! }), story({ level: id.low!, cripple: { ...cripple, ...over } })], lines: [...lines("main"), ...lines("low", low)] });
  it("take the wall above's length times 1.15 and its method, and don't count as a story", async () => {
    const r = await both();
    expect(codes(r)).toEqual([]);
    expect(r.read.lines.map((l) => l.requiredFt?.toFixed(2))).toEqual(["10.00", "10.00", "10.00", "10.00", "11.50", "11.50", "11.50", "11.50"]);
    expect(codes(await both({}, { S: { walls: [w("low", "south", "SFB"), w("low", "cut", "SFB")] } }))).toEqual(["cripple-method"]);
    expect(codes(await both({}, { S: { wind: { ft: 9, spacingFt: 24, source } } }))).toEqual(["cripple-length"]);
    expect(codes(await both({ continuousFoundation: false }))).toEqual(["cripple-foundation", "cripple-foundation", "cripple-foundation", "cripple-foundation"]);
  });
  it("over 48 in count as a story", async () => {
    const kept = { ...id };
    const tall = await build(4.5);
    const r = await set({ stories: [story({ level: id.main! }), story({ level: id.low!, cripple })], lines: [...lines("main"), ...lines("low")] }, tall);
    expect(codes(r)).toEqual(["cripple-story", "cripple-story", "cripple-story", "cripple-story"]);
    const counted = await set({ stories: [story({ level: id.main! }), story({ level: id.low!, supports: "roof_1_floor", cripple: { ...cripple, asStory: true } })], lines: [...lines("main"), ...lines("low")] }, tall);
    expect(codes(counted)).toEqual([]);
    expect(counted.read.lines[4]!.requiredFt).toBeCloseTo(10, 6);
    Object.assign(id, kept);
  });
  it("in SDC D1 are WSP or CS-WSP only, with 14 ft at most between panels", async () => {
    const seismic = { ft: 10, lineLengthFt: 30, source };
    const at = (...p: [number, number][]) => ({ walls: [{ ...w("low", "north"), panels: p.map(([from, to]) => ({ from, to })) }], seismic });
    const all = Object.fromEntries(["S", "N", "W", "E"].map((n) => [n, { seismic }]));
    const r = async (low: Partial<WallBracingLine>) => { const x = await set({ basis: { ...BASIS, seismic: D1 }, stories: [story({ level: id.main! }), story({ level: id.low!, cripple })], lines: [...lines("main", all), ...lines("low", { ...all, N: low })] }); return x.read.findings.filter((f) => f.severity === "error" && f.line === "lowN").map((f) => f.code); };
    expect(await r(at([0, 7], [22, 30]))).toEqual(["panel-gap"]);
    expect(await r(at([0, 8], [22, 30]))).toEqual([]);
    expect(await r({ seismic, walls: [w("low", "north", "SFB")] })).toEqual(["cripple-method"]);
  });
});

describe("methods along one line, R602.10.4.1", () => {
  const north = (a: string, b: string, c: string) => ({ N: { walls: [[a, 0, 8], [b, 10, 18], [c, 22, 30]].map(([method, from, to]) => ({ wall: id["main-north"]!, method: String(method), panels: [{ from: Number(from), to: Number(to) }] })), minPanelIn: { in: 24, source }, ends: { as: "hold_down" as const, source } } });
  it("intermittent panels may stand between continuous ones, not at the ends, and never in SDC D; CS-SFB isn't mixed", async () => {
    expect(codes(await set({ lines: lines("main", north("CS-WSP", "WSP", "CS-WSP")) }))).toEqual([]);
    expect(codes(await set({ lines: lines("main", north("WSP", "CS-WSP", "CS-WSP")) }))).toEqual(["mixed-continuous"]);
    expect(codes(await set({ lines: lines("main", north("CS-SFB", "CS-WSP", "CS-SFB")) }))).toEqual(["mixed-continuous"]);
    expect(codes(await set({ basis: { ...BASIS, seismic: D1 }, lines: lines("main", north("CS-WSP", "WSP", "CS-WSP")) }))).toContain("mixed-continuous");
    expect(codes(await set({ lines: lines("main", north("CS-SFB", "CS-SFB", "CS-SFB")) }))).toEqual([]);
  });
});

describe("a stated construction that fails, and a line designed instead", () => {
  it("a panel nailed too far apart stops counting, and says what is wrong", async () => {
    const wide: PanelConstruction = { ...WSP, fasteners: { ...WSP.fasteners!, edgeIn: 8 } };
    const over = { N: { walls: [{ ...w("main", "north"), construction: "WSP" }] } };
    expect(codes(await set({ constructions: [WSP], lines: lines("main", over) }))).toEqual([]);
    const r = await set({ constructions: [wide], lines: lines("main", over) });
    expect(codes(r)).toEqual(["panel-details", "no-panels", "short"]);
    expect(r.read.findings.find((f) => f.code === "panel-details")!.message).toMatch(/edge spacing: 8 in, and the least is 6 in/);
    await expect(set({ lines: lines("main", over) })).rejects.toThrow(/isn't one of the set's constructions/);
  });
  it("a line designed elsewhere is not worked out here, and one that names no lateral system is refused", async () => {
    const r = await set({ lines: lines("main", { N: { designed: { source } } }) });
    expect(r.read.lines[1]).toMatchObject({ status: "engineered", requiredFt: null, providedFt: 0 });
    expect(r.read.findings.map((f) => f.code)).toContain("design-elsewhere");
    expect(codes(await set({ lines: lines("main", { N: { designed: { lateral: "nothing", source } } }) }))).toEqual(["design-missing"]);
  });
  it("stories out of order are caught", async () => {
    expect(codes(await set({ stories: [story({ level: id.main!, supports: "roof_1_floor" }), story({ level: id.low! })], lines: [...lines("main"), ...lines("low")] }))).toEqual(["story-order"]);
  });
});
