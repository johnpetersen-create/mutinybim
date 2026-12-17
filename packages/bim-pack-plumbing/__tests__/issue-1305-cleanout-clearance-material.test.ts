/**
 * @jest-environment node
 *
 * #1305: a cleanout carries the VPC/IPC 2021 708.1.10 clearance in front of its plug: 18" for a drain of 6" and smaller,
 * 36" for 8" and larger. Anything solid in it is a clearance finding (`clearance-intrusion`).
 * #1306: the in-line cleanout follows the drain it goes on: PVC with solvent-weld ends on a PVC drain (it was always cast
 * iron no-hub), cast iron no-hub on cast iron.
 */
import { builtinPartType, elementsOfKind, insertPartOnRun, partClearances, withUpgradePolicy, type Command, type ModelState, type PartInstance, type PipeMaterial, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { isPackRefusal } from "@permitzip/bim-kernel/packs";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { acceptCleanoutsCommand, CLEANOUT_INLINE_TYPE_ID, cleanoutClearanceMm, cleanoutInlineType, proposeCleanouts } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const pipe = (inches: number, material: PipeMaterial): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const DCW = { id: "sys-dcw", kind: "domestic_cold_water" as const, name: "Domestic Cold Water" };

describe("#1306 the in-line cleanout follows the drain's material", () => {
  it("is PVC with solvent-weld ends on a PVC drain, cast iron no-hub on cast iron", () => {
    const pvc = cleanoutInlineType(2, "pvc");
    expect(pvc?.typeId).toBe("plumbing.cleanout_inline.pvc.0200");
    expect(pvc?.definition.typeValues).toMatchObject({ material_id: "plumbing_gas.pvc_white", connection_size: 2 * IN });
    expect(pvc?.definition.connectors.map((c) => c.endType)).toEqual(["plumbing_gas.solvent_weld", "plumbing_gas.solvent_weld"]);
    expect(pvc?.definition.typeName).toBe('2" PVC wye with plug');

    const ci = cleanoutInlineType(2, "cast_iron");
    expect(ci?.typeId).toBe("plumbing.cleanout_inline.0200");
    expect(ci?.definition.typeValues.material_id).toBe("plumbing_gas.cast_iron_dwv");
    expect(ci?.definition.connectors.map((c) => c.endType)).toEqual(["plumbing_gas.no_hub", "plumbing_gas.no_hub"]);
    // A 4" cast iron one is the starter itself.
    expect(cleanoutInlineType(4)?.typeId).toBe(CLEANOUT_INLINE_TYPE_ID);
  });

  it.each(["abs", "cpvc", "pp_r", "pe", "hdpe", "steel"])("declines an unlisted %s connection", (material) => {
    expect(cleanoutInlineType(3, material)).toBeNull();
  });

  it("keeps unsupported ABS open for review and still proposes on the next PVC drain", () => {
    const b = new TestBuilding();
    for (const material of ["abs", "pvc"] as const) {
      const x = material === "abs" ? 0 : 30 * FT;
      b.ok({ type: "route_run", idPrefix: material, levelId: "lvl-1", domain: "pipe", size: pipe(3, material), elevationMm: -FT, system: SAN,
        points: [{ x, y: 0 }, { x: x + 10 * FT, y: 0 }, { x: x + 10 * FT, y: 10 * FT }] });
    }
    const ids = elementsOfKind(b.head.elements, "run_segment").map((s) => s.id);
    const a = proposeCleanouts(b.head, { roomIds: ids });
    if ("refused" in a) throw new Error(a.refused);
    expect(a.passes).toBe(false);
    expect(a.notes.join(" ")).toMatch(/no compatible.*abs/i);
    expect(a.ghosts.map((g) => g.typeId)).toEqual(["plumbing.cleanout_inline.pvc.0300"]);
    const cmd = acceptCleanoutsCommand(b.head, a.ghosts);
    if (typeof cmd === "string") throw new Error(cmd);
    b.ok(cmd);
    expect(proposeCleanouts(b.head, { roomIds: ids })).toMatchObject({ passes: false, ghosts: [] });
  });

  it("the proposer puts a PVC cleanout on a PVC drain", () => {
    const b = new TestBuilding();
    b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: pipe(4, "pvc"), elevationMm: -2 * FT, system: SAN, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] });
    const ids = elementsOfKind(b.head.elements, "run_segment").map((s) => s.id);
    const a = proposeCleanouts(b.head, { roomIds: ids });
    if ("refused" in a) throw new Error(a.refused);
    expect(a.ghosts.map((g) => [g.spot, g.typeId])).toEqual([["direction_change", "plumbing.cleanout_inline.pvc.0400"]]);
    const cmd = acceptCleanoutsCommand(b.head, a.ghosts);
    if (typeof cmd === "string") throw new Error(cmd);
    b.ok(cmd);
    const co = elementsOfKind(b.head.elements, "part")[0] as PartInstance;
    const type = b.head.elements[co.typeId];
    expect(type?.kind === "part_type" ? type.definition.typeValues.material_id : null).toBe("plumbing_gas.pvc_white");
  });
});

describe("#1305 a cleanout's clearance in front of its plug (708.1.10)", () => {
  it("is 18 in. for a drain of 6 in. and smaller, 36 in. for 8 in. and larger", () => {
    expect([2, 4, 6, 8, 10].map((s) => cleanoutClearanceMm(s) / IN)).toEqual([18, 18, 18, 36, 36]);
    expect(builtinPartType(CLEANOUT_INLINE_TYPE_ID)?.definition.clearances).toEqual([
      { id: "cleanout_access", name: "Cleanout access (in front of the plug)", purpose: "service_access", face: "top", depth: { param: "cleanout_clearance" }, cite: "IPC 708.1.10" },
    ]);
    expect(cleanoutInlineType(8, "cast_iron")?.definition.typeValues.cleanout_clearance).toBe(36 * IN);
  });

  function drainWithCleanout(sizeIn: number): { b: TestBuilding; co: PartInstance } {
    const b = new TestBuilding();
    b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: pipe(sizeIn, "cast_iron"), elevationMm: -4 * FT, system: SAN, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] });
    const seg = elementsOfKind(b.head.elements, "run_segment")[0] as RunSegment;
    const type = cleanoutInlineType(sizeIn, "cast_iron");
    if (!type) throw new Error("no cleanout type");
    const plan = insertPartOnRun(b.head, { runId: seg.id, atMm: 10 * FT, partDefinitionId: type.typeId, partType: type.definition, idPrefix: "co" });
    if (isPackRefusal(plan)) throw new Error(plan.refused);
    for (const c of plan) b.ok(c);
    return { b, co: elementsOfKind(b.head.elements, "part")[0] as PartInstance };
  }

  it.each([
    [4, 18],
    [8, 36],
  ])("a %s in. cleanout's zone reaches %s in. up from it", (sizeIn, inches) => {
    const { b, co } = drainWithCleanout(sizeIn);
    const zones = partClearances(b.head, co);
    expect(zones.map((z) => [z.id, z.face, z.purpose])).toEqual([["cleanout_access", "top", "service_access"]]);
    const zone = zones[0]!;
    expect(Math.round((zone.max[2] - zone.min[2]) / IN)).toBe(inches);
  });

  it("a water pipe across the space in front of the plug is a clearance finding; 2 ft clear above it is not", () => {
    const intrusions = (m: ModelState) => {
      const e = new LintEngine(activeLintRules());
      e.build(m);
      return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } }).filter((f) => f.rule === "clearance-intrusion");
    };
    const blocked = drainWithCleanout(4);
    blocked.b.ok({ type: "route_run", idPrefix: "w", levelId: "lvl-1", domain: "pipe", size: pipe(1, "copper"), elevationMm: -4 * FT + 12 * IN, system: DCW, points: [{ x: 10 * FT, y: -5 * FT }, { x: 10 * FT, y: 5 * FT }] });
    const found = intrusions(blocked.b.head);
    expect(found.map((f) => f.elementIds[0])).toEqual([blocked.co.id]);
    expect(found[0]?.message).toMatch(/cleanout access \(in front of the plug\) \(1'-6" top\)/);

    const clear = drainWithCleanout(4);
    clear.b.ok({ type: "route_run", idPrefix: "w", levelId: "lvl-1", domain: "pipe", size: pipe(1, "copper"), elevationMm: -4 * FT + 30 * IN, system: DCW, points: [{ x: 10 * FT, y: -5 * FT }, { x: 10 * FT, y: 5 * FT }] });
    expect(intrusions(clear.b.head)).toEqual([]);
  });
});
