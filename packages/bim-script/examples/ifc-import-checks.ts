// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-import-checks --showcase
 *
 * Checks whether objects brought in from an IFC file kept what the file
 * says of them. Showcase sheet G-934 has six: a wall in one storey, an
 * IFC2X3 IfcWallStandardCase the file puts in two storeys, a floor slab,
 * a slab sunk 300 mm below Level 1, a supply duct in one system, and a pipe in
 * "Domestic Hot Water Return", which comes in as a hot water return.
 *
 * `ifc.importChecks(ctx, id, file)` compares what you say the file states
 * (its IFC entity, the storey of one explicit containment, the one system
 * it is assigned to directly, a flat slab's bottom and thickness in mm)
 * with the landed record. Each check comes back `preserved`, `changed`,
 * `unread` (you left it out: the file doesn't say it unambiguously) or
 * `not_carried` (a level matched to the storey only by name and height
 * carries no storey). It compares one record; it doesn't check a whole
 * file. On an empty model the objects aren't there, so the script reports
 * that and stops. Makes no edits.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const STOREY = "0cHeCkStOrEyL1dQX3x8v1";
const SYSTEM_GUID = "0cHeCkSuPpLyAiRdQX3x81";
const RETURN_GUID = "0cHeCkHoTrEtUrNdQX3x82";
const RETURN_ID = "imp.showcase-ifc-checks.0cHeCkHoTrEtUrNdQX3x82";
// What the file says of each object, as its import report reads it. W-CHK-2 is in two storeys, so no storey is stated.
const FILE = [
  { id: "imp.showcase-ifc-checks.0cHeCkWaLlOnE0dQX3x8v1", file: { entity: "IfcWall", storeyId: STOREY } },
  { id: "imp.showcase-ifc-checks.0cHeCkWaLlTwIcE0dQX3x2", file: { entity: "IfcWallStandardCase" } },
  { id: "imp.showcase-ifc-checks.0cHeCkFlOoRsLaB0dQX3x3", file: { entity: "IfcSlab", storeyId: STOREY, slabBottomMm: -200, slabThicknessMm: 200 } },
  { id: "imp.showcase-ifc-checks.0cHeCkSuNkEnSlAb0dQX34", file: { entity: "IfcSlab", storeyId: STOREY, slabBottomMm: -500, slabThicknessMm: 200 } },
  { id: "imp.showcase-ifc-checks.0cHeCkDuCtSuPpLy0dQX35", file: { entity: "IfcDuctSegment", storeyId: STOREY, systemId: SYSTEM_GUID } },
  { id: "imp.showcase-ifc-checks.0cHeCkPiPeReTuRn0dQX36", file: { entity: "IfcPipeSegment", storeyId: STOREY, systemId: RETURN_GUID } },
];

export default defineScript({
  kind: "layout",
  reads: {
    ids: [
      "imp.showcase-ifc-checks.0cHeCkWaLlOnE0dQX3x8v1", "imp.showcase-ifc-checks.0cHeCkWaLlTwIcE0dQX3x2",
      "imp.showcase-ifc-checks.0cHeCkFlOoRsLaB0dQX3x3", "imp.showcase-ifc-checks.0cHeCkSuNkEnSlAb0dQX34",
      "imp.showcase-ifc-checks.0cHeCkDuCtSuPpLy0dQX35", "imp.showcase-ifc-checks.0cHeCkSuPpLyAiRdQX3x81",
      "imp.showcase-ifc-checks.0cHeCkPiPeReTuRn0dQX36", "imp.showcase-ifc-checks.0cHeCkHoTrEtUrNdQX3x82",
    ],
    levels: true,
  },
  parameters: {},
  run(ctx) {
    const present = FILE.filter(({ id }) => ctx.model.find(id));
    if (present.length === 0) {
      ctx.report("No imported objects", "This model has no G-934 import check objects. Run with --showcase.");
      return;
    }
    if (present.length !== FILE.length) {
      ctx.report("Missing G-934 objects", FILE.filter(({ id }) => !ctx.model.find(id)).map(({ id }) => id));
    }
    const results = present.map(({ id, file }) => ifc.importChecks(ctx, id, file));
    ctx.report("Object checks", results.map((r) => ({
      element: r.elementId,
      checks: r.checks.map((c) => `${c.field}: ${c.status}`),
    })));
    ctx.report("Not kept as the file says", results.flatMap((r) => r.checks
      .filter((c) => c.status === "changed" || c.status === "not_carried")
      .map((c) => ({ element: r.elementId, field: c.field, status: c.status, file: c.file, landed: c.landed }))));
    // What the import made of the system's name, which it reads by whole words.
    const system = ctx.model.find(RETURN_ID);
    if (system?.kind === "mep_system") ctx.report("What the pipe's system came in as", { name: system.name, kind: system.systemKind });
  },
});
