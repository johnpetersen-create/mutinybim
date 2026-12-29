// SPDX-License-Identifier: Apache-2.0
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { builtinFormTemplate, type Command, type ParamDef, type PartConnector, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * E-205: a switchboard lineup joined by its bus (an integral cross-bus).
 * Main section SWBD-X feeds distribution sections SWBD-X1 and SWBD-X2 through
 * bus links. A section has three bus connectors and none is named as its
 * input, so each bus link is stored as a branch onto one section. The panel
 * schedule of SWBD-X still carries both sections' loads (2,345 + 1,000 = 3,345 VA), and each
 * section reads SWBD-X as its supply. Synthetic, far outside the campus.
 */
const X0 = 360_000;
const Y = 250_000;

export const CROSS_BUS_MAIN = "swbd-x";
export const CROSS_BUS_SECTIONS = ["swbd-x1", "swbd-x2"] as const;
export const CROSS_BUS_VIEW = "view-sched-swbd-x";
export const CROSS_BUS_SHEET = "sheet-e205";

const num = (name: string, label: string, unit: ParamDef["unit"], defaultValue?: number): ParamDef => ({ name, label, kind: "number", unit, min: 0, ...(defaultValue !== undefined ? { default: defaultValue } : {}) });
const text = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
// Synthetic entry points on the actual enclosure faces. A tie can carry
// current either way, so none of the three ties is a dedicated feeder.
const power = (id: string, poles: number, voltage: PartConnector["voltage"], flow?: PartConnector["flow"]): PartConnector => {
  const side = id === "bus_left" ? -1 : id === "bus_right" ? 1 : 0;
  const bus = id.startsWith("bus_");
  return {
    id, label: id, domain: "electrical", systemKind: "power", shape: "none",
    position: side ? [side * 450, 0, 1143] : bus ? [-450, 0, 1524] : [0, 0, id === "power" ? 400 : 2286],
    direction: bus ? [side || -1, 0, 0] : [0, 0, 1],
    flowDirection: bus ? "bidirectional" : "in",
    voltage, poles, ...(flow !== undefined ? { flow } : {}),
  };
};
const box = (w: number, d: number, h: number): Pick<PartTypeDefinition, "geometry" | "symbol"> => ({ geometry: [{ kind: "box", center: [0, 0, h / 2], size: [w, d, h] }], symbol: [{ kind: "rect", center: [0, 0], size: [w, d] }] });
const source = { kind: "builtin", libraryVersion: "showcase" } as const;

function switchboard(typeName: string, mains: string, connectors: PartConnector[]): PartTypeDefinition {
  return {
    familyName: "Switchboard",
    typeName,
    category: "electrical_equipment",
    typeParams: [num("voltage", "Voltage", "v"), { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] }, num("circuits", "Circuits", "count"), num("bus_rating", "Bus", "a"), text("mains", "Mains")],
    typeValues: { voltage: 208, phases: "3", circuits: 42, bus_rating: 1200, mains },
    instanceParams: [text("panel_name", "Panel name")],
    connectors,
    ...box(900, 600, 2286),
    tagFields: ["panel_name"],
    source,
  };
}

const MAIN = switchboard("Main section 1200A 208Y/120V", "1200A MCB", [power("feeder", 3, { param: "voltage" })]);
/** Three bus connectors, none of them "the" input: why its bus link is stored as a branch. */
const SECTION = switchboard("Distribution section 1200A 208Y/120V", "MLO", ["bus_left", "bus_in", "bus_right"].map((id) => power(id, 3, { param: "voltage" })));
const load = (familyName: string, category: PartTypeDefinition["category"], poles: number): PartTypeDefinition => ({
  familyName,
  typeName: "Showcase load",
  category,
  typeParams: [],
  typeValues: {},
  instanceParams: [num("voltage", "Voltage", "v", 120), num("load_va", "Load", "va", 0)],
  connectors: [power("power", poles, { param: "voltage" }, { param: "load_va" })],
  ...box(400, 300, 400),
  tagFields: [],
  source,
});

/** A separate synthetic three-wire service. No feeder or load sizing. */
export function showcaseSwitchgearVoltage(): readonly Command[] {
  const gear: PartTypeDefinition = {
    ...MAIN, familyName: "Switchgear", typeName: "Three-wire section",
    typeParams: [...MAIN.typeParams, text("voltage_system", "Voltage system")],
    typeValues: { voltage: 4160, phases: "3", voltage_system: "4160 V 3P 3W", circuits: 12, bus_rating: 600, mains: "MLO" },
  };
  return [
    { type: "place_part", partId: "mv-1", typeId: "type-showcase-mv", partType: gear, levelId: "L1", position: { x: X0, y: Y + 8000 }, values: { panel_name: "MV-1" } },
    { type: "place_part", partId: "mv-2", typeId: "type-showcase-mv", levelId: "L1", position: { x: X0 + 2000, y: Y + 8000 }, values: { panel_name: "MV-2" } },
    { type: "create_service_link", linkId: "mv-link", sourceId: "mv-1", members: [{ elementId: "mv-2" }] },
    { type: "create_view", viewId: "view-mv", name: "Three-wire distribution", viewType: "detail", props: { discipline: "electrical", diagram: { kind: "one_line", hints: { roots: ["mv-1"], utility: false } } } },
    { type: "place_viewport", viewportId: "vp-mv", sheetId: CROSS_BUS_SHEET, viewId: "view-mv", center: { x: 660, y: 105 } },
  ];
}

export function showcaseCrossBusLineup(): readonly Command[] {
  const at = (dx: number) => ({ x: X0 + dx, y: Y });
  return [
    { type: "place_part", partId: CROSS_BUS_MAIN, typeId: "type-showcase-swbd-main", partType: MAIN, levelId: "L1", position: at(0), mark: "", values: { panel_name: "SWBD-X" } },
    { type: "place_part", partId: "swbd-x1", typeId: "type-showcase-swbd-section", partType: SECTION, levelId: "L1", position: at(900), mark: "", values: { panel_name: "SWBD-X1" } },
    { type: "place_part", partId: "swbd-x2", typeId: "type-showcase-swbd-section", levelId: "L1", position: at(1800), mark: "", values: { panel_name: "SWBD-X2" } },
    { type: "create_service_link", linkId: "xbus-x1", sourceId: CROSS_BUS_MAIN, members: [{ elementId: "swbd-x1", connector: "bus_in" }], electrical: { feederType: "bus", ratingA: 1200 }, description: "Cross-bus to SWBD-X1" },
    { type: "create_service_link", linkId: "xbus-x2", sourceId: CROSS_BUS_MAIN, members: [{ elementId: "swbd-x2", connector: "bus_left" }], electrical: { feederType: "bus", ratingA: 1200 }, description: "Cross-bus to SWBD-X2" },
    { type: "place_part", partId: "xbus-wh", typeId: "type-showcase-xbus-wh", partType: load("Unit heater", "mechanical_equipment", 1), levelId: "L1", position: at(900), mark: "UH-X", values: { voltage: 120, load_va: 1500 } },
    { type: "place_part", partId: "xbus-r1", typeId: "type-showcase-xbus-rec", partType: load("Receptacle, duplex", "electrical_device", 1), levelId: "L1", position: at(1200), mark: "R-X1", values: { voltage: 120, load_va: 845 } },
    { type: "place_part", partId: "xbus-r2", typeId: "type-showcase-xbus-rec", levelId: "L1", position: at(1800), mark: "R-X2", values: { voltage: 120, load_va: 1000 } },
    { type: "create_service_link", linkId: "ckt-x1-uh", sourceId: "swbd-x1", positions: [1], members: [{ elementId: "xbus-wh" }], description: "UH-X" },
    { type: "create_service_link", linkId: "ckt-x1-r1", sourceId: "swbd-x1", positions: [3], members: [{ elementId: "xbus-r1" }], description: "R-X1" },
    { type: "create_service_link", linkId: "ckt-x2-r2", sourceId: "swbd-x2", positions: [1], members: [{ elementId: "xbus-r2" }], description: "R-X2" },
    { type: "create_view", viewId: CROSS_BUS_VIEW, name: "Switchboard SWBD-X Schedule (cross-bus lineup)", viewType: "schedule", props: { discipline: "electrical", formSchedule: { kind: "panel", elementId: CROSS_BUS_MAIN, template: builtinFormTemplate("panel"), rules: "nec-2023" } } },
    { type: "create_sheet", sheetId: CROSS_BUS_SHEET, number: "E-205", name: "SWITCHBOARD CROSS-BUS LINEUP", discipline: "electrical", group: "Electrical", sortOrder: 508 },
    { type: "place_viewport", viewportId: "vp-sched-swbd-x", sheetId: CROSS_BUS_SHEET, viewId: CROSS_BUS_VIEW, center: { x: 420, y: 295 } },
  ];
}

/** Declared inventory for one section at the E-205 wireway. Clear interior
 * dimensions are assumptions, independent of the model's exterior dimensions. */
export function showcaseWirewayFill(): Command {
  const result = builtinCalcRegistry().run({
    calc: "nec.wireway_fill", necEdition: "2020",
    inputs: {
      enclosure: "metal_wireway", clear_height_in: 7, clear_depth_in: 7,
      conductors: [{ size: "1", insulation: "THHN", count: 16 }],
      current_carrying: 12, additional_splice_area_in2: 5,
    },
  });
  if (!result.ok) throw new Error(`Showcase E-205 wireway fill: ${result.reason}`);
  const v = Object.fromEntries(result.run.values.map(row => [row.key, row.value]));
  return {
    type: "create_text_note", ownerId: CROSS_BUS_SHEET, itemId: "note-wireway-fill", at: { x: 45, y: 72 }, width: 225, textSize: 3,
    paragraphs: [
      { runs: [{ text: "WIREWAY-X   /   NEC 2020 376.22 AND 376.56", bold: true }] },
      ...[
        "Example section calculated at setup. Assume 7 x 7 in clear.",
        "16 x 1 AWG THHN, 12 current carrying. Splices add 5 in².",
        `Wires: ${v.conductor_in2} in² of ${v.clear_in2} in². Fill ${v.fill_pct}% (20% limit).`,
        `With splices: ${v.occupied_pct}% (75% limit). ${v.result}.`,
        "Check each section, bend space, listing and ampacity separately.",
      ].map(text => ({ runs: [{ text }] })),
    ],
  };
}
