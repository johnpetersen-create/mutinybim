/**
 * Presentation templates: reusable, editable storyboards generated from the
 * native model with restrained typography, colour and safe-margin themes.
 *
 * On an existing model (such as Showcase), generates two saved presentation
 * storyboards without modifying a single native building element:
 *   1. "arrival": exterior establishing shot -> calm eye-level approach ->
 *      interior arrival, styled with the `editorial_dark` presentation theme.
 *   2. "plan_to_room": overhead plan perspective -> descending focus ->
 *      eye-level interior view of a real space, styled with `blueprint_minimal`.
 *
 * On an empty starter model with no walls or rooms yet, builds a small
 * synthetic residence first so the example also runs standalone.
 *
 * Existing saved storyboards without `presentationTheme` (such as Showcase's
 * campus flythrough) remain untouched and preserve classic paper-and-ink
 * styling.
 *
 * Run it: `npm run example -- presentation-template`, or paste it to an
 * assistant connected to the MutinyBIM MCP server.
 */
import { building, defineScript, rendering, units } from "@permitzip/bim-script";

const m = units.m;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Saved themed Arrival and Plan-to-Room presentation storyboards without modifying existing native building elements." });
    ctx.label("Presentation templates: Arrival (editorial_dark) and Plan-to-Room (blueprint_minimal)");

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
        name: "Living Room",
        outline: [
          { x: m(0.25), y: m(0.25) },
          { x: m(11.75), y: m(0.25) },
          { x: m(11.75), y: m(7.75) },
          { x: m(0.25), y: m(7.75) },
        ],
      });
    }

    const arrival = rendering.presentationTemplate(ctx, {
      id: "view-3d-template-arrival",
      template: "arrival",
      name: "Presentation — Arrival (Editorial Dark)",
      title: hasExistingBuilding ? "Showcase Campus" : "Courtyard House",
      subtitle: "Exterior approach and ground-floor arrival",
      closingTitle: hasExistingBuilding ? "Showcase Campus" : "Courtyard House",
      closingSubtitle: "Native model presentation · Arrival template",
      presentationTheme: {
        preset: "editorial_dark",
        titlePlacement: "bottom_left",
        captionPlacement: "bottom_left",
        safeMarginRatio: 0.07,
        reducedMotion: "auto",
      },
      atmosphere: { lightingPreset: "afternoon" },
    });

    const planToRoom = rendering.presentationTemplate(ctx, {
      id: "view-3d-template-plan-to-room",
      template: "plan_to_room",
      name: "Presentation — Plan to Room (Blueprint Minimal)",
      title: "Plan to Interior",
      presentationTheme: {
        preset: "blueprint_minimal",
        titlePlacement: "center",
        captionPlacement: "bottom_center",
        safeMarginRatio: 0.06,
        reducedMotion: "auto",
      },
      atmosphere: { lightingPreset: "noon" },
    });

    const saved = rendering.flythroughs(ctx);
    ctx.report("Presentation templates", {
      arrival: {
        id: arrival.id,
        name: arrival.name,
        durationSec: arrival.durationSec,
        theme: arrival.presentationTheme?.preset,
        targetRoom: arrival.targetRoom?.name ?? null,
        shots: arrival.shots.map((s) => s.label),
      },
      planToRoom: {
        id: planToRoom.id,
        name: planToRoom.name,
        durationSec: planToRoom.durationSec,
        theme: planToRoom.presentationTheme?.preset,
        targetRoom: planToRoom.targetRoom?.name ?? null,
        shots: planToRoom.shots.map((s) => s.label),
      },
      totalSavedFlythroughs: saved.length,
      preservedClassicCount: saved.filter((f) => !f.presentationTheme).length,
    });
  },
});
