// SPDX-License-Identifier: Apache-2.0
/**
 * Export one level or one model view to IFC 4.3 (#2382).
 *
 * Uses `documents.exportModel(ctx, { format: "ifc", scope: { level } })` to write
 * only a single storey's exportable products (with its storey and the site), and
 * `scope: { view }` to write only the elements visible in a floor plan, ceiling
 * plan, section, elevation or 3D view (honouring templates, discipline, category
 * overrides, hidden elements and crop boxes).
 *
 * By default the script inspects the chosen level and floor plan without writing
 * files. Pass `write_files: true` to export both IFC files.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Export a single level and a single floor plan view to IFC 4.3." },
  reads: { levels: true, kinds: ["view"] },
  parameters: {
    level: { type: "text", label: "Level name or ID", default: "Level 1" },
    write_files: { type: "boolean", label: "Write the level and view IFC files", default: false },
  },
  run(ctx, { level, write_files }) {
    const levels = ctx.model.levels();
    const chosenLevel = levels.find((l) => l.id === level) ?? levels.find((l) => l.name === level);
    const views = ctx.model.ofKind("view");
    const planView = views.find((v) => v.viewType === "floor_plan") ?? views.find((v) => v.viewType === "three_d");

    ctx.report("IFC scopes", {
      level: chosenLevel ? { id: chosenLevel.id, name: chosenLevel.name } : null,
      view: planView ? { id: planView.id, name: planView.name, viewType: planView.viewType } : null,
      ready: Boolean(chosenLevel && planView),
      writeFiles: write_files,
    });

    if (write_files) {
      if (!chosenLevel) throw new Error(`Level "${level}" was not found. Nothing was written.`);
      if (!planView) throw new Error("This model has no floor plan or 3D view to export.");
      documents.exportModel(ctx, {
        format: "ifc",
        scope: { level: chosenLevel.id },
        label: `IFC of ${chosenLevel.name}`,
        fileName: "level-scope.ifc",
      });
      documents.exportModel(ctx, {
        format: "ifc",
        scope: { view: planView.id },
        label: `IFC of ${planView.name}`,
        fileName: "view-scope.ifc",
      });
    }
  },
});
