// SPDX-License-Identifier: Apache-2.0
import { productBody, type PartConnector, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { allowance, length, mm, signal, textField } from "./showcase-coordination";

const steel = "electrical.switchgear_ansi61";
const dark = "architecture.charcoal_metal";
const plate = "architecture.galvanized_steel";
const enamel = "architecture.equipment_enamel";
const pad = "civil.concrete_sidewalk";
const copper = "electrical.copper_busbar";
const screen = "electrical.luminaire_diffuser";

const exl = "https://www.power-solutions.com/wp-content/uploads/2026/07/Vertiv-Liebert-EXL-UPS.pdf";
const refs = {
  board: {
    url: "https://www.eaton.com/content/dam/eaton/products/design-guides---consultant-audience/legacy-panelboards-and-switchboards/eaton-switchboards-cag-lv-tb01500003e-tab212.pdf",
    notes: "Eaton consulting guide table 21.2-4. A 4000 A fixed main can use a 36 × 48 in section. Four 36 in bays, 90 in frame height, cable box and feeder layout are a project arrangement. Confirm rear access and fault duty.",
  },
  ups: {
    url: exl,
    notes: "Liebert EXL S1, Technical Specifications, standard I/O. 104.5 × 36 × 79.1 in, 4667 lb, NEMA 1. Three-wire 480 V AC in and out. Nominal battery 480 V DC, float 540 V. Pad and top distribution are project additions.",
  },
  battery: {
    url: exl,
    notes: "EXL S1 battery interface reference only. 48 × 36 × 78 in and the 15 min runtime target are project allowances. Confirm chemistry, capacity, strings and cabinet with the selected UPS vendor.",
  },
  generator: {
    url: "https://www.petersonpower.com/sites/default/files/products/documents/1504777586-22771.pdf",
    notes: "Cat 3516C Tier 4 Final, 60 Hz, standby DM9368-01. Open set reference 6796.6 × 2378.7 × 2964.8 mm, 16874 kg. Aftertreatment 3446.3 × 1537.3 × 895.1 mm. Housing, integral tank and stack are project allowances. Verify external fuel and DEF provisions.",
  },
  transformer: {
    url: "https://www.maddox.com/products-and-services/padmount/2500kva",
    notes: "Maddox dimensional comparison only. Typical 2500 kVA H × W × D is 78 × 75.5 × 84 in, 545 gal, 14246 lb. The original 13.8 kV utility design and termination layout require utility approval.",
  },
};

type Unit = keyof typeof refs;
const upsWidth = 104.5 * 25.4;
const upsDepth = 36 * 25.4;
const upsHeight = 79.1 * 25.4;
const txWidth = 75.5 * 25.4;
const txDepth = 84 * 25.4;
const txHeight = 78 * 25.4;
const txPad = 200;
const genTop = 4262;

export function equipmentNotes(unit: Unit) {
  const access = allowance("left", unit === "transformer" ? 3048 : 1219.2);
  const params = [
    access.param, textField("cut_sheet", unit === "battery" ? "UPS interface literature" : "Reference literature"),
    textField("reference_notes", "Dimensional basis"),
  ];
  const values: PartTypeDefinition["typeValues"] = {
    service_depth: access.depth, cut_sheet: refs[unit].url,
    reference_notes: refs[unit].notes + " Entries, face details and access zones are for coordination only.",
  };
  if (unit === "generator") {
    params.push(length("stack_diameter", "Project stack diameter", 350, 650), length("stack_rise", "Stack above roof", 1300, 3900));
    values.stack_diameter = 457.2;
    values.stack_rise = 1830;
  } else if (unit === "transformer") {
    params.push(length("entry_spacing", "Primary to secondary entries", 600, 1200));
    values.entry_spacing = 900;
  } else {
    params.push(length("control_offset", "Controls entry from centreline", 50, 255));
    values.control_offset = 180;
  }
  return { params, values, clearances: access.clearances };
}

type Electrical = Pick<PartTypeDefinition, "connectors" | "geometry" | "clearances">;

/** Inlet and bus locations are the existing campus feeder datums. Equipment
 * height excludes the concrete base and the project wireway above the cabinet. */
export function lineup(unit: "ups" | "board" | "battery"): Electrical {
  const board = unit === "board", battery = unit === "battery";
  const w = board ? 3657.6 : battery ? 1219.2 : upsWidth;
  const h = board ? 2286 : battery ? 1981.2 : upsHeight;
  const d = board ? 1219.2 : upsDepth;
  const z = h + 100;
  const top = board ? 2746 : battery ? z : 2301;
  const { geometry, box, cylinder } = productBody();
  const paint = board ? steel : dark;
  const bays = battery ? 2 : 4;
  const pitch = w / bays;
  box(pad, 0, 0, 50, w + 100, d + 100, 100);
  box(plate, 0, 0, 138, w, d, 76);
  box(paint, 0, -26, 138 + h / 2, w, d - 52, h - 76);
  const y = d / 2;
  for (let i = 0; i < bays; i++) {
    const x = (i + 0.5) * pitch - w / 2;
    box(paint, x, y - 44, 110 + h / 2, pitch - 7, 16, h - 160);
    for (let j = 0; j < 3; j++) box(board ? dark : steel, x, y - 34, 270 + j * 48, pitch - 96, 5, 9);
    for (const dz of [0, 1300]) cylinder(plate, x - pitch / 2 + 18, y - 27, 432 + dz, 9, 76);
    box(plate, x + pitch / 2 - 42, y - 19, 1180, 26, 31, 153);
    if (board) {
      for (let j = 0; j < (i === 0 ? 1 : 3); j++) {
        const at = 800 + j * 350;
        box(dark, x, y - 27, at, pitch * .51, 20, i === 0 ? 420 : 206);
        box(plate, x, y - 12, at, pitch * .23, 24, 31);
      }
    } else {
      for (let j = 0; j < 5; j++) box(steel, x, y - 33, 520 + j * 267, pitch - 140, 9, 29);
    }
    if (i === 0 || board) {
      box(dark, x, y - 23, z - 265, 252, 26, 151);
      box(screen, x, y - 8, z - 265, 211, 4, 112);
    }
  }
  if (!battery) box(steel, 0, 0, (top + z) / 2, board ? 1200 : 1520, 600, top - z);
  const connectors: PartConnector[] = [];
  if (!battery) {
    for (const [i, name] of ["feeder", "bus"].entries()) {
      const x = i ? 0 : -300;
      cylinder(copper, x, 0, top - 12, 81, 24);
      connectors.push({ id: name, label: i ? "Project output bus" : "Incoming feeder", domain: "electrical", systemKind: "power", shape: "none",
        voltage: { param: "voltage" }, poles: 3, position: [x, 0, top], direction: [0, 0, 1], role: i ? "source" : "load", flowDirection: i ? "out" : "in" });
    }
  }
  cylinder(plate, mm("control_offset"), 182, top - 5, 22, 10);
  connectors.push(signal("monitor", "Remote monitoring", [mm("control_offset"), 182, top], [0, 0, 1]));
  if (!board) {
    connectors.push({ id: "battery", label: "Battery DC pair · nominal 480 V", domain: "electrical", systemKind: "electrical.battery_dc", shape: "none",
      position: [272, -120, top], direction: [0, 0, 1], voltage: 480, flowDirection: "bidirectional" });
    for (const x of [222, 322]) cylinder(copper, x, -120, top - 12, 31, 24);
  }
  const clearances = equipmentNotes(unit).clearances;
  if (board && clearances[0]) {
    // This lineup faces +Y (the clearance resolver's "left" face).
    clearances[0] = { ...clearances[0], id: "nec-110-26", name: "NEC 110.26 Working Space", cite: "NEC 110.26(A)(1)" };
  }
  return { geometry, connectors, clearances };
}

export function transformer(): Electrical {
  const { box, cylinder, geometry } = productBody();
  const w = txWidth, d = txDepth, h = txHeight;
  const front = d / 2;
  box(pad, 0, 0, txPad / 2, 2743, 2438, txPad);
  box(steel, 0, -340, txPad + h / 2, w - 430, d - 705, h - 40);
  box(enamel, 0, -340, txPad + h - 15, w - 368, d - 680, 30);
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 14; i++) box(steel, sign * (w / 2 - 106), -920 + 91 * i, 1215, 212, 24, h - 355);
    for (const z of [402, 1995]) cylinder(plate, sign * (w / 2 - 181), -320, z, 33, 1260, "y");
    box(steel, sign * w / 4, front - 319, txPad + h / 2, w / 2 - 8, 568, h);
    box(dark, sign * 56, front - 18, 1270, 42, 35, 187);
    for (const i of [-1, 0, 1]) cylinder(plate, sign * (w / 2 - 29), front - 18, 1240 + 610 * i, 15, 116);
    box(dark, mm("entry_spacing", sign * .5), front - 299, 25, 447, 338, 50);
  }
  const connectors: PartConnector[] = [
    { id: "primary", label: "Utility primary", domain: "electrical", systemKind: "power", shape: "none", voltage: mm("primary_kv", 1000), poles: 3, role: "load", flowDirection: "in", direction: [0, 0, -1], position: [mm("entry_spacing", -.5), front - 299, 0] },
    { id: "secondary", label: "480Y/277 V secondary", domain: "electrical", systemKind: "power", shape: "none", voltage: mm("secondary_v"), poles: 3, role: "source", flowDirection: "out", direction: [0, 0, -1], position: [mm("entry_spacing", .5), front - 299, 0] },
  ];
  return { connectors, geometry, clearances: equipmentNotes("transformer").clearances };
}

export function standbyGenerator(): Electrical {
  const { box, cylinder, geometry } = productBody();
  const base = 962, roof = genTop;
  const mid = (base + roof) / 2;
  box(pad, 0, 0, 100, 7620, 3048, 200);
  box(dark, 0, 0, 581, 7163, 2682, 762);
  for (let i = 0; i < 5; i++) box(plate, -3240 + i * 1620, 0, 590, 36, 2700, 724);
  box(enamel, 0, 0, mid, 7000, 2480, roof - base);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = -2200 + i * 2200;
      box(steel, x, s * 1249, mid, 2180, 18, 3010);
      for (const z of [1510, 3520]) cylinder(dark, x - 1049, s * 1269, z, 11, 123);
      box(dark, x + 1005, s * 1273, 2170, 33, 30, 173);
      for (let j = 0; j < 2; j++) box(dark, x, s * 1264, 3380 + j * 139, 1612, 15, 67);
    }
    for (let j = 0; j < 7; j++) box(dark, s * 3510, 0, mid - 1080 + j * 360, 20, 2110, 128);
  }
  box(plate, -900, 0, roof + 895.1 / 2, 3446.3, 1537.3, 895.1);
  cylinder(dark, -1800, 0, mm("stack_rise", .5, roof), mm("stack_diameter", .5), mm("stack_rise"));
  for (const z of [roof + 916, roof + 1120]) cylinder(plate, -1800, 0, z, mm("stack_diameter", .5, 20), 33);
  box(steel, 2700, 0, roof - 12, 380, 280, 24);
  const connectors: PartConnector[] = [
    { id: "load", label: "Generator output", domain: "electrical", systemKind: "power", shape: "none", voltage: { param: "voltage" }, poles: 3, role: "source", flowDirection: "out", direction: [0, 0, 1], position: [2700, 0, roof] },
    signal("start", "Remote start and alarms", [2900, 230, roof], [0, 0, 1]),
    { id: "intake", label: "Outside air · cooling and combustion", domain: "duct", systemKind: "mechanical.combustion_air", shape: "rect", width: 2110, height: 2220, position: [3520, 0, mid], direction: [1, 0, 0], flowDirection: "in", openAsDesigned: true, endType: "mechanical.atmosphere" },
    { id: "radiator", label: "Radiator discharge", domain: "duct", systemKind: "exhaust_air", shape: "rect", width: 2110, height: 2220, position: [-3520, 0, mid], direction: [-1, 0, 0], flowDirection: "out", flow: 93972, openAsDesigned: true, endType: "mechanical.atmosphere" },
    { id: "exhaust", label: "Engine exhaust stack", domain: "duct", systemKind: "mechanical.flue", shape: "round", diameter: mm("stack_diameter"), position: [-1800, 0, mm("stack_rise", 1, roof)], direction: [0, 0, 1], flow: 16301.3, flowDirection: "out", openAsDesigned: true, endType: "mechanical.atmosphere" },
  ];
  return { connectors, geometry, clearances: equipmentNotes("generator").clearances };
}
