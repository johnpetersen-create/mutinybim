// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- roof-drain-and-scupper
 * A roof drain type drawn without a storm outlet gets one, then a leader. Overflow leaves through the parapet by a
 * scupper into an outside leader, and by a nozzle at the end of an indoor one. The opening size, the overflow's
 * height above the drain and the flashing aren't checked.
 */
import { building, defineScript, equipment, parts, plumbing, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;
const DRAIN = "example.roof-drain";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Give a roof drain its storm outlet and send overflow through the parapet." });
    const level = building.level(ctx, { name: "Roof drainage study", elevation: ft(440), buildingStory: false });
    const storm = { id: "study-storm", kind: "storm", name: "Storm (study)" } as const;
    const overflow = { id: "study-overflow", kind: "storm", name: "Overflow storm (study)" } as const;
    const leader = { level, domain: "pipe", size: routes.pipe(inch(4), "cast_iron") } as const;

    const body = parts.part("Sample roof drain", { category: "plumbing_fixture", type: "4 in., no outlet drawn" });
    body.box({ length: inch(12), width: inch(12), height: inch(4) });
    ctx.edit({ type: "save_part_types", label: "Sample roof drain", types: [{ typeId: DRAIN, definition: body.build() }] });
    const drain = equipment.place(ctx, { level, type: DRAIN, at: { x: ft(10), y: ft(12) }, rotationDeg: 30, mark: "RD-S1" });
    const ports = parts.addConnectors(ctx, DRAIN, [
      { id: "out", label: "Storm outlet", domain: "pipe", systemKind: "storm", shape: "round", diameter: inch(4), at: [mm(0), mm(0), mm(0)], facing: "bottom", flowDirection: "out" },
    ]);
    routes.along(ctx, { ...leader, system: storm, from: drain.connector("out"), height: ft(-3), points: [{ x: ft(10), y: ft(12) }, { x: ft(30), y: ft(12) }] });

    const parapet = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(40), y: ft(0) }, thickness: inch(10), height: inch(42) });
    const outside = { x: ft(10), y: ft(-10) };
    const scupper = plumbing.placeRoofScupper(ctx, { level, wall: parapet, along: ft(10), outside, height: inch(6), mark: "OS-S1" });
    const head = -(5 + 4) / 12;
    routes.along(ctx, { ...leader, system: overflow, from: scupper.leader, height: ft(-8), points: [{ x: ft(10), y: ft(head) }, { x: ft(16), y: ft(head) }] });
    const nozzle = plumbing.placeRoofScupper(ctx, { level, wall: parapet, along: ft(28), outside, kind: "nozzle", height: inch(20), mark: "DN-S1" });
    routes.along(ctx, { ...leader, system: overflow, to: nozzle.leader, points: [{ x: ft(28), y: ft(8) }, { x: ft(28), y: ft(5 / 12) }] });

    ctx.report("Roof drainage", { drainPorts: ports.connectors, scupper: scupper.id, nozzle: nozzle.id });
    ctx.label("Roof drain outlet and overflow through the parapet");
  },
});
