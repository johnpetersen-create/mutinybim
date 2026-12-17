// SPDX-License-Identifier: Apache-2.0
import { productBody, type PartTypeDefinition, type PartConnector } from "@permitzip/bim-kernel";
import { allowance, length, mm, signal, textField } from "./showcase-coordination";

const dark = "architecture.charcoal_metal", steel = "architecture.galvanized_steel";
const cedar = "architecture.cedar_siding", bronze = "architecture.bronze_fixture";
const limestone = "architecture.limestone", corten = "architecture.corten_steel";
const lens = "electrical.luminaire_diffuser";
type Assembly = Pick<PartTypeDefinition, "geometry" | "connectors" | "typeParams" | "typeValues" | "clearances">;

/** The sculpted meshes and their physical proxies have an authored size.
 * Vary working space independently to avoid stretching one representation. */
export function projectPiece(material: string, depth: number, detail: string) {
  const access = allowance("left", depth);
  return {
    typeParams: [textField("material_id", "Finish"), textField("reference_notes", "Project specification"), access.param],
    typeValues: { material_id: material, service_depth: depth,
      reference_notes: detail + " Project design at fixed size. Adjust the access zone independently of the sculpted model." },
    clearances: access.clearances,
  };
}

function feed(x: number, y: number, lighting = false): PartConnector {
  return { id: "power", label: "Floor feed", domain: "electrical", systemKind: "power",
    flowDirection: "in", shape: "none", direction: [0, 0, -1], position: [x, y, 0],
    voltage: 120, poles: 1, flow: mm("load_va"), loadClass: lighting ? "lighting" : "other", continuous: true };
}

export function consoleDesk(): Assembly {
  const { box, cylinder, geometry } = productBody();
  const access = allowance("left", 1067);
  // A rear wire duct and four legs keep each operator's knee space open.
  box(dark, 0, 0, 735, 3048, 914, 50);
  box(steel, 0, -385, 649, 2900, 106, 122);
  for (const x of [-1450, -450, 450, 1450]) {
    box(dark, x, 0, 354, 62, 100, 708);
    box(dark, x, 0, 15, 76, 762, 30);
    box(steel, x, 0, 693, 76, 690, 34);
  }
  for (const x of [-900, 0, 900]) {
    box(steel, x, -362, 772, 178, 108, 24);
    cylinder(steel, x, -362, mm("monitor_height", .5, 412), 22, mm("monitor_height", 1, -744));
    cylinder(dark, x, -326, mm("monitor_height"), 22, 86, "y");
    box(dark, x, -260, mm("monitor_height"), 760, 55, 440);
    box("architecture.bronze_mullion", x, -231, mm("monitor_height"), 738, 3, 412);
    box(dark, x, 225, 768, 470, 156, 16);
    cylinder(dark, x + 305, -350, 760, 31, 5);
  }
  box(steel, 0, -365, 294, 216, 104, 588);
  for (const x of [-54, 54]) cylinder(dark, x, -365, 12, 35, 24);
  return {
    typeParams: [textField("manufacturer", "Source"), textField("model", "Assembly"), textField("material_id", "Finish"),
      textField("reference_notes", "Design basis"), length("monitor_height", "Display centre above floor", 995, 1370),
      { name: "load_va", label: "Combined equipment allowance", kind: "number", unit: "va", min: 1 }, access.param],
    typeValues: { manufacturer: "Project millwork", model: "Three-position monitoring console", material_id: dark, monitor_height: 1060,
      reference_notes: "Custom 3048 × 914 mm console. Three 760 × 440 mm display envelopes. Combined 120 V feed and communications riser allowances. Coordinate equipment separately.",
      load_va: 900, service_depth: access.depth },
    geometry, connectors: [feed(-54, -365), signal("data", "Network bundle", [54, -365, 0], [0, 0, -1], "data")],
    clearances: access.clearances,
  };
}

export function finScreen(): Assembly {
  const { box, geometry } = productBody();
  const access = allowance("left", 457);
  for (const z of [120, 3597]) {
    box(bronze, 0, 0, z, 4724, mm("fin_depth"), 120);
    box(dark, 0, mm("fin_depth", .5), z, 4724, 6, 76);
    for (const x of [-2134, 0, 2134]) box(steel, x, mm("fin_depth", -.5, -40), z, 120, 80, 120);
  }
  for (let i = -5; i <= 5; i++) {
    const x = i * 457.2;
    box(cedar, x, 0, 1858.5, mm("fin_width"), mm("fin_depth"), 3357);
    for (const z of [208, 3509]) box(bronze, x, 0, z, mm("fin_width", 1, 8), mm("fin_depth", 1, 8), 56);
  }
  return {
    typeParams: [textField("material_id", "Fin finish"), textField("reference_notes", "Design basis"), access.param,
      length("fin_depth", "Blade depth", 130, 330), length("fin_width", "Blade width", 45, 105)],
    typeValues: { material_id: cedar, service_depth: access.depth, fin_depth: 260, fin_width: 76,
      reference_notes: "Project screen with eleven blades at 457.2 mm centres. Shoes and bracket projections track the blade sizes. Coordinate structure and fixings separately." },
    geometry, connectors: [], clearances: access.clearances,
  };
}

export function illuminatedSign(): Assembly {
  const { box, cylinder, geometry } = productBody();
  const access = allowance("left", 914);
  box(limestone, 0, 0, 180, 3658, 671, 360);
  box(limestone, 218, 0, 1040, 2764, 427, 1360);
  box(corten, -1384, 0, 1120, 420, 488, 1520);
  box(corten, 218, 0, 1730, 2790, 444, 20);
  for (const side of [-1, 1]) {
    box(corten, 218, side * 223.5, mm("band_height"), 2530, 20, 380);
    box(lens, 218, side * 239, mm("band_height", 1, 147), 2496, 11, 16);
    box(dark, 218, side * 250, mm("band_height", 1, 165), 2528, 42, 20);
  }
  box(dark, -1384, 248, 667, 284, 8, 427);
  for (const x of [-1440, -1328]) cylinder(steel, x, 0, 18, 31, 36);
  return {
    typeParams: [textField("material_id", "Finish"), textField("reference_notes", "Design basis"), access.param,
      length("band_height", "Band centre above grade", 640, 1500),
      { name: "load_va", label: "Driver allowance", kind: "number", unit: "va", min: 1 }],
    typeValues: { material_id: limestone, service_depth: access.depth, band_height: 1190, load_va: 72,
      reference_notes: "Custom limestone and weathering steel sign. Two concealed LED strips. Confirm feed, dimming and driver selection with sign supplier." },
    geometry, connectors: [feed(-1440, 0, true), signal("control", "Lighting control", [-1328, 0, 0], [0, 0, -1])],
    clearances: access.clearances,
  };
}
