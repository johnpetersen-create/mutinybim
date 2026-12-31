// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, builtinPartType, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { FP_MINIMUM } from "../fp-minimum";

// FP-611 (#419): the library's generic heads, and an older head given an inlet, joined to a synthetic wet main away from the campus.
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_700_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
export const SPRINKLER_HEADS_SYSTEM = "sys-fp611";
const GROUP = "group-fp611";
const SHEET = "sheet-fp611";
const pipe = (inches: number) => ({ shape: "pipe", nominalMm: inches * 25.4, material: "black_steel", spec: "sch40" }) as const;
const wet = { type: "route_run", levelId: "L1", domain: "pipe", elevationMm: 10 * FT, system: { id: SPRINKLER_HEADS_SYSTEM, kind: "fire_protection_wet", name: "Synthetic heads (FP-611)" } } as const;

const OLD_TYPE = "fp611-older-head";
/** A head as people drew them before the library had one: a body, and nothing a pipe can join. */
const OLD: PartTypeDefinition = {
  familyName: "Older sprinkler head", typeName: "Pendent", category: "pipe_accessory", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1" }, connectors: [], geometry: [{ kind: "cylinder", center: [0, 0, 28], axis: "z", radius: 14, height: 56 }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 1.4, units: "paper" }],
};
const withInlet = fpDeviceType({ ...OLD, connectors: [{ id: "inlet", label: "Sprinkler inlet", domain: "pipe", systemKind: "fire_protection_wet", flowDirection: "in", role: "load", shape: "round", diameter: 12.7, position: [0, 0, 56], direction: [0, 0, 1] }] }, "sprinkler");

const HEADS = [
  { mark: "SP-1", typeId: "builtin:fp-sprinkler-pendent@1", x: 3, z: 9, name: "pendent" },
  { mark: "SP-2", typeId: "builtin:fp-sprinkler-upright@1", x: 9, z: 11, name: "upright" },
  { mark: "SP-3", typeId: "builtin:fp-sprinkler-sidewall@1", x: 15, z: 10, name: "sidewall" },
  { mark: "SP-4", typeId: OLD_TYPE, x: 21, z: 9, name: "older head" },
] as const;

export function showcaseSprinklerHeads(): readonly Command[] {
  const definitionOf = (id: string) => {
    const entry = id === OLD_TYPE ? OLD : builtinPartType(id)?.definition;
    if (!entry) throw new Error(`FP-611: the library has no ${id}`);
    return entry;
  };
  return [
    { ...wet, idPrefix: "fp611-main", size: pipe(2), points: [at(0, 0), at(24, 0)] },
    ...HEADS.map((h): Command => ({ type: "place_part", partId: `fp611-${h.mark}`, mark: h.mark, typeId: h.typeId, partType: definitionOf(h.typeId), levelId: "L1", position: at(h.x, 4), offsetMm: h.z * FT, discipline: "fire_protection" })),
    // SP-4 stands where it was placed, and only its type changes.
    { type: "save_part_types", label: "Add an inlet to the older head", preserveInstanceParams: true, types: [{ typeId: OLD_TYPE, definition: withInlet }] },
    ...HEADS.map((h): Command => ({ ...wet, idPrefix: `fp611-${h.mark}-arm`, size: pipe(1), from: { kind: "run_branch", segmentId: "fp611-main-s1" },
      points: h.name === "sidewall" ? [at(h.x, 0)] : [at(h.x, 0), at(h.x, 4)], to: { kind: "part", partId: `fp611-${h.mark}`, connectorId: "inlet" } })),
  ];
}

export function showcaseSprinklerHeadsSheet(model: ModelState): readonly Command[] {
  const pieces = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === SPRINKLER_HEADS_SYSTEM);
  for (const { mark } of HEADS) {
    const part = model.elements[`fp611-${mark}`];
    if (part?.kind !== "part" || !part.links?.inlet) throw new Error(`FP-611: ${mark} should be joined to its branch`);
  }
  return [
    { type: "create_group", groupId: GROUP, name: "FP-611 sprinkler heads", description: "Separate synthetic heads and pipe; shown only on FP-611.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: [...pieces.map((e) => e.id), ...HEADS.map((h) => `fp611-${h.mark}`)] },
    { type: "create_view", viewId: "plan-fp611", name: "Heads on a wet main", viewType: "floor_plan", crop: { min: at(-1, -1.5), max: at(25, 6) },
      props: { level: "Level 1", discipline: "fire_protection", scale: 32, viewTopMm: 12 * FT, groupDisplay: { [GROUP]: "show" } } },
    // In front of the main, looking at the heads.
    { type: "create_view", viewId: "section-fp611", name: "Pendent, upright, sidewall, older pendent", viewType: "section", crop: { min: { x: 0, y: 8.2 * FT }, max: { x: 26 * FT, y: 12 * FT } },
      props: { scale: 32, discipline: "fire_protection", groupDisplay: { [GROUP]: "show" }, section: { start: at(-1, -1.5), end: at(25, -1.5), depthMm: 8 * FT, direction: 1, referencingViewId: "plan-fp611", showInDisciplines: [] } } },
    { type: "create_view", viewId: "list-fp611", name: "Heads on the synthetic main", viewType: "schedule",
      props: { discipline: "fire_protection", formSchedule: { kind: FP_MINIMUM.kind, elementId: SPRINKLER_HEADS_SYSTEM, template: builtinFormTemplate(FP_MINIMUM.kind), textSizeMm: 2.5 } } },
    { type: "create_sheet", sheetId: SHEET, number: "FP-611", name: "SPRINKLER HEAD INLETS", discipline: "fire_protection", group: "Fire protection", titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-fp611-plan", sheetId: SHEET, viewId: "plan-fp611", center: { x: 165, y: 55 }, scale: 32 },
    { type: "place_viewport", viewportId: "vp-fp611-section", sheetId: SHEET, viewId: "section-fp611", center: { x: 165, y: 136 }, scale: 32 },
    { type: "place_viewport", viewportId: "vp-fp611-list", sheetId: SHEET, viewId: "list-fp611", center: { x: 165, y: 196 }, title: "none" },
    { type: "create_text_note", itemId: "note-fp611", ownerId: SHEET, at: { x: 28, y: 232 }, width: 285, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A 1 in. BRANCH JOINED TO THE 1/2 in. INLET OF EACH HEAD", bold: true }] },
        { runs: [{ text: "SP-1 to SP-3 are the library's generic heads. SP-4 was drawn without a port and got its inlet where it stood. The list reads each head from its stored connection. No head states a rating, so none has a flow." }] },
        { runs: [{ text: "Generic shapes on synthetic pipe. Spacing, coverage, listing and hydraulics are not checked." }] },
      ] },
  ];
}
