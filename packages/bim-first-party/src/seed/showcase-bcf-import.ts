// SPDX-License-Identifier: Apache-2.0
import { bcfImportCommands, bcfImportPlan, builtinFormTemplate, derivedIfcGuid, ifcProjectGlobalId, projectNamespace, readBcfEntries, type Command, type ModelState } from "@permitzip/bim-kernel";

export const BCF_IMPORT_SHOWCASE_SHEET = "sheet-g982-bcf-import";
export const BCF_IMPORT_SHOWCASE_VIEW = "view-g982-bcf-import";
/** The question the first BCF file from the coordination tool made. */
export const BCF_IMPORT_SHOWCASE_QUESTION = "q-g982-bcf-closer";
/** The project id Showcase's IFC and BCF exports are made with in the bcf-import example. */
export const BCF_IMPORT_SHOWCASE_PROJECT = "showcase";
/** The topic the coordination tool raised on D104 (its own GUID). */
export const BCF_IMPORT_SHOWCASE_TOPIC = "8d3c1f0e-5a7b-4c21-9e4f-1b2c3d4e5f60";
/** A duct the consultant's model has and Showcase doesn't: named, never dropped. */
export const BCF_IMPORT_SHOWCASE_FOREIGN_GLOBAL_ID = "0ConsultantDuct0000001";

const enc = new TextEncoder();

/**
 * The first BCF 3.0 file back from the coordination tool, as its entries:
 * one topic on door D104 (by the GlobalId Showcase's IFC export gives it in
 * project "showcase") and on a duct only the consultant's model has, with one
 * comment. Synthetic: no real consultant or tool.
 */
export function showcaseFirstBcfFile(): ReadonlyMap<string, Uint8Array> {
  const ns = projectNamespace(BCF_IMPORT_SHOWCASE_PROJECT);
  const d104 = derivedIfcGuid(ns, "element:d-104");
  const T = BCF_IMPORT_SHOWCASE_TOPIC;
  const markup = `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Header><Files><File IfcProject="${ifcProjectGlobalId(BCF_IMPORT_SHOWCASE_PROJECT)}" IsExternal="true"/></Files></Header>
  <Topic Guid="${T}" TopicType="Clash" TopicStatus="Open">
    <Title>Closer bracket clashes with the D104 frame head</Title>
    <CreationDate>2026-12-20T14:30:00+01:00</CreationDate>
    <CreationAuthor>K. Ito (coordination)</CreationAuthor>
    <AssignedTo>Architect</AssignedTo>
    <Description>Seen in the coordination model at Level 1. The duct above the door is ours.</Description>
    <Comments><Comment Guid="2f6a9d10-3b4c-4d5e-8f70-112233445566"><Date>2026-12-20T14:30:00+01:00</Date><Author>K. Ito</Author><Comment>The closer bracket hits the frame head by about 30 mm.</Comment></Comment></Comments>
    <Viewpoints><ViewPoint Guid="5b7c9e1a-2d3f-4a5b-9c6d-7e8f90a1b2c3"><Viewpoint>viewpoint.bcfv</Viewpoint></ViewPoint></Viewpoints>
  </Topic>
</Markup>
`;
  const visinfo = `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo Guid="5b7c9e1a-2d3f-4a5b-9c6d-7e8f90a1b2c3">
  <Components><Selection><Component IfcGuid="${d104}"/><Component IfcGuid="${BCF_IMPORT_SHOWCASE_FOREIGN_GLOBAL_ID}"/></Selection><Visibility DefaultVisibility="true"/></Components>
  <PerspectiveCamera><CameraViewPoint><X>12</X><Y>-8</Y><Z>6</Z></CameraViewPoint><CameraDirection><X>-0.6</X><Y>0.6</Y><Z>-0.5</Z></CameraDirection><CameraUpVector><X>0</X><Y>0</Y><Z>1</Z></CameraUpVector><FieldOfView>60</FieldOfView><AspectRatio>1.5</AspectRatio></PerspectiveCamera>
</VisualizationInfo>
`;
  return new Map([
    ["bcf.version", enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Version VersionId="3.0"/>\n')],
    [`${T}/markup.bcf`, enc.encode(markup)],
    [`${T}/viewpoint.bcfv`, enc.encode(visinfo)],
  ]);
}

/**
 * G-982 lists the questions that came in from BCF files, read from the
 * questions each time it prints. The first file from the coordination tool is
 * imported here through the same plan and commands documents.applyBcfImport
 * uses: a new question on D104 that keeps its topic GUID, names the duct
 * Showcase doesn't have, and carries the comment as a reply.
 */
export function showcaseBcfImportSheet(m: ModelState): Command[] {
  const plan = bcfImportPlan(m, readBcfEntries(showcaseFirstBcfFile()), { projectId: BCF_IMPORT_SHOWCASE_PROJECT });
  if (plan.topics.length !== 1 || plan.topics[0]?.action !== "create") throw new Error(`Showcase G-982: the first BCF file should make one question; it plans ${plan.topics.map((t) => `${t.action} (${t.why})`).join("; ")}`);
  const kind = "architecture.bcf_imported";
  const SHEET = BCF_IMPORT_SHOWCASE_SHEET;
  return [
    // Replay the example comment at its stated 14:30 +01:00 on every build. Live imports use the server clock.
    ...bcfImportCommands(plan, () => BCF_IMPORT_SHOWCASE_QUESTION).map((command) =>
      command.type === "reply_question" ? { ...command, at: "2026-12-20T13:30:00.000Z" } : command),
    {
      type: "create_view", viewId: BCF_IMPORT_SHOWCASE_VIEW, name: "Questions from BCF files", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 1.8 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-982", name: "BCF IMPORT", discipline: "general", group: "General", sortOrder: 982, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g982-bcf-import", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "QUESTIONS THAT CAME BACK IN A BCF 3.0 FILE.", bold: true }] },
        { runs: [{ text: "A file is read first into a preview that changes nothing: each topic maps to a question by its GUID (stored here by an earlier import, or the one the bcf export gave the question) or becomes a new question on the elements its IFC GlobalIds match. GlobalIds this model doesn't have are named, comments already in a thread are not added again, and a status the file changed is reported, never applied. The coordination tool's first file made the D104 closer question below; the bcf-import example reads its second file with documents.previewBcfImport and applies it with documents.applyBcfImport after approval." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g982-bcf-import", sheetId: SHEET, viewId: BCF_IMPORT_SHOWCASE_VIEW, center: { x: 210, y: 140 }, title: "none" },
  ];
}
