// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command, type ParamDef, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { CROSS_BUS_SHEET } from "./showcase-cross-bus";

/**
 * E-205: a dwelling unit's 120/208 V single-phase panel LP-U1 serving a
 * 208/230 V air handler AH-U1. The air handler's power connector lists both
 * ratings (connector value `electrical.rated_voltages` = "208/230"), so the
 * 120/208 V panel can serve it (a 230 V-only unit is refused there). Its
 * 20 A MCA is read at the 208 V the panel supplies: 4,160 VA on a 2-pole
 * 30 A circuit, and its tag prints "208/230 V 1PH". MCA and MOCP are made
 * up for the Showcase. Synthetic, far outside the campus, beside the
 * cross-bus lineup on the same sheet.
 */
const X0 = 366_000;
const Y = 250_000;

export const DUAL_RATED_PANEL = "lp-u1";
export const DUAL_RATED_UNIT = "ah-u1";
export const DUAL_RATED_LINK = "ckt-lpu1-ah";
export const DUAL_RATED_VIEW = "view-sched-lp-u1";
export const DUAL_RATED_SHEET = CROSS_BUS_SHEET;

const num = (name: string, label: string, unit: ParamDef["unit"]): ParamDef => ({ name, label, kind: "number", unit, min: 0 });
const text = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
const box = (w: number, d: number, h: number): Pick<PartTypeDefinition, "geometry" | "symbol"> => ({ geometry: [{ kind: "box", center: [0, 0, h / 2], size: [w, d, h] }], symbol: [{ kind: "rect", center: [0, 0], size: [w, d] }] });
const source = { kind: "builtin", libraryVersion: "showcase" } as const;

/** 120/208 V, 1-phase 3-wire: two legs of a 208Y/120 V service, as a multifamily unit panel is fed. */
const UNIT_PANEL: PartTypeDefinition = {
  familyName: "Panelboard",
  typeName: "125A 120/208V 1PH 3W 24 circuit",
  category: "electrical_equipment",
  typeParams: [num("voltage", "Voltage", "v"), { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] }, num("circuits", "Circuits", "count"), num("bus_rating", "Bus", "a"), text("mains", "Mains")],
  typeValues: { voltage: 208, phases: "1", circuits: 24, bus_rating: 125, mains: "125A MCB" },
  instanceParams: [text("panel_name", "Panel name")],
  connectors: [{ id: "feeder", label: "Feeder", domain: "electrical", systemKind: "power", position: [0, 0, 760], direction: [0, 0, 1], flowDirection: "in", shape: "none", voltage: { param: "voltage" }, poles: 2 }],
  ...box(360, 100, 760),
  tagFields: ["panel_name"],
  source,
};

/** A 2-ton air handler nameplated 208/230 V: `voltage` holds the higher rating, the connector value lists both. */
const AIR_HANDLER: PartTypeDefinition = {
  familyName: "Air handler",
  typeName: "2 ton, 208/230 V",
  category: "mechanical_equipment",
  typeParams: [num("mca", "MCA", "a"), num("mocp", "MOCP", "a")],
  typeValues: { mca: 20, mocp: 30 },
  instanceParams: [],
  connectors: [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 1140], direction: [0, 0, 1], flowDirection: "in", shape: "none", voltage: 230, poles: 2, role: "load", values: { "electrical.rated_voltages": "208/230" } }],
  ...box(530, 530, 1140),
  tagFields: ["mark"],
  source,
};

export function showcaseDualRatedUnit(): readonly Command[] {
  const at = (dx: number) => ({ x: X0 + dx, y: Y });
  return [
    { type: "place_part", partId: DUAL_RATED_PANEL, typeId: "type-showcase-unit-panel-208-1ph", partType: UNIT_PANEL, levelId: "L1", position: at(0), mark: "", values: { panel_name: "LP-U1" } },
    { type: "place_part", partId: DUAL_RATED_UNIT, typeId: "type-showcase-ah-208-230", partType: AIR_HANDLER, levelId: "L1", position: at(1500), mark: "AH-U1", values: {} },
    { type: "create_service_link", linkId: DUAL_RATED_LINK, sourceId: DUAL_RATED_PANEL, members: [{ elementId: DUAL_RATED_UNIT, connector: "power" }], electrical: { ratingA: 30 }, description: "AH-U1 (208/230 V air handler)" },
    { type: "create_view", viewId: DUAL_RATED_VIEW, name: "Panel LP-U1 Schedule (208/230 V air handler on 120/208 V)", viewType: "schedule", props: { discipline: "electrical", formSchedule: { kind: "panel", elementId: DUAL_RATED_PANEL, template: builtinFormTemplate("panel"), rules: "nec-2023" } } },
    { type: "place_viewport", viewportId: "vp-sched-lp-u1", sheetId: DUAL_RATED_SHEET, viewId: DUAL_RATED_VIEW, center: { x: 420, y: 470 } },
  ];
}
