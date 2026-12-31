/**
 * Drawing-to-building reveal & design-alternatives comparison templates:
 * reusable, editable storyboards generated strictly from native model
 * geometry, section cuts, real finishes, and explicit saved state metadata
 * without inventing intermediate geometry or modifying building elements.
 *
 * On an existing model (such as Showcase), generates two saved presentation
 * storyboards:
 *   1. "drawing_to_building": clean plan cut (hidden_line + horizontal
 *      cropBox3d) -> smooth 3D cut expansion (shaded_edges) -> real physical
 *      material finishes (realistic), styled with `blueprint_minimal`.
 *   2. "design_alternatives": matched before/after viewpoints with explicit
 *      revision/branch state badges (`stateBadge`), styled with
 *      `editorial_light`.
 *
 * On an empty starter model with no walls or rooms yet, builds a small
 * synthetic residence first so the example also runs standalone.
 *
 * Run it: `npm run example -- presentation-reveal-alternatives`, or paste it
 * to an assistant connected to the MutinyBIM MCP server.
 */
import { building, defineScript, rendering, units } from "@permitzip/bim-script";

const m = units.m;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({
      publicNote:
        "Saved Drawing-to-Building reveal and Design-Alternatives comparison storyboards without modifying existing native building elements.",
    });
    ctx.label("Presentation templates: Drawing-to-Building reveal and Design-Alternatives comparison");

    const hasExistingBuilding =
      ctx.model.ofKind("wall").length > 0 ||
      ctx.model.ofKind("room").length > 0 ||
      ctx.model.ofKind("space").length > 0;
    if (!hasExistingBuilding) {
      const ground = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: m(0) });
      const footprint = [
        { x: m(0), y: m(0) },
        { x: m(12), y: m(0) },
        { x: m(12), y: m(8) },
        { x: m(0), y: m(8) },
      ];
      building.walls(ctx, { level: ground, points: footprint, closed: true, thickness: units.mm(250), height: m(3.2) });
      building.room(ctx, {
        level: ground,
        number: "101",
        name: "Open Living",
        outline: [
          { x: m(0.25), y: m(0.25) },
          { x: m(11.75), y: m(0.25) },
          { x: m(11.75), y: m(7.75) },
          { x: m(0.25), y: m(7.75) },
        ],
      });
    }

    const drawingToBuilding = rendering.presentationTemplate(ctx, {
      id: "view-3d-template-drawing-to-building",
      template: "drawing_to_building",
      cutMode: "plan",
      name: "Presentation — Drawing to Building (Plan Cut Reveal)",
      title: hasExistingBuilding ? "Showcase Campus" : "Courtyard House",
      subtitle: "Plan cut to 3D geometry and material finishes",
      presentationTheme: {
        preset: "blueprint_minimal",
        titlePlacement: "center",
        captionPlacement: "bottom_center",
        safeMarginRatio: 0.06,
        reducedMotion: "auto",
      },
      atmosphere: { lightingPreset: "noon" },
    });

    const designAlternatives = rendering.presentationTemplate(ctx, {
      id: "view-3d-template-design-alternatives",
      template: "design_alternatives",
      name: "Presentation — Design Alternatives (Before vs After)",
      title: "Living Area Study",
      comparison: {
        before: {
          label: "Before — Open Living",
          branchName: "Main",
          revision: 12,
        },
        after: {
          label: "After — Home Office Partition",
          branchName: "option-home-office",
          revision: 15,
        },
        changeSummary: "Partitioned study alcove on matched viewpoints",
      },
      presentationTheme: {
        preset: "editorial_light",
        titlePlacement: "bottom_left",
        captionPlacement: "bottom_left",
        safeMarginRatio: 0.07,
        reducedMotion: "auto",
      },
      atmosphere: { lightingPreset: "afternoon" },
    });

    const saved = rendering.flythroughs(ctx);
    ctx.report("Presentation reveal & alternatives", {
      drawingToBuilding: {
        id: drawingToBuilding.id,
        name: drawingToBuilding.name,
        cutMode: drawingToBuilding.cutMode,
        durationSec: drawingToBuilding.durationSec,
        stages: drawingToBuilding.shots.map((s) => ({
          label: s.label,
          visualStyle: s.visualStyle,
          finishReveal: s.finishReveal,
          hasCut: Boolean(s.cropBox3d),
        })),
      },
      designAlternatives: {
        id: designAlternatives.id,
        name: designAlternatives.name,
        durationSec: designAlternatives.durationSec,
        comparisonSummary: designAlternatives.comparisonSummary,
        badges: designAlternatives.shots.map((s) => s.stateBadge),
      },
      totalSavedFlythroughs: saved.length,
    });
  },
});
