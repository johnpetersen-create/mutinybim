// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { exportReportOf, exportTo } from "@permitzip/bim-kernel/formats";
import { entityCounts, IFC_EXPORT_TARGET, readStep } from "../src";

installFirstPartyAddOns();

const core = { version: 1, authoredRev: {} };
const level = { ...core, id: asElementId("upper"), kind: "level" as const, name: "Upper", elevationMm: 4000 };
const slab = {
  ...core, id: asElementId("deck"), kind: "slab" as const, levelId: level.id, thickness: 200,
  outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],
};
const other = { ...slab, id: asElementId("other") };

function request(deleted?: string) {
  const elements = Object.fromEntries([level, slab, other].map(el => [el.id, el.id === deleted ? { ...el, deleted: true } : el]));
  const model: ModelState = { modelId: "decks", revision: 1 as ModelState["revision"], settings: DEFAULT_SETTINGS, connections: [], elements };
  return { model, scope: { kind: "elements" as const, ids: [other.id, slab.id] }, project: { id: "test", name: "Two decks" }, timeStamp: "2026-01-02T00:00:00Z" };
}

it("writes both live slabs on their storey", () => {
  const file = exportTo("ifc", request());
  expect(entityCounts(readStep(new TextDecoder().decode(file.bytes)))).toMatchObject({ IFCSLAB: 2, IFCBUILDINGSTOREY: 1 });
});

it.each([slab.id, level.id])("refuses an exact IFC selection when %s is deleted", (id) => {
  const input = request(id);
  const reason = id === slab.id ? /deck.*Nothing was written/ : /no valid level.*Nothing was written/;
  expect(() => IFC_EXPORT_TARGET.checkSelection?.(input)).toThrow(reason);
  expect(() => exportReportOf("ifc", input)).toThrow(reason);
  expect(() => exportTo("ifc", input)).toThrow(reason);
});
