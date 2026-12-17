import { productBody, type Dim, type LibraryEntry, type PartConnector, type SymbolPrimitive } from "@permitzip/bim-kernel";
import { MECHANICAL_MATERIAL as m } from "../materials";
import { family, rating } from "./ventilation-products";

const inch = 25.4;
const dark = "architecture.charcoal_metal", steel = m.galvanizedDuct, enamel = m.ahuEnamel;
const slab = (w: number, d: number): SymbolPrimitive => ({ kind: "rect", center: [0, 0], size: [w, d], pen: "medium", fill: "mask" });
type Point = PartConnector["position"];
type Axis = PartConnector["direction"];
const down: Axis = [0, 0, -1], up: Axis = [0, 0, 1];

function feeder(position: Point, voltage: number, direction: Axis, id = "power"): PartConnector {
  return { id, label: voltage + " V · 3 phase", domain: "electrical", systemKind: "power", shape: "none",
    position, voltage, poles: 3, direction, role: "load", flowDirection: "in", loadClass: "hvac" };
}
function bms(position: Point, direction: Axis): PartConnector {
  return { id: "bms", label: "Building controls", domain: "electrical", systemKind: "electrical.controls",
    shape: "none", position, direction, flowDirection: "bidirectional" };
}
function water(id: string, label: string, isSupply: boolean, source: boolean, position: Point, direction: Axis, diameter: Dim, endType: string): PartConnector {
  return { id, label, domain: "pipe", systemKind: isSupply ? "chilled_water_supply" : "chilled_water_return", shape: "round",
    direction, diameter, position, endType, role: source ? "source" : "load", flowDirection: source === isSupply ? "out" : "in" };
}

function perimeter(version: string) {
  const w = 118.4 * inch, d = 40.3 * inch, h = 76.2 * inch;
  const { geometry, box, cylinder } = productBody();
  const z = (add: number): Dim => ({ param: "stand", add });
  const post: Dim = { param: "stand", scale: 0.5 };
  const ports: PartConnector[] = [];
  box(enamel, 0, 0, z(h / 2), w - 16, d - 12, h);
  const symbol = [slab(w, d)];
  for (const s of [-1, 1]) {
    box(dark, 0, s * 465, z(-20), 2961, 45, 40);
    box(dark, s * 1456, 0, z(-20), 45, 973, 40);
    for (const x of [-1456, 0, 1456]) {
      box(steel, x, s * 465, post, 44, 44, { param: "stand" });
      box(dark, x, s * 465, 5, 80, 80, 10);
    }
  }
  // Six 18½ × 37 in return filters over three EC blower bays.
  for (let i = -1; i <= 1; i++) {
    const x = 953 * i;
    for (const s of [-1, 1]) {
      box(dark, x, 241 * s, z(h - 1), 940, 470, 2);
      box(steel, x, 241 * s, z(h + 1), 910, 438, 2);
      box(dark, x, 241 * s, z(h + 3), 8, 438, 3);
    }
    cylinder(dark, x, 0, z(-2), 367, 4);
    cylinder(steel, x, 0, z(-9), 152, 14);
    box(dark, x, -d / 2 + 5, z(h / 2), 951, 10, h - 36);
    box(enamel, x, -d / 2, z(h / 2), 938, 10, h - 50);
    box(dark, x + 385, -d / 2 - 9, z(930), 29, 11, 149);
    symbol.push({ kind: "circle", center: [x, 0], radius: 367, pen: "thin" });
  }
  box(dark, -880, -d / 2 - 12, z(1490), 234, 20, 156);
  box(m.diffuserWhite, -880, -d / 2 - 25, z(1490), 210, 6, 128);
  // The manual fixes the service region (bottom right). Local centers
  // represent field tails within that region, not factory punch locations.
  for (const supply of [true, false]) {
    const y = supply ? 290 : 120;
    cylinder(steel, 1404, y, post, 2.125 * inch / 2, { param: "stand" });
    ports.push({ ...water(supply ? "chw_in" : "chw_out", supply ? "CHW supply" : "CHW return", supply, false,
      [1404, y, 0], down, 2.125 * inch, "mechanical.brazed"), flow: { param: "flow_gpm" } });
  }
  for (const [x, od] of [[1360, 1.125], [1440, 0.25]] as const) cylinder(steel, x, -100, post, od * inch / 2, { param: "stand" });
  ports.push(
    { id: "condensate", label: "Gravity drain · copper OD", domain: "pipe", systemKind: "condensate", direction: down, position: [1360, -100, 0], shape: "round", diameter: 1.125 * inch, flowDirection: "out", endType: "mechanical.brazed" },
    { id: "humidifier", label: "Steam humidifier feed · OD", domain: "pipe", systemKind: "domestic_cold_water", direction: down, position: [1440, -100, 0], shape: "round", diameter: 0.25 * inch, flowDirection: "in", endType: "plumbing_gas.compression" },
    { id: "return", label: "Free return", domain: "duct", systemKind: "return_air", direction: up, position: [0, 0, z(h + 4.5)], shape: "rect", width: 2846, height: 952, flowDirection: "in", flow: { param: "airflow" }, endType: "mechanical.atmosphere", openAsDesigned: true },
    { id: "supply", label: "Underfloor discharge", domain: "duct", systemKind: "supply_air", direction: down, position: [0, 0, 0], shape: "rect", width: 2846, height: 885, role: "source", flowDirection: "out", flow: { param: "airflow" }, endType: "mechanical.atmosphere", openAsDesigned: true },
    feeder([1300, -340, 0], 460, down), bms([1390, -340, 0], down),
  );
  return family(version, "perimeter-crah-180", "Perimeter chilled-water air handler", {
    stand: 18 * inch, flow_gpm: 83, airflow: 18000, sensible_kw: 150.1, mca: 28.7, mfs: 30,
  }, [
    rating("stand", "18 in adjustable floor stand", "mm", 17 * inch, 20 * inch),
    rating("flow_gpm", "Design chilled water", "gpm"), rating("airflow", "Design air", "cfm"),
    rating("sensible_kw", "Reference sensible capacity", "kw"), rating("mca", "Minimum circuit ampacity", "a"), rating("mfs", "Maximum fuse", "a"),
  ], symbol, {
    manufacturer: "STULZ", model: "CyberAir CFD-180-C", material: enamel, geometry, connectors: ports, access: ["front", 914],
    sheet: "https://www.stulz.com/fileadmin/user_upload/Others/STULZ_CyberAir_CW_Engineering_Manual.pdf",
    reference: "CyberAir CW pp. 14–16, 33, 77, 82. Downflow, humidification, gravity drain, no reheat. Reference 150.1 kW sensible at 85°F DB / 65.9°F WB, 45°F EWT, 14°F rise, 83 gpm. Copper OD. Confirm pipe centers, air openings, floor cutout and site access.",
  });
}

function distribution(version: string) {
  const w = 900, d = 1200, h = 2090;
  const { geometry, box, cylinder } = productBody();
  const ports: PartConnector[] = [];
  box(enamel, 0, 0, h / 2, w, d - 50, h - 38);
  for (const s of [-1, 1]) {
    box(dark, s * 381, 0, 50, 103, d - 60, 100);
    box(dark, 0, s * 581, 1075, w - 18, 14, 1980);
    box(enamel, 0, s * 592, 1075, w - 49, 15, 1945);
    for (const z of [186, 1000, 1950]) cylinder(steel, -418, s * 593, z, 7, 76);
    box(dark, 378, s * 599, 1013, 28, 10, 161);
    for (let i = 0; i < 6; i++) box(dark, 0, s * 600, 250 + 29 * i, 680, 4, 13);
  }
  box(dark, 0, -600, 1619, 362, 12, 250);
  box(m.diffuserWhite, 0, -608, 1619, 300, 6, 191);
  const symbol = [slab(w, d)];
  // Four field interfaces, two separate water circuits. Never imply
  // manufacturer sizing where the flyer specifies only the envelope.
  for (const primary of [true, false]) for (const supply of [true, false]) {
    const x = primary ? -215 : 215, y = supply ? 337 : 55;
    const id = (primary ? "facility_" : "technology_") + (supply ? "supply" : "return");
    const param = primary ? "facility_mm" : "technology_mm";
    cylinder(steel, x, y, h - 25, { param, scale: 0.5 }, 50);
    cylinder(dark, x, y, h - 6, { param, scale: 0.5, add: 30 }, 12);
    symbol.push({ kind: "circle", center: [x, y], radius: { param, scale: 0.5, add: 30 } });
    ports.push(water(id, (primary ? "Facility " : "Technology ") + (supply ? "supply" : "return"),
      supply, !primary, [x, y, h], up, { param }, "plumbing_gas.flanged"));
  }
  ports.push(feeder([-290, -310, h], 400, up), bms([290, -310, h], up));
  return family(version, "liquid-cdu-830", "Liquid-to-liquid coolant distribution unit", {
    facility_mm: 101.6, technology_mm: 101.6, capacity_kw: 830,
  }, [
    rating("facility_mm", "Field facility adapter", "mm", 50, 180), rating("technology_mm", "Field technology adapter", "mm", 50, 180),
    rating("capacity_kw", "Rated heat exchange", "kw"),
  ], symbol, {
    manufacturer: "STULZ", model: "CyberCool SCR14103 W · 2+1", material: enamel, geometry, connectors: ports, access: ["front", 1000],
    sheet: "https://www.stulz.com/fileadmin/user_upload/products/Brochures_Manuals/CyberCool_CMU/STULZ_CyberCool_CDU_Flyer_2603_EN.pdf",
    reference: "CyberCool CDU technical data. 830 kW at 32°C facility / 36°C technology supply, 400 V 3-phase 50 Hz. 900 × 1200 × 2090 mm. Coordinate separate water networks. Field adapters, finishes, all port locations, terminations, loads and access require supplier review.",
  });
}

function chiller(version: string) {
  const w = 9960, d = 2235, h = 2499;
  const { geometry, cylinder, box } = productBody();
  const symbol = [slab(w, d)];
  const ports: PartConnector[] = [];
  box(steel, 0, 0, 88, w - 48, d, 176);
  box(enamel, -4260, 0, 1190, 1300, d - 190, 2028);
  for (const s of [-1, 1]) {
    box(dark, -4924, s * 496, 1190, 28, 975, 1992);
    box(enamel, -4950, s * 496, 1190, 25, 961, 1972);
    cylinder(steel, -4970, s * 98, 920, 44, 20, "x");
    cylinder(dark, -1510, s * 515, 574, 314, 3680, "x");
    box(steel, 695, s * 1084, 2216, 8550, 59, 65);
  }
  // 6V condenser. Keep all 12 fan disks and the structural bays within
  // the 64 primitive budget by sharing the two rails across all six bays.
  for (let i = 0; i < 6; i++) {
    const x = -2800 + i * 1390;
    box(dark, x, 0, 1540, 1328, 1987, 1252);
    box(steel, x - 678, 0, 1185, 49, d - 72, 2130);
    for (const side of [-1, 1]) {
      const y = side * 520;
      cylinder(steel, x, y, 2315, 514, 186);
      cylinder(dark, x, y, 2453.5, 476.5, 91);
      cylinder(steel, x, y, h - 10, 127, 20);
      symbol.push({ kind: "circle", center: [x, y], radius: 476.5, pen: "thin" });
    }
  }
  // Standard length with free cooling, no pump package and field flange
  // adapters. The free cooling selection overrides the evaporator pipe size.
  for (const supply of [true, false]) {
    const x = (supply ? 4475 : 6881) - w / 2;
    const y = supply ? -880 : 880;
    const z = supply ? 519 : 554;
    cylinder(steel, x, y, z, 76.2, 396, "y");
    cylinder(dark, x, y + Math.sign(y) * 183, z, 164, 30, "y");
    ports.push({ ...water(supply ? "outlet" : "inlet", supply ? "CHW supply" : "CHW return", supply, true,
      [x, y + Math.sign(y) * 198, z], [0, Math.sign(y), 0], 152.4, "plumbing_gas.flanged"), flow: { param: "flow_gpm" } });
  }
  ports.push(feeder([-4980, -98, 920], 460, [-1, 0, 0]), bms([-4980, 98, 920], [-1, 0, 0]));
  return family(version, "air-cooled-chiller-250", "Air-cooled screw chiller", {
    cooling_tons: 250, flow_gpm: 600, fan_count: 12,
  }, [
    rating("cooling_tons", "Nominal cooling", "tons"), rating("flow_gpm", "Design chilled water", "gpm", 288, 1055), rating("fan_count", "Fans", "count"),
  ], symbol, {
    manufacturer: "Trane", model: "Ascend ACR 250 · 6V DFC1", material: steel, geometry, connectors: ports, access: ["left", 1524],
    sheet: "https://elibrary.tranetechnologies.com/public/commercial-hvac/Literature/Product%20Catalog/AC-PRC005E-EN_07102026.pdf",
    reference: "AC-PRC005E pp. 15, 19, 26, 29, 32, 38–39. Standard length with direct free cooling and two-pass evaporator. Project flow within evaporator bounds only. Confirm glycol, flows, field flange adapters, connection coordinates, wiring and setbacks on ordered drawings.",
  });
}

export function coolingFamilies(version: string): LibraryEntry[] {
  return [...perimeter(version), ...distribution(version), ...chiller(version)];
}
