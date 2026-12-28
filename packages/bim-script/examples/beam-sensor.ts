// SPDX-License-Identifier: Apache-2.0
/** Move a sample beam and a sensor independently. See the monitoring target on Showcase S-202. */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "part", "part_type", "element_type"] },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const beam = building.beam(ctx, { level, from: at(80000, 0), to: at(81000, 0), width: mm(100), depth: mm(200) });
    const sensor = parts.part("Motion sensor", { type: "Beam mount", category: "electrical_device" });
    sensor.box({ length: mm(50), width: mm(50), height: mm(30) });
    const probe = equipment.place(ctx, {
      level, type: "sample.beam-sensor", definition: sensor.build(), at: at(80100, 0), height: mm(0),
      onBeam: { beam, station: mm(100), followXY: true },
    });
    building.moveMembers(ctx, beam, at(0, 50));
    building.moveMembers(ctx, probe.id, at(0, 10));
    ctx.report("Beam and sensor", { beam, sensor: probe.id });
    ctx.note({ publicNote: "Translate the sample beam 50 mm, then adjust the sensor alone by 10 mm." });
  },
});
