// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, PartTypeDefinition } from "@permitzip/bim-kernel";

const FT = 304.8;
const IN = 25.4;
// Far outside the campus, south of the M-220 flat reducers demo.
const X0 = 600_000;
const Y0 = 180_000;
const at = (dxFt: number, dyFt: number) => ({ x: Math.round(X0 + dxFt * FT), y: Math.round(Y0 + dyFt * FT) });

const GROUP = "group-m224-hydronic-branches";
export const HYDRONIC_BRANCHES_SHEET = "sheet-m224";
export const HYDRONIC_BRANCHES_SCHEMATIC = "view-m224-hydronic-schematic";
const PLAN = "view-m224-plan";
/** Both systems' names hold this, so the schematic draws this loop alone. */
const LOOP = "M-224 heating loop";
const SUPPLY = { id: "sys-m224-hws", kind: "heating_water_supply", name: `${LOOP} supply` } as const;
const RETURN = { id: "sys-m224-hwr", kind: "heating_water_return", name: `${LOOP} return` } as const;
/** Heights of the two mains, so a return branch passes over the supply main. */
const SUPPLY_MM = 1000;
const RETURN_MM = 1600;

/** Not named a boiler: the energy model would read one as a heating plant for the building. */
const SOURCE = { id: "m224-source", mark: "SRC-224" } as const;
/** HC-224A and B tap the mains without splitting them. HC-224C is at the end of both. */
export const HYDRONIC_BRANCH_COILS = [
  { id: "m224-coil-a", mark: "HC-224A", gpm: 5, dx: 12, dy: 9 },
  { id: "m224-coil-b", mark: "HC-224B", gpm: 15, dx: 24, dy: 9 },
  { id: "m224-coil-c", mark: "HC-224C", gpm: 30, dx: 36, dy: 0 },
] as const;

/** The demo's systems and units, kept out of the building's schematics. */
export const HYDRONIC_BRANCHES_SCHEMATIC_HIDDEN: readonly string[] = [SUPPLY.id, RETURN.id, SOURCE.id, ...HYDRONIC_BRANCH_COILS.map((c) => c.id)];

const typeId = (key: string) => `showcase.m224.${key}`;

/** A synthetic unit whose supply and return ports leave the same side. */
function unitType(plant: boolean, direction: [number, number, number], gpm?: number): PartTypeDefinition {
  const port = (id: "supply" | "return", z: number): PartTypeDefinition["connectors"][number] => ({
    id,
    label: id === "supply" ? "HWS" : "HWR",
    domain: "pipe",
    systemKind: id === "supply" ? SUPPLY.kind : RETURN.kind,
    position: [direction[0] * FT, direction[1] * FT, z],
    direction,
    shape: "round",
    diameter: 2 * IN,
    flowDirection: plant === (id === "supply") ? "out" : "in",
    ...(gpm === undefined ? {} : { flow: gpm }),
  });
  return {
    familyName: plant ? "Heating water source" : "Heating coil",
    typeName: plant ? "Synthetic (M-224 demo)" : `Synthetic, ${gpm} GPM (M-224 demo)`,
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [port("supply", SUPPLY_MM), port("return", RETURN_MM)],
    geometry: [{ kind: "box", center: [0, 0, 3 * FT], size: [2 * FT, 2 * FT, 6 * FT] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [2 * FT, 2 * FT] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

/** M-224: one source and three coils of different sizes on routed supply and return mains. Hidden in every other view. */
export function showcaseHydronicBranches(): readonly Command[] {
  const last = HYDRONIC_BRANCH_COILS[2];
  return [
    {
      type: "save_part_types",
      label: "Heating water source and coils (M-224 demo)",
      types: [
        { typeId: typeId("source"), definition: unitType(true, [1, 0, 0]) },
        ...HYDRONIC_BRANCH_COILS.map((c) => ({ typeId: typeId(c.id), definition: unitType(false, c === last ? [-1, 0, 0] : [0, -1, 0], c.gpm) })),
      ],
    },
    { type: "place_part", partId: SOURCE.id, typeId: typeId("source"), levelId: "L1", position: at(0, 0), offsetMm: 0, mark: SOURCE.mark },
    ...HYDRONIC_BRANCH_COILS.map((c): Command => ({ type: "place_part", partId: c.id, typeId: typeId(c.id), levelId: "L1", position: at(c.dx, c.dy), offsetMm: 0, mark: c.mark })),
    ...([["supply", SUPPLY, SUPPLY_MM], ["return", RETURN, RETURN_MM]] as const).flatMap(([port, system, elevationMm]): Command[] => {
      const route = { type: "route_run", levelId: "L1", domain: "pipe", system, elevationMm, insulation: null } as const;
      return [
        { ...route, idPrefix: `m224-${port}-main`, size: { shape: "pipe", nominalMm: 2 * IN, material: "steel" }, points: [], from: { kind: "part", partId: SOURCE.id, connectorId: port }, to: { kind: "part", partId: last.id, connectorId: port } },
        ...HYDRONIC_BRANCH_COILS.filter((c) => c !== last).map((c): Command => ({
          ...route, idPrefix: `m224-${port}-${c.id}`, size: { shape: "pipe", nominalMm: 2 * IN, material: "steel" }, points: [at(c.dx, 0)],
          from: { kind: "run_branch", segmentId: `m224-${port}-main-s1` }, to: { kind: "part", partId: c.id, connectorId: port },
        })),
      ];
    }),
  ];
}

export function showcaseHydronicBranchesSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting") && el.id.startsWith("m224-"))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId: GROUP, name: "M-224 Hydronic Branch Flows", description: "One source and three coils of different sizes on routed heating water mains; shown only on M-224.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    {
      type: "create_view",
      viewId: PLAN,
      name: "Heating water piping",
      viewType: "floor_plan",
      crop: { min: at(-4, -4), max: at(40, 13) },
      props: { level: "Level 1", discipline: "mechanical", scale: 48, showLineCodes: false, groupDisplay: { [GROUP]: "show" } },
    },
    {
      type: "create_view",
      viewId: HYDRONIC_BRANCHES_SCHEMATIC,
      name: "Heating water schematic",
      viewType: "detail",
      props: { discipline: "mechanical", diagram: { kind: "hydronic_schematic", hints: { systemScope: LOOP } } },
    },
    { type: "create_sheet", sheetId: HYDRONIC_BRANCHES_SHEET, number: "M-224", name: "HYDRONIC BRANCH FLOWS", discipline: "mechanical", group: "Mechanical", sortOrder: 424 },
    { type: "place_viewport", viewportId: "vp-m224-plan", sheetId: HYDRONIC_BRANCHES_SHEET, viewId: PLAN, center: { x: 210, y: 300 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-m224-schematic", sheetId: HYDRONIC_BRANCHES_SHEET, viewId: HYDRONIC_BRANCHES_SCHEMATIC, center: { x: 560, y: 300 } },
    {
      type: "create_text_note",
      itemId: "note-m224-branch-flows",
      ownerId: HYDRONIC_BRANCHES_SHEET,
      at: { x: 45, y: 55 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "HYDRONIC SCHEMATIC: EACH BRANCH PRINTS ITS OWN FLOW", bold: true }] },
        { runs: [{ text: "The supply main leaves SRC-224 with 50 GPM. HC-224A draws 5, HC-224B draws 15 and HC-224C, at the end of the mains, draws the last 30. The schematic prints those flows on each coil and on its supply and return, and the total on SRC-224." }] },
        { runs: [{ text: "Script: mechanical.createSchematicView(ctx, { kind: \"hydronic_schematic\", systemScope })." }] },
        { runs: [{ text: "SYNTHETIC DEMO: NOT FOR CONSTRUCTION.", bold: true }] },
      ],
    },
  ];
}
