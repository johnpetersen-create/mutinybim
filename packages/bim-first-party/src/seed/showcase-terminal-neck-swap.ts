// SPDX-License-Identifier: Apache-2.0
import { AIR_DEVICE_SCHEDULE } from "@permitzip/bim-pack-mechanical";
import type { Command, ModelState, PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const IN = 25.4;
const FT = 304.8;
// Far outside the campus, south of the M-401 and M-205 demos (every other standalone demo sits at Y >= 250 000).
const X0 = 345_000;
const Y = 240_000;

export const NECK_SWAP_GROUP = "group-m402-neck-swap";
export const NECK_SWAP_SYSTEM = "sys-m402-ea";
export const NECK_SWAP_SHEET = "sheet-m402";
export const NECK_SWAP_VIEW = "view-m402-neck-swap";
export const NECK_SWAP_SCHEDULE_VIEW = "view-m402-air-devices";
/** EK-1 is resized the old way (it keeps its type, behind a transition); EK-2 is swapped with its branch. */
export const NECK_SWAP_GRILLES = ["m402-ek-1", "m402-ek-2"] as const;
export const NECK_SWAP_BRANCHES = ["m402-ea-1", "m402-ea-2"] as const;
/** The grilles' marks: M-101's building air device schedule leaves them out, as it does the other standalone demos'. */
export const NECK_SWAP_GRILLE_MARKS = NECK_SWAP_GRILLES.map((_, i) => `EK-${i + 1}`);
export const NECK_SWAP_SMALL_TYPE = "showcase:kitchen-exhaust-grille-4x4@1";
export const NECK_SWAP_LARGE_TYPE = "showcase:kitchen-exhaust-grille-6x4@1";

/** A 12x12 ceiling exhaust grille with a `width` x 4" rectangular inlet. */
function kitchenGrille(width: number, cfm: number): PartTypeDefinition {
  return {
    familyName: "Exhaust grille, kitchen",
    typeName: `12x12, ${width}x4 inlet, ${cfm} CFM`,
    category: "air_terminal",
    description: `Showcase kitchen exhaust grille rated ${cfm} CFM with a ${width}"x4" inlet.`,
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    tagFields: ["mark"],
    // The branch terminates here geometrically, but exhaust travels from the room into the duct.
    connectors: [{
      id: "inlet", label: "Exhaust neck", domain: "duct", systemKind: "exhaust_air",
      position: [0, 0, 2 * IN], direction: [0, 0, 1], shape: "rect", width: width * IN, height: 4 * IN,
      flowDirection: "out", endType: "mechanical.flanged",
    }],
    geometry: [{ kind: "box", center: [0, 0, IN], size: [12 * IN, 12 * IN, 2 * IN] }],
    symbol: [
      { kind: "rect", center: [0, 0], size: [12 * IN, 12 * IN], fill: "mask", pen: "medium" },
      { kind: "rect", center: [0, 0], size: [width * IN, 4 * IN] },
    ],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

const rect = (w: number, h: number) => ({ shape: "rect" as const, width: w * IN, height: h * IN });

/**
 * M-402 (#1327): two 25 CFM kitchen exhaust grilles, each on its own 4"x4"
 * branch, as the construction set draws them before balancing the ERV.
 */
export function showcaseTerminalNeckSwapRuns(): readonly Command[] {
  const system = { id: NECK_SWAP_SYSTEM, kind: "exhaust_air" as const, name: "ERV exhaust (M-402)" };
  return [
    { type: "save_part_types", label: "Kitchen exhaust grilles", types: [
      { typeId: NECK_SWAP_SMALL_TYPE, definition: kitchenGrille(4, 25) },
      { typeId: NECK_SWAP_LARGE_TYPE, definition: kitchenGrille(6, 50) },
    ] },
    ...([0, 1] as const).flatMap((i): Command[] => {
      const partId = NECK_SWAP_GRILLES[i];
      const x = X0 + Math.round(10 * i * FT);
      return [
        { type: "place_part", partId, typeId: NECK_SWAP_SMALL_TYPE, levelId: "L1", position: pt(x + Math.round(6 * FT), Y + Math.round(5 * FT)), offsetMm: Math.round(9 * FT), mark: NECK_SWAP_GRILLE_MARKS[i] },
        {
          type: "route_run",
          idPrefix: NECK_SWAP_BRANCHES[i],
          levelId: "L1",
          domain: "duct",
          size: rect(4, 4),
          elevationMm: Math.round(10 * FT),
          system,
          points: [pt(x, Y), pt(x + Math.round(6 * FT), Y)],
          to: { kind: "part", partId, connectorId: "inlet" },
        },
      ];
    }),
  ];
}

/** The straight pieces of one branch, in order. */
function branchSegments(model: ModelState, prefix: string): string[] {
  return Object.values(model.elements)
    .filter((el) => el.kind === "run_segment" && el.id.startsWith(`${prefix}-s`))
    .map((el) => el.id)
    .sort();
}

/**
 * Both grilles go to 6"x4". EK-1 the old way: `routes.resize` alone leaves it a
 * 4"x4" grille behind a transition. EK-2 with `routes.resize({ retypeEnd })`:
 * its branch and its type change in one edit, with no transition.
 */
export function showcaseTerminalNeckSwap(model: ModelState): readonly Command[] {
  const [first, second] = NECK_SWAP_BRANCHES;
  return [
    { type: "resize_stretch", idPrefix: "m402-grow-1", segmentIds: branchSegments(model, first), size: rect(6, 4) },
    { type: "resize_stretch", idPrefix: "m402-grow-2", segmentIds: branchSegments(model, second), size: rect(6, 4), retypeEnd: { partId: NECK_SWAP_GRILLES[1], typeId: NECK_SWAP_LARGE_TYPE } },
  ];
}

/** M-402: the plan of both branches, an air device schedule with each grille's type, and the note. Run after `showcaseTerminalNeckSwap`. */
export function showcaseTerminalNeckSwapSheet(model: ModelState): readonly Command[] {
  const groupId = NECK_SWAP_GROUP;
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "part") && /^m402-/.test(el.id))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "M-402 Terminal neck size swap", description: "Two kitchen exhaust grilles and their branches, shown only on M-402.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    { type: "create_sheet", sheetId: NECK_SWAP_SHEET, number: "M-402", name: "TERMINAL NECK SIZE SWAP", discipline: "mechanical", group: "Mechanical", sortOrder: 408 },
    {
      type: "create_view",
      viewId: NECK_SWAP_VIEW,
      name: "Kitchen grille neck sizes",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 600, Y - 900), max: pt(X0 + Math.round(16 * FT) + 900, Y + Math.round(5 * FT) + 900) },
      props: { level: "Level 1", discipline: "mechanical", scale: 12, groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_view",
      viewId: NECK_SWAP_SCHEDULE_VIEW,
      name: "Air Device Schedule (M-402)",
      viewType: "schedule",
      props: {
        discipline: "mechanical",
        scheduleV2: {
          ...AIR_DEVICE_SCHEDULE,
          name: "KITCHEN EXHAUST GRILLES",
          filters: [...AIR_DEVICE_SCHEDULE.filters, { path: "group_id", op: "equals", value: NECK_SWAP_GROUP }],
          // The type names give ratings. Show design flow only if the designer assigns it.
          columns: AIR_DEVICE_SCHEDULE.columns.map((column) => column.id === "cfm" ? { ...column, heading: "DESIGN CFM", hideWhenEmpty: true } : column),
          grandTotals: false,
        },
      },
    },
    {
      type: "create_text_note",
      itemId: "note-m402-neck-swap",
      ownerId: NECK_SWAP_SHEET,
      at: { x: 45, y: 60 },
      width: 340,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: SWAP A TERMINAL FOR A DIFFERENT NECK SIZE", bold: true }] },
        { runs: [{ text: "Both grilles started with a 4\"x4\" inlet on a 4\"x4\" branch. Both branches now measure 6\"x4\". The CFM values in the type names are grille ratings. The schedule shows design airflow only when assigned." }] },
        { runs: [{ text: "EK-1 (left): routes.resize alone. The branch is 6\"x4\", but the grille keeps its 4\"x4\" inlet behind a transition. Changing its type afterwards is refused: the new inlet doesn't fit the transition." }] },
        { runs: [{ text: "EK-2 (right): routes.resize with retypeEnd. The branch becomes 6\"x4\" and the grille becomes the 50 CFM 6\"x4\" type in the same edit, with no transition. It keeps its place, mark and connection; one undo reverts both." }] },
        { runs: [{ text: "The swap-terminal-neck-size example does the same from a script." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-m402-neck-swap", sheetId: NECK_SWAP_SHEET, viewId: NECK_SWAP_VIEW, center: { x: 520, y: 330 }, scale: 12 },
    { type: "place_viewport", viewportId: "vp-m402-air-devices", sheetId: NECK_SWAP_SHEET, viewId: NECK_SWAP_SCHEDULE_VIEW, center: { x: 200, y: 540 } },
  ];
}
