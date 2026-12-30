/** @jest-environment node */
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import {
  CLASS_CLEARANCES_POINT,
  CLASS_POINT,
  activeClassRegistry,
  classClearancesOf,
  classClearancesRowProblems,
  hasClassClearances,
  openingKeepOutZones,
} from "../src";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";
import { element, twoLevels } from "./a13a-fixtures";

describe("CLASS_CLEARANCES_POINT (domain-neutral clearance zones by class)", () => {
  const ACCESS_PACK = definePack(
    { id: "zz", name: "Access hatches (test)", version: "0.1.0", kernel: `^${PACK_CONTRACT_VERSION}`, description: "Synthetic second consumer proving class clearances work for any add-on." },
    [
      contribute(CLASS_POINT, [
        { id: "zz.access_hatch", label: "Access hatch", parent: "arch.door", discipline: "architecture" },
        { id: "zz.fire_access_hatch", label: "Fire access hatch", parent: "zz.access_hatch", discipline: "architecture" },
      ]),
      contribute(CLASS_CLEARANCES_POINT, [
        {
          classId: "zz.access_hatch",
          label: "Access hatch front service reach",
          clearances: (_model, el) => {
            if (el.kind !== "opening") return [];
            return [
              {
                id: "front-reach",
                name: "Front service reach",
                purpose: "service_access",
                cite: "Generic planning default — verify with project requirements",
                corners: [
                  { x: 1000, y: 100 },
                  { x: 2000, y: 100 },
                  { x: 2000, y: 1100 },
                  { x: 1000, y: 1100 },
                ],
                bottomMm: 0,
                topMm: 2200,
              },
            ];
          },
        },
      ]),
    ],
  );

  it("resolves class-declared clearance zones for the class and its subclasses via openingKeepOutZones", () => {
    withPackSet(PackSet.create([ARCHITECTURE_PACK, ACCESS_PACK]), () => {
      expect(hasClassClearances()).toBe(true);
      const m = twoLevels("class-clearances");
      m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 4000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } });
      m.ok({ type: "create_hosted", elementId: "hatch", kind: "opening", openingType: "door", mark: "AH-1", hostId: "wall", s: 1500, side: 1, size: { widthMm: 1000, heightMm: 1000 } });
      m.ok({ type: "set_element_class", elementIds: ["hatch"], classId: "zz.fire_access_hatch" });

      const hatch = element(m.head, "hatch");
      if (hatch.kind !== "opening") throw new Error("expected an opening");

      const direct = classClearancesOf(m.head, hatch, activeClassRegistry());
      expect(direct).toHaveLength(1);
      expect(direct[0]).toMatchObject({ id: "front-reach", name: "Front service reach", purpose: "service_access" });

      const combined = openingKeepOutZones(m.head, hatch);
      expect(combined).toEqual(direct);
    });
  });

  it("reports row conformance problems clearly", () => {
    expect(classClearancesRowProblems([
      { classId: "zz.a", label: "", clearances: () => [] },
      { classId: "zz.a", label: "Dup", clearances: () => [] },
    ])).toEqual([
      "class clearances zz.a has no label",
      "class clearances zz.a is declared twice",
    ]);
  });
});
