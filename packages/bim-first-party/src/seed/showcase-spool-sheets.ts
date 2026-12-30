// SPDX-License-Identifier: Apache-2.0
import {
  SPOOL_SCHEDULE_FIELD, SPOOL_VALUE_KEY, proposeSpools, sheetDrawingArea, spoolIsoAnnotations, spoolIsoCell, spoolIsoPictures, spoolSheetFieldPath, spoolTakeoff, unitSystemOf,
  type BimElement, type Command, type ModelState,
} from "@permitzip/bim-kernel";

/**
 * Building B's 4 in. liquid cooling return header: 3658 mm, an elbow,
 * 8535 mm, an elbow, 3657 mm. (The supply header is under an engineer's
 * locked separation basis, so strict provenance refuses any value on it.)
 */
export const SPOOL_SYSTEM = "show-hall-return";
export const SPOOL_SEGMENTS = ["show-hall-return-s1", "show-hall-return-s2", "show-hall-return-s3"] as const;
/** Spools no longer than 48 ft (14630.4 mm) centre to centre, to fit a flatbed trailer. */
export const SPOOL_MAX_LENGTH_MM = 48 * 304.8;
export const SPOOL_SCHEDULE_SHEET = "sheet-m600-spool-schedule";
export const spoolSheetId = (number: string) => `sheet-m6-spool-${number.toLowerCase()}`;
export const spoolBlockId = (number: string) => `block-m6-spool-${number.toLowerCase()}`;
export const spoolIsoViewId = (number: string) => `view-m6-spool-${number.toLowerCase()}-iso`;
export const spoolIsoViewportId = (number: string) => `vp-m6-spool-${number.toLowerCase()}-iso`;

/**
 * M-620 to M-622: prefab spool sheets for the data hall's liquid cooling
 * return header. The header is divided with the same read as
 * `routes.proposeSpools` (48 ft at most, split at branches): SP-101 is the
 * first two legs welded to the elbow between them, SP-102 the last leg, joined
 * to SP-101's second elbow in the field. The numbers are stored on the pipe
 * (`fab.spool`), the same write as `routes.makeSpools`. Each sheet's block
 * reads the cut list, fittings and joints from the model at every print, so
 * moving the header changes the sheets. Beside the block, an isometric of
 * the spool alone: a 3D view cropped round its pipe and fittings, with the
 * next spool and the building hidden in that view. Run after the data hall is
 * routed.
 */
export function showcaseSpoolSheets(model: ModelState): readonly Command[] {
  for (const id of [SPOOL_SYSTEM, ...SPOOL_SEGMENTS]) {
    if (!model.elements[id]) throw new Error(`showcase: M-620 needs ${id}`);
  }
  const proposal = proposeSpools(model.elements, { segmentIds: SPOOL_SEGMENTS, maxLengthMm: SPOOL_MAX_LENGTH_MM });
  if (proposal.problems.length > 0 || proposal.spools.length === 0) {
    throw new Error(`showcase: M-620 spools: ${proposal.problems.map((p) => p.message).join(" ") || "none proposed"}`);
  }
  const cmds: Command[] = proposal.spools.map((s) => ({ type: "set_element_values", elementIds: [...s.segmentIds], values: { [SPOOL_VALUE_KEY]: s.number } }));
  cmds.push(
    { type: "create_sheet", sheetId: SPOOL_SCHEDULE_SHEET, number: "M-620", name: "SPOOL SCHEDULE", discipline: "mechanical", group: "Spool sheets", sortOrder: 620, titleBlock: "ansi_b_mutinybim" },
    {
      type: "add_field_block", itemId: "block-m600-spool-schedule", sheetId: SPOOL_SCHEDULE_SHEET, at: { x: 19, y: 21 }, textSize: 2.8,
      block: {
        title: "PREFAB SPOOLS, DATA HALL LIQUID COOLING RETURN",
        subjectId: SPOOL_SYSTEM,
        template: [
          "The 4 in. return header divided into shop spools of 48 ft at most, split at branches. Each spool has its own sheet with its cut list. Read from the model at every print.",
          `{${SPOOL_SCHEDULE_FIELD}}`,
          "Propose, store and read the same spools with routes.proposeSpools, routes.makeSpools and routes.spoolTakeoff.",
        ].join("\n"),
      },
    },
  );
  const assignedElements: Record<string, BimElement> = { ...model.elements };
  for (const s of proposal.spools) {
    for (const segId of s.segmentIds) {
      const seg = assignedElements[segId];
      if (seg?.kind === "run_segment") {
        assignedElements[segId] = { ...seg, values: { ...seg.values, [SPOOL_VALUE_KEY]: s.number } };
      }
    }
  }
  const cell = spoolIsoCell(sheetDrawingArea({ props: { titleBlock: "ansi_b_mutinybim" } }));
  const pictures = spoolIsoPictures(model, proposal.spools.map((spool, i) => ({ spool, sheetNumber: `M-${621 + i}` })), cell);
  proposal.spools.forEach((s, i) => {
    const sheetId = spoolSheetId(s.number);
    const sheetNumber = `M-${621 + i}`;
    const iso = pictures[i];
    if (!iso) throw new Error(`showcase: ${sheetNumber} spool ${s.number} has no body to draw`);
    const viewId = spoolIsoViewId(s.number);
    const takeoff = spoolTakeoff(assignedElements, s.number, { units: unitSystemOf(model) });
    const ann = spoolIsoAnnotations(model, viewId, iso, takeoff, { lockView: false, units: unitSystemOf(model) });
    cmds.push(
      { type: "create_sheet", sheetId, number: sheetNumber, name: `SPOOL ${s.number}, CHW RETURN`, discipline: "mechanical", group: "Spool sheets", sortOrder: 621 + i, titleBlock: "ansi_b_mutinybim" },
      {
        type: "add_field_block", itemId: spoolBlockId(s.number), sheetId, at: { x: 19, y: 21 }, textSize: 2.8,
        block: {
          title: `SPOOL ${s.number}: CUT LIST, FITTINGS AND JOINTS`,
          subjectId: SPOOL_SYSTEM,
          template: [
            `{${spoolSheetFieldPath(s.number)}}`,
            "Cut lengths are centre to centre less each fitting's take-out from its type.",
            "Confirm against the fabricator's fittings before cutting.",
          ].join("\n"),
        },
      },
      { type: "create_3d_view", viewId, name: iso.name, cropBox: iso.cropBox, lookFrom: "south_west", projection: "orthographic", showCropBox: false },
      { type: "set_view_properties", viewId, props: { detailLevel: "fine", scale: iso.scale, locked: true, ...(iso.phaseId ? { phaseId: iso.phaseId } : {}), ...(iso.hiddenElementIds.length > 0 ? { hiddenElementIds: [...iso.hiddenElementIds] } : {}) } },
      ...ann.commands,
      { type: "place_viewport", viewportId: spoolIsoViewportId(s.number), sheetId, viewId, center: iso.center, scale: iso.scale },
    );
  });
  return cmds;
}
