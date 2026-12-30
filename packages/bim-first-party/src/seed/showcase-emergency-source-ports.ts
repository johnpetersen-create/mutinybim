// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, partConnector, type Command, type ModelState } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * E-162 (#355): conduit from a generator to a transfer switch and on to a transformer, joined at each connection.
 * Synthetic, in its own group, shown only on E-162. It shows what joins what, not a checked fire pump feed.
 */
export const EMERGENCY_SOURCE_PORTS = { sheetId: "sheet-e162", viewId: "view-e162-plan", groupId: "group-e162", gen: "e162-gen", ats: "e162-ats", xfmr: "e162-xfmr" } as const;
const { sheetId, viewId, groupId, gen, ats, xfmr } = EMERGENCY_SOURCE_PORTS;
const at = (x: number, y: number) => ({ x: 540_000 + x, y: 600_000 + y });
const SYSTEM = { id: "sys-e162-emergency", kind: "power" as const, name: "Sample emergency power (E-162)" };

const place = (partId: string, typeId: string, mark: string, x: number, y: number, rotationDeg: number): Command => {
  const partType = builtinPartType(typeId);
  if (!partType) throw new Error(`Showcase E-162: ${typeId} isn't in the library`);
  return { type: "place_part", partId, typeId, partType: partType.definition, levelId: "L1", position: at(x, y), offsetMm: 0, rotationDeg, mark, values: { panel_name: mark } };
};

export function showcaseEmergencySourcePorts(): readonly Command[] {
  return [
    place(gen, "builtin:generator-150kw-480@2", "GEN-E162", 0, 0, 0),
    place(ats, "builtin:ats-400-480@2", "ATS-E162", 4600, 2400, 90),
    place(xfmr, "builtin:transformer-75kva@2", "T-E162", 7200, 4600, 90),
  ];
}

/** Both conduits, once the parts stand in the model: every end is read from them. */
export function showcaseEmergencySourceRuns(model: ModelState): readonly Command[] {
  const spot = (id: string, port: string) => {
    const part = model.elements[id], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    const c = part?.kind === "part" && type?.kind === "part_type" ? partConnector(part, type, port) : null;
    if (!c) throw new Error(`Showcase E-162: ${id} has no ${port}`);
    return c.position;
  };
  const run = (idPrefix: string, from: string, out: string, to: string, into: string, elevationMm: number): Command => ({
    type: "route_run", idPrefix, levelId: "L1", domain: "conduit", system: SYSTEM, size: { shape: "conduit", tradeSizeMm: 50.8, conduitType: "emt" }, elevationMm,
    points: [{ x: spot(to, into).x, y: spot(from, out).y }],
    from: { kind: "part", partId: from, connectorId: out }, to: { kind: "part", partId: to, connectorId: into },
  });
  return [run("e162-gen-ats", gen, "output", ats, "emergency", 3000), run("e162-ats-xfmr", ats, "load", xfmr, "primary", 3400)];
}

export function showcaseEmergencySourceSheet(model: ModelState): readonly Command[] {
  const state = (id: string, port: string) => {
    const part = model.elements[id];
    return part?.kind === "part" && part.links?.[port] ? "Joined" : "Open";
  };
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("e162-")).map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "E-162 Emergency source connections", description: "Synthetic gear shown only on E-162.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view", viewId, name: "Generator to transformer", viewType: "floor_plan", crop: { min: at(-1900, -1000), max: at(8000, 6000) },
      props: { level: "Level 1", scale: 48, discipline: "electrical", groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId, number: "E-162", name: "EMERGENCY SOURCE CONNECTIONS", discipline: "electrical", group: "Electrical", sortOrder: 162, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-e162-plan", sheetId, viewId, center: { x: 122, y: 120 }, scale: 48 },
    showcaseTable(sheetId, "note-e162-ends", 2.4, 230, 40, 115, "CONNECTIONS, READ FROM THE MODEL", [
      "Connection | Conduit",
      `Generator output | ${state(gen, "output")}`,
      `Transfer switch, normal | ${state(ats, "normal")}`,
      `Transfer switch, emergency | ${state(ats, "emergency")}`,
      `Transfer switch, load | ${state(ats, "load")}`,
      `Transformer primary | ${state(xfmr, "primary")}`,
      `Transformer secondary | ${state(xfmr, "secondary")}`,
      "Code rules for a fire pump feed | Not checked",
    ]),
  ];
}
