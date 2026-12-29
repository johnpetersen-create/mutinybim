// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const BCF_TOPICS_SHOWCASE_SHEET = "sheet-g980-bcf-topics";
export const BCF_TOPICS_SHOWCASE_VIEW = "view-g980-bcf-topics";
/** The saved 3D view RFI-104 names: its camera is the BCF viewpoint. */
export const BCF_TOPICS_SHOWCASE_3D_VIEW = "view-3d-g980-d104";
export const BCF_TOPICS_SHOWCASE_QUESTION = "q-a103-d104-width";

/**
 * G-980 lists the Showcase questions as the BCF 3.0 topics a file would carry,
 * read from the questions each time it prints. RFI-104 names a saved
 * orthographic 3D view of D104 (its viewpoint), has a reply (a comment) and a
 * private note (counted, never written).
 */
export function showcaseBcfTopicsSheet(): Command[] {
  const kind = "architecture.bcf_topics";
  const SHEET = BCF_TOPICS_SHOWCASE_SHEET;
  return [
    {
      type: "create_3d_view", viewId: BCF_TOPICS_SHOWCASE_3D_VIEW, name: "3D — RFI-104 door D104 coordination",
      fit: { elementIds: ["d-104"] }, lookFrom: "south_east", projection: "orthographic", showCropBox: false,
    },
    {
      type: "edit_question", questionId: BCF_TOPICS_SHOWCASE_QUESTION,
      anchor: { elementIds: ["d-104"], documentRefs: [{ kind: "view", id: BCF_TOPICS_SHOWCASE_3D_VIEW }] },
    },
    { type: "reply_question", questionId: BCF_TOPICS_SHOWCASE_QUESTION, text: "Hardware supplier asks for the width before ordering the closer.", at: "2026-12-20T15:00:00Z" },
    { type: "set_record_notes", recordId: BCF_TOPICS_SHOWCASE_QUESTION, privateNote: { partyId: "showcase-architect", text: "Internal: the 42 in. width came from the client walk-through." } },
    {
      type: "create_view", viewId: BCF_TOPICS_SHOWCASE_VIEW, name: "Questions as BCF 3.0 topics", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 1.5 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-980", name: "BCF 3.0 TOPICS", discipline: "general", group: "General", sortOrder: 980, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g980-bcf-topics", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "QUESTIONS AS BCF 3.0 TOPICS FOR A COORDINATION TOOL.", bold: true }] },
        { runs: [{ text: "Each row is a topic the bcf export writes, read from the questions now: answers and replies become comments, oldest first; subject elements become the IFC GlobalIds the IFC export gives them; a saved 3D view named on the question becomes the viewpoint. RFI-104 names the orthographic view of D104, so its topic opens on that camera. Private notes stay in the model and are only counted. The questions-bcf example writes the file with documents.exportModel(ctx, { format: \"bcf\" })." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g980-bcf-topics", sheetId: SHEET, viewId: BCF_TOPICS_SHOWCASE_VIEW, center: { x: 210, y: 140 }, title: "none" },
  ];
}
