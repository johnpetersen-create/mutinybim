// SPDX-License-Identifier: Apache-2.0
import { INSTALL_PROGRESS_SHEET_ID, INSTALL_STATUS_KEY_SHEET_ID, installProgressSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { stageMembersOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DC_X0, DC_X1, DC_Y0, DC_Y1 } from "./showcase-data-hall";

export const INSTALL_PROGRESS_SHEET = "sheet-g988-install-progress";
export const INSTALL_PROGRESS_BLOCK = "calc-g988-install-progress";
/** The day the sheet reads: after the Building B shell's planned finish, while the 2N MEP stage is under way. */
export const INSTALL_PROGRESS_ON = "2026-12-20";
export const INSTALL_PROGRESS_SHELL_STAGE = "stage-campus-b-shell";
export const INSTALL_PROGRESS_MEP_STAGE = "stage-campus-b-mep";
export const INSTALL_STATUS_KEY_SHEET = "sheet-g987-install-status-key";
export const INSTALL_STATUS_KEY_BLOCK = "calc-g987-install-status-key";
export const INSTALL_STATUS_PLAN_VIEW = "view-plan-b-install-status";
export const INSTALL_STATUS_PLAN_VIEWPORT = "vp-g987-install-status-plan";

/** A stage's elements in id order, so the illustrative records land on the same elements every build. */
function membersOf(model: ModelState, stageId: string): string[] {
  const ids = [...(stageMembersOf(model.elements).byStage.get(stageId) ?? [])].filter((id) => model.elements[id] !== undefined).sort();
  if (ids.length < 4) throw new Error(`showcase: G-988 needs elements in ${stageId}`);
  return ids;
}

/** At most 500 ids per command (the command's limit). */
function inBatches(ids: readonly string[], command: (batch: string[]) => Command): Command[] {
  const out: Command[] = [];
  for (let i = 0; i < ids.length; i += 500) out.push(command(ids.slice(i, i + 500)));
  return out;
}

/**
 * G-988 (#2291): what site recorded as installed in Building B, against the
 * 4D plan on 2026-12-20. Illustrative records: three in five of the shell's
 * elements installed on 2026-11-20 and one in four inspected on 2026-12-01;
 * one in ten of the 2N MEP elements installed on 2026-12-10, and one more on
 * 2026-12-28, after the day the sheet reads, so it is not counted yet. The
 * block stores only the day; each draw reads the stages, their elements and
 * every record again; it reads Building B's two stages only. The shell's hand-entered 25% stays as entered, and the
 * table says it disagrees with the count. Run after the MEP stage is assigned.
 *
 * G-987 prints the key of the editor's Colour by installed status on the
 * same day (including each class's monochrome print hatch), alongside a live
 * Building B floor plan view saved with `installStatusFilter` so the drawing
 * renders monochrome status hatches directly in black-and-white print.
 */
export function showcaseInstallProgress(model: ModelState): readonly Command[] {
  const shell = membersOf(model, INSTALL_PROGRESS_SHELL_STAGE);
  const mep = membersOf(model, INSTALL_PROGRESS_MEP_STAGE);
  const shellInstalled = shell.slice(0, Math.round(shell.length * 0.6));
  const shellInspected = shell.slice(0, Math.round(shell.length * 0.25));
  const mepInstalled = mep.slice(0, Math.max(1, Math.round(mep.length * 0.1)));
  const mepLater = mep.slice(mepInstalled.length, mepInstalled.length + 1);
  const SHEET = INSTALL_PROGRESS_SHEET;
  return [
    ...inBatches(shellInstalled, (elementIds) => ({ type: "set_install_status", elementIds, status: "installed", on: "2026-11-20", by: "Shell crew (illustrative)" })),
    ...inBatches(shellInspected, (elementIds) => ({ type: "set_install_status", elementIds, status: "inspected", on: "2026-12-01", by: "Special inspector (illustrative)" })),
    ...inBatches(mepInstalled, (elementIds) => ({ type: "set_install_status", elementIds, status: "installed", on: "2026-12-10", by: "Electrical crew (illustrative)" })),
    { type: "set_install_status", elementIds: mepLater, status: "installed", on: "2026-12-28", by: "Electrical crew (illustrative)" },
    { type: "create_sheet", sheetId: SHEET, number: "G-988", name: "INSTALLED VS 4D PLAN", discipline: "general", group: "General", sortOrder: 988, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g988-install-progress", ownerId: SHEET, at: { x: 19, y: 20 }, width: 318, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: `INSTALLED AGAINST THE 4D PLAN ON ${INSTALL_PROGRESS_ON}: WHAT SITE RECORDED, READ FROM THE MODEL.`, bold: true }] },
        { runs: [{ text: "Each element carries the day it was recorded installed and inspected, and who recorded it. The table compares that with the construction stages' planned dates: what the plan has done by the day, the elements installed and inspected by then, the percent by count and by measured quantity, and the stage's own hand-entered percent beside it, marked NO where they are more than 10 points apart. Late lists elements due done with no install record. A record dated after the day is not counted yet." }] },
        { runs: [{ text: "Nothing in the table is typed in: record another element installed, or undo it, and the sheet redraws. Run it: schedule.setInstallStatus records a step; schedule.progress reads the same table; the install-progress example does both." }] },
        { runs: [{ text: "Installed and inspected records on this sheet are illustrative only. Nothing here is read from photos or scans." }] },
      ],
    },
    {
      type: "add_field_block", itemId: INSTALL_PROGRESS_BLOCK, sheetId: SHEET, at: { x: 19, y: 62 }, textSize: 1.5,
      block: { template: "Installed progress", title: `INSTALLED AGAINST PLAN ON ${INSTALL_PROGRESS_ON} (LIVE)`, calc: { template: INSTALL_PROGRESS_SHEET_ID, options: { ...installProgressSheetOptions({ on: INSTALL_PROGRESS_ON, stageIds: [INSTALL_PROGRESS_SHELL_STAGE, INSTALL_PROGRESS_MEP_STAGE] }) } } },
    },
    // Saved Building B floor plan view with installed-status filter & monochrome print hatches (#2291).
    {
      type: "create_view",
      viewId: INSTALL_STATUS_PLAN_VIEW,
      name: "Building B — Installed Status",
      viewType: "floor_plan",
      props: {
        level: "Level 1",
        scale: 300,
        browserGroup: "Construction Progress",
        sortOrder: 987,
        detailLevel: "coarse",
        showClearanceOutlines: false,
        hideDeviceMarks: true,
        hideUnplacedMarks: true,
        hiddenCategories: ["tags", "dimensions", "opening_tags", "run_labels", "part_marks", "space_labels", "explicit_tags", "grids"],
        installStatusFilter: { on: INSTALL_PROGRESS_ON, other: "halftone", hatch: true },
      },
    },
    {
      type: "set_view_crop",
      viewId: INSTALL_STATUS_PLAN_VIEW,
      crop: { min: { x: Math.round(DC_X0 - 1500), y: Math.round(DC_Y0 - 1500) }, max: { x: Math.round(DC_X1 + 1500), y: Math.round(DC_Y1 + 1500) } },
      cropView: true,
      showCropBox: false,
    },
    // G-987: the key of the editor's Colour by installed status on the same day, alongside the hatched Building B status plan.
    { type: "create_sheet", sheetId: INSTALL_STATUS_KEY_SHEET, number: "G-987", name: "INSTALLED STATUS KEY", discipline: "general", group: "General", sortOrder: 987, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g987-install-status-key", ownerId: INSTALL_STATUS_KEY_SHEET, at: { x: 19, y: 18 }, width: 318, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: `INSTALLED STATUS ON ${INSTALL_PROGRESS_ON}: SAVED VIEW FILTER, MONOCHROME PRINT HATCHES, AND LIVE KEY.`, bold: true }] },
        { runs: [{ text: "In the editor, Manage → Colour by installed status (or View Properties → Installed status filter) colours each classed element from the theme in light and dark modes. Saving an installed-status filter on a plan, section, elevation, or 3D view applies the same filter in the live model and prints distinct monochrome hatch patterns on black-and-white sheets." }] },
        { runs: [{ text: "Nothing here is typed in: record another element installed, or undo it, and both the key and the hatched Building B plan redraw. Run it: documents.setView(ctx, view, { installStatusFilter }) saves the filter; schedule.installStatusFilter reads the classes; cost.earnedValue prices installed quantities against a private rate book." }] },
      ],
    },
    {
      type: "add_field_block", itemId: INSTALL_STATUS_KEY_BLOCK, sheetId: INSTALL_STATUS_KEY_SHEET, at: { x: 19, y: 54 }, textSize: 1.5,
      block: { template: "Installed status key", title: `INSTALLED STATUS ON ${INSTALL_PROGRESS_ON} (LIVE)`, calc: { template: INSTALL_STATUS_KEY_SHEET_ID, options: { on: INSTALL_PROGRESS_ON } } },
    },
    {
      type: "place_viewport",
      viewportId: INSTALL_STATUS_PLAN_VIEWPORT,
      sheetId: INSTALL_STATUS_KEY_SHEET,
      viewId: INSTALL_STATUS_PLAN_VIEW,
      center: { x: 256, y: 192 },
      scale: 300,
    },
  ];
}
