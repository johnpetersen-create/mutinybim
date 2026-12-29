// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- trap-arm-review
 * Compare four sinks. One arm passes, one is too long, one has no drain and one falls too far
 * even though the vent is close enough.
 */
import { building, defineScript, equipment, parts, plumbing, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(600 + x), y: ft(660 + y) });
const TYPE = "example.trap-arm-sink";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Draw four sample sinks and measure the pipe from each trap to its vent." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const sink = parts.part("Sample sink", { category: "plumbing_fixture", type: "1½ in. trap" });
    sink.box({ length: inch(24), width: inch(18), height: inch(8) });
    sink.connector("bottom", { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: inch(1.5), flow: 2, flowDirection: "out" });
    ctx.edit({ type: "save_part_types", label: "Sample sink", types: [{ typeId: TYPE, definition: sink.build() }] });

    const sanitary = { id: "trap-arm-example-san", kind: "sanitary", name: "Sanitary (trap arms)" } as const;
    const vent = { id: "trap-arm-example-vent", kind: "vent", name: "Vent (trap arms)" } as const;
    const size = routes.pipe(inch(1.5), "pvc");
    for (const [mark, y, ventAt, slope] of [["S-A", 0, 4, 0.25], ["S-B", 6, 9, 0.25], ["S-D", 18, 5, 0.5]] as const) {
      const placed = equipment.place(ctx, { level, type: TYPE, at: at(0, y), height: ft(3), mark });
      // The tailpiece drops 18 in. to the trap; S-D then falls 2½ in. in 5 ft, more than its 1½ in. trap diameter.
      const drain = routes.along(ctx, { level, domain: "pipe", size, system: sanitary, from: placed.connector("waste"), height: ft(1.5), slope: { rise: inch(slope), per: ft(1) }, points: [at(0, y), at(12, y)] });
      routes.branch(ctx, { trunk: drain.segment(2), face: "top", level, domain: "pipe", size, system: vent, points: [at(ventAt, y), { ...at(ventAt, y), height: ft(8) }] });
    }
    equipment.place(ctx, { level, type: TYPE, at: at(0, 12), height: ft(3), mark: "S-C" });

    const feet = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "ft") * 100) / 100);
    const review = plumbing.reviewTrapArms(ctx);
    ctx.report("trap-arms", {
      limitSource: review.limitSource,
      fixtures: review.fixtures.filter((f) => f.mark.startsWith("S-")).map((f) => ({
        mark: f.mark, status: f.status, lengthFt: feet(f.length), limitFt: feet(f.limit), fallFt: feet(f.fall), measuredFrom: f.measuredFrom, pipes: f.pipeIds.length, why: f.why,
        problems: f.problems.map((p) => p.rule),
      })),
    });
    ctx.label("Trap arms measured on four sample sinks");
  },
});
