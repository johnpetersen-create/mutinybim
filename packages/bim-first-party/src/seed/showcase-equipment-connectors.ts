// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type PartTypeDefinition, type Command, type ModelState } from "@permitzip/bim-kernel";

const FT = 304.8;
const IN = 25.4;
const X0 = 960_000;
const Y0 = 720_000;
const pt = (xFt: number, yFt = 0) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SHEET = "sheet-p161";
const GROUP = "group-p161-equipment-connectors";
export const EQUIPMENT_CONNECTORS_SYSTEM = "sys-p161-drain";
const HALF = 1.5 * FT;
const PIT_DEPTH = 4 * FT;
const SHALLOW_DEPTH = 2 * FT;
const STUB_LENGTH = 10 * IN;
const MID = { formula: "0 - depth / 2" };

/** A plain 3 ft square pit; its depth is set where it is placed, and its inlet stays halfway down. Not any maker's sump. */
const pit = (typeName: string, inletX: number, more: PartTypeDefinition["geometry"] = []): PartTypeDefinition => ({
  familyName: "Synthetic pit", typeName, category: "mechanical_equipment", typeParams: [], typeValues: {},
  instanceParams: [{ name: "depth", label: "Depth", kind: "length", default: PIT_DEPTH }],
  connectors: [{ id: "in", label: "Inlet", domain: "pipe", systemKind: "sanitary", position: [inletX, 0, MID], direction: [-1, 0, 0], shape: "round", diameter: 4 * IN, flowDirection: "in" }],
  geometry: [{ kind: "box", center: [0, 0, MID], size: [2 * HALF, 2 * HALF, { param: "depth" }] }, ...more],
  symbol: [{ kind: "rect", center: [0, 0], size: [2 * HALF, 2 * HALF] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
});
const FACE = { id: "p161:pit-face@1", type: pit("Inlet on its face", -HALF) };
const STUB = { id: "p161:pit-stub@1", type: pit("Inlet on a 10 in. stub", -HALF - STUB_LENGTH, [{ kind: "cylinder", center: [-HALF - STUB_LENGTH / 2, 0, MID], radius: 2.25 * IN, height: STUB_LENGTH, axis: "x" }]) };

/** P-161 (#409): three pits piped at their own inlets: one at its catalogue depth, one shallower, one on a drawn stub. */
export function showcaseEquipmentConnectorRuns(): readonly Command[] {
  const pits = [
    { mark: "a", x: 0, depth: PIT_DEPTH, reach: 1.5, ...FACE },
    { mark: "b", x: 9, depth: SHALLOW_DEPTH, reach: 1.5, ...FACE },
    { mark: "c", x: 18, depth: PIT_DEPTH, reach: (HALF + STUB_LENGTH) / FT, ...STUB },
  ];
  return pits.flatMap((p): Command[] => [
    { type: "place_part", partId: `p161-${p.mark}`, typeId: p.id, partType: p.type, levelId: "L1", position: pt(p.x), offsetMm: 0, rotationDeg: 0, mark: `P-161${p.mark.toUpperCase()}`, values: { depth: p.depth } },
    {
      type: "route_run", idPrefix: `p161-${p.mark}-run`, levelId: "L1", domain: "pipe", elevationMm: -p.depth / 2,
      system: { id: EQUIPMENT_CONNECTORS_SYSTEM, kind: "sanitary", name: "Drain (P-161 demo)" }, size: { shape: "pipe", nominalMm: 4 * IN, material: "pvc" },
      from: { kind: "part", partId: `p161-${p.mark}`, connectorId: "in" }, points: [pt(p.x - p.reach), pt(p.x - 5)],
    },
  ]);
}

export function showcaseEquipmentConnectorSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((e) => ((e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === EQUIPMENT_CONNECTORS_SYSTEM) || (e.kind === "part" && (e.typeId === FACE.id || e.typeId === STUB.id))).map((e) => e.id);
  return [
    { type: "create_group", groupId: GROUP, name: "P-161 Equipment Connectors", description: "Synthetic equipment; shown only on P-161.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    {
      type: "create_view", viewId: "view-p161-section", name: "Three pits piped at their inlets", viewType: "section",
      crop: { min: { x: 0, y: -5 * FT }, max: { x: 28 * FT, y: 3 * FT } },
      props: { discipline: "plumbing", scale: 24, groupDisplay: { [GROUP]: "show" }, section: { start: pt(-6, -3), end: pt(22, -3), depthMm: 6 * FT, direction: 1 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "P-161", name: "EQUIPMENT CONNECTORS", discipline: "plumbing", group: "Plumbing", sortOrder: 661 },
    { type: "place_viewport", viewportId: "vp-p161-section", sheetId: SHEET, viewId: "view-p161-section", center: { x: 330, y: 300 }, scale: 24 },
    {
      type: "create_text_note", itemId: "note-p161-equipment-connectors", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: EQUIPMENT PIPED AT ITS OWN INLET (SECTION BELOW)", bold: true }] },
        { runs: measuredRuns`Three synthetic pits from the left: ${PIT_DEPTH} deep, the same type ${SHALLOW_DEPTH} deep with its inlet still halfway down, and one with its inlet on a ${STUB_LENGTH} stub.` },
        { runs: [{ text: "The connector check lists an inlet that is outside its pit, points along its wall or faces into it. One outside can't be piped. Synthetic pipe and equipment, not a design." }] },
      ],
    },
  ];
}
