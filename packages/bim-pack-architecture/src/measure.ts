import { hostedIds, planHostHoles, signedPolygonArea, type MeasureRuleDef } from "@permitzip/bim-kernel";
import { asRoof, roofBlocks, roofFacets, ROOF_KIND } from "./kinds";

/** The Architecture add-on's measure rule (`MEASURE_RULE_POINT`): a roof's faces as they are drawn, less every opening. */

const MM2_PER_M2 = 1e6;
const MM_PER_M = 1000;

export const ROOF_MEASURE_RULE: MeasureRuleDef = {
  id: "architecture.roof",
  label: "Roofs",
  kinds: [ROOF_KIND],
  measures: [
    { key: "qto.area", kind: "area", unit: "m2", from: "plan area less its openings", label: "Area", primary: true },
    { key: "qto.area_surface", kind: "area", unit: "m2", from: "top surface area along its slopes, less its openings", label: "Surface area" },
    { key: "qto.volume", kind: "volume", unit: "m3", from: "plan area × plumb thickness", label: "Volume" },
    { key: "qto.count", kind: "count", unit: "ea", from: "one per element", label: "Count" },
  ],
  reads: (el, elements) => [...hostedIds(elements, el.id)],
  measure(el, elements): Readonly<Record<string, number>> {
    const roof = asRoof(el);
    if (!roof) return {};
    const holes = planHostHoles(elements, el);
    let plan = 0;
    let surface = 0;
    for (const face of roofFacets(roof)) {
      const area = roofBlocks(face.outline, holes).reduce((sum, piece) => sum + Math.abs(signedPolygonArea(piece)), 0) / MM2_PER_M2;
      plan += area;
      surface += area * Math.hypot(1, face.rise.x, face.rise.y);
    }
    return { "qto.area": plan, "qto.area_surface": surface, "qto.volume": (plan * roof.thicknessMm) / MM_PER_M, "qto.count": 1 };
  },
};
