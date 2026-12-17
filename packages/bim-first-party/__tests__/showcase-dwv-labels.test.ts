/** @jest-environment node */
import { buildSheetSceneFor, buildViewScene, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

it("prints P-102 room, fixture and stack labels once without collisions and keeps potable water off the DWV plans", () => {
  const model = createShowcaseDemoModel("showcase-dwv-labels");
  const labels = (viewId: string) => buildViewScene(model, viewId).scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
  const overall = labels("view-plumb-dwv-l1");
  for (const text of ["RESTROOM", "102", "RECEPTION & BREAK", "103", "WC-2", "KS-1", '3" PVC SAN UP/DN', '4" cast iron ST UP/DN']) {
    expect(overall.filter((s) => s === text)).toEqual([text]);
  }
  for (const plan of [overall, labels("view-plumb-dwv-enlarged")]) {
    expect(plan).not.toContain('4" Ductile iron pipe (DIP)');
    expect(plan).not.toContain("U-201");
  }
  expect(labels("view-plumb-dwv-l2").filter((s) => s === "U-201")).toHaveLength(1);
  const sheet = buildSheetSceneFor(model, "sheet-p102", { projectName: "Showcase" });
  const scales = sheet.primitives.flatMap((p) => p.kind === "text" && p.text === "SCALE: NONE" ? [p.at.y] : []);
  expect(scales).toHaveLength(2);
  // The riser and isometric captions must clear the half-inch sheet border.
  expect(Math.max(...scales)).toBeLessThan(sheet.paper.y - 12.7);
  // The label proof can miss a note printing across a live calculation table.
  const vent = sheet.textBlocks?.find((block) => block.itemId === "note-p102-venting-check");
  const sizing = sheet.primitives.find((p) => p.kind === "text" && p.noteId === "calc-sanitary-sizing" && p.text === "SANITARY DRAIN SIZING");
  if (!vent || sizing?.kind !== "text") throw new Error("missing P-102 venting note or sizing block");
  expect(vent.origin.x + vent.layout.width).toBeLessThan(sizing.at.x);
  // Even a tight overlap can let a room or pipe tag's white mask erase a fixture mark in the PDF.
  expect(sheetProof(model, "sheet-p102").findings.filter((f) => f.kind === "collision" || f.kind === "tight")).toEqual([]);
});
