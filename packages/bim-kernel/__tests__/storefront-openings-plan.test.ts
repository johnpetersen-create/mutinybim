/**
 * @jest-environment node
 *
 * A glazed wall in plan stops its frame at a hosted opening: mullions land at both jambs, the rest is divided
 * into even bays, and nothing is drawn across the doorway. Fails when the rhythm runs over the whole wall.
 */
import { phaseStandingOf, planGraphicsContext, type PlanGraphic, type Vec2 } from "../src";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import { lineJoinPlanGraphics } from "../src/joins/plan";
import { MATERIAL_POINT } from "../src/materials";
import { twoLevels, type Log } from "./a13a-fixtures";

const PACK = definePack({ id: "zz", name: "ZZ glass", version: "1.0.0", kernel: "^1.11.0" }, [
  contribute(MATERIAL_POINT, [{ id: "zz.glass", name: "Glass", category: "glazing", color: "#cde8f5", roughness: 0.1, metalness: 0, pattern: "glass" }]),
]);

function storefront(opening?: { readonly s: number; readonly widthMm: number; readonly heightMm: number; readonly openingType?: string; readonly values?: Record<string, number> }): Log {
  const m = twoLevels();
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3353 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 7200, y: 0 } }, values: { "material.id": "zz.glass" } });
  if (opening) m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: opening.openingType ?? "door", hostId: "w", s: opening.s, side: 1, size: { widthMm: opening.widthMm, heightMm: opening.heightMm }, ...(opening.values ? { values: opening.values } : {}) });
  return m;
}

const xs = (points: readonly Vec2[]) => [Math.min(...points.map((p) => p.x)), Math.max(...points.map((p) => p.x))].map((v) => Math.round(v * 10) / 10) as [number, number];

function drawn(m: Log, phaseId?: string): { readonly mullions: [number, number][]; readonly all: [number, number][] } {
  const el = m.head.elements["w"]!;
  const plain = planGraphicsContext(m.head, { scale: 48, levelId: "L1", detail: "fine", drawing: "view" });
  const ctx = phaseId ? { ...plain, standing: phaseStandingOf(m.head, { phaseId }) } : plain;
  const g = lineJoinPlanGraphics(el, ctx) as readonly PlanGraphic[];
  const all: [number, number][] = [];
  const mullions: [number, number][] = [];
  for (const x of g) {
    if (x.form === "line") all.push(xs([x.a, x.b]));
    if (x.form !== "polyline") continue;
    all.push(xs(x.points));
    if (x.pen === "thin") mullions.push(xs(x.points));
  }
  return { mullions: mullions.sort((a, b) => a[0] - b[0]), all };
}

describe("a glazed wall's plan round a hosted opening", () => {
  it("puts mullions at both jambs, even bays beside them, and draws nothing across the doorway", () => {
    withPackSet(PackSet.create([PACK]), () => {
      const { mullions, all } = drawn(storefront({ s: 3300, widthMm: 1800, heightMm: 2134 }));
      const [a, b] = [2400, 4200];
      expect(all.filter(([x0, x1]) => x0 < b - 0.5 && x1 > a + 0.5)).toEqual([]);
      expect(mullions).toContainEqual([a - 55, a]);
      expect(mullions).toContainEqual([b, b + 55]);
      const centres = mullions.map(([x0, x1]) => (x0 + x1) / 2);
      for (let i = 1; i < centres.length; i++) {
        if (mullions[i - 1]![1] === a) continue;
        expect(centres[i]! - centres[i - 1]!).toBeLessThanOrEqual(1200);
      }
    });
  });

  it("runs on past a window whose sill is above the plan cut, and keeps the rhythm of a wall with no opening", () => {
    withPackSet(PackSet.create([PACK]), () => {
      const high = drawn(storefront({ s: 3300, widthMm: 1800, heightMm: 600, openingType: "window", values: { "opening.sill_mm": 2400 } }));
      expect(high.all.some(([x0, x1]) => x0 < 3000 && x1 > 3600)).toBe(true);
      const { mullions } = drawn(storefront());
      expect(mullions.map(([x0, x1]) => Math.round((x0 + x1) / 2))).toEqual([14, 1200, 2400, 3600, 4800, 6000, 7186]);
    });
  });

  it("frames a door only in a phase where it stands", () => {
    withPackSet(PackSet.create([PACK]), () => {
      const m = storefront({ s: 3300, widthMm: 1800, heightMm: 2134 });
      m.ok({ type: "set_element_phases", ids: ["w"], phaseCreated: "phase-existing" });
      m.ok({ type: "set_element_phases", ids: ["d"], phaseCreated: "phase-new" });
      expect(drawn(m, "phase-existing")).toEqual(drawn(storefront()));
      expect(drawn(m, "phase-new")).toEqual(drawn(storefront({ s: 3300, widthMm: 1800, heightMm: 2134 })));
    });
  });
});
