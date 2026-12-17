/** @jest-environment node */
import { serviceById, withUpgradePolicy } from "@permitzip/bim-kernel";
import { Building, loadType } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { electricalConnectorIds, electricalConnectorOf } from "../src/connections/systems";
import { electricalLoadOf } from "../src/connections/loads";

test("the power circuit cannot serve a battery or signal lead, even with matching voltage", () => {
  expect(serviceById("electrical.battery_dc")).toMatchObject({ asSystem: true, asLoad: false, connector: "electrical" });
  const b = new Building();
  b.place("panel", "panel480", { panel_name: "P" });
  const partType = loadType("UPS", "electrical_equipment", 3);
  for (const systemKind of ["electrical.battery_dc", "electrical.controls", "data"]) {
    partType.connectors.push({ id: systemKind.split(".").at(-1)!, label: systemKind, systemKind, domain: "electrical", shape: "none", position: [0, 0, 600], direction: [0, 0, 1], voltage: 480 });
  }
  withUpgradePolicy(() => true, () => {
    b.ok({ type: "place_part", partId: "ups", typeId: "test-ups", partType, levelId: "lvl-1", position: { x: 0, y: 0 }, values: { voltage: 480, load_va: 5400 } });
    const part = b.el("ups");
    if (part.kind !== "part") throw new Error("Missing UPS");
    expect(electricalConnectorIds(b.head.elements, part)).toEqual(["power"]);
    const circuit = { type: "create_service_link", linkId: "branch", sourceId: "panel" } as const;
    for (const connector of ["battery_dc", "controls", "data"]) {
      expect(electricalConnectorOf(b.head.elements, part, connector)).toBeNull();
      const member = { elementId: part.id, connector };
      expect(electricalLoadOf(b.head.elements, {}, member, "UPS").va).toBe(0);
      expect(b.refused({ ...circuit, members: [member] })).toMatch(/connector|electrical/i);
    }
    b.ok({ ...circuit, members: [{ elementId: part.id }] });
    expect(b.el(part.id)).toMatchObject({ served: { power: "branch" } });
  });
});
