/**
 * @jest-environment node
 *
 * Wood floor framing read against a model, built with the script kit: a
 * 16 ft x 12 ft floor on Level 2 (10 ft), 3/4 in. deck, bearing on two 2x6
 * walls on Level 1, a 3-2x10 girder on posts at 8 ft, and one 4 ft x 3 ft
 * hole. Checks live regeneration, stable ids, refusals, saving (and saving
 * again), stale saved framing, clashes, and the NDS-gated member design.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ClashReport, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import { shaftCommand, withShafts } from "./fixtures/floor-shaft-pack";
import { STRUCTURAL_MATERIAL, FLOOR_FRAMING_BODY, FLOOR_FRAMING_PLAN_GRAPHICS, FLOOR_KEYS, floorFramingOf, floorMemberId, gravityTransferOf, memberConvex, readFloorSettings, floorFramingSheetSpec, savedFloorPartIds, runFloorMember, SAMPLE_SAWN_VALUES, saveWoodDesignCommand } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE];
const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "floor-framing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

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

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:floor-framing" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}
const report = <T,>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}'`);
  return row.value as T;
};

const hole = (x0: number, y0: number, x1: number, y1: number) => [{ x: ft(x0), y: ft(y0) }, { x: ft(x0), y: ft(y1) }, { x: ft(x1), y: ft(y1) }, { x: ft(x1), y: ft(y0) }];
const FLOOR_SPEC = (holes = [hole(10, 4, 14, 7)]) => ({ id: "FL2", level: "L2", points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(0.75), holes });
const FRAME = {
  floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], headerPlies: 2, trimmerPlies: 2, id: "FF1",
  // Posts stand on Level 1: 10 ft less the 3/4 in. deck below the top of the joists.
  girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts: [ft(0), ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }],
} as const;

/** The two levels, the bearing walls (their tops at 110 in.: the underside of the 2x10s) and the framed floor. */
async function framed(over: Record<string, unknown> = {}): Promise<ModelState> {
  return (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
    building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - 2.75), y: ft(0) }, to: { x: inch(192 - 2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    building.floor(ctx, FLOOR_SPEC());
    structural.frameFloor(ctx, { ...FRAME, ...over });
  })).model;
}
const read = (m: ModelState) => floorFramingOf(m.elements, m.elements.FF1!)!;
const keys = (m: ModelState) => read(m).members.map((x) => x.key).sort();
const errors = (m: ModelState) => read(m).findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);

describe("floor framing from the model", () => {
  it("frames the floor from the slab, its hole and the listed supports, under the deck", async () => {
    const m = await framed();
    expect(errors(m)).toEqual([]);
    const r = read(m);
    expect(r.complete).toBe(true);
    // Saved before girder-level supports were added, with only posts under G1.
    expect(r.signature).toBe("c5821797");
    expect(r.openings).toEqual([{ id: "hole1", headerPlies: 2, trimmerPlies: 2 }]);
    // The joists' top is the deck's underside: 120 - 0.75 = 119.25 in. above project zero, 0.75 in. below Level 2.
    expect(r.joistTopMm).toBeCloseTo(119.25 * 25.4, 6);
    const j1 = r.members.find((x) => x.key === "J1:wW-1>G1");
    expect(j1?.zTop).toBeCloseTo(-0.75 * 25.4, 6);
    expect(j1?.id).toBe(floorMemberId("FF1", "J1:wW-1>G1"));
    // Bearing on the west wall: from the rim's inside face (1.5 in.) to the wall's far face (5.5 in.): 4 in.
    expect(j1?.bearingMm?.[0]).toBeCloseTo(101.6, 1);
    expect(keys(m)).toEqual(expect.arrayContaining(["hole1-header-a1", "hole1-trimmer-b2:G1>wE-1", "J4:G1>H-hole1", "G1-post-2"]));
  });

  it("follows the floor: a moved hole moves its framing and keeps every other member's id", async () => {
    const m = await framed();
    const before = new Set(keys(m));
    const moved = (await run(m, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["FL2"], policy: "disconnect" } as Command);
      building.floor(ctx, FLOOR_SPEC([hole(10, 7, 14, 10)]));
    })).model;
    expect(errors(moved)).toEqual([]);
    const after = new Set(keys(moved));
    // The hole now crosses J6 and J7 (96 and 112 in.), not J4 and J5.
    expect(after.has("J6:G1>H-hole1")).toBe(true);
    expect(after.has("J4:G1>wE-1")).toBe(true);
    for (const k of ["J1:wW-1>G1", "J2:G1>wE-1", "G1-p1-1", "G1-post-3", "rim1", "band2"]) expect(before.has(k) && after.has(k)).toBe(true);
  });

  it("bears the joists on a beam by its section and its top: a plain narrow beam carries them, a high, sloped or rolled one is refused", async () => {
    // The east wall replaced by a 3.5 in. x 11.25 in. dropped beam on Level 1, its top at the joists' underside (110 in.).
    // A beam drawn as a plain rectangle has no section outline: its stated width and depth are its section.
    const onBeam = async (beam: Record<string, unknown>) => (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
      building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
      building.beam(ctx, { id: "B1", level: "L1", from: { x: inch(192 - 1.75), y: ft(0) }, to: { x: inch(192 - 1.75), y: ft(12) }, width: inch(3.5), depth: inch(11.25), startOffset: inch(110), endOffset: inch(110), ...beam });
      building.floor(ctx, FLOOR_SPEC([]));
      structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "B1"], id: "FF1" });
    })).model;
    // A 3.5 in. beam starting a quarter inch outside the slab is close to the
    // floor edge, but not under either the rim or joist. A stated seat cannot bridge air.
    const offEdge = recordNds(await onBeam({
      from: { x: inch(194), y: ft(0) }, to: { x: inch(194), y: ft(12) },
    }), "2018");
    const free = read(offEdge).members.find((j) => j.key.startsWith("J1:"))!;
    expect(free.ends?.[1]).toBe("none");
    expect(read(offEdge).findings.some((f) => f.code === "missing-support")).toBe(true);
    await expect(design(offEdge, free.key, { bearing_length_in: 3 })).rejects.toThrow(/nothing under its end/);
    const level = await onBeam({});
    expect(errors(level)).toEqual([]);
    const joists = read(level).members.filter((x) => x.role === "joist");
    expect(joists.length).toBeGreaterThan(0);
    expect(joists.every((j) => j.bearsOn?.[1] === "B1")).toBe(true);
    expect(joists.every((j) => j.ends?.[1] === "seat" && (j.bearingMm?.[1] ?? 0) > 0)).toBe(true);
    // A flush beam, its top at the joists' top: they hang off its side, so it gives them no seat to design with.
    const flush = recordNds(await onBeam({ startOffset: inch(119.25), endOffset: inch(119.25) }), "2018");
    expect(read(flush).members.filter((x) => x.role === "joist").every((j) => j.bearsOn?.[1] === "B1" && j.ends?.[1] === "hung" && j.bearingMm?.[1] === 0)).toBe(true);
    expect((await design(flush, "J1:wW-1>B1")).missing).toEqual(["bearing_length_in: state the bearing length at the end, hung from B1. The framing gives none there."]);
    const all = (m: ModelState) => read(m).findings.map((f) => `${f.severity}: ${f.message}`);
    // 2 in. too high, sloped 2 in. end to end, rolled 10°: each refused with its reason, leaving the joists' east ends on nothing.
    const b1 = level.elements.B1!;
    if (b1.kind !== "beam" || b1.placement?.kind !== "line") throw new Error("B1 is not a line beam");
    const rolled: ModelState = { ...level, elements: { ...level.elements, B1: { ...b1, placement: { ...b1.placement, rollDeg: 10 } } } };
    const cases: [ModelState, RegExp][] = [
      [await onBeam({ startOffset: inch(112), endOffset: inch(112) }), /^warning: the top of beam B1 is 0'-2" above the underside of the joists, and not at their top: it carries no joists/],
      [await onBeam({ endOffset: inch(112) }), /^warning: beam B1 slopes: it carries no joists/],
      [rolled, /^warning: beam B1 is rolled, so its top is not level across: it carries no joists/],
    ];
    for (const [m, why] of cases) {
      expect(all(m).some((f) => why.test(f))).toBe(true);
      expect(all(m).some((f) => /^error: No support under the joist ends at 16'-0"/.test(f))).toBe(true);
      expect(read(m).members.some((x) => x.bearsOn?.includes("B1"))).toBe(false);
    }
    // Moved 1 ft east of the joists' ends: the narrow beam is not under them, so they are over nothing at that end.
    const off = await onBeam({ from: { x: inch(192 + 12), y: ft(0) }, to: { x: inch(192 + 12), y: ft(12) } });
    expect(all(off).some((f) => /^error: No support under the joist ends at 16'-0"/.test(f))).toBe(true);
    expect(read(off).complete).toBe(false);
  });

  it("reports a missing support and refuses to save the incomplete framing", async () => {
    const m = await framed({ supports: ["wW-1"] });
    expect(errors(m).join(" ")).toMatch(/No support under the joist ends at 16'-0"/);
    await expect(run(m, (ctx) => { structural.saveFloorFraming(ctx, "FF1"); })).rejects.toThrow(/incomplete, and is not saved as if it were complete/);
  });

  it("a wall whose top is not at the joists carries nothing, and says by how much", async () => {
    const m = await framed();
    const low = (await run(m, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["wE-1"], policy: "disconnect" } as Command);
      building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - 2.75), y: ft(0) }, to: { x: inch(192 - 2.75), y: ft(12) }, thickness: inch(5.5), height: inch(108) });
    })).model;
    expect(low.elements["wE-1"]).toBeDefined();
    const r = read(low);
    expect(r.findings.find((f) => f.code === "support-not-bearing")?.message).toMatch(/the top of wall wE-1 is 0'-2" below the underside of the joists/);
    expect(r.complete).toBe(false);
  });

  it("frames the smallest square opening round a skewed hole, says so, and refuses one that then meets the girder", async () => {
    const m = await framed();
    const holed = async (dx: number) => (await run(m, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["FL2"], policy: "disconnect" } as Command);
      building.floor(ctx, FLOOR_SPEC([[{ x: ft(10 + dx), y: ft(4) }, { x: ft(11 + dx), y: ft(7) }, { x: ft(14 + dx), y: ft(6) }, { x: ft(13 + dx), y: ft(3) }]]));
    })).model;
    const skew = await holed(0);
    // Round (10, 4), (11, 7), (14, 6), (13, 3): 4 ft along the joists by 4 ft across.
    expect(read(skew).findings.find((f) => f.code === "opening-squared")).toMatchObject({ severity: "info", message: expect.stringMatching(/hole1 is not a rectangle square to the joists.*4'-0" along the joists by 4'-0" across/) });
    expect(read(skew).complete).toBe(true);
    expect(read(skew).members.filter((x) => x.role === "header").map((x) => Math.round(x.lengthMm))).toEqual([1219, 1219, 1219, 1219]);
    const met = await holed(-2);
    expect(read(met).findings.find((f) => f.code === "invalid-opening")?.message).toMatch(/hole1 is not framed: it crosses girder G1/);
    expect(read(met).complete).toBe(false);
  });

  it("frames a hosted shaft as it frames a drawn hole, follows it, and refuses openings that overlap", async () => {
    const drawn = await framed();
    const plain = (await run(drawn, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["FL2"], policy: "disconnect" } as Command);
      building.floor(ctx, FLOOR_SPEC([]));
    })).model;
    withShafts(() => {
      expect(read(plain).openings).toEqual([]);
      const m = apply(plain, [shaftCommand("SH1", "FL2", "L2", { x: 144 * 25.4, y: 66 * 25.4 }, 48 * 25.4, 36 * 25.4)]);
      const shape = (of: ModelState) => read(of).members.map((x) => [x.key, x.outline.map((p) => [Math.round(p.x), Math.round(p.y)])]);
      expect(shape(m)).toEqual(shape(drawn));
      expect(read(m).dependsOn).toContain("SH1");
      const moved = apply(m, [{ type: "delete_elements", ids: ["SH1"], policy: "disconnect" } as Command, shaftCommand("SH1", "FL2", "L2", { x: 144 * 25.4, y: 78 * 25.4 }, 48 * 25.4, 36 * 25.4)]);
      expect(read(moved).signature).not.toBe(read(m).signature);
      const twice = apply(m, [shaftCommand("SH2", "FL2", "L2", { x: 150 * 25.4, y: 66 * 25.4 }, 48 * 25.4, 36 * 25.4)]);
      expect(read(twice).findings.find((f) => f.code === "openings-overlap")?.message).toMatch(/^Floor FL2's openings can't be framed as drawn \(its holes and the voids of SH1, SH2\): holes 1 and 2 overlap/);
      expect(read(twice).members).toEqual([]);
    });
  });

  it("frames a floor turned under its joists, saves its angled parts where they are drawn, and clashes as cut", async () => {
    // The east wall and edge run from 16 ft at the south to 14 ft at the north.
    const m = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
      const in5 = 2.75 * Math.sqrt(1 + 1 / 36);
      building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
      building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - in5), y: ft(0) }, to: { x: inch(168 - in5), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
      building.floor(ctx, { ...FLOOR_SPEC([]), points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(14), y: ft(12) }, { x: ft(0), y: ft(12) }] });
      structural.frameFloor(ctx, { ...FRAME, girders: [] });
    })).model;
    expect(errors(m)).toEqual([]);
    const j1 = read(m).members.find((x) => x.key === "J1:wW-1>wE-1")!;
    const solid = memberConvex(j1, 0);
    // The cut end, both sides and the square end: three directions and up.
    expect(solid.normals).toHaveLength(4);
    const saved = (await run(m, (ctx) => { structural.saveFloorFraming(ctx, "FF1"); })).model;
    expect(read(saved).stale).toBe(false);
    for (const x of read(m).members) {
      const el = saved.elements[x.id] as unknown as { typeId: string; position: { x: number; y: number } };
      const type = saved.elements[el.typeId] as unknown as { definition: { geometry: { profile: [number, number][] }[] } };
      const body = type.definition.geometry[0]!.profile.map(([px, py]) => ({ x: px + el.position.x, y: py + el.position.y }));
      const box = (p: readonly { x: number; y: number }[]) => [Math.min(...p.map((q) => q.x)), Math.max(...p.map((q) => q.x)), Math.min(...p.map((q) => q.y)), Math.max(...p.map((q) => q.y))];
      box(body).forEach((v, i) => expect(Math.abs(v - box(x.outline)[i]!)).toBeLessThan(0.2));
    }
  });

  it("schedules a cantilever by its support, in either unit system", async () => {
    // The east wall moves in to 12 ft: from its middle at 144 in. to the rim's face at 190.5 in. is 46.5 in.
    const m = (await run(await framed(), (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["wE-1"], policy: "disconnect" } as Command);
      building.wall(ctx, { id: "wC", level: "L1", from: { x: ft(12), y: ft(0) }, to: { x: ft(12), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    })).model;
    const over = (await run(m, (ctx) => { structural.frameFloor(ctx, { ...FRAME, girders: [], headerPlies: 2, supports: ["wW-1", "wC-1"], cantilevers: [{ over: "wC-1", backspan: ft(11) }] }); })).model;
    // The 4 ft x 3 ft hole stands over the wall, so the joists it cuts have no support past it: refused, not guessed.
    expect(errors(over).join(" ")).toMatch(/No support under the joist ends/);
    const clear = (await run(over, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["FL2"], policy: "disconnect" } as Command);
      building.floor(ctx, FLOOR_SPEC([]));
    })).model;
    expect(errors(clear)).toEqual([]);
    const rows = (mm: ModelState) => {
      const spec = floorFramingSheetSpec(mm, { subjectId: "FF1" } as Parameters<typeof floorFramingSheetSpec>[1]);
      if ("refused" in spec) throw new Error(spec.refused);
      return spec.sections?.find((s) => s.title === "Cantilevers")?.rows;
    };
    expect(rows(clear)).toEqual([["wC-1", "8", "3'-10 1/2\"", "11'-9 1/4\""]]);
    expect(rows({ ...clear, settings: { ...clear.settings, unitSystem: "metric" } } as ModelState)?.[0]?.[2]).toMatch(/^1.181 mm$/);
    await expect(run(clear, (ctx) => { structural.frameFloor(ctx, { ...FRAME, girders: [], supports: ["wW-1", "wC-1"], cantilevers: [{ over: "wX", backspan: ft(8) }] }); })).rejects.toThrow(/wX is not one of this floor's supports or girders/);
  });

  it("states nothing it was not given: a missing spacing or plies at a hole is an input error", async () => {
    const m = await framed();
    const cleared = apply(m, [{ type: "set_element_values", elementIds: ["FF1"], values: { [FLOOR_KEYS.spacing]: null, [FLOOR_KEYS.headerPlies]: null } } as Command]);
    expect(errors(cleared).join(" ")).toMatch(/State joist spacing .*header plies at the floor's openings/);
  });

  it("reads a damaged stored value as a problem, never as empty", async () => {
    const m = await framed();
    const bad = apply(m, [{ type: "set_element_values", elementIds: ["FF1"], values: { [FLOOR_KEYS.girders]: "{not json" } } as Command]);
    expect(readFloorSettings(bad.elements.FF1!).problems).toEqual(["the girders is not valid JSON"]);
    expect(read(bad).complete).toBe(false);
  });

  it("a second framing set on the same floor frames nothing", async () => {
    const m = await framed();
    const twin = (await run(m, (ctx) => {
      ctx.edit({ type: "create_element", elementId: "FF0", levelId: "L2", kind: "component", category: "floor_framing", classId: "struct.floor_framing", placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 10, depthMm: 10 }, values: { [FLOOR_KEYS.floor]: "FL2" } } as Command);
    })).model;
    // FF0 sorts first, so it frames the floor (and asks for its settings); FF1 is the duplicate.
    expect(read(twin).duplicateOf).toBe("FF0");
    expect(read(twin).members).toEqual([]);
  });
});

describe("drawing floor framing", () => {
  it("draws one outline per member at medium and fine detail, nothing at coarse, and one prism per member under the deck", async () => {
    const m = await framed();
    const el = m.elements.FF1!;
    const n = read(m).members.length;
    const plan = (detail: string) => FLOOR_FRAMING_PLAN_GRAPHICS.planGraphics(el, { elements: m.elements, detail } as never) ?? [];
    expect(plan("coarse")).toEqual([]);
    expect(plan("fine")).toHaveLength(n);
    expect(plan("medium").every((g) => g.form === "polyline" && g.closed && g.pen === "thin")).toBe(true);
    const solids = FLOOR_FRAMING_BODY.solids(el, { elements: m.elements, floorMm: 3048 } as never) ?? [];
    expect(solids).toHaveLength(n);
    // The lumber its saved parts have. Without it they are drawn nearly black.
    expect(new Set(solids.map((s) => s.materialId))).toEqual(new Set([STRUCTURAL_MATERIAL.framingLumber]));
    // Every member is under the deck: the joists' top is 3/4 in. below the level.
    for (const s of solids) expect(s.shape.form === "prism" && s.shape.z1 <= 3048 - 19.05 + 1e-6).toBe(true);
  });
});

describe("saving floor framing as parts", () => {
  it("saves every member once, saves again to the same parts, and leaves a person's elements alone", async () => {
    const m = await framed();
    const n = read(m).members.length;
    const withMine = (await run(m, (ctx) => {
      building.wall(ctx, { id: "mine", level: "L1", from: { x: ft(20), y: ft(0) }, to: { x: ft(24), y: ft(0) }, thickness: inch(5.5), height: ft(8) });
    })).model;
    const s1 = (await run(withMine, (ctx) => { ctx.report("s", structural.saveFloorFraming(ctx, "FF1")); }));
    const once = s1.model;
    expect(report<{ parts: string[]; replaced: number }>(s1.output, "s").replaced).toBe(0);
    const parts = savedFloorPartIds(once.elements, "FF1");
    expect(parts).toHaveLength(n);
    expect(parts).toContain(floorMemberId("FF1", "J1:wW-1>G1"));
    // Saved: the set draws nothing, so nothing is drawn or checked twice.
    expect(FLOOR_FRAMING_BODY.solids(once.elements.FF1!, { elements: once.elements, floorMm: 3048 } as never)).toEqual([]);
    expect(read(once).stale).toBe(false);
    const s2 = await run(once, (ctx) => { ctx.report("s", structural.saveFloorFraming(ctx, "FF1")); });
    expect(report<{ replaced: number }>(s2.output, "s").replaced).toBe(n);
    const twice = s2.model;
    expect(savedFloorPartIds(twice.elements, "FF1")).toEqual(parts);
    expect(Object.keys(twice.elements).sort()).toEqual(Object.keys(once.elements).sort());
    expect(twice.elements.mine).toEqual(once.elements.mine);
    expect((twice.elements.FF1 as { values: Record<string, unknown> }).values[FLOOR_KEYS.saved]).toBe((once.elements.FF1 as { values: Record<string, unknown> }).values[FLOOR_KEYS.saved]);
  });

  it("is stale when the settings or the floor change after saving, and unsaves back to derived framing", async () => {
    const saved = (await run(await framed(), (ctx) => { structural.saveFloorFraming(ctx, "FF1"); })).model;
    const respaced = (await run(saved, (ctx) => { structural.frameFloor(ctx, { ...FRAME, spacing: inch(12) }); })).model;
    expect(read(respaced).stale).toBe(true);
    expect(read(respaced).findings.some((f) => f.code === "saved-stale")).toBe(true);
    const back = (await run(respaced, (ctx) => { ctx.report("u", structural.unsaveFloorFraming(ctx, "FF1")); }));
    expect(savedFloorPartIds(back.model.elements, "FF1")).toEqual([]);
    expect(read(back.model).saved).toBe(false);
  });
});

describe("floor framing clashes", () => {
  const clashes = async (m: ModelState, add: (ctx: ScriptContext) => void) => {
    const { output } = await run(m, (ctx) => {
      ctx.report("before", checks.clashReport(ctx, { scope: "all", types: ["hard", "structure"], detail: "full", maxFindings: 200 }));
      add(ctx);
      ctx.report("after", checks.clashReport(ctx, { scope: "all", types: ["hard", "structure"], detail: "full", maxFindings: 200 }));
    });
    const of = (label: string) => (report<ClashReport>(output, label).findings ?? []).filter((f) => f.elementIds.includes("FF1"));
    return { before: of("before"), after: of("after") };
  };

  it("does not clash with its own floor, its bearing walls or its own girder posts", async () => {
    const { before } = await clashes(await framed(), () => {});
    expect(before).toEqual([]);
  });

  it("reports a beam through the joists, naming the member, and cuts nothing", async () => {
    const m = await framed();
    const { after } = await clashes(m, (ctx) => {
      building.beam(ctx, { id: "B9", level: "L1", from: { x: ft(4), y: ft(1) }, to: { x: ft(4), y: ft(11) }, width: inch(3.5), depth: inch(12), startOffset: inch(116), endOffset: inch(116) });
    });
    const f = after.find((x) => x.elementIds.includes("B9"));
    expect(f?.message).toMatch(/^Floor framing member J\d+:wW-1>G1 \(joist, 2x10\) overlaps .* by /);
    expect(read(m).members.length).toBeGreaterThan(0);
  });

  it("reports a duct through the joists from the duct's side", async () => {
    const { after } = await clashes(await framed(), (ctx) => {
      routes.along(ctx, { id: "duct", level: "L1", domain: "duct", size: routes.round(inch(6)), height: inch(114), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: ft(4), y: ft(1) }, { x: ft(4), y: ft(11) }] });
    });
    expect(after.some((x) => x.elementIds.some((id) => id.startsWith("duct")))).toBe(true);
  });
});

const ndsDecision = (edition: string) => ({
  title: `Structural Code of Record — NDS ${edition}`, value: `NDS ${edition}`,
  inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: edition }, { key: "source_reference", value: "Test project NDS adoption record" }],
  reasoning: "Test record.", decidedBy: "Test Engineer", decidedAt: "2026-12-01T12:00:00Z", edition, confidence: "high" as const,
});
const recordNds = (m: ModelState, edition: string): ModelState => apply(m, [{ type: "record_determination", determinationId: "det-nds", subject: { kind: "model" }, key: "code_of_record.structural.nds", ...ndsDecision(edition) } as Command]);
const supersedeNds = (m: ModelState, edition: string): ModelState => apply(m, [{ type: "supersede_determination", determinationId: "det-nds", newDeterminationId: "det-nds-2", ...ndsDecision(edition) } as Command]);

// 10 psf dead and 40 psf live on a joist at 16 in.: 13.33 and 53.33 plf. Sample design values, not a real grade.
const JOIST_LOADS = {
  load_source: "Test: 10 psf dead, 40 psf live, 16 in. tributary width",
  material: "sawn_lumber", dead_plf: 13.33, live_plf: 53.33,
  fb_psi: SAMPLE_SAWN_VALUES.fb_psi, fv_psi: SAMPLE_SAWN_VALUES.fv_psi, fc_perp_psi: SAMPLE_SAWN_VALUES.fc_perp_psi, e_psi: SAMPLE_SAWN_VALUES.e_psi, emin_psi: SAMPLE_SAWN_VALUES.emin_psi,
  design_value_source: "SAMPLE values for the test", size_factor: 1.1, repetitive_member: true, compression_edge: "continuously_braced", live_deflection_limit: 360, total_deflection_limit: 240,
};
type Design = { status: string; missing: string[]; input: Record<string, unknown>; maxUtilisation: number | null; values: Record<string, unknown> };
const design = async (m: ModelState, member: string, extra: Record<string, unknown> = {}) =>
  report<Design>((await run(m, (ctx) => { ctx.report("d", structural.designFloorMember(ctx, { framing: "FF1", member, ...JOIST_LOADS, ...extra })); })).output, "d");

describe("floor member design under the NDS Code of Record", () => {
  it("is incomplete with no Code of Record, and runs NDS 2024 as 2024", async () => {
    const m = await framed();
    expect((await design(m, "J1:wW-1>G1")).missing.join(" ")).toMatch(/The project has no NDS Code of Record/);
    const d24 = await design(recordNds(m, "2024"), "J1:wW-1>G1");
    const d18 = await design(recordNds(m, "2018"), "J1:wW-1>G1");
    expect(d24.input).toMatchObject({ nds: { edition: "2024" } });
    expect(d24.missing).toEqual([]);
    expect(d24.maxUtilisation).toBe(d18.maxUtilisation);
  });

  it("checks a joist under NDS 2018 with the framing's span and bearing, worked by hand", async () => {
    const m = recordNds(await framed(), "2018");
    const d = await design(m, "J1:wW-1>G1");
    expect(d.status).toBe("passes");
    // From the framing: 69.85 mm (wall's bearing centre) to 2438.4 mm (girder centre) = 2368.55 mm = 7.771 ft; 4 in. bearing.
    // Bearing is the shorter of the two ends: 4 in. on the wall, half the 4.5 in. girder where the joist is cut over it.
    expect(d.input).toMatchObject({ span_ft: 7.771, plies: 1, thickness_in: 1.5, depth_in: 9.25, nds: { edition: "2018" } });
    expect(Number(d.input.bearing_length_in)).toBeCloseTo(2.25, 2);
    // M = wL²/8 = 66.66 x 7.771² / 8 = 503.2 lb-ft; S = 1.5 x 9.25² / 6 = 21.39 in³; fb = 503.2 x 12 / 21.39 = 282 psi.
    expect(Number(d.values.max_moment)).toBeCloseTo(503.2, 0);
  });

  it("refuses to take geometry from the caller, and needs the hanger's bearing for a member hung at both ends", async () => {
    const m = recordNds(await framed(), "2018");
    await expect(design(m, "J1:wW-1>G1", { span_ft: 20 })).rejects.toThrow(/leave out span_ft: the framing gives it/);
    const header = await design(m, "hole1-header-a1", { dead_plf: 40, live_plf: 160 });
    expect(header.missing.join(" ")).toMatch(/bearing_length_in/);
    const hb = await design(m, "hole1-header-a1", { dead_plf: 40, live_plf: 160, bearing_length_in: 1.5 });
    expect(hb.status).not.toBe("incomplete");
  });

  it("designs a doubled joist as the same two-ply member from either ply, on both sides of the girder", async () => {
    const m = recordNds(await framed({ joists: { 1: { double: true } } }), "2018");
    const plies = read(m).members.filter((x) => x.key.startsWith("J1"));
    expect(plies.map((x) => [x.key, x.assembly, x.ply])).toEqual([["J1:wW-1>G1", "2-2x10", 1], ["J1:G1>wE-1", "2-2x10", 1], ["J1b:wW-1>G1", "2-2x10", 2], ["J1b:G1>wE-1", "2-2x10", 2]]);
    expect(read(m).members.find((x) => x.key === "J2:wW-1>G1")).not.toHaveProperty("assembly");
    for (const piece of ["wW-1>G1", "G1>wE-1"]) {
      const [a, b] = [await design(m, `J1:${piece}`), await design(m, `J1b:${piece}`)];
      expect(a.input).toMatchObject({ plies: 2, thickness_in: 1.5, depth_in: 9.25 });
      expect({ ...a.input, member_key: "" }).toEqual({ ...b.input, member_key: "" });
      expect([a.status, a.maxUtilisation]).toEqual([b.status, b.maxUtilisation]);
    }
    // One 2x10 under the same load is worked harder than the pair.
    const single = await design(recordNds(await framed(), "2018"), "J1:wW-1>G1");
    expect(Number(single.maxUtilisation)).toBeGreaterThan(1.9 * Number((await design(m, "J1:wW-1>G1")).maxUtilisation));
  });

  it("refuses a member with an end on nothing, whatever bearing is stated", async () => {
    const joists = recordNds(await framed({ supports: ["wW-1"] }), "2018");
    await expect(design(joists, "J1:G1>none")).rejects.toThrow(/J1:G1>none has nothing under its end, so it is not designed/);
    const girder = recordNds(await framed({ girders: [{ ...FRAME.girders[0], posts: [ft(6), ft(12)] }] }), "2018");
    for (const extra of [{}, { bearing_length_in: 3.5 }]) await expect(design(girder, "G1-p1-1", extra)).rejects.toThrow(/G1-p1-1 has nothing under its start/);
    // Its other piece stands on two posts, and is designed on the shorter seat: half a 3.5 in. post where the girder is cut.
    expect((await design(girder, "G1-p1-2")).input).toMatchObject({ bearing_length_in: expect.closeTo(1.75, 2) });
  });

  it("does not cut or credit seats at posts that were never placed", async () => {
    const memberKey = "G1-p1-1";
    const valid = recordNds(await framed(), "2018");
    const { input } = await design(valid, memberKey);
    const save = saveWoodDesignCommand({ framingId: "FF1", openingId: null, memberKey, input, savedAt: "2026-12-25", revision: "A" }) as unknown as Command;
    const saved = apply(valid, [save]);
    const { postSize: _postSize, ...unsized } = FRAME.girders[0];
    for (const [code, girder] of [["post-base", { ...FRAME.girders[0], postBaseBelowJoists: inch(1) }], ["post-size", unsized]] as const) {
      const m = (await run(saved, (ctx) => {
        structural.frameFloor(ctx, { ...FRAME, girders: [girder] });
      })).model;
      const r = read(m);
      expect(r.findings.some((f) => f.code === code)).toBe(true);
      expect(r.members.some((x) => x.role === "post")).toBe(false);
      expect(r.members.find((x) => x.key === memberKey)).toMatchObject({ spanMm: 3657.6, ends: ["none", "none"], bearingMm: [0, 0] });
      const refusal = /G1-p1-1 has nothing under its start or its end/;
      for (const extra of [{}, { bearing_length_in: 3.5 }]) await expect(design(m, memberKey, extra)).rejects.toThrow(refusal);
      expect(() => apply(m, [save])).toThrow(refusal);
      const list = await run(m, (ctx) => { ctx.report("l", structural.woodDesigns(ctx, "FF1")); });
      expect(report<{ staleReasons: string[] }[]>(list.output, "l")[0]?.staleReasons.join(" ")).toMatch(refusal);
    }
  });

  it("needs a stated bearing where a girder ends on a wall or a beam, and never lengthens the post's own seat with it", async () => {
    const south = {
      wall: (ctx: ScriptContext) => building.wall(ctx, { id: "S", level: "L1", from: { x: ft(1), y: inch(2.75) }, to: { x: ft(15), y: inch(2.75) }, thickness: inch(5.5), height: inch(110) }),
      beam: (ctx: ScriptContext, id: string) => building.beam(ctx, { id, level: "L1", from: { x: ft(1), y: inch(1.75) }, to: { x: ft(15), y: inch(1.75) }, width: inch(3.5), depth: inch(11.25), startOffset: inch(110), endOffset: inch(110) }),
    };
    for (const [id, put] of [["S-1", south.wall], ["S", south.beam], ["post", south.beam]] as const) {
      const m = recordNds((await run(await framed(), (ctx) => {
        put(ctx, id);
        structural.frameFloor(ctx, { ...FRAME, supports: [...FRAME.supports, id], girders: [{ ...FRAME.girders[0], posts: [ft(6), ft(12)] }] });
      })).model, "2018");
      expect(read(m).members.find((x) => x.key === "G1-p1-1")).toMatchObject({ bearsOn: [id, "post"], ends: ["unstated", "seat"] });
      const open = await design(m, "G1-p1-1");
      expect([open.status, open.missing]).toEqual(["incomplete", [`bearing_length_in: state the bearing length at the start, on ${id}. The framing gives none there.`]]);
      // 3 in. on the wall: the 1.75 in. post seat still governs. 1 in. on the wall: that governs.
      expect((await design(m, "G1-p1-1", { bearing_length_in: 3 })).input).toMatchObject({ bearing_length_in: expect.closeTo(1.75, 2), stated_bearing_at: `the start, on ${id}` });
      const short = await design(m, "G1-p1-1", { bearing_length_in: 1 });
      expect(short.status).not.toBe("incomplete");
      expect(short.input.bearing_length_in).toBe(1);
      expect(runFloorMember(short.input).values.find((v) => v.key === "stated_bearing_at")?.value).toBe(`the start, on ${id}`);
      await expect(design(m, "G1-p1-1", { bearing_length_in: 1, stated_bearing_at: "nowhere" })).rejects.toThrow(/leave out stated_bearing_at/);
    }
  });

  it("tells a hanger from a seat: a tail joist needs its hanger's seat, and its wall end's own seat stays a limit", async () => {
    const m = recordNds(await framed(), "2018");
    expect(read(m).members.find((x) => x.key === "J4:G1>H-hole1")).toMatchObject({ ends: ["seat", "hung"] });
    expect((await design(m, "J4:G1>H-hole1")).missing).toEqual(["bearing_length_in: state the bearing length at the end, hung from H-hole1. The framing gives none there."]);
    expect((await design(m, "J4:G1>H-hole1", { bearing_length_in: 1.5 })).input.bearing_length_in).toBe(1.5);
    expect((await design(m, "J4:G1>H-hole1", { bearing_length_in: 6 })).input.bearing_length_in).toBeCloseTo(2.25, 2);
  });

  it("does not save a design that hides an end with no bearing, and marks one stale when a post becomes a wall", async () => {
    const m = recordNds(await framed(), "2018");
    const d = await design(m, "J4:G1>H-hole1", { bearing_length_in: 1.5 });
    const save = (input: Record<string, unknown>) => apply(m, [saveWoodDesignCommand({ framingId: "FF1", openingId: null, memberKey: "J4:G1>H-hole1", input, savedAt: "2026-12-25", revision: "A" }) as unknown as Command]);
    expect(() => save(d.input)).not.toThrow();
    const { stated_bearing_at: _at, ...silent } = d.input;
    expect(() => save(silent)).toThrow(/stated_bearing_at differ from the framing/);
    const { bearing_length_in: _b, ...none } = d.input;
    expect(() => save(none)).toThrow(/state the bearing length at the end, hung from H-hole1/);
    expect(() => save({ ...d.input, bearing_length_in: 6 })).toThrow(/bearing_length_in differ from the framing/);
    // G1's first piece on two posts, designed; then its first post is replaced by a wall.
    const girder = (await run(m, (ctx) => { structural.saveWoodDesign(ctx, structural.designFloorMember(ctx, { framing: "FF1", member: "G1-p1-1", ...JOIST_LOADS }), { revision: "A" }); })).model;
    const walled = (await run(girder, (ctx) => {
      building.wall(ctx, { id: "S", level: "L1", from: { x: ft(1), y: inch(2.75) }, to: { x: ft(15), y: inch(2.75) }, thickness: inch(5.5), height: inch(110) });
      structural.frameFloor(ctx, { ...FRAME, supports: [...FRAME.supports, "S-1"], girders: [{ ...FRAME.girders[0], posts: [ft(6), ft(12)] }] });
    })).model;
    const reasons = report<{ staleReasons: string[] }[]>((await run(walled, (ctx) => { ctx.report("l", structural.woodDesigns(ctx, "FF1")); })).output, "l")[0]?.staleReasons.join(" ");
    expect(reasons).toMatch(/stated_bearing_at was not stated, now "the start, on S-1"/);
  });

  it("saves a design, and it goes stale when the Code of Record or the member's span changes", async () => {
    const m = recordNds(await framed(), "2018");
    const saved = (await run(m, (ctx) => {
      const d = structural.designFloorMember(ctx, { framing: "FF1", member: "J1:wW-1>G1", ...JOIST_LOADS });
      structural.saveWoodDesign(ctx, d, { revision: "A", savedAt: "2026-12-23" });
    })).model;
    const list = async (mm: ModelState) => report<{ member: string; memberKey: string; stale: boolean; staleReasons: string[]; codeOfRecord: string }[]>((await run(mm, (ctx) => { ctx.report("l", structural.woodDesigns(ctx, "FF1")); })).output, "l");
    const [r] = await list(saved);
    expect(r).toMatchObject({ member: "floor_member", memberKey: "J1:wW-1>G1", stale: false, codeOfRecord: "NDS 2018" });
    expect((await list(supersedeNds(saved, "2024")))[0]?.staleReasons).toEqual(["The NDS Code of Record changed since the design: NDS 2018, now NDS 2024."]);
    const moved = (await run(saved, (ctx) => { structural.frameFloor(ctx, { ...FRAME, girders: [{ ...FRAME.girders[0], through: { x: ft(9), y: ft(6) } }] }); })).model;
    const [s] = await list(moved);
    expect(s?.stale).toBe(true);
    expect(s?.staleReasons.join(" ")).toMatch(/has no member J1:wW-1>G1 now|span_ft was 7\.771/);
  });

  it("keeps every finding on one framing set visible: two bad holes, and two designs stale at once, one also failing", async () => {
    type Found = { readonly id: string; readonly severity: string; readonly message: string };
    const found = async (mm: ModelState, rule: string) => report<readonly Found[]>((await run(mm, (ctx) => ctx.report("f", checks.clashes(ctx, { onlyRules: [rule] })))).output, "f");
    const skew = (x: number, y = 0) => [{ x: ft(x), y: ft(4 + y) }, { x: ft(x + 1), y: ft(7 + y) }, { x: ft(x + 3), y: ft(6 + y) }, { x: ft(x + 2), y: ft(3 + y) }];
    const holes = (await run(await framed(), (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["FL2"], policy: "disconnect" } as Command);
      building.floor(ctx, FLOOR_SPEC([skew(6), skew(7, 4.2)]));
    })).model;
    expect((await found(holes, "struct.floor_framing_inputs")).filter((f) => /is not framed: it crosses girder/.test(f.message)).map((f) => f.message.slice(0, 19)).sort())
      .toEqual(["Floor opening hole1", "Floor opening hole2"]);
    const m = recordNds(await framed(), "2018");
    const saved = (await run(m, (ctx) => {
      structural.saveWoodDesign(ctx, structural.designFloorMember(ctx, { framing: "FF1", member: "J1:wW-1>G1", ...JOIST_LOADS }), { revision: "A" });
      structural.saveWoodDesign(ctx, structural.designFloorMember(ctx, { framing: "FF1", member: "J2:wW-1>G1", ...JOIST_LOADS, live_plf: 900 }), { revision: "A" });
    })).model;
    expect((await found(saved, "struct.wood_design_review")).map((f) => f.message.slice(0, 32))).toEqual(["The J2:wW-1>G1 design: 1-1.5x9.2"]);
    const moved = (await run(saved, (ctx) => { structural.frameFloor(ctx, { ...FRAME, girders: [{ ...FRAME.girders[0], through: { x: ft(9), y: ft(6) } }] }); })).model;
    const review = await found(moved, "struct.wood_design_review");
    expect(review.map((f) => `${f.severity} ${f.message.slice(0, 15).trim()}${/is stale/.test(f.message) ? " stale" : ""}`).sort())
      .toEqual(["error The J2:wW-1>G1", "warning The J1:wW-1>G1 stale", "warning The J2:wW-1>G1 stale"]);
    expect(new Set(review.map((f) => f.id)).size).toBe(3);
  });

  const I_JOIST = { joistSize: undefined, joistProduct: { kind: "i_joist" as const, label: "TEST I-joist 9-1/2", manufacturer: "Test maker", width: inch(1.75), depth: inch(9.5) } };
  /** Round numbers for the test, not a maker's. */
  const MAKER = {
    load_source: JOIST_LOADS.load_source, dead_plf: 13.33, live_plf: 53.33, moment_resistance_ftlb: 2500, shear_resistance_lb: 1100, reaction_resistance_lb: 900, reaction_bearing_length_in: 1.75, web_stiffeners: false,
    ei_lb_in2: 1.6e8, shear_stiffness_lb: 4.9e6, design_value_source: "TEST numbers standing in for a maker's report", compression_edge: "continuously_braced", service: "dry", live_deflection_limit: 360, total_deflection_limit: 240,
  };
  const only = (m: ModelState, spec: Record<string, unknown>) => run(m, (ctx) => { ctx.report("d", structural.designFloorMember(ctx, { framing: "FF1", member: "J1:wW-1>G1", ...spec })); });
  it("designs an I-joist from its maker's stated capacities, and asks for them where they are missing", async () => {
    const m = recordNds(await framed(I_JOIST), "2018");
    const lumber = await design(m, "J1:wW-1>G1");
    expect(lumber).toMatchObject({ status: "incomplete", maxUtilisation: null });
    expect(lumber.missing.join(" ")).toMatch(/maker's/);
    const d = report<Design>((await only(m, MAKER)).output, "d");
    expect(d).toMatchObject({ status: "passes", missing: [] });
    expect(d.input).toMatchObject({ product: "TEST I-joist 9-1/2 by Test maker", product_kind: "i_joist", depth_in: 9.5 });
  });
  it("a saved engineered design goes stale when its product changes", async () => {
    const m = recordNds(await framed(I_JOIST), "2018");
    const saved = (await run(m, (ctx) => { structural.saveWoodDesign(ctx, structural.designFloorMember(ctx, { framing: "FF1", member: "J1:wW-1>G1", ...MAKER }), { revision: "A" }); })).model;
    const review = async (mm: ModelState) => report<readonly { message: string }[]>((await run(mm, (ctx) => ctx.report("f", checks.clashes(ctx, { onlyRules: ["struct.wood_design_review"] })))).output, "f").map((f) => f.message).join("\n");
    expect(await review(saved)).not.toMatch(/stale/);
    const other = (await run(saved, (ctx) => { structural.frameFloor(ctx, { ...FRAME, ...I_JOIST, joistProduct: { ...I_JOIST.joistProduct, label: "TEST I-joist 11-7/8", depth: inch(11.875) } }); })).model;
    expect(await review(other)).toMatch(/The J1:wW-1>G1 design.*stale/);
  });
});

describe("floor framing in a guest's copy", () => {
  const SECRET = "Private note";
  const K = FLOOR_KEYS;
  const product = JSON.stringify({ kind: "i_joist", label: SECRET, manufacturer: SECRET, series: SECRET, width_mm: 44.5, depth_mm: 235 });
  const girder = (size: string, post: string) => JSON.stringify({ Private: { x: 2438.4, y: 1828.8, size, posts_mm: [0, 1828.8, 3657.6], post_size: post, post_base_mm: -3028.9 } });
  // Drawn: whether the model itself draws framing from these settings.
  const CASES: readonly (readonly [string, Record<string, string | number | null>, boolean])[] = [
    ["as stated", {}, true],
    ["an engineered joist", { [K.joistSize]: null, [K.joistProduct]: product, [K.rimSize]: "2x8" }, true],
    ["overrides and rows", { [K.joists]: '{"3":{"double":true},"5":{"skip":true}}', [K.openings]: '{"hole1":{"header_plies":3}}', [K.blockingRows]: "[1200]", [K.bridgingRows]: "[1800]", [K.blockingAtSupports]: "yes", [K.layoutFrom]: "max" }, true],
    ["a cantilever over a named girder", { [K.girders]: girder("3-2x10", "4x4"), [K.supports]: JSON.stringify(["wW-1"]), [K.cantilevers]: '{"Private":1200}' }, true],
    ["a cantilever it can't read", { [K.cantilevers]: SECRET }, false],
    ["a named girder", { [K.girders]: girder("3-2x10", "4x4") }, true],
    ["a girder size it can't read", { [K.girders]: girder(SECRET, "4x4") }, true],
    ["a post size it can't read", { [K.girders]: girder("3-2x10", SECRET) }, true],
    ["a support that isn't there", { [K.supports]: JSON.stringify(["wW-1", SECRET]) }, true],
    ["no support that is there", { [K.supports]: JSON.stringify([SECRET]), [K.girders]: null }, true],
    ["a joist it can't read", { [K.joistSize]: SECRET }, false],
    ["overrides it can't read", { [K.joists]: SECRET }, false],
    ["no spacing", { [K.spacing]: null }, false],
    ["saved as parts", { [K.saved]: SECRET }, false],
    ["a floor that isn't there", { [K.floor]: SECRET }, false],
  ];

  it.each(CASES)("draws the same members and sends no stored text: %s", async (_, over, draws) => {
    const m = await framed();
    const el = m.elements.FF1!;
    if (el.kind !== "component") throw new Error("no framing set");
    const values = Object.fromEntries(Object.entries({ ...el.values, ...over, "struct.floor_future": SECRET }).filter(([, v]) => v !== null));
    const own = { ...m, elements: { ...m.elements, FF1: { ...el, values } } } as ModelState;
    const guest = playCopy(own).model;
    const shapes = (of: ModelState) => { const r = read(of); return r.saved ? [] : r.members.map((x) => [x.outline, x.zBottom, x.zTop]); };
    expect(shapes(own).length > 0).toBe(draws);
    expect(shapes(guest)).toEqual(shapes(own));
    expect(JSON.stringify(guest.elements.FF1)).not.toMatch(/Private/);
  });

  it("sends an I-joist's actual web and flanges but no hole chart or maker", async () => {
    const m = await framed();
    const el = m.elements.FF1!;
    if (el.kind !== "component") throw new Error("no framing set");
    const chart = "struct.framing_hole_rules";
    const row = { members: [SECRET], shape: "round", max_mm: 75, from_support_mm: 150, spacing_mm: 100, flange_mm: 38, web_mm: 9.5, source: SECRET, revision: SECRET };
    const values = Object.fromEntries(Object.entries({ ...el.values, [K.joistProduct]: product, [K.rimSize]: "2x8" }).filter(([key]) => key !== K.joistSize));
    const model = (extra: Record<string, string>) => ({ ...m, elements: { ...m.elements, FF1: { ...el, values: { ...values, ...extra } } } }) as ModelState;
    const solids = (of: ModelState) => FLOOR_FRAMING_BODY.solids(of.elements.FF1!, { elements: of.elements, floorMm: 3048 } as never) ?? [];
    const own = model({ [chart]: JSON.stringify([row]) });
    const guest = playCopy(own).model;
    expect(solids(own).length).toBeGreaterThan(solids(model({})).length);
    expect(solids(own).every((part) => part.materialId === STRUCTURAL_MATERIAL.framingLumber && part.resolvedSection)).toBe(true);
    expect(solids(model({})).some((part) => !part.resolvedSection)).toBe(true);
    expect(solids(guest)).toEqual(solids(own));
    const sent = JSON.stringify(guest.elements.FF1);
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(chart);
  });

  it("frames a floor once when two sets name it", async () => {
    const m = await framed();
    const own = { ...m, elements: { ...m.elements, FF2: { ...m.elements.FF1!, id: "FF2" } } } as unknown as ModelState;
    const guest = playCopy(own).model;
    expect(floorFramingOf(guest.elements, guest.elements.FF2!)?.duplicateOf).toBe("FF1");
    expect(read(guest).members.length).toBe(read(own).members.length);
  });
});

describe("wood girders bearing on stem walls, dropped beams and stepped pockets", () => {
  // Crawlspace: foundation level L0 at -48 in., floor level L1 at 0 in., 3/4 in. subfloor (joistTop = -0.75 in.),
  // 2x10 joists (underside = -10 in., 38 in. above L0), dropped 3-2x10 girder (underside = -19.25 in., 28.75 in. above L0).
  const crawlspace = async (setup: (ctx: ScriptContext) => void, supports: readonly string[], posts: readonly ReturnType<typeof ft>[] = [], extra: Record<string, unknown> = {}, after?: (ctx: ScriptContext) => void) => (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L0", name: "Foundation", elevation: ft(-4) });
    building.level(ctx, { id: "L1", name: "First Floor", elevation: ft(0) });
    building.wall(ctx, { id: "wW", level: "L0", from: { x: inch(4), y: ft(0) }, to: { x: inch(4), y: ft(12) }, thickness: inch(8), height: inch(38) });
    building.wall(ctx, { id: "wE", level: "L0", from: { x: inch(188), y: ft(0) }, to: { x: inch(188), y: ft(12) }, thickness: inch(8), height: inch(38) });
    building.footing(ctx, { level: "L0", at: { x: inch(4), y: ft(6) }, width: inch(16), depth: ft(13), thickness: inch(10), baseOffset: inch(-10), mark: "FW" });
    building.footing(ctx, { level: "L0", at: { x: inch(188), y: ft(6) }, width: inch(16), depth: ft(13), thickness: inch(10), baseOffset: inch(-10), mark: "FE" });
    building.floor(ctx, { id: "FL1", level: "L1", points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(0.75) });
    setup(ctx);
    structural.frameFloor(ctx, {
      id: "FF1", floor: "FL1", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1", ...supports],
      girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts, ...(posts.length ? { postSize: "4x4", postBaseBelowJoists: inch(47.25) } : {}) }],
      ...extra,
    });
    after?.(ctx);
  })).model;

  it("seats a dropped girder on stem walls at its own underside (including <50 mm overlap), suppresses false warnings, designs without stated bearing, carries gravity load to footings, and marks saved framing stale on change", async () => {
    const m = recordNds(await crawlspace((ctx) => {
      // South stem wall: 8 in. thick from y = 0..8 in. (203.2 mm seat). North stem wall: only 1 in. (25.4 mm) under the girder end.
      building.wall(ctx, { id: "stemS", level: "L0", from: { x: ft(1), y: inch(4) }, to: { x: ft(15), y: inch(4) }, thickness: inch(8), height: inch(28.75) });
      building.wall(ctx, { id: "stemN", level: "L0", from: { x: ft(1), y: inch(147) }, to: { x: ft(15), y: inch(147) }, thickness: inch(8), height: inch(28.75) });
      building.footing(ctx, { level: "L0", at: { x: ft(8), y: inch(4) }, width: ft(15), depth: inch(16), thickness: inch(10), baseOffset: inch(-10), mark: "FS" });
      building.footing(ctx, { level: "L0", at: { x: ft(8), y: inch(147) }, width: ft(15), depth: inch(16), thickness: inch(10), baseOffset: inch(-10), mark: "FN" });
    }, ["stemS-1", "stemN-1"], [], {}, (ctx) => {
      structural.gravityTransfer(ctx, { id: "GT1", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
    }), "2018");
    const r = read(m);
    expect(r.complete).toBe(true);
    expect(r.findings.filter((f) => f.code === "support-not-bearing" || f.code === "girder-unsupported")).toEqual([]);
    expect(r.members.find((x) => x.key === "G1-p1-1")).toMatchObject({ bearsOn: ["stemS-1", "stemN-1"], ends: ["seat", "seat"], bearingMm: [203.2, 25.4], postEnds: [false, false] });

    // Bearing length comes directly from the framing: 1 in. on stemN-1 governs without asking for stated_bearing_at.
    const d = await design(m, "G1-p1-1", { dead_plf: 80, live_plf: 320 });
    expect(d.missing).toEqual([]);
    // The bearing centres are 4 in. and 143.5 in. along a 144 in. cut.
    expect(r.members.find((x) => x.key === "G1-p1-1")).toMatchObject({ lengthMm: 3657.6, spanMm: 3543.3 });
    expect(d.input.span_ft).toBe(11.625);
    expect(d.input.bearing_length_in).toBeCloseTo(1, 2);
    expect(d.input).not.toHaveProperty("stated_bearing_at");

    // Gravity path carries floor -> joists -> G1 -> stemS-1/stemN-1 -> strip footings with zero missing load or residual.
    const gt = gravityTransferOf(m.elements, m.elements.GT1!, "imperial")!;
    expect(gt.complete).toBe(true);
    expect(gt.result.missing).toEqual([]);
    expect(gt.result.spans.find((x) => x.role === "girder")?.spanMm).toBeCloseTo(3543.3, 3);
    const girderEdges = gt.edges.filter((e) => /G1-p\d+-1$/.test(e.from));
    expect(girderEdges).toEqual(expect.arrayContaining([
      expect.objectContaining({ to: "stemS-1", via: "bearing" }),
      expect.objectContaining({ to: "stemN-1", via: "bearing" }),
    ]));
    for (const c of ["dead", "floor_live"] as const) expect(Math.abs(gt.result.equilibrium.residual[c])).toBeLessThan(0.01);
    const totalApplied = gt.result.equilibrium.applied.dead + gt.result.equilibrium.applied.floor_live;
    expect(gt.result.foundations.reduce((s, f) => s + f.load.dead + f.load.floor_live, 0)).toBeCloseTo(totalApplied, 2);

    // Saving the framing and then lowering stemS-1 marks the saved framing stale.
    const saved = (await run(m, (ctx) => { structural.saveFloorFraming(ctx, "FF1"); })).model;
    expect(read(saved).stale).toBe(false);
    const lowered = (await run(saved, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["stemS-1"], policy: "disconnect" } as Command);
      building.wall(ctx, { id: "stemS", level: "L0", from: { x: ft(1), y: inch(4) }, to: { x: ft(15), y: inch(4) }, thickness: inch(8), height: inch(26) });
    })).model;
    expect(read(lowered).stale).toBe(true);
    expect(read(lowered).complete).toBe(false);
    expect(read(lowered).findings.some((f) => f.code === "girder-unsupported")).toBe(true);
  });

  const withNamedBeam = (id: string, listed: boolean) => crawlspace((ctx) => {
    building.beam(ctx, { id, level: "L0", from: { x: ft(1), y: inch(1.75) }, to: { x: ft(15), y: inch(1.75) }, width: inch(3.5), depth: inch(11.25), startOffset: inch(28.75), endOffset: inch(28.75) });
  }, listed ? [id] : [], listed ? [ft(6), ft(12)] : [ft(0), ft(6), ft(12)], {}, (ctx) => {
    structural.gravityTransfer(ctx, { id: "GT1", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
  });

  it.each(["G1", "G1-p1-1"])("refuses a listed beam named %s before it can intercept girder reactions", async (id) => {
    const m = await withNamedBeam(id, true);
    const r = read(m);
    expect(r.complete).toBe(false);
    expect(r.findings).toContainEqual(expect.objectContaining({ severity: "error", message: expect.stringContaining(id) }));
    expect(r.members).toEqual([]);
    const gt = gravityTransferOf(m.elements, m.elements.GT1!, "imperial")!;
    expect(gt.complete).toBe(false);
    expect(gt.edges.some((e) => e.to === id)).toBe(false);
  });

  it("keeps joist reactions on the local girder when an unlisted beam is named G1", async () => {
    const m = await withNamedBeam("G1", false);
    const r = read(m);
    expect(r.complete).toBe(true);
    const gt = gravityTransferOf(m.elements, m.elements.GT1!, "imperial")!;
    expect(gt.edges.some((e) => e.to === "G1")).toBe(false);
    expect(gt.edges.some((e) => e.from.includes("J1:") && e.to?.includes("G1-p"))).toBe(true);
    for (const span of gt.result.spans.filter((x) => x.role === "girder")) {
      expect(span.spanMm).toBeCloseTo(r.members.find((x) => x.id === span.id)!.spanMm!, 4);
    }
  });

  it("distinguishes a dropped carrying beam named post at girder underside from a framing post", async () => {
    const m = await crawlspace((ctx) => {
      building.beam(ctx, { id: "post", material: "struct.steel_a992", level: "L0", from: { x: ft(1), y: inch(1.75) }, to: { x: ft(15), y: inch(1.75) }, width: inch(3.5), depth: inch(11.25), startOffset: inch(28.75), endOffset: inch(28.75) });
    }, ["post"], [ft(6), ft(12)], {}, (ctx) => {
      structural.gravityTransfer(ctx, { id: "GT1", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
    });
    const r = read(m);
    expect(r.complete).toBe(true);
    expect(r.findings.filter((f) => f.code === "support-not-bearing" || f.code === "girder-unsupported")).toEqual([]);
    expect(r.members.find((x) => x.key === "G1-p1-1")).toMatchObject({ bearsOn: ["post", "post"], ends: ["seat", "seat"], bearingMm: [88.9, 44.4], postEnds: [false, true] });
    const gt = gravityTransferOf(m.elements, m.elements.GT1!, "imperial")!;
    expect(gt.edges.filter((e) => /G1-p\d+-1$/.test(e.from))).toEqual(expect.arrayContaining([
      expect.objectContaining({ to: "post", via: "bearing", toKind: "handoff" }),
      expect.objectContaining({ to: expect.stringContaining("G1-post-1"), via: "post" }),
    ]));
  });

  const IN = 25.4;
  const withProfile = async (profile: readonly { atMm: number; baseMm: number; topMm: number }[], girderXFt = 8) => {
    const m = await crawlspace((ctx) => {
      building.wall(ctx, { id: "stemS", level: "L0", from: { x: ft(0), y: inch(4) }, to: { x: ft(16), y: inch(4) }, thickness: inch(8), height: inch(38) });
      building.wall(ctx, { id: "stemN", level: "L0", from: { x: ft(1), y: inch(140) }, to: { x: ft(15), y: inch(140) }, thickness: inch(8), height: inch(28.75) });
    }, ["stemS-1", "stemN-1"], [], { girders: [{ id: "G1", through: { x: ft(girderXFt), y: ft(6) }, size: "3-2x10", posts: [], postBaseBelowJoists: inch(47.25) }] });
    const stem = m.elements["stemS-1"];
    if (stem?.kind !== "wall") throw new Error("stemS-1 is not a wall");
    return { ...m, elements: { ...m.elements, "stemS-1": { ...stem, bodyProfile: profile } } };
  };

  it.each([1, 4.5])("checks a %s in. flat step on a wall parallel to the joists against all three plies", async (width) => {
    const point = (x: number, h: number) => ({ atMm: x * IN, baseMm: 0, topMm: h * IN });
    const left = 96 - width / 2, right = 96 + width / 2;
    const r = read(await withProfile([
      point(0, 38), point(left, 38), point(left, 28.75),
      point(right, 28.75), point(right, 38), point(192, 38),
    ]));
    expect(r.complete).toBe(width === 4.5);
    expect(r.findings.some((f) => f.code === "girder-unsupported")).toBe(width < 4.5);
    expect(r.members.filter((m) => m.role === "girder").map((m) => m.ends?.[0])).toEqual(Array(3).fill(width === 4.5 ? "seat" : "none"));
  });

  it("rejects an unbroken slope sampled every inch as it crosses the girder underside", async () => {
    // Each segment rises only 1 mm, but the entire ramp rises 192 mm.
    const ramp = Array.from({ length: 193 }, (_, i) => ({ atMm: i * IN, baseMm: 0, topMm: 28.75 * IN + i - 96 }));
    const r = read(await withProfile(ramp));
    expect(r.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["girder-unsupported", "support-not-bearing"]));
  });

  it("does not cut a joist over a short flat step in a wall running parallel to it", async () => {
    const m = await crawlspace((ctx) => {
      building.wall(ctx, { id: "parallel", level: "L0", from: { x: ft(0), y: inch(32) }, to: { x: ft(16), y: inch(32) }, thickness: inch(8), height: inch(38) });
    }, ["parallel-1"], [], { girders: [], blockingAtSupports: true });
    const wall = m.elements["parallel-1"];
    if (wall?.kind !== "wall") throw new Error("Missing parallel wall");
    const steps = [[0, 28], [90, 28], [90, 38], [102, 38], [102, 28], [192, 28]] as const;
    const bodyProfile = steps.map(([x, h]) => ({ atMm: x * IN, baseMm: 0, topMm: h * IN }));
    const r = read({ ...m, elements: { ...m.elements, [wall.id]: { ...wall, bodyProfile } } });
    expect(r.members.filter((m) => m.key.startsWith("J2:")).map((m) => m.key)).toEqual(["J2:wW-1>wE-1"]);
    expect(r.members.some((m) => m.key.startsWith("Bparallel-1"))).toBe(false);
  });

  it("reads flat stepped wall pockets at the girder underside and refuses misses, sloped ramps, and wrong pocket elevations", async () => {
    const flatPocket = [
      { atMm: 0, baseMm: 0, topMm: 38 * IN },
      { atMm: 92 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 92 * IN, baseMm: 0, topMm: 28.75 * IN },
      { atMm: 100 * IN, baseMm: 0, topMm: 28.75 * IN },
      { atMm: 100 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 192 * IN, baseMm: 0, topMm: 38 * IN },
    ];
    const ok = read(await withProfile(flatPocket));
    expect(ok.complete).toBe(true);
    expect(ok.findings.filter((f) => f.code === "support-not-bearing" || f.code === "girder-unsupported")).toEqual([]);
    expect(ok.members.find((x) => x.key === "G1-p1-1")).toMatchObject({ bearsOn: ["stemS-1", "stemN-1"], ends: ["seat", "seat"], bearingMm: [203.2, 203.2], postEnds: [false, false] });

    // Girder shifted off the pocket onto the 38 in. stretch.
    const missed = read(await withProfile(flatPocket, 10));
    expect(missed.complete).toBe(false);
    expect(missed.findings.some((f) => f.code === "girder-unsupported")).toBe(true);

    // Sloped ramp passing through 28.75 in. (no flat pocket shelf).
    const sloped = read(await withProfile([
      { atMm: 0, baseMm: 0, topMm: 38 * IN },
      { atMm: 90 * IN, baseMm: 0, topMm: 24 * IN },
      { atMm: 192 * IN, baseMm: 0, topMm: 38 * IN },
    ]));
    expect(sloped.complete).toBe(false);
    expect(sloped.findings.some((f) => f.code === "support-not-bearing")).toBe(true);
    expect(sloped.findings.some((f) => f.code === "girder-unsupported")).toBe(true);

    // Flat pocket cut 2.75 in. too low: the 38 in. stretches still bear at joist underside, while the girder end has no seat.
    const lowPocket = read(await withProfile([
      { atMm: 0, baseMm: 0, topMm: 38 * IN },
      { atMm: 92 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 92 * IN, baseMm: 0, topMm: 26 * IN },
      { atMm: 100 * IN, baseMm: 0, topMm: 26 * IN },
      { atMm: 100 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 192 * IN, baseMm: 0, topMm: 38 * IN },
    ]));
    expect(lowPocket.complete).toBe(false);
    expect(lowPocket.findings.some((f) => f.code === "support-not-bearing")).toBe(false);
    expect(lowPocket.findings.some((f) => f.code === "girder-unsupported")).toBe(true);
  });

  it("refuses a dropped stem wall at the wrong elevation or stopping short of the girder end", async () => {
    const wrongHeight = read(await crawlspace((ctx) => {
      building.wall(ctx, { id: "stemS", level: "L0", from: { x: ft(1), y: inch(4) }, to: { x: ft(15), y: inch(4) }, thickness: inch(8), height: inch(32) });
      building.wall(ctx, { id: "stemN", level: "L0", from: { x: ft(1), y: inch(140) }, to: { x: ft(15), y: inch(140) }, thickness: inch(8), height: inch(28.75) });
    }, ["stemS-1", "stemN-1"]));
    expect(wrongHeight.complete).toBe(false);
    expect(wrongHeight.findings.some((f) => f.code === "support-not-bearing" && /stemS-1/.test(f.message))).toBe(true);
    expect(wrongHeight.findings.find((f) => f.code === "girder-unsupported")?.message).toMatch(/start has no post or support/);

    // Right elevation (28.75 in.), but wall face stops 10 mm short of y = 0: emits both girder-unsupported and support-not-bearing.
    const gapMm = 10;
    const shortWall = read(await crawlspace((ctx) => {
      building.wall(ctx, { id: "stemS", level: "L0", from: { x: ft(1), y: units.mm(-4 * 25.4 - gapMm) }, to: { x: ft(15), y: units.mm(-4 * 25.4 - gapMm) }, thickness: inch(8), height: inch(28.75) });
      building.wall(ctx, { id: "stemN", level: "L0", from: { x: ft(1), y: inch(140) }, to: { x: ft(15), y: inch(140) }, thickness: inch(8), height: inch(28.75) });
    }, ["stemS-1", "stemN-1"]));
    expect(shortWall.complete).toBe(false);
    expect(shortWall.findings.some((f) => f.code === "support-not-bearing" && /stemS-1/.test(f.message))).toBe(true);
    expect(shortWall.findings.find((f) => f.code === "girder-unsupported")?.message).toMatch(/start has no post or support/);
  });

  it("carries joists on flat 38 in. segments of a stepped wall, merges contiguous flat runs, keeps unique blocking keys, and leaves joists over a low step unsupported", async () => {
    const withWestProfile = async (profile: readonly { atMm: number; baseMm: number; topMm: number }[]) => {
      const m = await crawlspace(() => {}, [], [], { blockingAtSupports: true, girders: [] });
      const wW = m.elements["wW-1"];
      if (wW?.kind !== "wall") throw new Error("wW-1 is not a wall");
      return { ...m, elements: { ...m.elements, "wW-1": { ...wW, bodyProfile: profile } } };
    };
    // A narrow strip under J1's centre line is not a seat. J2 fits its 1.5 in. shelf exactly.
    const narrow = read(await withWestProfile(([
      [0, 28.75], [15.98, 28.75], [15.98, 38], [16.02, 38], [16.02, 28.75],
      [31.25, 28.75], [31.25, 38], [32.75, 38], [32.75, 28.75], [144, 28.75],
    ] as const).map(([at, top]) => ({ atMm: at * IN, baseMm: 0, topMm: top * IN }))));
    expect(narrow.members.find((j) => j.key.startsWith("J1:"))).toMatchObject({ ends: ["none", "seat"], bearingMm: [0, expect.any(Number)] });
    expect(narrow.members.find((j) => j.key.startsWith("J2:"))).toMatchObject({ ends: ["seat", "seat"] });

    // Contiguous 38 in. segments split at y = 32 in. (J2 sits right on the seam) merge cleanly; J4 (64 in.) and J5 (80 in.) cross the 28.75 in. low step.
    const pocketed = read(await withWestProfile([
      { atMm: -20 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 32 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 32 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 56 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 56 * IN, baseMm: 0, topMm: 28.75 * IN },
      { atMm: 88 * IN, baseMm: 0, topMm: 28.75 * IN },
      { atMm: 88 * IN, baseMm: 0, topMm: 38 * IN },
      { atMm: 164 * IN, baseMm: 0, topMm: 38 * IN },
    ]));
    expect(pocketed.findings.filter((f) => f.code === "support-not-bearing")).toEqual([]);
    const joists = pocketed.members.filter((m) => m.role === "joist");
    expect(joists.find((j) => j.key === "J2:wW-1>wE-1")?.ends).toEqual(["seat", "seat"]);
    expect(joists.find((j) => j.key === "J4:none>wE-1")?.ends).toEqual(["none", "seat"]);
    expect(joists.find((j) => j.key === "J5:none>wE-1")?.ends).toEqual(["none", "seat"]);
    expect(pocketed.findings.some((f) => f.code === "missing-support")).toBe(true);
    const blockingKeys = pocketed.members.filter((m) => m.role === "blocking").map((m) => m.key);
    expect(blockingKeys.length).toBeGreaterThan(0);
    expect(new Set(blockingKeys).size).toBe(blockingKeys.length);

    // Interpolation before clamping: segment from (-1000, 100 in.) to (1000, 38 in.) is sloped across [0, 1000] and must not bear.
    const slopedOffWall = read(await withWestProfile([
      { atMm: -1000, baseMm: 0, topMm: 100 * IN },
      { atMm: 1000, baseMm: 0, topMm: 38 * IN },
      { atMm: 144 * IN, baseMm: 0, topMm: 38 * IN },
    ]));
    expect(slopedOffWall.members.find((m) => m.key.startsWith("J1:"))?.ends).toEqual(["none", "seat"]);
    expect(slopedOffWall.members.find((m) => m.key.startsWith("J3:"))?.ends).toEqual(["seat", "seat"]);
  });
});
