// SPDX-License-Identifier: Apache-2.0
import { viewportFrameSize, type Command, type ModelState, type PartTypeDefinition, type ViewElement } from "@permitzip/bim-kernel";

/**
 * M-213: HVAC system schematics placed at the size they print. A live diagram
 * isn't drawn to a scale (its text and symbols are drawn at print size), so it
 * takes no drawing scale: each schematic here is placed from the size it
 * prints at, its frame starting inside the border, and the frame Print Proof
 * and `documents.inspectSheetLayout` check is that size. The first two show one M-205
 * typical floor's air handler, its booster box and its four registers; the
 * booster box's two top port tags ("In", "North") step beside their own
 * stubs instead of printing as one phrase. The third is a logical condensate path.
 */
export const SCHEMATIC_FIT_SHEET = "sheet-m213-schematic-fit";
export const SCHEMATIC_FIT_VIEWS = { drain: "view-m213-cd", unitA: "view-m213-unit-a-schematic", unitB: "view-m213-unit-b-schematic" } as const;

/** Where the first frame starts, paper mm from the sheet's top-left corner, and the room between frames (with a viewport title under each). */
const MARGIN_MM = 40;
const GAP_MM = 30;

/** The HVAC views and a planned drain. Run after the M-205 typical floors exist. */
export function showcaseSchematicFitViews(): readonly Command[] {
  const units = [
    { focus: "A-BT", viewId: SCHEMATIC_FIT_VIEWS.unitA, name: "Typical Floor Unit A HVAC Schematic" },
    { focus: "B-BT", viewId: SCHEMATIC_FIT_VIEWS.unitB, name: "Typical Floor Unit B HVAC Schematic" },
  ].map(({ focus, viewId, name }): Command => ({
    type: "create_view",
    viewId,
    name,
    viewType: "detail",
    props: { discipline: "mechanical", diagram: { kind: "hvac_system_schematic", hints: { systemScope: focus, showControls: false } } },
  }));
  // A planned gravity drain has no routed pipe. Its final link stops at the indirect receptor.
  const pipe = { domain: "pipe", systemKind: "condensate", diameter: 25.4, shape: "round" } as const;
  const inlet: PartTypeDefinition["connectors"][number] = { ...pipe, id: "in", label: "In", position: [-150, 0, 150], direction: [-1, 0, 0], flowDirection: "in" };
  const outlet: PartTypeDefinition["connectors"][number] = { ...pipe, id: "out", label: "Drain", position: [150, 0, 150], direction: [1, 0, 0], flowDirection: "out" };
  // Give the example devices physical locations in their own demonstration bay.
  // The two service links still describe intent only. No pipe is routed.
  function device(index: number, partId: string, mark: string, familyName: string, category: PartTypeDefinition["category"], connectors: PartTypeDefinition["connectors"]): Command {
    return { type: "place_part", levelId: "L1", position: { x: 240_000 + index * 900, y: 435_000 }, offsetMm: 1800 - index * 900, partId, typeId: "showcase:" + partId, mark, partType: {
      familyName, category, typeName: "M-213", instanceParams: [], typeParams: [], typeValues: {}, connectors, tagFields: ["mark"],
      geometry: [{ kind: "box", center: [0, 0, 150], size: [300, 300, 300] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }], source: { kind: "builtin", libraryVersion: "showcase" },
    } };
  }
  return [
    ...units,
    device(0, "m213-pan", "PAN-1", "Cooling coil pan", "mechanical_equipment", [outlet]),
    device(1, "m213-trap", "TRAP-1", "Condensate trap", "pipe_accessory", [inlet, outlet]),
    device(2, "m213-iw", "IW-1", "Indirect waste receptor", "plumbing_fixture", [inlet]),
    { type: "create_service_link", linkId: "m213-drain", adapter: "mechanical", sourceId: "m213-pan", sourcePort: "out",
      members: [{ elementId: "m213-trap", connector: "in" }], design: { mechanical: { kind: "flow", pipeSize: "1 in" } } },
    { type: "create_service_link", linkId: "m213-discharge", adapter: "mechanical", sourceId: "m213-trap", sourcePort: "out",
      members: [{ elementId: "m213-iw", connector: "in" }], design: { mechanical: { kind: "flow", label: "Indirect discharge", dashed: true } } },
    { type: "create_view", viewId: SCHEMATIC_FIT_VIEWS.drain, name: "Planned condensate drain to indirect receptor", viewType: "detail",
      props: { discipline: "mechanical", diagram: { kind: "hvac_system_schematic", hints: { systemScope: "m213-pan", systemKinds: ["condensate"] } } } },
  ];
}

/** M-213 and its three schematics, each placed from the size it prints at. Run after `showcaseSchematicFitViews`. */
export function showcaseSchematicFitSheet(model: ModelState): readonly Command[] {
  const sizeOf = (id: string) => {
    const view = model.elements[id];
    if (view?.kind !== "view") throw new Error(`Showcase M-213: view ${id} is missing`);
    return viewportFrameSize(model, view as ViewElement, 1);
  };
  const a = sizeOf(SCHEMATIC_FIT_VIEWS.unitA);
  const b = sizeOf(SCHEMATIC_FIT_VIEWS.unitB);
  const cd = sizeOf(SCHEMATIC_FIT_VIEWS.drain);
  const round = (n: number) => Math.round(n * 10) / 10;
  const mm = (n: number) => `${Math.round(n)} mm`;
  const noteX = MARGIN_MM + Math.max(a.x, b.x) + 40;
  return [
    { type: "create_sheet", sheetId: SCHEMATIC_FIT_SHEET, number: "M-213", name: "HVAC SCHEMATICS PLACED TO FIT", discipline: "mechanical", group: "Mechanical", sortOrder: 415 },
    { type: "place_viewport", viewportId: "vp-m213-unit-a-schematic", sheetId: SCHEMATIC_FIT_SHEET, viewId: SCHEMATIC_FIT_VIEWS.unitA, center: { x: round(MARGIN_MM + a.x / 2), y: round(MARGIN_MM + a.y / 2) } },
    { type: "place_viewport", viewportId: "vp-m213-unit-b-schematic", sheetId: SCHEMATIC_FIT_SHEET, viewId: SCHEMATIC_FIT_VIEWS.unitB, center: { x: round(MARGIN_MM + b.x / 2), y: round(MARGIN_MM + a.y + GAP_MM + b.y / 2) } },
    { type: "place_viewport", viewportId: "vp-m213-cd", sheetId: SCHEMATIC_FIT_SHEET, viewId: SCHEMATIC_FIT_VIEWS.drain, center: { x: round(noteX + cd.x / 2), y: round(265 + cd.y / 2) } },
    {
      type: "create_text_note",
      itemId: "note-m213-schematic-fit",
      ownerId: SCHEMATIC_FIT_SHEET,
      at: { x: round(noteX), y: MARGIN_MM },
      width: 300,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A SCHEMATIC PRINTS AT ITS OWN SIZE", bold: true }] },
        { runs: [{ text: `A live diagram isn't drawn to a scale: its text and symbols are drawn at print size. Unit A's schematic prints at ${mm(a.x)} x ${mm(a.y)}, unit B's at ${mm(b.x)} x ${mm(b.y)}. Each was placed from that size, its frame starting ${MARGIN_MM} mm in from the sheet's corner.` }] },
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "1. Placing a schematic at 1:8 or 1:12 is refused with the size it prints at and what makes it smaller: narrow what it draws (systemScope, hidden, roots), split it into two views, or use a bigger sheet." }] },
        { runs: [{ text: "2. The frame the sheet's layout check and Print Proof read is the frame that prints. A schematic with nothing to draw yet prints a 4 in x 2 in frame." }] },
        { runs: [{ text: "3. On each booster box the two top port tags, In and North, sit beside their own stubs instead of reading as one phrase." }] },
        { runs: [{ text: "Run it: documents.printedSize(ctx, view) gives the size before documents.place; documents.inspectSheetLayout and documents.proofSheet check the placed frames. Example: schematic-sheet-fit." }] },
      ],
    },
  ];
}
