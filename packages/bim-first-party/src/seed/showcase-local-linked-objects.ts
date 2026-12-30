// SPDX-License-Identifier: Apache-2.0
import type { Command, LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { LINKED_ROOMS_SHOWCASE_PLACEMENT, LINKED_ROOMS_SHOWCASE_SOURCE } from "./showcase-linked-rooms";

/**
 * G-922: every object of an architect's linked IFC as a script on the local demo reads it. A person links
 * `scripts/bim/rooms.ifc` in the editor of `npm run demo`, at the Showcase placement, and a script sent through
 * the local tool server (`mutinybim-mcp --model-server ws://127.0.0.1:<port>/sync`) reads its objects with
 * `ctx.model.linkedElements()`: the dev server reads the link with the reader the hosted app uses.
 *
 * A linked file is not part of the model, so the sheet carries what that read gives, worked from the Showcase's copy
 * of the file's index (the one G-913 reads). `local-linked-surfaces.test.ts` in the dev server links the file, reads
 * it through the local tool server's path and fails when its rows and these disagree.
 *
 * A second table reads `scripts/bim/roof-parts.ifc`, linked where the file puts it: a slab reads as a roof when the
 * file types it ROOF or makes an IfcRoof of it. `ifc-linked-roofs.test.ts` in the hosted app checks it the same way.
 */
const SHEET = "sheet-g922-local-linked-objects";
const VIEW = "view-g922-local-linked-objects";
const ROOFS_VIEW = "view-g922-linked-roofs";
export const LOCAL_LINKED_OBJECTS_SHEET = SHEET;

/** The host's index of `scripts/bim/roof-parts.ifc`, linked where the file puts it. */
export const LINKED_ROOFS_SHOWCASE_SOURCE: LinkedSurfaceSource = {
  linkId: "showcase-roofs",
  modelId: "showcase-roofs",
  label: "roof-parts.ifc",
  discipline: "architecture",
  elements: [
    { globalId: "0RoofPartsFloor0000001", name: "Hall floor", ifcClass: "IFCSLAB", kind: "slab", predefinedType: "FLOOR", storey: "Level 1", box: [0, 0, -200, 8000, 6000, 0] },
    { globalId: "0RoofPartsSouth0000001", name: "Hall roof south slope", ifcClass: "IFCSLAB", kind: "roof", predefinedType: "ROOF", box: [0, -120, 3000, 8000, 3000, 5410] },
    { globalId: "0RoofPartsNorth0000001", name: "Hall roof north slope", ifcClass: "IFCSLAB", kind: "roof", predefinedType: "ROOF", box: [0, 3000, 3000, 8000, 6120, 5410] },
    { globalId: "0RoofPartsDeck00000001", name: "Porch deck", ifcClass: "IFCSLAB", kind: "roof", predefinedType: "ROOF", storey: "Level 1", box: [8000, 0, 2800, 12000, 6000, 3000] },
    { globalId: "0RoofPartsCanopy000001", name: "Entry canopy", ifcClass: "IFCROOF", kind: "roof", storey: "Level 1", box: [-4000, 0, 2600, 0, 6000, 2800] },
  ],
};

const COLUMNS = [
  { key: "ifcClass", label: "IFC CLASS" },
  { key: "kind", label: "READ AS" },
  { key: "name", label: "NAME IN THE FILE" },
  { key: "storey", label: "STOREY" },
  { key: "globalId", label: "GLOBALID" },
  { key: "at", label: "CENTRE (X, Y M)" },
];

const metres = (mm: number) => (mm / 1000).toFixed(1);

/** One row per linked object, as `ctx.model.linkedElements()` lists them: by class, then name. */
export function showcaseLocalLinkedObjectRows(source: LinkedSurfaceSource = LINKED_ROOMS_SHOWCASE_SOURCE): Record<string, string>[] {
  return [...source.elements]
    .sort((a, b) => a.ifcClass.localeCompare(b.ifcClass) || a.name.localeCompare(b.name, "en", { numeric: true }) || a.globalId.localeCompare(b.globalId))
    .map((el) => {
      const [x0, y0, , x1, y1] = el.box;
      return {
        ifcClass: el.ifcClass,
        kind: el.kind ?? "",
        name: el.name,
        storey: el.storey ?? "",
        globalId: el.globalId,
        at: `${metres((x0 + x1) / 2)}, ${metres((y0 + y1) / 2)}`,
      };
    });
}

function objectsSchedule(viewId: string, name: string, rows: Record<string, string>[], footerNotes: string[]): Command {
  return {
    type: "create_view", viewId, name, viewType: "schedule",
    props: {
      discipline: "architecture",
      scheduleV2: {
        name,
        source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows },
        columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" },
        display: { textSizeMm: 2.2, emptyText: "—" },
        footerNotes,
      },
    },
  };
}

/** Sheet G-922: the linked file's objects, as a script on the local demo reads them. */
export function showcaseLocalLinkedObjectsSheet(): Command[] {
  const rows = showcaseLocalLinkedObjectRows();
  const { x, y } = LINKED_ROOMS_SHOWCASE_PLACEMENT;
  return [
    objectsSchedule(VIEW, "Linked objects: as a script on this computer reads them", rows, [
      "READ AS is the kind a script filters on: ctx.model.linkedElements({ kind: \"slab\" }) lists the two floors.",
      "Rooms, walls, windows and doors here are the ones G-913 tabulates; floors are only in this list.",
    ]),
    objectsSchedule(ROOFS_VIEW, "Linked roofs: read as roofs however the file writes them", showcaseLocalLinkedObjectRows(LINKED_ROOFS_SHOWCASE_SOURCE), [
      "From roof-parts.ifc. The hall's roof is an IfcRoof with no body, made of two slabs: each slab reads as a roof.",
      "The porch deck is a slab the file types ROOF. The hall floor is typed FLOOR and stays a slab.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-922", name: "LOCAL LINKED OBJECTS", discipline: "general", group: "General", sortOrder: 922, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g922-local-linked-objects", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `EVERY OBJECT OF THE ARCHITECT'S LINKED IFC (ROOMS.IFC), READ BY A SCRIPT ON THE LOCAL DEMO: ${rows.length} OBJECTS.`, bold: true }] },
        { runs: [{ text: `Link rooms.ifc in the editor's linked models panel and move it ${Math.abs(x)} m west and ${y} m north. A script sent through the local tool server then reads these objects with ctx.model.linkedElements(), and linkedSpaces, linkedWalls and linkedOpenings read the same file: the dev server reads the link with the reader the hosted app uses. A working copy reads Main's links, and its edit is saved only if they are unchanged.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g922-local-linked-objects", sheetId: SHEET, viewId: VIEW, center: { x: 150, y: 110 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g922-linked-roofs", sheetId: SHEET, viewId: ROOFS_VIEW, center: { x: 150, y: 215 }, title: "none" },
  ];
}
