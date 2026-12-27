/**
 * @jest-environment node
 *
 * A lateral system read against a model built by the residential-lateral-system example (a 30 ft x 24 ft two-story
 * wood house, flexible floor and roof, four lines a storey), through the script kit: equilibrium by hand, the checks,
 * a duct through a hold-down's chord, the kit's refusals, the review going stale on forces and on geometry, and a
 * system rewritten in place.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import house from "../../bim-script/examples/residential-lateral-system";
import { lateralSystemOf, lateralSystems, LATERAL_SYSTEM_BODY } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const LB = 4.4482216152605;
const lb = (n: number) => n / LB;
const empty = (): ModelState => ({ modelId: "lateral", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:lateral" }));
  if (output.kind !== "edits") throw new Error(`script refused: ${JSON.stringify(output).slice(0, 600)}`);
  return { output, model: apply(model, output.batches) };
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const refusal = async (model: ModelState, body: (ctx: ScriptContext) => void): Promise<string> => {
  const slice = sliceModel(model, { all: true }, [], FEATURES);
  try {
    const out = await withUpgradePolicy(() => true, () => runScript(defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } }), { slice, values: {}, scriptHash: "sha256:lateral" }));
    return out.kind === "edits" ? "" : JSON.stringify(out);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};
interface Found { readonly rule: string; readonly severity: string; readonly message: string }
const found = async (m: ModelState, rule: string) => {
  const out = await run(m, (ctx) => ctx.report("f", checks.clashes(ctx, { onlyRules: [rule] })));
  return (out.output.report?.find((x) => x.label === "f")?.value ?? []) as readonly Found[];
};

let built: ModelState;
beforeAll(async () => {
  built = (await runOn(empty(), house)).model;
}, 90_000);

const systemOf = (m: ModelState): BimElement => lateralSystems(m.elements)[0]!;
const readOf = (m: ModelState) => lateralSystemOf(m.elements, systemOf(m), "imperial")!;
const { ft, in: inch } = units;
const X0 = 1300 * 12;
const Y0 = -420 * 12;

describe("lateral system from the model", () => {
  it("the example's house: a rigid roof with torsion, every case balanced, every force at a footing", () => {
    const r = readOf(built);
    expect(r.codeOfRecord.ok).toBe(true);
    // The example ends with the roof rigid and 5% accidental eccentricity: each roof case both ways.
    expect(r.cases.map((c) => c.id)).toEqual(["x-wind+e", "x-wind-e", "x-seismic+e", "x-seismic-e", "y-wind+e", "y-wind-e", "y-seismic+e", "y-seismic-e"]);
    for (const e of r.equilibrium) {
      expect(Math.abs(lb(e.residual))).toBeLessThan(0.01);
      expect(lb(e.unresolved)).toBeCloseTo(0, 6);
    }
    expect(lb(r.equilibrium.find((e) => e.caseId === "x-wind+e")!.applied)).toBeCloseTo(2400 + 2600, 3);
    // The roof's x lines take its 2400 lb together, whichever way the eccentricity goes.
    for (const c of ["x-wind+e", "x-wind-e"]) {
      const f = (id: string) => lb(r.lineResults.find((x) => x.lineId === id && x.caseId === c)!.force);
      expect(f("RA") + f("RB")).toBeCloseTo(2400, 3);
      // ...and the floor's x lines take their own 2600 lb plus what the roof's lines hand them.
      expect(f("FA") + f("FB")).toBeCloseTo(5000, 3);
    }
    expect(r.complete).toBe(true);
    // 3D: a hold-down marker at each end of each segment that takes tension.
    expect(LATERAL_SYSTEM_BODY.solids(systemOf(built), { elements: built.elements, floorMm: 0 } as never)?.length).toBeGreaterThan(0);
  });

  it("the checks: no error, the chords through walls below, and a duct through a hold-down's chord", async () => {
    expect(await found(built, "struct.lateral_load_path")).toEqual([]);
    const review = await found(built, "struct.lateral_review");
    expect(review.filter((w) => /post and a continuous tie/.test(w.message))).toHaveLength(3);
    expect(await found(built, "struct.lateral_coordination")).toEqual([]);
    // A 6 in. duct across the lower south wall at 4 ft, through the end post of its 12 ft segment (18 ft from the corner).
    const lower = Object.values(built.elements).find((l) => l.kind === "level" && l.name === "LAT Level 1")!.id;
    const ducted = (await run(built, (ctx) => {
      routes.along(ctx, { id: "duct", level: lower, domain: "duct", size: routes.round(inch(6)), height: ft(4), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: inch(X0 + 216), y: inch(Y0 - 24) }, { x: inch(X0 + 216), y: inch(Y0 + 24) }] });
    })).model;
    const clash = await found(ducted, "struct.lateral_coordination");
    expect(clash.some((c) => /passes through the chord and hold-down at FA-.*-3 start/.test(c.message))).toBe(true);
  });

  it("a script that reads part of the model: a lateral system needs everything it reads, and any other component needs none of it", async () => {
    const clash = (m: ModelState, reads: object) => runOn(m, defineScript({ kind: "layout", parameters: {}, reads: reads as never, run: (ctx) => ctx.report("f", checks.clashes(ctx, { onlyRules: ["struct.lateral_coordination"] })) }));
    const all = ["wall", "opening", "slab", "architecture.roof", "determination", "component", "level"];
    const without = (k: string) => ({ kinds: all.filter((x) => x !== k) });
    // The levels and the ASCE 7 record come with every read, so leaving those two out still brings the whole model.
    for (const kind of ["wall", "opening", "slab", "architecture.roof"]) {
      await expect(clash(built, without(kind))).rejects.toThrow(`To run struct.lateral_coordination on a lateral system, include ${kind} in reads.kinds or set reads.all to true.`);
    }
    await expect(clash(built, { kinds: ["component"] })).rejects.toThrow("include wall, opening, slab, architecture.roof, determination, level in reads.kinds");
    // Read whole, it runs, by kinds or by all.
    await clash(built, { kinds: all });
    await clash(built, { all: true });
    // The same house with no lateral system: its footings are components, and the check has nothing to read for them.
    const plain = apply(built, [{ type: "delete_elements", ids: [systemOf(built).id], policy: "disconnect" }]);
    expect(Object.values(plain.elements).some((e) => e.kind === "component")).toBe(true);
    const { output } = await clash(plain, { kinds: ["component"] });
    expect(output.report?.find((x) => x.label === "f")?.value).toEqual([]);
  });

  it("tracks which footings take base shear and where they stand, even with unchanged chords", async () => {
    const review = async (m: ModelState) => (await run(m, (ctx) => {
      structural.reviewLateralSystem(ctx, systemOf(m).id, { by: "Test fixture", date: "2026-12-23", source: "sample", verified: ["*"] });
    })).model;
    const level = Object.values(built.elements).find((el) => el.kind === "level" && el.name === "LAT Level 1")!.id;
    const away = (await run(await review(built), (ctx) => {
      building.footing(ctx, { id: "extra", level, at: { x: inch(X0 + 180), y: inch(Y0 + 165.25) }, width: inch(24), thickness: inch(10) });
    })).model;
    expect(readOf(away).review.state).toBe("current");
    const move = (m: ModelState, x: number, y: number) => apply(m, [{ type: "move_elements", ids: ["extra"], delta: { x, y } } as Command]);
    // Move 120 inches north under the middle of FB. The pad and strip now split the shear equally.
    const shared = move(away, 0, 3048);
    const r = readOf(shared);
    const shear = r.lineResults.find((l) => l.lineId === "FB" && l.caseId === "x-wind+e")!.force;
    expect(Math.abs(shear)).toBeGreaterThan(0);
    expect(r.foundations.find((f) => f.id === "extra" && f.caseId === "x-wind+e")?.shearX).toBeCloseTo(shear / 2, 5);
    expect(r.chords).toEqual(readOf(away).chords);
    expect(r.review).toMatchObject({ state: "stale", changed: ["geometry"] });
    expect(readOf(move(shared, 0, -3048)).review.state).toBe("current");

    const checked = await review(shared);
    const shifted = move(checked, 75, 0);
    expect(readOf(shifted).foundations).toEqual(readOf(checked).foundations);
    expect(readOf(shifted).review).toMatchObject({ state: "stale", changed: ["geometry"] });
    expect(readOf(move(shifted, -75, 0)).review.state).toBe("current");
  });

  it("a lower wall taken away: the upper chords over it reach nothing, and the line loses its wall", async () => {
    const r = readOf(built);
    const east = r.lines.find((l) => l.id === "F2")!.walls[0]!;
    const m = apply(built, [{ type: "delete_elements", ids: [east], policy: "disconnect" } as Command]);
    const errors = await found(m, "struct.lateral_load_path");
    expect(errors.some((e) => /F2/.test(e.message))).toBe(true);
    expect(readOf(m).complete).toBe(false);
  });

  it("refuses what it can't hold: an unknown wall, a type not stated, a verified id that isn't the system's", async () => {
    const sys = systemOf(built).id;
    expect(await refusal(built, (ctx) => { structural.lateralSystem(ctx, { basis: { basis: "asd", source: "test basis" }, diaphragms: [], lines: [{ id: "A", direction: "x", supports: "nope", walls: [{ wall: "no-such-wall", type: "SW1" }] }], wallTypes: {} }); })).toMatch(/no-such-wall, which is not a wall/);
    const r = readOf(built);
    const wall = r.lines[0]!.walls[0]!;
    const diaphragm = r.diaphragms[0]!.id;
    expect(await refusal(built, (ctx) => { structural.lateralSystem(ctx, { basis: { basis: "asd", source: "test basis" }, diaphragms: [{ id: diaphragm, distribution: "flexible", forces: {} }], lines: [{ id: "A", direction: "x", supports: diaphragm, walls: [{ wall, type: "SW9" }] }], wallTypes: {} }); })).toMatch(/SW9, which is not a stated shear wall type/);
    expect(await refusal(built, (ctx) => { structural.reviewLateralSystem(ctx, sys, { by: "Test Engineer", date: "2026-12-23", source: "test package", verified: ["FA-made-up:start"] }); })).toMatch(/not a chord end or footing/);
    expect(await refusal(built, (ctx) => { structural.lateralSystemOf(ctx, "not-a-system"); })).toMatch(/no lateral system not-a-system/);
  });

  it("a review goes stale when a wall moves or the forces are rewritten in place", async () => {
    const sys = systemOf(built).id;
    const reviewed = (await run(built, (ctx) => structural.reviewLateralSystem(ctx, sys, { by: "Test Engineer, PE", date: "2026-12-23", source: "test package", verified: ["*"] }))).model;
    const info = (m: ModelState) => {
      let out: ReturnType<typeof structural.lateralSystemOf> | undefined;
      return run(m, (ctx) => { out = structural.lateralSystemOf(ctx, sys); ctx.report("read", out.review.state); }).then(() => out!);
    };
    expect((await info(reviewed)).review.state).toBe("current");
    // Move the upper north wall 6 in. south: the geometry changed.
    const north = readOf(reviewed).lines.find((l) => l.id === "RB")!.walls[0]!;
    const w = reviewed.elements[north];
    if (w?.kind !== "wall") throw new Error("no wall");
    const moved = apply(reviewed, [{ type: "move_elements", ids: [north], delta: { x: 0, y: -152.4 } } as Command]);
    const geom = await info(moved);
    expect(geom.review.state).toBe("stale");
    expect(geom.review.changed).toContain("geometry");
    // Rewritten in place with one force changed: still one system, the review stale on forces.
    const s = readOf(reviewed).settings;
    const roof = s.diaphragms[0]!;
    const rewritten = (await run(reviewed, (ctx) => {
      structural.lateralSystem(ctx, { id: sys, basis: s.basis!, diaphragms: [{ ...roof, forces: { ...roof.forces, x: { wind: { lb: 2800, source: "test: revised wind story force" } } } }, ...s.diaphragms.slice(1)], lines: s.lines, wallTypes: s.wallTypes, options: s.options });
    })).model;
    expect(lateralSystems(rewritten.elements)).toHaveLength(1);
    const forces = await info(rewritten);
    expect(forces.review.state).toBe("stale");
    expect(forces.review.changed).toEqual(["forces"]);
    expect(lb(forces.equilibrium.find((e) => e.case === "x-wind+e")!.applied.value)).toBeCloseTo(2800 + 2600, 1);
  });
});
