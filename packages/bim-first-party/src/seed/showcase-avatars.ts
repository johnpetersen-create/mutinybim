// SPDX-License-Identifier: Apache-2.0
import { avatarOf, builtinPartType, type Command, type ParamValue } from "@permitzip/bim-kernel";
import { AVATAR_PART_TYPE_ID } from "@permitzip/bim-pack-architecture";
import { ladder } from "./showcase-drivable-parts";

const sheetId = "sheet-g442-avatars";
const planId = "view-g442-avatars-plan";
const lineUpId = "view-g442-avatars-3d";
/** Samples, so the building's own schedules leave them out. */
export const EXCLUDE_AVATARS = { path: "group_id", op: "not_equals", value: "group-g442-avatars" } as const;
const groupId = EXCLUDE_AVATARS.value;
const origin = { x: 60_000, y: 360_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** One pose the avatar itself names, so the sheet can't drift from what a walk shows. */
function poseOf(typeId: string, when: string, name: string): Record<string, ParamValue> {
  const pose = avatarOf(builtinPartType(typeId)?.definition ?? {})?.motions?.find((m) => m.when === when)?.poses.find((p) => p.name === name);
  if (!pose) throw new Error(`${typeId} has no ${when} pose ${name}`);
  return pose.values;
}

/** G-442: the built-in avatars as a walk shows them, away from the building and hidden everywhere but here. */
export function showcaseAvatarsSheet(): readonly Command[] {
  const { worker, robot, dragon } = AVATAR_PART_TYPE_ID;
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const figures = [
    { id: "worker", typeId: worker, x: -300, y: 0, mark: "AVATAR-1", values: poseOf(worker, "walk", "Reach") },
    { id: "robot", typeId: robot, x: 1500, y: 600, mark: "AVATAR-2", values: poseOf(robot, "air", "Thrust"), up: 700 },
    { id: "dragon", typeId: dragon, x: 3900, y: 0, mark: "AVATAR-3", values: poseOf(dragon, "still", "Watch") },
    { id: "dragon-flying", typeId: dragon, x: 5200, y: 3600, mark: "AVATAR-4", values: poseOf(dragon, "air", "Downstroke"), up: 1700 },
    { id: "climbing", typeId: worker, x: 100, y: 3400, mark: "AVATAR-5", values: poseOf(worker, "climb", "Left hand up"), up: 620, facing: 0 },
  ].map((figure) => ({ ...figure, id: `showcase-avatar-${figure.id}` }));
  const ladderId = "showcase-avatar-ladder";
  const floorId = "showcase-avatar-floor";
  return [
    { type: "create_group", groupId, name: "G-442 Avatars", description: "Synthetic line-up; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-2500, -3000), at(8500, -3000), at(8500, 6500), at(-2500, 6500)] }, size: { thicknessMm: 150 } },
    ...figures.map(({ id, typeId, x, y, mark, values, up, facing = -90 }): Command => {
      const partType = builtinPartType(typeId)?.definition;
      if (!partType) throw new Error(`The library has no ${typeId}`);
      return { type: "place_part", partId: id, typeId, partType, levelId: "L1", position: at(x, y), rotationDeg: facing, mark, values, ...(up ? { offsetMm: up } : {}) };
    }),
    { type: "place_part", partId: ladderId, typeId: "showcase-avatar-ladder-type", partType: ladder(), levelId: "L1", position: at(540, 3400), mark: "LADDER-3", rotationDeg: 0 },
    { type: "assign_elements_to_group", groupId, ids: [floorId, ladderId, ...figures.map((figure) => figure.id)] },
    {
      type: "create_3d_view", viewId: lineUpId, name: "Avatars", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(700, -8200), z: 2300 }, target: { ...at(2700, 1500), z: 1500 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 42, orthoHeightMm: 5000 },
      cropBox: { center: { ...at(3000, 1750), z: 2000 }, halfSize: { x: 5500, y: 4750, z: 2300 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: lineUpId, props: { ...show, visualStyle: "shaded", detailLevel: "fine" } },
    {
      type: "create_view", viewId: planId, name: "Avatars, plan", viewType: "floor_plan",
      crop: { min: at(-2800, -3300), max: at(8800, 6800) }, props: { ...show, level: "Level 1", scale: 128 },
    },
    { type: "create_sheet", sheetId, number: "G-442", name: "AVATARS TO WEAR IN A WALK", discipline: "general", group: "Coordination", sortOrder: 8442, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g442-avatars", ownerId: sheetId, at: { x: 22, y: 20 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC LINE-UP", bold: true }] },
        { runs: [{ text: "Start a walk in 3D and choose one under Avatar; others in the walk see you in it, with your feet on the floor and a soft shade under them. AVATAR-1 walks, AVATAR-2 flies on its jet pack, AVATAR-3 stands, AVATAR-4 is the same dragon in flight and AVATAR-5 climbs. Each is an ordinary part with bodies and joints, built by the avatars script example. Copy it to make your own person, animal or legend." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g442-3d", sheetId, viewId: lineUpId, center: { x: 118, y: 150 }, scale: 64 },
    { type: "place_viewport", viewportId: "vp-g442-plan", sheetId, viewId: planId, center: { x: 272, y: 150 }, scale: 128 },
  ];
}
