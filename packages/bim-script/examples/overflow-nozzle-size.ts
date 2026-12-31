// SPDX-License-Identifier: Apache-2.0
/**
 * Give one overflow nozzle a 5 in. connection without editing its type.
 *
 * Two nozzles of the same generic type go through a parapet. The first takes
 * the type's 4 in. connection. The second states its own connection and
 * projection, so a 5 in. leader joins it. Nothing about the type or the first
 * nozzle changes. Overflow height, flow and flashing aren't checked.
 *
 * To change a nozzle already placed, set `own_connection_size` (mm) on it with
 * `set_parameters`, scope "instance"; null goes back to the type's.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- overflow-nozzle-size`.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Two overflow nozzles of one type, 4 in. and 5 in., each with a leader its own size." });
    const level = building.level(ctx, { name: "Roof overflow study", elevation: ft(440), buildingStory: false });
    const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(10), height: inch(42) });
    const overflow = { id: "nozzle-overflow", kind: "storm", name: "Overflow storm (study)" } as const;
    const nozzle = (along: number, mark: string, size: number, own: { connection?: ReturnType<typeof inch>; projection?: ReturnType<typeof inch> }) => {
      const placed = plumbing.placeRoofScupper(ctx, { level, wall, along: ft(along), outside: { x: ft(along), y: ft(-10) }, kind: "nozzle", height: inch(20), mark, ...own });
      routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(size), "cast_iron"), system: overflow, to: placed.leader, points: [{ x: ft(along), y: ft(8) }, { x: ft(along), y: ft(5 / 12) }] });
      return placed.id;
    };
    const asType = nozzle(5, "DN-1", 4, {});
    const own = nozzle(14, "DN-2", 5, { connection: inch(5), projection: inch(8) });
    ctx.report("Nozzles", { asType, own });
    ctx.label("Overflow nozzles, 4 in. and 5 in., of one type");
  },
});
