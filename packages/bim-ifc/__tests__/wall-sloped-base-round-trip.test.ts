/**
 * @jest-environment node
 *
 * Regression for #4319: sloping a wall's base while its top is bound to a roof
 * or level must keep the exported and round-tripped IFC wall head pinned at
 * the bound elevation (4000 mm), while an unbound fixed-height wall still
 * slopes its top parallel with its base (4000 -> 4600 mm).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, landImport, sampleWallProfileMm, type BimElement, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

const PROJECT = { id: "4319a11e-7d3e-4b89-9a60-1e2d3c4b5a69", name: "Sloped base bound head round trip" };
const FOOTPRINT = [
  { x: 0, y: 0 },
  { x: 10_000, y: 0 },
  { x: 10_000, y: 8000 },
  { x: 0, y: 8000 },
];
const emptyModel = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

describe("sloped-base walls round trip through IFC with bound heads pinned", () => {
  it("exports and re-imports roof-bound, level-bound, and unbound sloped-base walls with exact top elevations", () => {
    const m = twoLevels("ifc-sloped-base-bound-head");
    m.ok({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: FOOTPRINT } });
    m.ok({ type: "create_element", elementId: "w-roof", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 7000, y: 1000 } }, topSurface: { to: "roof", elementId: "r" } });
    m.ok({ type: "create_element", elementId: "w-level", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 3000 }, end: { x: 7000, y: 3000 } }, topLevelId: "L2" });
    m.ok({ type: "create_element", elementId: "w-free", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 5000 }, end: { x: 7000, y: 5000 } }, size: { heightMm: 3800 } });
    for (const id of ["w-roof", "w-level", "w-free"]) {
      const el = m.head.elements[id];
      if (el?.kind !== "wall" || el.placement?.kind !== "line") throw new Error(`missing line wall ${id}`);
      m.ok({ type: "set_element_placement", elementId: id, placement: { ...el.placement, startOffsetMm: 200, endOffsetMm: 800 } });
    }

    const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-01T00:00:00" });
    const back = importIfc(out.text, { model: emptyModel(), referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture"] });
    const landed = landImport(emptyModel(), back.records).model;
    const byGuid = new Map<string, BimElement>();
    for (const el of Object.values(landed.elements)) {
      if ("provenance" in el && el.provenance?.ifcGlobalId) byGuid.set(el.provenance.ifcGlobalId, el);
    }
    const readBack = (id: string): Wall => {
      const guid = out.report.globalIds[id];
      const el = guid ? byGuid.get(guid) : undefined;
      if (el?.kind !== "wall") throw new Error(`Wall ${id} did not round-trip as a native wall`);
      return el;
    };

    // Sample at world X stations (1000, 4000, 7000) regardless of which direction IFC import orients the wall line.
    const profileAtWorldX = (w: Wall, xs: readonly number[]) => {
      const dx = w.end.x - w.start.x;
      const dy = w.end.y - w.start.y;
      const length = Math.hypot(dx, dy);
      return xs.map((x) => {
        const s = ((x - w.start.x) * dx) / length;
        return sampleWallProfileMm(w, s, w.height);
      });
    };

    for (const id of ["w-roof", "w-level"]) {
      const w = readBack(id);
      expect(profileAtWorldX(w, [1000, 4000, 7000])).toEqual([
        { baseMm: 200, topMm: 4000 },
        { baseMm: 500, topMm: 4000 },
        { baseMm: 800, topMm: 4000 },
      ]);
    }
    const free = readBack("w-free");
    expect(profileAtWorldX(free, [1000, 4000, 7000])).toEqual([
      { baseMm: 200, topMm: 4000 },
      { baseMm: 500, topMm: 4300 },
      { baseMm: 800, topMm: 4600 },
    ]);
  });
});
