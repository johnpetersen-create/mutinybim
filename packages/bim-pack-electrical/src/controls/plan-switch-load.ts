import { connectorRoleOf, type BimElement, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { electricalConnectorIds } from "../connections/systems";
import { readControlEmergencyMode } from "./values";

/** For a visible part with a switch letter, after controllers have been taken
 * out. A switched fan keeps its solid branch feed like any other equipment.
 * A duct port, signal or power output alone cannot receive a switched feed. */
export function isPlanSwitchLoad(elements: Readonly<Record<string, BimElement>>, part: PartInstance, type: PartTypeElement): boolean {
  const { category } = type.definition;
  if (category === "lighting_fixture" || category === "electrical_device") return true;
  return category === "mechanical_equipment" && readControlEmergencyMode(part, type) !== "unswitched" &&
    electricalConnectorIds(elements, part).some(id => connectorRoleOf(elements, part, id) === "load");
}
