// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, planCopyToLevels, wallFaceFrame, type Command, type CopyToLevels, type CopyToLevelsPlan, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { WALL_COPY_GROUP } from "./showcase-wall-copy";

const FT = 304.8;
const IN = 25.4;
// North of A-1171's crop, on its own crop.
const X0 = 1_171_000;
const Y0 = 1_200_000;
const at = (dx: number, dy: number) => ({ x: Math.round(X0 + dx * FT), y: Math.round(Y0 + dy * FT) });

/** A-1170's group, which A-1170 creates: the building schedules leave it out, and their exclusion list is full. */
export const MOUNTED_WALL_COPY_GROUP = WALL_COPY_GROUP;
export const MOUNTED_WALL_COPY_SHEET = "sheet-a1173-mounted-wall-copy";
export const MOUNTED_WALL_COPY_WALL = "a1173-w-1k-north";
export const MOUNTED_WALL_COPY_DOOR = "a1173-d-1k-1";
/** Three receptacles on the wall's room face: the first two go with the wall, the third stays on Level 1 on purpose. */
export const MOUNTED_WALL_COPY_PARTS = ["a1173-rec-1k-1", "a1173-rec-1k-2", "a1173-rec-1k-3"] as const;
export const MOUNTED_WALL_COPY_VIEWS = { L1: "view-a1173-level-1", L2: "view-a1173-level-2" } as const;
const RECEPTACLE = "builtin:duplex-receptacle@1";
const THICKNESS_MM = Math.round(6 * IN);

/**
 * A-1173 (#2325): a 24 ft wall on Level 1 with a door and three duplex
 * receptacles mounted on its room face at 18 in. One `copy_to_levels` copies
 * the wall, the door and the first two receptacles to Level 2: each
 * receptacle's copy is mounted on the wall's copy at the same station, face
 * and height. The third receptacle is left out on purpose and the copy
 * reports it as a wall-mounted part left behind.
 */
export function showcaseMountedWallCopySource(): readonly Command[] {
  const partType = builtinPartType(RECEPTACLE)?.definition as PartTypeDefinition | undefined;
  if (!partType) throw new Error(`showcase: A-1173 needs the Electrical add-on's ${RECEPTACLE}`);
  const start = at(0, 0);
  const end = at(24, 0);
  const receptacle = (partId: string, mark: string, alongFt: number): Command => {
    const stationMm = Math.round(alongFt * FT);
    const frame = wallFaceFrame({ start, end, thickness: THICKNESS_MM }, stationMm, 1);
    return {
      type: "place_part", partId, typeId: RECEPTACLE, partType, levelId: "L1", position: frame.position, rotationDeg: frame.rotationDeg,
      offsetMm: Math.round(18 * IN), mark, host: { kind: "wall_face", elementId: MOUNTED_WALL_COPY_WALL, stationMm, side: 1 },
    };
  };
  const [r1, r2, r3] = MOUNTED_WALL_COPY_PARTS;
  return [
    {
      type: "create_element", elementId: MOUNTED_WALL_COPY_WALL, kind: "wall", levelId: "L1", label: "1K-N",
      placement: { kind: "line", start, end }, size: { thicknessMm: THICKNESS_MM, heightMm: Math.round(10 * FT) },
    },
    {
      type: "create_hosted", elementId: MOUNTED_WALL_COPY_DOOR, kind: "opening", openingType: "door", hostId: MOUNTED_WALL_COPY_WALL, s: Math.round(4 * FT), side: 1, mark: "1K-D1",
      size: { widthMm: Math.round(36 * IN), heightMm: Math.round(84 * IN) },
    },
    receptacle(r1, "1K-R1", 9),
    receptacle(r2, "1K-R2", 15),
    receptacle(r3, "1K-R3", 21),
  ];
}

/** The copy, and the plan the sheet quotes (the mounted parts and what stays behind). Run after `showcaseMountedWallCopySource`. */
export function showcaseMountedWallCopy(model: ModelState): { readonly commands: readonly Command[]; readonly plan: CopyToLevelsPlan } {
  const [r1, r2] = MOUNTED_WALL_COPY_PARTS;
  const command: CopyToLevels = {
    type: "copy_to_levels", ids: [MOUNTED_WALL_COPY_WALL, MOUNTED_WALL_COPY_DOOR, r1, r2], targets: [{ levelId: "L2", token: "2k" }], fromToken: "1k", marks: "renumber",
  };
  return { commands: [command], plan: planCopyToLevels(model, command) };
}

/** The study into the wall copy group, a plan per level side by side, the sheet and its note. Run after `showcaseMountedWallCopy` and A-1170. */
export function showcaseMountedWallCopySheet(model: ModelState, plan: CopyToLevelsPlan): readonly Command[] {
  const groupId = MOUNTED_WALL_COPY_GROUP;
  const ids = Object.values(model.elements).filter((el) => (el.kind === "wall" || el.kind === "opening" || el.kind === "part") && el.id.startsWith("a1173-")).map((el) => el.id);
  const crop = { min: at(-2, -5), max: at(26, 5) };
  const view = (viewId: string, name: string, level: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop,
    props: { level, discipline: "architecture", scale: 24, groupDisplay: { [groupId]: "show" } },
  });
  const mounted = (plan.copies[0]?.mountedParts ?? [])
    .map((p) => `${p.copyId} on ${p.hostId} at ${(p.stationMm / FT).toFixed(0)}'-0" along, ${(p.offsetMm / IN).toFixed(0)}" above Level 2`).join("; ") || "none";
  const behind = plan.leftBehind.map((l) => `${l.id}: ${l.reason}`).join("; ") || "nothing";
  return [
    { type: "assign_elements_to_group", ids, groupId },
    view(MOUNTED_WALL_COPY_VIEWS.L1, "Wall 1K-N — Level 1 (source)", "Level 1"),
    view(MOUNTED_WALL_COPY_VIEWS.L2, "Wall 2K-N — Level 2 (copied)", "Level 2"),
    { type: "create_sheet", sheetId: MOUNTED_WALL_COPY_SHEET, number: "A-1173", name: "WALL & MOUNTED PART COPY", discipline: "architecture", group: "Architectural", sortOrder: 1173 },
    { type: "place_viewport", viewportId: "vp-a1173-level-1", sheetId: MOUNTED_WALL_COPY_SHEET, viewId: MOUNTED_WALL_COPY_VIEWS.L1, center: { x: 212, y: 316 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-a1173-level-2", sheetId: MOUNTED_WALL_COPY_SHEET, viewId: MOUNTED_WALL_COPY_VIEWS.L2, center: { x: 598, y: 316 }, scale: 24 },
    {
      type: "create_text_note", itemId: "note-a1173-mounted-wall-copy", ownerId: MOUNTED_WALL_COPY_SHEET, at: { x: 45, y: 55 }, width: 620,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WALL & MOUNTED PART COPY (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Left, Level 1: wall 1K-N, 24'-0\" long, with door 1K-D1 and duplex receptacles 1K-R1, 1K-R2 and 1K-R3 on its room face at 18\". Right, Level 2: the wall, the door and receptacles 1K-R1 and 1K-R2, copied in one edit as 2K-N, 2K-D1, 2K-R1 and 2K-R2." }] },
        { runs: [{ text: "A part mounted on a copied wall and chosen with it goes with the wall: its copy is mounted on the wall's copy at the same station, face and height, so it follows that wall when the wall moves." }] },
        { runs: [{ text: `Mounted on the copy, as the copy reports it: ${mounted}.` }] },
        { runs: [{ text: `Left behind, as the copy reports it: ${behind}.` }] },
        { runs: [{ text: "Script: building.copyToLevels, as the copy-wall-with-mounted-parts example does." }] },
      ],
    },
  ];
}
