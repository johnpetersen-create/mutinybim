// SPDX-License-Identifier: Apache-2.0
/**
 * What is inside this wall here? Two partitions with the same layers, one with
 * its 2x6 framing and a pipe modeled and one without, and the answer for each.
 *
 * building.lookInside gives what a person sees holding 3 in a walk: the layers
 * with their thicknesses, what stands in the round window, and what is under
 * its middle. It says only what the model holds. An empty `members` means no
 * framing is modeled there, not that the wall has none, and the words say so.
 *
 * Run it: `npm run example -- see-inside`.
 */
import { building, defineScript, rendering, routes, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (x: number, y: number) => ({ x: ft(1100 + x), y: ft(-300 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Ask what is inside two walls at one place: layers, framing and pipes the model holds, and what it doesn't." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const layers = rendering.defineLayerSet(ctx, {
      id: "project.see_inside_partition", name: "Interior partition, 2x6 studs",
      layers: [
        { material: "architecture.gypsum_partition", thickness: inch(0.625), function: "finish" },
        { material: "architecture.batt_insulation", thickness: inch(5.5), function: "insulation", studSpace: true },
        { material: "architecture.gypsum_partition", thickness: inch(0.625), function: "finish" },
      ],
    });
    const [framed, bare] = [0, 8].map((y) => building.wall(ctx, { level, from: at(0, y), to: at(12, y), thickness: inch(6.75), height: ft(9) }));
    if (!framed || !bare) return;
    rendering.setLayerSet(ctx, [framed, bare], layers);
    structural.frameWall(ctx, { wall: framed, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing" });
    // In the bay beside the stud at 4 ft.
    const beside = at(4 - 0.5, 0);
    routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(1), system: { id: "see-inside-water", kind: "domestic_cold_water", name: "See inside cold water" },
      points: [{ ...beside, height: ft(1) }, { ...beside, height: ft(7) }],
    });

    for (const [name, wall] of [["Framed wall", framed], ["Bare wall", bare]] as const) {
      const { window, words } = building.lookInside(ctx, { wall, along: ft(4), height: ft(4.5) });
      ctx.report(name, {
        underTheMiddle: words?.name ?? null, size: words?.size ?? null,
        // Seen right through the wall, it isn't in it.
        inTheWall: Boolean(words?.within),
        layers: words?.layers.map((layer) => `${layer.name}, ${layer.size}`) ?? [],
        framingModeled: (window?.members.length ?? 0) > 0,
        inTheWindow: window?.inside.length ?? 0,
        notes: [...(words?.notes ?? [])],
      });
    }
    // Measure the same pipe from end to end. In Walk, aim at each end and press 5.
    const span = building.measureDistance({ ...beside, z: ft(1) }, { ...beside, z: ft(7) });
    ctx.report("Pipe height", span.height);
    ctx.label("Look inside a framed wall and a bare one");
  },
});
