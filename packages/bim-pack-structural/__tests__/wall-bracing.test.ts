/**
 * @jest-environment node
 *
 * Prescriptive wall bracing by IRC 2021 R602.10: the factors, limits and
 * panel credits against the code's text (codes.iccsafe.org, 2021 IRC chapter
 * 6, read 2026-12-26), and a house built here whose lengths are counted by
 * hand. Table lengths are round numbers for the tests.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, unitSystemOf, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type WallBracingSpec } from "@permitzip/bim-script";
import { panelCredit, seismicFactors, spacingLimit, wallBracingOf, wallBracingSheetSpec, windFactors, type WallBracingBasis, type WallBracingLine, type WallBracingStory } from "../src";
import { WALL_BRACING_PLAN_GRAPHICS } from "../src/wall-bracing/wall-bracing-views";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const source = "test source";
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const empty = (): ModelState => ({ modelId: "wall-bracing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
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
const irc = (edition: string): Command => ({
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: `IRC ${edition}`,
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: edition }, { key: "source_reference", value: "test adoption record" }], reasoning: "test", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
} as Command);

const BASIS: WallBracingBasis = { dwelling: { kind: "detached", source }, wind: { mph: 115, exposure: "B", source }, seismic: { sdc: "B", source }, veneer: { kind: "none", source }, dead: { wallPsf: 10, roofPsf: 15, source }, upliftPath: { text: "roof ties", source } };
const STORY: WallBracingStory = { level: "L", supports: "roof", heightFt: 10, eaveToRidgeFt: 10, source };
const LINE: WallBracingLine = { id: "A", direction: "x", walls: [{ wall: "w", method: "WSP" }], gypsumInside: true, blocked: true };
const input = (over: { basis?: Partial<WallBracingBasis>; story?: Partial<WallBracingStory>; line?: Partial<WallBracingLine>; stories?: number; lines?: number; spacingFt?: number; methods?: Parameters<typeof windFactors>[0]["methods"] } = {}) =>
  ({ basis: { ...BASIS, ...over.basis }, story: { ...STORY, ...over.story }, line: { ...LINE, ...over.line }, methods: over.methods ?? ["WSP" as const], stories: over.stories ?? 1, linesInDirection: over.lines ?? 2, spacingFt: over.spacingFt ?? 24 });
const factor = (f: ReturnType<typeof windFactors>) => (f.ok ? Math.round(f.product * 10000) / 10000 : f.why);

describe("Table R602.10.3(2), wind", () => {
  it.each([
    ["the base case", {}, 1],
    ["exposure C, two stories", { basis: { wind: { mph: 115, exposure: "C" as const, source } }, stories: 2 }, 1.3],
    ["exposure D, three stories", { basis: { wind: { mph: 115, exposure: "D" as const, source } }, stories: 3 }, 1.7],
    ["a 5 ft ridge over one floor", { story: { supports: "roof_1_floor" as const, eaveToRidgeFt: 5 } }, 0.85],
    ["a 12.5 ft ridge, between rows", { story: { eaveToRidgeFt: 12.5 } }, 1.15],
    ["an 8 ft story", { story: { heightFt: 8 } }, 0.9],
    ["a 9.5 ft story, between rows", { story: { heightFt: 9.5 } }, 0.975],
    ["three lines", { lines: 3 }, 1.3], ["six lines", { lines: 6 }, 1.6],
    ["hold-downs in the top story", { line: { holdDown800: true } }, 0.8],
    ["hold-downs below it: no reduction", { story: { supports: "roof_1_floor" as const }, line: { holdDown800: true } }, 1],
    ["no gypsum inside and no blocking", { line: { gypsumInside: false, blocked: false } }, 2.8],
    ["gypsum at 4 in", { line: { gypsumAt4In: true }, methods: ["GB" as const] }, 0.7],
    ["no gypsum opposite gypsum board", { line: { gypsumInside: false }, methods: ["GB" as const] }, 1],
  ])("%s", (_name, over, expected) => { expect(factor(windFactors(input(over)))).toBe(expected); });
  it("stops where the table does", () => {
    expect(factor(windFactors(input({ story: { supports: "roof_2_floors", eaveToRidgeFt: 18 } })))).toMatch(/past Table R602.10.3\(2\)/);
    expect(factor(windFactors(input({ story: { heightFt: 12.5 } })))).toMatch(/stops at 12 ft/);
  });
});

describe("Table R602.10.3(4), seismic", () => {
  const d = { seismic: { sdc: "D1" as const, source } };
  it.each([
    ["25 ft lines", { basis: d, spacingFt: 25 }, 1], ["28 ft lines in D1", { basis: d, spacingFt: 28 }, 1.2], ["34 ft lines in D1", { basis: d, spacingFt: 34 }, 1.4],
    ["40 ft lines, a townhouse in C", { basis: { seismic: { sdc: "C" as const, source }, dwelling: { kind: "townhouse" as const, source } }, spacingFt: 40 }, 1.43],
    ["an 11 ft story", { basis: d, story: { heightFt: 11 } }, 1.2],
    ["light walls", { basis: { ...d, dead: { wallPsf: 7, roofPsf: 15, source } } }, 0.85],
    ["a 20 psf roof on the top story", { basis: { ...d, dead: { wallPsf: 10, roofPsf: 20, source } } }, 1.2],
    ["a 20 psf roof over a floor", { basis: { ...d, dead: { wallPsf: 10, roofPsf: 20, source } }, story: { supports: "roof_1_floor" as const } }, 1.1],
    ["no gypsum, no blocking", { basis: d, line: { gypsumInside: false, blocked: false } }, 3],
  ])("%s", (_name, over, expected) => { expect(factor(seismicFactors(input(over)))).toBe(expected); });
  it("asks for dead loads, and stops at 15 psf walls and 25 psf roofs", () => {
    const { dead: _d, ...without } = { ...BASIS, ...d };
    expect(factor(seismicFactors({ ...input(), basis: without }))).toMatch(/state the wall and roof dead loads/);
    expect(factor(seismicFactors(input({ basis: { ...d, dead: { wallPsf: 15, roofPsf: 15, source } } })))).toMatch(/less than 15 psf/);
    expect(factor(seismicFactors(input({ basis: { ...d, dead: { wallPsf: 10, roofPsf: 26, source } } })))).toMatch(/stops at 25 psf/);
  });
  it("Table R602.10.1.3's spacing", () => {
    expect([spacingLimit(BASIS).most, spacingLimit({ ...BASIS, ...d }).most, spacingLimit({ ...BASIS, seismic: { sdc: "C", source } }).most, spacingLimit({ ...BASIS, seismic: { sdc: "C", source }, dwelling: { kind: "townhouse", source } }).most]).toEqual([60, 35, 60, 50]);
  });
});

describe("what a panel counts for, R602.10.5", () => {
  const credit = (method: Parameters<typeof panelCredit>[0]["method"], lengthIn: number, wallHeightFt = 8, more: { sdc?: "B" | "D1"; sides?: 1 | 2; minPanelIn?: number } = {}) => { const c = panelCredit({ method, lengthIn, wallHeightFt, sdc: "B", ...more }); return c.counted ? Math.round(c.creditIn * 100) / 100 : null; };
  it("48 in at 8 to 10 ft, 53 and 58 above", () => {
    expect([credit("WSP", 48), credit("WSP", 60, 10), credit("WSP", 52, 11), credit("WSP", 53, 11), credit("WSP", 58, 12), credit("WSP", 80, 12.5)]).toEqual([48, 60, null, 53, 58, null]);
  });
  it("partial credit for 36 to 48 in panels: 27, 36 and 48, and none in SDC D", () => {
    expect([credit("WSP", 36), credit("WSP", 39), credit("WSP", 42), credit("WSP", 45), credit("WSP", 35.9)]).toEqual([27, 31.5, 36, 42, null]);
    expect([credit("WSP", 36, 9), credit("WSP", 42, 9), credit("WSP", 42, 9.5), credit("WSP", 42, 8, { sdc: "D1" })]).toEqual([null, 36, null, null]);
  });
  it("gypsum on one side counts half, and gets no partial credit; let-in bracing stops at 10 ft", () => {
    expect([credit("GB", 96), credit("GB", 96, 8, { sides: 2 }), credit("GB", 42)]).toEqual([48, 96, null]);
    expect([credit("LIB", 55), credit("LIB", 60, 9), credit("LIB", 62, 9), credit("LIB", 90, 11)]).toEqual([55, null, 62, null]);
  });
  it("continuous sheathing uses the least length the engineer read, and nothing without it", () => { expect([credit("CS-WSP", 30, 8, { minPanelIn: 27 }), credit("CS-WSP", 26, 8, { minPanelIn: 27 }), credit("CS-WSP", 90)]).toEqual([30, null, null]); });
});

// One story, 30 ft x 24 ft, 8 ft walls. South: a 4 ft window at 8 ft and a 3 ft door at 15 ft, so its pieces are 6, 3.5 and 13.5 ft.
const id: Record<string, string> = {};
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const line = (name: string, direction: "x" | "y", wall: string, over: Partial<WallBracingLine> = {}): WallBracingLine => ({ id: name, direction, walls: [{ wall, method: "WSP" }], wind: { ft: 10, spacingFt: 30, source }, gypsumInside: true, blocked: true, ...over });
const spec = (over: { basis?: Partial<WallBracingBasis>; south?: Partial<WallBracingLine>; drop?: string } = {}): WallBracingSpec => ({
  basis: { ...BASIS, ...over.basis }, stories: [{ ...STORY, level: id.level! }],
  lines: [line("S", "x", id.south!, over.south), line("N", "x", id.north!), line("W", "y", id.west!), line("E", "y", id.east!)].filter((l) => l.id !== over.drop),
});
let house: ModelState;
beforeAll(async () => {
  house = apply(await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level, from: at(...a), to: at(...b), thickness: inch(5.5), height: ft(8) });
    Object.assign(id, { level, south: wall([0, 0], [30, 0]), north: wall([0, 24], [30, 24]), west: wall([0, 0], [0, 24]), east: wall([30, 0], [30, 24]) });
    id.window = building.window(ctx, { wall: id.south!, along: ft(8), width: ft(4), height: ft(4), sill: ft(3) });
    building.door(ctx, { wall: id.south!, along: ft(15), width: ft(3), height: inch(80) });
  }), [irc("2021")]);
  house = await run(house, (ctx) => { id.set = structural.wallBracing(ctx, spec()); });
}, 60_000);
const read = (m: ModelState) => wallBracingOf(m.elements, m.elements[id.set!]!, unitSystemOf(m))!;
const restate = (over: Parameters<typeof spec>[0], m = house) => run(m, (ctx) => { structural.wallBracing(ctx, { ...spec(over), id: id.set! }); });
describe("panel connections in the model", () => {
  const joined = (over: object = {}) => ({ walls: [{ wall: id.south!, method: "WSP", connection: { source, bottom: { to: "foundation" as const, anchoredByCode: true }, top: { to: "roof" as const, rafters: "perpendicular" as const, heightIn: 9, blocking: "none" as const, platesByTable: true }, support: { on: "foundation" as const }, ...over } }] });
  it("stated and met, a panel counts and says so; stated and short, it doesn't count", async () => {
    const [ok, short] = [read(await restate({ south: joined() })), read(await restate({ south: joined({ bottom: { to: "foundation", anchoredByCode: false } }) }))];
    const south = (r: typeof ok) => r.lines.find((l) => l.id === "S")!;
    expect(south(ok).providedFt).toBeGreaterThan(0);
    expect(south(ok).panels[0]!.standing.notVerified.join()).not.toMatch(/R602.10.8/);
    expect(south(short).providedFt).toBe(0);
    expect(short.findings.some((f) => f.code === "panel-details" && /anchorage to the foundation/.test(f.message))).toBe(true);
    expect(read(house).lines[0]!.panels[0]!.standing.notVerified.join()).toMatch(/R602.10.8.*R602.10.9/);
  });
});
const errors = (m: ModelState) => read(m).findings.filter((f) => f.severity === "error").map((f) => f.code);

describe("a house's braced wall lines", () => {
  it("counts the pieces between openings: 6 ft, 3.5 ft at 36 in of credit, 13.5 ft", () => {
    const s = read(house).lines.find((l) => l.id === "S")!;
    expect(s.panels.map((p) => Math.round(p.creditMm / 25.4))).toEqual([72, 36, 162]);
    expect([s.providedFt.toFixed(2), s.requiredFt, s.spacingMm! / 304.8, s.status]).toEqual(["22.50", 10, 24, "ok"]);
    expect(read(house)).toMatchObject({ complete: true });
  });
  it("comes up short when the need passes it, with the clause", async () => {
    const m = await restate({ south: { gypsumInside: false, blocked: false } });
    expect(read(m).lines[0]).toMatchObject({ requiredFt: 28, status: "short" });
    expect(read(m).findings.find((f) => f.code === "short")?.message).toMatch(/22.50 ft of bracing, 28.00 ft needed \(wind\)/);
  });
  it("needs 48 in even where the table asks for less", async () => { expect(read(await restate({ south: { wind: { ft: 2, spacingFt: 30, source } } })).lines[0]).toMatchObject({ requiredFt: 4, governs: "minimum" }); });
  it("follows the walls: a wider window, and a line moved past the spacing its length was read for", async () => {
    const wide = apply(house, [{ type: "set_opening_size", elementIds: [id.window!], widthMm: 7 * 304.8 } as Command]);
    expect(read(wide).lines[0]!.panels.map((p) => Math.round(p.lengthMm / 304.8 * 10) / 10)).toEqual([4.5, 2, 13.5]);
    const far = await restate({ south: { wind: { ft: 10, spacingFt: 20, source } } });
    expect(errors(far)).toEqual(["wind-length-stale"]);
    expect(read(far).lines[0]).toMatchObject({ requiredFt: null, status: "not_worked_out" });
  });
  it("panels the engineer names: too far from an end, too far apart, too few, or cut by an opening", async () => {
    const panels = (...p: [number, number][]) => ({ walls: [{ wall: id.south!, method: "WSP", panels: p.map(([from, to]) => ({ from, to })) }], wind: { ft: 4, spacingFt: 30, source } });
    expect(errors(await restate({ south: panels([0, 4], [26, 30]) }))).toEqual(["panel-gap"]);
    expect(errors(await restate({ south: panels([0, 4], [16.5, 19]) }))).toEqual(["panel-count", "end-distance"]);
    // One solid stretch holds two 4 ft panels at 8 ft long, not at 7.9 ft.
    const solid = async (to: number) => errors(await restate({ south: { ...panels(), walls: [{ wall: id.north!, method: "WSP", panels: [{ from: 10, to }] }] } }));
    expect((await solid(17.9)).filter((c) => c === "panel-count")).toHaveLength(1);
    expect((await solid(18)).filter((c) => c === "panel-count")).toHaveLength(0);
    expect(errors(await restate({ south: panels([0, 4], [4, 9], [20, 30]) }))).toEqual(["panel-opening"]);
  });
  it("SDC D wants a panel at each end, or a stated corner for WSP, and takes the greater of the two tables", async () => {
    const d = { seismic: { sdc: "D1" as const, source } };
    const seismic = { ft: 12, lineLengthFt: 30, source };
    const inset = { walls: [{ wall: id.south!, method: "WSP", panels: [{ from: 2, to: 6 }, { from: 16.5, to: 30 }] }], wind: { ft: 10, spacingFt: 30, source }, seismic };
    const s = (m: ModelState) => read(m).findings.filter((f) => f.line === "S" && f.severity === "error").map((f) => f.code);
    expect(s(await restate({ basis: d, south: inset }))).toEqual(["end-panel"]);
    const held = await restate({ basis: d, south: { ...inset, ends: { as: "hold_down", source } } });
    expect(s(held)).toEqual([]);
    expect(read(held).lines[0]).toMatchObject({ seismicFt: 12, windFt: 10, requiredFt: 12, governs: "seismic" });
    expect(s(await restate({ basis: d }))).toContain("seismic-length");
  });
  it("two walls 7 ft apart are one line only with a third of the length on each side", async () => {
    const jog = await run(house, (ctx) => { id.jog = building.wall(ctx, { level: id.level!, from: at(20, 7), to: at(24, 7), thickness: inch(5.5), height: ft(8) }); });
    const both = (ftNeeded: number) => ({ walls: [{ wall: id.south!, method: "WSP" }, { wall: id.jog!, method: "WSP" }], wind: { ft: ftNeeded, spacingFt: 30, source } });
    expect(errors(await restate({ south: both(15) }, jog))).toEqual(["one-side"]);
    expect(errors(await restate({ south: both(12) }, jog))).toEqual([]);
  });
  it("refuses what R602.10 doesn't cover, by name", async () => {
    for (const [basis, code] of [[{ wind: { mph: 140, exposure: "B", source } }, "wind-scope"], [{ seismic: { sdc: "E", source } }, "sdc-scope"], [{ veneer: { kind: "above", source }, dwelling: { kind: "townhouse", source }, seismic: { sdc: "D1", source } }, "veneer-scope"]] as [Partial<WallBracingBasis>, string][]) {
      const m = await restate({ basis });
      expect(errors(m)).toContain(code);
      expect(read(m).lines.every((l) => l.requiredFt === null)).toBe(true);
    }
    expect(read(await restate({ south: { walls: [{ wall: id.south!, method: "XYZ" }] } })).findings.find((f) => f.code === "method")?.message).toMatch(/XYZ is not a bracing method/);
    expect(errors(await restate({ drop: "N" }))).toEqual(["one-line"]);
  });
  it("in SDC D1, lines 30 ft apart need a single room of 900 sq ft at most stated between them", async () => {
    const seismic = { ft: 5, lineLengthFt: 30, source };
    const at = async (wideRooms?: WallBracingBasis["wideRooms"], sdc: "C" | "D1" = "D1") => {
      const s = spec({ basis: { seismic: { sdc, source }, dead: { wallPsf: 14, roofPsf: 15, source }, ...(wideRooms ? { wideRooms } : {}) } });
      return read(await run(house, (ctx) => { structural.wallBracing(ctx, { ...s, lines: s.lines.map((l) => ({ ...l, seismic })), id: id.set! }); }));
    };
    const rooms = (r: ReturnType<typeof read>) => r.findings.filter((f) => f.code === "spacing-room").map((f) => f.line);
    // W and E are 30 ft apart; S and N are 24 ft apart and need nothing said.
    const bare = await at();
    expect(rooms(bare)).toEqual(["W", "E"]);
    expect(bare.lines.find((l) => l.id === "W")).toMatchObject({ requiredFt: null, status: "not_worked_out" });
    const room = (areaSqFt: number, lines: [string, string] = ["E", "W"]) => ({ lines, areaSqFt, source });
    const stated = await at([room(720)]);
    expect(stated.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(stated.lines.find((l) => l.id === "W")!.requiredFt).toBeGreaterThan(0);
    expect(rooms(await at([room(900)]))).toEqual([]);
    expect(rooms(await at([room(720), room(901, ["W", "E"])]))).toEqual(["W", "E"]);
    expect(rooms(await at([room(720, ["W", "W"])]))).toEqual(["W", "E"]);
    expect(rooms(await at([room(901)]))).toEqual(["W", "E"]);
    expect(rooms(await at([room(720, ["S", "W"])]))).toEqual(["W", "E"]);
    expect(rooms(await at(undefined, "C"))).toEqual([]);
    expect((await at([room(720), room(500, ["S", "N"])])).findings.map((f) => f.code)).toContain("wide-rooms");
  });
  it("outside the tables with every line designed in a lateral system: said, and no longer an error of its own", async () => {
    const lateral = { designed: { lateral: "nothing", source } };
    const all = async (over: Partial<WallBracingLine>) => {
      const s = spec({ basis: { wind: { mph: 150, exposure: "B", source } } });
      return read(await run(house, (ctx) => { structural.wallBracing(ctx, { ...s, lines: s.lines.map((l) => ({ ...l, ...(l.id === "S" ? { ...lateral, ...over } : lateral) })), id: id.set! }); }));
    };
    const scope = (r: ReturnType<typeof read>) => r.findings.find((f) => f.code === "wind-scope")!;
    const every = await all({});
    expect(scope(every)).toMatchObject({ severity: "info", message: expect.stringMatching(/Every line here names a lateral system/) });
    // The design itself is still looked at: this one names a system that isn't there.
    expect([every.complete, every.findings.filter((f) => f.severity === "error").map((f) => f.code)]).toEqual([false, Array(4).fill("design-missing")]);
    // One line braced by the tables, or designed where nothing here can check it, and it is an error again.
    const one = await all({ designed: { source } });
    expect(scope(one)).toMatchObject({ severity: "error", message: expect.stringMatching(/nothing here checks it: S$/) });
  });
  it("runs only under a confirmed IRC 2021", async () => {
    const wrong = { ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([k]) => k !== "det-irc")) } as ModelState;
    expect(errors(wrong)).toEqual(["code-of-record"]);
    expect(errors(apply(wrong, [irc("2024")]))).toEqual(["code-of-record"]);
    expect(read(apply(wrong, [irc("2024")])).lines.every((l) => l.status === "not_worked_out")).toBe(true);
  });
  it("draws its story's plan only, and prints a schedule that says short", async () => {
    const set = house.elements[id.set!]!;
    const plan = (levelId: string) => WALL_BRACING_PLAN_GRAPHICS.planGraphics(set, { elements: house.elements, levelId, detail: "fine" } as unknown as Parameters<typeof WALL_BRACING_PLAN_GRAPHICS.planGraphics>[1]);
    expect((plan(id.level!) ?? []).filter((g) => g.form === "line" && g.pen === "wide")).toHaveLength(6);
    expect(plan("other")).toEqual([]);
    const sheet = wallBracingSheetSpec(await restate({ south: { gypsumInside: false, blocked: false } }), { subjectId: id.set! } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.title).toMatch(/1 LINES SHORT/);
    const [, lines] = sheet.sections ?? [];
    expect(lines?.rows[0]).toEqual(["S", "L1", "30'-0\"", "24'-0\"", "28'-0\"", "wind", "22'-6\"", "SHORT"]);
  });
  it("says what is short in the model's own units", async () => {
    const short = await restate({ south: { gypsumInside: false, blocked: false } });
    const said = (m: ModelState) => read(m).findings.map((f) => f.message).join();
    expect(said(short)).toMatch(/22.50 ft of bracing, 28.00 ft needed/);
    expect(said(apply(short, [{ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command]))).toMatch(/6\D858 mm of bracing, 8\D534 mm needed/);
  });
});

describe("corners and hold-downs in SDC D, R602.10.2.2.1", () => {
  const d = { seismic: { sdc: "D1" as const, source } };
  const inset = (ends: WallBracingLine["ends"]) => ({ walls: [{ wall: id.south!, method: "WSP", panels: [{ from: 2, to: 6 }, { from: 16.5, to: 30 }] }], seismic: { ft: 12, lineLengthFt: 30, source }, ends });
  const south = (m: ModelState) => read(m).findings.filter((f) => f.line === "S" && f.severity !== "info").map((f) => `${f.severity}:${f.code}`);
  it("reads the 24 in panel each side of a corner from the walls", async () => {
    const m = await restate({ basis: d, south: inset({ as: "panel_each_side", source }) });
    expect(south(m)).toEqual([]);
    // A door 1 ft from the corner, round it on the west wall.
    const door = await run(m, (ctx) => { building.door(ctx, { wall: id.west!, along: ft(2.5), width: ft(3), height: inch(80) }); });
    expect(south(door)).toEqual(["error:corner-return"]);
    expect(read(door).findings.find((f) => f.code === "corner-return")?.message).toMatch(/6.0 ft of full-height wall on this side and 1.0 ft round it/);
  });
  it("holds a stated hold-down to 1,800 lb", async () => {
    const held = async (holdDownLb?: number) => south(await restate({ basis: d, south: inset({ as: "hold_down", source, ...(holdDownLb ? { holdDownLb } : {}) }) }));
    expect([await held(), await held(1799), await held(1800)]).toEqual([["warning:end-hold-down"], ["error:end-hold-down"], []]);
  });
  it("points first-story veneer in SDC D at R602.10.6.5", async () => {
    const codes = async (over: Partial<WallBracingBasis>) => read(await restate({ basis: { ...over, veneer: { kind: "first_story", source } } })).findings.map((f) => f.code);
    expect(await codes(d)).toContain("veneer-first-story");
    expect(await codes({})).not.toContain("veneer-first-story");
  });
});
