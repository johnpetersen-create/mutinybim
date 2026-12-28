// SPDX-License-Identifier: Apache-2.0
/**
 * Find rooftop equipment that keeps no space clear for its air, then check it
 * against the screen round it.
 *
 * The clearance check measures only the zones a part type declares. This unit
 * declares one service zone, so a closed screen 2 in. off its outdoor air hood
 * passes. `equipment-air-clearance-missing` names the faces with no zone. Once
 * the type declares them, the same screen is a clearance finding.
 *
 * Zone depths here are samples: use the manufacturer's.
 *
 * Run it: `npm run example -- equipment-air-clearance`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(2600 + x), y: ft(1800 + y) });
const TYPE = "example.equipment-air-unit";
const RULES = ["equipment-air-clearance-missing", "clearance-intrusion"];

function rooftopUnit(withAirZones: boolean) {
  const unit = parts.part("Packaged rooftop unit", {
    type: "Economizer, downflow", category: "mechanical_equipment",
    // The air path says there is a DX coil. With an open hood and no refrigerant pipe, the unit rejects its own heat.
    assembly: parts.unitAirPath({ fan: "draw_through", economizer: true, connectors: { supply: "sa", return: "ra", outdoor: "oa" } }),
  });
  unit.box({ length: inch(75), width: inch(47), height: inch(42) });
  unit.box({ length: inch(12), width: inch(36), height: inch(18) }, { x: inch(43.5), base: inch(18) });
  const opening = { domain: "duct", shape: "rect", width: inch(26), height: inch(8), widthAxis: [1, 0, 0], facing: "bottom", endType: "mechanical.flanged" } as const;
  unit.connectorAt({ ...opening, id: "sa", label: "Supply", systemKind: "supply_air", flowDirection: "out", at: [inch(-18), inch(0), inch(0)] });
  unit.connectorAt({ ...opening, id: "ra", label: "Return", systemKind: "return_air", flowDirection: "in", at: [inch(15), inch(0), inch(0)] });
  // The hood opens downward past the front of the cabinet: open as designed, so nothing is ducted to it.
  unit.connectorAt({ ...opening, id: "oa", label: "Outdoor air hood", systemKind: "outside_air", flowDirection: "in", width: inch(10), height: inch(34), at: [inch(43.5), inch(0), inch(18)], openAsDesigned: true, endType: "mechanical.atmosphere" });
  unit.clearance({ id: "service", name: "Service side", purpose: "service_access", face: "right", depth: inch(36) });
  if (withAirZones) {
    unit.clearance({ id: "hood", name: "Outdoor air hood", purpose: "mechanical.airflow", face: "front", depth: inch(36) });
    unit.clearance({ id: "coil", name: "Condenser coil", purpose: "mechanical.airflow", face: "back", depth: inch(36) });
    unit.clearance({ id: "fan", name: "Condenser fan", purpose: "mechanical.airflow", face: "top", depth: inch(72) });
  }
  return unit.build();
}

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  notes: { publicNote: "Check whether a screened rooftop unit keeps space clear for its air." },
  run(ctx) {
    const level = building.level(ctx, { id: "equipment-air-roof", name: "Equipment air roof", elevation: ft(14) });
    const save = (withAirZones: boolean) => ctx.edit({ type: "save_part_types", label: "Rooftop unit", types: [{ typeId: TYPE, definition: rooftopUnit(withAirZones) }] });
    save(false);
    const unit = equipment.place(ctx, { level, type: TYPE, at: at(0, 0), mark: "AIR-1" });
    // A closed ring: its east side stands 2 in. from the hood's outer face.
    const east = 52.5 / 12;
    building.walls(ctx, { level, points: [at(-10, -8), at(east, -8), at(east, 8), at(-10, 8)], closed: true, thickness: inch(2), height: ft(6) });

    const check = () => {
      const report = checks.clashReport(ctx, { scope: "all", ids: [unit.id], onlyRules: RULES, detail: "compact" });
      return { findings: report.findings?.map((f) => `${f.rule}: ${f.message}`) ?? [], notChecked: report.not_checked ?? [] };
    };
    ctx.report("One service zone", check());
    save(true);
    ctx.report("Air zones declared", check());
    ctx.label("Check a screened rooftop unit's air");
  },
});
