// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const cases = [
  { id: "ordinary", family: "pipe.valve.ball", state: null, label: "Ordinary ball valve" },
  { id: "open", family: "pipe.valve.study_ball", state: "open", label: "Study ball valve, open" },
  { id: "closed", family: "pipe.valve.study_gate", state: "closed", label: "Study gate valve, closed" },
] as const;

const groupId = "group-p001-study-valves";
const viewId = "view-p001-study-valves";
const systemId = (id: string) => `sys-p001-valve-${id}`;
export const STUDY_WATER_SYSTEMS = cases.map(({ id }) => systemId(id));

/** Three separate water services in a crop outside the campus. Each carries the same fixture load. */
export function showcaseStudyValves(): readonly Command[] {
  const commands: Command[] = [];
  const ids: string[] = [];
  const x = 276_000;
  const y = 250_000;
  for (const [i, { id, family, state, label }] of cases.entries()) {
    const prefix = `p001-valve-${id}`;
    const system = { id: systemId(id), kind: "domestic_cold_water" as const, name: `P-001 · ${label}` };
    const segmentId = `${prefix}-s1`;
    const accessoryId = `${prefix}-valve`;
    const lineY = y - i * 850;
    commands.push(
      { type: "route_run", idPrefix: prefix, system, levelId: "L1", domain: "pipe", elevationMm: 2700,
        size: { shape: "pipe", material: "copper", nominalMm: 50.8 }, points: [{ x, y: lineY }, { x: x + 4500, y: lineY }] },
      { type: "create_load_point", points: [{ hostId: segmentId, port: "end", mark: `P001-V${i + 1}`, connectionType: "", values: { wsfu_cold: 100, wsfu_total: 100 } }] },
      { type: "set_system_design", systemId: system.id, design: { pipe: { demandCurve: "ashrae_d", supplyPressurePsi: 60, minFixturePressurePsi: 15 } } },
      { type: "place_run_accessory", accessoryId, segmentId, atMm: 2250, family },
    );
    if (state) commands.push({ type: "swap_fitting", fittingId: accessoryId, family, params: { valve_state: state } });
    ids.push(segmentId, accessoryId);
  }
  return [
    ...commands,
    { type: "create_group", groupId, name: "P-001 valve comparison", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    { type: "create_view", viewId, name: "Study valves", viewType: "floor_plan",
      crop: { min: { x: x - 500, y: y - 2250 }, max: { x: x + 5000, y: y + 550 } },
      props: { level: "Level 1", discipline: "plumbing", scale: 64, showLineCodes: false, groupDisplay: { [groupId]: "show" } } },
    { type: "place_viewport", viewportId: "vp-p001-study-valves", sheetId: "sheet-p001", viewId, center: { x: 727, y: 540 }, scale: 64, titleRuleMm: 50 },
    { type: "create_text_note", itemId: "note-p001-study-valves", ownerId: "sheet-p001", at: { x: 680, y: 474 }, width: 95, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WATER PRESSURE / VALVE COMPARISON", bold: true }] },
        { runs: [{ text: "From top: ordinary ball, open study ball, closed study gate. Each service has a 100 WSFU load." }] },
        { runs: [{ text: "Compare the pressure reports. Only the ordinary valve gives a result. The other two require a separate hydraulic study." }] },
      ] },
  ];
}
