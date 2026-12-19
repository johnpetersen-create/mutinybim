// SPDX-License-Identifier: Apache-2.0
/**
 * HVAC zones in the energy model: one apartment, two HVAC options in rooms
 * side by side, checked in the epJSON the energy export compiles.
 *
 * - Living (101) is served by AHU-1, a ducted split air handler. It hangs in
 *   a closet on the bedroom side of the partition; its supply duct runs over
 *   the partition to two ceiling diffusers in the living room.
 * - Bedroom (102) has VPAK-1, a vertical packaged unit in a closet in the
 *   room it conditions.
 *
 * `thermal.compileEpJson(ctx, { hvacMode: "auto" })` puts each unit in the
 * zone it serves: AHU-1 in 101 by its diffusers, not 102 where it hangs;
 * VPAK-1 in 102, the room it sits in, because nothing else links it. Its
 * `summary.hvacTopology.equipment` lists every unit with its zones and how
 * they were found; a unit it can't map is listed with why (`unmapped`), and
 * named in `warnings`, never left out.
 *
 * The roof takes a type of its own: `create_element_type` with
 * `forKinds: ["architecture.roof"]`, then `building.roof(..., { typeId })`.
 *
 * Sizes, airflows and the roof's R-value are placeholders for a layout.
 *
 * Run it: `npm run example -- hvac-zone-map`.
 */
import { building, defineScript, equipment, mechanical, parts, routes, thermal, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// An isolated area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(1800 + x), y: ft(1400 + y) });
const outline = [at(0, 0), at(32, 0), at(32, 20), at(0, 20)];

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Compile one apartment's two HVAC options to epJSON and check each unit lands in the zone it serves." },
  reads: { levels: true, kinds: ["wall", "space", "zone", "part", "part_type", "mep_system", "run_segment", "run_fitting", "service_link", "element_type", "architecture.roof"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Apartment level", elevation: ft(0) });

    // 1. The apartment: 32 ft x 20 ft, a partition at 16 ft that stops at the 8 ft ceiling, a typed roof over both rooms.
    building.walls(ctx, { level, points: outline, closed: true, thickness: inch(6), height: ft(10) });
    building.wall(ctx, { level, from: at(16, 0), to: at(16, 20), thickness: inch(4.5), height: ft(8) });
    const living = building.spaceInWalls(ctx, { level, inside: at(8, 10), number: "101", name: "Living" });
    const bedroom = building.spaceInWalls(ctx, { level, inside: at(24, 10), number: "102", name: "Bedroom" });
    ctx.edit({
      type: "create_element_type",
      typeId: "example.roof.white-membrane",
      name: "Roof, white membrane on polyiso (R-30)",
      forKinds: ["architecture.roof"],
      values: { "architecture.thermal_transmittance": 0.19, "architecture.r_value": 5.28 },
      size: { thicknessMm: 254 },
    });
    building.roof(ctx, { level, points: outline, form: "flat", typeId: "example.roof.white-membrane", baseOffset: ft(10) });

    // 2. The two units: a ducted split air handler and a vertical packaged unit.
    const ahu = parts.part("Air handler, ducted split", { type: "2 ton", category: "mechanical_equipment" });
    ahu.box({ length: inch(24), width: inch(22), height: inch(48) });
    ahu.connector("top", { id: "sa", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "round", diameter: inch(10), flowDirection: "out" });
    const vpak = parts.part("Vertical packaged unit", { type: "VPAK 1.5 ton", category: "mechanical_equipment" });
    vpak.box({ length: inch(24), width: inch(24), height: inch(60) });
    ctx.edit({ type: "save_part_types", label: "Ducted split and VPAK", types: [{ typeId: "example.ducted-split-2t", definition: ahu.build() }, { typeId: "example.vpak-1-5t", definition: vpak.build() }] });

    // AHU-1 hangs in a closet on the bedroom side; VPAK-1 stands in the bedroom closet.
    const ahu1 = equipment.place(ctx, { level, type: "example.ducted-split-2t", at: at(24, 2), mark: "AHU-1" });
    equipment.place(ctx, { level, type: "example.vpak-1-5t", at: at(28, 3), mark: "VPAK-1" });

    // 3. AHU-1's supply runs over the partition at 9'-6" to two ceiling diffusers in the living room.
    const diffusers = [5, 12].map((x, i) =>
      equipment.place(ctx, { level, type: "builtin:supply-diffuser-10@1", at: at(x, 10), height: ft(8), mark: `SD-${i + 1}`, values: { airflow: 200, room: "Living" } }),
    );
    const run = routes.along(ctx, { id: "ahu1-sa", level, domain: "duct", size: routes.round(inch(10)), system: { id: "ahu1-supply", kind: "supply_air", name: "AHU-1 supply" }, height: ft(9.5), from: ahu1.connector("sa"), points: [at(24, 12), at(1.5, 12)] });
    mechanical.connectDiffusers(ctx, { from: diffusers, into: run.segment(3) });

    // 4. Compile and check: each unit is in the zone it serves, and nothing is left out.
    const compiled = thermal.compileEpJson(ctx, { hvacMode: "auto", includeEpJson: false });
    const units_ = compiled.summary.hvacTopology?.equipment ?? [];
    const zoneOf = (space: string) => compiled.summary.zoneNames.find((z) => z.endsWith(`_${space}`));
    const byMark = new Map(units_.map((u) => [u.equipmentMark, u]));
    const ahuZones = byMark.get("AHU-1")?.zoneNames ?? [];
    const vpakZones = byMark.get("VPAK-1")?.zoneNames ?? [];
    if (ahuZones.join() !== zoneOf(living) || vpakZones.join() !== zoneOf(bedroom) || units_.some((u) => u.unmapped)) {
      throw new Error(`Units in the wrong zone: ${JSON.stringify(units_)}`);
    }
    ctx.report("HVAC units by zone", units_.map((u) => ({ unit: u.equipmentMark, kind: u.kind, zones: u.zoneNames, by: u.mappedBy, unmapped: u.unmapped })));
    ctx.label("AHU-1 in 101 Living by its diffusers; VPAK-1 in 102 Bedroom; roof typed");
  },
});
