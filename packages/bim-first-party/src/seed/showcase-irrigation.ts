// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { irrigationPlan, type IrrigationPlan } from "@permitzip/bim-pack-civil";
import { convert } from "@permitzip/bim-units";
import { showcaseTable } from "./showcase-table";

/**
 * C-141 (#220): a lawn with three heads and a planting bed with a drip line, each on its own valve, read by
 * `civil.irrigationPlan`. The third head has no pipe, and the plan says so. Synthetic, in its own group,
 * shown only on C-141. The flows, throws and times are made up.
 */
export const IRRIGATION = { sheetId: "sheet-c139", groupId: "group-c139", viewId: "view-c139-plan", tableId: "note-c139-plan", systemId: "sys-c139-irrigation", lawnId: "c139-lawn", bedId: "c139-bed", heads: ["c139-h1", "c139-h2", "c139-h3"] } as const;
// P-001 filters line samples by system and symbols by family. Keep these sample families distinct from building parts.
export const IRRIGATION_FAMILIES = { supply: "C-141 potable water service", valve: "C-141 irrigation valve", head: "C-141 irrigation head" } as const;
const { sheetId, groupId, viewId, tableId, systemId, lawnId, bedId, heads } = IRRIGATION;
const at = (x: number, y: number) => ({ x: 520_000 + x, y: 560_000 + y });
const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const SYSTEM = { id: systemId, kind: "domestic_cold_water" as const, name: "Irrigation (C-141)" };
const SUPPLY_L_PER_MIN = 20;
const SOURCE = "Made-up figures";

type Port = PartTypeDefinition["connectors"][number];
const port = (id: string, faces: 1 | -1, role: "source" | "load" | "passthrough"): Port => ({
  id, label: id, domain: "pipe", systemKind: SYSTEM.kind, role, position: [50 * faces, 0, 50], direction: [faces, 0, 0], shape: "round", diameter: 25.4, endType: "plumbing_gas.threaded",
  flowDirection: faces === 1 ? "out" : "in",
});
const kind = (familyName: string, typeName: string, sizeMm: number, round: boolean, connectors: Port[]): PartTypeDefinition => ({
  category: "pipe_accessory", familyName, typeName, typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors,
  geometry: [{ kind: "box", center: [0, 0, 50], size: [100, 100, 100] }],
  // Drawn larger than it is, so it can be seen at the sheet's scale.
  symbol: round ? [{ kind: "circle", center: [0, 0], radius: sizeMm / 2, fill: "mask", pen: "medium" }] : [{ kind: "rect", center: [0, 0], size: [sizeMm, sizeMm], fill: "mask", pen: "medium" }],
  source: { kind: "builtin", libraryVersion: "showcase" },
});

export function showcaseIrrigation(): readonly Command[] {
  // A vacuum breaker keeps lawn water out of the drinking water. Which device, and how high it stands, is for the project.
  // The meter is the potable source upstream of the breaker. The irrigation heads are downstream hazards.
  const supply: PartTypeDefinition = {
    ...kind(IRRIGATION_FAMILIES.supply, "Water meter", 600, false, [port("out", 1, "source")]),
    typeParams: [{ name: "default_connection_type", label: "Connection type", kind: "text" }],
    typeValues: { default_connection_type: "MTR" },
  };
  const breaker = kind(IRRIGATION_FAMILIES.valve, "Pressure vacuum breaker", 400, false, [port("in", -1, "passthrough"), port("out", 1, "passthrough")]), valve = kind(IRRIGATION_FAMILIES.valve, "Zone valve", 400, false, [port("in", -1, "passthrough"), port("out", 1, "passthrough")]), head = kind(IRRIGATION_FAMILIES.head, "Head", 350, true, [port("in", -1, "load")]);
  const place = (partId: string, partType: PartTypeDefinition | null, typeId: string, mark: string, x: number, y: number): Command => ({ type: "place_part", partId, mark, typeId, ...(partType ? { partType } : {}), levelId: "L1", position: at(x, y), offsetMm: 0 });
  const pipe = (idPrefix: string, points: readonly (readonly [number, number])[], from?: string): Command => ({
    type: "route_run", idPrefix, levelId: "L1", domain: "pipe", system: SYSTEM, size: { shape: "pipe", nominalMm: 25.4, material: "pvc" }, elevationMm: 50, points: points.map(([x, y]) => at(x, y)),
    ...(from ? { from: { kind: "run_branch" as const, segmentId: from } } : {}),
  });
  const join = (elementId: string, end: "start" | "end", part: string, id: string): Command => ({ type: "connect_runs", a: { elementId, port: end }, b: { elementId: part, port: id } });
  // The watered zone spans the modeled groundcover. Its depth describes the planting surface, not water applied.
  const thicknessMm = 75;
  const planting = (zoneId: string, mark: string, name: string, outline: ReturnType<typeof box>): Command[] => [
    { type: "create_element", kind: "slab", elementId: `${zoneId}-ground`, levelId: "L1", classId: "civil.site_surface", size: { thicknessMm }, placement: { kind: "area", outline }, values: { mark, "material.id": "civil.groundcover" } },
    { type: "create_zone", zoneId, name, purpose: "civil.irrigation_zone", outline: { levelId: "L1", outline, bottomMm: -thicknessMm, topMm: 0 } },
  ];
  return [
    ...planting(lawnId, "LAWN", "Lawn", box(4000, 0, 16_000, 6000)),
    ...planting(bedId, "BED", "Planting bed", box(4000, -4000, 16_000, -2500)),
    place("c139-supply", supply, "c139-type-supply", "IR-S", 0, 3000), place("c139-bf", breaker, "c139-type-breaker", "IR-PVB", 1300, 3000),
    place("c139-v1", valve, "c139-type-valve", "IR-V1", 2500, 3000), place("c139-v2", null, "c139-type-valve", "IR-V2", 2500, -3250),
    place("c139-h1", head, "c139-type-head", "IR-H1", 13_000, 3000), place("c139-h2", null, "c139-type-head", "IR-H2", 8500, 4500), place("c139-h3", null, "c139-type-head", "IR-H3", 6000, 1200),
    pipe("c139-in", [[50, 3000], [1250, 3000]]), join("c139-in-s1", "start", "c139-supply", "out"), join("c139-in-s1", "end", "c139-bf", "in"),
    pipe("c139-main", [[1350, 3000], [2450, 3000]]), join("c139-main-s1", "start", "c139-bf", "out"), join("c139-main-s1", "end", "c139-v1", "in"),
    pipe("c139-lat", [[2550, 3000], [12_950, 3000]]), join("c139-lat-s1", "start", "c139-v1", "out"), join("c139-lat-s1", "end", "c139-h1", "in"),
    pipe("c139-arm", [[6500, 3000], [6500, 4500], [8450, 4500]], "c139-lat-s1"), join("c139-arm-s2", "end", "c139-h2", "in"),
    pipe("c139-feed", [[1900, 3000], [1900, -3250], [2450, -3250]], "c139-main-s1"), join("c139-feed-s2", "end", "c139-v2", "in"),
    pipe("c139-drip", [[2550, -3250], [15_500, -3250]]), join("c139-drip-s1", "start", "c139-v2", "out"),
    { type: "trim_extend_runs", mode: "axis", primaryId: "c139-drip-s1", end: "end", byMm: 0, cap: true, idPrefix: "c139-drip-cap" },
  ];
}

export function readShowcaseIrrigation(model: ModelState): IrrigationPlan {
  const read = irrigationPlan(model, {
    zones: [
      { zoneId: lawnId, valveId: "c139-v1", heads: [{ ids: [...heads], flowLPerMin: 8, radiusMm: 3500, arcDeg: 360, source: SOURCE }], runMinutes: 20, runSource: SOURCE },
      { zoneId: bedId, valveId: "c139-v2", drip: [{ ids: ["c139-drip-s1"], emitterLPerHour: 2, emitterSpacingMm: 300, source: SOURCE }], runMinutes: 45, runSource: SOURCE },
    ],
    supply: { partId: "c139-supply", flowLPerMin: SUPPLY_L_PER_MIN, source: SOURCE }, controller: { stations: 4, windowMinutes: 90, source: SOURCE },
  });
  if ("refused" in read) throw new Error(`Showcase C-141: ${read.refused}`);
  return read;
}

export function showcaseIrrigationSheet(model: ModelState): readonly Command[] {
  const plan = readShowcaseIrrigation(model), units = unitSystemOf(model);
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("c139-") && el.kind !== "part_type").map((el) => el.id);
  const markOf = (id: string): string => { const el = model.elements[id]; return el?.kind === "part" ? el.mark : id; };
  const share = (m2: number, of: { readonly coveredM2: number; readonly uncoveredM2: number } | null): string => (of ? `${Math.round((100 * m2) / (of.coveredM2 + of.uncoveredM2))}%` : "");
  const flow = (v: number | null): string => (v === null ? "Not known" : units === "metric" ? `${v.toFixed(1)} L/min` : `${convert(v, "L/min", "gpm").toFixed(1)} gpm`);
  return [
    { type: "create_group", groupId, name: "C-141 Irrigation plan", description: "Synthetic zones shown only on C-141.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view", viewId, name: "Two irrigation zones", viewType: "floor_plan", crop: { min: at(-800, -4800), max: at(17_000, 6800) },
      props: { level: "Level 1", scale: 96, discipline: "plumbing", groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId, number: "C-141", name: "IRRIGATION PLAN", discipline: "civil", group: "Civil", sortOrder: 141, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c139-plan", sheetId, viewId, center: { x: 184, y: 84 }, scale: 96 },
    showcaseTable(sheetId, tableId, 2.4, 22, 174, 160, "READ FROM THE PIPES", [
      "Zone | Asks for | Runs | Heads and lines | Fed by its valve",
      ...plan.zones.map((z) => `${z.name} | ${flow(z.demandLPerMin)} | ${z.run ? `${z.run.fromMin} to ${z.run.toMin} min` : "Not known"} | ${z.devices.length} | ${z.devices.filter((d) => d.feed === "connected").length}`),
    ]),
    showcaseTable(sheetId, `${tableId}-throw`, 2.4, 190, 174, 155, "SPRAY REACH BY PIPE CONNECTION", [
      "Zone | All heads | Valve connected | Missed by all | Overlap",
      ...plan.zones.flatMap((z) => (z.throw ? [`${z.name} | ${[z.throw.coveredM2, z.throw.valveConnectedM2, z.throw.uncoveredM2, z.throw.overlapM2].map((m2) => m2 === null ? "Unknown" : share(m2, z.throw)).join(" | ")}`] : [])),
    ]),
    showcaseTable(sheetId, `${tableId}-gaps`, 2.4, 190, 200, 155, "TO LOOK AT", [
      "Item | Why",
      ...plan.zones.flatMap((z) => z.devices.filter((d) => d.feed !== "connected").map((d) => `${markOf(d.id)} | ${d.feed === "loose" ? "No pipe joins it" : d.feed}`)),
      ...plan.zones.filter((z) => z.overSupply).map((z) => `${z.name} | All heads and lines need ${flow(z.demandLPerMin)}, above the stated ${flow(SUPPLY_L_PER_MIN)} supply`),
      `Not checked | ${plan.notVerified.join(", ")}`,
    ]),
  ];
}
