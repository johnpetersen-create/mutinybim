// SPDX-License-Identifier: Apache-2.0
/**
 * Turn round a drain that falls the wrong way.
 *
 * A drain can have the right grade and still run backward. `routes.slope` works
 * out which way it should go from what it joins: into the pipe it branches into,
 * or away from an outlet. So giving it the same grade again turns it round, and
 * the end at the main or the outlet holds. A drain that already falls the right
 * way is left alone.
 *
 * Read `run_fitting`, `part`, `part_type` and `mep_system` as well as the pipe,
 * or it can't see those connections. When a drain joins nothing that shows its
 * direction, or its two ends disagree, say it with `toward`. Pumped and pressure
 * pipe is never turned round this way.
 *
 * The script draws its own tank and drain first, with the drain falling back to
 * the tank. In your own model keep only the last `routes.slope`.
 *
 * Run it: `npm run example -- drain-direction`.
 */
import { building, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const { ft, inches } = { ft: units.ft, inches: units.in };
// Clear of the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(4600 + x), y: ft(5400 + y) });
const FT = 304.8;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Turn a tank's drain round so it runs away from the tank at the same grade." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system"] },
  parameters: { fall: { type: "quantity", kind: "length", unit: "in", label: "Fall per foot", default: units.in(0.125), min: units.in(0.125), max: units.in(0.5) } },
  run(ctx, { fall }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    ctx.edit({
      type: "save_part_types",
      label: "Synthetic tank",
      types: [{
        typeId: "example.drain-tank",
        definition: {
          familyName: "Synthetic tank", typeName: "Drain on one side", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
          connectors: [{ id: "drain", label: "Drain", domain: "pipe", systemKind: "sanitary", position: [1.5 * FT, 0, FT], direction: [1, 0, 0], shape: "round", diameter: 101.6, flowDirection: "out" }],
          geometry: [{ kind: "box", center: [0, 0, 1.5 * FT], size: [3 * FT, 3 * FT, 3 * FT] }],
          symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 3 * FT] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "example" },
        },
      }],
    } as never);
    const tank = equipment.place(ctx, { id: "drain-direction-tank", type: "example.drain-tank", level, at: at(0, 0), mark: "T-1" });
    const slope = { rise: fall, per: ft(1) };
    const drain = routes.along(ctx, {
      id: "drain-direction-run", level, domain: "pipe", system: { id: "drain-direction-san", kind: "sanitary", name: "Drain (direction demo)" }, size: routes.pipe(inches(4), "pvc"),
      height: ft(1), slope, from: tank.connector("drain"), points: [at(1.5, 0), at(18, 0)],
    });
    const piece = drain.segment(1);
    const heights = () => {
      const s = ctx.model.get(piece);
      if (s?.kind !== "run_segment") throw new Error("The drain was not made.");
      return { atTank: Math.round(s.start.z), farEnd: Math.round(s.end.z) };
    };

    // As found: the right grade, falling back to the tank.
    routes.slope(ctx, { segments: [piece], toward: "start", keep: "downstream", slope });
    const before = heights();
    // The same grade, with no direction given: it goes the way it is connected.
    routes.slope(ctx, { segments: [piece], keep: "upstream", slope });
    ctx.report("drain heights, mm", { before, after: heights() });
  },
});
