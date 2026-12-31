/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * #2365 Gap B: IFC export of wall recesses as `IfcOpeningElement` (`.RECESS.`)
 * voiding their host wall via `IfcRelVoidsElement`, in both IFC4X3_ADD2 and
 * IFC4, and full export -> import round-trip back to native wall recesses.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  OPENING_FILL_OFFSET_KEY,
  landImport,
  measureElement,
  wallCutsOf,
  withUpgradePolicy,
  type ModelState,
  type Revision,
  type Wall,
} from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  danglingReferences,
  exportIfc,
  exportIfc4Architecture,
  importIfc,
  readStep,
} from "../src";
import { PROJECT, ofType } from "./a13a-ifc-support";

installFirstPartyAddOns();

const STAMP = "2026-12-30T00:00:00Z";
const emptyHost = (): ModelState => ({
  modelId: "roundtrip-host",
  revision: 0 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

function reimport(ifcText: string) {
  const plan = importIfc(ifcText, {
    model: emptyHost(),
    referenceId: "ref-rt",
    sourceKey: "rt-v1",
    sourceId: "rt-src",
    label: "Round-trip",
    disciplines: ["architecture"],
  });
  const landed = withUpgradePolicy(() => true, () => landImport(emptyHost(), plan.records));
  expect(landed.dropped).toEqual([]);
  return { plan, model: landed.model };
}

describe("IFC export and round-trip of wall recesses (#2365)", () => {
  it("exports left and right recesses (bounded and open-ended) as IFCOPENINGELEMENT(.RECESS.) and round-trips cleanly", () => {
    const m = twoLevels("recess-export-rt");
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: "w1",
      levelId: "L1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
      values: { mark: "W-1" },
    });
    m.ok({
      type: "create_hosted",
      elementId: "d1",
      kind: "opening",
      openingType: "door",
      mark: "D-1",
      hostId: "w1",
      s: 1500,
      side: 1,
      size: { widthMm: 900, heightMm: 2100 },
    });
    // Bounded recess on left face beside the door.
    m.ok({
      type: "set_wall_cut",
      wallId: "w1",
      cutId: "cabinet",
      cut: { kind: "recess", face: "left", fromMm: 3000, toMm: 4200, bottomMm: 800, topMm: 1800, depthMm: 80 },
    });
    // Open-ended recess on right face running to wall end.
    m.ok({
      type: "set_wall_cut",
      wallId: "w1",
      cutId: "chase",
      cut: { kind: "recess", face: "right", fromMm: 4800, bottomMm: 0, topMm: 2400, depthMm: 60 },
    });

    const { text, report } = exportIfc({ model: m.head, project: PROJECT, timeStamp: STAMP });
    expect(report.warnings.filter((w) => w.includes("recess"))).toEqual([]);
    expect(report.approximated.filter((a) => a.kind === "without_recesses")).toEqual([]);
    const file = readStep(text);
    expect(danglingReferences(file)).toEqual([]);

    // 1 door opening + 2 recesses = 3 IFCOPENINGELEMENT, 3 IFCRELVOIDSELEMENT, 1 IFCRELFILLSELEMENT.
    const openings = ofType(file, "IFCOPENINGELEMENT");
    expect(openings).toHaveLength(3);
    expect(report.counts.openings).toBe(3);
    expect(ofType(file, "IFCRELVOIDSELEMENT")).toHaveLength(3);
    expect(ofType(file, "IFCRELFILLSELEMENT")).toHaveLength(1);
    const recessEntities = openings.filter((e) => e.args[8]?.kind === "enum" && e.args[8].value === "RECESS");
    expect(recessEntities).toHaveLength(2);
    expect(recessEntities.map((e) => (e.args[2]?.kind === "string" ? e.args[2].value : null)).sort()).toEqual(["cabinet", "chase"]);

    // Round-trip back through importIfc.
    const { plan, model: back } = reimport(text);
    const wallSummary = plan.report.classes.find((c) => c.classId === "arch.wall");
    expect(wallSummary?.converted).toBe(1);
    expect(wallSummary?.linked).toEqual([]);

    const importedWall = Object.values(back.elements).find((el): el is Wall => el.kind === "wall");
    expect(importedWall).toBeDefined();
    const { recesses, unfit } = wallCutsOf(back.elements, importedWall!);
    expect(unfit).toEqual([]);
    expect(recesses).toHaveLength(2);

    const bySide = [...recesses].sort((a, b) => b.side - a.side);
    // Left recess: bounded [3000, 4200], [800, 1800], depth 80.
    expect(bySide[0]).toMatchObject({ side: 1, a: 3000, b: 4200, lo: 800, hi: 1800, depthMm: 80 });
    // Right recess: open to wall end [4800, 6000], [0, 2400], depth 60.
    expect(bySide[1]).toMatchObject({ side: -1, a: 4800, b: 6000, lo: 0, hi: 2400, depthMm: 60 });
    const rawChase = importedWall!.cuts?.find((c) => c.kind === "recess" && "face" in c && c.face === "right");
    expect(rawChase).toMatchObject({ face: "right", fromMm: 4800, bottomMm: 0, topMm: 2400, depthMm: 60 });
    expect(rawChase && "toMm" in rawChase ? rawChase.toMm : undefined).toBeUndefined();

    // Volume matches original to 4 decimal places.
    const origVol = measureElement(m.head.elements, m.head.elements.w1!)?.values["qto.volume"] ?? NaN;
    const backVol = measureElement(back.elements, importedWall!)?.values["qto.volume"] ?? NaN;
    expect(backVol).toBeCloseTo(origVol, 4);
  });

  it("round-trips recesses on a rotated (angled) wall", () => {
    const m = twoLevels("recess-rotated-rt");
    const len = 5000;
    const rad = (37 * Math.PI) / 180;
    const end = { x: Math.round(len * Math.cos(rad)), y: Math.round(len * Math.sin(rad)) };
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: "w1",
      levelId: "L1",
      size: { thicknessMm: 250, heightMm: 3000 },
      placement: { kind: "line", start: { x: 1000, y: 2000 }, end: { x: 1000 + end.x, y: 2000 + end.y } },
    });
    m.ok({
      type: "set_wall_cut",
      wallId: "w1",
      cutId: "niche",
      cut: { kind: "recess", face: "right", fromMm: 1200, toMm: 2400, bottomMm: 600, topMm: 1800, depthMm: 90 },
    });

    const { text } = exportIfc({ model: m.head, project: PROJECT, timeStamp: STAMP });
    const { plan, model: back } = reimport(text);
    expect(plan.report.classes.find((c) => c.classId === "arch.wall")?.linked).toEqual([]);
    const importedWall = Object.values(back.elements).find((el): el is Wall => el.kind === "wall");
    expect(importedWall).toBeDefined();
    const { recesses, unfit } = wallCutsOf(back.elements, importedWall!);
    expect(unfit).toEqual([]);
    expect(recesses).toHaveLength(1);
    expect(recesses[0]!.side).toBe(-1);
    expect(recesses[0]!.a).toBeCloseTo(1200, 0);
    expect(recesses[0]!.b).toBeCloseTo(2400, 0);
    expect(recesses[0]!.lo).toBeCloseTo(600, 0);
    expect(recesses[0]!.hi).toBeCloseTo(1800, 0);
    expect(recesses[0]!.depthMm).toBeCloseTo(90, 0);
  });

  it("round-trips a door inside an end-to-end recess (WR-3 pattern)", () => {
    const m = twoLevels("recess-door-rt");
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: "w1",
      levelId: "L1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    });
    m.ok({
      type: "create_hosted",
      elementId: "d1",
      kind: "opening",
      openingType: "door",
      mark: "D-3",
      hostId: "w1",
      s: 2500,
      side: 1,
      size: { widthMm: 900, heightMm: 2100 },
      values: { "architecture.frame_depth": 150, [OPENING_FILL_OFFSET_KEY]: -25 },
    });
    m.ok({
      type: "set_wall_cut",
      wallId: "w1",
      cutId: "end-to-end",
      cut: { kind: "recess", face: "left", bottomMm: 0, topMm: 2500, depthMm: 50 },
    });

    const { text } = exportIfc({ model: m.head, project: PROJECT, timeStamp: STAMP });
    const { plan, model: back } = reimport(text);
    expect(plan.report.classes.find((c) => c.classId === "arch.wall")?.linked).toEqual([]);
    const importedWall = Object.values(back.elements).find((el): el is Wall => el.kind === "wall");
    expect(importedWall).toBeDefined();
    expect(wallCutsOf(back.elements, importedWall!).recesses).toMatchObject([{ side: 1, a: 0, b: 6000, lo: 0, hi: 2500, depthMm: 50 }]);
    const importedDoor = Object.values(back.elements).find((el) => el.kind === "opening" && el.openingType === "door");
    expect(importedDoor).toBeDefined();
  });

  it("exports wall recesses cleanly in IFC4 architecture profile and round-trips", () => {
    const m = twoLevels("recess-ifc4-rt");
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: "w1",
      levelId: "L1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    });
    m.ok({
      type: "set_wall_cut",
      wallId: "w1",
      cutId: "panel",
      cut: { kind: "recess", face: "left", fromMm: 1000, toMm: 2200, bottomMm: 600, topMm: 1800, depthMm: 75 },
    });

    const { text, report } = exportIfc4Architecture({ model: m.head, project: PROJECT, timeStamp: STAMP });
    expect(report.schema).toBe("IFC4");
    expect(report.counts.openings).toBe(1);
    const file = readStep(text);
    expect(danglingReferences(file)).toEqual([]);
    expect(ofType(file, "IFCOPENINGELEMENT")).toHaveLength(1);
    expect(ofType(file, "IFCRELVOIDSELEMENT")).toHaveLength(1);
    expect(ofType(file, "IFCRELFILLSELEMENT")).toHaveLength(0);
    expect(ofType(file, "IFCOPENINGELEMENT")[0]?.args[8]).toEqual({ kind: "enum", value: "RECESS" });

    const { plan, model: back } = reimport(text);
    expect(plan.report.classes.find((c) => c.classId === "arch.wall")?.linked).toEqual([]);
    const importedWall = Object.values(back.elements).find((el): el is Wall => el.kind === "wall");
    expect(wallCutsOf(back.elements, importedWall!).recesses).toMatchObject([{ side: 1, a: 1000, b: 2200, lo: 600, hi: 1800, depthMm: 75 }]);
  });
});
