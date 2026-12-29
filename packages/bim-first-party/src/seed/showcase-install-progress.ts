// SPDX-License-Identifier: Apache-2.0
import { INSTALL_PROGRESS_SHEET_ID, INSTALL_STATUS_KEY_SHEET_ID, installProgressSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { stageMembersOf, type Command, type ModelState } from "@permitzip/bim-kernel";

export const INSTALL_PROGRESS_SHEET = "sheet-g988-install-progress";
export const INSTALL_PROGRESS_BLOCK = "calc-g988-install-progress";
/** The day the sheet reads: after the Building B shell's planned finish, while the 2N MEP stage is under way. */
export const INSTALL_PROGRESS_ON = "2026-12-20";
export const INSTALL_PROGRESS_SHELL_STAGE = "stage-campus-b-shell";
export const INSTALL_PROGRESS_MEP_STAGE = "stage-campus-b-mep";
export const INSTALL_STATUS_KEY_SHEET = "sheet-g987-install-status-key";
export const INSTALL_STATUS_KEY_BLOCK = "calc-g987-install-status-key";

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
 * same day: each class with its count, named, never coloured.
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
    // G-987: the key of the editor's Colour by installed status on the same day, so a printed set says what the screen colours.
    { type: "create_sheet", sheetId: INSTALL_STATUS_KEY_SHEET, number: "G-987", name: "INSTALLED STATUS KEY", discipline: "general", group: "General", sortOrder: 987, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g987-install-status-key", ownerId: INSTALL_STATUS_KEY_SHEET, at: { x: 19, y: 20 }, width: 318, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: `COLOUR BY INSTALLED STATUS ON ${INSTALL_PROGRESS_ON}: THE CLASSES THE LIVE MODEL IS COLOURED BY, COUNTED FROM THE MODEL.`, bold: true }] },
        { runs: [{ text: "In the editor, Manage, then Colour by installed status, colours each element in a construction stage, or with an installed record, by what site recorded on the day: inspected, installed, late (its stage was due done with no install), or not installed yet. A record that can't be read is its own class. The colours come from the theme, light and dark; this sheet names the classes instead, and stays black on white." }] },
        { runs: [{ text: "Nothing in the key is typed in: record another element installed, or undo it, and the sheet redraws. Run it: schedule.installStatusFilter returns the same classes with their element ids; schedule.installStatusKeyBlock places this key; the install-status-filter example does both." }] },
        { runs: [{ text: "The records are the illustrative ones on G-988. Nothing here is read from photos or scans." }] },
      ],
    },
    {
      type: "add_field_block", itemId: INSTALL_STATUS_KEY_BLOCK, sheetId: INSTALL_STATUS_KEY_SHEET, at: { x: 19, y: 62 }, textSize: 1.8,
      block: { template: "Installed status key", title: `INSTALLED STATUS ON ${INSTALL_PROGRESS_ON} (LIVE)`, calc: { template: INSTALL_STATUS_KEY_SHEET_ID, options: { on: INSTALL_PROGRESS_ON } } },
    },
  ];
}
