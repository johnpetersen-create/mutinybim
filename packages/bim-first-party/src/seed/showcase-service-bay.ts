// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { playable, STEEL, PANEL, type Piece } from "./showcase-playable-parts";

const box = (id: string, plan: Piece["plan"], z: Piece["z"], material = STEEL): Piece => ({ id, plan, z, material });
const axis = { at: { x: 0, y: 0, z: 0 }, along: "z" } as const;

export function serviceLift() {
  return playable("Two post lift", [{ name: "raise", kind: "length", label: "Travel", unit: "mm", default: 0, min: 0, max: 2400 }], [
    box("left", [-1490, -160, -1300, 160], [0, 3200], PANEL),
    box("right", [1300, -160, 1490, 160], [0, 3200], PANEL),
    box("pad", [-1300, -1550, 1300, 1550], [0, 140]),
    box("button", [1490, -120, 1550, 120], [1040, 1210], "architecture.brushed_stainless"),
  ], [{ id: "platform", name: "Lift platform", piece: "pad", joint: { kind: "prismatic", axis, value: { formula: "raise" } } }],
  [{ id: "call", name: "Lift", trigger: "use", seconds: 4, states: [{ name: "Low", action: "Lower", values: { raise: 0 } }, { name: "High", action: "Raise", values: { raise: 2400 } }] }]);
}

export function rackTruck() {
  return playable("Rack truck", [], [
    ...[-1, 1].flatMap((side, i) => [-1, 1].map((end, j) => box(`tire_${i}_${j}`, [side * 790 - 110, end * 1210 - 270, side * 790 + 110, end * 1210 + 270], [140, 680]))),
    box("bed", [-920, -2030, 920, 2030], [620, 1050], PANEL),
    box("cab", [-820, -1100, 820, 480], [1050, 1710], "architecture.brushed_stainless"),
    box("glass", [-835, -1020, 835, 380], [1150, 1590]),
    box("rack", [-910, -860, 910, 340], [1710, 1800]),
  ], [], []);
}

export function overheadHoist() {
  return playable("Bay hoist", [{ name: "drop", kind: "length", label: "Drop", unit: "mm", default: 0, min: 0, max: 2400 }], [
    box("support", [-2200, -100, -2000, 100], [0, 4200], PANEL),
    box("track", [-2200, -100, 600, 100], [4050, 4250]),
    box("head", [-320, -150, 320, 150], [3600, 3910], PANEL),
    box("switch", [-2260, -90, -2200, 90], [1040, 1210], "architecture.brushed_stainless"),
  ], [{ id: "block", name: "Hoist block", piece: "head", joint: { kind: "prismatic", axis, value: { formula: "-drop" } } }],
  [{ id: "lower", name: "Hoist", trigger: "use", seconds: 4, states: [{ name: "High", action: "Raise", values: { drop: 0 } }, { name: "Low", action: "Lower", values: { drop: 2400 } }] }]);
}

/** Geometry only. A 3,000 mm soffit leaves the 1,800 mm rack 1,200 mm of travel. */
export function serviceBaySheet(): Command[] {
  const groupId = "group-service-bay", sheetId = "sheet-service-bay", viewId = "view-service-bay";
  const position = { x: 620000, y: 980000 };
  const parts = [
    ["bay-lift", "LIFT", serviceLift()],
    ["bay-truck", "TRUCK", rackTruck()],
    ["bay-hoist", "HOIST", overheadHoist()],
    ["bay-beam", "BEAM", playable("Cross beam", [], [box("beam", [-1900, -880, 1900, -680], [3000, 3180])], [], [])],
  ] as const;
  return [
    { type: "create_group", groupId, name: "G-499 Service bay", defaultVisibility: "hide" },
    { type: "create_element", elementId: "bay-floor", levelId: "L1", kind: "slab", placement: { kind: "area", outline: ([[-5500, -6500], [5500, -6500], [5500, 6500], [-5500, 6500]] as const).map(([x, y]) => ({ x: position.x + x, y: position.y + y })) }, size: { thicknessMm: 150 } },
    ...parts.map(([partId, mark, partType]): Command => ({ type: "place_part", partId, typeId: `${partId}-type`, levelId: "L1", position, partType, mark })),
    { type: "set_element_values", elementIds: ["bay-truck"], values: { "use.rides_on": "bay-lift", "use.rides_piece": "platform" } },
    { type: "assign_elements_to_group", groupId, ids: ["bay-floor", ...parts.map(([id]) => id)] },
    { type: "create_3d_view", viewId, name: "Service bay, walk", projection: "perspective", showCropBox: false,
      camera: { eye: { x: position.x + 4500, y: position.y - 4050, z: 2200 }, target: { ...position, z: 1550 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 53, orthoHeightMm: 7000 },
      cropBox: { center: { ...position, z: 2600 }, halfSize: { x: 6000, y: 7000, z: 3000 }, rotationDeg: 0 } },
    { type: "set_view_properties", viewId, props: { discipline: "architecture", groupDisplay: { [groupId]: "show" }, visualStyle: "realistic", detailLevel: "fine" } },
    { type: "create_sheet", sheetId, number: "G-499", name: "SERVICE BAY", discipline: "general", group: "Coordination", sortOrder: 8499, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-service-bay", sheetId, viewId, center: { x: 170, y: 125 }, scale: 64 },
    { type: "create_text_note", itemId: "note-service-bay", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "In Service bay, walk, face a lift post and press E. The rack meets the beam after 1,200 mm. Press again to lower. Start the hoist at the tall post at the same time as the lift and each travels 900 mm. Geometry only. No lifting capacity is implied." }] }] },
  ];
}
