// SPDX-License-Identifier: Apache-2.0
import { avatarOf, landImport, meshFileBodies, meshFileRecord, type Command, type ModelState } from "@permitzip/bim-kernel";
import { showcaseRiggedFile } from "./showcase-rigged-file";
import { SHOWCASE_SKINS } from "./showcase-skins.recorded";
import { SHOWCASE_BLIND_SHADE } from "./showcase-blind-shade.recorded";

const sheetId = "sheet-g449-skins";
const viewId = "view-g449-skins-3d";
const closeId = "view-g449-skins-close";
const planId = "view-g449-skins-plan";
const groupId = "group-g449-skins";
const origin = { x: 60_000, y: 540_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** The model with the record of the newt's file, brought in as a server brings one in, and the file loaded for every model of this process. */
export function withSkinFiles(model: ModelState): ModelState {
  const { info, bytes } = showcaseRiggedFile();
  const why = meshFileBodies.share(info.digest, bytes);
  if (why) throw new Error(`showcase: the newt's file couldn't be kept (${why})`);
  const landed = landImport(model, [meshFileRecord(info)]);
  if (landed.dropped.length > 0) throw new Error(`showcase: the newt's file didn't land (${JSON.stringify(landed.dropped)})`);
  return landed.model;
}

/** G-449: hoses that bend with the arm they are tied to, a fox to wear, and a newt from a rigged file, away from the building and hidden everywhere but here. */
export function showcaseSkinsSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const floorId = "showcase-skins-floor";
  const midStep = avatarOf(SHOWCASE_SKINS.newt.definition)?.motions?.find((m) => m.when === "walk")?.poses[0]?.values;
  const placed: readonly { id: string; typeId: string; mark: string; x: number; y?: number; rotationDeg: number; values: Record<string, number> }[] = [
    { id: "showcase-skins-arm-down", typeId: SHOWCASE_SKINS.arm.typeId, mark: "ARM-1", x: 0, rotationDeg: 0, values: { lift: 0 } },
    { id: "showcase-skins-arm-up", typeId: SHOWCASE_SKINS.arm.typeId, mark: "ARM-2", x: 2600, rotationDeg: 0, values: { lift: 65 } },
    { id: "showcase-skins-fox", typeId: SHOWCASE_SKINS.fox.typeId, mark: "FOX-1", x: 5000, rotationDeg: -120, values: { tail: 20, gaze: 8 } },
    { id: "showcase-skins-newt", typeId: SHOWCASE_SKINS.newt.typeId, mark: "NEWT-1", x: 2900, y: -780, rotationDeg: 187, values: { ...midStep, look_up: 12 } },
  ];
  return [
    { type: "create_group", groupId, name: "G-449 Surfaces that bend", description: "Synthetic sample; show on its own views only.", defaultVisibility: "hide" },
    // It runs on behind them, so a printed 3D view draws it first.
    { type: "create_element", elementId: floorId, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(-900, -1300), at(6200, -1300), at(6200, 3600), at(-900, 3600)] }, size: { thicknessMm: 150 } },
    { type: "save_part_types", label: "Parts that bend (G-449 demo)", types: [SHOWCASE_SKINS.arm, SHOWCASE_SKINS.fox, SHOWCASE_SKINS.newt] },
    ...placed.map(({ id, typeId, mark, x, y = 0, rotationDeg, values }): Command => ({ type: "place_part", partId: id, typeId, levelId: "L1", position: at(x, y), rotationDeg, mark, values })),
    { type: "assign_elements_to_group", groupId, ids: [floorId, ...placed.map((p) => p.id)] },
    {
      type: "create_3d_view", viewId, name: "Surfaces that bend", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(1500, -6400), z: 2300 }, target: { ...at(2700, 300), z: 1100 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 46, orthoHeightMm: 4000 },
      cropBox: { center: { ...at(2650, 1150), z: 1250 }, halfSize: { x: 3600, y: 2500, z: 1550 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded", detailLevel: "fine" } },
    {
      type: "create_3d_view", viewId: closeId, name: "Hoses at the pivot", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(1500, -1100), z: 1600 }, target: { ...at(2600, 0), z: 1100 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 48, orthoHeightMm: 1500 },
      cropBox: { center: { ...at(2600, 0), z: 1100 }, halfSize: { x: 420, y: 300, z: 460 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: closeId, props: { ...show, visualStyle: "shaded", detailLevel: "fine" } },
    {
      type: "create_view", viewId: planId, name: "Surfaces that bend, plan", viewType: "floor_plan",
      crop: { min: at(-700, -1450), max: at(6100, 1500) }, props: { ...show, level: "Level 1", scale: 64 },
    },
    { type: "create_sheet", sheetId, number: "G-449", name: "SURFACES THAT BEND", discipline: "general", group: "Coordination", sortOrder: 8449, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g449-skins", ownerId: sheetId, at: { x: 22, y: 20 }, width: 318, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC SAMPLE", bold: true }] },
        { runs: [{ text: "ARM-1 and ARM-2 are one part, down and raised. Their hoses are single surfaces that follow the post and the arm at once, so they bend at the pivot and never come apart. FOX-1 is drawn the same way. NEWT-1 is a rigged file: its surface, bones, markings, warts and walk are all the file's. In a 3D walk, face the arm and press E to raise it, or choose the fox or the newt under Avatar. The skins, rigged-character and person script examples make these and a person in work clothes. Copy one to make your own." }] },
      ],
    },
    {
      type: "create_text_note", itemId: "note-g449-blind-shade", ownerId: sheetId, at: { x: 218, y: 212 }, width: 120, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "RECORDED 2D BLIND AND SHADE CHECKS", bold: true }] },
        ...SHOWCASE_BLIND_SHADE.map(([label, result]) => ({ runs: [{ text: `${label}: ${result.verdict.replaceAll("_", " ")} (${result.stop}).` }] })),
        { runs: [{ text: "Run check-blind-shade (checks.blindShade) for the declared section and independent receipt. No model search. Outer-envelope overlap alone does not prove contact." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g449-3d", sheetId, viewId, center: { x: 118, y: 110 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-g449-close", sheetId, viewId: closeId, center: { x: 280, y: 130 }, scale: 10 },
    { type: "place_viewport", viewportId: "vp-g449-plan", sheetId, viewId: planId, center: { x: 118, y: 212 }, scale: 64 },
  ];
}
