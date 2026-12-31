// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

const FT = 304.8;
const IN = 25.4;
const pt = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) });
// Far outside the campus, east of P-155 / P-151.
const X0 = 338_000;
const Y0 = 290_000;

export const DRAIN_OUTFALL_SHEET = "sheet-p156";
export const DRAIN_OUTFALL_PLAN_VIEW = "view-p156-drain-outfall-plan";
export const DRAIN_OUTFALL_RISER_VIEW = "view-p156-drain-outfall-riser";
export const DRAIN_OUTFALL_SYSTEM = "sys-p156-condensate";
const DRAIN_OUTFALL_GROUP = "group-p156-drain-outfall";

const AHU_TYPE_ID = "p156-ahu-condensate";
const PUMP_TYPE_ID = "p156-condensate-pump-quarter-in";
const OUTFALL_TYPE_ID = "builtin:plumbing-drain-outfall@1";

const SYSTEM = { id: DRAIN_OUTFALL_SYSTEM, kind: "condensate" as const, name: "P-156 Condensate Drain" };
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });

function ahuType(): PartTypeDefinition {
  return {
    familyName: "Air handling unit",
    typeName: "P-156 condensate demo",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      { id: "condensate", label: "Primary condensate", domain: "pipe", systemKind: "condensate", flowDirection: "out", position: [20 * IN, 0, 12 * IN], direction: [1, 0, 0], shape: "round", diameter: 0.75 * IN },
    ],
    geometry: [{ kind: "box", center: [0, 0, 12 * IN], size: [40 * IN, 20 * IN, 24 * IN] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [40 * IN, 20 * IN] }],
    tagFields: ["mark"],
    source: { kind: "script" },
  };
}

function smallPumpType(): PartTypeDefinition {
  return {
    familyName: "Condensate pump",
    typeName: "1/4 in. inlet demo",
    category: "pipe_accessory",
    typeParams: [{ name: "accessory_role", label: "Accessory role", kind: "text" }],
    typeValues: { accessory_role: "condensate_pump" },
    instanceParams: [],
    connectors: [
      { id: "in", label: "Pump inlet", domain: "pipe", systemKind: "condensate", flowDirection: "in", position: [-5 * IN, 0, 3 * IN], direction: [-1, 0, 0], shape: "round", diameter: 0.25 * IN },
      { id: "out", label: "Pumped discharge", domain: "pipe", systemKind: "condensate", flowDirection: "out", position: [0, 0, 6 * IN], direction: [0, 0, 1], shape: "round", diameter: 0.75 * IN },
    ],
    geometry: [{ kind: "box", center: [0, 0, 3 * IN], size: [10 * IN, 6 * IN, 6 * IN] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [10 * IN, 6 * IN] }],
    tagFields: ["mark"],
    source: { kind: "script" },
  };
}

/**
 * P-156 (#1122): AHU on Level 2 drains 3/4" primary condensate by gravity into
 * a 1/4"-inlet condensate pump, lifts discharge across levels via connect_into
 * into a Level 1 vertical stack, and exits through a point-of-connection drain
 * outfall terminal (`builtin:plumbing-drain-outfall@1`, `to_storm`).
 */
export function showcaseDrainOutfallRuns(): readonly Command[] {
  const outfallDef = builtinPartType(OUTFALL_TYPE_ID)?.definition;
  if (!outfallDef) throw new Error(`showcase: missing ${OUTFALL_TYPE_ID}`);
  return [
    { type: "save_part_types", label: "P-156 condensate demo parts", types: [{ typeId: AHU_TYPE_ID, definition: ahuType() }, { typeId: PUMP_TYPE_ID, definition: smallPumpType() }] },
    {
      type: "place_part",
      partId: "p156-poc-1",
      typeId: OUTFALL_TYPE_ID,
      partType: outfallDef,
      levelId: "L1",
      position: pt(30, 6),
      offsetMm: 2 * FT,
      rotationDeg: 0,
      mark: "POC-1",
      values: { outfall_destination: "to_storm", outfall_label: "EX. STORM" },
    },
    {
      type: "route_run",
      idPrefix: "p156-stack",
      levelId: "L1",
      domain: "pipe",
      size: pvc(1.5),
      system: SYSTEM,
      elevationMm: 18 * FT,
      slopeInPerFt: 0.25,
      points: [pt(14, 6), { ...pt(14, 6), elevationMm: 2 * FT }, pt(26, 6)],
      to: { kind: "part", partId: "p156-poc-1", connectorId: "in" },
    },
    { type: "trim_extend_runs", mode: "axis", primaryId: "p156-stack-s1", end: "start", byMm: 0, cap: true, idPrefix: "p156-stack-cap" },
    { type: "place_part", partId: "p156-ahu-2", typeId: AHU_TYPE_ID, levelId: "L2", position: pt(0, 0), offsetMm: 1.5 * FT, rotationDeg: 0, mark: "AHU-2" },
    { type: "place_part", partId: "p156-cp-2", typeId: PUMP_TYPE_ID, levelId: "L2", position: pt(6, 0), offsetMm: 1 * FT, rotationDeg: 0, mark: "CP-2" },
    {
      type: "route_run",
      idPrefix: "p156-primary",
      levelId: "L2",
      domain: "pipe",
      size: pvc(0.75),
      system: SYSTEM,
      slopeInPerFt: 0.25,
      from: { kind: "part", partId: "p156-ahu-2", connectorId: "condensate" },
      to: { kind: "part", partId: "p156-cp-2", connectorId: "in" },
      points: [{ ...pt(4, 0), elevationMm: 15 * IN }],
    },
    {
      type: "connect_into",
      idPrefix: "p156-lift",
      from: [{ elementId: "p156-cp-2", port: "out" }],
      into: "p156-stack-s1",
    },
    {
      type: "route_run",
      idPrefix: "p156-transfer",
      levelId: "L1",
      domain: "pipe",
      size: pvc(1.5),
      system: SYSTEM,
      elevationMm: 9 * FT,
      slopeInPerFt: 0.25,
      flow: "against_points",
      from: { kind: "run_branch", segmentId: "p156-stack-s2" },
      capEnd: true,
      points: [pt(14, 6), pt(14, -4)],
    },
  ];
}

export function showcaseDrainOutfallSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting") && /^p156-/.test(el.id))
    .map((el) => el.id);
  const otherCondensate = Object.values(model.elements)
    .filter((el) => el.kind === "mep_system" && el.systemKind === "condensate" && el.id !== DRAIN_OUTFALL_SYSTEM)
    .map((el) => el.id);
  return [
    { type: "create_group", groupId: DRAIN_OUTFALL_GROUP, name: "P-156 Drain Outfall & Pumped Condensate", description: "Pumped condensate routed across levels into a stack and terminating at a storm outfall terminal; shown only on P-156.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: DRAIN_OUTFALL_GROUP },
    { type: "create_sheet", sheetId: DRAIN_OUTFALL_SHEET, number: "P-156", name: "DRAIN OUTFALL & PUMPED CONDENSATE", discipline: "plumbing", group: "Plumbing", sortOrder: 656 },
    {
      type: "create_view",
      viewId: DRAIN_OUTFALL_PLAN_VIEW,
      name: "P-156 Condensate Drain & Outfall Plan",
      viewType: "floor_plan",
      crop: { min: pt(-4, -8), max: pt(34, 12) },
      props: { level: "Level 1", discipline: "general", scale: 48, groupDisplay: { [DRAIN_OUTFALL_GROUP]: "show" } },
    },
    {
      type: "create_view",
      viewId: DRAIN_OUTFALL_RISER_VIEW,
      name: "P-156 Condensate Riser to Storm Outfall",
      viewType: "detail",
      props: { discipline: "plumbing", diagram: { kind: "plumbing_riser", hints: { systemKinds: ["condensate"], hidden: otherCondensate } } },
    },
    {
      type: "create_text_note",
      itemId: "note-p156-drain-outfall",
      ownerId: DRAIN_OUTFALL_SHEET,
      at: { x: 45, y: 120 },
      width: 340,
      paragraphs: [
        { runs: [{ text: "PUMPED CONDENSATE TO STORM OUTFALL TERMINAL (ISSUE #1122)", bold: true }] },
        { runs: [{ text: "AHU-2 on Level 2 drains 3/4\" primary condensate by gravity into CP-2's 1/4\" pump inlet (allowed as an indirect/pump-inlet connection while pipe-to-pipe drain reductions stay refused)." }] },
        { runs: [{ text: "CP-2's 3/4\" lifted discharge joins the Level 1 stack across levels via routes.connectInto, and the 1-1/2\" main terminates on drain outfall terminal POC-1 (builtin:plumbing-drain-outfall@1, outfall_destination: to_storm) so the riser prints TO STORM — EX. STORM (POC-1) with zero open pipe ends." }] },
        { runs: [{ text: "The 1-1/2\" sloped transfer branch off the stack (flow: against_points, height: 9'-0\") anchors the far upstream end at 9'-0\" and slides the stack tee down by slope × run; RouteHandle exposes startHeight and endHeight directly. Example: pumped-condensate-outfall." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-p156-plan", sheetId: DRAIN_OUTFALL_SHEET, viewId: DRAIN_OUTFALL_PLAN_VIEW, center: { x: 245, y: 420 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p156-riser", sheetId: DRAIN_OUTFALL_SHEET, viewId: DRAIN_OUTFALL_RISER_VIEW, center: { x: 560, y: 360 } },
  ];
}
