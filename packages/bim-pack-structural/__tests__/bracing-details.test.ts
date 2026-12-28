/**
 * @jest-environment node
 *
 * The rest of what the figures of IRC 2021 R602.10.6 turn on, item by item:
 * studs and header beside the opening, strap, hold-downs and their anchors,
 * bolts, footing and support. Clauses R602.7.5, R602.10.6, R602.11.1, R403.1.6
 * as published by the ICC (codes.iccsafe.org), and the figures' notes as
 * building departments and a connector maker reprint them, read 2026-12-26.
 * Forces, spans and lengths a table or a maker would give are round test
 * numbers. A garage of 20 x 22 ft stands in for the model.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import {
  anchorRead, barNumber, FND_KEYS, FND_THICKNESS_KEY, panelConstructionSchema, panelDetails, SAMPLE_SAWN_VALUES, wallBracingOf, wallBracingValues,
  type AlternatePanelBasis, type BracingMethod, type DetailsInput, type PanelConstruction, type WallBracingBasis, type WallBracingLine, type WallBracingStory,
} from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const source = "test source";
const anchor = { allowableLb: 3500, calcEdgeIn: 5, calcEmbedIn: 8, edgeIn: 5, embedIn: 8, source: "test anchor calculation" };

/** Every item of every figure at the least the code asks. */
const BUILT: PanelConstruction = {
  id: "B", source,
  sheathing: { material: "wood_structural_panel", thicknessIn: 0.4375, faces: 1, overHeader: true, wholeLine: true },
  fasteners: { name: "8d common", eightPenny: true, edgeIn: 3, fieldIn: 3, headerGridIn: 3 },
  header: { material: "wood", widthIn: 3, depthIn: 11.25, overPanels: true, kingNails: 6, topPlateRows: 2, topPlateIn: 3 },
  posts: { size: "2x6", atOpening: 2, atEnd: 2 },
  bolts: { count: 2, diameterIn: 0.625, washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.229 }, fromEndIn: 6 },
  foundation: { on: "concrete", continuous: true, widthIn: 12, depthIn: 12, topBar: 4, bottomBar: 4, lapIn: 15 },
  smallHoldDownLb: 1000,
  details: {
    header: { by: "table", widthIn: 3, depthIn: 11.25, spanFt: 16, jacks: 1, kings: 1, mph: 115, exposure: "B", source },
    studs: { jacks: 1, kings: 1, bearing: "jacks" },
    strap: { face: "opposite_sheathing", joins: "header_to_jack", eachSideOfOpening: true, onHeaderIn: 9, onJackIn: 12, least: { onHeaderIn: 9, onJackIn: 12, source } },
    holdDowns: { at: "both_ends", on: "end_posts", device: "embedded_strap", leastPostIn: 3, anchor, farAnchor: { ...anchor, allowableLb: 1000 } },
    bolts: { embedIn: 7, inPlate: "middle_third" },
    support: { on: "foundation", offset: "none" },
  },
};
const ALT: AlternatePanelBasis = {
  headerFt: 8, garageDoor: true, holdDown: { needLb: 3500, wallFt: 9, haveLb: 3500, source },
  strap: { needLb: 1000, openingFt: 16, wallFt: 9, ponyFt: 2, haveLb: 1000, source, mph: 115, exposure: "B", studs: "2x6" },
};
/** A copy with the thing at a path changed, or left out. */
type Json = Record<string, unknown>;
const at = <T,>(from: T, path: string, value?: unknown): T => {
  const copy = JSON.parse(JSON.stringify(from)) as Json;
  const keys = path.split(".");
  const last = keys.pop()!;
  const parent = keys.reduce((o, k) => o[k] as Json, copy);
  if (!(last in parent) && value === undefined) throw new Error(`${path} isn't there`);
  if (value === undefined) delete parent[last]; else parent[last] = value;
  return copy as T;
};

// ------------------------------------------------------------------ the rules alone

const read0 = (a: typeof anchor | undefined): DetailsInput["anchor"] => (a ? { lb: a.allowableLb, text: a.source, from: "stated", geometry: a } : { lb: null, text: "unresolved", from: null, geometry: null });
const input = (over: Partial<DetailsInput> = {}): DetailsInput => {
  const stated = over.stated ?? BUILT;
  const h = stated.details?.holdDowns;
  return {
    method: "PFH", alternate: ALT, framed: null, basis: { wind: { mph: 115, exposure: "B", source } }, stories: 1, strict: false, openingFt: 16, lengthIn: 24, layout: "double", footing: null, over: null,
    anchor: read0(h?.anchor as typeof anchor | undefined), farAnchor: read0(h?.farAnchor as typeof anchor | undefined), ...over, stated,
  };
};
const bad = (over: Partial<DetailsInput> = {}) => panelDetails(input(over)).filter((c) => c.status !== "met").map((c) => `${c.key}:${c.status}`);
const FRAMED = { header: { widthIn: 3, depthIn: 11.25, label: "2-2x12" }, studSize: "2x6", studSpacingIn: 16, atOpening: 2, jacks: 1, kings: 1, jacksBear: true, headerDesign: null };

describe("the least of each figure, and one step under it", () => {
  it("the least passes for every method, and an ordinary panel has none of these items", () => {
    expect((["ABW", "PFH", "PFG", "CS-PF", "CS-G"] as const).map((method) => bad({ method }))).toEqual([[], [], [], [], []]);
    expect(bad({ layout: "single" })).toEqual([]);
    expect(panelDetails(input({ method: "WSP" }))).toEqual([]);
  });
  it.each<[string, string, unknown, string[]]>([
    // R602.7.5 and Tables R602.7(1) and R602.7.5: what the reading was for.
    ["a header read for 15.9 ft", "details.header.spanFt", 15.9, ["header-span:not_met"]],
    ["a header read for another size", "details.header.depthIn", 9.25, ["header-size:not_met"]],
    ["a reading of two jacks, one there", "details.header.jacks", 2, ["jacks:not_met"]],
    ["a reading of two full-height studs, one there", "details.header.kings", 2, ["kings:not_met"]],
    ["studs read for 110 mph", "details.header.mph", 110, ["stud-wind:not_met"]],
    ["a header on a framing anchor", "details.studs.bearing", "framing_anchor", ["jack-bearing:not_met"]],
    ["studs that don't add up to the post", "posts.atOpening", 3, ["stud-sum:not_met"]],
    // The strap, by its figure and Table R602.10.6.4.
    ["a strap on the sheathed face", "details.strap.face", "same_as_sheathing", ["strap-face:not_met"]],
    ["sheathing on both faces", "sheathing.faces", 2, ["strap-face:not_met"]],
    ["a strap that isn't on the jack", "details.strap.joins", "other", ["strap-joins:not_met"]],
    ["a strap at one side of the opening", "details.strap.eachSideOfOpening", false, ["strap-joins:not_met"]],
    ["a strap 8.9 in up the header", "details.strap.onHeaderIn", 8.9, ["strap-length:not_met"]],
    ["a strap 11.9 in down the jack", "details.strap.onJackIn", 11.9, ["strap-length:not_met"]],
    ["a strap longer than the header is deep", "details.strap.onHeaderIn", 11.5, ["strap-length:not_met"]],
    // The hold-down's way to the ground.
    ["hold-downs at one end", "details.holdDowns.at", "one_end", ["hold-down-ends:not_met"]],
    ["hold-downs on other studs", "details.holdDowns.on", "other_studs", ["hold-down-post:not_met"]],
    ["a bolted hold-down", "details.holdDowns.device", "bolted", ["hold-down-device:not_met"]],
    // Two 1-1/2 in studs are 3 in.
    ["a device read for a 3-1/2 in post", "details.holdDowns.leastPostIn", 3.5, ["hold-down-into:not_met"]],
    ["a 3,499 lb anchor", "details.holdDowns.anchor.allowableLb", 3499, ["anchor:not_met"]],
    ["an anchor nearer the edge than its calculation", "details.holdDowns.anchor.edgeIn", 4.9, ["anchor-place:not_met"]],
    ["an anchor less deep than its calculation", "details.holdDowns.anchor.embedIn", 7.9, ["anchor-place:not_met"]],
    // R403.1.6.
    ["bolts 6.9 in deep", "details.bolts.embedIn", 6.9, ["bolt-embedment:not_met"]],
    ["bolts off the plate's middle", "details.bolts.inPlate", "outside_middle_third", ["bolt-plate:not_met"]],
    // 7 x 5/8 in = 4.375 in.
    ["bolts 4.3 in from the ends", "bolts.fromEndIn", 4.3, ["bolt-ends:not_met"]],
    ["bolts 12.1 in from the ends", "bolts.fromEndIn", 12.1, ["bolt-ends:not_met", "bolt-spacing:not_met"]],
    ["a cantilevered panel", "details.support.offset", "cantilever", ["support-line:not_met"]],
    ["a panel set back from its support", "details.support.offset", "setback", ["support-line:not_met"]],
    ["a raised wood floor", "details.support.on", "raised_floor", ["support:not_met"]],
    ["a stem that is a floor in one place", "foundation.on", "floor", ["support:not_met"]],
  ])("PFH with %s", (_n, path, value, expected) => { expect(bad({ stated: at(BUILT, path, value) })).toEqual(expected); });
  it("a faster wind or a rougher exposure than the readings were for, and other studs", () => {
    const wind = (mph: number, exposure: "B" | "C") => bad({ basis: { wind: { mph, exposure, source } } });
    expect([wind(116, "B"), wind(115, "C"), wind(100, "B")]).toEqual([["stud-wind:not_met", "strap-read:not_met"], ["stud-wind:not_met", "strap-read:not_met"], []]);
    expect(bad({ alternate: at(ALT, "strap.studs", "2x4") })).toEqual(["strap-read:not_met"]);
    for (const key of ["mph", "exposure", "studs"]) expect(bad({ alternate: at(ALT, `strap.${key}`) })).toEqual(["strap-read:missing"]);
  });
  it("one leg wants the far post's anchor too, 1,000 lb of it", () => {
    const far = (allowableLb: number) => at(BUILT, "details.holdDowns.farAnchor.allowableLb", allowableLb);
    expect([bad({ layout: "single", stated: far(999) }), bad({ layout: "double", stated: far(999) }), bad({ layout: "single", stated: at(BUILT, "details.holdDowns.farAnchor") })]).toEqual([["far-anchor:not_met"], [], ["far-anchor:missing"]]);
  });
  it("one bolt in a leg stands clear of both ends", () => {
    const one = (fromEndIn: number, lengthIn: number) => bad({ lengthIn, stated: at(at(BUILT, "bolts.count", 1), "bolts.fromEndIn", fromEndIn) });
    // 16 in leg: 12 in from one end leaves 4 in at the other, under 7 x 5/8 = 4.375.
    expect([one(12, 24), one(12, 16), one(11.6, 16)]).toEqual([[], ["bolt-ends:not_met"], []]);
  });
  it("bolts are 6 ft apart at most, 4 ft over two stories in SDC D (R403.1.6, R403.1.6.1)", () => {
    // (84 - 2 x 6) / 1 = 72 in; (60 - 12) = 48 in.
    const apart = (lengthIn: number, strict = false, stories = 1) => bad({ method: "CS-PF", lengthIn, strict, stories });
    expect([apart(84), apart(85), apart(60, true, 3), apart(61, true, 3), apart(61, true, 2)]).toEqual([[], ["bolt-spacing:not_met"], [], ["bolt-spacing:not_met"], []]);
  });
  it("a framing anchor may stand in for one jack, never for two, and not in a portal frame", () => {
    const hung = at(at(at(BUILT, "details.studs", { jacks: 0, kings: 1, bearing: "framing_anchor" }), "posts.atOpening", 1), "details.header.jacks", 1);
    expect([bad({ method: "CS-G", stated: hung }), bad({ method: "CS-G", stated: at(hung, "details.header.jacks", 2) })]).toEqual([[], ["jacks:not_met", "jack-bearing:not_met"]]);
    // Its one stud at the opening is thin for the hold-down as well.
    expect(bad({ stated: hung })).toEqual(["jacks:not_met", "jack-bearing:not_met", "hold-down-into:not_met"]);
  });
  it("nothing stated is missing, never met", () => {
    const none = panelDetails({ ...input({ layout: "single" }), stated: undefined, alternate: undefined, anchor: read0(undefined), farAnchor: read0(undefined) });
    expect(none.length).toBeGreaterThan(15);
    expect(none.every((c) => c.status === "missing")).toBe(true);
  });
});

describe("what a panel stands on", () => {
  const floor = (more?: object) => at(at(BUILT, "details.support", { on: "raised_floor", offset: "none", ...(more ? { floor: more } : {}) }), "foundation");
  it("only CS-PF goes over a raised wood floor, tied by lapped sheathing or by framing anchors", () => {
    const anchors = (count: number, eachWayLb: number) => ({ solePlateNailed: true, anchors: { count, eachWayLb, source } });
    const on = (more?: object) => bad({ method: "CS-PF", stated: floor(more) });
    expect([on({ solePlateNailed: true, lapIn: 9.25, lapNailIn: 3 }), on(anchors(2, 670))]).toEqual([[], []]);
    expect([on({ solePlateNailed: true, lapIn: 9, lapNailIn: 3 }), on({ solePlateNailed: true, lapIn: 9.25, lapNailIn: 4 }), on(anchors(1, 670)), on(anchors(2, 669))]).toEqual(Array(4).fill(["floor-tie:not_met"]));
    expect([on(), on({ solePlateNailed: false, lapIn: 9.25, lapNailIn: 3 })]).toEqual([["floor-tie:missing", "sole-plate:missing"], ["sole-plate:not_met"]]);
    for (const method of ["ABW", "PFH", "PFG"] as const) expect(bad({ method, stated: floor(anchors(2, 670)) })).toContain("support:not_met");
  });
  it("a wall of a lower story under it isn't its foundation, whatever is stated", () => {
    const row = panelDetails(input({ over: "cripple-1" })).find((c) => c.key === "support");
    expect(row).toMatchObject({ status: "not_met", from: "model", have: "wall cripple-1 of a lower story" });
  });
});

describe("the model outranks what is stated, and the two must agree", () => {
  const framed = (over: object) => panelDetails(input({ framed: { ...FRAMED, ...over } })).filter((c) => c.status !== "met").map((c) => [c.key, c.from, c.have]);
  it("jacks, kings, bearing and the header's design", () => {
    expect(framed({})).toEqual([]);
    expect(panelDetails(input({ framed: FRAMED })).filter((c) => c.from === "model").map((c) => c.key)).toEqual(["jacks", "kings", "jack-bearing"]);
    expect(framed({ jacks: 2 })).toEqual([["jacks", "model", "2, stated as 1"]]);
    expect(framed({ kings: 0 })).toEqual([["kings", "model", "0, stated as 1"]]);
    expect(framed({ jacksBear: false })).toEqual([["jack-bearing", "model", "no jacks drawn up to it"]]);
    expect(framed({ headerDesign: { ok: false, text: "out of date: run it again" } })).toEqual([["header-design", "model", "out of date: run it again"]]);
  });
  it("an anchor stated farther from the edge than the footing drawn has room for", () => {
    const footing = { ids: ["f"], widthIn: 12, depthIn: 12, topBar: 4, bottomBar: 4, underPanel: true, underOpening: true, edgeIn: 4 };
    expect(panelDetails(input({ footing })).filter((c) => c.status !== "met").map((c) => [c.key, c.from])).toEqual([["anchor-place", "model"]]);
    expect(panelDetails(input({ footing: { ...footing, edgeIn: 6 } })).filter((c) => c.status !== "met")).toEqual([]);
  });
  it("bar numbers are read as a type writes them; words with none give none", () => {
    expect(["#4", "(1) #4 CONT.", "(2) No. 5 T&B, #3 @ 12", "4 bars", "", null].map(barNumber)).toEqual([4, 4, 3, null, null, null]);
  });
  it("bad numbers are refused where they come in", () => {
    for (const [path, value] of [["details.header.spanFt", -1], ["details.bolts.embedIn", Number.NaN], ["details.holdDowns.anchor.allowableLb", "3500 lb"], ["details.strap.least.source", ""], ["details.studs.jacks", 1.5], ["details.extra", 1]] as const) {
      const c = at(BUILT, path, value);
      // JSON has no NaN: it is put back.
      if (Number.isNaN(value as number)) (c.details!.bolts as { embedIn: number }).embedIn = Number.NaN;
      expect(panelConstructionSchema.safeParse(c).success).toBe(false);
    }
    expect(panelConstructionSchema.safeParse(BUILT).success).toBe(true);
    // A construction stored before these existed still reads.
    expect(panelConstructionSchema.safeParse(at(BUILT, "details")).success).toBe(true);
  });
});

// ------------------------------------------------------------------ in a model

const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const apply = (model: ModelState, ...cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:details" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, ...output.batches);
}
const code = (key: string, edition: string) => ({
  type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: key.toUpperCase(), value: `${key.toUpperCase()} ${edition}`,
  inputs: [{ key: "instrument", value: key.toUpperCase() }, { key: "edition", value: edition }, { key: "source_reference", value: "test adoption record" }], reasoning: "test", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
}) as Command;

const BASIS: WallBracingBasis = { dwelling: { kind: "detached", source }, wind: { mph: 115, exposure: "B", source }, seismic: { sdc: "B", source }, veneer: { kind: "none", source }, dead: { wallPsf: 10, roofPsf: 15, source }, upliftPath: { text: "roof ties", source } };
const id: Record<string, string> = {};
let garage: ModelState;
const story = (over: Partial<WallBracingStory> = {}): WallBracingStory => ({ level: id.level!, supports: "roof", heightFt: 9, eaveToRidgeFt: 6, source, ...over });
type Item = WallBracingLine["walls"][number];
interface Stated { front?: Item[]; right?: Item[]; built?: PanelConstruction[]; basis?: Partial<WallBracingBasis>; stories?: WallBracingStory[]; more?: WallBracingLine[] }
const item = (wall: string, method: BracingMethod, built = "B", alternate: AlternatePanelBasis = ALT, panels?: Item["panels"]): Item => ({ wall: id[wall]!, method, construction: built, alternate, ...(panels ? { panels } : {}) });
/** The garage braced as stated: the front by portal frames, the rest by ordinary panels. */
const braced = (s: Stated = {}, m: ModelState = garage): ModelState => {
  const line = (name: string, direction: "x" | "y", walls: Item[], spacingFt: number): WallBracingLine => ({ id: name, direction, walls, wind: { ft: 4, spacingFt, source }, seismic: { ft: 4, lineLengthFt: 22, source }, gypsumInside: true, blocked: true, ends: { as: "hold_down", source }, minPanelIn: { in: 24, source } });
  const plain = (wall: string): Item => ({ wall: id[wall]!, method: s.front?.some((w) => w.method.startsWith("CS")) ? "CS-WSP" : "WSP" });
  const r = wallBracingValues({ basis: { ...BASIS, ...s.basis }, stories: s.stories ?? [story()], lines: [line("A", "x", s.front ?? [item("front", "PFH")], 22), line("B", "x", [plain("back")], 22), line("1", "y", [plain("left")], 20), line("2", "y", s.right ?? [plain("right")], 20), ...(s.more ?? [])], constructions: s.built ?? [BUILT] });
  if ("refused" in r) throw new Error(r.refused);
  return apply(m, { type: "set_element_values", elementIds: [id.set!], values: r.values } as Command);
};
const read = (m: ModelState) => wallBracingOf(m.elements, m.elements[id.set!]!)!;
const line = (m: ModelState, name = "A") => read(m).lines.find((l) => l.id === name)!;
const row = (m: ModelState, key: string, name = "A") => { const c = line(m, name).panels[0]!.checks.find((k) => k.key === key); return [c?.have, c?.from, c?.status]; };

beforeAll(async () => {
  const empty: ModelState = { modelId: "bracing-details", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  garage = apply(await run(empty, (ctx) => {
    id.level = building.level(ctx, { name: "Garage", elevation: ft(0) });
    const wall = (a: [number, number], b: [number, number]) => building.wall(ctx, { level: id.level!, from: { x: ft(a[0]), y: ft(a[1]) }, to: { x: ft(b[0]), y: ft(b[1]) }, thickness: inch(5.5), height: ft(9) });
    [id.front, id.back, id.left, id.right] = [wall([0, 0], [20, 0]), wall([0, 22], [20, 22]), wall([0, 0], [0, 22]), wall([20, 0], [20, 22])];
    id.door = building.wallOpening(ctx, { wall: id.front, along: ft(10), width: ft(16), height: ft(7), sill: ft(0) });
    id.side = building.wallOpening(ctx, { wall: id.right, along: ft(5.5), width: ft(3), height: ft(7), sill: ft(0) });
    const plain = (w: string) => ({ wall: w, method: "WSP" });
    id.set = structural.wallBracing(ctx, { basis: BASIS, stories: [story()], lines: [{ id: "A", direction: "x", walls: [plain(id.front)], gypsumInside: true, blocked: true }] });
  }), code("irc", "2021"), code("nds", "2018"));
}, 60_000);

/** Everything a method's figure asks, by the path it is stated at. */
const COMMON = ["sheathing", "fasteners", "bolts", "bolts.fromEndIn", "posts", "details", "details.header", "details.studs", "details.bolts", "details.support"];
const PORTAL = ["sheathing.overHeader", "fasteners.headerGridIn", "header", "details.strap"];
const HELD = ["foundation", "details.holdDowns", "details.holdDowns.anchor"];
const REQUIRED: [BracingMethod, readonly string[], readonly string[]][] = [
  ["PFH", [...COMMON, ...PORTAL, ...HELD], ["headerFt", "holdDown", "strap", "strap.mph", "strap.exposure", "strap.studs"]],
  ["PFG", [...COMMON, ...PORTAL], ["headerFt", "garageDoor", "strap", "strap.mph", "strap.exposure", "strap.studs"]],
  ["CS-PF", [...COMMON, ...PORTAL, "sheathing.wholeLine"], ["headerFt", "strap", "strap.mph", "strap.exposure", "strap.studs"]],
  ["CS-G", ["sheathing", "fasteners", "sheathing.wholeLine", "header", "details", "details.header", "details.studs"], ["garageDoor"]],
];

describe("a panel counts only with every item its figure asks for: each taken out alone", () => {
  // A 9 ft wall's CS-G panel is 27 in at least: the 24 in legs are short, so it has its own opening.
  const wide = () => apply(garage, { type: "set_opening_size", elementIds: [id.door], widthMm: 15 * 304.8 } as Command);
  const provided = (method: BracingMethod, built: PanelConstruction, alternate: AlternatePanelBasis) => line(braced({ front: [item("front", method, "B", alternate)], built: [built] }, method === "CS-G" ? wide() : garage)).providedFt;
  it.each(REQUIRED)("%s", (method, stated, forces) => {
    // Two legs: 4 ft each by PFH; 24 in x 1.5 = 3 ft each by PFG and CS-PF; 30 in each by CS-G.
    expect(provided(method, BUILT, ALT)).toBeCloseTo({ PFH: 8, PFG: 6, "CS-PF": 6, "CS-G": 5 }[method as "PFH"]!, 6);
    for (const path of stated) expect([path, provided(method, at(BUILT, path), ALT)]).toEqual([path, 0]);
    for (const path of forces) expect([path, provided(method, BUILT, at(ALT, path))]).toEqual([path, 0]);
  });
  it("ABW, beside a door", () => {
    const abw = at(at(BUILT, "fasteners.edgeIn", 6), "details.holdDowns.device", "bolted");
    const got = (built: PanelConstruction, alternate: AlternatePanelBasis = ALT) => line(braced({ right: [item("right", "ABW", "B", alternate, [{ from: 0, to: 4 }])], built: [built] }), "2").providedFt;
    expect(got(abw)).toBeCloseTo(4, 6);
    for (const path of [...COMMON, ...HELD]) expect([path, got(at(abw, path))]).toEqual([path, 0]);
    expect(got(abw, at(ALT, "holdDown"))).toBe(0);
  });
  it("the finding names what is missing, for the model check", () => {
    const m = braced({ built: [at(BUILT, "details.holdDowns.anchor")] });
    expect(read(m).findings.filter((f) => f.code === "panel-details").map((f) => f.message)).toEqual([expect.stringMatching(/anchor in the concrete: unresolved: no calculation is named/)]);
    expect(line(m).panels[0]!.standing).toMatchObject({ geometry: "checked", detailing: "checked", capacity: "not_verified" });
  });
});

describe("the opening across from a leg", () => {
  // Panels only at the left leg: 0 to 2 ft. The right pier, 18 to 20 ft, is something else.
  const left = [{ from: 0, to: 2 }], right = [{ from: 18, to: 20 }];
  const single = (method: BracingMethod, other: Item[] = [], built = BUILT) => braced({ front: [item("front", method, "B", ALT, left), ...other], built: [built] });
  const pier = (method: string): Item => ({ wall: id.front!, method, panels: right });
  it("one PFH leg wants the smaller hold-down at the far post; two don't", () => {
    expect(line(single("PFH")).panels[0]!.checks.map((c) => c.key)).toEqual(expect.arrayContaining(["small-hold-down", "far-anchor"]));
    expect(line(braced()).panels[0]!.checks.map((c) => c.key)).not.toEqual(expect.arrayContaining(["small-hold-down"]));
    expect([line(single("PFH")).providedFt, line(single("PFH", [], at(BUILT, "smallHoldDownLb"))).providedFt, line(single("PFH", [], at(BUILT, "details.holdDowns.farAnchor"))).providedFt]).toEqual([expect.closeTo(4, 6), 0, 0]);
    // The pair needs neither.
    expect(line(braced({ built: [at(at(BUILT, "smallHoldDownLb"), "details.holdDowns.farAnchor")] })).providedFt).toBeCloseTo(8, 6);
  });
  it("one PFG or CS-PF leg wants a panel across the opening that counts", () => {
    expect(row(single("PFG"), "far-side")).toEqual(["no panel", "model", "not_met"]);
    expect(line(single("PFG")).providedFt).toBe(0);
    // 24 in is no WSP panel in a 9 ft wall.
    expect(row(single("PFG", [pier("WSP")]), "far-side")).toEqual(["WSP, not counted", "model", "not_met"]);
    expect(row(single("CS-PF", [pier("CS-WSP")]), "far-side")).toEqual(["CS-WSP, counted", "model", "met"]);
    expect(row(single("CS-PF", [pier("WSP")]), "far-side")[2]).toBe("not_met");
  });
  it("a frame is a pair only while both legs count", () => {
    const m = braced();
    expect(line(m).panels.map((p) => p.counted)).toEqual([true, true]);
    // 14.4 in at the right is no leg: the left one is alone, and is asked for its far post.
    const off = braced({ front: [item("front", "PFH", "B", ALT, [{ from: 0, to: 2 }, { from: 18, to: 19.2 }])] });
    expect(line(off).panels.map((p) => [p.counted, p.checks.some((c) => c.key === "far-anchor")])).toEqual([[true, true], [false, false]]);
  });
  it("a leg that falls takes the leg leaning on it along", () => {
    // Two doors: 6 to 10 ft and 12 to 16 ft, a leg at 4 to 6 ft and one between them. Nothing braced past the second.
    const two = apply(garage, { type: "set_opening_size", elementIds: [id.door], widthMm: 4 * 304.8 } as Command);
    const door = two.elements[id.door!]!;
    if (door.kind !== "opening") throw new Error("no door");
    const both = { ...two, elements: { ...two.elements, [door.id]: { ...door, offset: 8 * 304.8 }, door2: { ...door, id: "door2", offset: 14 * 304.8 } } } as ModelState;
    const wall = (past: Item[]) => line(braced({ front: [item("front", "CS-PF", "B", ALT, [{ from: 4, to: 6 }, { from: 10, to: 12 }]), ...past] }, both));
    const legs = (past: Item[]) => wall(past).panels.filter((p) => p.method === "CS-PF").map((p) => p.counted);
    expect(legs([{ wall: id.front!, method: "CS-WSP", panels: [{ from: 16, to: 20 }] }])).toEqual([true, true]);
    expect(legs([])).toEqual([false, false]);
    expect(wall([]).providedFt).toBe(0);
  });
  it("a portal opening is 2 ft wide at least", () => {
    const narrow = (w: number) => line(apply(braced({ built: [at(BUILT, "bolts.count", 3)] }), { type: "set_opening_size", elementIds: [id.door], widthMm: w * 304.8 } as Command)).panels[0]!;
    expect([narrow(2).counted, narrow(1.9).counted, narrow(1.9).why]).toEqual([true, false, expect.stringMatching(/under the 2 ft/)]);
  });
});

describe("read from the framing and footings drawn", () => {
  const framedFront = (over: object = {}) => run(garage, (ctx) => { structural.frameWall(ctx, { wall: id.front!, id: "FRM", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x12", jacksPerSide: 1, kingsPerSide: 1, ...over }); });
  // Head at 7 ft + 11.25 in = 7.9375 ft.
  const framedAlt = at(ALT, "headerFt", 7.9375);
  const front = () => [item("front", "PFH", "B", framedAlt)];
  it("jacks, kings, header and bearing from the wall framing", async () => {
    const m = braced({ front: front() }, await framedFront());
    expect([row(m, "jacks"), row(m, "kings"), row(m, "jack-bearing"), line(m).providedFt]).toEqual([["1", "model", "met"], ["1", "model", "met"], ["its jack studs, as framed", "model", "met"], expect.closeTo(8, 6)]);
    expect(read(m).findings.filter((f) => f.code === "posts-drawn")).toHaveLength(2);
    const two = braced({ front: front() }, await framedFront({ jacksPerSide: 2 }));
    expect([row(two, "jacks"), line(two).providedFt]).toEqual([["2, stated as 1", "model", "not_met"], 0]);
    const shallow = braced({ front: front() }, await framedFront({ headerSize: "2-2x10" }));
    expect([row(shallow, "header-size")[2], line(shallow).providedFt]).toEqual(["not_met", 0]);
  });
  it("a header design in the model: current, then stale when the door grows", async () => {
    const loads = { plies: [2], value_sets: [SAMPLE_SAWN_VALUES], support: "simply_supported", dead_plf: 200, live_plf: 450, load_duration_factor: 1.15, self_weight: { density_pcf: 35 }, compression_edge: "continuously_braced", live_deflection_limit: 360, total_deflection_limit: 240 } as const;
    // The 3 ft side door: a 2-2x6 carries it with these sample loads.
    const m = await run(await run(garage, (ctx) => { structural.frameWall(ctx, { wall: id.right!, id: "FRM2", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x6", jacksPerSide: 1, kingsPerSide: 1 }); }), (ctx) => {
      structural.saveWoodDesign(ctx, structural.designWallHeader(ctx, { framing: "FRM2", opening: id.side!, ...loads }), { revision: "A", savedAt: "2026-12-26" });
    });
    const abw = at(at(at(at(BUILT, "fasteners.edgeIn", 6), "header.depthIn", 5.5), "details.header.depthIn", 5.5), "details.header.by", "design");
    const set = braced({ right: [item("right", "ABW", "B", at(ALT, "headerFt"))], built: [abw] }, m);
    expect([row(set, "header-design", "2"), line(set, "2").panels[0]!.creditMm / 304.8]).toEqual([["2-2x6, current", "model", "met"], expect.closeTo(4, 6)]);
    const grown = apply(set, { type: "set_opening_size", elementIds: [id.side], widthMm: 3.2 * 304.8 } as Command);
    expect(row(grown, "header-design", "2")).toEqual(["out of date: run it again", "model", "not_met"]);
  });
  const strip = (elementId: string, from: number, to: number, widthIn = 12, top = "(1) #4 CONT.") => ({ type: "create_element", elementId, levelId: id.level, kind: "component", category: "footing", classId: "struct.footing", placement: { kind: "point", position: { x: ((from + to) / 2) * 304.8, y: 0 } }, size: { widthMm: (to - from) * 304.8, depthMm: widthIn * 25.4 }, values: { [FND_THICKNESS_KEY]: 304.8, [FND_KEYS.topReinf]: top, [FND_KEYS.bottomReinf]: "(1) #4 CONT." } }) as Command;
  it("the footing under the panel and the door, its bars, and what the stated one says", () => {
    const on = (...cmds: Command[]) => braced({}, apply(garage, ...cmds));
    const whole = on(strip("f", -1, 21));
    expect([row(whole, "footing"), row(whole, "bars"), line(whole).providedFt]).toEqual([["12 x 12 in", "model", "met"], ["No. 4 top, No. 4 bottom, 15 in lap", "model", "met"], expect.closeTo(8, 6)]);
    expect(row(on(strip("f", -1, 21, 16)), "footing")).toEqual(["16 x 12 in, stated as 12 x 12", "model", "not_met"]);
    expect(row(on(strip("f", -1, 21, 12, "(1) #3 CONT.")), "bars")[2]).toBe("not_met");
    const gap = on(strip("f", -1, 3), strip("g", 17, 21));
    expect([row(gap, "footing"), line(gap).providedFt]).toEqual([["none drawn under the opening", "model", "not_met"], 0]);
    // No footing drawn: what is stated stands, and says so.
    expect(row(braced(), "footing")).toEqual(["12 x 12 in", "stated", "met"]);
    expect(read(whole).dependsOn).toContain("f");
  });
});

describe("exclusions and stories", () => {
  it("over a cripple wall PFH doesn't count, and the line can only be handed to a design", async () => {
    let low = "", under = "";
    const m = await run(garage, (ctx) => { low = building.level(ctx, { name: "Crawl", elevation: ft(-3) }); under = building.wall(ctx, { level: low, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(3) }); });
    const more: WallBracingLine[] = [{ id: "low", direction: "x", walls: [{ wall: under, method: "WSP" }], gypsumInside: true, blocked: true }];
    const set = braced({ more, stories: [story(), story({ level: low, cripple: { asStory: false, interiorUnsupported: false, continuousFoundation: true } })] }, m);
    expect([row(set, "support"), line(set).providedFt]).toEqual([[`wall ${under} of a lower story`, "model", "not_met"], 0]);
    // The rule isn't stretched: the line goes to a shear wall design, and one that isn't there is refused.
    const { settings } = read(set);
    const r = wallBracingValues({ ...settings, basis: settings.basis!, lines: settings.lines.map((l) => (l.id === "A" ? { ...l, designed: { lateral: "no-such-system", source } } : l)) });
    if ("refused" in r) throw new Error(r.refused);
    const given = apply(set, { type: "set_element_values", elementIds: [id.set!], values: r.values } as Command);
    expect([line(given).status, line(given).providedFt, read(given).findings.some((f) => f.code === "design-missing")]).toEqual(["engineered", 0, true]);
  });
  it("a townhouse in SDC C takes the larger washer of R602.11.1; a detached house there doesn't", () => {
    const small = at(BUILT, "bolts.washer", { widthIn: 2, lengthIn: 2, thicknessIn: 0.1875 });
    const got = (kind: "detached" | "townhouse", sdc: "B" | "C" | "D1") => row(braced({ built: [small], basis: { dwelling: { kind, source }, seismic: { sdc, source } } }), "washer")[2];
    expect([got("detached", "C"), got("townhouse", "B"), got("townhouse", "C"), got("detached", "D1")]).toEqual(["met", "met", "not_met", "not_met"]);
  });
  it("says connections and supports are not covered, and gives them no pass", () => {
    const p = line(braced()).panels[0]!;
    expect(p.standing.notVerified.join()).toMatch(/R602\.10\.8/);
    expect(p.checks.some((c) => /R602\.10\.8/.test(c.clause))).toBe(false);
  });
});

describe("an anchor read from a connector set", () => {
  it("is unresolved without the set, the connection, or a place at the panel's ends", () => {
    const got = anchorRead(garage.elements, { connectors: "nothing", connection: "HD1" }, [{ x: 0, y: 0 }], []);
    expect(got).toMatchObject({ lb: null, from: null, text: expect.stringMatching(/unresolved: the model has no connection HD1/) });
    expect(line(braced({ built: [at(BUILT, "details.holdDowns.anchor", { connectors: "nothing", connection: "HD1" })] })).providedFt).toBe(0);
  });
});
