// SPDX-License-Identifier: Apache-2.0
/**
 * A precast parking ramp bay: four 12 ft double tees, 59.5 ft long, sloping
 * 5% from Level 1, two spandrel beams that follow them, and a 3 in topping
 * that slopes with them. Reads the topping's height back mid-ramp and the
 * members' sloped lengths, then shows a floor too steep to be one refused
 * in words.
 *
 * Run locally with `npm run example -- parking-ramp`.
 */
import { building, cost, defineScript, units } from "@permitzip/bim-script";

const { ft, inch } = { ft: units.ft, inch: units.in };
const RAMP_FT = 59.5;
const PITCH = 0.05;
const RISE_FT = RAMP_FT * PITCH;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["slab", "beam"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const p = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

    // The double tees run up the ramp (east): each top starts on Level 1 and ends 2.975 ft higher.
    for (let i = 0; i < 4; i++) {
      const y = 6 + 12 * i;
      building.beam(ctx, {
        id: `pr-dt-${i + 1}`, level, from: p(0, y), to: p(RAMP_FT, y), width: ft(12), depth: inch(30),
        startOffset: ft(0), endOffset: ft(RISE_FT), mark: `DT-R${i + 1}`,
      });
    }
    // Spandrels along both edges follow the same slope, 3 ft above the tees' tops.
    for (const [side, y] of [["S", -0.33], ["N", 48.33]] as const) {
      building.beam(ctx, {
        id: `pr-spandrel-${side}`, level, from: p(0, y), to: p(RAMP_FT, y), width: inch(8), depth: ft(5),
        startOffset: ft(3), endOffset: ft(3 + RISE_FT), mark: `SP-${side}`,
      });
    }
    // The topping: 3 in over the tees along its low (west) edge, rising 5% toward east (0°).
    building.floor(ctx, {
      id: "pr-topping", level, thickness: inch(3), baseOffset: inch(3),
      points: [p(0, 0), p(RAMP_FT, 0), p(RAMP_FT, 48), p(0, 48)],
      slope: { directionDeg: 0, pitch: PITCH }, mark: "RAMP TOPPING",
    });

    // Mid-ramp (30 ft up), the topping's top is 3 in + 1.5 ft above Level 1: 533 mm.
    const mid = building.surfacesAt(ctx, { at: p(30, 6), level, elevation: ft(6) });
    ctx.report("Topping top, 30 ft up the ramp", {
      slab: mid.floor?.source.kind === "slab" ? mid.floor.source.id : null,
      topMm: mid.floor ? Math.round(mid.floor.elevationMm) : null,
      expectedMm: Math.round(units.in_(inch(3), "mm") + units.in_(ft(30 * PITCH), "mm")),
    });

    // A sloped beam is measured along its slope: 59.574 ft, not its 59.5 ft plan length.
    const lines = cost.takeoff(ctx).filter((l) => l.measure.key === "qto.length" || l.measure.key === "qto.area_surface");
    ctx.report("Sloped quantities", lines.map((l) => ({ group: l.group, measure: l.measure.key, value: Math.round(l.value * 1000) / 1000, unit: l.measure.unit, elements: l.elementCount })));

    // A floor steeper than 45° isn't a floor: the kit says so instead of drawing it.
    try {
      building.floor(ctx, { level, thickness: inch(3), points: [p(70, 0), p(80, 0), p(80, 10), p(70, 10)], slope: { directionDeg: 0, pitch: 5 } });
    } catch (err) {
      ctx.report("Refused", { reason: err instanceof Error ? err.message : String(err) });
    }
    ctx.label("Draw a sloped precast parking ramp");
  },
});
