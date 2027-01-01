// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What a steel wall needs around its members, worked out from the wall as it
 * is modeled. An open item closes only when the checks behind it were really
 * made, and any change to the wall, its openings or its loads is seen.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type SteelWallInfo, type SteelWallSpec } from "@permitzip/bim-script";
import { cfsWallOf, parseCfsDesignation } from "../src";
import { cfsHeaderSchema, checkCfsHeader } from "../src/cfs/cfs-built-up";
import { cripplingCase, pressesAcross, webCrippling, type CfsStrength } from "../src/cfs/cfs-strength";
import { cfsWallSheet } from "../src/cfs/cfs-wall-views";
import * as wallSystems from "../src/cfs/cfs-wall-systems";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch } = units;
const IN = 25.4;
const S = "Synthetic";
const empty = (): ModelState => ({ modelId: "cfs-systems", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
type Systems = NonNullable<SteelWallSpec["systems"]>;
type Panel = NonNullable<Systems["panels"]>[number];

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cfs-systems" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
const chord = { count: 1 as const, gravityLb: 800, leastGravityLb: 300, lyIn: 48, ltIn: 48, bracingSource: S, end: { kind: "connector" as const, source: S } };
const holds = { holdDown: { availableLb: 4000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 3000, source: S }, drift: { amplify: 1, limitIn: 0.54, source: S } };
const sheathed = (more: object = {}): Panel => ({
  kind: "sheathed", name: "B", fromMm: 239.1875 * IN, toMm: 336 * IN, shearLb: 1000, combination: S, loadSource: S, basis: "other", chord, ...holds, collector: { share: 0.6, availableLb: 1500, source: S },
  sheathing: { material: "wood", nominalPlf: 900, table: { document: S, table: S, row: S, maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb", gKsi: 200, source: S }, detail: S }, ...more,
} as Panel);
const full: Systems = {
  landing: { spacingMm: 16 * IN, firstMm: 5 * IN, loadLb: 120, source: S },
  openings: { bracedIn: "held", bracingSource: S, end: { availableLb: 400, source: S } },
  header: { assembly: "box", detail: S, topTrackFlanges: "down_over_header", ends: { availableLb: 1600, source: S } },
  uplift: { combination: S, source: S, studLb: 150, headerPlf: 60, offAnchorIn: 4, screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, edgeIn: 0.6, source: S }, opening: { headerTieLb: 500, holdDownLb: 900, kingNetAreaIn2: 0.3, source: S } },
  anchors: { spacingMm: 32 * IN, shearLb: 900, tensionLb: 1200, bearingLb: 4000, source: S },
  panels: [sheathed()],
};
const spec = (wallId: string, systems?: Systems, design: object = {}, layout: object = {}): SteelWallSpec => ({
  wallId, ...(systems ? { systems } : {}),
  layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 48 * IN }, ...layout },
  design: {
    method: "ASD", combination: S, loadSource: S, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, trackFyKsi: 50, materialSource: S, studAxialLb: 600, transversePsf: 18, servicePsf: 12, spanOver: 240, headerPlf: { "*": 400 }, headerServicePlf: { "*": 360 },
    seat: { gapIn: 0.125, source: S }, bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: S }, separately: { connections: S }, ...design,
  },
});
let base: { model: ModelState; wall: string; window: string };
beforeAll(async () => {
  let [wall, window] = ["", ""];
  const model = await run(empty(), (ctx) => {
    for (const [key, instrument, edition] of [["aisi_s100", "AISI S100", "2016"], ["aisi_s240", "AISI S240", "2015"]] as const) ctx.edit({
      type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument}-${edition}`,
      inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
    });
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: inch(336), y: ft(0) }, thickness: inch(6.125), height: inch(109) });
    window = building.wallOpening(ctx, { wall, along: inch(168), sill: inch(36), width: inch(48), height: inch(44), mark: "N1" });
  });
  base = { model, wall, window };
});
async function frame(systems?: Systems, design: object = {}, model = base.model, layout: object = {}): Promise<{ model: ModelState; info: SteelWallInfo; set: string }> {
  let set = "";
  const next = await run(model, (ctx) => { set = structural.steelWall(ctx, spec(base.wall, systems, design, layout)); });
  return { model: next, info: await read(next, set), set };
}
async function read(model: ModelState, set: string): Promise<SteelWallInfo> {
  let out: SteelWallInfo | null = null;
  await run(model, (ctx) => { out = structural.steelWallOf(ctx, set); ctx.report("read", true); });
  if (!out) throw new Error("not read");
  return out;
}
const items = (i: SteelWallInfo) => Object.fromEntries(i.separate.map((x) => [x.item, x.status]));
const row = (i: SteelWallInfo, target: string) => { const r = i.design.find((d) => d.target.startsWith(target)); if (!r) throw new Error(`no row ${target} in ${i.design.map((d) => d.target).join("; ")}`); return r; };

it("closes every item it works out, and only those", async () => {
  const { info } = await frame(full);
  expect(items(info)).toEqual({ connections: "stated", anchorage: "worked_out", top_track: "worked_out", opening_track: "worked_out", header_ends: "worked_out", uplift: "worked_out", lateral: "worked_out" });
  expect(info.unresolved).toEqual([]);
  expect(info.engineering).toBe("complete");
  expect(new Set(items((await frame()).info) && Object.values(items((await frame()).info)))).toEqual(new Set(["stated", "open"]));
});

it("takes the cripple beside a jack as pressing the header's end from above", async () => {
  // Cripples stand 16 in apart over a 48 in window, so one is within 1.5 webs of a jack.
  const end = (i: SteelWallInfo) => row(i, "Header at").checks.find((c) => c.key === "end")!;
  const near = end((await frame(full)).info);
  expect(near.how).toMatch(/the load across from it is -?\d+\.\d in clear, under 1\.5 webs/);
  const s = parseCfsDesignation("800S162-54", {});
  if (!s.ok) throw new Error(s.reason);
  const strength = webCrippling(s.shape, { fyKsi: 50, fuKsi: 65 }, 1.625, "end-two-flange");
  expect(near.capacity).toBeCloseTo(strength.ok ? (2 * 1000 * strength.nominal) / 1.75 : 0, 0);
});

describe("a header's web between a jack and a cripple (S100 G5, CFS-P4-02)", () => {
  const parsed = parseCfsDesignation("800S162-54", {});
  if (!parsed.ok) throw new Error(parsed.reason);
  const s = parsed.shape, steel = { fyKsi: 50, fuKsi: 65 };
  const h = s.depthIn - 2 * (s.radiusIn + s.thicknessIn), limit = 1.5 * h;
  // One line of studs, at 168 in, falls over a 30 in window. Moving the window right by `d` brings its left jack nearer that cripple.
  const CLEAR = 15 - 1.625 / 2;
  const moved = async (clearIn: number) => {
    const d = CLEAR - clearIn;
    let set = { wall: "", window: "" };
    const model = await run(empty(), (ctx) => {
      for (const [key, instrument, edition] of [["aisi_s100", "AISI S100", "2016"], ["aisi_s240", "AISI S240", "2015"]] as const) ctx.edit({
        type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument}-${edition}`,
        inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
      });
      const level = building.level(ctx, { name: "L1", elevation: ft(0) });
      const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: inch(336), y: ft(0) }, thickness: inch(6.125), height: inch(109) });
      set = { wall, window: building.wallOpening(ctx, { wall, along: inch(168 + d), sill: inch(36), width: inch(30), height: inch(44), mark: "N1" }) };
    });
    return { model, wall: set.wall };
  };
  const put = async (at: { model: ModelState; wall: string }, systems: Systems, design: object = {}) => {
    let id = "";
    const model = await run(at.model, (ctx) => { id = structural.steelWall(ctx, spec(at.wall, systems, design, { spacingMm: 24 * IN })); });
    return { model, id, info: await read(model, id) };
  };
  const { panels: _p, landing: _l, ...frameOnly } = full;
  const paired: Systems = { ...frameOnly, header: { assembly: "back_to_back", detail: S, fasteners: { spacingIn: 3, gaugeIn: 5, tensionLb: 3000, source: S }, ends: { availableLb: 1600, source: S } } } as Systems;
  const webShare = { each: "half", flanges: "fastened", source: S } as const;
  const shared = { ...paired, header: { ...paired.header!, webShare } } as Systems;
  const nominal = (x: CfsStrength) => { if (!x.ok) throw new Error(x.reason); return x.nominal; };

  it("is pressed from both sides under 1.5 flat webs clear, and not at 1.5", () => {
    expect([pressesAcross(s, limit - 1e-9), pressesAcross(s, limit), pressesAcross(s, limit + 1e-9), pressesAcross(s, undefined)]).toEqual([true, false, false, false]);
    expect([cripplingCase(s, { endIn: 0, oppositeIn: limit - 1e-9 }), cripplingCase(s, { endIn: 0, oppositeIn: limit })]).toEqual(["end-two-flange", "end-one-flange"]);
    // The whole depth is not the web: 12 in clear of an 8 in header is already apart.
    expect(limit).toBeLessThan(1.5 * s.depthIn - 0.4);
  });

  // Factors by hand: [ASD divides by, LRFD multiplies by], Table G5-2 for a single web and Table G5-1 for a pair with load on one flange.
  it.each([
    ["box", frameOnly, false, [1.75, 0.85]],
    ["back to back", shared, true, [2, 0.75]],
  ] as const)("changes a %s header's strength at that distance in a wall, by ASD and by LRFD", async (_name, systems, pair, far) => {
    for (const [clearIn, at] of [[limit - 0.05, "end-two-flange"], [limit + 0.05, "end-one-flange"], [CLEAR, "end-one-flange"]] as const) {
      const where = await moved(clearIn);
      // Pressed from both sides, a pair is two single webs (CFS-P4-03).
      const builtUp = pair && at === "end-one-flange", [omega, phi] = at === "end-one-flange" ? far : [1.75, 0.85];
      const want = 2 * 1000 * nominal(webCrippling(s, steel, 1.625, at, { builtUp }));
      for (const [method, factor] of [["ASD", 1 / omega], ["LRFD", phi]] as const) {
        const end = row((await put(where, systems as Systems, { method })).info, "Header at").checks.find((c) => c.key === "end")!;
        expect([clearIn, method, end.capacity! / (want * factor)]).toEqual([clearIn, method, expect.closeTo(1, 9)]);
        expect(end.how.includes("the load across from it")).toBe(at === "end-two-flange");
      }
    }
  });

  it("leaves a back-to-back header pressed from both sides open until someone says each web takes half", async () => {
    const [near, far] = [await moved(limit - 0.05), await moved(limit + 0.05)];
    for (const method of ["ASD", "LRFD"] as const) {
      const quiet = (await put(near, paired, { method })).info, r = row(quiet, "Header at");
      expect(r.status).toBe("not_checked");
      expect(r.checks.filter((c) => c.status === "not_checked").map((c) => [c.key, c.capacity])).toEqual([["end", null], ["concentrated", null], ["bending_crippling", null]]);
      expect(r.checks.find((c) => c.key === "end")!.how).toMatch(/no strength for two webs back to back.*webShare/);
      expect([items(quiet).header_ends, quiet.engineering]).toEqual(["open", "open"]);
      const said = row((await put(near, shared, { method })).info, "Header at");
      expect(said.checks.every((c) => c.status === "ok" || c.status === "over")).toBe(true);
      expect(said.checks.find((c) => c.key === "end")!.how).toMatch(/two single webs by Table G5-2.*Synthetic.*No test of the pair/);
      // Farther off nothing has to be said.
      expect(row((await put(far, paired, { method })).info, "Header at").checks.find((c) => c.key === "end")!.capacity).toBeGreaterThan(3000);
    }
  });

  it("works the pair's own numbers out by ASD and by LRFD, and never the loose flanges' row", () => {
    const at = (o: object) => { const r = checkCfsHeader(cfsHeaderSchema.parse({ designation: "800S162-54", ...steel, materialSource: S, combination: S, loadSource: S, assembly: "back_to_back", detail: S, spanFt: 5, uniformPlf: 300, bearingIn: 1.625, concentrated: { loadLb: 400, lengthIn: 1.625, clearIn: 4 }, webShare, ...o })); if ("refused" in r) throw new Error(r.refused); return (key: string) => r.checks.find((c) => c.key === key)!; };
    // By hand: 7.5 x 0.0566^2 x 50 x 0.9020 x 1.6430 x 0.4394 = 0.7825 kip a web.
    const [asd, lrfd] = [at({ method: "ASD" }), at({ method: "LRFD" })];
    for (const key of ["end", "concentrated"]) {
      expect(asd(key).capacity! / (2 * 782.52 / 1.75)).toBeCloseTo(1, 4);
      expect(lrfd(key).capacity! / (2 * 782.52 * 0.85)).toBeCloseTo(1, 4);
      expect([Math.round(asd(key).capacity!), Math.round(lrfd(key).capacity!)]).toEqual([894, 1330]);
    }
    // Bending with it is by the single web's rule, H3(a), each method with its own limit.
    const M = (300 * 5 * 5) / 8, x = 1.625 + 4 + 1.625 / 2, there = (300 / 12) * x * (60 - x) / 2 / 12;
    expect(there).toBeLessThan(M);
    for (const [c, factor, most] of [[asd, 1.67, 1.33 / 1.7], [lrfd, 1 / 0.9, 1.33 * 0.9]] as const) {
      const Mn = c("bending").capacity! * factor;
      const own = (0.91 * 400) / (2 * 782.52) + there / Mn;
      const b = c("bending_crippling");
      if (b.clause === "H3(a)") { expect(b.demand).toBeCloseTo(own, 4); expect(b.capacity).toBeCloseTo(most, 9); }
      else expect(own / most).toBeLessThanOrEqual(b.ratio! + 1e-9);
    }
    const heavy = at({ method: "ASD", uniformPlf: 20, concentrated: { loadLb: 800, lengthIn: 1.625, clearIn: 4 } })("bending_crippling");
    expect([heavy.clause, heavy.capacity]).toEqual(["H3(a)", 1.33 / 1.7]);
    // A failure elsewhere is still said where the share isn't.
    expect(at({ method: "ASD", webShare: undefined, uniformPlf: 1500, concentrated: { loadLb: 6000, lengthIn: 1.625, clearIn: 4 } })("bending_crippling").status).toBe("over");
    // Loose flanges are not this case, and can't be stated as if they were.
    expect(cfsHeaderSchema.shape.webShare.safeParse({ ...webShare, flanges: "loose" }).success).toBe(false);
  });

  it("does the same for a header whose halves are checked one by one", async () => {
    const { header: _h, ...apart } = frameOnly;
    for (const [clearIn, at] of [[limit - 0.05, "end-two-flange"], [limit + 0.05, "end-one-flange"]] as const) {
      const where = await moved(clearIn);
      for (const [method, factor] of [["ASD", 1 / 1.75], ["LRFD", 0.85]] as const) {
        const end = row((await put(where, apart as Systems, { method })).info, "Header at").checks.find((c) => c.key === "end")!;
        const one = 1000 * nominal(webCrippling(s, steel, 1.625, at)) * factor;
        expect([1, 2]).toContain(Math.round((end.capacity! / one) * 1e6) / 1e6);
      }
    }
  });

  it("counts only a loaded header, with its cripples above and its jacks below", async () => {
    const near = await moved(limit - 0.05);
    const pressed = async (design: object) => {
      const { model, id } = await put(near, frameOnly, design);
      const r = cfsWallOf(model.elements, model.elements[id]!)!;
      const window = r.members.find((m) => m.role === "header")!, own = r.members.filter((m) => m.openingId === window.openingId);
      const [z0, z1] = [Math.min(...window.boxes.map((b) => b.z0)), Math.max(...window.boxes.map((b) => b.z1))];
      for (const m of own.filter((x) => x.key.includes("-cripple-t"))) expect(Math.min(...m.boxes.map((b) => b.z0))).toBeGreaterThanOrEqual(z1);
      for (const m of own.filter((x) => x.role === "jack_stud")) expect(Math.max(...m.boxes.map((b) => b.z1))).toBeLessThanOrEqual(z0);
      return wallSystems.headersPressedAcross(r.settings, r.members, [{ id: window.openingId!, mark: "N1", widthMm: 30 * IN } as never]);
    };
    expect(await pressed({})).toEqual(["N1"]);
    // Uplift alone pulls the header off its jacks: nothing presses across it.
    expect(await pressed({ headerPlf: { "*": 0 }, headerServicePlf: {} })).toEqual([]);
  });

  it("puts an acceptance from before the correction out of date, only where a header reads lower, until it is accepted again", async () => {
    const accept = (m: ModelState, id: string) => run(m, (ctx) => { structural.acceptSteelWall(ctx, id, { despite: "Synthetic: settled on another sheet" }); });
    const codes = (i: SteelWallInfo) => i.findings.map((f) => f.code).filter((c) => c.startsWith("choice-"));
    for (const [clearIn, choice, said] of [[limit - 0.05, "stale", ["choice-corrected"]], [limit + 0.05, "current", []]] as const) {
      const { model, id } = await put(await moved(clearIn), frameOnly);
      // What the program recorded before: the same inputs, without a word about the headers.
      const spy = jest.spyOn(wallSystems, "headersPressedAcross").mockReturnValue([]);
      const before = await accept(JSON.parse(JSON.stringify(model)) as ModelState, id);
      spy.mockRestore();
      // Read afresh, as after an update: nothing is kept from the reading above.
      const opened = JSON.parse(JSON.stringify(before)) as ModelState;
      const info = await read(opened, id);
      expect([info.choice, codes(info)]).toEqual([choice, said]);
      const again = await read(await accept(opened, id), id);
      expect([again.choice, codes(again)]).toEqual(["current", []]);
      // Another change is said as before.
      const heavier = await run(opened, (ctx) => { structural.steelWall(ctx, spec(info.wallId!, frameOnly, { transversePsf: 25 }, { spacingMm: 24 * IN })); });
      expect(codes(await read(heavier, id))).toEqual(["choice-stale"]);
      if (choice === "stale") expect(info.findings.find((f) => f.code === "choice-corrected")!.message.slice(0, 160)).toMatch(/Check wall .* again and accept it again\. Steel headers at N1: a cripple/);
      const sheet = cfsWallSheet(opened, { subjectId: id } as never);
      if ("refused" in sheet) throw new Error(sheet.refused);
      expect(JSON.stringify(sheet.sections).includes("ACCEPTED BEFORE A CHECK WAS CORRECTED")).toBe(choice === "stale");
    }
  });
});

describe("what jacks bear on where loads are stated by hand (CFS-P6-12)", () => {
  const s240 = async (edition: string) => edition === "2015" ? base.model : run(base.model, (ctx) => {
    ctx.edit({
      type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
      inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2020", confidence: "high",
    });
  });
  const anchors = (bearingLb: number): Systems => ({ ...full, anchors: { ...full.anchors!, bearingLb } });
  const bearing = (i: SteelWallInfo) => row(i, "Bottom track's anchors").checks.find((c) => c.key === "bearing")!;
  // A 48 in window with a jack each side: a header of 48 + 2 x 1.625 = 51.25 in, half of its load to each jack.
  it.each([["2015", "ASD", 400, 854.2], ["2015", "LRFD", 640, 1366.7], ["2020", "ASD", 400, 854.2], ["2020", "LRFD", 640, 1366.7]] as const)("counts them under S240 of %s by %s: %s plf puts %s lb under one", async (edition, method, plf, lb) => {
    const model = await s240(edition);
    const design = { method, headerPlf: { "*": plf } };
    const ok = (await frame(anchors(lb + 1), design, model)).info;
    expect(ok.editions.s240).toMatch(new RegExp(edition.slice(2)));
    expect(bearing(ok)).toMatchObject({ label: "What a jack at N1 bears on", status: "ok" });
    expect(bearing(ok).demand).toBeCloseTo(lb, 0);
    // The jack's own row is checked for the same load.
    expect(row(ok, "Jacks at N1").checks.find((c) => c.key === "compression")!.demand).toBeCloseTo(lb, 0);
    const over = (await frame(anchors(lb - 1), design, model)).info;
    expect([bearing(over).status, over.engineering]).toEqual(["over", "over"]);
    // Two jacks a side share it, and then a stud presses hardest.
    const two = (await frame(anchors(4000), design, model, { jacks: 2 })).info;
    // Then the header is 54.5 in, with a quarter of its load to each: 727 lb by LRFD, and 454 by ASD against a stud's 600.
    expect(bearing(two)).toMatchObject(method === "LRFD" ? { label: "What a jack at N1 bears on", demand: expect.closeTo(726.7, 0) } : { label: "What a stud bears on" });
  });
  it("leaves it open where no load over the opening is stated, and takes a jack's own load in its place", async () => {
    const none = (await frame(full, { headerPlf: {} })).info;
    expect(row(none, "Bottom track's anchors").checks.find((c) => c.key === "bearing_jacks")).toMatchObject({ status: "not_checked", label: "What the jacks at N1 bear on" });
    expect(items(none).anchorage).toBe("open");
    const jack = none.members.find((x) => x.role === "jack_stud")!.key;
    const own = (await frame(full, { members: { [jack]: { axialLb: 2500, uniformPlf: 0, source: S } } })).info;
    expect(bearing(own).demand).toBeCloseTo(2500, 0);
  });
  it("puts an older acceptance out of date only where a jack presses harder than the studs, and says which correction it missed", async () => {
    const accept = (m: ModelState, id: string) => run(m, (ctx) => { structural.acceptSteelWall(ctx, id, { despite: "Synthetic: settled on another sheet" }); });
    const before = async (m: ModelState, id: string, headersToo: boolean) => {
      const spies = [jest.spyOn(wallSystems, "jacksBearMore").mockReturnValue([]), ...(headersToo ? [jest.spyOn(wallSystems, "headersPressedAcross").mockReturnValue([])] : [])];
      const made = await accept(JSON.parse(JSON.stringify(m)) as ModelState, id);
      for (const s of spies) s.mockRestore();
      return JSON.parse(JSON.stringify(made)) as ModelState;
    };
    const said = (i: SteelWallInfo) => { const f = i.findings.find((x) => x.code === "choice-corrected"); return f ? [/headers at N1/.test(f.message), /Jacks at N1/.test(f.message)] : []; };
    // 400 plf puts 854 lb under a jack. The studs are stated at 600 and 900.
    for (const [studAxialLb, headersToo, choice, words] of [[600, false, "stale", [false, true]], [600, true, "stale", [true, true]], [900, false, "current", []], [900, true, "stale", [true, false]]] as const) {
      const { model, set } = await frame(full, { studAxialLb });
      const opened = await before(model, set, headersToo);
      const now = await read(opened, set);
      expect([studAxialLb, headersToo, now.choice, said(now)]).toEqual([studAxialLb, headersToo, choice, words]);
      expect((await read(await accept(opened, set), set)).choice).toBe("current");
    }
    // Nothing is stated about bearing, so nothing there has changed.
    const { model, set } = await frame({ ...full, anchors: undefined });
    expect((await read(await before(model, set, false), set)).choice).toBe("current");
  });
});

describe("what a stud with loads of its own bears on (CFS-P6-13)", () => {
  const own = (key: string, axialLb: number) => ({ members: { [key]: { axialLb, uniformPlf: 24, source: S } } });
  const bearing = (i: SteelWallInfo) => row(i, "Bottom track's anchors").checks.find((c) => c.key === "bearing")!;
  const key = async (role: string, part = "") => (await frame(full)).info.members.find((m) => m.role === role && m.key.includes(part))!.key;
  const later = () => run(base.model, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2020", confidence: "high",
  }));
  it.each([["2015", "ASD", 2500], ["2015", "LRFD", 3750], ["2020", "ASD", 2500], ["2020", "LRFD", 3750]] as const)("takes all of it under S240 of %s by %s: %s lb", async (edition, method, lb) => {
    const model = edition === "2015" ? base.model : await later();
    const stud = await key("stud");
    const tried = async (bearingLb: number) => (await frame({ ...full, anchors: { ...full.anchors!, bearingLb } }, { method, ...own(stud, lb) }, model)).info;
    const [ok, over] = [await tried(lb + 1), await tried(lb - 1)];
    expect(ok.editions.s240).toMatch(new RegExp(edition.slice(2)));
    expect(bearing(ok)).toMatchObject({ label: `What ${stud} bears on`, status: "ok", demand: lb });
    // The same load its own row is checked for.
    expect(row(ok, `${stud}, its own loads`).checks.find((c) => c.key === "compression")!.demand).toBeCloseTo(lb, 0);
    expect([bearing(over).status, over.engineering]).toEqual(["over", "over"]);
  });
  it("counts kings and sill cripples too, and leaves a stud that is lifted out of it", async () => {
    for (const k of [await key("king_stud"), await key("cripple", "-cripple-b")]) expect(bearing((await frame(full, own(k, 2000))).info)).toMatchObject({ label: `What ${k} bears on`, demand: 2000 });
    // A cripple over the header presses on the header, not on the track.
    expect(bearing((await frame(full, own(await key("cripple", "-cripple-t"), 2000))).info).label).toBe("What a jack at N1 bears on");
    expect(bearing((await frame(full, own(await key("stud"), -500))).info).label).toBe("What a jack at N1 bears on");
  });
  it("puts an older acceptance out of date only where that changes the check", async () => {
    const stud = await key("stud");
    for (const [lb, choice] of [[2500, "stale"], [700, "current"]] as const) {
      const { model, set } = await frame(full, own(stud, lb));
      const spy = jest.spyOn(wallSystems, "ownLoadsBear").mockReturnValue([]);
      const made = await run(JSON.parse(JSON.stringify(model)) as ModelState, (ctx) => { structural.acceptSteelWall(ctx, set, { despite: "Synthetic: settled on another sheet" }); });
      spy.mockRestore();
      const now = await read(JSON.parse(JSON.stringify(made)) as ModelState, set);
      const said = now.findings.find((f) => f.code === "choice-corrected")?.message ?? "";
      expect([lb, now.choice, said.includes(`${stud}: loads stated for one member`), /Jacks at/.test(said)]).toEqual([lb, choice, choice === "stale", false]);
    }
  });
});

it("leaves an item open when any check behind it is not made or fails", async () => {
  const { openings: _o, ...noEnds } = full;
  const cases: [string, Systems][] = [
    ["opening_track", noEnds],
    ["anchorage", { ...full, anchors: undefined }],
    ["uplift", { ...full, uplift: { ...full.uplift!, opening: undefined } }],
    ["uplift", { ...full, uplift: { ...full.uplift!, opening: { headerTieLb: 500, holdDownLb: 900, source: S } } }],
    ["lateral", { ...full, panels: [sheathed({ holdDown: undefined })] }],
  ];
  for (const [item, systems] of cases) {
    const { info } = await frame(JSON.parse(JSON.stringify(systems)) as Systems);
    expect([item, items(info)[item]]).toEqual([item, "open"]);
    expect(info.engineering).not.toBe("complete");
  }
  const over = (await frame({ ...full, uplift: { ...full.uplift!, studLb: 1500 } })).info;
  expect(over.engineering).toBe("over");
  expect(over.unresolved.join(" ")).toMatch(/Uplift through the studs/);
});

it("bends the top track under joists between studs, by hand, and not under joists in line", async () => {
  const [between, inLine] = [(await frame(full)).info, (await frame({ ...full, landing: { ...full.landing!, firstMm: 0.8125 * IN } })).info];
  const bends = (i: SteelWallInfo) => row(i, "Top track").checks.find((c) => c.key === "under_load")?.demand ?? 0;
  expect(bends(between)).toBeGreaterThan(0);
  expect(bends(between)).toBeGreaterThan(bends(inLine));
  // One 120 lb joist on one 16 in span can do no more than P L / 4.
  expect(bends(between)).toBeLessThanOrEqual((120 * 16) / 4 / 12 + 1e-6);
});

it("takes a panel's height, ends and studs from the wall, and refuses one that isn't there", async () => {
  const why = async (more: object, design: object = {}, layout: object = {}) => row((await frame({ ...full, panels: [sheathed(more)] }, design, base.model, layout)).info, "Sheathed panel").why;
  expect(await why({ fromMm: 100 * IN })).toMatch(/N1 is inside it/);
  expect(await why({ fromMm: 245 * IN })).toMatch(/full-height/);
  expect(await why({ toMm: 400 * IN })).toMatch(/not in the wall/);
  expect(await why({ chord: { ...chord, count: 2 } })).toMatch(/not 2/);
  expect(await why({}, {}, { bearing: "non_bearing", slipGapMm: 12 })).toMatch(/slips/);
  const { info } = await frame(full);
  const uplift = row(info, "Sheathed panel").checks.find((c) => c.key === "hold_down")!.demand!;
  // 1,000 lb at 109 in over 96.8125 in, less the 300 lb that always stands on the chord.
  expect(uplift).toBeCloseTo((1000 * 109) / 96.8125 - 300, 3);
  expect(info.panels).toEqual([expect.objectContaining({ name: "B", status: "ok", type: "I" })]);
});

it("reads a Type II panel's lengths from the openings", async () => {
  const two = (await frame({ ...full, panels: [sheathed({ type: "II", fromMm: 0, anchorageUplift: { availablePlf: 500, source: S } })] })).info;
  const r = row(two, "Sheathed, with openings");
  // Two 12 ft lengths, opening 44 in tall in 109 in.
  const rr = 1 / (1 + ((44 / 109) * (48 / 336)) / (288 / 336));
  const ca = Math.min(1, rr / (3 - 2 * rr) / (288 / 336));
  expect(r.checks.find((c) => c.key === "wall_shear")!.capacity).toBeCloseTo((ca * 900 * 24) / 2, 3);
  expect(items(two).lateral).toBe("open");
});

it("goes stale when the wall, an opening, a stud, a panel or a load changes, and keeps its systems through an acceptance", async () => {
  const one = await frame(full);
  const accepted = await run(one.model, (ctx) => structural.acceptSteelWall(ctx, one.set));
  const now = await read(accepted, one.set);
  expect([now.choice, now.panels.length, items(now).uplift]).toEqual(["current", 1, "worked_out"]);
  const respec = (systems: Systems, design: object = {}, layout: object = {}) => run(accepted, (ctx) => { structural.steelWall(ctx, { ...spec(base.wall, systems, design, layout), id: one.set }); });
  const edit = (cmd: object) => withUpgradePolicy(() => true, () => { const r = executeCommand(accepted, cmd as never); if (!r.ok) throw new Error(r.error.message); return Promise.resolve(r.model); });
  const changes: [string, Promise<ModelState>][] = [
    ["panel shear", respec({ ...full, panels: [sheathed({ shearLb: 1001 })] })], ["edge screws", respec({ ...full, panels: [sheathed({ sheathing: { ...(sheathed() as Extract<Panel, { kind: "sheathed" }>).sheathing, edgeScrewIn: 4 } })] })],
    ["uplift", respec({ ...full, uplift: { ...full.uplift!, studLb: 151 } })], ["stud", respec(full, {}, { stud: "600S162-68", track: "600T125-68" })], ["wind", respec(full, { transversePsf: 19 })],
    ["opening gone", edit({ type: "delete_elements", ids: [base.window], policy: "disconnect" })],
  ];
  for (const [what, model] of changes) expect([what, (await read(await model, one.set)).choice]).toEqual([what, "stale"]);
  expect((await read(await respec(full), one.set)).choice).toBe("current");
});

it("refuses an acceptance with a panel's hold-down unstated", async () => {
  const one = await frame({ ...full, panels: [sheathed({ holdDown: undefined })] });
  await expect(run(one.model, (ctx) => structural.acceptSteelWall(ctx, one.set))).rejects.toThrow(/hold-down/i);
});

it("checks a seismic panel only under a recorded AISI S400-15", async () => {
  const quake = { ...full, panels: [sheathed({ basis: "seismic" })] };
  const lrfd = { method: "LRFD" };
  const record = (model: ModelState, edition: string) => run(model, (ctx) => ctx.edit({
    type: "record_determination", determinationId: "det-s400", subject: { kind: "model" }, key: "code_of_record.structural.aisi_s400", title: "AISI S400", value: `AISI S400-${edition}`,
    inputs: [{ key: "instrument", value: "AISI S400" }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
  }));
  const bare = await frame(quake, lrfd);
  expect(row(bare.info, "Sheathed panel")).toMatchObject({ status: "not_checked", checks: [], why: expect.stringMatching(/no AISI S400 Code of Record/) });
  // Only the panel waits for it: the studs are S100's and S240's.
  expect(row(bare.info, "Studs").status).not.toBe("not_checked");
  expect(row(await read(await record(bare.model, "2020"), bare.set), "Sheathed panel").why).toMatch(/S400/);
  const checked = row(await read(await record(bare.model, "2015"), bare.set), "Sheathed panel");
  expect(checked.checks.some((c) => c.clause.startsWith("S400-15"))).toBe(true);
  // A wind panel never asks for it.
  expect(row((await frame(full)).info, "Sheathed panel").status).toBe("ok");
});

it("checks a strap panel's pair of chords in track by how they are put together", async () => {
  // A wall strapped on one face bends its chords, so they push on the track.
  const track = (more: object = {}) => ({ kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.0625, source: S }, ...more });
  const strapped = (end: object, shearLb = 20) => ({ kind: "strap", name: "A", fromMm: 67.6 * IN, toMm: 142.4 * IN, shearLb, sway: { kind: "included", source: S }, combination: S, loadSource: S, basis: "other", strap: { widthIn: 2, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1, source: S }, strapEnd: { kind: "welded", availableLb: 2500, source: S }, chord: { ...chord, count: 2, gravityLb: 100, leastGravityLb: 0, end }, ...holds }) as Panel;
  // Between two windows, each with two king studs beside it.
  const two = await run(base.model, (ctx) => { building.wallOpening(ctx, { wall: base.wall, along: inch(42), sill: inch(36), width: inch(48), height: inch(44), mark: "N2" }); });
  const later = await run(two, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-29T00:00:00Z", edition: "2020", confidence: "high",
  }));
  const of = async (end: object, model = two, design: object = {}) => {
    const { info } = await frame({ ...full, panels: [strapped(end)] }, design, model, { kings: 2 });
    const r = row(info, "Strapped panel");
    return { status: r.status, why: r.why, end: r.checks.find((c) => c.key === "chord_end") };
  };
  // 15.2 x 0.0566^2 x 65 is 3165 lb: over 2.10, and times 0.75. The track's leg is the wall's own, 1-1/4 in.
  for (const [year, model] of [["15", two], ["20", later]] as const) {
    expect(await of(track({ pair: "back_to_back_jamb" }), model)).toMatchObject({ status: "ok", end: { capacity: expect.closeTo(1507, 0), clause: `S240-${year} B3.2.5.1(c)` } });
    expect((await of(track({ pair: "back_to_back_jamb" }), model, { method: "LRFD" })).end?.capacity).toBeCloseTo(2374, -0.5);
    expect(await of(track(), model)).toMatchObject({ status: "not_checked", end: { capacity: null } });
  }
  // Accepted without saying it: that stays accepted and unchecked. Saying it is a new input, so it has to be accepted again.
  const { model: saved, set } = await frame({ ...full, panels: [strapped(track())] }, {}, two, { kings: 2 });
  const accepted = await run(saved, (ctx) => structural.acceptSteelWall(ctx, set, { despite: "Synthetic: some items are open" }));
  const before = await read(accepted, set);
  expect([before.choice, before.engineering]).toEqual(["current", "open"]);
  const said = await run(accepted, (ctx) => { structural.steelWall(ctx, { ...spec(base.wall, { ...full, panels: [strapped(track({ pair: "back_to_back_jamb" }))] }, {}, { kings: 2 }), id: set }); });
  expect((await read(said, set)).choice).toBe("stale");
  // The model knows these are an opening's kings, so a pair said to be away from one is not taken.
  expect(await of(track({ pair: "back_to_back" }))).toMatchObject({ status: "not_checked", end: undefined, why: expect.stringMatching(/king studs.*back_to_back_jamb/) });
  expect((await of(track({ pair: "toe_to_toe" }))).why).toMatch(/opening_web/);
  // 5.55 over 1.90.
  expect((await of(track({ pair: "toe_to_toe", place: "opening_web" }))).end?.capacity).toBeCloseTo((1734.05 * 5.55) / 7.4, 0);
});

it("takes the lower of the two rules for a king stud's end by the wall's own method, and keeps an acceptance", async () => {
  const later = await run(base.model, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-29T00:00:00Z", edition: "2020", confidence: "high",
  }));
  const thick = { stud: "600S162-68", track: "600T125-68" };
  // Nominal 1847 lb by S240 over 1.90, and 1707 by S100 G5 times 0.85.
  for (const [year, model] of [["15", base.model], ["20", later]] as const) for (const [method, lb, clause] of [["ASD", 972, new RegExp(`^S240-${year} B3`)], ["LRFD", 1451, /^G5/]] as const) {
    const { info } = await frame(undefined, { method }, model, thick);
    expect(row(info, "Kings").checks.find((c) => c.key === "end")).toMatchObject({ capacity: expect.closeTo(lb, 0), clause: expect.stringMatching(clause) });
  }
  // 120 psf puts 1507 lb on the end: under 1570, and over 1451. The strength isn't one of the wall's inputs, so an acceptance made at 1570 holds, and the wall says it is over.
  const { model, set } = await frame(undefined, { method: "LRFD", transversePsf: 120, bracing: { perStudLb: 2000, anchorLb: 9500, stiffnessLbPerIn: 9000, anchored: ["*"], source: S } }, base.model, thick);
  const accepted = await run(model, (ctx) => structural.acceptSteelWall(ctx, set, { despite: "Synthetic: some items are open" }));
  const now = await read(accepted, set);
  expect([now.choice, now.engineering, row(now, "Kings").status]).toEqual(["current", "over", "over"]);
  expect(row(now, "Kings").checks.filter((c) => c.status === "over").map((c) => c.key)).toEqual(["end"]);
  expect(now.unresolved.join(" ")).toMatch(/Kings at N1: reaction on the web, each end at 1\.04/);
});

it("works every system out under S240-20 with no S400 record, and cites no 2015 clause", async () => {
  const at2020 = await run(base.model, (ctx) => ctx.edit({
    type: "supersede_determination", determinationId: "det-aisi_s240", newDeterminationId: "det-aisi_s240-20", title: "AISI S240", value: "AISI S240-2020",
    inputs: [{ key: "instrument", value: "AISI S240" }, { key: "edition", value: "2020" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-27T00:00:00Z", edition: "2020", confidence: "high",
  }));
  const said = { ...full, panels: [sheathed({ sway: { kind: "included", source: S } })] };
  const [old, now] = [(await frame(said)).info, (await frame(said, {}, at2020)).info];
  expect(now).toMatchObject({ engineering: "complete", editions: { s240: "2020", s400: null } });
  const clauses = (i: SteelWallInfo) => i.design.flatMap((d) => d.checks.map((c) => `${d.target}: ${c.clause}`));
  expect(clauses(now).filter((c) => /S[24][04]0-15/.test(c))).toEqual([]);
  // Every check that named S240-15 names S240-20, the wind panel's and the header's among them.
  expect(clauses(now)).toEqual(clauses(old).map((c) => c.replaceAll("S240-15", "S240-20")));
  expect(row(now, "Sheathed panel").checks.map((c) => c.clause).join()).toMatch(/S240-20 B5\.2/);
  expect(row(now, "Header").checks.map((c) => c.clause).join()).toMatch(/S240-20 B3\.3/);
  // Nobody has said how the lean gets into the shear: 2020 leaves the panel open and 2015 doesn't.
  expect([row((await frame(full)).info, "Sheathed panel").status, row((await frame(full, {}, at2020)).info, "Sheathed panel").status]).toEqual(["ok", "not_checked"]);
});
