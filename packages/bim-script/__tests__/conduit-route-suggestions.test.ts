// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, autoRoutePaths, executeCommand, segmentOutlineDistance, withUpgradePolicy, type Command, type LinkedSurfaceSource, type ModelState, type RunSize, type Vec2 } from "@permitzip/bim-kernel";
import { bodiesNear, isTangentJoint, measurePair, elementShape } from "@permitzip/bim-lint";
import { defineScript, routes, runScript, sliceModel, units, type ConduitRouteSuggestions, type ConduitRouteSuggestionSpec, type ScriptContext } from "../src";
import type { Measure } from "@permitzip/bim-units";

installFirstPartyAddOns();

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const EMT1: RunSize = { shape: "conduit", tradeSizeMm: 25.4, conduitType: "emt" };
/** 1 in. EMT is 1.163 in. outside (UL 797), and NEC Chapter 9 Table 2 bends it at 6 in. */
const OD = 1.163 * 25.4;
const RADIUS = 6 * 25.4;
const BEND_SAVES = RADIUS * (2 - Math.PI / 2);
const Z = 2700;

function build(commands: readonly Command[]): ModelState {
  const empty: ModelState = { modelId: "conduit-routes", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands].reduce((model, command) => {
    const r = executeCommand(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, empty));
}
const column = (id: string, x: number, y: number, w = 400, d = 400): Command =>
  ({ type: "create_element", elementId: id, kind: "column", levelId: "L1", placement: { kind: "point", position: { x, y } }, size: { widthMm: w, depthMm: d, heightMm: 3600 } }) as Command;

const base: ConduitRouteSuggestionSpec = {
  level: "L1", size: EMT1, system: { id: "pw", kind: "power", name: "Power" }, height: mm(Z),
  start: { at: at(0, 0), facingDeg: 0 }, end: { at: at(6000, 0), facingDeg: 180 },
  region: { min: at(-500, -2000), max: at(6500, 2000) }, clearance: mm(100),
};

async function run<T>(model: ModelState, body: (ctx: ScriptContext) => T, linkedSources: readonly LinkedSurfaceSource[] = []): Promise<{ value: T; edits: number }> {
  let value: T | undefined;
  const script = defineScript({ kind: "route", reads: { all: true, linked: true }, parameters: {}, run(ctx) { value = body(ctx); ctx.report("done", true); } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [], {}, { linkedSources }), values: {}, scriptHash: "conduit" });
  return { value: value as T, edits: out.kind === "edits" ? out.batches.length : 0 };
}
const suggest = async (model: ModelState, over: Partial<ConduitRouteSuggestionSpec> = {}, linkedSources: readonly LinkedSurfaceSource[] = []): Promise<ConduitRouteSuggestions> => {
  const before = JSON.stringify(model);
  const { value, edits } = await run(model, (ctx) => routes.suggestConduit(ctx, { ...base, ...over }), linkedSources);
  // Suggestions never edit: not the model, not the script's own changes.
  expect(JSON.stringify(model)).toBe(before);
  expect(edits).toBe(0);
  return value;
};
const inMm = (m: Measure | null | undefined) => (m ? units.in_(m, "mm") : NaN);

const blocked = build([column("C1", 3000, -100)]);

describe("routes.suggestConduit", () => {
  it("runs straight when nothing is in the way", async () => {
    const r = await suggest(build([]));
    expect(r).toMatchObject({ status: "found", rejected: [], unread: [], fewestBends: null });
    expect(inMm(r.outsideDiameter)).toBeCloseTo(OD, 0);
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({ rank: 1, bends: 0, bendDeg: 0, reasons: [], near: [] });
    expect(inMm(r.suggestions[0]?.length)).toBeCloseTo(6000, 1);
  });

  it("goes round a column the plain route runs into, both ways, shortest first", async () => {
    const r = await suggest(blocked);
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0]).toMatchObject({ status: "blocked", rank: null, bends: 0, near: [{ id: "C1", gap: null }] });
    expect(r.rejected[0]?.reasons[0]).toMatch(/^Runs into /);
    // Both offsets must fit the model's straight between the two 6-inch bends.
    const offset = 2 * RADIUS + blocked.settings.minStraightMm;
    expect(r.suggestions.map((s) => [s.rank, s.bends, s.bendDeg])).toEqual([[1, 4, 360], [1, 4, 360]]);
    // It leaves the straight line beside the column, not back at the start.
    for (const s of r.suggestions) expect(inMm(s.points[1]?.x)).toBeGreaterThan(2600);
    for (const s of r.suggestions) expect(inMm(s.length)).toBeCloseTo(6000 + 2 * offset - 4 * BEND_SAVES, 0);
  });

  it("needs a path none of the fixed connection shapes has", async () => {
    const box: Vec2[] = [{ x: 2800, y: -300 }, { x: 3200, y: -300 }, { x: 3200, y: 100 }, { x: 2800, y: 100 }];
    const ends = [{ at: { x: 0, y: 0, z: Z }, out: { x: 1, y: 0, z: 0 } }, { at: { x: 6000, y: 0, z: Z }, out: { x: -1, y: 0, z: 0 } }] as const;
    const fixed = autoRoutePaths(ends[0], ends[1], 150);
    expect(fixed.length).toBeGreaterThan(0);
    for (const shape of fixed) {
      const path = [ends[0].at, ...shape, ends[1].at];
      expect(Math.min(...path.slice(1).map((p, i) => segmentOutlineDistance(path[i]!, p, box)))).toBe(0);
    }
    expect((await suggest(blocked)).status).toBe("found");
    expect((await suggest(blocked, { maxBends: 3 })).status).toBe("none_found");
  });

  it("ranks by length then bends, and names the route with fewest bends", async () => {
    // From the south-west to the north-east. A column on the straight corner forces a choice.
    const r = await suggest(build([column("C1", 4000, 0, 600, 600), column("C2", 1500, 1400, 300, 300)]), { start: { at: at(0, 0) }, end: { at: at(6000, 1400) }, region: { min: at(-1500, -2000), max: at(7500, 3500) } });
    const rows = r.suggestions.map((s) => ({ length: inMm(s.length), bends: s.bends }));
    expect(rows.length).toBeGreaterThan(2);
    expect(new Set(rows.map((x) => x.bends)).size).toBeGreaterThan(1);
    expect(new Set(rows.map((x) => Math.round(x.length))).size).toBeGreaterThan(1);
    rows.slice(1).forEach((row, i) => expect(row.length > rows[i]!.length - 0.11).toBe(true));
    const fewest = Math.min(...rows.map((x) => x.bends));
    expect(r.fewestBends?.bends ?? rows[0]?.bends).toBe(fewest);
  });

  it("tells a route that is too close from one that hits nothing", async () => {
    // 60 mm between the straight route's outside and the column. A clash check has nothing to say about it.
    const near = build([column("C1", 3000, -(200 + 60 + OD / 2))]);
    const r = await suggest(near, { region: { min: at(-500, -500), max: at(6500, 100) } });
    expect(r.status).toBe("none_found");
    expect(r.rejected[0]).toMatchObject({ status: "too_close", near: [{ id: "C1" }] });
    expect(inMm(r.rejected[0]?.near[0]?.gap)).toBeCloseTo(60, 0);
    // A gap that rounds to the same display value still falls short of the stated clearance.
    expect((await suggest(near, { clearance: mm(60.05), maxBends: 0 })).rejected[0]?.status).toBe("too_close");
    expect((await suggest(near, { clearance: mm(60), maxBends: 0 })).suggestions[0]?.status).toBe("clear");
    expect((await suggest(near, { clearance: mm(50) })).suggestions[0]).toMatchObject({ rank: 1, bends: 0 });
  });

  it("keeps a linked column within the clearance of the conduit's round outside, not of its 12 flat sides", async () => {
    // The column's nearest edge is (y 110, z 2732): hypot(110, 32) - 1.163 in. x 25.4 / 2 = 99.79 mm from the
    // conduit's outside. The 12-sided section the gap is measured on stays over 100 mm away.
    const linkTo = (y: number): LinkedSurfaceSource => ({ modelId: "arch", label: "Architecture", elements: [
      { globalId: "gC", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [2800, y, 2732, 3200, 500, 3600] },
    ] });
    expect(Math.hypot(110, 32) - OD / 2).toBeCloseTo(99.79, 2);
    const r = await suggest(build([]), { maxBends: 0 }, [linkTo(110)]);
    expect(r.suggestions).toEqual([]);
    const near = r.rejected[0]?.near[0];
    expect(near).toMatchObject({ id: "gC", linkedModelId: "arch" });
    expect(inMm(near?.gap)).toBeGreaterThan(100);
    expect(inMm(near?.leastGap)).toBeLessThanOrEqual(99.8);
    expect(r.rejected[0]?.reasons.join(" ")).toMatch(/may be 3\.9\d*" to 3\.9\d*" from it/);
    // 1 mm further out the least it can be clears 100 mm, and the direct route is suggested.
    const clear = await suggest(build([]), { maxBends: 0 }, [linkTo(111)]);
    expect(clear.suggestions).toMatchObject([{ status: "clear", bends: 0 }]);
  });

  it("never calls a route clear past something it can't measure", async () => {
    const model = build([column("C1", 3000, 0)]);
    const lost = { ...model.elements["C1"], id: "P1", kind: "part", typeId: "gone", levelId: "L1", offsetMm: 0, position: { x: 3000, y: 0 }, rotationDeg: 0, values: {} } as unknown as ModelState["elements"][string];
    const { C1: _, ...rest } = model.elements as Record<string, ModelState["elements"][string]>;
    const r = await suggest({ ...model, elements: { ...rest, P1: lost } });
    expect(r).toMatchObject({ status: "unknown", suggestions: [], unread: [{ id: "P1" }] });
    expect(r.rejected[0]).toMatchObject({ status: "unknown", rank: null });
    expect(r.rejected[0]?.reasons.join(" ")).toMatch(/can't be measured/);
  });

  it("keeps a linked column with the same ID as a trial member in the clearance check", async () => {
    const globalId = "conduit-route-trial-s1";
    const link: LinkedSurfaceSource = { modelId: "arch", linkId: "east", label: "Architecture", elements: [
      { globalId, name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [2800, -300, 0, 3200, 100, 3600] },
    ] };
    const read = await suggest(build([]), {}, [link]);
    expect(read.rejected[0]?.near).toContainEqual(expect.objectContaining({
      id: globalId, linkedModelId: "arch", linkedPlacementId: "east", gap: null,
    }));
    expect(read.suggestions.map(s => s.bends)).toEqual([4, 4]);
  });

  it("requires geometry from each placement of the same linked model", async () => {
    const east: LinkedSurfaceSource = { modelId: "arch", linkId: "east", label: "East", elements: [
      { globalId: "gC", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [2800, -300, 0, 3200, 100, 3600] },
    ] };
    const west: LinkedSurfaceSource = { modelId: "arch", linkId: "west", label: "West", elements: [] };
    const partial = await suggest(build([]), {}, [east, west]);
    expect(partial).toMatchObject({ status: "unknown", suggestions: [] });
    expect(partial.rejected[0]?.reasons.join(" ")).toContain("West (west)");
    const full = await suggest(build([]), {}, [east, { ...west, elements: [
      { globalId: "gC", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [-9000, -300, 0, -8600, 100, 3600] },
    ] }]);
    expect(full.suggestions.map(s => s.bends)).toEqual([4, 4]);
    expect(full.rejected[0]?.near).toContainEqual(expect.objectContaining({ id: "gC", linkedPlacementId: "east" }));
  });

  it("keeps away from a linked element's box, and calls a route clear only when every link was read", async () => {
    const link: LinkedSurfaceSource = { modelId: "arch", label: "Architecture", elements: [
      { globalId: "gC", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [2800, -300, 0, 3200, 100, 3600] },
      { globalId: "gS", name: "Room", ifcClass: "IFCSPACE", kind: "space", box: [-9000, -9000, 0, 9000, 9000, 3600] },
    ] };
    const read = await suggest(build([]), {}, [link]);
    expect(read).toMatchObject({ status: "found", rejected: [{ status: "unknown", near: [{ id: "gC", gap: null }] }] });
    expect(read.suggestions.map((s) => s.bends)).toEqual([4, 4]);
    const plain = build([]), level = plain.elements["L1"];
    const linkedLevel = { ...plain, elements: { ...plain.elements, L1: { ...level, linkedStoreys: { arch: "Level 1" } } as unknown as ModelState["elements"][string] } };
    const unread = await suggest(linkedLevel);
    expect(unread).toMatchObject({ status: "unknown", suggestions: [] });
    expect(unread.rejected[0]?.reasons.join(" ")).toMatch(/Linked models weren't read: arch/);
  });

  it("finds none past a wall across the region, without saying none exists", async () => {
    const r = await suggest(build([{ type: "create_element", elementId: "W1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 3000, y: -4000 }, end: { x: 3000, y: 4000 } }, size: { heightMm: 3600, thicknessMm: 150 } } as Command]));
    expect(r).toMatchObject({ status: "none_found", suggestions: [], rejected: [{ status: "blocked", near: [{ id: "W1" }] }] });
    expect(r.message).toMatch(/a route may still exist/);
  });

  it("says when the ends, the bends or an input rule a route out", async () => {
    const tight = { min: at(-100, -200), max: at(6100, 200) };
    const facing = await suggest(build([]), { start: { at: at(0, 0), facingDeg: 90 }, region: tight });
    expect(facing).toMatchObject({ status: "none_found", rejected: [] });
    expect(facing.message).toMatch(/Even with nothing in the way/);
    expect(await suggest(build([]), { start: { at: at(0, 0), facingDeg: 30 } })).toMatchObject({ status: "refused", message: expect.stringMatching(/30°/) });
    expect(await suggest(build([]), { size: { shape: "conduit", tradeSizeMm: 11, conduitType: "emt" } })).toMatchObject({ status: "refused" });
    expect(await suggest(build([]), { start: { at: at(-900, 0) } })).toMatchObject({ status: "refused", message: expect.stringMatching(/start isn't inside the region/) });
    const { clearance: _c, region: _r, ...rest } = base;
    const { value } = await run(build([]), (ctx) => routes.suggestConduit(ctx, rest as ConduitRouteSuggestionSpec));
    expect(value).toMatchObject({ status: "incomplete", missing: ["region", "clearance"] });
  });

  it("reports the family's own bend limit in the kernel's words", async () => {
    // Bends already in the run the route starts from count toward 360°, so the way round is refused.
    const model = build([column("C1", 3000, -100), { type: "route_run", idPrefix: "old", levelId: "L1", domain: "conduit", size: EMT1, system: { id: "pw", kind: "power", name: "Power" }, elevationMm: Z, points: [{ x: -2000, y: 2000 }, { x: -2000, y: 0 }, { x: 0, y: 0 }] }]);
    const r = await suggest(model, { start: { on: routes.atRunEnd("old-s2", "end") }, system: { id: "pw", kind: "power", name: "Power" } });
    expect(r.status).toBe("none_found");
    expect(r.rejected.filter((x) => x.status === "refused").map((x) => x.reasons.join(" "))).toEqual(expect.arrayContaining([expect.stringMatching(/360°/)]));
  });

  it("still understands an existing offset with two tangent joints", () => {
    const m = build([{ type: "route_run", idPrefix: "old", levelId: "L1", domain: "conduit", size: EMT1,
      system: { id: "pw", kind: "power" }, elevationMm: Z,
      points: [[0, 0], [2500, 0], [2500, 2 * RADIUS], [3500, 2 * RADIUS], [3500, 0], [6000, 0]].map(([x, y]) => ({ x: x!, y: y! })) }]);
    expect(Object.values(m.elements).filter((e) => isTangentJoint(m.elements, e))).toHaveLength(2);
    const near = bodiesNear(m, { min: { x: -100, y: -500, z: 0 }, max: { x: 6100, y: 500, z: 3500 } });
    expect(near.unread).toEqual([]);
    expect(near.bodies.filter((b) => b.id.startsWith("old-"))).toHaveLength(7);
  });

  it("gives the same answer each time, and the picked route draws as measured", async () => {
    const first = await suggest(blocked);
    expect(await suggest(blocked)).toEqual(first);
    const pick = first.suggestions[0]!;
    const { value: drawn, edits } = await run(blocked, (ctx) => { const h = routes.along(ctx, { ...pick.route, id: "picked" }); return h.command; });
    expect(edits).toBeGreaterThan(0);
    const r = withUpgradePolicy(() => true, () => executeCommand(blocked, drawn));
    if (!r.ok) throw new Error(r.error.message);
    const shape = (id: string) => elementShape(r.model.elements, r.model.elements[id]!, () => 0)!.pieces();
    const gaps = Object.keys(r.model.elements).filter((id) => id.startsWith("picked-")).map((id) => measurePair(shape(id), shape("C1"), 10_000));
    expect(gaps.length).toBe(9);
    const tangents = Object.values(r.model.elements).filter((e) => isTangentJoint(r.model.elements, e));
    expect(tangents).toHaveLength(0);
    const region = { min: { x: -100, y: -500, z: 0 }, max: { x: 6100, y: 500, z: 3500 } };
    const near = bodiesNear(r.model, region);
    expect(near.unread).toEqual([]);
    expect(near.bodies.filter((b) => b.id.startsWith("picked-"))).toHaveLength(9); // 5 straights + 4 measured bends
    for (const g of gaps) expect(g.kind === "gap" && g.gapMm >= 100 - 1e-6).toBe(true);
  });
});
