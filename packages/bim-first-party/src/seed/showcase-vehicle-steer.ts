// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";

const sheetId = "sheet-g479-vehicle-steer";
const viewId = "view-g479-vehicle-steer";
const groupId = "group-g479-vehicle-steer";
const origin = { x: 120_000, y: 790_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
type Rect = readonly [number, number, number, number];
/** Recorded declared inputs and replayed checks from check-vehicle-steer. The
 * scene depicts the start rectangles, not inferred operational clearance. */
export const VEHICLE_STEER_SHOWCASE = {
  sheetId, viewId, groupId, origin,
  body: [-400, 400, -100, 100] as const,
  cases: [
    { id: "remote-post", rect: [900, 950, 900, 950], verdict: "Clear", turning: "met", clearRange: [0, 1.5707963267948966] },
    { id: "diagonal-post", rect: [245, 255, 245, 255], verdict: "Blocked", turning: "met", clearRange: [0, 0.47870323389973307] },
  ] as const,
};
function rectangle(name: string, rect: Rect, height: number, material: string): PartTypeDefinition {
  const [l, r, b, t] = rect;
  return partDefinition("Declared planar steering", {
    typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [{ kind: "box", center: [(l + r) / 2, (b + t) / 2, height / 2], size: [r - l, t - b, height], material }],
    symbol: [{ kind: "rect", center: [(l + r) / 2, (b + t) / 2], size: [r - l, t - b] }],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-vehicle-steer-1" },
  });
}
export function showcaseVehicleSteerSheet(): readonly Command[] {
  const parts: Command[] = [], ids: string[] = [];
  for (const [i, c] of VEHICLE_STEER_SHOWCASE.cases.entries()) {
    const bodyId = `showcase-steer-body-${i + 1}`, postId = `showcase-steer-${c.id}`;
    const position = at(i * 2100, 0);
    ids.push(bodyId, postId);
    parts.push({ type: "place_part", partId: bodyId, typeId: "showcase-steer-body-type", ...(i === 0 ? { partType: rectangle("Spin body", VEHICLE_STEER_SHOWCASE.body, 250, "electrical.switchgear_ansi61") } : {}), levelId: "L1", position, mark: `STEER-${i + 1}` });
    parts.push({ type: "place_part", partId: postId, typeId: `${postId}-type`, partType: rectangle(c.id, c.rect, 300, "architecture.wood_door"), levelId: "L1", position, mark: c.id.toUpperCase() });
  }
  return [
    { type: "create_group", groupId, name: "G-479 declared steering", description: "Synthetic start-pose boxes and two alternate posts; hidden except on this sheet.", defaultVisibility: "hide" },
    ...parts,
    { type: "assign_elements_to_group", groupId, ids },
    { type: "create_view", viewId, name: "Two declared spins, start poses", viewType: "floor_plan", crop: { min: at(-650, -400), max: at(3350, 1200) }, props: { discipline: "architecture", groupDisplay: { [groupId]: "show" }, level: "Level 1", scale: 20, detailLevel: "medium" } },
    { type: "create_sheet", sheetId, number: "G-479", name: "DECLARED VEHICLE STEERING", discipline: "general", group: "Coordination", sortOrder: 8479, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g479-vehicle-steer", sheetId, viewId, center: { x: 154, y: 135 }, scale: 20 },
    { type: "create_text_note", itemId: "note-g479-vehicle-steer", ownerId: sheetId, at: { x: 22, y: 20 }, width: 254, textSize: 3,
      paragraphs: [
        { runs: [{ text: "DECLARED START POSES: STEER-1 LEFT, STEER-2 RIGHT", bold: true }] },
        { runs: [{ text: `Remote post: Clear. Diagonal post: Blocked during the spin, clear through ${(Math.floor(VEHICLE_STEER_SHOWCASE.cases[1].clearRange[1] * 1000) / 1000).toFixed(3)} s. Turning requirement met in both. Recorded results from the independent checks.vehicleSteer replay.` }] },
        { runs: [{ text: "Run check-vehicle-steer. Declared static rectangles only; not a building, terrain, vertical, load or equipment-safety check." }] },
      ] },
  ];
}
