/**
 * @jest-environment node
 *
 * The SDPWS design on a real model: the two-story example house with its stated allowables replaced by wood structural
 * panel assemblies. The Code of Record gates it, the record and the assemblies age the review, and a system that states
 * allowables reads exactly as before.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, structural, type ScriptContext } from "@permitzip/bim-script";
import house from "../../bim-script/examples/residential-lateral-system";
import { lateralSystemOf, lateralSystems, type LateralSettings } from "../src";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:sdpws" }));
  if (out.kind !== "edits") throw new Error(JSON.stringify(out).slice(0, 500));
  return apply(model, out.batches);
}
const run = (m: ModelState, body: (ctx: ScriptContext) => void) => runOn(m, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const record = (edition: string, id = "det-sdpws"): Command => ({
  type: "record_determination", determinationId: id, subject: { kind: "model" }, key: "code_of_record.structural.sdpws", title: `SDPWS ${edition}`, value: `SDPWS ${edition}`,
  inputs: [{ key: "instrument", value: "SDPWS" }, { key: "edition", value: edition }, { key: "source_reference", value: "test: IBC 2024 Chapter 35" }],
  reasoning: "Test record.", decidedBy: "Test", decidedAt: "2026-12-25T00:00:00Z", edition, confidence: "low",
} as Command);

const T = "test: SDPWS-2021 Table 4.3A";
const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: "test: (2) 2x6 SPF" };
const wallSpec = {
  panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 4, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2,
  g: { value: 0.42, source: "test: NDS Table 12.3.3A" }, nominal: { plf: 1000, source: T }, ga: { kipsPerIn: 15, source: T }, chord, anchorSlip: { in: 0.125, source: "test: anchorage" },
};
const deckSpec = {
  panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 24, g: { value: 0.42, source: "test: NDS Table 12.3.3A" },
  nominal: { x: { plf: 600, ga: 6, source: "test: Table 4.2C" }, y: { plf: 450, ga: 6, source: "test: Table 4.2C" } }, chord, splices: [], maxDeflection: { in: 1, source: "test limit" },
};

let stated: ModelState;
beforeAll(async () => { stated = await runOn({ modelId: "sdpws", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, house); }, 90_000);
const read = (m: ModelState) => lateralSystemOf(m.elements, lateralSystems(m.elements)[0]!, "imperial")!;
const rewrite = (m: ModelState, change: (s: LateralSettings) => { wall?: object; deck?: object; options?: object; only?: string }) => run(m, (ctx) => {
  const s = read(m).settings;
  const c = change(s);
  const { unitShear: _u, ...rest } = s.wallTypes.SW1!;
  structural.lateralSystem(ctx, {
    id: read(m).id, basis: s.basis!, lines: s.lines.filter((l) => !c.only || l.supports === c.only),
    diaphragms: s.diaphragms.filter((d) => !c.only || d.id === c.only).map(({ allowable: _a, eccentricity: _e, ...d }) => ({ ...d, distribution: "flexible" as const, sdpws: { ...deckSpec, ...c.deck } as never })),
    wallTypes: { SW1: { ...rest, sdpws: { ...wallSpec, ...c.wall } as never } },
    options: { ...s.options, seismicDesignCategory: { sdc: "B", source: "test" }, drift: { wind: { maxRatio: 0.0025, source: "test: H/400" } }, ...c.options },
  });
});

describe("SDPWS design of a modeled house", () => {
  let sd: ModelState;
  beforeAll(async () => { sd = await rewrite(stated, () => ({})); }, 60_000);

  it("without the SDPWS record nothing is compared, and it says so", () => {
    const r = read(sd);
    expect(r.sdpws).toMatchObject({ ok: false, state: "missing" });
    expect(r.capacity.filter((c) => c.what === "unit_shear").every((c) => c.status === "refused" && c.capacity === null)).toBe(true);
    expect(r.findings.some((f) => f.code === "sdpws-record" && f.severity === "error")).toBe(true);
  });
  it("another edition is refused, two are ambiguous, a draft is not confirmed", () => {
    expect(read(apply(sd, [record("2015")])).sdpws).toMatchObject({ ok: false, state: "unsupported" });
    const both = apply(sd, [record("2021"), record("2015", "det-2")]);
    expect(read(both).sdpws?.ok).toBe(false);
  });
  it("under SDPWS 2021 each segment gets its capacity: 1000 x 0.92 / 2.0 wind, / 2.8 seismic", () => {
    const r = read(apply(sd, [record("2021")]));
    expect(r.sdpws?.ok).toBe(true);
    const walls = r.capacity.filter((c) => c.what === "unit_shear");
    expect(walls.length).toBeGreaterThan(8);
    const wide = r.segments.filter((s) => s.counted && s.aspect <= 2).map((s) => s.id);
    for (const c of walls.filter((x) => wide.includes(x.subject))) expect(c.capacity).toBeCloseTo(c.kind === "wind" ? 460 : 920 / 2.8, 6);
    // Shares add to one on every line and the forces still balance.
    for (const l of r.lines) expect(l.segments.reduce((t, s) => t + s.share, 0)).toBeCloseTo(1, 9);
    for (const e of r.equilibrium) expect(Math.abs(e.residual)).toBeLessThan(0.1);
    // Diaphragms: 600 x 0.92 / 2.0 for wind in x; each span inside 3:1; deflection worked out.
    expect(r.capacity.find((c) => c.what === "diaphragm" && c.kind === "wind" && c.subject.endsWith("(x)"))?.capacity).toBeCloseTo(276, 6);
    expect(r.capacity.filter((c) => c.what === "diaphragm_aspect").every((c) => c.status === "ok")).toBe(true);
    expect(r.diaphragmDeflections.length).toBeGreaterThan(0);
    // Drift for wind at H/400.
    const drift = r.capacity.filter((c) => c.what === "drift");
    expect(drift.length).toBeGreaterThan(0);
    expect(drift.every((c) => c.kind === "wind")).toBe(true);
  });
  it("too little capacity is an error naming the wall", async () => {
    const r = read(apply(await rewrite(stated, () => ({ wall: { nominal: { plf: 200, source: T } } })), [record("2021")]));
    expect(r.findings.some((f) => f.code === "over-capacity" && /unit shear/.test(f.message))).toBe(true);
    expect(r.complete).toBe(false);
  });
  it("two faces: the model's capacity is Kmin x Ga(c) on each segment, and both faces' sources are kept", async () => {
    // 1000/15 = 66.7 and 600/10 = 60 on SPF: 60 x 25 x 0.92 / 2 = 690 plf in wind.
    const otherFace = { kind: "wood_structural_panel", panel: "WSP inside", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, nominal: { plf: 600, source: "test: other face" }, ga: { kipsPerIn: 10, source: T }, jointsOffset: true };
    const m = apply(await rewrite(stated, () => ({ wall: { otherFace } })), [record("2021")]);
    const r = read(m);
    const wide = r.segments.filter((s) => s.counted && s.aspect <= 2).map((s) => s.id);
    const wind = r.capacity.filter((c) => c.what === "unit_shear" && c.kind === "wind" && wide.includes(c.subject));
    expect(wind.length).toBeGreaterThan(2);
    for (const c of wind) { expect(c.capacity).toBeCloseTo(690, 6); expect(c.source).toContain("test: other face"); }
    expect(r.findings.filter((f) => f.code === "sdpws-anchor-washer").every((f) => f.severity === "info" && /state anchorBolts/.test(f.message))).toBe(true);
    // Gypsum opposite, where walls share a line: refused, with no ratio.
    const g = read(apply(await rewrite(stated, () => ({ wall: { otherFace: { kind: "gypsum_wallboard", panel: "1/2 in gypsum", blocked: true, nominal: { plf: 200, source: "test: Table 4.3C" } } } })), [record("2021")]));
    const shared = g.capacity.filter((c) => c.what === "unit_shear" && /faces are unlike/.test(c.how ?? ""));
    expect(shared.length).toBeGreaterThan(0);
    expect(shared.every((c) => c.status === "refused" && c.capacity === null && c.ratio === null)).toBe(true);
    expect(g.complete).toBe(false);
  });
  it("an assembly outside the standard's conditions gets no capacity, whatever its demand", async () => {
    const deckOf = async (deck: object) => read(apply(await rewrite(stated, () => ({ deck })), [record("2021")]));
    const shear = (r: ReturnType<typeof read>) => r.capacity.filter((c) => c.what === "diaphragm" || c.what === "diaphragm_deflection");
    const tenD = { blocked: true, nail: { size: "10d common", edgeIn: 3, fieldIn: 12 }, edgeFramingIn: 2 };
    const nominal = (faceIn?: number) => ({ x: { plf: 5000, ga: 20, source: "test", faceIn }, y: { plf: 5000, ga: 20, source: "test", faceIn } });
    for (const [deck, says] of [
      [{ ...tenD, nominal: nominal() }, /State continuousEdgeFramingIn.*state faceIn/],
      [{ ...tenD, nominal: nominal(2), continuousEdgeFramingIn: 2 }, /2 in is stated at the continuous edges/],
      [{ ...tenD, nominal: nominal(3), continuousEdgeFramingIn: 3 }, /use the table's value for 2 in/],
      [{ nail: { size: "8d common", edgeIn: 8, fieldIn: 12 }, nominal: nominal() }, /over the 6 in maximum/],
    ] as const) {
      const r = await deckOf(deck);
      expect(shear(r).length).toBeGreaterThan(4);
      expect(shear(r).every((c) => c.status === "refused" && c.capacity === null && says.test(c.how ?? ""))).toBe(true);
      expect(r.diaphragmDeflections).toEqual([]);
      expect(r.complete).toBe(false);
    }
    const permitted = await deckOf({ ...tenD, nominal: nominal(2), continuousEdgeFramingIn: 3 });
    expect(permitted.capacity.filter((c) => c.what === "diaphragm").every((c) => c.status === "ok")).toBe(true);
    // The same on a shear wall: nails at 8 in are not in Table 4.3A.
    const wide = read(apply(await rewrite(stated, () => ({ wall: { nail: { size: "8d common", edgeIn: 8, fieldIn: 12 }, nominal: { plf: 5000, source: T } } })), [record("2021")]));
    expect(wide.capacity.filter((c) => c.what === "unit_shear" || c.what === "drift").every((c) => c.status === "refused")).toBe(true);
    expect(wide.deflections).toEqual([]);
  });
  it("does not pass drift when the missing hold-down location prevents sharing line forces", async () => {
    const model = await rewrite(stated, () => ({ wall: { nail: { size: "10d common", edgeIn: 4, fieldIn: 12 } } }));
    const r = read(apply(model, [record("2021")]));
    const checks = r.capacity.filter(c => c.what === "drift");
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every(c => c.status === "refused" && c.how?.includes("holdDownFace"))).toBe(true);
    expect(r.deflections).toEqual([]);
  });
  it("seismic drift from ASD forces is refused, never quietly compared", async () => {
    const r = read(apply(await rewrite(stated, () => ({ options: { drift: { seismic: { maxRatio: 0.02, cd: 4, ie: 1, source: "test: ASCE 7 Table 12.12-1" } } } })), [record("2021")]));
    expect(r.capacity.filter((c) => c.what === "drift").map((c) => c.status)).toEqual(expect.arrayContaining(["refused"]));
    expect(r.capacity.some((c) => c.what === "drift" && c.status !== "refused")).toBe(false);
  });
  it("the record and the assembly each age a review; a system of stated allowables does not see the record", async () => {
    const m = apply(sd, [record("2021")]);
    const reviewed = await run(m, (ctx) => structural.reviewLateralSystem(ctx, read(m).id, { by: "Test fixture", date: "2026-12-25", source: "sample", verified: [] }));
    expect(read(reviewed).review.state).toBe("current");
    const withdrawn = apply(reviewed, [{ type: "delete_elements", ids: ["det-sdpws"], policy: "disconnect" } as Command]);
    expect(read(withdrawn).review).toMatchObject({ state: "stale", changed: ["capacities"] });
    expect(read(apply(stated, [record("2021")])).signatures).toEqual(read(stated).signatures);
    expect(read(stated).sdpws).toBeNull();
  });
  it("states both an allowable and an assembly: refused", async () => {
    await expect(run(stated, (ctx) => {
      const s = read(stated).settings;
      structural.lateralSystem(ctx, { id: read(stated).id, basis: s.basis!, lines: s.lines, diaphragms: s.diaphragms, options: s.options, wallTypes: { SW1: { ...s.wallTypes.SW1!, sdpws: wallSpec as never } } });
    })).rejects.toThrow(/states both unitShear and sdpws/);
  });
  describe("diaphragm deflection only where Eq. 4.2-1 applies", () => {
    const IN = 25.4;
    const slabId = () => Object.values(stated.elements).find((e) => e.kind === "slab")!.id;
    let alone: ModelState;
    // The second floor on its own: with the roof's walls standing on it, the equation is refused for that.
    beforeAll(async () => { alone = await rewrite(stated, () => ({ only: slabId() })); }, 60_000);
    /** The house with its second floor's outline, given in inches from the house's corner, put in place of the 360 x 288 one. */
    const floorOf = (pts: readonly (readonly [number, number])[], from = alone) => {
      const m = apply(from, [record("2021")]);
      const slab = Object.values(m.elements).find((e) => e.kind === "slab")!;
      if (slab.kind !== "slab") throw new Error("no slab");
      const x0 = Math.min(...slab.outline.map((p) => p.x));
      const y0 = Math.min(...slab.outline.map((p) => p.y));
      return { id: slab.id, r: read({ ...m, elements: { ...m.elements, [slab.id]: { ...slab, outline: pts.map(([x, y]) => ({ x: x0 + x * IN, y: y0 + y * IN })) } } }) };
    };
    const inX = (f: ReturnType<typeof floorOf>) => ({
      shown: f.r.diaphragmDeflections.filter((d) => d.diaphragmId === f.id && d.dir === "x"),
      checks: f.r.capacity.filter((c) => c.what === "diaphragm_deflection" && c.subject === `${f.id} (x)`),
      why: f.r.findings.filter((x) => x.code === "deflection-incomplete" && x.message.includes(`${f.id}: deflection for load in x`)).map((x) => x.message),
    });
    const RECT = [[0, 0], [360, 0], [360, 288], [0, 288]] as const;

    it("a rectangle square to the load is worked out, by hand", () => {
      const { shown, checks, why } = inX(floorOf(RECT));
      const wind = shown.find((d) => d.kind === "wind")!;
      // 2600 lb over two lines and 30 ft: 43.33 plf. L = 24 ft less two half walls, 23.54 ft; W = 30 ft.
      const v = 2600 / 2 / 30;
      expect(wind.spanFt).toBeCloseTo(282.5 / 12, 6);
      expect(wind.bending).toBeCloseTo((5 * v * (282.5 / 12) ** 3) / (8 * 1_400_000 * 16.5 * 30), 6);
      expect(wind.shear).toBeCloseTo((0.25 * v * (282.5 / 12)) / 6000, 6);
      expect(checks.map((c) => c.status)).toEqual(["ok", "ok"]);
      expect(why).toEqual([]);
    });
    it("an extra corner along a side changes nothing", () => {
      expect(inX(floorOf([[0, 0], [150, 0], [360, 0], [360, 288], [0, 288]])).shown).toEqual(inX(floorOf(RECT)).shown);
    });
    it.each([
      ["a trapezoid", [[0, 0], [360, 0], [420, 288], [0, 288]], /trapezoid/],
      ["a skewed quadrilateral of one depth", [[-60, 0], [360, 0], [420, 288], [0, 288]], /skewed/],
      ["four sides, none parallel", [[-20, -10], [360, 0], [420, 340], [0, 288]], /four sides/],
      ["a notched outline", [[0, 0], [360, 0], [360, 288], [420, 288], [420, 330], [0, 330]], /not four/],
    ] as const)("%s is refused, with the reason and no number", (_name, pts, reason) => {
      const { shown, checks, why } = inX(floorOf(pts));
      expect(shown).toEqual([]);
      expect(checks.length).toBeGreaterThan(0);
      for (const c of checks) expect(c).toMatchObject({ status: "refused", ratio: null, capacity: null });
      expect(why).toHaveLength(1);
      expect(why[0]).toMatch(/Eq\. 4\.2-1 does not cover it/);
      expect(why[0]).toMatch(reason);
    });
    it("says why even where no limit is stated", async () => {
      const f = floorOf([[0, 0], [360, 0], [420, 288], [0, 288]], await rewrite(stated, () => ({ only: slabId(), deck: { maxDeflection: undefined } })));
      expect(inX(f).checks).toEqual([]);
      expect(inX(f).why[0]).toMatch(/trapezoid/);
      expect(f.r.findings.find((x) => x.code === "deflection-incomplete")?.severity).toBe("info");
    });
  });
});
