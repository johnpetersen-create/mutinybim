import { executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";

/** Show a real refusal and selected edit preview without saving either. */
export function showcaseSpaceRegionReview(model: ModelState): readonly Command[] {
  const sheetId = "sheet-g907-region-review";
  const rect = (w: number) => [{x: 14500, y: 6300}, {x: 14500 + w, y: 6300}, {x: 14500 + w, y: 8300}, {x: 14500, y: 8300}];
  const base = { type: "redraw_spaces_in_region" as const, modelId: model.modelId, baseRevision: model.revision, levelId: "L1",
    region: { min: {x: 14200, y: 6200}, max: {x: 17200, y: 8600} }, keepSpaceIds: ["sp-102"] };
  const outside = executeCommand(model, { ...base, spaces: [{ spaceId: "sp-105", outline: rect(3400) }] });
  const inside = executeCommand(model, { ...base, spaces: [{ spaceId: "sp-105", outline: rect(2400) }] });
  return [
    { type: "create_sheet", sheetId, number: "G-907", name: "GUARDED SPACE REDRAW", discipline: "general", group: "Coordination" },
    { type: "create_text_note", itemId: "note-g907-scope", ownerId: sheetId, at: { x: 45, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "REVIEWED REGION — HELD SPACE UNCHANGED", bold: true }] },
        { runs: [{ text: outside.ok ? "Outside proposal: unexpectedly passed" : `Outside proposal refused: ${outside.error.message}` }] },
        { runs: [{ text: inside.ok ? `Inside proposal changes only ${inside.changedIds.join(", ")}` : `Inside proposal refused: ${inside.error.message}` }] },
        { runs: [{ text: "These previews change no model geometry. Run guarded-space-redraw for the checked native outline and optional approval." }] },
      ] },
  ];
}
