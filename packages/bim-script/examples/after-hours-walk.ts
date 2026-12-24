// SPDX-License-Identifier: Apache-2.0
/**
 * Set the look of a place: the time of day, how dark and foggy it is, the
 * color and strength of its lamps, how bright the picture is, and the light a
 * person carries.
 *
 * One room with four lamps, and two walks through it. The first is an
 * afternoon. The second is after hours: nearly no daylight, fog, warm dim
 * lamps that dip now and then, and a flashlight, on when the walk starts. The
 * look is saved on the view, so the drawings and every other view stay as they
 * are.
 *
 * Lamps never flash more than three times a second, and hold steady for
 * people who ask their computer for less motion.
 *
 * Run it: `npm run example -- after-hours-walk`. Press W in 3D to walk, and 1
 * to switch the flashlight.
 */
import { building, defineScript, equipment, rendering, units } from "@permitzip/bim-script";

const { m, mm } = units;
// Keep this hall clear of the Showcase reception and its two walks on G-450.
const at = (x: number, y: number) => ({ x: m(260 + x), y: m(200 + y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Added one room with a daytime walk and an after-hours walk." },
  reads: { levels: true },
  parameters: {
    darkness: { type: "number", default: 0.9, min: 0, max: 1, label: "Darkness, 0 to 1" },
    visibility: { type: "number", default: 9, min: 0.5, max: 1000, label: "How far you can see, m" },
    lampColor: { type: "number", default: 2700, min: 1800, max: 6500, label: "Lamp color, K (low is warm)" },
    lampLevel: { type: "number", default: 0.5, min: 0, max: 2, label: "Lamp level, 1 is as built" },
    flicker: { type: "number", default: 0.5, min: 0, max: 1, label: "Lamp flicker, 0 to 1" },
    exposure: { type: "number", default: 0, min: -4, max: 4, label: "Brighter or darker picture" },
  },
  run(ctx, { darkness, visibility, lampColor, lampLevel, flicker, exposure }) {
    const level = building.level(ctx, { name: "After hours", elevation: m(0) });
    const outline = [at(0, 0), at(10, 0), at(10, 7), at(0, 7)];
    building.floor(ctx, { level, points: outline, thickness: mm(150) });
    outline.forEach((from, i) => building.wall(ctx, { level, from, to: outline[(i + 1) % outline.length]!, thickness: mm(150), height: m(3) }));
    const roomId = building.room(ctx, { level, number: "101", name: "Hall", outline });

    for (const [x, y] of [[2.5, 2], [7.5, 2], [2.5, 5], [7.5, 5]] as const) {
      equipment.place(ctx, { level, type: "builtin:troffer-2x4-led@1", at: at(x, y), height: m(2.7), mark: "Light" });
    }

    const day = rendering.walkthroughPreset(ctx, { roomId, name: "Hall walk, daytime" });
    rendering.setViewAtmosphere(ctx, day, { lightingPreset: "afternoon", useSolarTime: true, localTimeHours: 15.5, dayOfYear: 172 });
    const night = rendering.walkthroughPreset(ctx, { roomId, name: "Hall walk, after hours" });
    rendering.setViewAtmosphere(ctx, night, {
      lightingPreset: "night",
      darkness,
      fog: { visibilityMm: visibility * 1000, color: "#5b6470" },
      emitterColorTempK: lampColor,
      emitterDimmer: lampLevel,
      flicker,
      exposureOffset: exposure,
      flashlight: { on: true, beamDeg: 38, reachMm: 16_000 },
    });
    const view = ctx.model.get(night);
    ctx.report("Walks", { day, night, look: view.kind === "view" ? view.props?.atmosphere : null });
    ctx.label("Add a daytime walk and an after-hours walk of one room");
  },
});
