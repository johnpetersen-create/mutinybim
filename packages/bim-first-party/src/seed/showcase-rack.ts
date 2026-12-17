// SPDX-License-Identifier: Apache-2.0
import { BUILTIN_LIBRARY_VERSION, productBody, type LibraryEntry, type PartConnector } from "@permitzip/bim-kernel";

// AR3150 product data sheet p. 1. The enclosure is passive. The PDUs,
// cable entry locations, service zones and loads belong to the campus fit-out.
const steel = "architecture.charcoal_metal";
const trim = "architecture.equipment_enamel";
const plated = "architecture.galvanized_steel";
const top = 1991.4;
const rail = 457.45;
export const feedX = 303;
export const socketOffset = 30;
const feedY = 0;

function cabinet() {
  const { geometry, box, cylinder } = productBody();
  // Casters, adjustable levellers, sill and welded corner posts.
  for (const x of [-329, 329]) {
    for (const y of [-448, 448]) {
      cylinder(steel, x, y, 34, 34, 31, "x");
      cylinder(plated, x, y, 64, 13, 38);
      cylinder(trim, x, Math.sign(y) * 503, 43, 17, 78);
      box(steel, x, y, 1017.5, 44, 42, 1845);
    }
    // Two independently removable half-height panels per side.
    for (const z of [570, 1470]) box(steel, Math.sign(x) * 369, 0, z, 12, 974, 895);
    box(trim, x, 504, 1017.5, 84, 32, 1845);
    box(trim, x, -504, 1017.5, 84, 32, 1845);
    // 19 in mounting rails on 465.12 mm centres, with adjustable rear pair.
    box(plated, Math.sign(x) * 232.56, rail, 1020, 22, 19, 1866.9);
    box(plated, Math.sign(x) * 232.56, { param: "mounting_depth", scale: -1, add: rail }, 1020, 22, 19, 1866.9);
    // Two side-mounted 0U AP8866 strips per path. Pair spacing and the
    // recessed outlet banks are project layout, not drilling templates.
    for (const dx of [-socketOffset, socketOffset]) {
      const px = Math.sign(x) * feedX + dx;
      box(trim, px, feedY, 1020, 56, 51, 1829);
      box(steel, px, feedY - 24, 1020, 46, 3, 1630);
      box(plated, px, feedY - 24, 1885, 40, 3, 58);
    }
  }
  box(steel, 0, 0, 80, 750, 1040, 30);
  box(steel, 0, 0, 1957.5, 750, 1040, 35);
  // Recessed front screen and split rear doors. Slats indicate the grille
  // without instantiating tens of thousands of individual perforations.
  box(steel, 0, 503, 1020, 576, 18, 1810);
  for (let i = 0; i < 12; i++) box(trim, 0, 516, 215 + i * 144, 545, 8, 16);
  for (const x of [-143, 143]) box(steel, x, -513, 1020, 280, 22, 1810);
  for (const z of [140, 1900]) box(trim, 0, 525, z, 734, 20, 54);
  box(plated, 263, 524, 1020, 25, 21, 143);
  box(plated, 26, -529, 1020, 25, 12, 143);
  // Cable entry plates are flush with the published overall height.
  for (const x of [-feedX, 0, feedX]) box(trim, x, feedY, (1975 + top) / 2, x ? 128 : 160, 156, top - 1975);
  return geometry;
}

function feed(id: string, label: string, x: number): PartConnector {
  return {
    id, label, domain: "electrical", systemKind: "power", shape: "none",
    position: [x, feedY, top], direction: [0, 0, 1], role: "load", flowDirection: "in",
    voltage: 208, poles: 3, flow: { param: "it_load_kw", scale: 250 },
  };
}

export const DC_SERVER_RACK_42U: LibraryEntry = {
  id: "showcase:dc-server-rack-42u@2",
  definition: {
    familyName: "IT server rack cabinet",
    typeName: "APC NetShelter SX AR3150 · 42U · 750 × 1070 mm with A/B feeds",
    category: "electrical_equipment",
    description: "Discontinued AR3150 enclosure with project A/B metered PDUs and fiber entry. See dimensional basis before specifying.",
    typeParams: [
      { name: "manufacturer", label: "Manufacturer", kind: "text" },
      { name: "model_number", label: "Model", kind: "text" },
      { name: "reference_type", label: "Previous project type", kind: "text" },
      { name: "material_id", label: "Material", kind: "text" },
      { name: "cut_sheet", label: "Manufacturer data sheet", kind: "text" },
      { name: "reference_notes", label: "Dimensional basis", kind: "text" },
      { name: "pdu_model", label: "Rack PDUs", kind: "text" },
      { name: "pdu_sheet", label: "PDU data sheet", kind: "text" },
      { name: "pdu_input", label: "Connection per PDU", kind: "text" },
      { name: "pdu_outlets", label: "Outlets per PDU", kind: "text" },
      { name: "rack_units", label: "Rack units (U)", kind: "number", unit: "none", min: 42, max: 42 },
      { name: "mounting_depth", label: "Front to rear rails", kind: "length", unit: "mm", min: 261.9, max: 914.9 },
      { name: "it_load_kw", label: "Project IT load (kW)", kind: "number", unit: "none", min: 0 },
      { name: "service_depth", label: "Front service allowance", kind: "length", unit: "mm", min: 25, max: 6000 },
      { name: "rear_access", label: "Rear service allowance", kind: "length", unit: "mm", min: 25, max: 6000 },
    ],
    typeValues: {
      manufacturer: "APC / Schneider Electric", model_number: "AR3150", reference_type: "showcase:dc-server-rack-42u@1", material_id: steel, rack_units: 42,
      cut_sheet: "https://www.se.com/us/en/product/download-pdf/AR3150",
      reference_notes: "Schneider AR3150 p. 1. Discontinued 19 in, 750 W × 1070 D × 1991.4 H mm, 155.96 kg. Mounting depth 261.9–914.9 mm. Trim, rail offsets and entries schematic. Project PDUs share IT load equally at unity power factor in normal service. Verify failover duty and access separately.",
      pdu_model: "4 × APC AP8866 · two per path · 0U · 56 W × 51 D × 1829 H mm",
      pdu_sheet: "https://www.se.com/us/en/product/download-pdf/AP8866",
      pdu_input: "208 V 3-phase · IEC 60309 60 A 3P+PE · 1.82 m cord · 48 A rated · 17,300 VA",
      pdu_outlets: "6 × IEC C13 and 12 × IEC C19, 208 V",
      it_load_kw: 20, mounting_depth: 740, service_depth: 1100, rear_access: 900,
    },
    instanceParams: [
      { name: "row", label: "Row", kind: "text" }, { name: "aisle", label: "Aisle", kind: "text" },
      { name: "busway_a", label: "Busway A tap", kind: "text" }, { name: "busway_b", label: "Busway B tap", kind: "text" },
    ],
    connectors: [
      feed("power_a", "PDU A1 · AP8866", -feedX - socketOffset), feed("power_a2", "PDU A2 · AP8866", -feedX + socketOffset),
      feed("power_b", "PDU B1 · AP8866", feedX - socketOffset), feed("power_b2", "PDU B2 · AP8866", feedX + socketOffset),
      { id: "data", label: "Fiber entry", domain: "electrical", systemKind: "data", shape: "none",
        position: [0, feedY, top], direction: [0, 0, 1], flowDirection: "bidirectional" },
    ],
    geometry: cabinet(),
    clearances: [
      { id: "front_doors", name: "Front aisle", face: "left", purpose: "service_access", depth: { param: "service_depth" } },
      { id: "rear_doors", name: "Rear aisle", face: "right", purpose: "service_access", depth: { param: "rear_access" } },
    ],
    symbol: [
      { kind: "rect", center: [0, 0], size: [750, 1070], fill: "mask", pen: "medium" },
      { kind: "line", from: [-375, 453], to: [375, 453], pen: "thin" },
      { kind: "polyline", points: [[-200, 400], [0, 327], [200, 400]], closed: false, pen: "thin" },
    ],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
  },
};
