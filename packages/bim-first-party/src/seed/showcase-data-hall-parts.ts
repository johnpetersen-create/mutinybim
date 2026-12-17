// SPDX-License-Identifier: Apache-2.0
import { consoleDesk, finScreen, illuminatedSign } from "./showcase-fitout";
import { equipmentNotes, lineup, transformer, standbyGenerator } from "./showcase-distribution";
import { DC_SERVER_RACK_42U } from "./showcase-rack";
import { BUILTIN_LIBRARY_VERSION, type ParamDef, type PartTypeDefinition } from "@permitzip/bim-kernel";

export { DC_SERVER_RACK_42U };

/**
 * Coordination models of Tier III Data Center equipment parts authored for
 * Building B (Edge/Enterprise Data Center) on the unified MutinyBIM Campus Showcase.
 *
 * Includes IT server cabinets, 2N electrical gear (switchboards, UPS, battery racks),
 * perimeter CRAH & direct-liquid-cooling CDU units, NOC consoles, and outdoor
 * mission-critical yard equipment (2 MW standby diesel generators, 2500 kVA utility
 * transformers, and 250-ton air-cooled chillers).
 */

const IN = 25.4;
const FT = 304.8;

const txt = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
const num = (name: string, label: string, unit: ParamDef["unit"] = "none", def?: number): ParamDef => ({
  name,
  label,
  kind: "number",
  unit,
  min: 0,
  ...(def !== undefined ? { default: def } : {}),
});
const src = () => ({ kind: "builtin" as const, libraryVersion: BUILTIN_LIBRARY_VERSION });

// =============================================================================
// 2. 4000A 480V Main Distribution Switchboard (144" W × 48" D × 90" H)
// =============================================================================
export const DC_SWITCHBOARD_4000A: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-switchboard-4000a@2",
  definition: {
    familyName: "Main distribution switchboard",
    typeName: "4000A 480V/277V 3Ø 4W Switchboard (2N Busway Feeder)",
    category: "electrical_equipment",
    description: "Four-section 4000A fixed main switchboard lineup feeding 2N UPS modules and overhead data hall busways.",
    typeParams: [
      ...equipmentNotes("board").params,
      num("phases", "Phases", "count", 3),
      num("circuits", "Project distribution positions", "count"),
      num("bus_rating", "Project bus rating", "a"),
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("voltage", "Voltage (V)", "v", 480),
      num("ampacity_a", "Bus rating (A)", "a", 4000),
    ],
    typeValues: {
      ...equipmentNotes("board").values,
      phases: 3, circuits: 12, bus_rating: 4000,
      manufacturer: "Eaton",
      model: "4000 A fixed main · project lineup",
      material_id: "architecture.galvanized_steel",
      voltage: 480,
      ampacity_a: 4000,
    },
    instanceParams: [txt("path", "2N Path"), txt("serves", "Serves")],
    ...lineup("board"),
    symbol: [
      { kind: "rect", center: [0, 0], size: [3658, 1219], fill: "mask", pen: "medium" },
      { kind: "line", from: [-914, -610], to: [-914, 610], pen: "thin" },
      { kind: "line", from: [0, -610], to: [0, 610], pen: "thin" },
      { kind: "line", from: [914, -610], to: [914, 610], pen: "thin" },
      { kind: "line", from: [-1829, 0], to: [1829, 0], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 3. 1000 kVA Modular 2N UPS System (104.5" W × 36" D × 79.1" H)
// =============================================================================
export const DC_UPS_1000KVA: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-ups-1000kva@2",
  definition: {
    familyName: "Uninterruptible power supply (UPS)",
    typeName: "1000 kVA Double-Conversion 2N UPS Module (480V/3Ø)",
    category: "electrical_equipment",
    description: "Double-conversion static UPS module with project output distribution, represented together for coordination.",
    typeParams: [
      ...equipmentNotes("ups").params,
      num("phases", "Phases", "count", 3),
      num("circuits", "Project distribution positions", "count"),
      num("bus_rating", "Project bus rating", "a"),
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("rating_kva", "Rating (kVA)", "none", 1000),
      num("voltage", "Voltage (V)", "v", 480),
    ],
    typeValues: {
      ...equipmentNotes("ups").values,
      phases: 3, circuits: 108, bus_rating: 1600,
      manufacturer: "Vertiv",
      model: "Liebert EXL S1 1000 kVA",
      material_id: "architecture.charcoal_metal",
      rating_kva: 1000,
      voltage: 480,
    },
    instanceParams: [txt("path", "2N Path"), txt("serves", "Serves")],
    ...lineup("ups"),
    symbol: [
      { kind: "rect", center: [0, 0], size: [104.5 * IN, 36 * IN], fill: "mask", pen: "medium" },
      { kind: "line", from: [-52.25 * IN, -18 * IN], to: [52.25 * IN, 18 * IN], pen: "thin" },
      { kind: "rect", center: [0, 0], size: [600, 360], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 4. Backup Battery Cabinet Bank (48" W × 36" D × 78" H)
// =============================================================================
export const DC_BATTERY_RACK: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-battery-rack@1",
  definition: {
    familyName: "UPS battery cabinet",
    typeName: "Project battery cabinet (48\"×36\"×78\")",
    category: "electrical_equipment",
    description: "Reserved battery enclosure with a nominal 480 V DC bus. Verify actual cabinet and runtime.",
    typeParams: [
      ...equipmentNotes("battery").params,
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("runtime_min", "Target runtime (min)", "none", 15),
    ],
    typeValues: {
      ...equipmentNotes("battery").values,
      manufacturer: "Project allowance",
      model: "UPS battery bank",
      material_id: "architecture.charcoal_metal",
      runtime_min: 15,
    },
    instanceParams: [txt("path", "2N Path")],
    ...lineup("battery"),
    symbol: [
      { kind: "rect", center: [0, 0], size: [1219, 914], fill: "mask", pen: "medium" },
      { kind: "line", from: [-420, 0], to: [420, 0], pen: "thin" },
      { kind: "line", from: [-150, -240], to: [-150, 240], pen: "medium" },
      { kind: "line", from: [150, -140], to: [150, 140], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 5. Chilled-Water Perimeter CRAH Unit (96" W × 40" D × 84" H)
// =============================================================================
export const DC_CRAH_UNIT: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-crah-unit@1",
  definition: {
    familyName: "Computer room air handler (CRAH)",
    typeName: "Chilled-Water Perimeter CRAH (150 kW Sensible, EC Fans)",
    category: "mechanical_equipment",
    description: "Perimeter chilled-water computer room air handler with EC plug fans and chilled-water coil headers.",
    typeParams: [
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("sensible_kw", "Sensible cooling (kW)", "none", 150),
      num("supply_cfm", "Supply airflow", "cfm", 24000),
    ],
    typeValues: {
      manufacturer: "Project allowance",
      model: "150 kW sensible CRAH",
      material_id: "architecture.galvanized_steel",
      sensible_kw: 150,
      supply_cfm: 24000,
    },
    instanceParams: [txt("serves", "Serves"), txt("chw_loop", "Chilled-Water Loop")],
    connectors: [],
    geometry: [
      { kind: "box", center: [0, 0, 50], size: [2540, 1120, 100] },
      { kind: "box", center: [0, 0, 100 + 1067], size: [2438, 1016, 2134] },
      // Top return air hood plenum
      { kind: "box", center: [0, 0, 2234 + 225], size: [2360, 940, 450] },
    ],
    symbol: [
      { kind: "rect", center: [0, 0], size: [2438, 1016], fill: "mask", pen: "medium" },
      { kind: "circle", center: [-600, 0], radius: 340, pen: "thin" },
      { kind: "circle", center: [600, 0], radius: 340, pen: "thin" },
      { kind: "line", from: [-1219, -508], to: [1219, 508], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 6. Direct-Liquid-Cooling Coolant Distribution Unit — CDU (48" W × 48" D × 84" H)
// =============================================================================
export const DC_CDU_LIQUID: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-cdu-liquid@1",
  definition: {
    familyName: "Coolant distribution unit (CDU)",
    typeName: "Liquid-to-Liquid CDU (600 kW Direct-to-Chip Manifold)",
    category: "mechanical_equipment",
    description: "600 kW stainless-steel brazed-plate heat exchanger CDU with redundant N+1 pumps feeding row liquid cooling headers.",
    typeParams: [
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("capacity_kw", "Thermal capacity (kW)", "none", 600),
      num("flow_gpm", "Secondary flow", "gpm", 180),
    ],
    typeValues: {
      manufacturer: "Project allowance",
      model: "600 kW CDU",
      material_id: "architecture.equipment_enamel",
      capacity_kw: 600,
      flow_gpm: 180,
    },
    instanceParams: [txt("serves", "Serves")],
    connectors: [],
    geometry: [
      { kind: "box", center: [0, 0, 50], size: [1320, 1320, 100] },
      { kind: "box", center: [0, 0, 100 + 1067], size: [1219, 1219, 2134] },
      // Top supply & return stainless manifold risers
      { kind: "cylinder", center: [-260, -180, 2234 + 190], radius: 65, height: 380, axis: "z" },
      { kind: "cylinder", center: [260, -180, 2234 + 190], radius: 65, height: 380, axis: "z" },
    ],
    symbol: [
      { kind: "rect", center: [0, 0], size: [1219, 1219], fill: "mask", pen: "medium" },
      { kind: "circle", center: [-260, 0], radius: 180, pen: "thin" },
      { kind: "circle", center: [260, 0], radius: 180, pen: "thin" },
      { kind: "line", from: [-610, 420], to: [610, 420], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 7. Outdoor 2.0 MW Standby Diesel Generator Enclosure (24' L × 9' W × 11' H)
// =============================================================================
export const DC_GENERATOR_2MW: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-generator-2mw@2",
  definition: {
    familyName: "Standby diesel generator",
    typeName: "2.0 MW Standby Diesel Generator (Acoustic Enclosure + Belly Tank)",
    category: "electrical_equipment",
    description: "Outdoor 2000 kW / 480V Tier 4F standby generator with a project sub-base tank and vertical acoustic exhaust stack.",
    typeParams: [
      ...equipmentNotes("generator").params,
      num("phases", "Phases", "count", 3),
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("rating_kw", "Standby rating (kW)", "none", 2000),
      num("voltage", "Voltage (V)", "v", 480),
      num("fuel_gal", "Project tank target (gal)", "none", 3600),
    ],
    typeValues: {
      ...equipmentNotes("generator").values,
      phases: 3,
      manufacturer: "Caterpillar",
      model: "Cat 3516C (2000 kW / 2500 kVA)",
      material_id: "architecture.equipment_enamel",
      rating_kw: 2000,
      voltage: 480,
      fuel_gal: 3600,
    },
    instanceParams: [txt("path", "2N Path"), txt("serves", "Serves")],
    ...standbyGenerator(),
    symbol: [
      { kind: "rect", center: [0, 0], size: [7163, 2700], fill: "mask", pen: "medium" },
      { kind: "circle", center: [-1800, 0], radius: { param: "stack_diameter", scale: .5 }, pen: "medium" },
      { kind: "line", from: [-3581.5, -1350], to: [3581.5, 1350], pen: "thin" },
      { kind: "line", from: [-3581.5, 1350], to: [3581.5, -1350], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 8. Outdoor 2500 kVA Pad-Mount Utility Transformer
// =============================================================================
export const DC_TRANSFORMER_2500KVA: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-transformer-2500kva@1",
  definition: {
    familyName: "Pad-mount utility transformer",
    typeName: "2500 kVA Oil-Filled Pad-Mount Transformer (13.8kV → 480V/277V)",
    category: "electrical_equipment",
    description: "Outdoor dead-front utility step-down transformer with cooling radiator fin banks on concrete containment pad.",
    typeParams: [
      ...equipmentNotes("transformer").params,
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("rating_kva", "Rating (kVA)", "none", 2500),
      num("primary_kv", "Primary voltage (kV)", "none", 13.8),
      num("secondary_v", "Secondary voltage (V)", "v", 480),
    ],
    typeValues: {
      ...equipmentNotes("transformer").values,
      manufacturer: "Utility selection pending",
      model: "2500 kVA Pad-Mount",
      material_id: "architecture.galvanized_steel",
      rating_kva: 2500,
      primary_kv: 13.8,
      secondary_v: 480,
    },
    instanceParams: [txt("path", "2N Path"), txt("serves", "Serves")],
    ...transformer(),
    symbol: [
      { kind: "rect", center: [0, 0], size: [75.5 * IN, 84 * IN], fill: "mask", pen: "medium" },
      { kind: "circle", center: [-450, 0], radius: 380, pen: "thin" },
      { kind: "circle", center: [450, 0], radius: 380, pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 9. Outdoor 250-Ton Air-Cooled Chiller w/ 6 Top Condenser Fans (18' L × 8' W × 8.5' H)
// =============================================================================
export const DC_CHILLER_AIR: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-chiller-air@1",
  definition: {
    familyName: "Air-cooled chiller",
    typeName: "250-Ton Air-Cooled Magnetic-Bearing Chiller (Free Cooling)",
    category: "mechanical_equipment",
    description: "Outdoor 250-ton air-cooled data center chiller with V-bank microchannel coils, economizer, and 6 top EC condenser fans.",
    typeParams: [
      txt("manufacturer", "Manufacturer"),
      txt("model", "Model"),
      txt("material_id", "Material"),
      num("cooling_tons", "Cooling capacity (tons)", "none", 250),
      num("flow_gpm", "Chilled-water flow", "gpm", 600),
      num("voltage", "Voltage (V)", "v", 480),
    ],
    typeValues: {
      manufacturer: "Project allowance",
      model: "250 ton free-cooling chiller",
      material_id: "architecture.galvanized_steel",
      cooling_tons: 250,
      flow_gpm: 600,
      voltage: 480,
    },
    instanceParams: [txt("serves", "Serves")],
    connectors: [],
    geometry: [
      // Concrete yard pad
      { kind: "box", center: [0, 0, 100], size: [Math.round(19 * FT), Math.round(9 * FT), 200] },
      // Lower structural frame + insulated evaporator barrel base
      { kind: "box", center: [0, 0, 200 + 520], size: [Math.round(17.5 * FT), Math.round(7.6 * FT), 1040] },
      // Upper V-bank condenser coil housing
      { kind: "box", center: [0, 0, 1240 + 660], size: [Math.round(17.5 * FT), Math.round(7.8 * FT), 1320] },
      // 6 Top cylindrical condenser fan shrouds (2 rows × 3 columns)
      { kind: "cylinder", center: [-1700, -560, 2560 + 160], radius: 420, height: 320, axis: "z" },
      { kind: "cylinder", center: [0, -560, 2560 + 160], radius: 420, height: 320, axis: "z" },
      { kind: "cylinder", center: [1700, -560, 2560 + 160], radius: 420, height: 320, axis: "z" },
      { kind: "cylinder", center: [-1700, 560, 2560 + 160], radius: 420, height: 320, axis: "z" },
      { kind: "cylinder", center: [0, 560, 2560 + 160], radius: 420, height: 320, axis: "z" },
      { kind: "cylinder", center: [1700, 560, 2560 + 160], radius: 420, height: 320, axis: "z" },
    ],
    symbol: [
      { kind: "rect", center: [0, 0], size: [Math.round(18 * FT), Math.round(8 * FT)], fill: "mask", pen: "medium" },
      { kind: "circle", center: [-1700, -560], radius: 420, pen: "thin" },
      { kind: "circle", center: [0, -560], radius: 420, pen: "thin" },
      { kind: "circle", center: [1700, -560], radius: 420, pen: "thin" },
      { kind: "circle", center: [-1700, 560], radius: 420, pen: "thin" },
      { kind: "circle", center: [0, 560], radius: 420, pen: "thin" },
      { kind: "circle", center: [1700, 560], radius: 420, pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 10. NOC Operator Console & Video Wall Desk (120" W × 36" D × 48" H)
// =============================================================================
export const DC_NOC_CONSOLE: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-noc-console@1",
  definition: {
    familyName: "NOC operator console",
    typeName: "3-Seat Mission-Critical NOC Console & Monitor Array",
    category: "generic",
    description: "Network Operations Center monitoring console with ergonomic work surface and triple telemetry displays.",
    ...consoleDesk(),
    instanceParams: [txt("room", "Room")],
    symbol: [
      { kind: "rect", center: [0, 0], size: [3048, 914], fill: "mask", pen: "medium" },
      { kind: "rect", center: [-900, -260], size: [760, 120], pen: "thin" },
      { kind: "rect", center: [0, -260], size: [760, 120], pen: "thin" },
      { kind: "rect", center: [900, -260], size: [760, 120], pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 11. Architectural Vertical Cedar / Bronze Facade Fin Screen (16'-0" W × 12'-0" H)
//     Rhythmic vertical architectural fins inspired by Northridge / Stratos data centers
// =============================================================================
export const DC_ARCH_LOUVER_SCREEN: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-arch-louver-screen@1",
  definition: {
    familyName: "Architectural vertical fin screen",
    typeName: "Vertical Cedar & Dark-Bronze Louver Fin Assembly (15'6″ × 12')",
    category: "generic",
    description: "12'-0\" tall architectural vertical timber/bronze solar & visual fin screen mounted ahead of data hall facade.",
    ...finScreen(),
    instanceParams: [txt("facade", "Facade")],
    symbol: [
      { kind: "rect", center: [0, 0], size: [4724, { param: "fin_depth", add: 8 }], fill: "mask", pen: "thin" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

// =============================================================================
// 12. Architectural Limestone & Dark-Bronze Campus Monument Sign (12' W × 5' H)
// =============================================================================
export const DC_ARCH_MONUMENT_SIGN: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:dc-arch-monument-sign@1",
  definition: {
    familyName: "Campus monument sign",
    typeName: "Architectural Limestone & Corten Campus Monument Sign",
    category: "generic",
    description: "Low-profile illuminated limestone & corten campus identification monument at central boulevard.",
    ...illuminatedSign(),
    instanceParams: [txt("text", "Signage")],
    symbol: [
      { kind: "rect", center: [0, 0], size: [Math.round(12 * FT), Math.round(2.2 * FT)], fill: "mask", pen: "medium" },
    ],
    tagFields: ["mark"],
    source: src(),
  },
};

export const SHOWCASE_DATA_HALL_PART_TYPES = [
  DC_SERVER_RACK_42U,
  DC_SWITCHBOARD_4000A,
  DC_UPS_1000KVA,
  DC_BATTERY_RACK,
  DC_CRAH_UNIT,
  DC_CDU_LIQUID,
  DC_GENERATOR_2MW,
  DC_TRANSFORMER_2500KVA,
  DC_CHILLER_AIR,
  DC_NOC_CONSOLE,
  DC_ARCH_LOUVER_SCREEN,
  DC_ARCH_MONUMENT_SIGN,
] as const;
