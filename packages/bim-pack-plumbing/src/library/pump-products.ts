import { productBody, productOption, type Dim, type LibraryEntry, type ParamDef, type PartConnector, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { PLUMBING_MATERIAL as M } from "../materials";

const inch = 25.4;
const blue = "plumbing_gas.equipment_enamel_blue";
const grey = "plumbing_gas.equipment_enamel_grey";
const concrete = "architecture.concrete";
const param = (name: string, scale = 1, add = 0): Dim => ({ param: name, scale, add });
const length = (name: string, label: string, min = 1, max?: number): ParamDef => ({ name, label, kind: "length", unit: "mm", min, max });
const number = (name: string, label: string, unit: ParamDef["unit"] = "none"): ParamDef => ({ name, label, kind: "number", unit, min: 0 });
const text = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });

// Generic BP/SP loads, shutoff figures, and working zones belong to the starter
// assumptions. Keep instance inputs, including the project hydraulic duty.
function basis(base: LibraryEntry, extra: ParamDef[], symbol: PartTypeDefinition["symbol"]): LibraryEntry {
  const definition = base.definition;
  const typeValues = { ...definition.typeValues };
  const omit = ["pump_shutoff_head_ft", "default_connection_type", "basin_volume_gal"];
  for (const name of omit) delete typeValues[name];
  const typeParams = [...definition.typeParams.filter(p => !omit.includes(p.name)), ...extra];
  return { id: base.id, definition: { ...definition, typeParams, typeValues, clearances: [], symbol } };
}

function booster(base: LibraryEntry, gpm: 20 | 60): LibraryEntry {
  // VSPV drawing p.15. Each pair of flanges is on the same end of the skid.
  // A / D / E / F / J in the 2060 and 6060 rows, pp.16 and 18.
  const [width, elevation, spacing, skidDepth, height] = gpm === 60
    ? [52 * inch, 7.5 * inch, 26 * inch, 14 * inch, 44 * inch]
    : [36 * inch, 7 * inch, 24 * inch, 12 * inch, 34 * inch];
  const bore = (gpm === 60 ? 2.5 : 2) * inch;
  const { box, cylinder, geometry } = productBody();
  const mid = width / 2;
  const headerLength = width * 0.81;
  const panelX = width * 0.37;
  const motorX = [-width * 0.29, width * 0.11];
  const z = param("header_elevation");
  const motorTop = height * 0.84;
  const symbol: PartTypeDefinition["symbol"] = [
    { kind: "rect", center: [0, 0], size: [width, skidDepth], fill: "mask", pen: "medium" },
    { kind: "rect", center: [panelX, 0], size: [width * 0.26, 148], pen: "thin" },
  ];
  box(blue, 0, 0, 7, width, skidDepth, 14);
  box(blue, 0, 0, 56, width, skidDepth - 46, 84);
  box(blue, 0, 0, 105, width, skidDepth, 14);
  // Four H holes on centres C x G. The plan records actual diameters.
  // Circular face marks on solids show recesses without Boolean cuts.
  const anchorX = (gpm === 60 ? 22 : 14) * inch;
  const anchorY = (gpm === 60 ? 6 : 5) * inch;
  for (const x of [-anchorX, anchorX]) {
    for (const y of [-anchorY, anchorY]) {
      symbol.push({ kind: "circle", center: [x, y], radius: inch / 4, pen: "thin" });
    }
  }
  const connectors: PartConnector[] = [];
  for (const s of [-1, 1]) {
    const y = param("header_centres", s / 2);
    const x = -mid + headerLength / 2;
    symbol.push({ kind: "rect", center: [x, y], size: [headerLength, param("connection_size", 1, 10)], pen: "medium" });
    cylinder(M.stainless304, x, y, z, param("connection_size", 0.5, 5), headerLength, "x");
    cylinder(M.stainless304, -mid + 9, y, z, param("connection_size", 0.5, 56), 18, "x");
    cylinder(M.blackIronGas, -mid, y, z, param("connection_size", 0.5), 1, "x");
    cylinder(grey, headerLength - mid - 7, y, z, param("connection_size", 0.5, 12), 14, "x");
    cylinder(M.stainless316, -mid + 77, y, param("header_elevation", 1, 79), 8, 94);
    cylinder(grey, -mid + 77, y, param("header_elevation", 1, 146), 32, 21, "y");
    cylinder(M.pvcDwv, -mid + 77, param("header_centres", s / 2, -11), param("header_elevation", 1, 146), 28, 2, "y");
    connectors.push({
      id: s > 0 ? "in" : "out", label: s > 0 ? "Suction flange" : "Discharge flange",
      domain: "pipe", systemKind: "domestic_cold_water", shape: "round", endType: "plumbing_gas.flanged",
      position: [-mid, y, z], direction: [-1, 0, 0], diameter: param("connection_size"),
      flowDirection: s > 0 ? "in" : "out", role: "passthrough",
    });
  }
  for (const x of motorX) {
    symbol.push({ kind: "circle", center: [x, 0], radius: 98, pen: "medium" });
    cylinder(M.stainless304, x, 0, z, 28, param("header_centres"), "y");
    for (const s of [-1, 1]) {
      cylinder(M.stainless316, x, param("header_centres", s * 0.31), z, 48, 88, "y");
      box(M.castBrass, x, param("header_centres", s * 0.31), param("header_elevation", 1, 57), 23, 108, 15);
    }
    box(grey, x, 0, 122, 232, 192, 20);
    cylinder(M.stainless316, x, 0, z, 104, 100);
    cylinder(M.stainless316, x, 0, motorTop * 0.3 + 100, 87, motorTop * 0.6 - 200);
    for (const h of [0.43, 0.6]) cylinder(M.stainless304, x, 0, h * motorTop, 93, 13);
    cylinder(grey, x, 0, motorTop * 0.8, 94, motorTop * 0.4);
    cylinder(M.stainless304, x, 0, motorTop - 16, 99, 32);
    cylinder(grey, x, 0, motorTop, 78, 1);
    for (const y of [-36, 36]) {
      box(M.stainless304, x, y, motorTop + 1, 144, 10, 2);
    }
    for (const side of [-1, 1]) box(M.stainless316, x + side * 91, 0, 0.42 * motorTop, 9, 13, 0.42 * motorTop);
    box(M.stainless304, x, -120, motorTop * 0.63, 152, 110, motorTop * 0.31);
    box(blue, x, -179, motorTop * 0.68, 66, 9, 45);
    cylinder(grey, x, -181, motorTop * 0.59, 16, 13, "y");
  }
  box(blue, panelX, 0, height / 2, 90, 90, height - 170);
  box(M.stainless304, panelX, 0, height - 118, width * 0.26, 148, 236);
  box(grey, panelX, -79, height - 98, 165, 11, 52);
  for (const x of [-45, 0, 45]) cylinder(x === 45 ? M.castBrass : blue, panelX + x, -83, height - 169, 13, 19, "y");
  connectors.push(
    { id: "power", label: "Single feeder to monitor panel", domain: "electrical", systemKind: "power", flowDirection: "in", shape: "none", position: [panelX - 40, 0, height], direction: [0, 0, 1], voltage: param("voltage"), poles: 3, loadClass: "motor" },
    { id: "bms", label: "BMS interface (optional)", domain: "electrical", systemKind: "electrical.controls", flowDirection: "bidirectional", shape: "none", position: [panelX + 40, 0, height], direction: [0, 0, 1], openAsDesigned: true },
  );
  return productOption(basis(base, [
    length("header_centres", "Manifold spacing"), length("header_elevation", "Manifold centre above base"),
    number("system_max_gpm", "Maximum package flow", "gpm"),
    number("anchor_spacing", "Anchor spacing (in)"), number("package_weight_lb", "Package weight (lb)"),
  ], symbol), {
    manufacturer: "Federal Pump", model: "VSPV-" + gpm + "60-2-D",
    sheet: "https://federalpump.com/wp-content/uploads/2018/07/VSPV-Duplex-Vertical-VFD-Booster.pdf",
    reference: "VSPV pp. 3–4, 7, 15 and " + (gpm === 60 ? "18" : "16") + ". Duplex, " + gpm + " GPM per pump at 60 psi. 304 manifolds, 316 casings. Panel, flange and valve details schematic. Assumes 208 V three-phase, confirm supply, load and dimensions with factory.",
    values: {
      width, height, depth: spacing + bore + 112, connection_size: bore,
      header_centres: spacing, header_elevation: elevation, anchor_spacing: gpm === 60 ? 44 : 28,
      voltage: 208, package_weight_lb: gpm === 60 ? 940 : 490, pump_rated_gpm: gpm, system_max_gpm: 2 * gpm,
      pump_rated_head_ft: 139, pump_boost_psi: 60, motor_hp: gpm === 60 ? 5 : 1.5,
    },
    material: M.stainless316, geometry, connectors, access: ["right", 914.4],
  });
}

function sump(base: LibraryEntry): LibraryEntry {
  // Series C p.10: x at shaft, y through discharge. The cutaway pit is a
  // project selection at the p.5 minimum diameter, not part of the pump SKU.
  const { box, cylinder, geometry } = productBody();
  const r = 12 * inch;
  const pit = 30 * inch;
  const offset = 4.82 * inch;
  const dischargeHeight = 3.17 * inch;
  const pumpR = 6.45 * inch / 2;
  const sole = 1.22 * inch;
  const height = 13.7 * inch;
  const wall = 12;
  const body = M.castIronDwv;
  const arc = (radius: number, reverse: boolean): [number, number][] => Array.from({ length: 29 }, (_, i) => {
    const a = Math.PI * ((reverse ? 28 - i : i) / 24 - 1 / 12);
    return [Math.cos(a) * radius, Math.sin(a) * radius];
  });
  cylinder(M.hdpe, 0, 0, -wall / 2, r + wall, wall);
  geometry.push({ kind: "extrusion", profile: [...arc(r + wall, false), ...arc(r, true)], z: 0, height: pit, material: M.hdpe });
  geometry.push({ kind: "extrusion", profile: [...arc(r + 22, false), ...arc(r - 12, true)], z: pit - 15, height: 15, material: M.castIronDwv });
  // The front of the field cover is sectioned away with the pit.
  geometry.push({ kind: "extrusion", profile: [...arc(r, false), [0, 0]], z: pit - 6, height: 6, material: M.castIronDwv });
  cylinder(M.pvcDwv, 0, r + 16, pit - 160, param("inlet_size", 0.5, 5), 100, "y");
  cylinder(M.hdpe, 0, r + 18, pit - 160, param("inlet_size", 0.5, 20), 24, "y");
  for (const [x, y] of [[-48, -38], [-48, 38], [offset, 0]] as const) cylinder(body, x, y, sole / 2, 16, sole);
  cylinder(body, 0, 0, sole + 19, pumpR, 38);
  box(body, offset / 2, 0, sole + 13, offset, 65, 26);
  cylinder(body, offset, 0, (sole + dischargeHeight) / 2, 34, dischargeHeight - sole);
  cylinder(M.castBrass, offset, 0, dischargeHeight - 8, 36, 16);
  cylinder(body, 0, 0, 173, 65, 220);
  cylinder(blue, 0, 0, 279, 65, 16);
  cylinder(grey, 0, 0, 292, 20, 14);
  for (let i = 0; i < 6; i++) {
    const x = Math.cos(i * Math.PI / 3) * 72;
    const y = Math.sin(i * Math.PI / 3) * 72;
    cylinder(M.stainless304, x, y, sole + 40, 7, 9);
  }
  for (const x of [-42, 42]) cylinder(M.stainless304, x, 0, 306, 5, 38);
  box(M.stainless304, 0, 0, 325, 94, 10, 10);
  cylinder(M.hdpe, 0, 0, (height + 296) / 2, 9, height - 296);
  cylinder(M.hdpe, 0, 0, (pit + height) / 2, 5, pit - height);
  cylinder(M.pvcDwv, offset, 0, (pit + dischargeHeight) / 2, param("connection_size", 0.5, 4), pit - dischargeHeight);
  cylinder(M.pvcDwv, -offset, 84, pit - 34, param("vent_size", 0.5, 4), 68);
  for (const [x, y] of [[offset, 0], [-offset, 84]] as const) cylinder(M.hdpe, x, y, pit - 9, 39, 18);
  cylinder(M.hdpe, -126, 0, 136, 26, 66);
  box(grey, -86, 0, 159, 91, 11, 11);
  return productOption(basis(base, [
    length("inlet_size", "Project pit inlet"), text("pump_curve", "Selection points [GPM, ft]"),
    length("pump_height", "Pump height"), number("equipment_weight_lb", "Automatic unit weight (lb)"),
  ], [
    { kind: "circle", center: [0, 0], radius: r, fill: "mask", pen: "medium" },
    { kind: "circle", center: [offset, 0], radius: param("connection_size", 0.5), pen: "thin" },
    { kind: "circle", center: [-offset, 84], radius: param("vent_size", 0.5), pen: "thin" },
    { kind: "text", at: [0, -80], text: "SP", heightMm: 90, anchor: "middle", upright: true, pen: "thin" },
  ]), {
    manufacturer: "Federal Pump", model: "C-2R.A-½-2-1A",
    sheet: "https://federalpump.com/wp-content/uploads/2018/07/C-Submersible-Sump-Utility-Pump-Full-Catalog.pdf",
    reference: "Series C pp. 4–5, 7, 10. Automatic ½ hp, 115 V, 2 in NPT. Quick selection points only. Cutaway shows a field pit at the minimum 24 in clear diameter. Pit depth, inlet, riser, lid and vent are project assumptions.",
    material: body, geometry, access: ["top", 914.4], sizes: { param: "inlet_size", mm: [50.8, 76.2, 101.6] },
    values: {
      width: 2 * r, depth: 2 * r, height: pit, pump_height: height, equipment_weight_lb: 52, voltage: 115,
      motor_hp: 0.5, connection_size: 50.8, vent_size: 50.8,
      pump_rated_head_ft: 29, pump_rated_gpm: 40, inlet_size: 76.2,
      pump_curve: JSON.stringify([[10, 43], [15, 41], [20, 39], [25, 36], [30, 34], [40, 29], [50, 20]]),
    },
    connectors: [
      { id: "in", label: "Field pit inlet", domain: "pipe", systemKind: "storm", shape: "round", position: [0, r + 66, pit - 160], direction: [0, 1, 0], diameter: param("inlet_size"), endType: "plumbing_gas.solvent_weld", flowDirection: "in" },
      { id: "out", label: "Pumped storm discharge riser", domain: "pipe", systemKind: "plumbing_gas.sump_discharge", shape: "round", position: [offset, 0, pit], direction: [0, 0, 1], diameter: param("connection_size"), endType: "plumbing_gas.solvent_weld", flowDirection: "out", flow: param("pump_rated_gpm") },
      { id: "v", label: "Field cover vent", domain: "pipe", systemKind: "vent", flowDirection: "bidirectional", shape: "round", position: [-offset, 84, pit], direction: [0, 0, 1], diameter: param("vent_size"), endType: "plumbing_gas.solvent_weld" },
      { id: "power", label: "Piggyback float switch plug", domain: "electrical", systemKind: "power", flowDirection: "in", shape: "none", position: [0, 0, pit], direction: [0, 0, 1], voltage: param("voltage"), poles: 1, motorHp: param("motor_hp"), loadClass: "motor" },
    ],
  });
}

function manhole(base: LibraryEntry): LibraryEntry {
  // W-MH-1 stack: 24 in PBU, an interchangeable riser, an 8 in butt slab
  // with 24 in opening, a 4 in grade ring and a project frame and cover.
  const { box, cylinder, geometry } = productBody();
  const inner = 24 * inch;
  const outer = inner + 5 * inch;
  const slab = 8 * inch;
  const baseHeight = 24 * inch;
  const opening = 12 * inch;
  const cap = baseHeight + slab;
  const top = cap + 4 * inch;
  const foot = outer + 6 * inch;
  const over = (z: number) => param("riser_height", 1, z);
  cylinder(concrete, 0, 0, slab / 2, foot, slab);
  cylinder(concrete, 0, 0, (baseHeight + slab) / 2, outer, baseHeight - slab);
  cylinder(concrete, 0, 0, param("riser_height", 0.5, baseHeight), outer, param("riser_height"));
  cylinder(grey, 0, 0, baseHeight, outer + 2, 9);
  cylinder(grey, 0, 0, over(baseHeight), outer + 2, 9);
  cylinder(concrete, 0, 0, over(baseHeight + slab / 2), outer, slab);
  cylinder(concrete, 0, 0, over(cap + 2 * inch), opening + 114, 4 * inch);
  cylinder(M.castIronDwv, 0, 0, over(top + 12), opening + 122, 24);
  cylinder(M.castIronDwv, 0, 0, over(top + 70), opening + 46, 92);
  cylinder(M.blackIronGas, 0, 0, over(top + 128), opening + 62, 24);
  cylinder(M.castIronDwv, 0, 0, over(top + 144), opening + 14, 8);
  for (let i = -5; i <= 5; ++i) {
    const chord = Math.sqrt(opening ** 2 - (i * 52) ** 2) * 2;
    box(grey, i * 52, 0, over(top + 150), 9, chord, 4);
    box(grey, 0, i * 52, over(top + 150), chord, 9, 4);
  }
  const connectors: PartConnector[] = [];
  for (const s of [-1, 1]) {
    const elevation = (s < 0 ? 16 : 15) * inch;
    cylinder(M.hdpe, s * outer, 0, elevation, param("connection_size", 0.5, 36), 80, "x");
    cylinder(M.pvcDwv, s * (outer + 90), 0, elevation, param("connection_size", 0.5, 6), 140, "x");
    connectors.push({
      id: s < 0 ? "in" : "out", label: s < 0 ? "Field inlet" : "Field outlet", domain: "pipe",
      systemKind: "sanitary", shape: "round", diameter: param("connection_size"), endType: "plumbing_gas.hub_gasket",
      position: [s * (outer + 160), 0, elevation], direction: [s, 0, 0], flowDirection: s < 0 ? "in" : "out",
    });
  }
  const seed = basis(base, [length("riser_height", "Riser height", 304.8, 1219.2), length("inside_diameter", "Inside diameter")], [
    { kind: "circle", center: [0, 0], radius: outer, pen: "medium" },
    { kind: "circle", center: [0, 0], radius: inner, pen: "thin" },
    { kind: "circle", center: [0, 0], radius: opening, pen: "medium" },
  ]);
  const { typeParams, typeValues } = seed.definition;
  delete typeValues.height;
  seed.definition.typeParams = typeParams.map(p => p.name === "height" ? { ...p, formula: "riser_height + " + (top + 152) } : p);
  return productOption(seed, {
    manufacturer: "Oldcastle Precast", model: "48 in MH · PBU / BST",
    sheet: "https://oldcastleinfrastructure.com/wp-content/uploads/2018/11/GPW_LIT_xxVaries_4-Diameter-Manhole-48-Inches_117991.pdf",
    reference: "W-MH-1. 48 in clear, 5 in wall, 24 in base, 8 in butt slab, 4 in grade ring. Field assumptions include 6 in pipe boots, inverts and frame. Confirm elevations and penetrations with utility.",
    material: concrete, geometry, connectors, access: ["top", 1200],
    sizes: { param: "riser_height", mm: [304.8, 457.2, 609.6, 914.4, 1219.2] },
    values: { width: foot * 2, depth: foot * 2, inside_diameter: 2 * inner, riser_height: 609.6, connection_size: 152.4 },
  });
}

// Outdoor, factory-vented station. Use NA0052P04 inlet and outlet centres
// for the -93 shell, not the rounded generic section on NA0052P02.
function ejector(base: LibraryEntry): LibraryEntry {
  const { box, cylinder, geometry } = productBody();
  const tank = M.hdpe;
  const radius = 19.4 * inch;
  const inletHeight = 31.5 * inch;
  const dischargeHeight = 42.8 * inch;
  const h = 89.7 * inch;
  const r = radius - 20;
  cylinder(tank, 0, 0, 45, 374, 90);
  cylinder(tank, 0, 0, 110, 425, 90);
  cylinder(tank, 0, 0, 980, r, 1700);
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    cylinder(tank, r * Math.cos(a), r * Math.sin(a), 980, 20, 1670);
  }
  for (const z of [412, 458, 1509, 1555]) cylinder(tank, 0, 0, z, radius + 3, 29);
  cylinder(tank, 0, 0, 965, 545, 90);
  cylinder(tank, 0, 0, 965, 565, 40);
  cylinder(tank, 0, 0, 1830, 445, 112);
  cylinder(tank, 0, 0, 1910, 405, 82);
  cylinder(tank, 0, 0, 2045, 338, 210);
  for (const z of [1966, 2014, 2062]) cylinder(tank, 0, 0, z, 362, 23);
  cylinder(tank, 0, 0, h - 94, 322, 164);
  cylinder(M.castIronDwv, 0, 0, h - 48, 334, 14);
  cylinder(tank, 0, 0, h - 21, 315, 30);
  for (let i = -2; i <= 2; ++i) box(tank, 0, i * 90, h - 4, 2 * Math.sqrt(310 ** 2 - (i * 90) ** 2), 14, 8);
  cylinder(tank, 0, -486, inletHeight, param("connection_size", 0.5, 34), 104, "y");
  cylinder(M.stainless304, -493, 0, dischargeHeight, param("discharge_size", 0.5, 14), 68, "x");
  cylinder(tank, 0, -330, h - 116, param("vent_size", 0.5, 8), 44, "y");
  const connectors: PartConnector[] = [
    { id: "in", label: "4 in DWV · EPDM grommet", domain: "pipe", systemKind: "sanitary", position: [0, -538, inletHeight], direction: [0, -1, 0], shape: "round", diameter: param("connection_size"), endType: "plumbing_gas.hub_gasket", flowDirection: "in" },
    { id: "out", label: "Force main · 1¼ in female NPT", domain: "pipe", systemKind: "plumbing_gas.force_main", position: [-527, 0, dischargeHeight], direction: [-1, 0, 0], shape: "round", diameter: param("discharge_size"), endType: "plumbing_gas.threaded", flowDirection: "out" },
    { id: "v", label: "Factory well vent to accessway", domain: "pipe", systemKind: "vent", flowDirection: "bidirectional", position: [0, -352, h - 116], direction: [0, -1, 0], shape: "round", diameter: param("vent_size"), endType: "plumbing_gas.open_termination", openAsDesigned: true },
  ];
  for (const s of [-1, 1]) {
    const pump = s === -1 ? 1 : 2;
    const z = h - 190;
    cylinder(M.hdpe, s * 351, 0, z, 37, 76, "x");
    connectors.push(
      { id: "power_" + pump, label: "Pump " + pump + " from alarm panel", domain: "electrical", systemKind: "power", flowDirection: "in", position: [s * 389, -12, z], direction: [s, 0, 0], shape: "none", poles: 2, voltage: 240, motorHp: 1, loadClass: "motor" },
      { id: "alarm_" + pump, label: "Pump " + pump + " alarm and manual run", domain: "electrical", systemKind: "electrical.controls", flowDirection: "bidirectional", position: [s * 389, 12, z], direction: [s, 0, 0], shape: "none" },
    );
  }
  const product = productOption(basis(base, [
    length("discharge_size", "Force main"), length("vent_size", "Well vent"), number("basin_volume_gal", "Tank capacity (gal)"),
    number("daily_gallons", "Rated gallons per day"), text("pump_curve", "Single pump [GPM, ft]"), text("installation_url", "Installation manual"),
  ], [
    { kind: "circle", center: [0, 0], radius, pen: "medium" },
    { kind: "circle", center: [0, 0], radius: 334, pen: "thin" },
    { kind: "text", at: [0, 0], text: "DH152", heightMm: 86, anchor: "middle", upright: true },
  ]), {
    manufacturer: "E/One", model: "DH152-93 duplex grinder",
    sheet: "https://eone.com/images/files/eone-grinder-pump-system-dh152-drawings.pdf",
    reference: "NA0052P02/P04. 150 gal, 38.8 in barrel, 89.7 in overall. Integrated vent, 240 V option. Power and alarm share cables to the separate panel. Provide Uni-Lateral check valve and 3 ft overhead (manual p. 6). Confirm ballast and inlet orientation.",
    material: tank, geometry, connectors, access: ["top", 914.4],
    values: {
      width: 2 * radius, depth: 2 * radius, height: h, connection_size: 101.6, discharge_size: 31.75, vent_size: 50.8, basin_volume_gal: 150, daily_gallons: 3000,
      pump_curve: JSON.stringify([[7.8, 184.8], [11, 92.4], [15, 0]]),
      installation_url: "https://eone.com/images/files/eone-dh152-grinder-pump-installation-instructions.pdf",
    },
  });
  // Installation manual p.6 requires at least 3 ft over the tank.
  product.definition.typeParams = product.definition.typeParams.map(p => p.name === "service_depth" ? { ...p, min: 914.4 } : p);
  return product;
}

export function pumpProducts(bases: readonly LibraryEntry[]): LibraryEntry[] {
  return bases.flatMap(base => {
    switch (base.id) {
      case "builtin:plumbing-booster-pump@1": return [booster(base, 20), booster(base, 60)];
      case "builtin:plumbing-sump-pump@1": return [sump(base)];
      case "builtin:plumbing-sanitary-manhole-existing@1": return [manhole(base)];
      case "builtin:plumbing-sewage-ejector@1": return [ejector(base)];
      default: return [];
    }
  });
}
