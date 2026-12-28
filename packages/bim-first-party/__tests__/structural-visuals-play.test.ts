/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, executeCommand, partVisual, PART_VISUAL_PARAM, playCopy, resolveGeometry, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";
import { showcaseStructuralVisuals } from "../src/seed/showcase-structural-visuals";

installFirstPartyAddOns();

function placed(): ModelState {
  let model = twoLevels("guest-visuals").head;
  for (const command of showcaseStructuralVisuals()) {
    if (command.type !== "save_part_types" && command.type !== "place_part") continue;
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = { ...result.model, revision: (model.revision + 1) as Revision };
  }
  return model;
}

test("a guest sees each plain S-660 body at its placed size without a mesh or private type values", () => {
  const model = placed();
  const guest = playCopy(model).model;
  const parts = elementsOfKind(model.elements, "part");
  expect(parts.length).toBeGreaterThan(150);
  for (const part of parts) {
    const type = model.elements[part.typeId], copy = guest.elements[part.id], own = guest.elements[part.typeId];
    if (type?.kind !== "part_type" || copy?.kind !== "part" || own?.kind !== "part_type") throw new Error(part.id);
    expect(own.definition.typeValues).not.toHaveProperty("truss_data");
    expect(own.definition.typeValues).not.toHaveProperty(PART_VISUAL_PARAM.name);
    expect(partVisual(own.definition, copy)).toBeUndefined();
    expect(resolveGeometry(own.definition, copy.values)).toEqual(resolveGeometry(type.definition, part.values));
  }

  const types = elementsOfKind(model.elements, "part_type");
  const truss = types.find((el) => typeof el.definition.typeValues.truss_data === "string");
  if (!truss) throw new Error("No placed truss");
  const shopRecord = truss.definition.typeValues.truss_data;
  if (typeof shopRecord !== "string") throw new Error("No shop record");
  const record = JSON.stringify({ ...JSON.parse(shopRecord), supplier: { name: "private supplier" } });
  const revised = { ...truss, definition: { ...truss.definition, typeValues: { ...truss.definition.typeValues, truss_data: record } } };
  const shared = playCopy({ ...model, elements: { ...model.elements, [truss.id]: revised } }).model.elements[truss.id];
  expect(shared?.kind).toBe("part_type");
  expect(JSON.stringify(shared)).not.toMatch(/detailed_model|gltf/);
  expect(JSON.stringify(shared)).not.toContain("private supplier");

  const type = types[0]!;
  const def = type.definition;
  const privateType = { ...type, definition: { ...def, typeValues: { ...def.typeValues, [PART_VISUAL_PARAM.name]: "private note" } } };
  const updated = { ...model, elements: { ...model.elements, [type.id]: privateType } };
  const redacted = playCopy(updated).model.elements[type.id];
  expect(redacted?.kind).toBe("part_type");
  expect(JSON.stringify(redacted)).not.toContain("private note");
}, 90_000);
