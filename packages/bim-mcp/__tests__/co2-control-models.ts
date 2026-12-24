// SPDX-License-Identifier: Apache-2.0
import { asElementId, elementsOfKind, type BimElement, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY } from "@permitzip/bim-pack-mechanical";

/** The `co2-outdoor-air-control` example with changes its two test files share. */

const partAt = (model: ModelState, mark: string): PartInstance => {
  const found = elementsOfKind(model.elements, "part").find((p) => p.mark === mark);
  if (!found) throw new Error(`the example has no ${mark}`);
  return found;
};

/** Every room with its own Ez for cooling and for heating supply. */
export function withBothEz(model: ModelState, cooling: number, heating: number): ModelState {
  const values = { [EZ_COOLING_KEY]: cooling, [EZ_COOLING_REASON_KEY]: "Supply of cool air (test)", [EZ_HEATING_KEY]: heating, [EZ_HEATING_REASON_KEY]: "Supply of warm air (test)" };
  return { ...model, elements: Object.fromEntries(Object.entries(model.elements).map(([id, e]) => [id, e.kind === "space" ? { ...e, values: { ...e.values, ...values } } : e])) };
}

/** A second unit, RTU-G2, with one diffuser in the gym. `cfm` null: the diffuser states no airflow. `onFirstUnitsDuct`: it blows into RTU-G1's main too. */
export function withSecondUnit(model: ModelState, cfm: number | null, opts: { readonly onFirstUnitsDuct?: boolean } = {}): ModelState {
  const [unit, diffuser] = [partAt(model, "RTU-G1"), partAt(model, "SG-1")];
  const { links: _unitDucts, ...looseUnit } = unit;
  const { links: _neck, ...looseDiffuser } = diffuser;
  const [unitId, diffuserId, linkId] = ["test-rtu-g2", "test-sg-20", "test-rtu-g2-supply"].map((id) => asElementId(id)) as [PartInstance["id"], PartInstance["id"], PartInstance["id"]];
  const added: Record<string, BimElement> = {
    [unitId]: { ...(opts.onFirstUnitsDuct ? unit : looseUnit), id: unitId, mark: "RTU-G2", position: { ...unit.position, x: unit.position.x + 6000 } },
    [diffuserId]: { ...looseDiffuser, id: diffuserId, mark: "SG-20", position: { ...diffuser.position, y: diffuser.position.y + 3000 }, values: { ...diffuser.values, airflow: cfm ?? 0 } },
    [linkId]: { id: linkId, kind: "service_link", version: 1, authoredRev: {}, ...(unit.partition ? { partition: unit.partition } : {}), trade: "mechanical", role: "branch", source: { elementId: unitId, port: "sa", positions: [] }, members: [{ elementId: diffuserId, connector: "neck" }], description: "" },
  };
  return { ...model, elements: { ...model.elements, ...added } };
}
