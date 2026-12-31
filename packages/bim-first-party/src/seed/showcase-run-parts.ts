// SPDX-License-Identifier: Apache-2.0
import { asElementId, builtinPartType, insertPartOnRun, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * P-147: parts that go on a run, and what a plan says about them. A 4 in. RPZ
 * and hangers on a water service, a return with its balancing valve on its own
 * system, a pull box in a conduit, and roof overflow through a parapet. The
 * script examples it names build the same things.
 */
export const RUN_PARTS_SHEET = "sheet-p147";
export const RUN_PARTS_PLAN = "view-p147";
export const RUN_PARTS_SERVICE = "p147-cw-s1";
export const RUN_PARTS_BOOSTER = "p147-booster";
export const RUN_PARTS_NOTE = "note-p147-plan";
/** A plumbing plan leaves conduit out, so the feeder has a plan of its own trade. */
export const RUN_PARTS_POWER_PLAN = "view-p147-power";
export const RUN_PARTS_GROUP = "group-p147";
const LEVEL = "L1";
// Keep clear of the G-917 floor footprint and the air ring search on P-146.
const at = (x: number, y: number) => ({ x: 740_000 + x, y: 120_000 + y });
const size = (inches: number) => ({ shape: "pipe", nominalMm: Math.round(inches * 254) / 10, material: "copper" }) as const;

const COLD = { id: "p147-cold", kind: "domestic_cold_water", name: "Cold water (P-147)" } as const;
const HOT = { id: "p147-hot", kind: "domestic_hot_water", name: "Hot water (P-147)" } as const;
const RETURN = { id: "p147-return", kind: "domestic_hot_water_return", name: "Hot water return (P-147)" } as const;
const FEEDER = { id: "p147-feeder", kind: "power", name: "Feeder (P-147)" } as const;
const STORM = { id: "p147-overflow", kind: "storm", name: "Overflow storm (P-147)" } as const;

/** Kept off the building's own risers, as the other study systems are. */
export const RUN_PARTS_WATER_SYSTEMS: readonly string[] = [COLD.id, HOT.id, RETURN.id];
export const RUN_PARTS_STORM_SYSTEM = STORM.id;

/** The families only this study places, so the building's legend leaves them out. */
export const RUN_PARTS_FAMILIES: readonly string[] = ["Roof scupper, through wall", "Downspout nozzle, overflow", "Pipe hanger, clevis", "Trapeze hanger, strut and rods", "Domestic water booster pump"];

const SCUPPER = "builtin:roof-scupper-overflow@1";
const NOZZLE = "builtin:overflow-downspout-nozzle@2";
const CLEVIS = "builtin:hanger-clevis-4@1";
const TRAPEZE = "builtin:hanger-trapeze-24@1";
const BOOSTER = "builtin:plumbing-booster-pump@1";

function library(typeId: string): { readonly typeId: string; readonly partType: PartTypeDefinition } {
  const entry = builtinPartType(typeId);
  if (!entry) throw new Error(`Showcase P-147 needs ${typeId}`);
  return { typeId, partType: entry.definition };
}

export function showcaseRunPartsPipes(): readonly Command[] {
  const pipe = { type: "route_run", levelId: LEVEL, domain: "pipe", insulation: null } as const;
  const wall = "p147-parapet-1";
  const through = (id: string, typeId: string, mark: string, x: number, offsetMm: number): Command => ({
    type: "place_part", partId: id, ...library(typeId), levelId: LEVEL, position: at(x, 8125), offsetMm, rotationDeg: 0, mark,
    values: { wall_depth: 250 }, host: { kind: "wall_face", elementId: wall, stationMm: x, side: 1 },
  });
  return [
    { ...pipe, idPrefix: "p147-cw", size: size(4), system: COLD, elevationMm: 2700, points: [at(0, 0), at(12_000, 0)] },
    // Drawn as part of the supply, then given its own system.
    { ...pipe, idPrefix: "p147-hw", size: size(1.5), system: HOT, elevationMm: 2700, points: [at(0, 1600), at(12_000, 1600)] },
    { ...pipe, idPrefix: "p147-hwr", size: size(0.75), system: HOT, from: { kind: "run_branch", segmentId: "p147-hw-s1" }, points: [at(9000, 1600), at(9000, 3200), at(0, 3200)] },
    { type: "route_run", idPrefix: "p147-cd", levelId: LEVEL, domain: "conduit", size: { shape: "conduit", tradeSizeMm: 50.8, conduitType: "emt" }, system: FEEDER, elevationMm: 3000, points: [at(0, -3000), at(12_000, -3000)] },
    { type: "create_elements", idPrefix: "p147-parapet", levelId: LEVEL, points: [at(0, 8000), at(6000, 8000)], kind: "wall", size: { thicknessMm: 250, heightMm: 1100 } },
    through("p147-scupper", SCUPPER, "OS-1", 1500, 150),
    { type: "create_hosted", elementId: "p147-scupper-opening", kind: "opening", hostId: wall, s: 1500, side: 1, openingType: "opening", values: { "opening.sill_mm": 147 }, size: { heightMm: 158.4, widthMm: 310.8 } },
    through("p147-nozzle", NOZZLE, "DN-1", 4500, 500),
    { type: "create_hosted", elementId: "p147-nozzle-opening", kind: "opening", hostId: wall, s: 4500, side: 1, openingType: "opening", values: { "opening.shape": "round", "opening.sill_mm": 443.2 }, size: { heightMm: 113.6, widthMm: 113.6 } },
    { ...pipe, idPrefix: "p147-leader", size: { ...size(4), material: "cast_iron" }, system: STORM, to: { kind: "part", partId: asElementId("p147-nozzle"), connectorId: "in" }, points: [at(4500, 6200), at(4500, 7875)] },
    { type: "place_part", partId: RUN_PARTS_BOOSTER, ...library(BOOSTER), levelId: LEVEL, position: at(10_500, 7600), offsetMm: 0, rotationDeg: 0, mark: "BP-9", discipline: "mechanical" },
    { type: "set_part_discipline", elementIds: [RUN_PARTS_BOOSTER], discipline: "plumbing" },
  ];
}

/** What reads the pipes above: the parts put in them, the return's own system, and the sheet. */
export function showcaseRunPartsSheet(model: ModelState): readonly Command[] {
  const insert = (runId: string, atMm: number, partDefinitionId: string, idPrefix: string, mark: string): readonly Command[] => {
    const plan = insertPartOnRun(model, { runId: asElementId(runId), atMm, partDefinitionId, idPrefix, partType: library(partDefinitionId).partType, mark });
    if ("refused" in plan) throw new Error(`Showcase P-147: ${plan.refused}`);
    return plan;
  };
  const takeoff = Object.values(model.elements).find((e) => e.kind === "run_fitting" && e.host?.segmentId === "p147-hw-s1");
  if (!takeoff) throw new Error("Showcase P-147: the return has no takeoff");
  const hanger = (id: string, typeId: string, x: number): readonly Command[] => [
    { type: "place_part", partId: id, ...library(typeId), levelId: LEVEL, position: at(x, 0), offsetMm: typeId === CLEVIS ? 2700 : 2700 - (4.125 * 25.4) / 2, rotationDeg: typeId === CLEVIS ? 0 : 90, values: { rod_length: 600 } },
    { type: "set_run_support", partId: id, segmentId: x < 5000 ? RUN_PARTS_SERVICE : "p147-bfp-cut-s1" },
  ];
  return [
    ...insert(RUN_PARTS_SERVICE, 5000, "builtin:plumbing-rpz-zurn-wilkins-375-4-in-nrs-flanged@1", "p147-bfp", "BFP-9"),
    ...hanger("p147-h1", CLEVIS, 1500), ...hanger("p147-h2", CLEVIS, 3500), ...hanger("p147-h3", TRAPEZE, 8500),
    { type: "set_branch_system", takeoffId: takeoff.id, system: RETURN },
    { type: "place_run_accessory", accessoryId: "p147-cbv", segmentId: "p147-hwr-s2", atMm: 4500, family: "pipe.valve.balancing" },
    ...insert("p147-cd-s1", 6000, "builtin:conduit-pull-box-200@1", "p147-pb", "PB-9"),
  ];
}

export function showcaseRunPartsPrint(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((e) => e.id.startsWith("p147-") && (e.kind === "run_segment" || e.kind === "run_fitting" || e.kind === "part" || e.kind === "wall" || e.kind === "opening")).map((e) => e.id);
  return [
    { type: "create_group", groupId: RUN_PARTS_GROUP, name: "Run parts on P-147", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: RUN_PARTS_GROUP },
    { type: "create_sheet", sheetId: RUN_PARTS_SHEET, number: "P-147", name: "PARTS ON A RUN", discipline: "plumbing", group: "Plumbing", sortOrder: 747, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_view", viewId: RUN_PARTS_PLAN, name: "Parts on a run", viewType: "floor_plan", crop: { min: at(-600, -900), max: at(12_600, 9000) },
      props: {
        level: "Level 1", discipline: "plumbing", scale: 64, viewDepthMm: 3500, showLineCodes: true, detailLevel: "coarse", groupDisplay: { [RUN_PARTS_GROUP]: "show" },
        runLabelMoves: { [RUN_PARTS_SERVICE]: { code: { "0": 6 } } },
      },
    },
    {
      type: "create_view", viewId: RUN_PARTS_POWER_PLAN, name: "Pull box in a feeder", viewType: "floor_plan", crop: { min: at(-600, -3900), max: at(12_600, -2100) },
      props: { level: "Level 1", discipline: "electrical", scale: 64, viewDepthMm: 3500, showLineCodes: true, detailLevel: "coarse", groupDisplay: { [RUN_PARTS_GROUP]: "show" } },
    },
    { type: "create_text_note", itemId: RUN_PARTS_NOTE, ownerId: RUN_PARTS_PLAN, at: at(7200, 6600), width: 60, textSize: 2, paragraphs: [{ runs: [{ text: "RPZ RELIEF OVER A DRAIN" }] }] },
    { type: "place_viewport", viewportId: "vp-p147", viewId: RUN_PARTS_PLAN, sheetId: RUN_PARTS_SHEET, center: { x: 122, y: 110 }, scale: 64 },
    { type: "place_viewport", viewportId: "vp-p147-power", viewId: RUN_PARTS_POWER_PLAN, sheetId: RUN_PARTS_SHEET, center: { x: 122, y: 226 }, scale: 64 },
    {
      type: "create_text_note", itemId: "note-p147", ownerId: RUN_PARTS_SHEET, at: { x: 234, y: 24 }, width: 98, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "PARTS THAT GO ON A RUN", bold: true }] },
        { runs: [{ text: "BFP-9 is an RPZ the size of its service. A size with no device is refused, never swapped. Hangers carry rods of a stated length. Examples: water-service-and-return, hangers-and-pull-box." }] },
        { runs: [{ text: "The return was drawn as hot water, then put on its own system at its takeoff, so it prints HWR. The valve on it is a balancing valve." }] },
        { runs: [{ text: "PB-9 splits the feeder. Conduit has no tee, and its bends count from zero past the box." }] },
        { runs: [{ text: "OS-1 and DN-1 take roof overflow through a parapet. Example: roof-drain-and-scupper." }] },
        { runs: [{ text: "BP-9 was made as mechanical equipment. Set to plumbing, it prints in full here. The first CW is moved along its pipe on this plan only, and the plan's own note prints with it." }] },
        { runs: [{ text: "Not checked: hanger capacity and spacing, box fill, scupper size, overflow height, flashing, or the valve's setting." }] },
      ],
    },
  ];
}
