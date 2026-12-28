// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";
import { FP_MINIMUM } from "../fp-minimum";

/** FP-601. Three independent synthetic branches on a single wet system. */
export function showcaseFpMinimum(): Command[] {
  const sheetId = "sheet-fp601", groupId = "group-fp601";
  const system = { id: "sys-fp601", kind: "fire_protection_wet", name: "Wet sample" } as const;
  const x = 291000, y = 261000;
  const commands: Command[] = [];
  const ids: string[] = [];
  for (const [i, typeName] of ["Rated sprinkler", "Unrated sprinkler", "Suppression outlet"].entries()) {
    const id = "FP601-" + (i + 1), prefix = "FP601-R" + (i + 1);
    const lineY = y - i * 1000;
    const base: PartTypeDefinition = {
      familyName: "Sample wet outlet", typeName, category: "pipe_accessory", typeParams: [], typeValues: {},
      instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" },
      geometry: [{ kind: "cylinder", center: [0, 0, -25], axis: "z", radius: 20, height: 50 }],
      symbol: [{ kind: "circle", center: [0, 0], radius: 60 }],
      connectors: [{ id: "inlet", label: "Inlet", domain: "pipe", systemKind: system.kind, position: [0, 0, 0],
        direction: [-1, 0, 0], shape: "round", diameter: 25.4, flowDirection: "in", role: "load" }],
    };
    const partType = i === 0
      ? fpDeviceType(base, "sprinkler", measure("k_factor", 5.6, "gpm/psi^0.5"), measure("pressure", 7, "psi"))
      : fpDeviceType(base, i === 1 ? "sprinkler" : "suppression");
    commands.push(
      { type: "route_run", idPrefix: prefix, levelId: "L1", domain: "pipe", system, elevationMm: 2500,
        size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
        points: [{ x, y: lineY }, { x: x + 4000, y: lineY }] },
      { type: "place_part", partId: id, typeId: "fp601-type-" + i, levelId: "L1", mark: id, partType,
        position: { x: x + 4000, y: lineY }, offsetMm: 2500, discipline: "fire_protection" },
      { type: "connect_runs", a: { elementId: prefix + "-s1", port: "end" }, b: { elementId: id, port: "inlet" } },
    );
    ids.push(id, prefix + "-s1");
  }
  return [
    ...commands,
    { type: "create_group", groupId, name: "FP-601 sample wet outlets", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids },
    { type: "create_sheet", sheetId, number: "FP-601", name: "OUTLET MINIMUMS", discipline: "fire_protection",
      group: "Fire protection", titleBlock: "ansi_b_mutinybim" },
    { type: "create_view", viewId: "plan-fp601", name: "Wet outlets", viewType: "floor_plan",
      crop: { min: { x: x - 500, y: y - 2500 }, max: { x: x + 5000, y: y + 500 } },
      props: { level: "Level 1", discipline: "fire_protection", scale: 32, groupDisplay: { [groupId]: "show" } } },
    { type: "place_viewport", viewportId: "vp-fp601-plan", sheetId, viewId: "plan-fp601", center: { x: 165, y: 78 }, scale: 32 },
    { type: "create_view", viewId: "list-fp601", name: "Wet outlet minimums", viewType: "schedule",
      props: { discipline: "fire_protection", formSchedule: { kind: FP_MINIMUM.kind, elementId: system.id,
        template: builtinFormTemplate(FP_MINIMUM.kind), textSizeMm: 2.5 } } },
    { type: "place_viewport", viewportId: "vp-fp601-list", sheetId, viewId: "list-fp601", center: { x: 165, y: 192 }, title: "none" },
    { type: "create_text_note", itemId: "note-fp601", ownerId: sheetId, at: { x: 28, y: 233 }, width: 285, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC WET SYSTEM  /  OUTLETS FP601-1 TO FP601-3, TOP TO BOTTOM", bold: true }] },
        { runs: [{ text: "Change the minimum pressure on FP601-1 to update its flow. FP601-2 lacks a rating. The sprinkler formula does not apply to FP601-3." }] },
      ] },
  ];
}
