// SPDX-License-Identifier: Apache-2.0
import { asElementId, lengthText, roomTrimTakeoff, type Command, type ModelState, type TrimRun } from "@permitzip/bim-kernel";

export const ROOM_TRIM_NOTE = "note-a103-room-trim";
/** Office 219 and the two halves a separation line splits it into. */
export const ROOM_TRIM_SPACES = ["sp-219", "sp-219a", "sp-219b"] as const;
/** Example trim sizes for the sheet, mm. */
export const ROOM_TRIM_SIZES = { baseboardHeightMm: 100, crown: { topMm: 2700, heightMm: 90 } } as const;

/** A-103: baseboard and crown lengths of office 219, measured from the model. */
export function roomTrimNote(model: ModelState): Command {
  const text = (mm: number): string => `${lengthText(mm, "imperial")} / ${lengthText(mm, "metric")}`;
  const line = (label: string, run: TrimRun | undefined): string => {
    if (!run || run.netMm === null) throw new Error("A-103 needs office 219 measured for trim");
    return `${label} ${text(run.grossMm)} less openings ${text(run.deductedMm)} = ${text(run.netMm)}`;
  };
  const { rooms } = roomTrimTakeoff(model.elements, { spaceIds: ROOM_TRIM_SPACES, ...ROOM_TRIM_SIZES });
  if (rooms.length !== ROOM_TRIM_SPACES.length) throw new Error("A-103 needs office 219 and both of its halves");
  return {
    type: "create_text_note", itemId: asElementId(ROOM_TRIM_NOTE), ownerId: asElementId("sheet-a103"), at: { x: 95, y: 72 }, width: 270, textSize: 2.5,
    paragraphs: [
      { runs: [{ text: "ROOM TRIM LENGTHS  /  OFFICE 219  /  BOTH UNITS", bold: true }] },
      { runs: [{ text: `Base ${text(ROOM_TRIM_SIZES.baseboardHeightMm)} high. Crown top at ${text(ROOM_TRIM_SIZES.crown.topMm)}. Along inside wall faces, at setup.` }] },
      ...rooms.flatMap((r) => [
        { runs: [{ text: `${r.number}: ${line("base", r.baseboard)}; ${line("crown", r.crown)}.${r.virtualMm > 0 ? ` Separation line ${text(r.virtualMm)}, no trim.` : ""}` }] },
      ]),
      { runs: [{ text: "219A and 219B are parts of 219: don't add all three. Run room-trim with showcase = true for the current model." }] },
    ],
  };
}
