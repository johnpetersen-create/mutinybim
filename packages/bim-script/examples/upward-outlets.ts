// SPDX-License-Identifier: Apache-2.0
/**
 * Equipment whose outlet faces up, to its own riser or a header.
 *
 * `routes.connectInto` goes straight up out of the outlet, turns, and goes over
 * to the run. When that run is a riser starting above the outlet, it joins the
 * riser's open foot. `into: "nearest"` never tees one outlet into the riser
 * that comes straight off another; name that riser to join it on purpose.
 *
 * To draw the way yourself, give the first point the outlet's own place and the
 * height to turn at (pump 3).
 *
 * Run it: `npm run example -- upward-outlets`.
 */
import { building, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
// Clear of the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(2160 + x), y: ft(1400 + y) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Take three outlets that face up to a riser each, or to a header." },
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    ctx.edit({
      type: "save_part_types",
      label: "Synthetic equipment",
      types: [{
        typeId: "example.upward-outlet",
        definition: {
          familyName: "Synthetic pump", typeName: "2 in. outlet up", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
          connectors: [{ id: "out", label: "Outlet", domain: "pipe", systemKind: "chilled_water_supply", position: [0, 0, 600], direction: [0, 0, 1], shape: "round", diameter: 50.8, flowDirection: "out" }],
          geometry: [{ kind: "box", center: [0, 0, 300], size: [400, 400, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
          tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "example" },
        },
      }],
    } as never);
    const pump = (n: number, x: number) => equipment.place(ctx, { id: `upward-p${n}`, type: "example.upward-outlet", level, at: at(x, 0), mark: `P-${n}` });
    const [one, two, three] = [pump(1, 0), pump(2, 4), pump(3, 12)];
    const pipe = { level, domain: "pipe", system: { id: "upward-chw", kind: "chilled_water_supply", name: "Chilled water (outlet demo)" }, size: routes.pipe(units.in(2), "steel") } as const;

    // Pump 1 straight up; pump 2 to the open foot of its own riser, though pump 1's is as near.
    routes.along(ctx, { ...pipe, id: "upward-riser1", height: ft(10), from: one.connector("out"), points: [at(0, 0)] });
    const riser2 = routes.along(ctx, { ...pipe, id: "upward-riser2", height: ft(6), points: [{ ...at(8, 0), height: ft(6) }, { ...at(8, 0), height: ft(10) }] });
    routes.connectInto(ctx, { id: "upward-join2", from: [{ elementId: two.id, port: "out" }], into: "nearest" });

    // Pump 3 by drawn points: up to 5 ft, then over.
    routes.along(ctx, { ...pipe, id: "upward-run3", height: mm(600), from: three.connector("out"), points: [{ ...at(12, 0), height: ft(5) }, at(16, 0)] });

    const foot = ctx.model.get(riser2.segment(1));
    ctx.report("pump 2's pipe meets its own riser at", foot?.kind === "run_segment" ? (foot.links.start?.elementId ?? "nothing") : "nothing");
    ctx.report("elbows", ctx.model.ofKind("run_fitting").filter((f) => f.id.startsWith("upward-")).map((f) => `${f.id}: ${f.label}`));
  },
});
