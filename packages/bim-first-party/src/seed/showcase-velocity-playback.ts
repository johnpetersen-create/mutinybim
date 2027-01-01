// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { velocityPlaybackCommand } from "@permitzip/bim-pack-thermal";

const plans = ["plan-m715-low", "plan-m715-high"];
const sheetId = "sheet-m715";
export function velocityPlans(): Command[] {
  return [
    { type: "create_sheet", sheetId, number: "M-715", name: "VELOCITY PLAYBACK (SYNTHETIC)", discipline: "mechanical", group: "Mechanical", sortOrder: 715 },
    { type: "create_text_note", itemId: "note-joint-placement", ownerId: sheetId, at: { x: 536, y: 77 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Joint options    joint-placement searches supply and thermostat sites for review." }] }] },
    { type: "create_text_note", itemId: "note-thermostat-sites", ownerId: sheetId, at: { x: 536, y: 43 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Thermostat sites    thermostat-sites tests hot and cold bias at proposed mounts." }] }] },
    { type: "create_text_note", itemId: "note-room-mesh", ownerId: sheetId, at: { x: 58, y: 26 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Room mesh    Inspect diagonal walls, furniture and cell cuts with room-mesh before a CFD study." }] }] },
    { type: "create_text_note", itemId: "note-diffuser-jets", ownerId: sheetId, at: { x: 536, y: 26 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Mixed air    Check jambs on angled walls in room-exchange withOpenings and withAirLoops." }] }] },
    { type: "create_text_note", itemId: "note-occupied-air-speed", ownerId: sheetId, at: { x: 297, y: 43 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Occupied seats    occupied-air-speed checks all frames on the lower velocity plan." }] }] },
    { type: "create_text_note", itemId: "note-seat-radiation", ownerId: sheetId, at: { x: 297, y: 77 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Room CFD in 3D    Run room-study for 1–48 min. Review turbulence, zone humidity and solar gains before release." }] }] },
    { type: "create_text_note", itemId: "note-room-boundaries", ownerId: sheetId, at: { x: 297, y: 26 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "EnergyPlus    Match room-boundaries node times. Review mixed outdoor air in room-exchange." }] }] },
    { type: "create_text_note", itemId: "note-cfd-mesh-check", ownerId: sheetId, at: { x: 58, y: 43 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Time steps    Review Courant and refinement checks in room-study before release. See cfd-mesh-check." }] }] },
    { type: "create_text_note", itemId: "note-supply-layouts", ownerId: sheetId, at: { x: 58, y: 60 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Supply options    supply-layouts checks air speeds and temperatures at each seat." }] }] },
    { type: "create_text_note", itemId: "note-room-exchange", ownerId: sheetId, at: { x: 58, y: 77 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Two-way heat    Review room-exchange or link isolated rooms with interzone-exchange. Sample vectors." }] }] },
    ...plans.map((viewId, i): Command => ({
      type: "create_view", viewId, viewType: "floor_plan", name: i ? "Reception upper samples" : "Reception lower samples",
      props: { level: "Level 1", scale: 24, discipline: "architecture", showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "opening_tags", "space_labels"] },
      crop: { min: { x: 5200, y: -2240 }, max: { x: 10650, y: 8880 } },
    })),
    { type: "create_text_note", itemId: "note-return-sites", ownerId: sheetId, at: { x: 297, y: 60 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Return options    return-sites compares tracer removal across grille locations." }] }] },
    { type: "create_text_note", itemId: "note-sensor-coverage", ownerId: sheetId, at: { x: 536, y: 60 }, width: 228, textSize: 2.8,
      paragraphs: [{ runs: [{ text: "Sensor layout    sensor-coverage finds sites within both CO2 and humidity limits." }] }] },
  ];
}

/** Two print selections of a small manufactured vector field. No solver results. */
export function velocitySheet(m: ModelState): Command[] {
  const frames = [0, 0.5, 1, 1.5, 2, 3, 4].map(seconds => ({
    seconds,
    vectors: Array.from({ length: 144 }, (_, i): [number, number, number] | null => {
      if (i % 72 === 26) return null;
      const a = seconds * Math.PI / 2 + Math.floor(i / 6) / 4;
      return [0.2 * Math.cos(a), 0.2 * Math.sin(a), i < 72 ? 0.06 : -0.06];
    }),
  }));
  return plans.flatMap((viewId, i): Command[] => [
    velocityPlaybackCommand(m, viewId, {
      spaceId: "sp-103", solver: "Synthetic sample", runId: "demo", ranAt: "2026-01-01T00:00:00Z",
      grid: { x0Mm: 5900, y0Mm: 355, dxMm: 800, dyMm: 710, nx: 6, ny: 12, zMm: [900, 1800] },
      frames, unit: "m/s", printLayer: i, printFrame: 0,
    }),
    { type: "place_viewport", viewportId: "vp-" + viewId, sheetId, viewId, center: { x: 245 + i * 300, y: 315 }, scale: 24 },
  ]);
}
