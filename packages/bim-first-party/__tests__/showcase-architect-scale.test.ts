/**
 * @jest-environment node
 *
 * A-201 shows the North-South building section at 3/32" = 1'-0" (1:128), a
 * standard architect's scale: its title names the scale, not the bare ratio.
 */
import { buildSheetSceneFor, documentIndex, viewPlacement, sheetProof, sheetScaleText } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

it("titles the A-201 North-South building section 3/32\" = 1'-0\" and still prints cleanly", () => {
  const model = createShowcaseDemoModel("showcase-architect-scale");
  const vp = viewPlacement(documentIndex(model), "view-sec-ns");
  expect(vp?.sheetId).toBe("sheet-a201");
  expect(vp?.scale).toBe(128);

  const scene = buildSheetSceneFor(model, "sheet-a201", { projectName: "Showcase" });
  const scales = scene.primitives.flatMap((p) => (p.kind === "text" && p.text.startsWith("SCALE:") ? [p.text] : []));
  expect(scales).toContain('SCALE: 3/32" = 1\'-0"');
  expect(scales).not.toContain("SCALE: 1:128");
  expect(scales.filter((t) => t === 'SCALE: 3/16" = 1\'-0"')).toHaveLength(2);

  const sheet = model.elements["sheet-a201"];
  if (sheet?.kind !== "sheet") throw new Error("missing A-201");
  expect(sheetScaleText(model, sheet)).toBe("AS NOTED");
  expect(sheetProof(model, "sheet-a201").findings.filter((f) => f.kind === "collision" || f.kind === "tight")).toEqual([]);
});
