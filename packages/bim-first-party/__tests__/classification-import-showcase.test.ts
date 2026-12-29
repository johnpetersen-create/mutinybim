/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-952 (#2145): two partitions come in through the importer with the classification codes the file ties to
 * them and their type. Each stores its own codes, then its type's for every list it doesn't code itself, and the
 * sheet lists those and every code the import left in the linked file, with the report's reason.
 */
import { resolveClassification, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { IFC_CLASSIFICATION_IMPORT_SHOWCASE_SHEET, IFC_CLASSIFICATION_IMPORT_TABLE, IFC_CLASSIFICATION_IMPORT_WALLS } from "../src/seed/showcase-ifc-classification-import";

const model: ModelState = createShowcaseDemoModel("showcase-g952");

const codes = (id: string) => {
  const el = model.elements[id];
  return el ? resolveClassification(model.elements, el).map((c) => `${c.system} ${c.code}`) : [];
};

it("lands both partitions with the codes the file gives them, a wall's own over its type's", () => {
  expect(model.elements[IFC_CLASSIFICATION_IMPORT_SHOWCASE_SHEET]?.kind).toBe("sheet");
  expect(codes(IFC_CLASSIFICATION_IMPORT_WALLS.wall1)).toEqual(["ifc:uniformat_ii C1010", "ifc:masterformat_2018 04 22 00"]);
  expect(codes(IFC_CLASSIFICATION_IMPORT_WALLS.wall2)).toEqual(["ifc:uniformat_ii C1010", "ifc:masterformat_2018 04 22 19"]);
});

it("lists the stored codes and the two the import left in the linked file, with the reasons", () => {
  const view = model.elements[IFC_CLASSIFICATION_IMPORT_TABLE] as { props?: { scheduleV2?: { source?: { rows?: Record<string, string>[] } } } } | undefined;
  const rows = view?.props?.scheduleV2?.source?.rows ?? [];
  expect(rows.filter((r) => r.outcome === "Stored")).toHaveLength(4);
  expect(rows.filter((r) => r.outcome !== "Stored")).toEqual([
    { wall: "W-CODE-1", code: "FIELD-07", list: "(no list)", outcome: "Left in the linked file", why: "The file names no code list for it" },
    { wall: "W-CODE-2", code: "04 22 00", list: "MasterFormat 2018", outcome: "Left in the linked file", why: "Its own code 04 22 19 in that list wins over its type's" },
  ]);
});
