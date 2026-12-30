// SPDX-License-Identifier: Apache-2.0
import { asElementId, builtinPartType, elementsOfKind, frameShiftMm, insertPartOnRun, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { acceptCleanoutsCommand, proposeCleanouts } from "@permitzip/bim-pack-plumbing";
import { SHOWCASE_LAV_UNDERMOUNT, SHOWCASE_WC_COMMERCIAL } from "./showcase-parts";

const IN = 25.4;
const FT = 304.8;
// Far outside the campus, east of the P-106 vent risers.
const X0 = 318_000;
const Y0 = 274_000;
const pt = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

export const CLEANOUT_SANITARY_SYSTEM = "sys-p112-sanitary";
export const CLEANOUT_VENT_SYSTEM = "sys-p112-vent";
export const CLEANOUT_SHEET = "sheet-p112";
export const CLEANOUT_PLAN = "view-p112-cleanouts";
export const CLEANOUT_WC = "p112-wc";
export const CLEANOUT_LAV = "p112-lav";
export const CLEANOUT_TUB = "p112-bt";
export const CLEANOUT_MANHOLE = "p112-mh";
/** The cleanouts the proposer put in: at the tub drain's bend and at the sewer junction. */
export const CLEANOUT_ID_PREFIX = "p112-co";
export const CLEANOUT_TRIM_SYSTEM = "sys-p112-cutback";
/** The demo's systems: hide them on the building's own risers. */
export const CLEANOUT_SYSTEMS: readonly string[] = [CLEANOUT_SANITARY_SYSTEM, CLEANOUT_VENT_SYSTEM, CLEANOUT_TRIM_SYSTEM];

const SANITARY = { id: CLEANOUT_SANITARY_SYSTEM, kind: "sanitary" as const, name: "Sanitary (cleanouts)" };
const VENT = { id: CLEANOUT_VENT_SYSTEM, kind: "vent" as const, name: "Vent (cleanouts)" };
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
/** Keep the tub outlet within 24 inches of the weir, including the bore below centre line. */
const DRAIN_MM = Math.round(-22 * IN);

/** A built-in bathtub: its 1-1/2" waste and overflow drop through the floor to a trap under it, concealed in the floor. */
const BATHTUB: PartTypeDefinition = {
  familyName: "Bathtub",
  typeName: "Alcove 60 x 30",
  category: "plumbing_fixture",
  description: "Showcase bathtub for the cleanout sheet: its trap is under the floor, so it is no cleanout equivalent (VPC/IPC 708.1.6).",
  typeParams: [
    { name: "dfu", label: "DFU", kind: "number", unit: "none" },
    { name: "rim_height", label: "Flood-level rim height", kind: "length", unit: "mm", min: 0 },
  ],
  typeValues: { dfu: 2, rim_height: 500 },
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.5 * IN, flow: 2, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, { param: "rim_height", scale: 0.5 }], size: [1524, 762, { param: "rim_height" }] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1524, 762] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};
export const SHOWCASE_BATHTUB_TYPE = { id: "showcase:bathtub-alcove@1", definition: BATHTUB } as const;

const starter = (id: string): PartTypeDefinition => {
  const t = builtinPartType(id);
  if (!t) throw new Error(`showcase: missing built-in part type ${id}`);
  return t.definition;
};

/**
 * P-112: a water closet, a lavatory and a bathtub on Level 1 drain to an existing sewer manhole through a 3" PVC
 * building drain that turns three times. The lavatory's 1-1/2" trap arm turns twice; the tub's 1-1/2" drain turns
 * once and is vented just past the turn. Each fixture has its own vent through the roof. Synthetic, on its own
 * systems, far outside the campus and hidden in every other view. This step draws it; `showcaseCleanoutProposal`
 * puts in the cleanouts the code asks for, as `plumbing.proposeCleanouts` does.
 */
export function showcaseCleanoutRuns(model: ModelState): readonly Command[] {
  const roof = frameShiftMm(model.elements, "ROOF", "L1") + Math.round(FT);
  const manhole = "builtin:plumbing-sanitary-manhole-existing@1";
  const up = (at: { x: number; y: number }) => ({ ...at, elevationMm: roof });
  return [
    // The existing manhole, its inlet 2 ft west of its centre at the drain's height.
    { type: "place_part", partId: CLEANOUT_MANHOLE, typeId: manhole, partType: starter(manhole), levelId: "L1", position: pt(24, -14), offsetMm: DRAIN_MM, rotationDeg: 0, mark: "MH-P112" },
    // The Showcase's flushometer closet (its type is the restrooms'), its waste 1 ft in front of its centre.
    { type: "place_part", partId: CLEANOUT_WC, typeId: SHOWCASE_WC_COMMERCIAL.id, levelId: "L1", position: { x: pt(0, 0).x, y: pt(0, 0).y - 305 }, offsetMm: 0, rotationDeg: 0, mark: "WC-P112" },
    { type: "set_element_values", elementIds: [CLEANOUT_WC], values: { "plumbing_gas.cleanout_access": "integral_trap", "plumbing_gas.cleanout_first_turn_mm": 10 * FT } },
    // The building drain: 10 ft south, 10 ft east, 4 ft south, 10 ft east, into the manhole. Its bends are 10, 20 and 24 ft from the closet.
    { type: "route_run", idPrefix: "p112-bd", levelId: "L1", domain: "pipe", size: pvc(3), elevationMm: DRAIN_MM, system: SANITARY, from: { kind: "part", partId: CLEANOUT_WC, connectorId: "w" }, points: [pt(0, 0), pt(0, -10), pt(10, -10), pt(10, -14), pt(20, -14)], to: { kind: "part", partId: CLEANOUT_MANHOLE, connectorId: "in" } },
    // The closet's vent: off the top of its drain 2 ft from it, up through the roof.
    { type: "route_run", idPrefix: "p112-wc-vent", levelId: "L1", domain: "pipe", size: pvc(2), elevationMm: roof, system: VENT, points: [pt(0, -2)], from: { kind: "run_branch", segmentId: "p112-bd-s2", face: "top" } },
    // The Showcase's undermount lavatory (its type is the restrooms'), its waste over the trap, and its 1-1/2" trap arm:
    // 4 ft east, 2 ft south, 4 ft east into the side of the building drain.
    { type: "place_part", partId: CLEANOUT_LAV, typeId: SHOWCASE_LAV_UNDERMOUNT.id, levelId: "L1", position: { x: pt(-8, -4).x, y: pt(-8, -4).y - 315 }, offsetMm: 0, rotationDeg: 0, mark: "L-P112" },
    { type: "set_element_values", elementIds: [CLEANOUT_LAV], values: { "plumbing_gas.cleanout_access": "removable_trap", "plumbing_gas.cleanout_first_turn_mm": 4 * FT } },
    { type: "route_run", idPrefix: "p112-lav-arm", levelId: "L1", domain: "pipe", size: pvc(1.5), elevationMm: DRAIN_MM, system: SANITARY, from: { kind: "part", partId: CLEANOUT_LAV, connectorId: "w" }, points: [pt(-8, -4), pt(-4, -4), pt(-4, -6), pt(0, -6)], to: { kind: "run_branch", segmentId: "p112-bd-s2" } },
    { type: "route_run", idPrefix: "p112-lav-vent", levelId: "L1", domain: "pipe", size: pvc(1.5), elevationMm: roof, system: VENT, from: { kind: "part", partId: CLEANOUT_LAV, connectorId: "v" }, points: [up({ x: pt(-8, -4).x, y: pt(-8, -4).y - 315 + 50 })] },
    // The tub, its drain 2 ft east, then 7 ft south into the building drain.
    { type: "place_part", partId: CLEANOUT_TUB, typeId: SHOWCASE_BATHTUB_TYPE.id, partType: BATHTUB, levelId: "L1", position: pt(5, -3), offsetMm: 0, rotationDeg: 0, mark: "BT-P112" },
    { type: "route_run", idPrefix: "p112-bt-drain", fittings: { drain_turn_vh: { family: "dwv.fixture_p_trap" } }, levelId: "L1", domain: "pipe", size: pvc(1.5), elevationMm: DRAIN_MM, system: SANITARY, from: { kind: "part", partId: CLEANOUT_TUB, connectorId: "w" }, points: [pt(5, -3), pt(7, -3), pt(7, -10)], to: { kind: "run_branch", segmentId: "p112-bd-s3" } },
  ];
}

/** The tub's vent: off the top of its drain 3 ft past the turn (5 ft from the trap, inside IPC Table 909.1's 6 ft), up through the roof. Run after `showcaseCleanoutRuns`. */
export function showcaseCleanoutTubVent(model: ModelState): readonly Command[] {
  const roof = frameShiftMm(model.elements, "ROOF", "L1") + Math.round(FT);
  const leg = elementsOfKind(model.elements, "run_segment").find((s) => s.id.startsWith("p112-bt-drain") && Math.abs(s.start.x - s.end.x) < 1 && Math.abs(s.start.y - s.end.y) > FT);
  if (!leg) throw new Error("showcase: P-112 tub drain has no leg south");
  return [{ type: "route_run", idPrefix: "p112-bt-vent", levelId: "L1", domain: "pipe", size: pvc(1.5), elevationMm: roof, system: VENT, points: [pt(7, -6)], from: { kind: "run_branch", segmentId: leg.id, face: "top" } }];
}

/**
 * The cleanouts the project's code asks for (IPC 2021 here, as the VPC 2021 builds on it), proposed and put in line
 * as `plumbing.proposeCleanouts(ctx, { system, apply: true })` does: one past the tub drain's turn (the tub's trap is
 * concealed) and one at the sewer junction (708.1.3: the closet never serves it). The closet's integral trap serves the
 * building drain's three turns and the lavatory's removable trap its own two (708.1.6, 708.1.4). Run after the vent.
 */
export function showcaseCleanoutProposal(model: ModelState): readonly Command[] {
  const pipes = elementsOfKind(model.elements, "run_segment").filter((s) => s.systemId === CLEANOUT_SANITARY_SYSTEM).map((s) => s.id);
  const answer = proposeCleanouts(model, { roomIds: pipes });
  if ("refused" in answer) throw new Error(`showcase: P-112 cleanouts: ${answer.refused}`);
  const command = acceptCleanoutsCommand(model, answer.ghosts, { idPrefix: CLEANOUT_ID_PREFIX });
  if (typeof command === "string") throw new Error(`showcase: P-112 cleanouts: ${command}`);
  return [command];
}

/** A separate capped drain above the fixtures. Keep the cap and inline part joined on the grade. */
export function showcaseCutbackRun(): Command {
  return { type: "route_run", idPrefix: "p112-trim", domain: "pipe", levelId: "L1",
    size: { shape: "pipe", nominalMm: 4 * IN, material: "cast_iron" },
    system: { id: CLEANOUT_TRIM_SYSTEM, name: "Cleanout cutback", kind: "sanitary" },
    points: [pt(10, 1), pt(26, 1)], elevationMm: DRAIN_MM, slopeInPerFt: 0.125, flow: "against_points", capEnd: true };
}

export function showcaseCutback(model: ModelState): readonly Command[] {
  const partDefinitionId = "builtin:plumbing-cleanout-inline@1";
  const plan = insertPartOnRun(model, {
    runId: asElementId("p112-trim-s1"), atMm: 14 * FT, partDefinitionId, partType: starter(partDefinitionId),
    idPrefix: "p112-inline", mark: "CO-TRIM",
  });
  if ("refused" in plan) throw new Error(plan.refused);
  return [...plan, { type: "trim_extend_runs", mode: "axis", primaryId: "p112-trim-s1",
    end: "end", byMm: -2 * FT, carryToCapId: "p112-trim-f1" }];
}

/** The sheet, its plan and its note, with every piece kept to that plan. Run after `showcaseCleanoutProposal`. */
export function showcaseCleanoutSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p112-cleanouts";
  const ids = Object.values(model.elements)
    .filter((el) => /^p112-/.test(el.id) && (el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "part"))
    .map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-112 Cleanouts", description: "Fixtures, drains, vents and the cleanouts the code asks for, shown only on P-112.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: CLEANOUT_PLAN,
      name: "Cleanouts and cleanout equivalents",
      viewType: "floor_plan",
      crop: { min: pt(-11, -17), max: pt(28, 3) },
      props: { level: "Level 1", discipline: "plumbing", scale: 24, viewBottomMm: Math.round(-3 * FT), viewDepthMm: Math.round(1 * FT), showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId: CLEANOUT_SHEET, number: "P-112", name: "CLEANOUTS AND CLEANOUT EQUIVALENTS", discipline: "plumbing", group: "Plumbing", sortOrder: 612 },
    { type: "place_viewport", viewportId: "vp-p112-cleanouts", sheetId: CLEANOUT_SHEET, viewId: CLEANOUT_PLAN, center: { x: 420, y: 360 }, scale: 24 },
    {
      type: "create_text_note",
      itemId: "note-p112-cleanouts",
      ownerId: CLEANOUT_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: CLEANOUTS WHERE THE CODE ASKS FOR THEM (VPC/IPC 2021 708; PLAN BELOW)", bold: true }] },
        { runs: [{ text: "WC-P112 drains to manhole MH-P112 on a 3\" PVC building drain that turns three times, 10, 20 and 24 ft from the closet. L-P112's 1-1/2\" trap arm turns twice; BT-P112's 1-1/2\" drain turns once, 2 ft from the tub. Each change of direction over 45 degrees needs a cleanout, and one cleanout serves the changes in the 40 ft after it (708.1.4)." }] },
        { runs: [{ text: "This example assumes removable access without disturbing concealed piping (708.1.6). The WC and lavatory have explicit first-turn access at 10 and 4 ft respectively. The 40 ft interval starts at each first turn. Confirm the lavatory P-trap joints and size (708.1.5 Exception 1). The concealed tub trap provides no access." }] },
        { runs: [{ text: "plumbing.proposeCleanouts proposed two cleanouts, exactly what the cleanout-required-missing check flagged: past the tub drain's turn, and at the sewer junction, where a water closet never counts (708.1.3). Both went in line in PVC, matching the drain. Each keeps 18\" clear in front of its plug (708.1.10), straight up from it; anything solid there is a clearance finding." }] },
        { runs: [{ text: "The tub's cleanout sits between its trap and its vent. The venting checks read through it, so the tub stays vented. A base-of-stack cleanout is asked for only under IPC 2015 and earlier (708.3.4), and an upper-end cleanout only under the UPC (707.4); the project's code basis decides. Example: cleanout-equivalents." }] },
        { runs: [{ text: "The separate 4-inch drain at upper right was shortened 2 feet along its grade. CO-TRIM, its short pipe pieces and the cap moved together." }] },
      ],
    },
  ];
}
