// SPDX-License-Identifier: Apache-2.0
/**
 * Check where equipment's connectors land at the size it is placed, then pipe it.
 *
 * A type can be right at its catalogue size and wrong once it is resized. Here
 * the pit's depth is set where it is placed. An inlet written as a fixed height
 * ends up under a shallow pit; one written as a formula of the depth follows it.
 *
 * `checks.clashReport` with `types: ["connectors"]` reports the first as
 * `connector-misplaced`, with the part, the connector and the distance. Routing
 * to it is refused, and nothing changes. The same check finds one on the right
 * face that points along it or into the body, and says which direction to give.
 * A connector on a face, recessed, or on a stub the part draws is fine.
 *
 * Run it: `npm run example -- equipment-connector-check`.
 */
import { building, checks, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const { ft, inches } = { ft: units.ft, inches: units.in };
// Clear of the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(2160 + x), y: ft(1500 + y) });
const FT = 304.8;

/** A synthetic 3 ft square pit. `inlet` is its inlet's height above its top, in mm. */
const pit = (typeName: string, inlet: number | { formula: string }, direction = [-1, 0, 0]) => ({
  familyName: "Synthetic pit", typeName, category: "mechanical_equipment", typeParams: [], typeValues: {},
  instanceParams: [{ name: "depth", label: "Depth", kind: "length", default: 4 * FT }],
  connectors: [{ id: "in", label: "Inlet", domain: "pipe", systemKind: "sanitary", position: [-1.5 * FT, 0, inlet], direction, shape: "round", diameter: 101.6, flowDirection: "in" }],
  geometry: [{ kind: "box", center: [0, 0, { formula: "0 - depth / 2" }], size: [3 * FT, 3 * FT, { param: "depth" }] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 3 * FT] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "example" },
});

export default defineScript({
  kind: "route",
  notes: { publicNote: "Place four pits, check their inlets at the depth placed, and pipe the ones that are right." },
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting"] },
  parameters: { depth: { type: "quantity", kind: "length", unit: "ft", default: units.ft(2), min: units.ft(1), max: units.ft(8), label: "Pit depth" } },
  run(ctx, { depth: deep }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    ctx.edit({
      type: "save_part_types",
      label: "Synthetic pits",
      types: [
        { typeId: "example.pit-fixed", definition: pit("Inlet at a fixed height", -3 * FT) },
        { typeId: "example.pit-follows", definition: pit("Inlet follows the depth", { formula: "0 - depth / 2" }) },
        // On its face, but pointing along the wall.
        { typeId: "example.pit-sideways", definition: pit("Inlet along the wall", { formula: "0 - depth / 2" }, [0, 1, 0]) },
      ],
    } as never);
    const depth = units.in_(deep, "mm");
    const place = (n: number, type: string, x: number, rotationDeg = 0) =>
      equipment.place(ctx, { id: `connector-check-${n}`, type, level, at: at(x, 0), rotationDeg, mark: `SP-${n}`, values: { depth } });
    const pits = [place(1, "example.pit-follows", 0), place(2, "example.pit-follows", 12, 90), place(3, "example.pit-fixed", 24), place(4, "example.pit-sideways", 36)];

    const found = checks.clashReport(ctx, { scope: "touched", types: ["connectors"], onlyRules: ["connector-misplaced"], detail: "full" });
    const wrong = new Set((found.findings ?? []).flatMap((f) => f.elementIds));
    ctx.report("connectors to correct", (found.findings ?? []).map((f) => f.message));

    const pipe = { level, domain: "pipe", system: { id: "connector-check-san", kind: "sanitary", name: "Drain (pit demo)" }, size: routes.pipe(inches(4), "pvc") } as const;
    const middle = units.mm(-depth / 2);
    const ends = [[at(-1.5, 0), at(-6, 0)], [at(12, -1.5), at(12, -6)], [at(22.5, 0), at(18, 0)]] as const;
    pits.forEach((placed, i) => {
      const points = ends[i];
      if (!points || wrong.has(placed.id)) return;
      routes.along(ctx, { ...pipe, id: `connector-check-run${i + 1}`, height: i === 2 ? ft(-3) : middle, from: placed.connector("in"), points });
    });
    ctx.report("piped", pits.filter((p) => !wrong.has(p.id)).map((p) => p.id));
  },
});
