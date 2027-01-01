// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_860_000;
const pt = (xFt: number, yFt = 0) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SHEET = "sheet-fp613";
const GROUP = "group-fp613-full-ink";
const TYPE = "fp613:device@1";

/** A plain box. Not any maker's device. */
const device: PartTypeDefinition = {
  familyName: "Synthetic device", typeName: "2 ft square", category: "electrical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, FT], size: [2 * FT, 2 * FT, 2 * FT] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [2 * FT, 2 * FT] }, { kind: "line", from: [-FT, -FT], to: [FT, FT] }, { kind: "line", from: [-FT, FT], to: [FT, -FT] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
};

/** FP-613 (#420): one evacuation device and one CO device, both electrical work, on two fire protection plans: greyed by the plan's discipline, and with the evacuation device alone in full ink. */
export function showcaseFullInkElement(): readonly Command[] {
  const place = (partId: string, mark: string, x: number): Command => ({ type: "place_part", partId, typeId: TYPE, partType: device, levelId: "L1", discipline: "electrical", position: pt(x), offsetMm: 0, rotationDeg: 0, mark });
  const plan = (viewId: string, name: string, fullInk: boolean): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: pt(-2.5, -4), max: pt(11.5, 5) },
    props: { discipline: "fire_protection", level: "L1", scale: 32, groupDisplay: { [GROUP]: "show" }, ...(fullInk ? { fullInkElementIds: ["fp613-evac"] } : {}) },
  });
  return [
    place("fp613-evac", "EV-613", 0), place("fp613-co", "CO-613", 9),
    { type: "create_group", groupId: GROUP, name: "FP-613 Full Ink Devices", description: "Synthetic devices; shown only on FP-613.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: ["fp613-evac", "fp613-co"], groupId: GROUP },
    plan("view-fp613-grey", "Greyed by the plan's discipline", false),
    plan("view-fp613-ink", "Same plan, EV-613 in full ink", true),
    { type: "create_sheet", sheetId: SHEET, number: "FP-613", name: "ONE ELEMENT IN FULL INK", discipline: "fire_protection", group: "Fire Protection", sortOrder: 613, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-fp613-grey", sheetId: SHEET, viewId: "view-fp613-grey", center: { x: 95, y: 127 }, scale: 32 },
    { type: "place_viewport", viewportId: "vp-fp613-ink", sheetId: SHEET, viewId: "view-fp613-ink", center: { x: 262, y: 127 }, scale: 32 },
    {
      type: "create_text_note", itemId: "note-fp613-full-ink", ownerId: SHEET, at: { x: 28, y: 42 }, width: 298, textSize: 3,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: ONE GREYED ELEMENT IN FULL INK IN ONE VIEW", bold: true }] },
        { runs: [{ text: "The fire protection plan greys both electrical devices. On the right, EV-613 prints in full ink. CO-613 stays grey." }] },
        { runs: [{ text: "Both devices remain electrical. The change applies only to the right view. These are sample devices." }] },
      ],
    },
  ];
}
