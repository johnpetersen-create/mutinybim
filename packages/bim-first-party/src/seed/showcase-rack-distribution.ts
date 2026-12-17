// SPDX-License-Identifier: Apache-2.0
import { BUILTIN_LIBRARY_VERSION, productBody, type LibraryEntry, type PartConnector } from "@permitzip/bim-kernel";
import { socketOffset } from "./showcase-rack";

// These envelopes and termination locations are project allowances. No
// manufacturer, short-circuit, breaker or conversion capacity is implied.
const steel = "architecture.charcoal_metal";
const trim = "architecture.equipment_enamel";
const plated = "architecture.galvanized_steel";
const source = { kind: "builtin" as const, libraryVersion: BUILTIN_LIBRARY_VERSION };

function terminal(id: string, label: string, x: number, z: number, volts: number, output = false): PartConnector {
  return {
    id, label, domain: "electrical", systemKind: "power", shape: "none",
    position: [x, 0, z], direction: [0, 0, z ? 1 : -1], role: output ? "source" : "load",
    flowDirection: output ? "out" : "in", voltage: volts, poles: 3,
  };
}

function cabinet(transformer: boolean): LibraryEntry {
  const { geometry, box } = productBody();
  const width = transformer ? 1450 : 1100;
  const height = transformer ? 1600 : 2100;
  box(steel, 0, 0, 50, width - 100, 620, 100);
  box(trim, 0, 0, 100 + (height - 100) / 2, width, 700, height - 100);
  for (const sign of [-1, 1]) {
    box(plated, sign * width / 4, 355, height / 2 + 50, width / 2 - 60, 10, height - 180);
    box(steel, sign * 70, 373, 1000, 25, 26, 170);
    for (let n = 0; n < 6; n++) box(steel, sign * width / 4, 365, height - 100 - n * 32, width / 2 - 140, 10, 16);
  }
  return {
    id: transformer ? "showcase:dc-rack-xfmr@1" : "showcase:dc-rack-rpp@1",
    definition: {
      familyName: transformer ? "Rack distribution transformer" : "Rack distribution panel",
      typeName: transformer ? "480 V to 208Y/120 V · coordination" : "208Y/120 V · coordination",
      description: "Project enclosure and 3-phase connections. Verify capacity, protection, dimensions and access with the engineer.",
      category: "electrical_equipment",
      typeParams: [
        { name: "phases", label: "Phases", kind: "number", unit: "none" },
        ...(transformer ? [
          { name: "primary_voltage", label: "Primary voltage", kind: "number", unit: "v" },
          { name: "secondary_voltage", label: "Secondary voltage", kind: "number", unit: "v" },
        ] as const : [
          { name: "voltage", label: "Voltage", kind: "number", unit: "v" },
          { name: "circuits", label: "Positions", kind: "number", unit: "none" },
        ] as const),
      ],
      typeValues: transformer ? { phases: 3, primary_voltage: 480, secondary_voltage: 208 } : { phases: 3, voltage: 208, circuits: 108 },
      instanceParams: [],
      connectors: transformer
        ? [terminal("primary", "UPS input", -100, height, 480), terminal("secondary", "Panel feed", 100, height, 208, true)]
        : [terminal("feeder", "Transformer input", 100, height, 208), terminal("bus", "Rack distribution", 0, height, 208, true)],
      geometry,
      symbol: [{ kind: "rect", center: [0, 0], size: [width, 700], fill: "mask", pen: "medium" }],
      tagFields: ["mark"], source,
    },
  };
}

export const RACK_XFMR = cabinet(true);
export const RACK_RPP = cabinet(false);

function housing(fiber: boolean): LibraryEntry {
  const { geometry, box, cylinder } = productBody();
  const height = fiber ? 120 : 240;
  box(trim, 0, 0, height / 2, 216, 156, height - 52);
  box(plated, 0, 0, height - 13, 190, 142, 26);
  box(steel, 0, 81, height / 2, 184, 6, height - 64);
  for (const x of fiber ? [0] : [-socketOffset, socketOffset]) {
    cylinder(plated, x, 0, 13, fiber ? 16 : 29, 26);
    box(trim, x, 89, height / 2, 42, 10, fiber ? 20 : 72);
  }
  return {
    id: fiber ? "showcase:dc-fiber-drop@1" : "showcase:dc-tap-pair@1",
    definition: {
      familyName: fiber ? "Fiber termination" : "Busway tap box",
      typeName: fiber ? "Tray transition · rack fiber drop" : "Twin rack outlets · 208 V 3-phase",
      description: fiber ? "Project handoff under cable tray. Fiber count and splicing by telecom designer." :
        "Project tap with two IEC 60309 60 A 3P+PE receptacles for metered PDUs. Verify protection, fit and cord reach before installation.",
      category: "electrical_equipment",
      typeParams: fiber ? [] : [
        { name: "phases", label: "Phases", kind: "number", unit: "none" },
        { name: "voltage", label: "Voltage", kind: "number", unit: "v" },
      ],
      typeValues: fiber ? {} : { phases: 3, voltage: 208 },
      instanceParams: [{ name: "rack", label: "Rack", kind: "text" }],
      connectors: fiber ? [
        { id: "drop", label: "Rack fiber", domain: "electrical", systemKind: "data", shape: "none",
          position: [0, 0, 0], direction: [0, 0, -1], flowDirection: "bidirectional" },
      ] : [
        terminal("feeder", "Busway tap", 0, height, 208),
        terminal("load", "PDU 1", -socketOffset, 0, 208, true),
        terminal("load2", "PDU 2", socketOffset, 0, 208, true),
      ],
      geometry,
      symbol: [{ kind: "rect", center: [0, 0], size: [216, 156], fill: "mask", pen: "medium" }],
      tagFields: ["mark"], source,
    },
  };
}

export const RACK_TAP = housing(false);
export const RACK_FIBER = housing(true);
