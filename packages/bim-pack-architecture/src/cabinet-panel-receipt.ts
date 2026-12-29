// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind, formScheduleSupport, isLiveElement, lengthText, resolvedPartSolids, unitSystemOf,
  type FormScheduleDef, type FormTemplate, type ModelState,
} from "@permitzip/bim-kernel";
import { OPEN_SHELF_CABINET_TYPE_ID } from "./open-shelf-cabinet";

const template: FormTemplate = {
  name: "Cabinet panel receipt", title: "Panel receipt", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    { heading: "ID", value: "{id}", widthMm: 20 },
    { heading: "BOARD", value: "{name}", widthMm: 76 },
    { heading: "L (mm)", value: "{length}", widthMm: 32 },
    { heading: "W (mm)", value: "{width}", widthMm: 32 },
    { heading: "T (mm)", value: "{thickness}", widthMm: 32 },
    { heading: "AREA (m²)", value: "{area}", widthMm: 46 },
  ] },
};

/** A printed receipt follows the selected instance, including edits made after the sheet was saved. */
export const CABINET_PANEL_RECEIPT: FormScheduleDef = {
  kind: "architecture.cabinet_panels", label: template.name, template, boundTo: "open-shelf cabinet",
  subjects: model => elementsOfKind(model.elements, "part")
    .filter(part => isLiveElement(part) && part.typeId === OPEN_SHELF_CABINET_TYPE_ID)
    .map(part => ({ id: part.id, name: part.mark || part.id })),
  readOnlyHint: "Edit the cabinet dimensions in the inspector to update the boards and stock areas.",
  evaluate(model, def) {
    const part = def.elementId ? model.elements[def.elementId] : undefined;
    const problem = (reason: string) => formScheduleSupport.empty(def, "PANEL RECEIPT", reason);
    if (part?.kind !== "part" || !isLiveElement(part) || part.typeId !== OPEN_SHELF_CABINET_TYPE_ID) return problem("Select a placed open-shelf cabinet.");
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") return problem("The cabinet type is missing.");
    const receipt = resolvedPartSolids(type.definition, part.values);
    const missing = receipt.unassessed[0];
    if (missing) return problem(`${missing.id}: ${missing.reason ?? "Cannot measure this board."}`);
    if (!receipt.solids.length || !receipt.envelopeMm) return problem("Cannot measure all boards.");
    const rows = receipt.solids.map(board => {
      const [length, width, thickness] = board.dimensionsMm ?? [];
      const cells: Readonly<Record<string, string>> = {
        id: board.id, name: board.name, length: String(length), width: String(width), thickness: String(thickness),
        area: board.faceAreaM2?.toFixed(6) ?? "",
      };
      return { ids: [part.id], value: (key: string) => cells[key] ?? "" };
    });
    const units = unitSystemOf(model as Partial<ModelState>);
    const form = formScheduleSupport.listForm(model, def, rows, part.id);
    const stock = receipt.byThickness.map(g => `${lengthText(g.thicknessMm, units)} × ${g.count}: ${g.areaM2.toFixed(6)} m²`).join(" / ");
    return {
      ...form,
      title: `${form.title} — ${part.mark || part.id} · ${lengthText(receipt.envelopeMm.size[1], units)} wide · ${part.rotationDeg}°`,
      footer: `${rows.length} boards · ${receipt.overlaps.length} overlaps · Stock before kerf or nesting — ${stock}`,
    };
  },
};
