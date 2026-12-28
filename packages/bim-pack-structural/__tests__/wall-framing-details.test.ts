/**
 * @jest-environment node
 *
 * The parts of a wall's framing that are there only when stated: corner and tee details, plate splices and their lap,
 * fixture backing and beam pockets. First the layout alone, by hand, on a 12 ft x 9 ft 2x6 wall (plates to 1.5 in. and
 * from 105 in.; studs at 16 in.); then through the script API, the model, a saved set and a play copy.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type FrameWallSpec, type ScriptContext } from "@permitzip/bim-script";
import { frameWall, FRAMING_KEYS, lumberOf, wallFramingOf, type FramingDetails, type FramingInput, type FramingMember, type FramingResult, type FramingSettings } from "../src";

installFirstPartyAddOns();

const IN = 25.4;
const SETTINGS: FramingSettings = {
  studSize: lumberOf("2x6"), studSpacingMm: 16 * IN, topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1,
  kingsPerSide: 1, sillPlies: 1, layoutFrom: "start", openings: {},
};
const frame = (details: FramingDetails, over: Partial<FramingInput> = {}) =>
  frameWall({ lengthMm: 144 * IN, heightMm: 108 * IN, thicknessMm: 5.5 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], settings: { ...SETTINGS, details }, ...over });
/** Along and up, in inches. */
const box = (m: FramingMember) => [m.u0, m.u1, m.z0, m.z1].map((v) => Math.round((v / IN) * 100) / 100);
const across = (m: FramingMember) => [m.v0, m.v1].map((v) => Math.round((v / IN) * 100) / 100);
const some = (r: FramingResult, start: string) => r.members.filter((m) => m.key.startsWith(start));
const codes = (r: FramingResult) => r.findings.map((f) => f.code);
const win = { id: "N1", type: "window", mark: "N1", centerMm: 72 * IN, widthMm: 48 * IN, heightMm: 48 * IN, sillMm: 36 * IN, sillDefaulted: false };

describe("corner and tee details", () => {
  // It meets a 2x6 wall at its end: it runs on 2.75 in., to 146.75, and that wall's framing is 5.5 in. of it.
  const end = { kind: "through", otherId: "W2", extendMm: 2.75 * IN, lapGapMm: 5.5 * IN } as const;

  it("lays a california corner's second stud flat on the inside face, 1.5 in. past the other wall", () => {
    const r = frame({ corner: "california" }, { end, sides: { end: -1, tees: {} } });
    const [flat, ...rest] = some(r, "corner-end");
    expect(rest).toEqual([]);
    expect(box(flat!)).toEqual([139.75, 145.25, 1.5, 105]);
    expect(across(flat!)).toEqual([-2.75, -1.25]);
    expect(codes(r)).toEqual([]);
  });

  it("says when a stated corner leaves nothing for the inside finish, and not when none was stated", () => {
    const three = frame({ corner: "three_stud" }, { end });
    expect(some(three, "corner-end")).toHaveLength(2);
    // Three studs are 4.5 in.; the wall behind them is 5.5.
    expect(three.findings.map((f) => f.message).join()).toMatch(/end 0'-4 1\/2" from the wall's end, behind W2's framing \(0'-5 1\/2" deep\)/);
    expect(codes(frame({ corner: "three_stud" }, { end: { ...end, lapGapMm: 3.5 * IN } }))).toEqual([]);
    expect(codes(frame({}, { end }))).toEqual([]);
  });

  const tee = (depthIn: number) => ({ tees: [{ otherId: "W3", atMm: 72 * IN, otherDepthMm: depthIn * IN, otherFramed: true }], sides: { tees: { W3: 1 as const } } });

  it("backs a tee with one flat stud, and says when it is no wider than the wall it backs", () => {
    const r = frame({ tee: "flat_stud" }, tee(3.5));
    const backing = some(r, "tee-W3");
    expect(backing.map(box)).toEqual([[69.25, 74.75, 1.5, 105]]);
    expect(across(backing[0]!)).toEqual([1.25, 2.75]);
    expect(codes(r)).toEqual([]);
    expect(codes(frame({ tee: "flat_stud" }, tee(5.5)))).toEqual(["tee-no-backing"]);
  });

  it("puts a ladder between the studs either side, and refuses one with no spacing", () => {
    const r = frame({ tee: "ladder", ladderSpacingMm: 24 * IN }, tee(3.5));
    // Studs at 64 and 80 in.: 14.5 in. between them. Four rows fit: the fifth would be at 121.5 in.
    expect(some(r, "tee-W3-block").map(box)).toEqual([25.5, 49.5, 73.5, 97.5].map((z) => [64.75, 79.25, z - 2.75, z + 2.75]));
    const none = frame({ tee: "ladder" }, tee(3.5));
    expect(codes(none)).toEqual(["ladder-spacing"]);
    expect(none.complete).toBe(false);
  });
});

describe("plate splices", () => {
  const splices = (lower: number[], upper: number[], bottom: number[] = [], lap: number | null = 48) => ({ splices: { ...(lap === null ? {} : { lapMm: lap * IN }), lower: lower.map((v) => v * IN), upper: upper.map((v) => v * IN), bottom: bottom.map((v) => v * IN) } });

  it("cuts each plate where stated and passes joints exactly the stated lap apart", () => {
    const r = frame(splices([48], [96], [100]));
    expect(some(r, "top-1").map((m) => [m.key, ...box(m).slice(0, 2)])).toEqual([["top-1", 0, 48], ["top-1-at-1219", 48, 144]]);
    expect(some(r, "top-2").map((m) => [m.key, ...box(m).slice(0, 2)])).toEqual([["top-2-start", 0, 96], ["top-2-start-at-2438", 96, 144]]);
    expect(some(r, "bottom").map((m) => box(m).slice(0, 2))).toEqual([[0, 100], [100, 144]]);
    expect(codes(r)).toEqual([]);
  });

  it("refuses joints nearer than the lap, a lap nobody stated, and a joint off its plate", () => {
    const near = frame(splices([48], [95]));
    expect(near.findings[0]!.message).toBe("The lower top plate's joint at 4'-0\" is 3'-11\" from the upper one's at 7'-11\", less than the stated 4'-0\" lap. Move one.");
    expect(near.complete).toBe(false);
    expect(codes(frame(splices([48], [], [], null)))).toEqual(["splice-no-lap"]);
    expect(codes(frame(splices([150], [])))).toEqual(["splice-off-plate"]);
    const one = frame(splices([48], [96]), { settings: { ...SETTINGS, topPlates: 1, details: splices([48], [96]) } });
    expect(codes(one)).toEqual(["splice-one-plate", "splice-off-plate"]);
  });

  it("measures the lap to the upper plate's break at a tee too", () => {
    // A 3.5 in. wall at 72: its upper plate laps in from 70.25 to 73.75.
    const tees = [{ otherId: "W3", atMm: 72 * IN, otherDepthMm: 3.5 * IN, otherFramed: true }];
    expect(codes(frame(splices([25], []), { tees }))).toEqual(["splice-short-lap"]);
    expect(codes(frame(splices([22], []), { tees }))).toEqual([]);
  });

  it("warns of a top plate spliced over an opening, and lets the bottom plate be", () => {
    const r = frame(splices([60], [130], [60]), { openings: [win] });
    expect(r.findings.map((f) => [f.code, f.subject, f.severity])).toEqual([["splice-over-opening", "splice:lower:1524", "warning"]]);
  });
});

describe("fixture backing", () => {
  const backing = (over: object = {}) => ({ backing: [{ id: "GB", fromMm: 30 * IN, toMm: 50 * IN, heightMm: 34 * IN, size: "2x8", side: "left", ...over } as const] });

  it("fills every bay it touches, flat against the stated face", () => {
    const r = frame(backing());
    const got = some(r, "backing-GB");
    expect(got.map(box)).toEqual([[16.75, 31.25], [32.75, 47.25], [48.75, 63.25]].map(([a, b]) => [a, b, 30.37, 37.63]));
    expect(across(got[0]!)).toEqual([1.25, 2.75]);
    expect(across(some(frame(backing({ side: "right" })), "backing-GB")[0]!)).toEqual([-2.75, -1.25]);
    expect(codes(r)).toEqual([]);
  });

  it("refuses what would cross an opening, a plate, the wall's end or other blocking", () => {
    const why = (r: FramingResult) => r.findings.filter((f) => f.code === "backing-refused").map((f) => f.message).join();
    expect(why(frame(backing({ heightMm: 50 * IN }), { openings: [win] }))).toMatch(/crosses the opening N1/);
    // Below the sill it is only more blocking between the cripples.
    expect(why(frame(backing({ heightMm: 20 * IN }), { openings: [win] }))).toBe("");
    expect(why(frame(backing({ heightMm: 104 * IN })))).toMatch(/is not between the plates/);
    expect(why(frame(backing({ toMm: 150 * IN })))).toMatch(/runs past the wall's framing/);
    expect(why(frame({ backing: [...backing().backing, { ...backing().backing[0]!, id: "SH", heightMm: 36 * IN }] }))).toMatch(/Backing SH .* overlaps other blocking/);
  });
});

describe("beam pockets and headers", () => {
  const pocket = (over: object = {}) => ({ pockets: [{ id: "B1", atMm: 56 * IN, widthMm: 3.5 * IN, depthMm: 9.25 * IN, bearingMm: 95.75 * IN, plies: 3, ...over }] });

  it("stands the stated studs under the beam and one each side of it", () => {
    const r = frame(pocket());
    // Three studs, 4.5 in. wide, about 56; the beam's top is at 105, under the plates.
    expect(some(r, "pocket-B1").map(box)).toEqual([[53.75, 55.25, 1.5, 95.75], [55.25, 56.75, 1.5, 95.75], [56.75, 58.25, 1.5, 95.75], [52.25, 53.75, 1.5, 105], [58.25, 59.75, 1.5, 105]]);
    expect(some(r, "top-1").map((m) => m.key)).toEqual(["top-1"]);
    expect(codes(r)).toEqual([]);
  });

  it("cuts the plates a deeper beam reaches, and says nothing ties them", () => {
    const one = frame(pocket({ bearingMm: 97 * IN })); // top at 106.25: the lower plate only
    expect(some(one, "top-1").map((m) => box(m).slice(0, 2))).toEqual([[0, 53.75], [58.25, 144]]);
    expect(some(one, "top-2")).toHaveLength(1);
    expect(one.findings.map((f) => f.message)).toEqual([expect.stringMatching(/cuts a top plate\. Detail the tie/)]);
    expect(some(frame(pocket({ bearingMm: 100 * IN })), "top-2")).toHaveLength(2);
  });

  it("refuses a pocket over an opening, on another's studs or on the plates, and warns of a narrow bearing", () => {
    expect(codes(frame(pocket(), { openings: [win] }))).toEqual(["pocket-at-opening"]);
    expect(codes(frame(pocket(), { settings: { ...SETTINGS, packs: [{ id: "P", atMm: 57 * IN, plies: 2 }], details: pocket() } }))).toEqual(["pocket-overlaps"]);
    expect(codes(frame(pocket({ bearingMm: 105 * IN })))).toEqual(["pocket-height"]);
    expect(codes(frame(pocket({ plies: 2 })))).toEqual(["pocket-narrow"]);
  });

  it("warns of a header with no jacks to bear on; in a non-bearing wall it only notes it", () => {
    const none = (bearing: "bearing" | "non_bearing") => frame({}, { openings: [win], settings: { ...SETTINGS, bearing, jacksPerSide: 0 } }).findings.map((f) => [f.code, f.severity]);
    expect(none("bearing")).toEqual([["header-no-bearing", "warning"]]);
    expect(none("non_bearing")).toEqual([["header-no-bearing", "info"]]);
    expect(codes(frame({}, { openings: [win] }))).toEqual([]);
  });
});

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "wall-details", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-details" }));
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of output.kind === "edits" ? output.batches : []) {
      const res = executeCommand(cur, cmd as Command);
      if (!res.ok) throw new Error(res.error.message);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
const BASE = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;
const DETAILS: Partial<FrameWallSpec> = {
  cornerDetail: "california", teeDetail: "ladder", ladderSpacing: inch(24), plateSplices: { lap: ft(4), lower: [ft(4)], upper: [ft(14)] },
  backing: [{ id: "Private-grab-bar", from: inch(30), to: inch(50), height: inch(34), size: "2x8", side: "left" }],
  beamPockets: [{ id: "Private-beam", at: inch(200), beamWidth: inch(3.5), beamDepth: inch(9.25), bearing: inch(95), plies: 3 }],
};
/** A 20 ft wall running through a corner at its end, with a 2x4 partition meeting it from the left at 10 ft. */
const house = (details: Partial<FrameWallSpec> = DETAILS) => run(empty(), (ctx) => {
  const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const wall = (id: string, a: [number, number], b: [number, number], t: number) => building.wall(ctx, { id, level, from: { x: ft(a[0]), y: ft(a[1]) }, to: { x: ft(b[0]), y: ft(b[1]) }, thickness: inch(t), height: ft(9) });
  wall("WA", [0, 0], [20, 0], 5.5); wall("WB", [20, 0], [20, 12], 5.5); wall("WC", [10, 0], [10, 12], 3.5);
  structural.frameWall(ctx, { wall: "WA-1", ...BASE, ...details, id: "FA" });
  structural.frameWall(ctx, { wall: "WB-1", ...BASE, id: "FB" });
  structural.frameWall(ctx, { wall: "WC-1", ...BASE, studSize: "2x4", id: "FC" });
});
const read = (m: ModelState) => wallFramingOf(m.elements, m.elements.FA!)!;

describe("stated details in a model", () => {
  it("puts them on the side the other walls are on, and keeps the ones a later call leaves out", async () => {
    const m = await house();
    const r = read(m);
    expect(r.findings).toEqual([]);
    const left = (key: string) => r.members.filter((x) => x.key.startsWith(key)).every((x) => x.v0 > 0);
    // Both walls run off to the left (up the plan).
    expect([left("corner-end"), left("tee-WC-1-block"), r.members.filter((x) => x.key.startsWith("tee-WC-1-block")).length]).toEqual([true, true, 4]);
    const right = read(await run(m, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["WC-1", "FC"], policy: "disconnect" } as Command);
      building.wall(ctx, { id: "WC", level: "L1", from: { x: ft(10), y: ft(-12) }, to: { x: ft(10), y: ft(0) }, thickness: inch(3.5), height: ft(9) });
      structural.frameWall(ctx, { wall: "WC-1", ...BASE, studSize: "2x4", id: "FC" });
    }));
    expect(right.members.filter((x) => x.key.startsWith("tee-WC-1-block")).every((x) => x.v1 < 0)).toBe(true);
    expect(right.signature).not.toBe(r.signature);
    const changed = await run(m, (ctx) => { structural.frameWall(ctx, { wall: "WA-1", backing: null }); });
    expect(read(changed).members.some((x) => x.key.startsWith("backing"))).toBe(false);
    expect(read(changed).members.some((x) => x.key.startsWith("pocket"))).toBe(true);
  });

  it("goes stale when a detail changes after it is saved, and saves every piece", async () => {
    const saved = await run(await house(), (ctx) => { structural.saveWallFraming(ctx, "FA"); });
    expect(read(saved)).toMatchObject({ saved: true, stale: false });
    expect(Object.values(saved.elements).filter((e) => e.kind === "part")).toHaveLength(read(saved).members.length);
    expect(read(await run(saved, (ctx) => { structural.frameWall(ctx, { wall: "WA-1", ladderSpacing: inch(16) }); })).stale).toBe(true);
  });

  it("draws the same framing in a play copy, without the names", async () => {
    const own = await house();
    const guest = playCopy(own).model;
    const shapes = (m: ModelState) => read(m).members.map((x) => [x.outline, x.zBottom, x.zTop]);
    expect(shapes(guest)).toEqual(shapes(own));
    expect(JSON.stringify(guest.elements.FA)).not.toMatch(/Private/);
  });

  it("reports damaged stored details, and never reads them as none", async () => {
    const m = await house();
    const bad = (key: string, value: string) => {
      const el = m.elements.FA as unknown as { values: Record<string, unknown> };
      return read({ ...m, elements: { ...m.elements, FA: { ...el, values: { ...el.values, [key]: value } } } } as unknown as ModelState);
    };
    for (const key of [FRAMING_KEYS.splices, FRAMING_KEYS.backing, FRAMING_KEYS.pockets, FRAMING_KEYS.cornerDetail]) {
      const r = bad(key, "[{");
      expect([r.complete, r.findings[0]!.code]).toEqual([false, "bad-setting"]);
    }
  });

  it("refuses a top plate splice with no lap, and a size it can't read", async () => {
    await expect(house({ plateSplices: { lower: [ft(4)] } })).rejects.toThrow(/plateSplices\.lap is needed/);
    await expect(house({ backing: [{ id: "X", from: ft(1), to: ft(2), height: ft(3), size: "3/4 ply", side: "left" }] })).rejects.toThrow(/not a sawn size/);
  });
});
