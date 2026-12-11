/**
 * @jest-environment node
 *
 * Round 7 lane Q: conductor length by size comes from the Electrical
 * add-on's own measure rule (`MEASURE_RULE_POINT`), with no kernel edit.
 * A three-pole feeder of 100 ft with a neutral and a ground measures
 * 400 ft of #1 CU and 100 ft of ground; a branch with no length is counted
 * but never guessed.
 *
 * Fails on the old code: the add-on contributed no measure rule.
 */
import { asElementId, measureElement, measureRuleFor, type BimElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ELECTRICAL_PACK } from "../src";
import { levelRecord, modelOf } from "../../bim-kernel/__tests__/q7-fixtures";

const M_PER_FT = 0.3048;

function link(id: string, electrical: Record<string, unknown>): BimElement {
  const r: unknown = {
    id: asElementId(id),
    kind: "service_link",
    version: 1,
    authoredRev: {},
    trade: "electrical",
    role: "feeder",
    source: { elementId: asElementId("mdp"), port: "bus", positions: [2, 4, 6] },
    members: [{ elementId: asElementId("t1") }],
    description: "",
    electrical,
  };
  return r as BimElement;
}

describe("q7 electrical measure rule", () => {
  it("measures conductor length by size from the link's length and conductors", () => {
    const f = link("f1", { ratingA: 125, lengthFt: 100, conductors: { sets: 1, phaseSize: "1", neutralSize: "1", groundSize: "6", material: "cu" } });
    const b = link("f2", { ratingA: 20 });
    const m = modelOf([f, b]);
    withPackSet(PackSet.create([ELECTRICAL_PACK]), () => {
      expect(measureRuleFor(m.elements, f)?.id).toBe("electrical.conductors");
      const fm = measureElement(m.elements, f);
      expect(fm?.sizeGroup).toBe("#1 CU");
      expect(fm?.values["qto.conductor_length"]).toBeCloseTo(400 * M_PER_FT, 6);
      expect(fm?.values["qto.ground_length"]).toBeCloseTo(100 * M_PER_FT, 6);
      const bm = measureElement(m.elements, b);
      expect(bm?.values).toEqual({ "qto.count": 1 });
    });
  });

  it("estimates 3D Manhattan conductor length on placed branch circuits while keeping explicit lengthFt and conductors authoritative", () => {
    const lvl1 = levelRecord("lvl-1");
    const lvl2 = { ...(levelRecord("lvl-2") as unknown as Record<string, unknown>), name: "Level 2", elevationMm: 3500 } as unknown as BimElement;
    const part = (id: string, levelId: string, x: number, y: number, offsetMm: number): BimElement => {
      const r: unknown = {
        id: asElementId(id),
        kind: "part",
        version: 1,
        authoredRev: {},
        typeId: asElementId("pt-device"),
        levelId: asElementId(levelId),
        position: { x, y },
        offsetMm,
        rotationDeg: 0,
        values: {},
      };
      return r as BimElement;
    };
    const branch = (
      id: string,
      sourceId: string,
      positions: readonly number[],
      memberIds: readonly string[],
      electrical: Record<string, unknown>,
    ): BimElement => {
      const r: unknown = {
        id: asElementId(id),
        kind: "service_link",
        version: 1,
        authoredRev: {},
        trade: "electrical",
        role: "branch",
        source: { elementId: asElementId(sourceId), port: "bus", positions },
        members: memberIds.map((elementId) => ({ elementId: asElementId(elementId) })),
        description: "",
        electrical,
      };
      return r as BimElement;
    };

    // Panel at (0, 0, 1500), 3 receptacles at offset 450 on lvl-1:
    // home run lp-1 -> rec-1 = 3000 + 0 + 1050 = 4050 mm
    // rec-1 -> rec-2 = 4000 mm; rec-2 -> rec-3 = 3000 mm -> total 11.05 m
    const lp1 = part("lp-1", "lvl-1", 0, 0, 1500);
    const rec1 = part("rec-1", "lvl-1", 3000, 0, 450);
    const rec2 = part("rec-2", "lvl-1", 3000, 4000, 450);
    const rec3 = part("rec-3", "lvl-1", 6000, 4000, 450);
    // Equipment on lvl-2 (elevation 3500, offset 0): |5000| + |2000| + |3500 - 1500| = 9000 mm = 9.0 m
    const wh1 = part("wh-1", "lvl-2", 5000, 2000, 0);

    const ckt1p = branch("ckt-1p", "lp-1", [1], ["rec-3", "rec-1", "rec-2"], { ratingA: 20 });
    const ckt3p = branch("ckt-3p", "lp-1", [2, 4, 6], ["wh-1"], { ratingA: 30 });
    const cktOverride = branch("ckt-ov", "lp-1", [3], ["rec-1"], {
      ratingA: 20,
      lengthFt: 85,
      conductors: { sets: 1, phaseSize: "10", neutralSize: "10", groundSize: "10", material: "cu" },
    });
    const cktSpare = branch("ckt-spare", "lp-1", [5], [], { ratingA: 20 });

    const m = modelOf([lvl1, lvl2, lp1, rec1, rec2, rec3, wh1, ckt1p, ckt3p, cktOverride, cktSpare]);
    withPackSet(PackSet.create([ELECTRICAL_PACK]), () => {
      // 1P 20A branch: #12 CU, 1 hot + 1 neutral (2x) + 1 ground (1x)
      const m1p = measureElement(m.elements, ckt1p);
      expect(m1p?.sizeGroup).toBe("#12 CU");
      expect(m1p?.values["qto.length"]).toBeCloseTo(11.05, 6);
      expect(m1p?.values["qto.conductor_length"]).toBeCloseTo(22.1, 6);
      expect(m1p?.values["qto.ground_length"]).toBeCloseTo(11.05, 6);
      expect(m1p?.values["qto.count"]).toBe(1);

      // 3P 30A branch across levels: #10 CU, 3 hots (3x), no assumed neutral, + 1 ground (1x)
      const m3p = measureElement(m.elements, ckt3p);
      expect(m3p?.sizeGroup).toBe("#10 CU");
      expect(m3p?.values["qto.length"]).toBeCloseTo(9.0, 6);
      expect(m3p?.values["qto.conductor_length"]).toBeCloseTo(27.0, 6);
      expect(m3p?.values["qto.ground_length"]).toBeCloseTo(9.0, 6);

      // Explicit lengthFt and explicit conductors stay authoritative
      const mOv = measureElement(m.elements, cktOverride);
      expect(mOv?.sizeGroup).toBe("#10 CU");
      expect(mOv?.values["qto.length"]).toBeCloseTo(85 * M_PER_FT, 6);
      expect(mOv?.values["qto.conductor_length"]).toBeCloseTo(170 * M_PER_FT, 6);
      expect(mOv?.values["qto.ground_length"]).toBeCloseTo(85 * M_PER_FT, 6);

      // Spare circuit with no members and no explicit length stays count-only
      const mSpare = measureElement(m.elements, cktSpare);
      expect(mSpare?.values).toEqual({ "qto.count": 1 });

      // Moving a member re-measures the circuit even when the service_link record itself is unchanged
      const movedElements: Record<string, BimElement> = {
        ...m.elements,
        "rec-3": part("rec-3", "lvl-1", 8000, 4000, 450),
      };
      expect(movedElements["ckt-1p"]).toBe(m.elements["ckt-1p"]);
      const movedMeasure = measureElement(movedElements, ckt1p);
      expect(movedMeasure?.values["qto.length"]).toBeCloseTo(13.05, 6);
      expect(movedMeasure?.values["qto.conductor_length"]).toBeCloseTo(26.1, 6);
    });
  });
});
