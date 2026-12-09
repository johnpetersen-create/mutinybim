/**
 * @jest-environment node
 *
 * Changing a wall's type (set_element_type: what Properties' Type picker and
 * a script's `building.setType` send). A wall takes the new type's name, and
 * its drawn thickness when the type states one, as drawing a wall of that
 * type would; a face-placed wall keeps its face; one Undo puts it all back.
 * A type that states no size, and clearing the type, keep the thickness.
 *
 * A wall that already has the type keeps a thickness set by hand.
 *
 * Fails on the previous code: only `typeId` changed, so a 124 mm partition
 * retyped to the 8 in CMU stayed 124 mm and kept the partition's label. (The
 * undo case passed before too; it guards the fix rather than reproducing it.)
 */
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { executeCommand, measureElement, withUpgradePolicy, type BimElement, type Wall } from "../src";
import { PackSet, withPackSet } from "../src/packs";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const PARTITION = "architecture.type.interior_partition"; // 124 mm
const CMU = "architecture.type.exterior_cmu_8"; // 194 mm
const LINE = { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } as const;

const withArchitecture = <T>(fn: () => T): T => withPackSet(PackSet.create([ARCHITECTURE_PACK]), fn);
const wall = (m: Log, id: string): Wall => {
  const el: BimElement = element(m.head, id);
  if (el.kind !== "wall") throw new Error(`${id} is a ${el.kind}`);
  return el;
};
const volume = (m: Log, id: string): number | undefined => measureElement(m.head.elements, wall(m, id))?.values["qto.volume"] as number | undefined;

describe("arch wall type swap", () => {
  it("a partition retyped to the 8 in CMU takes its thickness and name, and its volume grows", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-cmu");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      expect(wall(m, "w").thickness).toBe(124);
      const before = volume(m, "w") ?? NaN;
      const preview = withUpgradePolicy(() => true, () => executeCommand(m.head, { type: "set_element_type", elementIds: ["w"], typeId: CMU }));
      expect(preview.ok && preview.summary?.join(" ")).toMatch(/; the wall is now 7.638" thick/);
      m.ok({ type: "set_element_type", elementIds: ["w"], typeId: CMU });
      const w = wall(m, "w");
      expect(w.typeId).toBe(CMU);
      expect(w.thickness).toBe(194);
      expect(w.wallType).toBe('Exterior 8" CMU');
      // 6 m long, 3.048 m tall: 0.194 m thick now.
      expect(volume(m, "w")).toBeCloseTo(6 * 3.048 * 0.194, 4);
      expect(volume(m, "w")).toBeGreaterThan(before);
    });
  });

  it("a second wall retyped to the CMU the model already has also takes 194 mm", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-adopted");
      m.ok({ type: "create_element", elementId: "a", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      m.ok({ type: "create_element", elementId: "b", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 } } });
      m.ok({ type: "set_element_type", elementIds: ["a"], typeId: CMU });
      expect(element(m.head, CMU).kind).toBe("element_type");
      m.ok({ type: "set_element_type", elementIds: ["b"], typeId: CMU });
      expect(wall(m, "b").thickness).toBe(194);
      expect(wall(m, "b").wallType).toBe('Exterior 8" CMU');
    });
  });

  it("one undo puts back the thickness, the type and the label, and takes the added type away", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-undo");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      const before = wall(m, "w");
      const cs = m.ok({ type: "set_element_type", elementIds: ["w"], typeId: CMU });
      m.ok({ type: "undo", revision: cs.revision });
      const after = wall(m, "w");
      expect([after.thickness, after.typeId, after.wallType]).toEqual([before.thickness, before.typeId, before.wallType]);
      expect([after.start, after.end]).toEqual([before.start, before.end]);
      expect(m.head.elements[CMU]).toBeUndefined();
    });
  });

  it("a wall that already has the type keeps its hand-set thickness, and the summary counts only walls that changed", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-same");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      m.ok({ type: "create_element", elementId: "w2", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 } }, typeId: PARTITION });
      m.ok({ type: "set_element_type", elementIds: ["w"], typeId: CMU });
      m.ok({ type: "set_element_thickness", elementIds: ["w"], thicknessMm: 300 });
      const preview = withUpgradePolicy(() => true, () => executeCommand(m.head, { type: "set_element_type", elementIds: ["w", "w2"], typeId: CMU }));
      expect(preview.ok && preview.summary?.join(" ")).toMatch(/; the wall is now 7.638" thick/);
      m.ok({ type: "set_element_type", elementIds: ["w", "w2"], typeId: CMU });
      expect(wall(m, "w").thickness).toBe(300);
      expect(wall(m, "w2").thickness).toBe(194);
      const again = withUpgradePolicy(() => true, () => executeCommand(m.head, { type: "set_element_type", elementIds: ["w"], typeId: CMU }));
      expect(again.ok && again.summary?.join(" ")).not.toMatch(/thick/);
    });
  });

  it("a type that states no size keeps the thickness and gives its name", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-no-size");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      m.ok({ type: "create_element_type", typeId: "zz.type.plain", name: "Plain wall", forKinds: ["wall"], values: { "zz.note": "no size" } });
      m.ok({ type: "set_element_type", elementIds: ["w"], typeId: "zz.type.plain" });
      expect(wall(m, "w").thickness).toBe(124);
      expect(wall(m, "w").wallType).toBe("Plain wall");
    });
  });

  it("clearing the type keeps the thickness and labels it a plain wall again", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-clear");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: CMU });
      m.ok({ type: "set_element_type", elementIds: ["w"], typeId: null });
      const w = wall(m, "w");
      expect(w.typeId).toBeUndefined();
      expect(w.thickness).toBe(194);
      expect(w.wallType).toBe("Wall");
    });
  });

  it("a wall placed by its face keeps that face; its centreline moves by half the change", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-face");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      m.ok({ type: "set_element_placement", elementId: "w", placement: { ...LINE, levelId: "L1", startOffsetMm: 0, endOffsetMm: 0, lateral: "left", vertical: "bottom" } });
      const before = wall(m, "w");
      expect(Math.abs(before.start.y)).toBe(62);
      m.ok({ type: "set_element_type", elementIds: ["w"], typeId: CMU });
      const after = wall(m, "w");
      expect(after.thickness).toBe(194);
      expect(after.placement?.kind === "line" ? [after.placement.start, after.placement.end] : null).toEqual([LINE.start, LINE.end]);
      expect(Math.abs(after.start.y)).toBe(97);
      expect(Math.sign(after.start.y)).toBe(Math.sign(before.start.y));
    });
  });

  it("custom create_element_type size applies on BOTH create_element and set_element_type for walls and slabs", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-custom-size");
      m.ok({ type: "create_element_type", typeId: "zz.type.acoustic_10", name: "Acoustic 10 in", forKinds: ["wall"], size: { thicknessMm: 254 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.slab_4", name: "4 in SOG", forKinds: ["slab"], size: { thicknessMm: 102 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.slab_8", name: "8 in Structural", forKinds: ["slab"], size: { thicknessMm: 203 } });

      // Creating with custom type inherits its stored size.
      m.ok({ type: "create_element", elementId: "w-custom", kind: "wall", levelId: "L1", placement: LINE, typeId: "zz.type.acoustic_10" });
      expect(wall(m, "w-custom").thickness).toBe(254);
      expect(wall(m, "w-custom").wallType).toBe("Acoustic 10 in");

      // Retyping a starter wall to a custom type takes its stored size and name.
      m.ok({ type: "create_element", elementId: "w-swap", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      m.ok({ type: "set_element_type", elementIds: ["w-swap"], typeId: "zz.type.acoustic_10" });
      expect(wall(m, "w-swap").thickness).toBe(254);
      expect(wall(m, "w-swap").wallType).toBe("Acoustic 10 in");

      // Slabs also inherit custom type thickness on create and on set_element_type.
      const area = { kind: "area" as const, outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }] };
      m.ok({ type: "create_element", elementId: "s1", kind: "slab", levelId: "L1", placement: area, typeId: "zz.type.slab_4" });
      expect(m.head.elements["s1"]?.kind === "slab" ? m.head.elements["s1"].thickness : null).toBe(102);
      m.ok({ type: "set_element_type", elementIds: ["s1"], typeId: "zz.type.slab_8" });
      expect(m.head.elements["s1"]?.kind === "slab" ? m.head.elements["s1"].thickness : null).toBe(203);
    });
  });

  it("beams, columns, and components take their new type name and size on set_element_type", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-beam-col-comp");
      m.ok({ type: "create_element_type", typeId: "zz.type.w12", name: "W12x26", forKinds: ["beam"] });
      m.ok({ type: "create_element_type", typeId: "zz.type.w18", name: "W18x50", forKinds: ["beam"] });
      m.ok({ type: "create_element_type", typeId: "zz.type.col_12", name: "12x12 Col", forKinds: ["column"], size: { widthMm: 305, depthMm: 305, heightMm: 3200 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.col_24", name: "24x18 Col", forKinds: ["column"], size: { widthMm: 610, depthMm: 457, heightMm: 3600 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.desk_sm", name: "Small Desk", forKinds: ["component"], size: { widthMm: 1200, depthMm: 600 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.desk_lg", name: "Conference Table", forKinds: ["component"], size: { widthMm: 2400, depthMm: 1000 } });

      m.ok({ type: "create_element", elementId: "b1", kind: "beam", levelId: "L1", placement: LINE, typeId: "zz.type.w12" });
      expect(m.head.elements["b1"]?.kind === "beam" ? m.head.elements["b1"].sectionName : null).toBe("W12x26");
      m.ok({ type: "set_element_type", elementIds: ["b1"], typeId: "zz.type.w18" });
      expect(m.head.elements["b1"]?.kind === "beam" ? m.head.elements["b1"].sectionName : null).toBe("W18x50");
      m.ok({ type: "set_element_type", elementIds: ["b1"], typeId: null });
      expect(m.head.elements["b1"]?.kind === "beam" ? m.head.elements["b1"].sectionName : null).toBe("Beam");

      m.ok({ type: "create_element", elementId: "c1", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 1000, y: 1000 } }, typeId: "zz.type.col_12" });
      m.ok({ type: "set_element_type", elementIds: ["c1"], typeId: "zz.type.col_24" });
      const col = m.head.elements["c1"];
      expect(col?.kind === "column" ? { size: col.size, height: col.height } : null).toEqual({ size: { x: 610, y: 457 }, height: 3600 });

      m.ok({ type: "create_element", elementId: "comp1", kind: "component", levelId: "L1", placement: { kind: "point", position: { x: 2000, y: 1000 } }, typeId: "zz.type.desk_sm" });
      m.ok({ type: "set_element_type", elementIds: ["comp1"], typeId: "zz.type.desk_lg" });
      const comp = m.head.elements["comp1"];
      expect(comp?.kind === "component" ? { typeName: comp.typeName, size: comp.size } : null).toEqual({ typeName: "Conference Table", size: { x: 2400, y: 1000 } });
      m.ok({ type: "set_element_type", elementIds: ["comp1"], typeId: null });
      expect(m.head.elements["comp1"]?.kind === "component" ? m.head.elements["comp1"].typeName : null).toBe("Component");
    });
  });

  it("openings take their new type width/height and refuse when resized past the host wall or into a neighbor", () => {
    withArchitecture(() => {
      const m = twoLevels("swap-opening");
      m.ok({ type: "create_element_type", typeId: "zz.type.door_3070", name: "Single 3070", forKinds: ["opening"], size: { widthMm: 914, heightMm: 2134 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.door_6070", name: "Double 6070", forKinds: ["opening"], size: { widthMm: 1829, heightMm: 2134 } });
      m.ok({ type: "create_element_type", typeId: "zz.type.door_huge", name: "Oversized 6m", forKinds: ["opening"], size: { widthMm: 6000, heightMm: 2134 } });

      // 4m wall with one door at the center: 3070 -> 6070 fits cleanly.
      m.ok({ type: "create_element", elementId: "w-host", kind: "wall", levelId: "L1", placement: LINE, typeId: PARTITION });
      m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", hostId: "w-host", s: 2000, side: 1, typeId: "zz.type.door_3070" });
      expect(m.head.elements["d1"]?.kind === "opening" ? m.head.elements["d1"].width : null).toBe(914);
      m.ok({ type: "set_element_type", elementIds: ["d1"], typeId: "zz.type.door_6070" });
      expect(m.head.elements["d1"]?.kind === "opening" ? { w: m.head.elements["d1"].width, h: m.head.elements["d1"].height } : null).toEqual({ w: 1829, h: 2134 });

      // Widening beyond the 4m host wall refuses cleanly.
      const tooWide = withUpgradePolicy(() => true, () => executeCommand(m.head, { type: "set_element_type", elementIds: ["d1"], typeId: "zz.type.door_huge" }));
      expect(tooWide.ok).toBe(false);

      // Adding a nearby door and widening into it also refuses cleanly.
      m.ok({ type: "set_element_type", elementIds: ["d1"], typeId: "zz.type.door_3070" });
      m.ok({ type: "create_hosted", elementId: "d2", kind: "opening", openingType: "door", hostId: "w-host", s: 3200, side: 1, typeId: "zz.type.door_3070" });
      const overlaps = withUpgradePolicy(() => true, () => executeCommand(m.head, { type: "set_element_type", elementIds: ["d1"], typeId: "zz.type.door_6070" }));
      expect(overlaps.ok).toBe(false);
    });
  });
});
