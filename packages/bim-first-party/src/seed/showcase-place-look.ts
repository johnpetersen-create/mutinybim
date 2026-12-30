import type { Command, ViewAtmosphere } from "@permitzip/bim-kernel";

const sheetId = "sheet-g450-place-look";
const dayId = "view-g450-walk-day";
const nightId = "view-g450-walk-after-hours";

const FT = 304.8;
const eye = { x: Math.round(27.5 * FT), y: Math.round(2.6 * FT), z: Math.round(5.5 * FT) };
const target = { x: Math.round(23.2 * FT), y: Math.round(18.5 * FT), z: Math.round(4.4 * FT) };

/** The reception, floor to ceiling. */
const cropBox = { center: { x: 7600, y: 4500, z: 1700 }, halfSize: { x: 4500, y: 4750, z: 1800 }, rotationDeg: 0 };

/** G-450: one spot in the reception as an ordinary walk, and as a walk after hours in the dark with fog and a flashlight. */
export function showcasePlaceLookSheet(): Command[] {
  const walk = (viewId: string, name: string, atmosphere: ViewAtmosphere): Command[] => [
    { type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false, cropBox, camera: { eye, target, up: { x: 0, y: 0, z: 1 }, fovDeg: 62, orthoHeightMm: Math.round(18 * FT) } },
    { type: "set_view_properties", viewId, props: { discipline: "architecture", visualStyle: "realistic", detailLevel: "fine", atmosphere } },
  ];
  const settings = (itemId: string, y: number, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId: sheetId, at: { x: 266, y }, width: 74, textSize: 2.8,
    paragraphs: lines.map((text) => ({ runs: [{ text }] })),
  });
  return [
    ...walk(dayId, "Walk, afternoon", { lightingPreset: "afternoon", useSolarTime: true, localTimeHours: 15.5, dayOfYear: 172 }),
    ...walk(nightId, "Walk, after hours", {
      lightingPreset: "night", emitterColorTempK: 2700, emitterDimmer: 0.5, darkness: 0.9, fog: { visibilityMm: 9000, color: "#5b6470" }, flicker: 0.5, flashlight: { on: true, beamDeg: 38, reachMm: 16_000 },
    }),
    { type: "create_sheet", sheetId, number: "G-450", name: "THE LOOK OF A PLACE", discipline: "general", group: "Coordination", sortOrder: 8450, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g450-place-look", ownerId: sheetId, at: { x: 22, y: 20 }, width: 312, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "ONE ROOM, TWO LOOKS", bold: true }] },
        { runs: [{ text: "Open either view in 3D and choose Walk beside the compass. The first is an afternoon in June. After hours, most daylight is gone, fog closes in at 9 m, the lamps are warm and dim and dip now and then, and you carry a flashlight: press 1 to switch it. Lamps never flash more than three times a second, and hold steady for people who ask for less motion. The look is saved on the view, so drawings stay as they are and this sheet prints both alike. The after-hours-walk example sets each number. Run showcase-snapshot to check the guest walk before you save a release in Share." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g450-day", sheetId, viewId: dayId, center: { x: 150, y: 110 }, scale: 64 },
    { type: "place_viewport", viewportId: "vp-g450-after-hours", sheetId, viewId: nightId, center: { x: 150, y: 196 }, scale: 64 },
    settings("note-g450-day-settings", 88, ["Time of day: 3:30 PM, June 21", "Lamps: as built", "Darkness: none", "Fog: none", "Flashlight: none"]),
    settings("note-g450-after-hours-settings", 174, ["Time of day: night", "Lamps: half level, 2700 K, flicker 0.5", "Darkness: 0.9", "Fog: see 9 m", "Flashlight: 38°, reaches 16 m"]),
  ];
}
