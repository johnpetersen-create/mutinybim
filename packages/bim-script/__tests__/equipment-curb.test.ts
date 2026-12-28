/**
 * @jest-environment node
 *
 * A curb or stand under equipment from a script. The kernel already stores a part's slab host and curb height
 * (`place_part.curbMm`, `set_part_host`), draws the curb, and reads both in `floating-equipment`; the kit could
 * not state either, so a heater "on a stand" was a part at a height with nothing recorded under it. `equipment.place({ onSlab, curb })`
 * and `equipment.setHost` say how high a part stands. They claim nothing about what holds it up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, canonicalJson, type BimElement, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, equipment, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const IN = 25.4;
const HEATER = "builtin:plumbing-water-heater-tank@1";
const READS = { all: true } as const;
const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
const square = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

function empty(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "equipment-curb", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

async function land(body: (ctx: ScriptContext) => void, from: ModelState = empty()): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(from, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:equipment-curb" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  let after: ModelState | undefined;
  const checked = checkScriptOutput(from, out, { features: SERVER_FEATURES, pictures: false, onAfterEdits(m) { after = m; } });
  if (!checked.ok || !after) throw new Error(JSON.stringify(checked));
  return after;
}

const part = (m: ModelState, id: string): PartInstance => {
  const el = m.elements[id];
  if (el?.kind !== "part") throw new Error(`no part ${id}`);
  return el;
};

function floor(ctx: ScriptContext): string {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
  return building.floor(ctx, { id: "slab", level: "L1", points: square(-10, -10, 40, 40), thickness: units.mm(200) });
}

describe("equipment.place with a curb", () => {
  it("seats the part at the slab top plus the curb and stores the curb height", async () => {
    const m = await land((ctx) => {
      const slab = floor(ctx);
      equipment.place(ctx, { id: "wh", level: "L1", type: HEATER, at: at(10, 10), onSlab: slab, curb: units.in(18), mark: "WH-1" });
    });
    const wh = part(m, "wh");
    expect(wh.curbMm).toBeCloseTo(18 * IN, 3);
    expect(wh.offsetMm).toBeCloseTo(18 * IN, 3);
    expect(wh.host).toEqual({ kind: "slab", elementId: "slab" });
  });

  it("states the stand: a height alone records no host and no curb, a curb records both", async () => {
    const m = await land((ctx) => {
      const slab = floor(ctx);
      equipment.place(ctx, { id: "stand", level: "L1", type: HEATER, at: at(10, 10), onSlab: slab, curb: units.in(18), mark: "WH-1" });
      equipment.place(ctx, { id: "hover", level: "L1", type: HEATER, at: at(25, 10), height: units.in(18), mark: "WH-2" });
    });
    expect([part(m, "stand").host?.kind, part(m, "stand").curbMm !== undefined]).toEqual(["slab", true]);
    expect([part(m, "hover").host, part(m, "hover").curbMm]).toEqual([undefined, undefined]);
    expect(part(m, "hover").offsetMm).toBeCloseTo(18 * IN, 3);
  });

  it("round-trips through save and reopen", async () => {
    const m = await land((ctx) => {
      const slab = floor(ctx);
      equipment.place(ctx, { id: "wh", level: "L1", type: HEATER, at: at(10, 10), onSlab: slab, curb: units.in(18) });
    });
    const reopened = JSON.parse(canonicalJson(m)) as ModelState;
    expect(part(reopened, "wh")).toMatchObject({ curbMm: 18 * IN, host: { kind: "slab", elementId: "slab" } });
  });

  it("leaves a placement with no curb exactly as before", async () => {
    const m = await land((ctx) => {
      const slab = floor(ctx);
      equipment.place(ctx, { id: "wh", level: "L1", type: HEATER, at: at(10, 10), onSlab: slab, mark: "WH-1" });
    });
    expect(part(m, "wh").curbMm).toBeUndefined();
    expect(part(m, "wh").offsetMm).toBe(0);
  });

  it.each([
    ["a curb with no slab", (ctx: ScriptContext) => equipment.place(ctx, { level: "L1", type: HEATER, at: at(10, 10), curb: units.in(6) }), /pass `onSlab` too/],
    ["a curb and a height", (ctx: ScriptContext) => equipment.place(ctx, { level: "L1", type: HEATER, at: at(10, 10), onSlab: "slab", curb: units.in(6), height: units.in(6) }), /takes no `height`/],
    ["a negative curb", (ctx: ScriptContext) => equipment.place(ctx, { level: "L1", type: HEATER, at: at(10, 10), onSlab: "slab", curb: units.in(-6) }), /./],
    ["a curb that is not a length", (ctx: ScriptContext) => equipment.place(ctx, { level: "L1", type: HEATER, at: at(10, 10), onSlab: "slab", curb: units.of("angle", 5, "deg" as never) }), /length/],
  ])("refuses %s", async (_name, place, why) => {
    await expect(land((ctx) => { floor(ctx); place(ctx); })).rejects.toThrow(why);
  });
});

describe("equipment on a roof", () => {
  const roof = (ctx: ScriptContext, slopeRise?: number) => building.roof(ctx, {
    level: "L1", points: square(0, 0, 40, 20), thickness: units.in(10), baseOffset: units.ft(12),
    ...(slopeRise === undefined ? { form: "flat" as const } : { form: "shed" as const, slopeRise, slopeDirectionDeg: 90 }),
  });
  const FLAT_TOP = 12 * 12 * IN + 10 * IN;

  it.each([["flat", undefined, 0], ["pitched", 0.25, 10 * 0.25 * 12 * IN]] as const)("seats a part on a %s roof where its origin is, with a curb or without", async (_form, slopeRise, rise) => {
    const m = await land((ctx) => {
      const id = roof(ctx, slopeRise);
      equipment.place(ctx, { id: "curbed", level: "L1", type: HEATER, at: at(10, 10), onSlab: id, curb: units.in(14) });
      equipment.place(ctx, { id: "bare", level: "L1", type: HEATER, at: at(20, 10), onSlab: id });
      equipment.place(ctx, { id: "stated", level: "L1", type: HEATER, at: at(30, 10), onSlab: id, height: units.ft(14) });
    });
    expect(part(m, "curbed").offsetMm).toBeCloseTo(FLAT_TOP + rise + 14 * IN, 0);
    expect(part(m, "curbed").curbMm).toBeCloseTo(14 * IN, 3);
    expect(part(m, "bare").offsetMm).toBeCloseTo(FLAT_TOP + rise, 0);
    expect(part(m, "bare").curbMm).toBeUndefined();
    // A height given is the height it gets; the check says when that isn't on the roof.
    expect(part(m, "stated").offsetMm).toBeCloseTo(14 * 12 * IN, 3);
    for (const id of ["curbed", "bare", "stated"]) expect(part(m, id).host?.kind).toBe("slab");
  });

  it("stands a placed part on a roof with setHost, and refuses one past the roof's edge", async () => {
    const placed = await land((ctx) => {
      building.roof(ctx, { id: "roof", level: "L1", points: square(0, 0, 40, 20), thickness: units.in(10), baseOffset: units.ft(12), form: "flat" });
      equipment.place(ctx, { id: "wh", level: "L1", type: HEATER, at: at(10, 10) });
      equipment.place(ctx, { id: "off", level: "L1", type: HEATER, at: at(60, 10) });
    });
    const seated = await land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "roof", curb: units.in(12) }), placed);
    expect(part(seated, "wh").offsetMm).toBeCloseTo(FLAT_TOP + 12 * IN, 3);
    await expect(land((ctx) => equipment.setHost(ctx, { parts: "off", onSlab: "roof" }), placed)).rejects.toThrow(/isn't over roof roof on Level 1: its insertion point is outside the roof/);
  });
});

describe("equipment.setHost", () => {
  it("raises a placed part onto a stand, changes it, and takes it off", async () => {
    const placed = await land((ctx) => {
      const slab = floor(ctx);
      equipment.place(ctx, { id: "wh", level: "L1", type: HEATER, at: at(10, 10), onSlab: slab, mark: "WH-1" });
    });
    const raised = await land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "slab", curb: units.in(12) }), placed);
    expect(part(raised, "wh").curbMm).toBeCloseTo(12 * IN, 3);
    expect(part(raised, "wh").offsetMm).toBeCloseTo(12 * IN, 3);
    const higher = await land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "slab", curb: units.in(18) }), raised);
    expect(part(higher, "wh").curbMm).toBeCloseTo(18 * IN, 3);
    const kept = await land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "slab" }), higher);
    expect(part(kept, "wh").curbMm).toBeCloseTo(18 * IN, 3);
    const lowered = await land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "slab", curb: null }), higher);
    expect([part(lowered, "wh").curbMm, part(lowered, "wh").offsetMm]).toEqual([undefined, 0]);
    const off = await land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: null }), higher);
    expect(part(off, "wh").host).toBeUndefined();
  });

  it("seats a list of placement results and existing ids without changing part identity", async () => {
    const seated = await land((ctx) => {
      const slab = floor(ctx);
      const a = equipment.place(ctx, { id: "a", level: "L1", type: HEATER, at: at(5, 5), mark: "WH-A" });
      equipment.place(ctx, { id: "b", level: "L1", type: HEATER, at: at(20, 5), mark: "WH-B" });
      equipment.setHost(ctx, { parts: [a, "b"], onSlab: slab, curb: units.mm(250) });
    });
    for (const id of ["a", "b"]) {
      expect(part(seated, id)).toMatchObject({ id, mark: "WH-" + id.toUpperCase(), host: { kind: "slab", elementId: "slab" }, curbMm: 250, offsetMm: 250 });
    }
    await expect(land(ctx => equipment.setHost(ctx, { parts: [], onSlab: "slab" }), seated)).rejects.toThrow(/at least one part/);
  });

  it("refuses a curb with no slab, an unknown option, and a slab that isn't there", async () => {
    const placed = await land((ctx) => { floor(ctx); equipment.place(ctx, { id: "wh", level: "L1", type: HEATER, at: at(10, 10), onSlab: "slab" }); });
    await expect(land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: null, curb: units.in(6) }), placed)).rejects.toThrow(/needs a slab/);
    await expect(land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "slab", stand: units.in(6) } as never), placed)).rejects.toThrow(/stand/);
    await expect(land((ctx) => equipment.setHost(ctx, { parts: "wh", onSlab: "no-slab" }), placed)).rejects.toThrow();
  });
});
