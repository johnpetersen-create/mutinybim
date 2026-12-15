/**
 * @jest-environment node
 *
 * Wave 8 (#836.2): verifies plumbing stack/riser schedule fields
 * (`stack.level_range`, `stack.wsfu`, `stack.dfu`) registered on
 * `mep.pipe`, `mep.run_fitting`, and `mep.riser` strictly in
 * `bim-pack-plumbing`, plus full `mep.riser` schedule evaluation.
 */
import {
  asElementId,
  evaluateScheduleV2,
  fieldProviderRegistry,
  type BimElement,
  type LoadPointElement,
  type ModelState,
  type RiserSegment,
  type ScheduleDefinitionV2,
} from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { resolveStackField, stacksOf } from "../src";
import { plumbingQuantity } from "../src/fields/plumbing";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { attach, partType } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";
import { STACK_SAN, STACK_VENT, stackRisers } from "../../bim-kernel/__tests__/fixtures/stack-risers";

const FT = 304.8;
const IN = 25.4;

function riserSeg(
  id: string,
  riserId: string,
  levelName: string,
  service: RiserSegment["service"],
  x: number,
  y: number,
  diameterIn: number,
): RiserSegment {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "riser_segment",
    partition: { level: levelName, zone: "main", discipline: service === "air" ? "mechanical" : "plumbing" },
    riserId,
    service,
    position: { x, y },
    profile: { shape: "round", diameter: diameterIn * IN },
  };
}

describe("plumbing stack and riser schedule fields (#836.2)", () => {
  it("registers stack.level_range, stack.wsfu, and stack.dfu on mep.pipe, mep.run_fitting, and mep.riser", () => {
    const reg = fieldProviderRegistry();
    for (const cls of ["mep.pipe", "mep.run_fitting", "mep.riser"] as const) {
      const paths = reg.fieldsFor(cls).map((f) => f.path);
      expect(paths).toEqual(expect.arrayContaining(["stack.level_range", "stack.wsfu", "stack.dfu", "stack.tag", "stack.floors"]));
      const wsfuField = reg.field(cls, "stack.wsfu");
      expect(wsfuField?.valueType).toBe("quantity");
      expect(wsfuField?.unit).toBe("WSFU");
      const rangeField = reg.field(cls, "stack.level_range");
      expect(rangeField?.valueType).toBe("text");
    }
  });

  it("resolves stack.level_range, stack.dfu, and stack.wsfu on sanitary stacks and vertical water risers", () => {
    const b = stackRisers();
    const san = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id);
    expect(san).toBeDefined();

    // Sanitary stack: Level 1 – Level 3, 30 DFU at base.
    expect(resolveStackField(b.head.elements, san!.key, "stack.level_range")).toEqual({
      value: "Level 1 – Level 3",
      text: "Level 1 – Level 3",
    });
    expect(resolveStackField(b.head.elements, san!.key, "stack.dfu")).toEqual({ value: 30, text: "30" });

    // Vertical domestic cold water riser: Level 1 – Level 3, 39 WSFU; drainage stack.number stays null.
    expect(resolveStackField(b.head.elements, "cw-s1", "stack.level_range")).toEqual({
      value: "Level 1 – Level 3",
      text: "Level 1 – Level 3",
    });
    expect(resolveStackField(b.head.elements, "cw-s1", "stack.wsfu")).toEqual({ value: 39, text: "39" });
    expect(resolveStackField(b.head.elements, "cw-s1", "stack.number")).toEqual({ value: null, text: "" });

    // Vertical domestic hot water riser: Level 1 – Level 3, 9 WSFU.
    expect(resolveStackField(b.head.elements, "hw-s1", "stack.level_range")).toEqual({
      value: "Level 1 – Level 3",
      text: "Level 1 – Level 3",
    });
    expect(resolveStackField(b.head.elements, "hw-s1", "stack.wsfu")).toEqual({ value: 9, text: "9" });
  });

  it("does not assign fixture water demand to a connected vent stack or its matched riser", () => {
    const b = new Building();
    b.ok({
      type: "route_run", idPrefix: "vent", levelId: "lvl-1", domain: "pipe", system: STACK_VENT,
      size: { shape: "pipe", nominalMm: 3 * IN, material: "pvc" }, elevationMm: FT,
      points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 18 * FT }],
    });
    b.ok({
      type: "route_run", idPrefix: "branch", levelId: "lvl-1", domain: "pipe", system: STACK_VENT,
      size: { shape: "pipe", nominalMm: 2 * IN, material: "pvc" }, elevationMm: 5 * FT,
      points: [{ x: -8 * FT, y: 0 }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "vent-s1" },
    });
    // The branch attaches to the vent connector "c". Only "cw" carries water.
    const lav = partType("Lavatory", "plumbing_fixture", [
      { id: "c", kind: "vent" }, { id: "cw", kind: "domestic_cold_water", at: [0, 100, 0] },
    ]);
    attach(b, "branch-s1", "start", "lav", "t-lav", lav, "L-1");
    b.ok({ type: "create_load", loads: [{
      id: "lav-water", anchor: { kind: "part", partId: "lav", connector: "cw" }, values: { wsfu_total: 2 },
    }] });
    const elements: Record<string, BimElement> = {
      ...b.head.elements, riser: riserSeg("riser", "V-1", "Level 1", "vent", 0, 0, 2),
    };
    expect(plumbingQuantity(elements, elements["lav"]!, "wsfu_total")).toBe(2);
    // The 3-inch pipe overrides the 2-inch riser profile, proving the match.
    expect(resolveStackField(elements, "riser", "stack.size")?.value).toBe(3);
    expect(["vent-s1", "riser"].map((id) => resolveStackField(elements, id, "stack.wsfu"))).toEqual([
      { value: null, text: "" }, { value: null, text: "" },
    ]);
  });

  it("keeps a vent near the sanitary stack independent of its DFU and identity", () => {
    const b = stackRisers();
    const san = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id)!;
    b.ok({ type: "name_stacks", stacks: [{ stackId: "stk-1", pipeId: san.key, number: "S-1", name: "Core Sanitary" }] });
    const elements = {
      ...b.head.elements,
      nearSan: riserSeg("nearSan", "V-1", "Level 1", "vent", 80, 0, 2),
      nearVent: riserSeg("nearVent", "V-2", "Level 1", "vent", -FT, 0, 2),
    };
    expect(resolveStackField(elements, "nearSan", "stack.dfu")?.value).toBeNull();
    expect(resolveStackField(elements, "nearSan", "stack.number")?.value).toBe("V-1");
    expect(resolveStackField(elements, "nearSan", "stack.system_code")?.value).toBe("V");
    expect(resolveStackField(elements, "nearSan", "stack.size")?.value).toBe(2);
    // The true vent at x = -1 ft still supplies its 3-inch stack size.
    expect(resolveStackField(elements, "nearVent", "stack.size")?.value).toBe(3);
  });

  it("matches hot and cold water loads only to the corresponding riser service", () => {
    const b = stackRisers();
    const elements = {
      ...b.head.elements,
      hotAtCold: riserSeg("hotAtCold", "HW-1", "Level 1", "hot_water", 2 * FT, 6 * FT, 1),
      coldAtHot: riserSeg("coldAtHot", "CW-1", "Level 1", "cold_water", 3 * FT, 8 * FT, 2),
      hot: riserSeg("hot", "HW-2", "Level 1", "hot_water", 3 * FT, 8 * FT, 1),
      cold: riserSeg("cold", "CW-2", "Level 1", "water", 2 * FT, 6 * FT, 2),
    };
    expect(resolveStackField(elements, "hotAtCold", "stack.wsfu")?.value).toBeNull();
    expect(resolveStackField(elements, "coldAtHot", "stack.wsfu")?.value).toBeNull();
    expect(resolveStackField(elements, "hot", "stack.wsfu")?.value).toBe(9);
    expect(resolveStackField(elements, "cold", "stack.wsfu")?.value).toBe(39);
  });

  it("evaluates mep.riser schedule columns including stack.level_range, stack.dfu, and stack.wsfu without cross-service bleed", () => {
    const b = stackRisers();
    const san = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id)!;
    b.ok({ type: "name_stacks", stacks: [{ stackId: "stk-1", pipeId: san.key, number: "S-1", name: "Core Sanitary" }] });

    const extraElements: Record<string, BimElement> = Object.assign({}, b.head.elements, {
      // Plumbing sanitary riser co-located with the 4" sanitary stack at (0, 0).
      "rs-san-1": riserSeg("rs-san-1", "S-1", "Level 1", "sanitary", 0, 0, 4),
      "rs-san-2": riserSeg("rs-san-2", "S-1", "Level 2", "sanitary", 0, 0, 4),
      "rs-san-3": riserSeg("rs-san-3", "S-1", "Level 3", "sanitary", 0, 0, 4),
      // Cold-water riser co-located within 150 mm of the 4" sanitary stack (shared chase at x=80 mm, y=0).
      "rs-cw-chase-1": riserSeg("rs-cw-chase-1", "CW-CHASE", "Level 1", "cold_water", 80, 0, 1.5),
      "rs-cw-chase-2": riserSeg("rs-cw-chase-2", "CW-CHASE", "Level 2", "cold_water", 80, 0, 1.5),
      // Domestic water riser co-located with the 2" cold-water vertical run at (2 ft, 6 ft).
      "rs-cw-1": riserSeg("rs-cw-1", "CW-1", "Level 1", "cold_water", 2 * FT, 6 * FT, 2),
      "rs-cw-2": riserSeg("rs-cw-2", "CW-1", "Level 2", "cold_water", 2 * FT, 6 * FT, 2),
      "rs-cw-3": riserSeg("rs-cw-3", "CW-1", "Level 3", "cold_water", 2 * FT, 6 * FT, 2),
      // Standalone plumbing riser with direct load-point anchor (explicit DFU + WSFU).
      "rs-lab-1": riserSeg("rs-lab-1", "LAB-1", "Level 1", "sanitary", 50 * FT, 0, 3),
      "rs-lab-2": riserSeg("rs-lab-2", "LAB-1", "Level 2", "sanitary", 50 * FT, 0, 3),
      "lp-lab-1": {
        id: asElementId("lp-lab-1"),
        version: 1,
        authoredRev: {},
        kind: "load_point",
        mark: "LAB-SINK",
        service: "sanitary",
        connectionType: "SK1",
        values: { dfu: 12, wsfu_total: 8.5 },
        anchor: { kind: "run_end", hostId: asElementId("rs-lab-1"), port: "start" },
      } satisfies LoadPointElement,
      // Non-plumbing air riser (must return null for all plumbing stack.* fields).
      "rs-air-1": riserSeg("rs-air-1", "SA-1", "Level 1", "air", 80 * FT, 0, 12),
      "rs-air-2": riserSeg("rs-air-2", "SA-1", "Level 2", "air", 80 * FT, 0, 12),
    });
    const model: ModelState = { ...b.head, elements: extraElements };

    // Non-plumbing air riser stays strictly outside plumbing stack.* fields.
    expect(resolveStackField(extraElements, "rs-air-1", "stack.level_range")).toBeNull();
    expect(resolveStackField(extraElements, "rs-air-1", "stack.dfu")).toBeNull();
    expect(resolveStackField(extraElements, "rs-air-1", "stack.wsfu")).toBeNull();
    expect(resolveStackField(extraElements, "rs-air-1", "stack.number")).toBeNull();
    expect(resolveStackField(extraElements, "rs-air-1", "stack.tag")).toBeNull();

    // Cold-water riser within 150 mm of the 4" sanitary stack does NOT inherit sanitary dfu, size, system_code, or number.
    expect(resolveStackField(extraElements, "rs-cw-chase-1", "stack.dfu")).toEqual({ value: null, text: "" });
    expect(resolveStackField(extraElements, "rs-cw-chase-1", "stack.size")).toEqual({ value: 1.5, text: '1-1/2"' });
    expect(resolveStackField(extraElements, "rs-cw-chase-1", "stack.system_code")).toEqual({ value: "CW", text: "CW" });
    expect(resolveStackField(extraElements, "rs-cw-chase-1", "stack.number")).toEqual({ value: "CW-CHASE", text: "CW-CHASE" });
    expect(resolveStackField(extraElements, "rs-cw-chase-1", "stack.level_range")).toEqual({
      value: "Level 1 – Level 2",
      text: "Level 1 – Level 2",
    });

    const def: ScheduleDefinitionV2 = {
      name: "Plumbing Riser & Stack Schedule",
      source: { kind: "classes", classes: ["mep.riser"], includeSubclasses: true },
      columns: [
        { id: "riser_id", kind: "field", path: "riser_id", heading: "RISER" },
        { id: "service", kind: "field", path: "service", heading: "SERVICE" },
        { id: "level_range", kind: "field", path: "stack.level_range", heading: "LEVELS" },
        { id: "dfu", kind: "field", path: "stack.dfu", heading: "DFU" },
        { id: "wsfu", kind: "field", path: "stack.wsfu", heading: "WSFU" },
        { id: "kernel_level_range", kind: "field", path: "level_range", heading: "ALL LEVELS" },
      ],
      filters: [],
      sort: [{ path: "riser_id", direction: "asc" }],
      groups: [],
      grandTotals: false,
      itemize: false,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NONE" },
    };

    const rows = openScheduleWithFallback(model, def, { viewId: "sched-plumb-risers", revision: model.revision }).rows();
    const evaluated = evaluateScheduleV2(rows, def, "imperial");

    const rowOf = (riserId: string) => evaluated.rows.find((r) => r[0] === riserId);
    const sanRow = rowOf("S-1");
    expect(sanRow?.[2]).toBe("Level 1 – Level 3");
    expect(sanRow?.[3]).toContain("30");

    const cwRow = rowOf("CW-1");
    expect(cwRow?.[2]).toBe("Level 1 – Level 3");
    expect(cwRow?.[3]).toBe("");
    expect(cwRow?.[4]).toContain("39");

    const cwChaseRow = rowOf("CW-CHASE");
    expect(cwChaseRow?.[2]).toBe("Level 1 – Level 2");
    expect(cwChaseRow?.[3]).toBe("");

    const labRow = rowOf("LAB-1");
    expect(labRow?.[2]).toBe("Level 1 – Level 2");
    expect(labRow?.[3]).toContain("12");
    expect(labRow?.[4]).toContain("8.5");

    // Control: air riser has blank plumbing stack.* columns while kernel level_range stays populated.
    const airRow = rowOf("SA-1");
    expect(airRow?.[2]).toBe("");
    expect(airRow?.[3]).toBe("");
    expect(airRow?.[4]).toBe("");
    expect(airRow?.[5]).toBe("Level 1 – Level 2");
  });
});
