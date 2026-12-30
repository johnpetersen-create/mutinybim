/** Run locally with `npm run example -- rafter-insulation-bays`. */
import { building, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "element_type", "architecture.roof", "architecture.rafter_insulation"] },
  parameters: {
    placeAccepted: { type: "boolean", label: "Place the first unambiguous candidate bay", default: true },
  },
  run(ctx, { placeAccepted }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const pt = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const roof = building.roof(ctx, {
      level, form: "shed", slopeRise: 0.75, slopeDirectionDeg: 90, baseOffset: mm(650),
      points: [pt(32000, 0), pt(34200, 0), pt(34200, 2400), pt(32000, 2400)],
    });
    const rafter = (x: number, width = 80) => {
      const elementId = building.beam(ctx, {
        level, from: pt(x, 0), to: pt(x, 2400), width: mm(width), depth: mm(250),
      });
      ctx.edit({ type: "set_element_placement", elementId, placement: {
        kind: "line", levelId: level, start: { x, y: 0 }, end: { x, y: 2400 },
        startOffsetMm: 500, endOffsetMm: 2300, lateral: "center", vertical: "top",
      } });
      return elementId;
    };

    // Three parallel rafters with unequal clear widths: 520 mm (bay 0) and 700 mm (bay 1).
    rafter(32240, 80);  // inner right face at 32280
    rafter(32860, 120); // inner left at 32800 (520 mm clear), inner right at 32920
    rafter(33660, 80);  // inner left at 33620 (700 mm clear)

    const preview = building.rafterInsulationBays(ctx, { roof });
    ctx.report("Detected insulation bays", {
      roof: preview.roof,
      rafters: preview.rafters,
      candidates: preview.candidates.map(b => ({
        index: b.index, rafters: b.rafters, clearWidthMm: b.clearWidthMm,
        clearLengthMm: b.clearLengthMm, availableDepthMm: b.availableDepthMm,
      })),
      needsReview: preview.needsReview.map(b => ({
        index: b.index, rafters: b.rafters, reasons: b.reasons,
      })),
    });

    const accepted = preview.candidates[0];
    if (placeAccepted && accepted?.placement) {
      building.rafterInsulation(ctx, {
        ...accepted.placement,
        thickness: mm(160),
        material: "architecture.batt_insulation",
      });
    }
    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Detected unequal rafter bays on a pitched roof face and placed one accepted bay." });
    }
    ctx.label("Detect candidate insulation bays on a pitched roof face");
  },
});
