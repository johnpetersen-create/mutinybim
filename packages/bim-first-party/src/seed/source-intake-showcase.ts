import { reviewSourceIntake, type Command } from "@permitzip/bim-kernel";

export function sourceIntakeShowcaseCommands(): readonly Command[] {
  const intake = reviewSourceIntake({
    mounts: [
      { id: "survey", pinnedFileIds: ["base", "notes"], candidates: [{ id: "old", status: "disconnected" }, { id: "relink", status: "read-only" }] },
      { id: "structure", pinnedFileIds: ["grid"], candidates: [{ id: "a", status: "available" }, { id: "b", status: "available" }] },
      { id: "enclosure", pinnedFileIds: ["details"], candidates: [{ id: "candidate", status: "wrong" }] },
      { id: "civil", pinnedFileIds: ["grading"], candidates: [{ id: "candidate", status: "missing" }] },
    ],
    occupiedAliases: ["Review/Notes.txt"],
    requests: [
      { id: "survey-copy", mountId: "survey", fileId: "base", transfer: "copy", destination: "Review/Base.dxf" },
      { id: "note-link", mountId: "survey", fileId: "notes", transfer: "link", destination: "review/notes.TXT" },
      { id: "grid-link", mountId: "structure", fileId: "grid", transfer: "link", destination: "Review/Grid.dxf" },
    ],
  });
  const sheetId = "sheet-g710-source-intake";
  const paragraph = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  return [
    { type: "create_sheet", sheetId, number: "G-710", name: "SOURCE INTAKE REVIEW", discipline: "general", group: "Coordination", sortOrder: 710 },
    { type: "create_text_note", itemId: "note-g710-source-intake", ownerId: sheetId, at: { x: 90, y: 112 }, width: 445, textSize: 4, paragraphs: [
      paragraph("SYNTHETIC SOURCE INTAKE / REVIEW ONLY", true),
      paragraph("Use the local source command for exact root and file probes. These are synthetic witnesses."),
      ...intake.mounts.map(({ id, status }) => paragraph(`${id}: ${status}`)),
      paragraph("COPY OR LINK ALIASES", true),
      ...intake.rows.map(({ destination, status, transfer }) => paragraph(`${destination}: ${status} (${transfer})`)),
      paragraph("A collided or unavailable row is not complete. An independent ready row can still be approved."),
      paragraph("Review the exact plan before recording aliases. Originals remain unchanged."),
    ] },
  ];
}
