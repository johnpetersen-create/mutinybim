// SPDX-License-Identifier: Apache-2.0
/**
 * A fan coil unit whose drain can't fall to a receptor, lifted by a generic condensate pump.
 *
 * The unit drains by gravity into the pump. The pump's discharge rises to an
 * overhead condensate drain that falls away again. Only the discharge may
 * rise: the drain into the pump keeps its slope.
 *
 * The pump is generic. Its size and connections are placeholders, and it
 * states no rating. The lift below is measured from the pipe drawn. The flow
 * is an example: use your unit's own figure, then pick a pump rated for both.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- condensate-pump-lift`.
 */
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(600 + x), y: ft(690 + y) });
const UNIT = "example.low-fan-coil";
const FLOW_GPM = 0.05;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Lift a fan coil unit's condensate to an overhead drain with a generic pump." },
  reads: { levels: true, kinds: ["part", "part_type", "mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const body = parts.part("Sample fan coil unit", { category: "mechanical_equipment", type: "Floor standing" });
    body.box({ length: inch(36), width: inch(12), height: inch(24) });
    body.connector("front", { id: "condensate", label: "Condensate drain", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.75), flowDirection: "out" });
    ctx.edit({ type: "save_part_types", label: "Sample fan coil unit", types: [{ typeId: UNIT, definition: body.build() }] });

    const system = { id: "lift-example-cd", kind: "condensate", name: "Condensate (lift example)" } as const;
    const slope = { rise: inch(0.25), per: ft(1) };
    const small = routes.pipe(inch(0.75), "pvc");

    // The overhead drain, falling east, and the unit low on the floor.
    const main = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1.25), "pvc"), system, height: ft(9), slope, points: [at(2, 6), at(20, 6)] });
    const unit = equipment.place(ctx, { level, type: UNIT, at: at(0, 0), height: ft(1), mark: "FCU-L1" });

    const pump = equipment.place(ctx, {
      level, type: "builtin:plumbing-condensate-pump@1", at: at(6, 0), height: inch(12), mark: "CP-L1",
      values: { serves: "FCU-L1", pump_flow_needed_gpm: FLOW_GPM, pump_duty_source: "Example only" },
    });
    // Into the pump by gravity, then up and over to the drain. The discharge port is pumped, so the pipe may rise.
    routes.along(ctx, { level, domain: "pipe", size: small, system, slope, from: unit.connector("condensate"), to: pump.connector("in"), points: [] });
    const lift = routes.connectInto(ctx, { from: [{ elementId: pump.id, port: "out" }], into: main.segment(1) });
    ctx.report("condensate-pump", { pump: pump.id, lift });
    ctx.label("FCU-L1 drains to pump CP-L1, which lifts to the overhead drain");
  },
});
