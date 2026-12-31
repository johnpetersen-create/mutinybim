// SPDX-License-Identifier: Apache-2.0
import type { Dim, LibraryEntry, ParamDef } from "@permitzip/bim-kernel";

/**
 * Roof water through a wall. Both stand on the outside face of the wall that
 * hosts them: +y is out, and `wall_depth` is how far back they reach.
 *
 * - The scupper takes water off the roof through the parapet into a conductor
 *   head whose outlet is the leader's connection.
 * - The nozzle is where an indoor overflow leader ends at the wall: the leader
 *   joins behind the wall and the mouth is open.
 *
 * Generic shapes. Neither cuts the wall, sizes the opening, nor sets the
 * overflow height above the primary drains.
 */
const IN = 25.4;
export const WALL_DEPTH_PARAM = "wall_depth";
const metal = "plumbing_gas.stainless_304";
const bronze = "plumbing_gas.brass_bronze";
const f = (formula: string): Dim => ({ formula });
const p = (param: string): Dim => ({ param });
const length = (name: string, label: string, min = 10): ParamDef => ({ name, label, kind: "length", unit: "mm", min });
const WALL_DEPTH: ParamDef = { name: WALL_DEPTH_PARAM, label: "Depth through the wall", kind: "length", unit: "mm", min: 25, max: 1500, default: 200 };
const ACCESSORY_ROLE: ParamDef = { name: "accessory_role", label: "Accessory role", kind: "text" };
const ROLE: ParamDef = { name: "drain_role", label: "Roof drain role", kind: "choice", choices: ["primary", "overflow"] };
const COMMON = { category: "pipe_accessory", hosting: "wall_face", tagFields: ["mark"] } as const;

export function roofScuppers(version: string): LibraryEntry[] {
  const source = { kind: "builtin" as const, libraryVersion: version };
  const plate = 3;
  return [
    {
      id: "builtin:roof-scupper-overflow@1",
      definition: {
        ...COMMON, familyName: "Roof scupper, through wall", typeName: '12" x 6" with conductor head, 4" outlet', tagFields: ["mark"], source,
        description: "Generic lined opening through a parapet into a conductor head. Cut the wall separately. Opening size, overflow height and flashing aren't checked.",
        typeParams: [length("opening_width", "Clear opening width", 50), length("opening_height", "Clear opening height", 50), length("head_depth", "Conductor head depth", 60),
          length("head_height", "Conductor head height", 100), length("connection_size", "Leader connection", 25), ROLE, ACCESSORY_ROLE, { name: "material_id", label: "Material", kind: "text" }],
        typeValues: { opening_width: 12 * IN, opening_height: 6 * IN, head_depth: 8 * IN, head_height: 12 * IN, connection_size: 4 * IN, drain_role: "overflow", accessory_role: "roof_scupper", material_id: metal },
        instanceParams: [WALL_DEPTH],
        // The stub ends exactly on the leader's point, clear below the head.
        connectors: [{ id: "out", label: "Overflow storm outlet", domain: "pipe", systemKind: "storm", flowDirection: "out", shape: "round", diameter: p("connection_size"),
          position: [0, f("head_depth / 2"), f("opening_height - head_height - 50")], direction: [0, 0, -1], endType: "plumbing_gas.no_hub" }],
        geometry: [
          // Four plates line the hole. Local z = 0 is the opening's sill.
          { kind: "box", center: [0, f("-wall_depth / 2"), -plate / 2], size: [f(`opening_width + ${2 * plate}`), p("wall_depth"), plate], material: metal },
          { kind: "box", center: [0, f("-wall_depth / 2"), f(`opening_height + ${plate / 2}`)], size: [f(`opening_width + ${2 * plate}`), p("wall_depth"), plate], material: metal },
          { kind: "box", center: [f(`-opening_width / 2 - ${plate / 2}`), f("-wall_depth / 2"), f("opening_height / 2")], size: [plate, p("wall_depth"), p("opening_height")], material: metal },
          { kind: "box", center: [f(`opening_width / 2 + ${plate / 2}`), f("-wall_depth / 2"), f("opening_height / 2")], size: [plate, p("wall_depth"), p("opening_height")], material: metal },
          { kind: "box", center: [0, f("head_depth / 2"), f("opening_height - head_height / 2")], size: [f("opening_width + 50"), p("head_depth"), p("head_height")], material: metal },
          { kind: "cylinder", center: [0, f("head_depth / 2"), f("opening_height - head_height - 25")], radius: f("connection_size / 2"), height: 50, axis: "z", material: metal },
        ],
        symbol: [
          { kind: "rect", center: [0, f("-wall_depth / 2")], size: [p("opening_width"), p("wall_depth")] },
          { kind: "rect", center: [0, f("head_depth / 2")], size: [f("opening_width + 50"), p("head_depth")], fill: "mask", pen: "medium" },
          { kind: "circle", center: [0, f("head_depth / 2")], radius: f("connection_size / 2") },
        ],
      },
    },
    overflowNozzle(version, 2),
  ];
}

/** The first nozzle, kept readable for models that placed it: its size is its type's alone. */
export function earlierRoofScuppers(version: string): LibraryEntry[] {
  return [overflowNozzle(version, 1)];
}

/**
 * From version 2 one nozzle can state its own connection and projection
 * (#447). Zero, shown blank, means the type's. The bore and mouth read the
 * `nozzle_` values, so the port, the shape and what is printed can't differ.
 */
function overflowNozzle(version: string, edition: 1 | 2): LibraryEntry {
  const own = edition === 2;
  const bore = own ? "nozzle_connection" : "connection_size";
  const reach = own ? "nozzle_projection" : "projection";
  // A pipe wider than the type's flange still has a flange round it.
  const flange = own ? `max(flange_diameter, ${bore} + ${2 * IN})` : "flange_diameter";
  const stated = (name: string, label: string): ParamDef => ({ name, label, kind: "length", unit: "mm", min: 0, default: 0, showDefaultAsBlank: true });
  const used = (name: string, label: string, from: string): ParamDef => ({ name, label, kind: "length", unit: "mm", formula: `if(own_${from} > 0, own_${from}, ${from})` });
  return {
    id: `builtin:overflow-downspout-nozzle@${edition}`,
    definition: {
      ...COMMON, familyName: "Downspout nozzle, overflow", typeName: own ? '4" unless set' : '4"', tagFields: ["mark"], source: { kind: "builtin", libraryVersion: version },
      description: `Generic nozzle where an overflow leader discharges through an outside wall. The mouth is open by design.${own ? " A nozzle can state its own connection and projection; left blank, it takes the type's." : ""} Discharge height and location aren't checked.`,
      typeParams: [length("connection_size", "Leader connection", 25), length("flange_diameter", "Wall flange", 50), length("projection", "Projection from the wall", 10), ROLE, ACCESSORY_ROLE, { name: "material_id", label: "Material", kind: "text" }],
      typeValues: { connection_size: 4 * IN, flange_diameter: 8 * IN, projection: 4 * IN, drain_role: "overflow", accessory_role: "downspout_nozzle", material_id: bronze },
      instanceParams: own ? [
        WALL_DEPTH,
        stated("own_connection_size", "This nozzle's connection (blank: the type's)"),
        stated("own_projection", "This nozzle's projection (blank: the type's)"),
        used("nozzle_connection", "Connection used", "connection_size"),
        used("nozzle_projection", "Projection used", "projection"),
      ] : [WALL_DEPTH],
      connectors: [{ id: "in", label: "Overflow leader", domain: "pipe", systemKind: "storm", flowDirection: "in", shape: "round", diameter: p(bore),
        position: [0, f("-wall_depth"), 0], direction: [0, -1, 0], endType: "plumbing_gas.no_hub" }],
      geometry: [
        { kind: "cylinder", center: [0, f("-wall_depth / 2"), 0], radius: f(`${bore} / 2`), height: p("wall_depth"), axis: "y", material: bronze },
        { kind: "cylinder", center: [0, 4, 0], radius: f(`${flange} / 2`), height: 8, axis: "y", material: bronze },
        { kind: "cylinder", center: [0, f(`${reach} / 2`), 0], radius: f(`${bore} / 2 + 6`), height: p(reach), axis: "y", material: bronze },
      ],
      symbol: [
        { kind: "rect", center: [0, f("-wall_depth / 2")], size: [p(bore), p("wall_depth")] },
        { kind: "rect", center: [0, f(`${reach} / 2`)], size: [f(`${bore} + 12`), p(reach)], fill: "mask", pen: "medium" },
        { kind: "line", from: [f(`-${flange} / 2`), 0], to: [f(`${flange} / 2`), 0], pen: "medium" },
      ],
    },
  };
}
