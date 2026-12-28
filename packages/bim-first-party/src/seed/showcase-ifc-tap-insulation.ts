// SPDX-License-Identifier: Apache-2.0
import { IFC_INSULATION_SHELL_FIELD, type Command, type ModelState, type RunFitting } from "@permitzip/bim-kernel";

/**
 * G-939 (#2332): how an insulated conical tap's insulation leaves in an IFC file.
 *
 * Two bare 24 x 16 supply trunks, each with an 8 in round takeoff out of its side through a conical tap, the takeoff
 * wrapped in 1 1/2 in insulation. On the north trunk the tap's insulation is written as a closed shell: the cone and its
 * collar offset normally to their own surfaces, between the tap's own trim planes. The south trunk carries a 2 in wrap
 * of its own, which the file writes as one continuous tube with no cutout where the tap leaves it, so that tap's
 * insulation keeps its thickness and material with no shape, and the export says why on a line of its own.
 *
 * Nothing on the sheet is typed in: each block reads `{ifc_insulation_shell}` on its tap from the model at print, the
 * same reason the IFC export writes and `ifc.fittingInsulation` returns. Take the wrap off the south trunk (or put one
 * on the north trunk) and the blocks change at the next print. Synthetic, on its own system and hidden group.
 */
export const IFC_TAP_INSULATION_SHEET = "sheet-g939-ifc-tap-insulation";
export const IFC_TAP_INSULATION_PLAN = "view-g939-ifc-tap-insulation-plan";
export const IFC_TAP_INSULATION_GROUP = "group-g939-ifc-tap-insulation";
export const IFC_TAP_INSULATION_SYSTEM = "sys-g939-ifc-tap-insulation";
export const IFC_TAP_INSULATION_SHELL_BLOCK = "block-g939-tap-shell";
export const IFC_TAP_INSULATION_REASON_BLOCK = "block-g939-tap-reason";
/** The trunks: the north one bare, the south one wrapped. */
export const IFC_TAP_INSULATION_BARE_TRUNK = "g939-bare-s1";
export const IFC_TAP_INSULATION_WRAPPED_TRUNK = "g939-wrapped-s1";

const FT = 304.8;
const IN = 25.4;
/** Far east, north of G-938. */
export const IFC_TAP_INSULATION_ORIGIN = { x: 760_000, y: 480_000 } as const;
const at = (x: number, y: number) => ({ x: IFC_TAP_INSULATION_ORIGIN.x + x * FT, y: IFC_TAP_INSULATION_ORIGIN.y + y * FT });
const ELEVATION = 10 * FT;

const system = { id: IFC_TAP_INSULATION_SYSTEM, kind: "supply_air" as const, name: "Supply Air (G-939 demo)" };
const trunk = { shape: "rect" as const, width: 24 * IN, height: 16 * IN };
const takeoff = { shape: "round" as const, diameter: 8 * IN };
const wrap = (inches: number) => ({ kind: "wrap" as const, thicknessMm: inches * IN, material: "Fiberglass duct wrap" });
const duct = { type: "route_run" as const, levelId: "L1", domain: "duct" as const, system, fittings: { branch_round: { family: "duct.tap.conical" } } };

/** The two trunks and their wrapped takeoffs. */
export const showcaseIfcTapInsulationRuns = (): readonly Command[] => [
  { ...duct, idPrefix: "g939-bare", size: trunk, insulation: null, elevationMm: ELEVATION, points: [at(0, 0), at(20, 0)] },
  { ...duct, idPrefix: "g939-bare-t", size: takeoff, insulation: wrap(1.5), from: { kind: "run_branch", segmentId: IFC_TAP_INSULATION_BARE_TRUNK }, points: [at(8, 0), at(8, 6)] },
  { ...duct, idPrefix: "g939-wrapped", size: trunk, insulation: wrap(2), elevationMm: ELEVATION, points: [at(0, -12), at(20, -12)] },
  { ...duct, idPrefix: "g939-wrapped-t", size: takeoff, insulation: wrap(1.5), from: { kind: "run_branch", segmentId: IFC_TAP_INSULATION_WRAPPED_TRUNK }, points: [at(8, -12), at(8, -6)] },
];

/** The conical tap on a trunk, found after routing. */
export function ifcTapInsulationTap(model: ModelState, trunkId: string): RunFitting | undefined {
  const host = model.elements[trunkId];
  if (host?.kind !== "run_segment") return undefined;
  return host.branches.map((id) => model.elements[id]).find((el): el is RunFitting => el?.kind === "run_fitting" && el.fittingType === "tap");
}

/** The sheet: a plan of both trunks and a live block per tap. Run after `showcaseIfcTapInsulationRuns`. */
export function showcaseIfcTapInsulationSheet(model: ModelState): readonly Command[] {
  const bareTap = ifcTapInsulationTap(model, IFC_TAP_INSULATION_BARE_TRUNK);
  const wrappedTap = ifcTapInsulationTap(model, IFC_TAP_INSULATION_WRAPPED_TRUNK);
  if (!bareTap || !wrappedTap) throw new Error("showcase G-939: a takeoff did not seat a tap on its trunk");
  const ids = Object.values(model.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === IFC_TAP_INSULATION_SYSTEM).map((el) => el.id);
  const min = at(-3, -16), max = at(23, 9);
  const block = (itemId: string, subjectId: string, title: string, y: number): Command => ({
    type: "add_field_block", itemId, sheetId: IFC_TAP_INSULATION_SHEET, at: { x: 450, y }, textSize: 2.8,
    block: { title, subjectId, template: `{${IFC_INSULATION_SHELL_FIELD}}` },
  });
  return [
    { type: "create_group", groupId: IFC_TAP_INSULATION_GROUP, name: "G-939 Conical Tap Insulation", description: "Two supply trunks with wrapped conical takeoffs on G-939; not part of the building's air systems.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: IFC_TAP_INSULATION_GROUP },
    {
      type: "create_view", viewId: IFC_TAP_INSULATION_PLAN, name: "Conical tap insulation, Level 1", viewType: "floor_plan",
      crop: { min, max }, props: { level: "Level 1", discipline: "mechanical", scale: 24, detailLevel: "fine" },
    },
    { type: "create_sheet", sheetId: IFC_TAP_INSULATION_SHEET, number: "G-939", name: "IFC EXPORT: CONICAL TAP INSULATION", discipline: "general", group: "IFC", sortOrder: 939.5 },
    { type: "place_viewport", viewportId: "vp-g939-ifc-tap-insulation", sheetId: IFC_TAP_INSULATION_SHEET, viewId: IFC_TAP_INSULATION_PLAN, center: { x: 230, y: 300 } },
    block(IFC_TAP_INSULATION_SHELL_BLOCK, bareTap.id, "NORTH TAKEOFF, BARE TRUNK", 150),
    block(IFC_TAP_INSULATION_REASON_BLOCK, wrappedTap.id, "SOUTH TAKEOFF, WRAPPED TRUNK", 250),
    {
      type: "create_text_note", itemId: "note-g939-ifc-tap-insulation", ownerId: IFC_TAP_INSULATION_SHEET, at: { x: 450, y: 60 }, width: 170, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "INSULATION ON A CONICAL TAP IN THE IFC FILE", bold: true }] },
        { runs: [{ text: "Both takeoffs carry duct wrap. The live blocks give its thickness. The file writes a tap's insulation as a closed shell when it seats on a flat face of a bare rectangular trunk: the cone and its collar offset square to their own surfaces, between the tap's own trim planes." }] },
        { runs: [{ text: "Otherwise the covering keeps its thickness and material with no shape, and the export says why for that tap. The blocks below read the same answer from the model at each print. A script reads it with ifc.fittingInsulation." }] },
      ],
    },
  ];
}
