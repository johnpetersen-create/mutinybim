// SPDX-License-Identifier: Apache-2.0
import { disciplineLabel, linkedObjectDisciplines, systemsOfLinked, type Command, type LinkedSurfaceSource } from "@permitzip/bim-kernel";

/**
 * G-949: whose work each object of a linked IFC is, as `ctx.model.linkedElements()` tells a script. The file is
 * `scripts/bim/services.ifc`, linked where it puts itself. A linked file is not part of the model, so the sheet carries
 * the index the reader gives; `ifc-linked-owners.test.ts` in the hosted app reads the file and fails when they disagree.
 */
const SHEET = "sheet-g949-linked-trades";
const VIEW = "view-g949-linked-trades";

/** The host's index of `scripts/bim/services.ifc`. */
export const LINKED_SERVICES_SHOWCASE_SOURCE: LinkedSurfaceSource = {
  linkId: "showcase-services",
  modelId: "showcase-services",
  label: "services.ifc",
  discipline: "mep",
  elements: [
    { globalId: "0OwnersWall00000000008", name: "Core wall", ifcClass: "IFCWALL", kind: "wall", storey: "Level 1", box: [0, 3900, 0, 6000, 4100, 3000] },
    { globalId: "0OwnersFloor0000000009", name: "Floor", ifcClass: "IFCSLAB", kind: "slab", predefinedType: "FLOOR", storey: "Level 1", box: [0, -100, -200, 6000, 4100, 0] },
    { globalId: "0OwnersColumn000000010", name: "Column C1", ifcClass: "IFCCOLUMN", kind: "column", box: [150, 150, 0, 450, 450, 3000] },
    { globalId: "0OwnersObject000000011", name: "Unnamed object", ifcClass: "IFCBUILDINGELEMENTPROXY", kind: "other", box: [5250, 250, 0, 5750, 750, 500] },
    { globalId: "0OwnersCold00000000012", name: "Pipe in a cold water system", ifcClass: "IFCPIPESEGMENT", kind: "other", predefinedType: "RIGIDSEGMENT", systems: [{ name: "CW-1", predefinedType: "DOMESTICCOLDWATER" }], box: [975, 0, 2500, 1025, 2000, 2550] },
    { globalId: "0OwnersLoose0000000013", name: "Pipe in no system", ifcClass: "IFCPIPESEGMENT", kind: "other", predefinedType: "RIGIDSEGMENT", box: [1475, 0, 2500, 1525, 2000, 2550] },
    { globalId: "0OwnersHeating00000014", name: "Heating pipe", ifcClass: "IFCFLOWSEGMENT", kind: "other", typeClass: "IFCPIPESEGMENTTYPE", revitSystems: [{ name: "Hydronic Supply", objectType: "Hydronic Supply" }], box: [1975, 0, 2500, 2025, 2000, 2550] },
    { globalId: "0OwnersFan000000000017", name: "Fan EF-1", ifcClass: "IFCFAN", kind: "other", box: [2700, 700, 2300, 3300, 1300, 2700] },
    { globalId: "0OwnersLight0000000018", name: "Light L1", ifcClass: "IFCFLOWTERMINAL", kind: "other", typeClass: "IFCLIGHTFIXTURETYPE", box: [3700, 700, 2700, 4300, 1300, 2800] },
    { globalId: "0OwnersHead00000000021", name: "Sprinkler head", ifcClass: "IFCFLOWTERMINAL", kind: "other", typeClass: "IFCFIRESUPPRESSIONTERMINALTYPE", predefinedType: "SPRINKLER", systems: [{ name: "FP-1", predefinedType: "FIREPROTECTION" }], box: [3950, 2950, 2700, 4050, 3050, 2800] },
  ],
};

const COLUMNS = [
  { key: "name", label: "NAME IN THE FILE" },
  { key: "ifcClass", label: "IFC CLASS" },
  { key: "typeClass", label: "ITS TYPE'S CLASS" },
  { key: "subtype", label: "SUBTYPE" },
  { key: "systems", label: "SYSTEM" },
  { key: "disciplines", label: "WHOSE WORK" },
];

/** One row per linked object: what the file says of it and the disciplines that makes it. */
export function showcaseLinkedTradeRows(source: LinkedSurfaceSource = LINKED_SERVICES_SHOWCASE_SOURCE): Record<string, string>[] {
  return source.elements.map((el) => {
    const disciplines = linkedObjectDisciplines(el);
    return {
      name: el.name,
      ifcClass: el.ifcClass,
      typeClass: el.typeClass ?? "",
      subtype: el.predefinedType ?? "",
      systems: (systemsOfLinked(el).settledBy ?? []).map((system) => system.predefinedType ?? system.objectType ?? system.name ?? "").join(", "),
      disciplines: disciplines.includes("all") ? "Every discipline" : disciplines.map((id) => disciplineLabel(id)).sort().join(", "),
    };
  });
}

/** Sheet G-949: whose work each linked object is. */
export function showcaseLinkedTradesSheet(): Command[] {
  const name = "Linked objects: whose work each one is";
  return [
    {
      type: "create_view", viewId: VIEW, name, viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name,
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: showcaseLinkedTradeRows() },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [
            "An object may be several disciplines' work: a floor is the architect's and the structural engineer's.",
            "The light and the sprinkler head have one IFC class; the class of each one's type tells them apart.",
            "The heating pipe is in no IFC system: Revit's own property names its system.",
            "The file says nothing of the unnamed object, so it belongs to every discipline and is never left out.",
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-949", name: "LINKED OBJECTS BY DISCIPLINE", discipline: "general", group: "General", sortOrder: 949, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g949-linked-trades", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "WHOSE WORK EACH OBJECT OF A LINKED IFC (SERVICES.IFC) IS, READ FROM THE FILE.", bold: true }] },
        { runs: [{ text: "A script reads this with ctx.model.linkedElements(): disciplines on each object, and linkedElements({ discipline: \"plumbing\" }) for one discipline's objects. It goes by the object's IFC class, its type's class, its subtype and the systems it is in. A pipe in a cold water system is plumbing; a pipe in no system may be plumbing, mechanical or fire protection. The heating pipe's system is only in the properties Revit writes." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g949-linked-trades", sheetId: SHEET, viewId: VIEW, center: { x: 175, y: 130 }, title: "none" },
  ];
}
