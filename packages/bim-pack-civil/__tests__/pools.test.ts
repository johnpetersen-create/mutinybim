/**
 * @jest-environment node
 *
 * Pools as stored elements: laid out, changed, drawn, scheduled, checked and copied for guests. Figures are worked by hand in each test.
 */
import { applyChangeset, asElementId, buildViewScene, commandSchema, DEFAULT_PHASE_ID, DEFAULT_SETTINGS, displayResolver, executeCommand, kindRowOf, measureRuleFor, phaseStandingOf, planCommit, planGraphicsContext, planGraphicsOf, playCopy, readModelSnapshot, tiltedZ, withUpgradePolicy, type Changeset, type KindSolidShape, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks, runPackLint, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { CIVIL_POOL_REPORT_READ, LAYOUT_POOL, POOL_CLASS, POOL_CUT_GRAPHICS, POOL_PART_LEFT_RULE, POOL_SHEET, POOL_SHEET_ID, poolReport, poolsIn, type PoolReport } from "../src";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const M = 1000;
const LEVEL = { type: "create_level", levelId: "lvl", name: "Terrace", elevationMm: 100 * M };
/** 10 x 5 m: 1 m deep for 3 m, down to 2 m over 5 m, then 2 m. */
const POOL = {
  type: LAYOUT_POOL, poolId: "pool", name: "Garden pool", levelId: "lvl", copingTopMm: 200, waterBelowMm: 150,
  outline: [{ x: 0, y: 0 }, { x: 10 * M, y: 0 }, { x: 10 * M, y: 5 * M }, { x: 0, y: 5 * M }],
  depthLine: { from: { x: 0, y: 0 }, to: { x: M, y: 0 } },
  depths: [{ alongMm: 0, depthMm: 1000 }, { alongMm: 3 * M, depthMm: 1000 }, { alongMm: 8 * M, depthMm: 2000 }, { alongMm: 10 * M, depthMm: 2000 }],
  features: [{ kind: "steps", name: "Entry steps", side: 3, fromMm: 1500, lengthMm: 2000, treads: [{ runMm: 300, depthMm: 250 }, { runMm: 300, depthMm: 500 }, { runMm: 300, depthMm: 750 }], materialId: "civil.cast_stone" }],
  finishMm: 20, floorMaterialId: "civil.concrete_sidewalk", wallMaterialId: "civil.concrete_sidewalk",
  coping: { widthMm: 300, thicknessMm: 50, overhangMm: 25, materialId: "civil.cast_stone" },
  deck: { widthMm: 1200, thicknessMm: 100, materialId: "civil.concrete_sidewalk" },
};
const PARTS = ["pool-floor", "pool-walls", "pool-f1", "pool-coping", "pool-deck"];
const VOLUME = 72.5 - 0.9; // 5 x (3 + 7.5 + 4), less steps of 0.6 m² standing 750, 500 and 250 mm.

function model(id: string, ...steps: readonly object[]): ModelState {
  bindModelPacks(id, CIVIL_SET);
  let m: ModelState = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  for (const step of steps) m = commit(m, step);
  return m;
}
function refusal(m: ModelState, step: object): string {
  try { commit(m, step); } catch (err) { return err instanceof Error ? err.message : String(err); }
  return "";
}
function report(m: ModelState): PoolReport {
  const out = withModelStatePacks(m, () => poolReport(m, "pool"));
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const bodyOf = (m: ModelState, id: string) => withModelStatePacks(m, () => {
  const el = m.elements[asElementId(id)], shape = el && kindRowOf(el.kind)?.solid?.(el, { elements: m.elements, floorMm: 0 } as never);
  return shape?.form === "prisms" ? shape : null;
});
/** The volume and heights of a drawn body, from its corners. */
function measure(shape: Extract<KindSolidShape, { form: "prisms" }> | null) {
  let mm3 = 0, low = Infinity, high = -Infinity;
  for (const b of shape?.blocks ?? []) {
    const [o, ...rest] = b.outline;
    for (const p of b.outline) { low = Math.min(low, tiltedZ(b.z0, b.tilt0, p)); high = Math.max(high, tiltedZ(b.z1, b.tilt1, p)); }
    for (let i = 0; o && i < rest.length - 1; i++) {
      const [p, q] = [rest[i]!, rest[i + 1]!];
      const area = Math.abs((p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)) / 2;
      mm3 += (area * [o, p, q].reduce((s, c) => s + tiltedZ(b.z1, b.tilt1, c) - tiltedZ(b.z0, b.tilt0, c), 0)) / 3;
    }
  }
  return { m3: mm3 / 1e9, low, high };
}
const quantities = (m: ModelState, id: string) => withModelStatePacks(m, () => { const el = m.elements[asElementId(id)]!; return measureRuleFor(m.elements, el)!.measure(el, m.elements); });
const texts = (m: ModelState, viewId: string) => withModelStatePacks(m, () => buildViewScene(m, viewId).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])));

const submit = (m: ModelState, command: unknown, log: Changeset[] = []) => {
  const d = withUpgradePolicy(() => true, () => planCommit(m, [], {
    actor: { id: "agent:test", name: "Test", kind: "agent" }, baseRevision: m.revision,
    idempotencyKey: `pool-test-${m.revision}`, command: commandSchema.parse(command),
  }, () => "2026-10-29T00:00:00.000Z", log));
  if (!d.ok) throw new Error(d.error.message);
  return d;
};
const reload = (m: ModelState) => readModelSnapshot(JSON.stringify(m), "pool");

describe("a pool in the model", () => {
  const laid = model("pool-laid", LEVEL, POOL);

  it("makes one element for the water and one for each part", () => {
    expect(Object.values(laid.elements).filter((el) => String(el.kind).startsWith("civil.pool")).map((el) => el.id).sort()).toEqual(["pool", ...PARTS].sort());
    const r = report(laid);
    expect(r.problems).toEqual([]);
    expect([r.copingTopElevationMm, r.waterElevationMm, r.deepestFloorElevationMm]).toEqual([100_200, 100_050, 98_050]);
    expect(r.waterVolumeM3).toBeCloseTo(VOLUME, 9);
    expect(r.floor.map((f) => f.fall)).toEqual([0, 0.2, 0]);
    expect(r.parts.map((p) => [p.name, p.materialName !== null])).toEqual([["Floor finish", true], ["Wall finish", true], ["Entry steps", true], ["Coping", true], ["Deck", true]]);
    // Everything inside, once: floor, walls, treads and faces.
    expect(r.interiorM2.total).toBeCloseTo(r.interiorM2.floor + r.interiorM2.walls + 1.8 + 2.4, 9);
  });

  it("draws bodies that hold what it reports", () => {
    const water = measure(bodyOf(laid, "pool"));
    expect(water.m3).toBeCloseTo(VOLUME, 6);
    expect([water.low, water.high]).toEqual([98_050, 100_050]);
    for (const p of report(laid).parts.filter((q) => q.part !== "wall_finish")) {
      const finish = p.part === "floor_finish";
      // The floor's finish is set down, so its body is its plan area by its thickness: less than its sloped area by it.
      expect(measure(bodyOf(laid, p.elementId)).m3).toBeCloseTo(finish ? (50 - 1.8) * 0.02 : p.volumeM3, 6);
    }
    // The coping's underside is where the wall finish stops.
    expect(measure(bodyOf(laid, "pool-walls")).high).toBeCloseTo(100_150, 6);
    expect(measure(bodyOf(laid, "pool-coping")).low).toBeCloseTo(100_150, 6);
  });

  it("measures each element for schedules", () => {
    expect(quantities(laid, "pool")).toMatchObject({ "qto.volume": expect.closeTo(VOLUME, 9), "qto.area": expect.closeTo(50, 9), "qto.count": 1 });
    expect(quantities(laid, "pool-coping")).toMatchObject({ "qto.length": expect.closeTo(30, 9), "qto.area": expect.closeTo(10.55 * 5.55 - 9.95 * 4.95, 9) });
    expect(quantities(laid, "pool-f1")).toMatchObject({ "qto.area": expect.closeTo(1.8, 9), "qto.volume": expect.closeTo(0.9, 9) });
  });

  it("tracks the versions of the pool and its parts when carrying their metadata across edits", () => {
    const changed = executeCommand(laid, commandSchema.parse({ ...POOL, name: "New name", replace: true }));
    if (!changed.ok) throw new Error(changed.error.message);
    for (const id of ["pool", ...PARTS]) {
      const before = laid.elements[asElementId(id)];
      if (!before) throw new Error("Missing pool or part");
      expect(changed.readSet[id]).toBe(before.version);
    }
  });

  it("keeps separately assigned phases, group and zone when a pool and its deck move levels", () => {
    const source = commit(laid, { ...LEVEL, levelId: "roof", name: "Roof", elevationMm: 105 * M });
    const elements = { ...source.elements };
    for (const id of ["pool", "pool-deck"]) {
      const row = elements[id];
      if (!row?.partition) throw new Error("missing pool partition");
      elements[id] = { ...row, groupId: id + "-group", phaseCreated: "original", phaseDemolished: "removal",
        partition: { ...row.partition, zone: id + "-zone" } };
    }
    const result = commit({ ...source, elements }, { ...POOL, levelId: "roof", replace: true });
    for (const id of ["pool", "pool-deck"]) {
      expect(result.elements[id]).toMatchObject({
        groupId: id + "-group", phaseCreated: "original", phaseDemolished: "removal",
        levelId: "roof", partition: { level: "Roof", zone: id + "-zone" },
      });
    }
  });

  it("keeps each part's group and phase, and moves them all to the new level", () => {
    const UPPER = { type: "create_level", levelId: "upper", name: "Roof deck", elevationMm: 104 * M };
    const authored = ["pool", ...PARTS].reduce((m, id) => commit(m, { type: "assign_elements_to_group", groupId: "g-pool", ids: [id] }),
      commit(commit(commit(commit(laid, UPPER), { type: "create_group", groupId: "g-pool", name: "Pool" }), { type: "create_phase", phaseId: "ph-later", name: "Later" }), { type: "set_element_phases", ids: ["pool-deck"], phaseCreated: "ph-later" }));
    const check = (m: ModelState, levelId: string, level: string, waterElevationMm: number) => {
      for (const id of ["pool", ...PARTS]) {
        expect(m.elements[asElementId(id)]).toMatchObject({ levelId, partition: { level }, groupId: "g-pool" });
      }
      const deck = m.elements[asElementId("pool-deck")]!;
      expect(deck.phaseCreated).toBe("ph-later");
      expect(displayResolver(m, { phaseId: DEFAULT_PHASE_ID })(deck).visible).toBe(false);
      expect(displayResolver(m, { phaseId: "ph-later" })(deck).visible).toBe(true);
      expect(m.elements[asElementId("pool-coping")]?.phaseCreated).toBeUndefined();
      expect(quantities(m, "pool-deck")["qto.area"]).toBeCloseTo(12.95 * 7.95 - 10.55 * 5.55, 9);
      expect(report(m)).toMatchObject({ waterElevationMm, waterVolumeM3: expect.closeTo(VOLUME, 9) });
    };
    const move = submit(authored, { ...POOL, levelId: "upper", replace: true });
    const moved = reload(applyChangeset(authored, move.changeset));
    check(moved, "upper", "Roof deck", 104_050);
    const undo = submit(moved, { type: "undo", revision: move.changeset.revision }, [move.changeset]);
    check(reload(undo.model), "lvl", "Terrace", 100_050);
    // A part the layout no longer has leaves the totals.
    const { deck: _deck, ...noDeck } = POOL;
    const dropped = commit(moved, { ...noDeck, levelId: "upper", replace: true });
    expect(dropped.elements[asElementId("pool-deck")]).toBeUndefined();
    expect(report(reload(dropped)).parts.map((p) => p.elementId)).not.toContain("pool-deck");
    expect(report(dropped).waterVolumeM3).toBeCloseTo(VOLUME, 9);
  });

  it("follows a change, and drops parts it no longer has", () => {
    const { deck: _deck, ...noDeck } = POOL;
    const changed = commit(laid, { ...noDeck, features: [], depths: [{ alongMm: 0, depthMm: 1500 }], replace: true });
    expect(Object.keys(changed.elements).filter((id) => id.startsWith("pool")).sort()).toEqual(["pool", "pool-coping", "pool-floor", "pool-walls"]);
    expect(report(changed).waterVolumeM3).toBeCloseTo(75, 9);
    expect(measure(bodyOf(changed, "pool-floor")).high).toBeCloseTo(100_050 - 1500, 6);
    // A higher level carries it all.
    expect(report(commit(laid, { type: "update_level", levelId: "lvl", elevationMm: 101 * M })).waterElevationMm).toBe(101_050);
  });

  it("prints the exposed water edge when its 25 mm overhang is deleted and restores both coping rings on undo", () => {
    const rings = (m: ModelState, phaseId: string = DEFAULT_PHASE_ID) => withModelStatePacks(m, () => {
      const ctx = planGraphicsContext(m, { levelId: "lvl", drawing: "view", scale: 100, detail: "fine", standing: phaseStandingOf(m, { phaseId }) });
      return ["pool", "pool-coping"].flatMap((id) => {
        const el = m.elements[asElementId(id)];
        if (!el || !displayResolver(m, { phaseId })(el).visible) return [];
        return (planGraphicsOf(el, ctx) ?? []).flatMap((g) => {
          if (g.form !== "polyline" || !g.closed) return [];
          const xs = g.points.map((p) => p.x), ys = g.points.map((p) => p.y);
          return [[id, g.pen, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]];
        });
      });
    });
    const covered = [
      ["pool-coping", "medium", 25, 25, 9975, 4975],
      ["pool-coping", "thin", -275, -275, 10275, 5275],
    ];
    const exposed = [["pool", "medium", 0, 0, 10000, 5000]];
    expect(rings(laid)).toEqual(covered);
    const removal = submit(laid, { type: "delete_elements", ids: ["pool-coping"], policy: "refuse" });
    const cut = reload(applyChangeset(laid, removal.changeset));
    expect(rings(cut)).toEqual(exposed);
    const undo = submit(cut, { type: "undo", revision: removal.changeset.revision }, [removal.changeset]);
    expect(rings(reload(undo.model))).toEqual(covered);
    const coping = laid.elements[asElementId("pool-coping")]!;
    const deleted = { ...coping, deleted: true };
    expect(rings({ ...laid, elements: { ...laid.elements, [coping.id]: deleted } })).toEqual(exposed);
    const staged = commit(commit(laid, { type: "create_phase", phaseId: "ph-later", name: "Later" }),
      { type: "set_element_phases", ids: [coping.id], phaseCreated: "ph-later" });
    expect(rings(staged)).toEqual(exposed);
    expect(rings(staged, "ph-later")).toEqual(covered);
  });

  it("prints the depths in the plan and the section", () => {
    const m = commit(commit(laid, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -2 * M, y: -2 * M }, max: { x: 12 * M, y: 7 * M } }, props: { level: "Terrace", scale: 100, discipline: "civil" } }),
      { type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: 0, y: 97.5 * M }, max: { x: 14 * M, y: 101 * M } }, props: { scale: 50, discipline: "civil", section: { start: { x: -2 * M, y: 2 * M }, end: { x: 12 * M, y: 2 * M }, direction: 1, depthMm: M } } });
    expect(texts(m, "plan").filter((t) => t.includes("DEEP"))).toEqual(["1 000 mm DEEP", "2 000 mm DEEP"]);
    expect(texts(m, "cut").filter((t) => t.includes("DEEP"))).toEqual(["1 000 mm DEEP", "2 000 mm DEEP"]);
  });

  it("cuts the steps and the sloping floor where the section passes", () => {
    const face = POOL_CUT_GRAPHICS.find((g) => g.classId === POOL_CLASS.step)!.cutGraphics!;
    // West to east through the steps, from 2 m outside the pool.
    const cut = face(laid.elements[asElementId("pool-f1")]!, { elements: laid.elements, scale: 50, cutStart: { x: -2 * M, y: 2 * M }, axis: { x: 1, y: 0 }, look: { x: 0, y: 1 }, depthMm: 0 } as never);
    expect(cut?.map(({ graphic: g }) => (g.form === "polyline" ? g.points.map((p) => [p.x, p.y].map(Math.round)) : []))).toEqual([
      [[2000, 99_050], [2300, 99_050], [2300, 99_800], [2000, 99_800]],
      [[2300, 99_050], [2600, 99_050], [2600, 99_550], [2300, 99_550]],
      [[2600, 99_050], [2900, 99_050], [2900, 99_300], [2600, 99_300]],
    ]);
    const beside = face(laid.elements[asElementId("pool-f1")]!, { elements: laid.elements, scale: 50, cutStart: { x: -2 * M, y: 500 }, axis: { x: 1, y: 0 }, look: { x: 0, y: 1 }, depthMm: 0 } as never);
    expect(beside).toEqual([]);
  });

  it("prints a live table that watches the pool and its parts", () => {
    withModelStatePacks(laid, () => {
      const request = { template: POOL_SHEET_ID, subjectId: asElementId("pool") } as never;
      const spec = POOL_SHEET.build(laid, request);
      if ("refused" in spec) throw new Error(spec.refused);
      expect(spec.reads).toEqual(expect.arrayContaining(["pool", "lvl", ...PARTS]));
      expect(spec.sections?.find((s) => s.title === "Water")?.rows).toContainEqual(["Volume", "71.60 m³"]);
      const watches = POOL_SHEET.additionalReads!(laid, request) as (el: unknown) => boolean;
      expect(watches({ ...laid.elements[asElementId("pool-f1")], id: "pool-f9" })).toBe(true);
      expect(POOL_SHEET.build(laid, { ...(request as object), options: { waste: 5 } } as never)).toEqual({ refused: "Pool quantities takes no options; waste is not one." });
    });
  });

  it("says what is missing and never counts it as none", () => {
    const bare = commit(laid, { type: LAYOUT_POOL, poolId: "bare", name: "Bare", levelId: "lvl", copingTopMm: 0, waterBelowMm: 100, outline: POOL.outline, depths: [{ alongMm: 0, depthMm: 1000 }], features: [{ ...POOL.features[0], materialId: undefined }] });
    const r = withModelStatePacks(bare, () => poolReport(bare, "bare")) as PoolReport;
    expect(r.problems.map((p) => p.problem)).toEqual(["no_material", "no_finish"]);
    const cut = commit(laid, { type: "delete_elements", ids: ["pool-deck"], policy: "refuse" });
    expect(report(cut).problems).toMatchObject([{ problem: "part_missing", message: expect.stringContaining("Deck was deleted") }]);
    expect(CIVIL_POOL_REPORT_READ.run(laid, { poolId: "nope" }, WHOLE_MODEL_READ_SCOPE)).toEqual({ refused: "There's no pool nope." });
  });

  it("leaves a soft-deleted deck out of quantities, geometry and the sheet until restored", () => {
    const deck = laid.elements[asElementId("pool-deck")]!;
    const hidden = { ...deck, deleted: true };
    const cut = { ...laid, elements: { ...laid.elements, [deck.id]: hidden } };
    const r = report(cut);
    expect(r.problems).toMatchObject([{ problem: "part_missing", message: expect.stringContaining("Deck was deleted") }]);
    expect(r.parts.map((p) => p.elementId)).toEqual(PARTS.filter((id) => id !== deck.id));
    expect(r.waterVolumeM3).toBeCloseTo(VOLUME, 9);
    expect(quantities(cut, deck.id)).toEqual({});
    expect(bodyOf(cut, deck.id)).toBeNull();
    withModelStatePacks(cut, () => {
      const request = { template: POOL_SHEET_ID, subjectId: asElementId("pool") } as never;
      const spec = POOL_SHEET.build(cut, request);
      if ("refused" in spec) throw new Error(spec.refused);
      expect(spec.sections?.find((s) => s.title === "Parts")?.rows).toHaveLength(4);
      expect(spec.reads).not.toContain(deck.id);
      const watches = POOL_SHEET.additionalReads!(cut, request) as (el: unknown) => boolean;
      expect(watches(hidden)).toBe(true);
    });
    const restored = { ...cut, elements: { ...cut.elements, [deck.id]: deck } };
    expect(report(restored)).toEqual(report(laid));
    expect(quantities(restored, deck.id)["qto.count"]).toBe(1);
  });

  it("refuses a soft-deleted pool and reports a missing elevation when its level is deleted", () => {
    const missing = (id: string) => {
      const el = laid.elements[asElementId(id)]!;
      const hidden = { ...el, deleted: true };
      return { ...laid, elements: { ...laid.elements, [el.id]: hidden } };
    };
    const gone = missing("pool");
    expect(CIVIL_POOL_REPORT_READ.run(gone, { poolId: "pool" }, WHOLE_MODEL_READ_SCOPE)).toEqual({ refused: "There's no pool pool." });
    expect(quantities(gone, "pool")).toEqual({});
    expect(bodyOf(gone, "pool-deck")).toBeNull();
    expect(report(missing("lvl"))).toMatchObject({ waterElevationMm: null, problems: [{ problem: "no_level" }] });
  });

  it("goes with its parts, and a part left behind is a model check", () => {
    const gone = commit(laid, { type: "delete_elements", ids: ["pool"], policy: "cascade" });
    expect(Object.keys(gone.elements).filter((id) => id.startsWith("pool"))).toEqual([]);
    const found = (m: ModelState) => runPackLint(m, CIVIL_SET).filter((f) => f.rule === POOL_PART_LEFT_RULE);
    expect(found(laid)).toEqual([]);
    const { [asElementId("pool")]: _pool, ...left } = laid.elements;
    expect(found({ ...laid, elements: left }).map((f) => f.elementIds[0]).sort()).toEqual([...PARTS].sort());
  });

  it("gives a guest the shape and none of the project's words", () => {
    const named = commit(laid, { ...POOL, name: "ZQMARK", features: [{ ...POOL.features[0], name: "ZQMARK steps" }], replace: true });
    const guest = playCopy(named).model;
    expect(JSON.stringify(guest)).not.toContain("ZQMARK");
    for (const id of ["pool", ...PARTS]) {
      expect(bodyOf(guest, id)).not.toBeNull();
      expect(bodyOf(guest, id)).toEqual(bodyOf(named, id));
    }
  });

  it("refuses in words", () => {
    expect(refusal(laid, POOL)).toContain("Pass replace: true");
    expect(refusal(laid, { ...POOL, poolId: "lvl", replace: true })).toContain("already used by something else");
    expect(refusal(laid, { ...POOL, poolId: "b", levelId: "pool" })).toContain("isn't a level");
    expect(refusal(laid, { ...POOL, poolId: "b", deck: { thicknessMm: 100 } })).toContain("a width or an outline");
    expect(refusal(laid, { ...POOL, poolId: "b", floorMaterialId: "nope" })).toContain("no material nope");
    expect(refusal(laid, { ...POOL, poolId: "b", finishMm: undefined })).toContain("needs a thickness");
    expect(refusal(laid, { ...POOL, poolId: "b", depths: POOL.depths.slice(0, 3) })).toContain("Garden pool can't be drawn because its depths are given");
  });

  it("lays out a freeform pool of 200 corners quickly", () => {
    const outline = Array.from({ length: 200 }, (_, i) => { const a = (i / 200) * 2 * Math.PI, r = 9000 + 1500 * Math.sin(3 * a); return { x: r * Math.cos(a), y: r * Math.sin(a) }; });
    const at = Date.now(), m = commit(model("pool-free", LEVEL), { ...POOL, outline, depthLine: undefined, depths: [{ alongMm: 0, depthMm: 1500 }], features: [] });
    expect(Date.now() - at).toBeLessThan(4000);
    expect(withModelStatePacks(m, () => poolsIn(m.elements))).toHaveLength(1);
    expect(measure(bodyOf(m, "pool")).m3).toBeCloseTo(report(m).waterVolumeM3, 6);
  });
});

describe("missing pool steps", () => {
  const laid = model("steps-tests", LEVEL, POOL);
  const expected = commit(laid, { ...POOL, features: [], replace: true });
  it.each(["soft", "hard"])("omits the deleted steps from the pool and sheet after %s delete", (how) => {
    const id = asElementId("pool-f1");
    const cut = how === "soft" ? { ...laid, elements: { ...laid.elements, [id]: { ...laid.elements[id]!, deleted: true } } }
      : commit(laid, { type: "delete_elements", ids: [id], policy: "refuse" });
    const r = report(cut);
    expect(r.problems).toMatchObject([{ problem: "part_missing", message: expect.stringContaining("Entry steps was deleted") }]);
    expect(r.parts.find((p) => p.elementId === id)).toBeUndefined();
    const spec = withModelStatePacks(cut, () => POOL_SHEET.build(cut, { template: POOL_SHEET_ID, subjectId: asElementId("pool") } as never));
    if ("refused" in spec) throw new Error(spec.refused);
    // No steps displace water. The five-metre width spans 3 m at 1 m depth, a 5 m slope and 2 m at 2 m depth.
    expect(r.waterVolumeM3).toBeCloseTo(72.5, 9);
    expect(measure(bodyOf(cut, "pool")).m3).toBeCloseTo(72.5, 6);
    expect(quantities(cut, "pool")["qto.volume"]).toBeCloseTo(72.5, 9);
    expect(r.interiorM2).toEqual(report(expected).interiorM2);
    expect(r.steps).toEqual([]);
    expect(spec.sections?.find((s) => s.title === "Heights stepped down")).toBeUndefined();
    for (const owner of ["pool", "pool-floor", "pool-walls"]) {
      const el = cut.elements[asElementId(owner)]!;
      expect(quantities(cut, owner)).toEqual(quantities(expected, owner));
      const reads = withModelStatePacks(cut, () => measureRuleFor(cut.elements, el)?.reads?.(el, cut.elements));
      if (how === "soft") expect(reads).toContain(id);
    }
    expect(report(commit(cut, { ...POOL, replace: true }))).toEqual(report(laid));
  });

  it("keeps a later bench at its own index and recomputes the water around it", () => {
    const bench = { ...POOL.features[0]!, name: "Deep bench", kind: "bench", side: 1, treads: [{ runMm: 500, depthMm: 500 }] };
    const both = commit(laid, { ...POOL, features: [...POOL.features, bench], replace: true });
    const cut = commit(both, { type: "delete_elements", ids: ["pool-f1"], policy: "refuse" });
    const r = report(cut);
    expect(r.steps.map((s) => s.name)).toEqual(["Deep bench"]);
    expect(r.parts.find((p) => p.part === "feature")).toMatchObject({ elementId: "pool-f2", name: "Deep bench", volumeM3: 1.5 });
    expect(r.waterVolumeM3).toBeCloseTo(72.5 - 1.5, 9);
    expect(bodyOf(cut, "pool-f2")).toEqual(bodyOf(both, "pool-f2"));
    expect(report(both).waterVolumeM3).toBeCloseTo(VOLUME - 1.5, 9);
  });
});
