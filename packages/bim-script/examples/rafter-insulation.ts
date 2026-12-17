/** Run locally with `npm run example -- rafter-insulation`. */
import { building, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "element_type", "architecture.roof", "architecture.rafter_insulation"] },
  parameters: { resize: { type: "boolean", label: "Change the same field to 120 mm", default: false } },
  run(ctx, { resize }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const point = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const roof = building.roof(ctx, {
      level, form: "shed", slopeRise: 0.75, slopeDirectionDeg: 90, baseOffset: mm(650),
      points: [point(29800, 0), point(30800, 0), point(30800, 2400), point(29800, 2400)],
    });
    const rafter = (x: number) => {
      const elementId = building.beam(ctx, {
        level, from: point(x, 0), to: point(x, 2400), width: mm(80), depth: mm(250),
      });
      ctx.edit({ type: "set_element_placement", elementId, placement: {
        kind: "line", levelId: level, start: { x, y: 0 }, end: { x, y: 2400 },
        startOffsetMm: 500, endOffsetMm: 2300, lateral: "center", vertical: "top",
      } });
      return elementId;
    };

    // A 1600 mm run with 1200 mm rise gives 2000 mm along the roof plane.
    const field = building.rafterInsulation(ctx, {
      id: "bay-insulation", roof, rafters: [rafter(29960), rafter(30640)],
      startEdge: [point(30000, 400), point(30600, 400)],
      endEdge: [point(30000, 2000), point(30600, 2000)],
      thickness: mm(160), material: "architecture.batt_insulation",
    });
    if (resize) building.setRafterInsulationThickness(ctx, field, mm(120));
    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Placed one synthetic insulation field flush with the rafter undersides." });
    }
    ctx.label("Insulate one 600 × 2000 mm rafter bay");
  },
});
