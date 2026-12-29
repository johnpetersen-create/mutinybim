/**
 * @jest-environment node
 *
 * A valve goes on a pipe drawn earlier in the same preview, as it does on one already saved (#284).
 * Passing what the route call returned used to be refused as "not a straight pipe segment in the working model".
 */
import { DEFAULT_SETTINGS, canonicalJson, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, mechanical, plumbing, routes, runScript, sliceModel, units, type RouteHandle, type ScriptContext } from "../src";

installFirstPartyAddOns();
const FT = 304.8;
const commit = (m: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, c) => {
  const r = executeCommand(cur, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (cur.revision + 1) as Revision };
}, m));
const base = commit({ modelId: "acc-284", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);

async function preview(m: ModelState, fn: (ctx: ScriptContext) => void) {
  const s = defineScript({ kind: "route", reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting"] }, parameters: {}, run: fn });
  return runScript(s, { slice: { ...sliceModel(m, s.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "acc-284" });
}
async function edits(m: ModelState, fn: (ctx: ScriptContext) => void): Promise<ModelState> {
  const r = await preview(m, fn);
  if (r.kind !== "edits") throw new Error(JSON.stringify(r));
  return commit(m, r.batches);
}
const at = (x: number, y = 0) => ({ x: units.ft(x), y: units.ft(y) });
const main = (ctx: ScriptContext, points = [at(0), at(20)]): RouteHandle =>
  routes.along(ctx, { id: "main", level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: { id: "cw", kind: "domestic_cold_water" }, height: units.ft(9), points });
const valve = (m: ModelState): RunFitting => {
  const el = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "accessory");
  if (!el) throw new Error("no valve");
  return el;
};

describe("a ball valve on a pipe drawn in the same preview", () => {
  it.each<[string, (h: RouteHandle) => string | RouteHandle]>([
    ["by segment id", (h) => h.segment(1)],
    ["by what the route returned", (h) => h],
    ["by the run's id", (h) => h.prefix],
  ])("%s", async (_, ref) => {
    const m = await edits(base, (ctx) => { plumbing.placeAccessory(ctx, { segment: ref(main(ctx)), kind: "ball_valve", at: units.ft(5) }); });
    expect(valve(m)).toMatchObject({ family: "pipe.valve.ball", host: { segmentId: "main-s1", s: 5 * FT } });
    expect((m.elements["main-s1"] as RunSegment).branches).toEqual([valve(m).id]);
    expect(validateModel(m)).toEqual([]);
  });

  it("is the same model as placing it after the pipe is saved", async () => {
    const put = (ctx: ScriptContext, segment: string | RouteHandle) => { plumbing.placeAccessory(ctx, { id: "bv-1", segment, kind: "ball_valve", at: units.ft(5) }); };
    const together = await edits(base, (ctx) => put(ctx, main(ctx)));
    const saved = await edits(await edits(base, (ctx) => { main(ctx); }), (ctx) => put(ctx, "main"));
    expect(canonicalJson(saved.elements["bv-1"])).toBe(canonicalJson(together.elements["bv-1"]));
    expect(canonicalJson(saved.elements["main-s1"])).toBe(canonicalJson(together.elements["main-s1"]));
  });

  it("works from the mechanical kit too", async () => {
    const m = await edits(base, (ctx) => { mechanical.placeAccessory(ctx, { segment: main(ctx), family: "pipe.valve.ball", at: units.ft(5) }); });
    expect(valve(m).host?.segmentId).toBe("main-s1");
  });
});

describe("a refusal", () => {
  it.each<[string, (ctx: ScriptContext) => void, RegExp]>([
    ["a run with a bend names its pieces", (ctx) => { plumbing.placeAccessory(ctx, { segment: main(ctx, [at(0), at(20), at(20, 10)]), kind: "ball_valve", at: units.ft(5) }); }, /"main" has 2 straight pieces.*main-s1 \(20'-0"\), main-s2 \(10'-0"\)/],
    ["a pipe that isn't there", (ctx) => { main(ctx); plumbing.placeAccessory(ctx, { segment: "other-s1", kind: "ball_valve", at: units.ft(5) }); }, /no straight pipe segment "other-s1".*another preview/],
    ["past the end", (ctx) => { plumbing.placeAccessory(ctx, { segment: main(ctx), kind: "ball_valve", at: units.ft(25) }); }, /past its end/],
  ])("%s, and saves nothing", async (_, fn, words) => {
    const before = canonicalJson(base);
    await expect(preview(base, fn)).rejects.toThrow(words);
    expect(canonicalJson(base)).toBe(before);
  });
});

describe("identifying the exact accessory host", () => {
  const other = (ctx: ScriptContext, id: string) => routes.along(ctx, {
    id, level: "L1", domain: "pipe", size: routes.pipe(units.in(1), "copper"),
    system: { id: "cw", kind: "domestic_cold_water" }, height: units.ft(9), points: [at(0, 5), at(20, 5)],
  });

  it("does not send a run handle to another run's segment with the same id", async () => {
    const m = await edits(base, (ctx) => {
      main(ctx);
      const second = other(ctx, "main-s1");
      mechanical.placeAccessory(ctx, { segment: second, family: "pipe.valve.ball", fromEnd: units.ft(5) });
    });
    expect(valve(m).host).toMatchObject({ segmentId: "main-s1-s1", s: 15 * FT });
    expect((m.elements["main-s1"] as RunSegment).branches).toEqual([]);
    expect(validateModel(m)).toEqual([]);
  });

  it("does not infer a host from an unrelated, longer route id", async () => {
    await expect(preview(base, (ctx) => {
      other(ctx, "main-s1-other");
      plumbing.placeAccessory(ctx, { segment: "main", kind: "ball_valve", at: units.ft(3) });
    })).rejects.toThrow(/no straight pipe segment "main"/);
  });

  it("does not guess a saved run has just one piece from a partial read", async () => {
    const saved = await edits(base, (ctx) => { main(ctx, [at(0), at(20), at(20, 10)]); });
    const s = defineScript({
      kind: "route", reads: { levels: true, ids: ["main-s1"] }, parameters: {},
      run(ctx) { plumbing.placeAccessory(ctx, { segment: "main", kind: "ball_valve", fraction: 0.25 }); },
    });
    await expect(runScript(s, { slice: { ...sliceModel(saved, s.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "partial" })).rejects.toThrow(/exact segment id/);
  });

  it("rejects an extra unit label on a station in each kit", async () => {
    const at = { ...units.ft(5), unit: "mm" };
    await expect(preview(base, (ctx) => { plumbing.placeAccessory(ctx, { segment: main(ctx), kind: "ball_valve", at }); })).rejects.toThrow(/extra unit/);
    await expect(preview(base, (ctx) => { mechanical.placeAccessory(ctx, { segment: main(ctx), family: "pipe.valve.ball", at }); })).rejects.toThrow(/extra unit/);
  });
});
