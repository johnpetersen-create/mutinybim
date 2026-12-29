// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";

export const AIR_SYSTEM = "p146-air";
export const AIR_SHEET = "sheet-p146";
const groupId = "group-p146";
// Keep the whole loop outside the 61 m equipment search around G-917.
const at = (x: number, y: number) => ({ x: 740000 + x, y: 220000 + y });
const pipe = { type: "route_run", levelId: "L1", domain: "pipe", system: { id: AIR_SYSTEM, kind: "compressed_air", name: "Shop air (P-146)" },
  size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, insulation: null } as const;

/** A separate one-cycle system. The closing elbow and hosted tees matter to the pressure walk. */
export function airRing(): readonly Command[] {
  const tap = (id: string, segmentId: string, x: number, y: number, to: number): Command => ({
    ...pipe, idPrefix: "p146-" + id, from: { kind: "run_branch", segmentId }, points: [at(x, y), at(x, to)],
  });
  return [
    { ...pipe, idPrefix: "p146-ring", elevationMm: 2800,
      points: [at(0, 0), at(10000, 0), at(10000, 8000), at(0, 8000), at(0, 500)] },
    { type: "trim_extend_runs", mode: "corner", primaryId: "p146-ring-s1", targetIds: ["p146-ring-s4"], idPrefix: "p146-close" },
    tap("feed", "p146-ring-s1", 5000, 0, -2000),
    tap("west", "p146-ring-s3", 2500, 8000, 10000),
    tap("east", "p146-ring-s3", 7500, 8000, 10000),
  ];
}

export function airRingSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter(el =>
    (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === AIR_SYSTEM).map(el => el.id);
  return [
    { type: "create_group", groupId, name: "Compressed air ring on P-146", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    { type: "create_sheet", sheetId: AIR_SHEET, number: "P-146", name: "COMPRESSED AIR RING", discipline: "plumbing",
      group: "Plumbing", sortOrder: 746, titleBlock: "ansi_b_mutinybim" },
    { type: "create_view", viewId: "view-p146", name: "Shop air ring", viewType: "floor_plan",
      crop: { min: at(-2000, -3500), max: at(12000, 11500) },
      props: { level: "Level 1", discipline: "plumbing", scale: 75, viewDepthMm: 3500, showLineCodes: true, groupDisplay: { [groupId]: "show" } } },
    { type: "place_viewport", viewportId: "vp-p146", viewId: "view-p146", sheetId: AIR_SHEET, center: { x: 125, y: 122 }, scale: 75 },
    { type: "create_text_note", ownerId: AIR_SHEET, itemId: "note-p146", at: { x: 229, y: 40 }, width: 103, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "ONE RING, TWO CONCURRENT LOADS", bold: true }] },
        { runs: [{ text: "The single feed enters the long side at its midpoint. Two lateral pipes on the opposite side draw air simultaneously." }] },
        { runs: [{ text: "Run compressed-air-loop to test these example conditions on the pictured loop. The source is 100 psig. West draws 20 SCFM and east draws 35 SCFM at 20 °C and 101.325 kPa absolute." }] },
        { runs: [{ text: "Use plumbing.compressedAirLoop on system p146-air with the actual pipe bore, roughness and loss coefficients for each span. Compare the gauge pressure at both ends with the required pressure." }] },
        { runs: [{ text: "Steady dry air only. Check valves, regulators, moisture, leaks and compressor capacity separately." }] },
      ] },
  ];
}
