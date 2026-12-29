// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS, HOST_VOID_POINT, executeCommand, roundBore, withUpgradePolicy,
  type AreaPlacement, type BimElement, type Command, type ModelState, type Revision, type Vec2,
} from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, readLintConfig } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, asStair, checkStairArrival, STAIR_ARRIVAL_RULE, stairGeometry, type StairRecord } from "../src";

const rectangle = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
const floor = rectangle(-1000, -2000, 8000, 2000);
const opening = (x: number) => rectangle(-500, -1500, x, 1500);
const packs = PackSet.create([ARCHITECTURE_PACK]);

function fixture(runMm = 4760, voidEndMm = 4760) {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 },
    { type: "create_element", kind: "slab", elementId: "slab", levelId: "L2",
      placement: { kind: "area", outline: floor, holes: [opening(voidEndMm)] }, size: { thicknessMm: 200 } },
    { type: "create_element", kind: "architecture.stair", elementId: "stair", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: runMm, y: 0 } }, size: { widthMm: 1000 },
      values: { "architecture.top_level": "L2", "architecture.risers": 18, "architecture.arrival_slab": "slab" } },
  ];
  const initial: ModelState = { modelId: "arrival", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const model = withPackSet(packs, () => withUpgradePolicy(() => true, () =>
    commands.reduce((model, command) => {
      const result = executeCommand(model, command);
      if (!result.ok) throw new Error(result.error.message);
      return result.model;
    }, initial)));
  const { elements } = model;
  const stair = asStair(elements.stair!)!;
  const slab = elements.slab!;
  if (slab.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing slab");
  const area = slab.placement;
  const check = (change: Partial<AreaPlacement>, spec: Partial<StairRecord> = {}, toleranceMm = 0) => {
    const placement = { ...area, holes: [], ...change };
    const placed = { ...slab, placement, outline: placement.outline };
    return checkStairArrival({ ...elements, slab: placed }, { ...stair, ...spec }, toleranceMm);
  };
  return { model, elements, stair, slab, check };
}

describe("upper stair arrival", () => {
  it.each([4760, 2500])("uses the built exit including any run extension (requested %i mm) and final rise", run => {
    const { elements, stair, check } = fixture(run);
    expect(stairGeometry(stair, elements)).toMatchObject({ treads: 17, risers: 18, treadMm: 280, runMm: 4760 });
    expect(checkStairArrival(elements, stair, 0)).toMatchObject({
      status: "valid", point: { x: 4760, y: 0 }, arrivalMm: 3000, slabTopMm: 3000, uncoveredWidthMm: 0,
    });
    expect(check({ holes: [opening(5260)] })).toMatchObject({
      status: "invalid", uncoveredWidthMm: 1000, gapMm: 500, point: { x: 4760, y: 0 },
    });
  });

  it("preserves flush and gapped results under a common rotation and translation", () => {
    const { check } = fixture();
    const transform = ({ x, y }: Vec2) => ({ x: 87500 + 0.6 * x - 0.8 * y, y: -49300 + 0.8 * x + 0.6 * y });
    const spec = { start: transform({ x: 0, y: 0 }), end: transform({ x: 4760, y: 0 }) };
    const rotated = (x: number) => check({ outline: floor.map(transform), holes: [opening(x).map(transform)] }, spec);
    expect(rotated(4760).status).toBe("valid");
    expect(rotated(5260).gapMm).toBeCloseTo(500);
  });

  it("detects a round sleeve across part of the exit after a native floor placement edit", () => {
    // Leave room between the stair void and the sleeve. The two rings must be disjoint.
    const { model, stair, slab } = fixture(4760, 4500);
    expect(checkStairArrival(model.elements, stair, 0).status).toBe("valid");
    const area = slab.placement;
    if (area?.kind !== "area") throw new Error("Missing floor placement");
    const bore = roundBore({ x: 4760, y: 200 }, 200);
    const result = withPackSet(packs, () => withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "set_element_placement", elementId: slab.id,
      placement: { ...area, holes: [...(area.holes ?? []), bore] },
    })));
    if (!result.ok) throw new Error(result.error.message);
    const arrival = checkStairArrival(result.model.elements, stair, 0);
    expect(arrival.status).toBe("invalid");
    expect(arrival.point.y).toBeCloseTo(200);
    expect(arrival.uncoveredWidthMm).toBeCloseTo(200, 1);
    expect(arrival.gapMm).toBeCloseTo(100, 1);
  });

  it("measures disjoint gaps on both sides of a narrow central strip, regardless of winding", () => {
    const { check } = fixture();
    const holes = [rectangle(-500, -1500, 5260, -20), rectangle(-500, 60, 5160, 1500).reverse()];
    expect(check({ holes })).toMatchObject({ status: "invalid", gapMm: 500, uncoveredWidthMm: 920, point: { x: 4760, y: -260 } });
    expect(check({ holes: [rectangle(-500, 123, 5260, 124)] })).toMatchObject({ status: "invalid", uncoveredWidthMm: 1 });
  });

  it("requires material on the forward side, including at a flush outer edge", () => {
    const { check } = fixture();
    const target = { outline: rectangle(4760, -500, 6000, 500) };
    expect(check(target).status).toBe("valid");
    expect(check(target, { widthMm: 1100 })).toMatchObject({ status: "invalid", uncoveredWidthMm: 100 });
    expect(check(target, { start: { x: 0, y: 100 }, end: { x: 4760, y: 100 } }))
      .toMatchObject({ status: "invalid", uncoveredWidthMm: 100 });
    const behind = check({ outline: rectangle(0, -500, 4760, 500) }, {}, 5);
    expect(behind).toMatchObject({ status: "invalid", uncoveredWidthMm: 1000 });
    expect(behind.gapMm).toBeUndefined();
  });

  it("avoids a tangent vertex when measuring a forward gap", () => {
    const { check } = fixture();
    const outline = [
      { x: 5260, y: -500 }, { x: 5800, y: -500 }, { x: 5800, y: 500 }, { x: 4780, y: 500 },
      { x: 4820, y: 0 }, { x: 5000, y: 250 }, { x: 5260, y: 250 },
    ];
    const result = check({ outline });
    expect(result.status).toBe("invalid");
    expect(result.point.y).toBeGreaterThan(0);
    expect(result.gapMm).toBeCloseTo(50, 3);
  });

  it("clips diagonal boundaries at the forward tolerance, including narrow partial contact", () => {
    const { check } = fixture();
    const outline = rectangle(4760, -500, 6000, 500);
    outline[3] = { x: 4780, y: 500 };
    expect(check({ outline }, {}, 20).status).toBe("valid");
    const partial = check({ outline }, {}, 5);
    expect(partial.status).toBe("invalid");
    expect(partial.uncoveredWidthMm).toBeCloseTo(750, 3);
    expect(partial.gapMm).toBeCloseTo(12.5, 3);
  });

  it.each([
    { form: "l_shape", turn: "left", x: 2060, y: 3800, target: rectangle(1560, 3800, 2560, 5800) },
    { form: "u_shape", turn: "right", x: -1800, y: -1150, target: rectangle(-3800, -1650, -1800, -650) },
    { form: "straight", turn: "right", x: 5600, y: 0, target: rectangle(5600, -500, 7600, 500) },
  ] as const)("uses the final flight of a split 6+12 $form stair", ({ form, turn, x, y, target }) => {
    const { check } = fixture();
    const spec = { form, turn, end: { x: 1500, y: 0 }, landingDepthMm: 1120, flight1Risers: 6 };
    expect(check({ outline: target }, spec)).toMatchObject({ status: "valid", point: { x, y } });
    expect(check({ outline: rectangle(1500, -500, 3500, 500) }, spec).status).toBe("invalid");
  });

  it.each([["bottom", -200], ["center", -100], ["top", 0]] as const)("resolves %s justification and placement offset", (vertical, offsetMm) => {
    const { check } = fixture();
    expect(check({ vertical, offsetMm: offsetMm + 5 }, {}, 5)).toMatchObject({ status: "valid", slabTopMm: 3005 });
    expect(check({ vertical, offsetMm: offsetMm - 6 }, {}, 5)).toMatchObject({ status: "invalid", slabTopMm: 2994 });
  });

  it("uses a legacy slab's level as its top and requires that datum to be present", () => {
    const { elements, stair, slab: placed } = fixture();
    const slab = { ...placed, placement: undefined, outline: rectangle(4760, -500, 6000, 500) };
    expect(checkStairArrival({ ...elements, slab }, stair, 0)).toMatchObject({ status: "valid", slabTopMm: 3000 });
    const other = { ...slab, partition: { level: "Other", zone: "*", discipline: "architecture" } } as const;
    expect(checkStairArrival({ ...elements, slab: other }, stair, 0).status).toBe("unknown");
  });

  it("distinguishes missing targets, absent levels, unsupported surfaces, malformed rings and no binding", () => {
    const { elements, stair, check } = fixture();
    expect(checkStairArrival(elements, { ...stair, arrivalSlabId: undefined }, 5).status).toBe("unbound");
    expect(checkStairArrival(elements, { ...stair, arrivalSlabId: "gone" }, 5).status).toBe("missing");
    expect(checkStairArrival(elements, { ...stair, arrivalSlabId: "gone" }, 5, "Partial read")).toMatchObject({
      status: "unknown", reason: "Partial read", point: { x: 4760, y: 0 },
    });
    expect(checkStairArrival(elements, { ...stair, topLevelId: "gone" }, 5).status).toBe("unknown");
    expect(check({ slope: { directionDeg: 90, rise: 0.1 } }).status).toBe("unknown");
    expect(check({ outline: [floor[0]!, floor[2]!, floor[1]!, floor[3]!] }).status).toBe("unknown");
    expect(check({ holes: [opening(9500)] }).status).toBe("unknown");
  });

  it("reports unknown material only for a registered cutter on the intended slab", () => {
    const { elements, stair } = fixture();
    const pack = definePack({ id: "zz", name: "Shaft", version: "1.0.0", kernel: "^" + PACK_CONTRACT_VERSION }, [
      contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
    ]);
    withPackSet(PackSet.create([pack]), () => {
      const cut = (hostId: string) => ({ kind: "zz.shaft", id: "shaft", version: 1, authoredRev: {}, hostId } as unknown as BimElement);
      expect(checkStairArrival({ ...elements, shaft: cut("other") }, stair, 5).status).toBe("valid");
      expect(checkStairArrival({ ...elements, shaft: cut("slab") }, stair, 5).status).toBe("unknown");
    });
  });

  it("keeps upper arrival evidence unchanged when an unrelated lower support datum varies or is deleted (#2393)", () => {
    const { model: baseModel, stair } = fixture();
    const apply = (m: ModelState, commands: readonly Command[]): ModelState =>
      withPackSet(packs, () => withUpgradePolicy(() => true, () =>
        commands.reduce((acc, command) => {
          const result = executeCommand(acc, command);
          if (!result.ok) throw new Error(result.error.message);
          return result.model;
        }, m)));

    const lintArrival = (m: ModelState) =>
      withPackSet(packs, () => {
        const engine = new LintEngine();
        engine.build(m);
        return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [STAIR_ARRIVAL_RULE] });
      });

    const lowerFootprint = rectangle(-1000, -1500, 1500, 1500);
    const withLowerSupport = apply(baseModel, [
      { type: "create_level", levelId: "L0", name: "Lower support datum", elevationMm: -400 },
      {
        type: "create_element", kind: "slab", elementId: "lower-support-slab", levelId: "L0",
        placement: { kind: "area", outline: lowerFootprint },
        size: { thicknessMm: 200 },
      },
    ]);

    expect(withLowerSupport.elements.L0).toMatchObject({ elevationMm: -400 });
    expect(withLowerSupport.elements["lower-support-slab"]).toMatchObject({
      placement: { levelId: "L0", outline: lowerFootprint, vertical: "top", offsetMm: 0 },
    });
    const baselineArrival = checkStairArrival(withLowerSupport.elements, stair, 0);
    expect(baselineArrival).toEqual({
      status: "valid",
      stairId: "stair",
      slabId: "slab",
      toleranceMm: 0,
      point: { x: 4760, y: 0 },
      arrivalMm: 3000,
      slabTopMm: 3000,
      uncoveredWidthMm: 0,
    });
    expect(lintArrival(withLowerSupport)).toEqual([]);

    // Vary only the unrelated lower support datum and slab (drop L0 and shift lower slab clear of the stair foot).
    const variedLower = apply(withLowerSupport, [
      { type: "update_level", levelId: "L0", elevationMm: -900 },
      {
        type: "set_element_placement", elementId: "lower-support-slab",
        placement: { kind: "area", levelId: "L0", outline: rectangle(-5000, -1500, -3000, 1500), offsetMm: 0, vertical: "top" },
      },
    ]);
    expect(variedLower.elements.L0).toMatchObject({ elevationMm: -900 });
    expect(variedLower.elements["lower-support-slab"]).toMatchObject({
      placement: { outline: rectangle(-5000, -1500, -3000, 1500) },
    });
    expect(checkStairArrival(variedLower.elements, stair, 0)).toEqual(baselineArrival);
    expect(lintArrival(variedLower)).toEqual([]);

    // Missing-evidence control: delete the lower support slab and lower datum entirely.
    // Upper arrival stays valid because it only certifies the bound upper slab contact, NOT lower structural support.
    const withoutLower = apply(variedLower, [
      { type: "delete_elements", ids: ["lower-support-slab", "L0"], policy: "cascade" },
    ]);
    expect(withoutLower.elements["lower-support-slab"]).toBeUndefined();
    expect(withoutLower.elements.L0).toBeUndefined();
    expect(checkStairArrival(withoutLower.elements, stair, 0)).toEqual(baselineArrival);
    expect(lintArrival(withoutLower)).toEqual([]);

    // Contrast: removing a datum that upper arrival actually depends on (the stair's base level L1) marks arrival unknown.
    const { L1: _omittedBaseLevel, ...elementsWithoutBaseLevel } = withoutLower.elements;
    expect(checkStairArrival(elementsWithoutBaseLevel, stair, 0)).toMatchObject({
      status: "unknown",
      stairId: "stair",
      slabId: "slab",
    });

    expect(lintArrival({ ...withoutLower, elements: elementsWithoutBaseLevel })).toMatchObject([{ subject: "unknown" }]);

    // Contrast: deleting the bound upper arrival slab marks upper arrival missing and emits STAIR_ARRIVAL_RULE.
    const withoutUpperSlab = apply(withoutLower, [{ type: "delete_elements", ids: ["slab"], policy: "disconnect" }]);
    expect(checkStairArrival(withoutUpperSlab.elements, stair, 0)).toMatchObject({
      status: "missing",
      stairId: "stair",
      slabId: "slab",
    });
    expect(lintArrival(withoutUpperSlab)).toMatchObject([{ subject: "missing" }]);
  });
});
