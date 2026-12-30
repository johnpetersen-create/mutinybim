import { connectionTypeSchema, type ConnectionTypeEntry, productBody, productOption, type Dim, type LibraryEntry, type PartConnector, type ProductOption, type SymbolPrimitive } from "@permitzip/bim-kernel";
import { PLUMBING_MATERIAL } from "../materials";
import { PLUMBING_STARTER_CONNECTION_TYPES } from "./plumbing";

const IN = 25.4;
const am16VA = Math.round(Math.sqrt(3) * 208 * 52.5);
const coolerVA = 115 * 5;
const outlets = { param: "connection_size", mm: [50.8, 76.2, 101.6] };
const roofOutlets = { param: "connection_size", mm: [50.8, 76.2, 101.6, 127, 152.4, 203.2] };
const ventSizes = { param: "vent_size", mm: outlets.mm };
const sizeSeries = {
  FD: ["Floor drain", outlets], FS: ["Floor sink", outlets], TD: ["Trench drain", outlets],
  VTR: ["Vent through roof", ventSizes], RD: ["Roof drain, primary", roofOutlets], ORD: ["Roof drain, overflow", roofOutlets],
} as const;
const serviceKey = (starter: string, mm: number) => starter + "-" + Math.round(mm / IN);

// Keep generic fixture-unit allowances separate from the documented port
// sizes and the selected electrical configurations. The vent size is a
// schedule allowance at the field trap, not a port on the fixture.
function service(starter: string, designator: string, description: string, sizes: Record<string, string>, electrical: { voltage: number; poles: number; loadVa?: number; loadClass?: string } | undefined = undefined, gph?: number): ConnectionTypeEntry {
  const base = PLUMBING_STARTER_CONNECTION_TYPES.find(row => row.designator === starter);
  if (!base) throw new Error("Unknown fixture connection type " + starter);
  return connectionTypeSchema.parse({
    ...base, designator, description, ...electrical,
    comments: "Verify fixture units, branch and vent allowances for adopted code. Confirm final equipment selections.",
    quantities: { ...base.quantities, sizes: { ...base.quantities?.sizes, ...sizes }, ...(gph === undefined ? {} : { gph_demand: gph }) },
  });
}
export const fixtureConnectionTypes: readonly ConnectionTypeEntry[] = [
  ...Object.entries(sizeSeries).flatMap(([starter, [description, sizes]]) =>
    sizes.mm.map(mm => service(starter, serviceKey(starter, mm), description, { [starter === "VTR" ? "v" : "w"]: Math.round(mm / IN) + '"' }))),
  service("WC-FT", "WC-3999", "Water closet, Kohler Highline tank", { cw: '3/8"' }),
  service("WC-FT-PRIV", "WC-3999-PRIV", "Water closet, Kohler Highline tank, private", { cw: '3/8"' }),
  service("WC-FV", "WC-4325", "Water closet, Kohler Kingston, spud and carrier", { cw: '1-1/2"', w: '4"' }),
  service("WC-FV", "WC-4350", "Water closet, Kohler Wellcomme, spud and flange", { cw: '1-1/2"' }),
  service("LAV", "LAV-38", "Lavatory with 3/8 in supply stops", { cw: '3/8"', hw: '3/8"' }),
  service("DF", "DF-EZSTL8LC", "Elkay bi-level cooler", { cw: '3/8"', w: '1-1/2"' }, { voltage: 115, poles: 1, loadVa: coolerVA }),
  service("IM", "IM-CU50GAX", "Scotsman ice maker, gravity drain. Confirm running load on nameplate", { cw: '1/4"', w: '5/8"' }, { voltage: 115, poles: 1, loadClass: "kitchen" }),
  service("DW", "DW-AM16", "Hobart AM16-BAS, single point, 60 racks/h, optional cold water tempering", { cw: '3/4"', w: '5/8"' }, { voltage: 208, poles: 3, loadVa: am16VA, loadClass: "kitchen" }, 40.2),
];
const serviceByModel: Readonly<Record<string, string>> = {
  "K-3999": "WC-3999", "K-4325": "WC-4325", "K-4350": "WC-4350",
  "K-2032": "LAV-38", "K-2210": "LAV-38", EZSTL8LC: "DF-EZSTL8LC",
  "CU50GAX-1": "IM-CU50GAX", "AM16-BAS": "DW-AM16",
};
const china = "plumbing_gas.vitreous_china";
const steel = "plumbing_gas.stainless_304";
const chrome = "plumbing_gas.chrome_fixture";
const brass = "plumbing_gas.brass_bronze";
const iron = "plumbing_gas.cast_iron_dwv";
const dark = "plumbing_gas.black_steel";
const grey = "plumbing_gas.equipment_enamel_grey";
const hdpe = "plumbing_gas.hdpe";
const pvc = "plumbing_gas.pvc_white";
const nh = "plumbing_gas.no_hub";
const npt = "plumbing_gas.threaded";
const inlet = "domestic_cold_water";
const hot = "domestic_hot_water";
const sanitary = "sanitary";
const down: PartConnector["direction"] = [0, 0, -1];
const up: PartConnector["direction"] = [0, 0, 1];
const rear: PartConnector["direction"] = [0, 1, 0];
const right: PartConnector["direction"] = [1, 0, 0];
const left: PartConnector["direction"] = [-1, 0, 0];
const p = (param: string, scale = 1, add = 0): Dim => ({ param, scale, add });
const size = p("connection_size");
const kohler = (model: string) => "https://techcomm.kohler.com/techcomm/pdf/" + model + "_spec_US-CA_Kohler_en.pdf";
const zurn = (name: string) => "https://files.zurn.com/spec-sheets/" + name + ".pdf";
const elkay = (name: string) => "https://www.elkayfiles.com/spec-sheets/" + name.toLowerCase() + "_spec.pdf";
type Body = ReturnType<typeof productBody>;
type Vec = PartConnector["position"];
type Direction = PartConnector["direction"];
type Fixture = Omit<ProductOption, "geometry"> & { dimensions: [number, number, number]; symbol?: SymbolPrimitive[] };

function pipe(id: string, label: string, systemKind: string, position: Vec, direction: Direction, diameter: Dim, endType = "plumbing_gas.compression"): PartConnector {
  return { id, label, systemKind, position, direction, diameter, domain: "pipe", shape: "round",
    flowDirection: systemKind === "vent" ? "bidirectional" : (systemKind === sanitary || systemKind === "storm" || systemKind === "indirect_waste") && id !== "in" ? "out" : "in",
    endType, ...(endType === "plumbing_gas.spud" ? { flow: 25 } : {}) };
}

function power(voltage: number, position: Vec, va?: number): PartConnector {
  return { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", position, direction: rear, voltage, poles: 1, flowDirection: "in", role: "load",
    ...(va ? { flow: va } : {}) };
}

// Dimensions come from the linked product drawings. Secondary contours, trim,
// fasteners, and site-side service stubs are coordination representations.
// A fixture vent branches from drainage piping, never from a tap in the bowl.
function option(base: LibraryEntry, body: Body, data: Fixture): LibraryEntry {
  const [width, depth, height] = data.dimensions;
  const typeParams = base.definition.typeParams.filter(param => param.name !== "vent_size" || data.connectors?.some(c => c.systemKind === "vent"));
  const typeValues = { ...base.definition.typeValues };
  const serviceType = base.id === "builtin:plumbing-wc-flush-tank-private@1" && data.model === "K-3999"
    ? "WC-3999-PRIV"
    : serviceByModel[data.model];
  if (serviceType) {
    if (!typeParams.some(param => param.name === "default_connection_type")) typeParams.push({ name: "default_connection_type", label: "Starter connection type", kind: "text" });
    typeValues.default_connection_type = serviceType;
  }
  if (data.sizes) {
    const { param, mm } = data.sizes;
    const starter = String(typeValues.default_connection_type);
    const nominal = mm.find(d => Math.abs(d - Number(typeValues[param])) < 0.001);
    if (!nominal || !(starter in sizeSeries)) throw new Error("Unknown fixture outlet " + data.model);
    typeValues[param] = nominal;
    typeValues.default_connection_type = serviceKey(starter, nominal);
    typeParams.push({ name: "connection_types_by_size", label: "Connection types by size", kind: "text" });
    typeValues.connection_types_by_size = mm.map(d => serviceKey(starter, d)).join(",");
  }
  if (!typeParams.some(param => param.name === "vent_size")) delete typeValues.vent_size;
  for (const [name, label] of [["width", "Overall width"], ["depth", "Overall depth"], ["height", "Overall height"]] as const) {
    if (!typeParams.some(param => param.name === name)) typeParams.push({ name, label, kind: "length", unit: "mm", min: 1 });
  }
  const definition = { ...base.definition, typeValues, typeParams, symbol: data.symbol ?? base.definition.symbol };
  return productOption({ ...base, definition }, { ...data, geometry: body.geometry, values: { width, depth, height, ...data.values } });
}

function planOval(y: number, w: number, d: number): SymbolPrimitive {
  return { kind: "polyline", closed: true, pen: "medium", points: Array.from({ length: 32 }, (_, i): [number, number] => [Math.cos(i * Math.PI / 16) * w / 2, y + Math.sin(i * Math.PI / 16) * d / 2]) };
}

// Extrude narrow sectors to leave an actual opening in the rim. Each sector
// uses fewer than 64 vertices and stays below the part primitive limit.
function rim(body: Body, y: number, w: number, d: number, z: Dim, thickness: number, wall: number) {
  for (let i = 0; i < 12; i++) {
    const edge = (offset: number) => Array.from({ length: 5 }, (_, j): [number, number] => {
      const angle = (i * 4 + j) * Math.PI / 24;
      return [(w / 2 - offset) * Math.cos(angle), y + (d / 2 - offset) * Math.sin(angle)];
    });
    body.geometry.push({ kind: "extrusion", profile: [...edge(0), ...edge(wall).reverse()], z, height: thickness, material: china });
  }
}

function closet(base: LibraryEntry, model: "K-3999" | "K-4325" | "K-4350", version: 1 | 2 = 1) {
  const tank = model === "K-3999";
  const hung = model === "K-4325";
  const w = tank ? 460 : hung ? 419 : 368;
  const d = tank ? 756 : hung ? 673 : 660;
  const h = tank ? 794 : hung ? 381 : 375;
  const lip = tank ? 419 : h;
  const back = hung ? 0 : d / 2;
  const cy = back - d + 244;
  const body = productBody();
  const { box, oval, cylinder } = body;
  // K-3999, p. 3: the 305 mm rough-in starts at the finished wall, 19 mm behind the lid.
  // Keep the original connector locations for models pinned to version 1.
  const wallY = tank && version === 2 ? back + 19 : back;
  const wasteY = wallY - (tank ? 305 : 254);
  const bowlW = Math.min(381, w);
  if (hung) {
    box(china, 0, -46, 207, w, 92, 320);
    cylinder(china, 0, -120, 127, 67, 240, "y");
    for (const sx of [-1, 1]) for (const z of [127, 318]) cylinder(chrome, sx * 114.5, -97, z, 12, 10, "y");
  } else {
    oval(china, 0, wasteY - 40, 0, 264, 434, 26);
    oval(china, 0, wasteY, 26, 209, 309, 126);
    oval(china, 0, wasteY - 38, 138, 238, 362, 68);
    cylinder(iron, 0, wasteY, 13, 50, 26);
    for (const sx of [-1, 1]) cylinder(china, sx * 104, wasteY, 34, 14, 16);
  }
  oval(china, 0, cy + 36, lip - 215, bowlW * 0.72, 365, 82);
  oval(china, 0, cy, lip - 133, bowlW * 0.88, 440, 63);
  oval(china, 0, cy, lip - 70, bowlW * 0.96, 464, 23);
  oval(grey, 0, cy, lip - 47, bowlW - 85, 377, 3);
  rim(body, cy, bowlW, 488, lip - 47, 47, 38);
  box(china, 0, back - 116, lip - 57, 282, 232, 114);
  for (const sx of [-1, 1]) cylinder(chrome, sx * 70, cy + 195, lip - 2, 9, 4);
  if (tank) {
    box(china, 0, back - 109, 588, 429, 191, 338);
    box(china, 0, back - 109, 776, w, 218, 36);
    cylinder(chrome, -168, back - 210, 713, 18, 13, "y");
    box(chrome, -145, back - 219, 713, 65, 15, 11);
    cylinder(chrome, -114, wallY - 35, 127, 9, 70, "y");
    cylinder(chrome, -114, wallY - 70, 275, 6, 296);
  } else {
    cylinder(brass, 0, back - (hung ? 41 : 51), lip - 7, 30, 14);
    cylinder(dark, 0, back - (hung ? 41 : 51), lip - 1, 19, 2);
  }
  return option(base, body, {
    manufacturer: "Kohler", model, version, sheet: kohler(model), material: china,
    reference: tank ? "Highline, p. 3. " + (version === 2 ? "19 mm behind tank to finished wall. " : "") + "305 mm rough-in, 419 mm rim. Supply stop at 127 mm AFF. Assumes 3 in field flange outlet. Trap venting by installer." :
      hung ? "Kingston, p. 3. 229 mm hanger spacing and rear discharge at 127 mm AFF for the illustrated installation. Assumes 4 in field carrier outlet. Separate flush valve." :
      "Wellcomme, p. 3. 254 mm rough-in with a 660 mm bowl. Assumes 3 in field flange outlet. Separate flush valve.",
    dimensions: [w, d, h], access: ["right", 760],
    values: tank ? { cw_connection_size: 9.525 } : hung ? { cw_connection_size: 38.1, connection_size: 101.6 } : { cw_size: 38.1, flush_gpf: 1.6 },
    connectors: [
      pipe(hung || tank ? "w" : "waste", hung ? "Carrier waste" : "Closet flange", sanitary, hung ? [0, 0, 127] : [0, wasteY, 0], hung ? rear : down, hung || tank ? size : p("waste_size"), nh),
      pipe("cw", tank ? "Supply stop" : "Top spud", inlet, tank ? [-114, wallY, 127] : [0, back - (hung ? 41 : 51), lip], tank ? rear : up, p(hung || tank ? "cw_connection_size" : "cw_size"), tank ? npt : "plumbing_gas.spud"),
    ],
    symbol: [{ kind: "rect", center: [0, back - 105], size: [tank ? w : 285, 210] }, planOval(cy, bowlW, 488), planOval(cy, bowlW - 76, 412)],
  });
}

function urinal(base: LibraryEntry) {
  const body = productBody();
  const { box, oval, cylinder } = body;
  box(china, 0, -32, 358, 457, 64, 650);
  for (const x of [-202, 202]) box(china, x, -108, 379, 53, 156, 554);
  box(china, 0, -65, 644, 457, 130, 50);
  cylinder(chrome, 0, -76, 676, 23, 14);
  oval(china, 0, -161, 0, 279, 277, 159);
  oval(china, 0, -175, 114, 405, 321, 54);
  rim(body, -182, 457, 354, 168, 38, 23);
  cylinder(steel, 0, -199, 171, 40, 6);
  cylinder(iron, 0, -41, 200, 32, 82, "y");
  return option(base, body, {
    manufacturer: "Kohler", model: "K-4991-ET", sheet: kohler("K-4991-ET"), material: china,
    dimensions: [457, 359, 683], access: ["right", 760],
    reference: "Bardon, p. 3. 305 mm hanger centers. Top spud 76 mm from wall, waste 483 mm below spud. Flush valve and vent by installer.",
    connectors: [pipe("cw", "Top spud", inlet, [0, -76, 683], up, p("cw_connection_size"), "plumbing_gas.spud"), pipe("w", "2 in NPT discharge", sanitary, [0, 0, 200], rear, size, npt)],
    symbol: [{ kind: "rect", center: [0, -56], size: [457, 112] }, planOval(-182, 457, 354)],
  });
}

function lavatory(base: LibraryEntry, wall: boolean) {
  const body = productBody();
  const { box, cylinder } = body;
  const model = wall ? "K-2032" : "K-2210";
  const z = (delta: number): Dim => wall ? p("rim_height", 1, delta) : 191 + delta;
  const w = wall ? 533 : 492;
  const d = wall ? 462 : 411;
  const cy = wall ? -288 : 0;
  const drainY = wall ? -191 : -50;
  const back = wall ? 0 : d / 2;
  for (const [delta, width, depth, height] of [[-159, w * 0.64, 233, 49], [-110, w * 0.84, 315, 62]] as const) {
    const profile = Array.from({ length: 48 }, (_, i): [number, number] => [width / 2 * Math.cos(i * Math.PI / 24), cy + depth / 2 * Math.sin(i * Math.PI / 24)]);
    body.geometry.push({ kind: "extrusion", profile, z: z(delta), height, material: china });
  }
  rim(body, cy, w, wall ? 348 : d, z(-48), 48, 30);
  cylinder(chrome, 0, drainY, z(-45), 24, 6);
  cylinder(dark, 0, drainY, z(-41), 11, 2);
  cylinder(chrome, 0, drainY, z(-175), 16, 32);
  if (wall) {
    box(china, 0, -82, z(-44), w, 164, 88);
    box(china, 0, -16, z(18), w, 32, 36);
    for (const x of [-51, 0, 51]) cylinder(dark, x, -83, z(-1), 16, 2);
    cylinder(chrome, 0, drainY, z(-256), 16, 130);
    cylinder(chrome, 0, drainY / 2, z(-305), 16, -drainY, "y");
  }
  const connectors = [pipe(wall ? "waste" : "w", "Waste", sanitary, wall ? [0, 0, z(-305)] : [0, drainY, 0], wall ? rear : down, wall ? p("waste_size") : size)];
  for (const x of [-51, 51]) {
    cylinder(chrome, x, back - 32, z(wall ? -280 : -124), 7, 64, "y");
    const cold = x > 0;
    connectors.push(pipe(cold ? "cw" : "hw", cold ? "Cold supply" : "Hot supply", cold ? inlet : hot, [x, back, z(wall ? -280 : -124)], rear, p(wall ? "supply_size" : cold ? "cw_connection_size" : "hw_connection_size")));
  }
  return option(base, body, {
    manufacturer: "Kohler", model, sheet: kohler(model), material: china, connectors, dimensions: [w, d, wall ? 197 : 191],
    values: wall ? { supply_size: 9.525 } : { cw_connection_size: 9.525, hw_connection_size: 9.525 },
    access: ["right", 760], reference: wall ? "Greenwich, p. 3. Height follows rim_height. 102 mm centers, field trap and 3/8 in supply stops shown schematically." :
      "Caxton, p. 3. 492 × 411 mm rim. Supply points are for a separate deck faucet. Vent at the field trap.",
    symbol: [planOval(cy, w, wall ? 348 : d), planOval(cy, w - 60, wall ? 288 : d - 60), { kind: "circle", center: [0, drainY], radius: 22 }, ...(wall ? [{ kind: "rect" as const, center: [0, -82] as [number, number], size: [w, 164] as [number, number] }] : [])],
  });
}

// Rectangular bowl with an open top, drain basket, and sheet returns.
function well(body: Body, material: string, x: number, y: number, rimZ: number, w: number, d: number, h: number, t: number, strainer: number) {
  const { box, cylinder } = body;
  box(material, x, y, rimZ - h + t / 2, w, d, t);
  for (const sign of [-1, 1]) {
    box(material, x + sign * (w - t) / 2, y, rimZ - h / 2, t, d, h);
    box(material, x, y + sign * (d - t) / 2, rimZ - h / 2, w - 2 * t, t, h);
  }
  cylinder(steel, x, y, rimZ - h + t + 1, strainer / 2, 2);
  cylinder(dark, x, y, rimZ - h + t + 3, strainer / 3, 2);
}

function sink(base: LibraryEntry, bowls: 1 | 2 | 3) {
  const body = productBody();
  const { box, cylinder } = body;
  const model = bowls === 1 ? "E1C16X20-L-18X" : `E${bowls}C16X20-2-18X`;
  const w = { 1: 36.5, 2: 70, 3: 88 }[bowls] * IN;
  const d = 25.8125 * IN;
  const h = 43.75 * IN;
  const z = h - 9 * IN;
  const bowlW = 16 * IN;
  const spacing = (w - (bowls === 1 ? 18 : 36) * IN - bowlW) / (bowls === 3 ? 2 : 1);
  const board = 18 * IN;
  const center = bowls === 1 ? board / 2 : 0;
  const connectors: PartConnector[] = [];
  const symbol: SymbolPrimitive[] = [{ kind: "rect", center: [0, 0], size: [w, d] }];
  box(steel, 0, d / 2 - 13, (z + h) / 2, w, 26, h - z);
  box(steel, 0, d / 2 - 25, h - 5, w, 50, 10);
  box(steel, 0, d / 2 - 53, z - 11, w, 106, 22);
  box(steel, 0, -d / 2 + 19, z - 11, w, 38, 22);
  for (const side of [-1, 1]) {
    const x = center + side * (w - board * (bowls === 1 ? 1 : 2) - 86) / 2;
    for (const sign of [-1, 1]) {
      const y = sign * 209 - 34;
      cylinder(steel, x, y, (z - 288) / 2, 21, z - 328);
      cylinder(grey, x, y, 26, 15, 52);
      cylinder(steel, x, y, z - 325, 31, 42);
    }
    if (bowls === 1 && side > 0) continue;
    const boardCenter = side * (w - board) / 2;
    box(steel, boardCenter, -34, z - 13, board, d - 144, 12);
    for (let rib = -2; rib <= 2; rib++) box(chrome, boardCenter, -34 + rib * 84, z - 4, board - 48, 17, 6);
  }
  for (let i = 0; i < bowls; i++) {
    const x = center + (i - (bowls - 1) / 2) * spacing;
    well(body, steel, x, -34, z, bowlW, 508, 304.8, 3, 89);
    cylinder(chrome, x, -34, z - 328, 27, 48);
    connectors.push(pipe(i ? "w" + (i + 1) : "w", "Waste " + (i + 1), sanitary, [x, -34, z - 352], down, size));
    symbol.push({ kind: "rect", center: [x, -34], size: [bowlW, 508] }, { kind: "circle", center: [x, -34], radius: 44.5 });
    if (i > 0) box(steel, x - spacing / 2, -34, z - 6, spacing - bowlW, 508, 12);
  }
  for (const side of [-1, 1]) {
    const x = center + side * 101.6;
    cylinder(chrome, x, d / 2 - 28, z + 102, 21, 56, "y");
    connectors.push(pipe(side > 0 ? "cw" : "hw", side > 0 ? "Cold supply" : "Hot supply", side > 0 ? inlet : hot, [x, d / 2, z + 102], rear, p(side > 0 ? "cw_connection_size" : "hw_connection_size")));
  }
  return option(base, body, {
    manufacturer: "Elkay", model, sheet: elkay(model), connectors, symbol, dimensions: [w, d, h], material: steel, access: ["right", 760],
    reference: "Dependabilt, p. 1. 18 gauge 300 series steel, 16 × 20 × 12 in wells, 18 in drainboard, 9 in splash. 3½ in basket openings. Faucet and drain fittings are field selections." +
      (bowls === 3 ? " Confirm center bowl depth. Drawing and table disagree." : ""),
  });
}

// LR2522 rev 10282026. The countertop elevation is a project dimension.
// Keep the catalog's physical rim, bowl and drilling pattern fixed.
function dropInSink(base: LibraryEntry) {
  const body = productBody();
  const { box, cylinder, geometry } = body;
  const w = 25 * IN, d = 22 * IN, h = 8.125 * IN;
  const bw = 21 * IN, bd = 15.75 * IN, bh = 7.75 * IN, r = 1.75 * IN;
  const y = -IN, deck = 8.25 * IN;
  const z = (add: number) => p("deck_height", 1, add);
  const t = 1.2;
  const profile: [number, number][] = [];
  // Fold four corner sectors around the open well rather than covering
  // the drain with a solid slab. Round the same corners in the plan symbol.
  for (let corner = 0; corner < 4; corner++) {
    const q = corner * Math.PI / 2;
    const sx = corner === 0 || corner === 3 ? 1 : -1, sy = corner < 2 ? 1 : -1;
    const x0 = sx * (bw / 2 - r), y0 = y + sy * (bd / 2 - r);
    const arc = (radius: number) => Array.from({ length: 9 }, (_, i): [number, number] =>
      [x0 + radius * Math.cos(q + i * Math.PI / 16), y0 + radius * Math.sin(q + i * Math.PI / 16)]);
    const inside = arc(r);
    profile.push(...inside);
    geometry.push({ kind: "extrusion", material: steel, z: z(-bh), height: bh,
      profile: [...arc(r + t), ...inside.slice().reverse()] });
    geometry.push({ kind: "extrusion", material: steel, z: z(-t), height: t,
      profile: [[sx * bw / 2, y + sy * bd / 2], ...inside.slice().reverse()] });
  }
  geometry.push({ kind: "extrusion", material: steel, z: z(-bh), height: t, profile });
  for (const side of [-1, 1]) {
    box(steel, side * (bw + t) / 2, y, z(-bh / 2), t, bd - 2 * r, bh);
    box(steel, 0, y + side * (bd + t) / 2, z(-bh / 2), bw - 2 * r, t, bh);
    box(steel, side * (w + bw) / 4, 0, z(-t / 2), (w - bw) / 2, d, t);
    const trim = (d - bd) / 2 - side * y;
    box(steel, 0, side * (d - trim) / 2, z(-t / 2), bw, trim, t);
    box(steel, side * (w / 2 - 19), 0, z(-10), 9, d - 48, 18);
    box(dark, side * (bw / 2 + 2), y, z(-bh / 2), 2, 197, 104);
  }
  cylinder(chrome, 0, y, z(2 - bh), 1.75 * IN, 4);
  cylinder(dark, 0, y, z(5 - bh), 1.25 * IN, 2);
  for (let i = 0; i < 8; i++) cylinder(steel, Math.cos(i * Math.PI / 4) * 21, y + Math.sin(i * Math.PI / 4) * 21, z(7 - bh), 4, 2);
  cylinder(chrome, 0, y, z(-bh - (h - bh) / 2), 36, h - bh);
  cylinder(chrome, 0, y, z(-h - 28), p("connection_size", 0.5), 56);
  const symbol: SymbolPrimitive[] = [
    { kind: "rect", center: [0, 0], size: [w, d] }, { kind: "polyline", closed: true, points: profile },
    { kind: "circle", center: [0, y], radius: 1.75 * IN },
  ];
  const connectors = [pipe("w", "Basket tailpiece", sanitary, [0, y, z(-h - 56)], down, size)];
  // Three-hole deck, 4 in centers. Faucet, strainer and tails by others.
  for (const x of [-4 * IN, 0, 4 * IN]) {
    cylinder(chrome, x, deck, z(4), 23, 8);
    symbol.push({ kind: "circle", center: [x, deck], radius: 0.75 * IN });
    if (!x) continue;
    const name = x > 0 ? "cw_connection_size" : "hw_connection_size";
    cylinder(chrome, x, deck, z(-60), p(name, 0.5), 120);
    cylinder(chrome, x, deck, z(29), 15, 42);
    connectors.push(pipe(x > 0 ? "cw" : "hw", x > 0 ? "Cold" : "Hot", x > 0 ? inlet : hot, [x, deck, z(-120)], down, p(name), npt));
  }
  cylinder(chrome, 0, deck, z(125), 12, 250);
  cylinder(chrome, 0, deck - 99, z(250), 12, 220, "y");
  cylinder(chrome, 0, deck - 199, z(228), 11, 42);
  const entry = option(base, body, {
    manufacturer: "Elkay", model: "LR2522", sheet: elkay("LR2522"), connectors, symbol,
    dimensions: [w, d, h], material: steel, access: ["front", 760],
    reference: "Lustertone Classic, pp. 1–2. Drop-in 18 gauge 304 stainless bowl. 24⅜ × 21⅜ in cutout with 1½ in corner radius. Minimum 30 in cabinet. Three-hole drilling shown. Deck setback, faucet, supply and tailpiece are project allowances. Vent at field trap.",
  });
  entry.definition.typeParams.push({ name: "deck_height", label: "Countertop elevation above floor", kind: "length", unit: "mm", min: 350, max: 1500 });
  entry.definition.typeValues.deck_height = 36 * IN;
  return entry;
}

function handSink(base: LibraryEntry) {
  const body = productBody();
  const { box, cylinder } = body;
  const w = 16.75 * IN, d = 15.5 * IN, h = 13 * IN;
  const z = 178;
  well(body, steel, 0, -230, z, 305, 235, 152, 3, 38);
  box(steel, 0, -56, z - 9, w, 113, 18);
  box(steel, 0, -d + 23, z - 9, w, 46, 18);
  for (const side of [-1, 1]) {
    box(steel, 182 * side, -230, z - 9, 60, 235, 18);
    box(steel, (w / 2 - 2) * side, -d / 2, (z + h) / 2, 4, d, h - z);
  }
  box(steel, 0, -22, (z + h) / 2, w, 44, h - z);
  cylinder(chrome, 0, -230, 13, 19, 26);
  cylinder(chrome, 0, -80, z + 102, 25, 160, "y");
  cylinder(chrome, 0, -185, z + 102, 9, 96, "y");
  cylinder(chrome, 0, -226, z + 84, 9, 36);
  return option(base, body, {
    manufacturer: "Elkay", model: "CHSP1716LRSC", sheet: elkay("CHSP1716LRSC"), material: steel, dimensions: [w, d, h], access: ["right", 760],
    connectors: [pipe("cw", "Cold inlet", inlet, [16, 0, z + 102], rear, p("cw_connection_size")), pipe("hw", "Hot inlet", hot, [-16, 0, z + 102], rear, p("hw_connection_size")), { ...pipe("w", "Grid drain", sanitary, [0, -230, 0], down, size), flow: 2.2 }],
    symbol: [{ kind: "rect", center: [0, -d / 2], size: [w, d] }, { kind: "rect", center: [0, -230], size: [305, 235] }, { kind: "circle", center: [0, -230], radius: 19 }],
    reference: "Handwash kit, pp. 1–3. 20 gauge 304 stainless, 12 × 9¼ × 6 in bowl, 2.2 gpm. Body height taken from product heading, excluding field tailpiece and pedal valve. Supply ports represent the mixing assembly.",
  });
}

function mop(base: LibraryEntry) {
  const body = productBody();
  well(body, pvc, 0, 0, 254, 610, 610, 222, 49, 143);
  body.cylinder(pvc, 0, 0, 16, 50, 32);
  for (let i = -2; i <= 2; i++) body.box(steel, i * 17, 0, 86, 6, 65, 4);
  return option(base, body, {
    manufacturer: "Zurn", model: "Z1996-24", sheet: zurn("z1996-24"), dimensions: [610, 610, 254], material: pvc, access: ["right", 760],
    reference: "24 in molded composite basin, PVC drain and stainless strainer. White PVC represents the composite finish. Water connections represent a separately mounted service faucet.",
    connectors: [pipe("w", "Gasketed waste", sanitary, [0, 0, 0], down, size, "plumbing_gas.hub_gasket"),
      pipe("cw", "Faucet cold rough-in", inlet, [102, 305, 210], rear, p("cw_connection_size"), npt),
      pipe("hw", "Faucet hot rough-in", hot, [-102, 305, 210], rear, p("hw_connection_size"), npt)],
    symbol: [{ kind: "rect", center: [0, 0], size: [610, 610] }, { kind: "rect", center: [0, 0], size: [512, 512] }, { kind: "circle", center: [0, 0], radius: 71 }],
  });
}

function hoseBibb(base: LibraryEntry) {
  const body = productBody();
  const { cylinder } = body;
  cylinder(chrome, 0, 34, 46, 24, 8, "y");
  cylinder(chrome, 0, 13, 46, 14, 38, "y");
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) cylinder(chrome, 0, -i * 3.8, 46 + side * i * 5, 14, 11);
    cylinder(chrome, 0, -20, 46 + side * 30, 18, 12);
  }
  cylinder(chrome, 0, -20, 5, 12, 10);
  cylinder(brass, 0, -20, 86, 6, 14);
  cylinder(chrome, 0, -20, 96, 18, 11);
  for (let i = 0; i < 12; i++) cylinder(chrome, 16 * Math.sin(i * Math.PI / 6), -20 + 16 * Math.cos(i * Math.PI / 6), 96, 2, 11);
  return option(base, body, {
    manufacturer: "Woodford", model: "24P-3/4", material: brass, sheet: "https://www.woodfordmfg.com/Woodford/subsheets/Model%2024%20SubmittalSheet.pdf",
    dimensions: [48, 76, 101.6], access: ["right", 305],
    connectors: [pipe("cw", "NPT inlet", inlet, [0, 38, 46], rear, p("cw_connection_size"), npt),
      { ...pipe("hose", "Hose outlet", inlet, [0, -20, 0], down, 19.05, "plumbing_gas.hose_thread"), openAsDesigned: true, flowDirection: "out" }],
    reference: "Model 24, p. 1. ¾ in FPT inlet and hose outlet. 3 in projection by 4 in height, valve contours and width schematic. Non-freezing locations.",
  });
}

function fountain(base: LibraryEntry) {
  const body = productBody();
  const { box, oval, cylinder } = body;
  const w = 36.75 * IN, d = 19 * IN, h = 25.3125 * IN;
  for (const side of [-1, 1]) {
    const x = side * 234, z = side < 0 ? h - 61 : h - 190;
    const bottom = side > 0 ? 0 : z - 166;
    box(grey, x, 110, (bottom + z) / 2, 440, d - 220, z - bottom);
    box(grey, x, -21, z - 65, 447, d - 42, 119);
    box(steel, x, 0, z, 465, d, 16);
    oval(grey, x, -10, z + 8, 367, 334, 3);
    cylinder(chrome, x, 48, z + 12, 26, 4);
    cylinder(chrome, x - 129, -115, z + 26, 24, 38);
    cylinder(dark, x - 125, -114, z + 53, 17, 16);
    box(dark, x, -d / 2 + 3, z - 60, 248, 6, 51);
    if (side > 0) for (let i = 0; i < 14; i++) box(dark, x, -22, 60 + i * 15, 350, 3, 5);
  }
  const product = option(base, body, {
    manufacturer: "Elkay", model: "EZSTL8LC", material: steel, sheet: elkay("EZSTL8LC"), dimensions: [w, d, h], access: ["right", 760],
    values: { cw_connection_size: 9.525, connection_size: 38.1 },
    connectors: [pipe("cw", "3/8 in OD supply stop", inlet, [127, d / 2, 185], rear, p("cw_connection_size")), pipe("w", "Field drain", sanitary, [97, d / 2, 145], rear, size),
      power(115, [184, d / 2, 251], coolerVA)],
    reference: "EZSTL8LC, pp. 1 and 3. High left, 5 A at 115 V. 3/8 in OD inlet, common 1½ in drain and recessed electrical outlet. Rear rough-in points approximate. Keep 152 mm clear of louvers.",
  });
  return { ...product, definition: { ...product.definition, clearances: [...(product.definition.clearances ?? []), { id: "louver", name: "Cooler ventilation", purpose: "keep_out", face: "front", depth: 152 }] } } satisfies LibraryEntry;
}

function iceMaker(base: LibraryEntry) {
  const body = productBody();
  const { box, cylinder } = body;
  box(steel, 0, 15, 473, 378, 529, 800);
  box(dark, 0, -259, 491, 368, 18, 747);
  box(steel, 0, -273, 490, 367, 13, 738);
  box(dark, 0, -259, 56, 368, 34, 90);
  for (let i = 0; i < 20; i++) box(steel, -171 + i * 18, -277, 56, 6, 5, 80);
  for (const x of [-166, 166]) for (const y of [-207, 207]) cylinder(dark, x, y, 38, 14, 76);
  for (const side of [-1, 1]) for (let i = 0; i < 6; i++) box(dark, side * 61, 278, 721 + i * 17, 94, 3, 7);
  return option(base, body, {
    manufacturer: "Scotsman", model: "CU50GAX-1", material: steel, sheet: "https://www.scotsman-ice.com/documents/GetPortalDocument/ff3d2cc0-3aa8-483a-9939-db9d7a101005",
    dimensions: [378, 559, 873], values: { cw_connection_size: 6.35, connection_size: 15.875 }, access: ["right", 610],
    connectors: [pipe("cw", "Potable water", inlet, [149, 279.5, 83], rear, p("cw_connection_size"), "plumbing_gas.compression"),
      pipe("w", "Gravity drain", "indirect_waste", [92, 279.5, 83], rear, size, "plumbing_gas.hose_barb"), power(115, [0, 279.5, 62])],
    reference: "CU50, p. 2. Air cooled, gravity drain. ¼ in compression, ⅝ in ID flexible drain, 115 V single phase, MCA 11 A, 15 A breaker. Front air openings remain clear.",
  });
}

function dishwasher(base: LibraryEntry) {
  const body = productBody();
  const { box, cylinder } = body;
  const w = 762, d = 25.25 * IN, h = 59 * IN, table = 33.3125 * IN;
  for (const side of [-1, 1]) {
    for (const y of [-260, 260]) {
      cylinder(steel, side * 290, y, 110, 32, 176);
      cylinder(dark, side * 290, y, 19, 25, 38);
    }
    cylinder(steel, side * 355, 8, 1202, 17, 442);
    cylinder(steel, side * 355, -132, 987, 12, 342, "y");
    box(steel, side * 310, d / 2 - 21, 1165, 22, 42, 642);
  }
  box(steel, 0, 0, 516, 636, d - 15, 656);
  box(dark, 0, -d / 2 + 6, 508, 622, 12, 617);
  box(steel, -52, -d / 2 + 3, 508, 505, 6, 603);
  box(steel, 244, -d / 2 + 3, 508, 84, 6, 603);
  box(dark, 244, -d / 2, 730, 71, 4, 65);
  box(steel, 0, 0, table - 26, 645, d, 52);
  box(steel, 0, 0, (table + h) / 2, 640, d - 45, h - table);
  box(steel, 0, 0, h - 27, 648, d, 54);
  box(dark, 0, -d / 2 + 16, h - 49, 636, 9, 9);
  cylinder(steel, 0, -303, 987, 14, w, "x");
  const r = (x: number, z: number): Vec => [x, d / 2, z * IN];
  const aux = (id: string, label: string, x: number, z: number): PartConnector => ({
    ...power(208, r(x, z)), id, label, flowDirection: "out", role: "source", openAsDesigned: true,
  });
  const connectors: PartConnector[] = [
    pipe("hw", "P1 common hot water", hot, r(-101, 11.9375), rear, p("hw_connection_size"), "plumbing_gas.hose_thread"),
    { ...pipe("cw", "P7 optional drain tempering", inlet, r(146, 9.3125), rear, 19.05, "plumbing_gas.hose_thread"), openAsDesigned: true },
    { ...pipe("w", "P6 pumped drain", "indirect_waste", r(-165, 34.8125), rear, size, "plumbing_gas.hose_barb"), flow: 18.5 },
    { ...power(208, r(-76, 14.6875), am16VA), loadClass: "kitchen", label: "E2 single point, 3 phase", poles: 3 },
    aux("feeder", "E3 detergent feeder DPS1/DPS2", -51, 15.6875),
    aux("rinsePower", "E3 rinse feeder RPS1/RPS2", -32, 15.6875),
    aux("fan", "E4 switched exhaust interlock", -28, 17.1875),
    { id: "probe", label: "P3 detergent probe", systemKind: "electrical.controls", flowDirection: "bidirectional", domain: "electrical", shape: "none", position: [-318, 102, 16.375 * IN], direction: left, openAsDesigned: true },
    { ...pipe("detergent", "P4 detergent feed opening", "plumbing_gas.detergent", [318, 170, 30.75 * IN], right, 22.225, "plumbing_gas.bulkhead"), openAsDesigned: true },
    { ...pipe("rinse", "P5 rinse agent", "plumbing_gas.rinse_agent", r(108, 58.75), rear, 3.175, npt), openAsDesigned: true },
  ];
  for (const c of connectors) if (c.direction === rear) cylinder(steel, c.position[0], d / 2 - 16, c.position[2], c.id === "rinse" ? 4 : 10, 32, "y");
  const product = option(base, body, {
    manufacturer: "Hobart", model: "AM16-BAS", material: steel, sheet: "https://www.hobartcorp.com/products/commercial-dishwashers/door-type/hobart-am16-base-door-type-commercial-dishwasher",
    dimensions: [w, d, h], connectors, values: { connection_size: 15.875 }, access: ["right", 762],
    reference: "AM16-Base Electric F48568 pp. 2–4. Single point E2, 208 V 3φ, 52.5 A supply. E3 and E4 switched outputs 1.5 A. Port elevations per legend, lateral offsets schematic. P4 shows one of two 7/8 in access holes. Separate 450 CFM hood if required.",
  });
  return { ...product, definition: { ...product.definition, clearances: [...(product.definition.clearances ?? []),
    { id: "door", name: "Door and service height", purpose: "service_access", face: "top", depth: 83.5 * IN - h },
    { id: "side", name: "Side service", purpose: "service_access", face: "front", depth: 15 * IN },
  ] } } satisfies LibraryEntry;
}

function outlet(body: Body, x: number, z: Dim, height: Dim) {
  body.cylinder(iron, x, 0, z, p("connection_size", 0.5, 4), height);
}

function floorDrain(base: LibraryEntry, version: 1 | 2) {
  const body = productBody();
  const { cylinder, box } = body;
  outlet(body, 0, -101, 72);
  cylinder(iron, 0, 0, -75, 76, 58);
  cylinder(iron, 0, 0, -46, 106.5, 12);
  const top = version === 1 ? steel : PLUMBING_MATERIAL.polishedNickelBronze;
  cylinder(top, 0, 0, -21, 52, 38);
  cylinder(top, 0, 0, -6, 76, 12);
  for (let i = -5; i <= 5; i++) {
    const half = Math.sqrt(63 ** 2 - (i * 11) ** 2);
    for (const side of [-1, 1]) box(dark, i * 11, side * half / 2, 0, 6, half - 8, 1);
  }
  if (version === 1) {
    for (const x of [-67, 67]) cylinder(chrome, x, 0, 0, 4, 2);
  } else {
    // https://files.zurn.com/repair-parts/fd28.pdf p. 1. The parts list
    // gives the count. The pitch circle and head appearance are schematic.
    for (let i = 0; i < 3; i++) {
      const angle = i * 2 * Math.PI / 3;
      cylinder(chrome, 67 * Math.cos(angle), 67 * Math.sin(angle), 0, 4, 2);
    }
  }
  return option(base, body, {
    manufacturer: "Zurn", model: "Z415B NH", version, sheet: zurn("z415b"), material: iron, dimensions: [213, 213, 137], sizes: outlets,
    connectors: [pipe("w", "No-hub outlet", sanitary, [0, 0, -137], down, size, nh)], access: ["top", 305],
    reference: version === 1
      ? "6 in strainer, 213 mm body flange, 97 mm no-hub body height plus 40 mm adjustable top. Outlet sizes 2–4 in. Trap and vent downstream."
      : "Z415B Rev X p. 1. Regular ZN415B polished nickel bronze 6 in top, 213 mm flange, 97 mm no-hub body, 40 mm selected adjustment. Outlets 2–4 in. FD28 Rev B p. 1 lists three #8-32 screws (14855) for strainer 46234. Screw layout and finish schematic. Trap and vent downstream.",
    symbol: [{ kind: "circle", center: [0, 0], radius: 76 }, { kind: "line", from: [-51, -51], to: [51, 51] }, { kind: "line", from: [-51, 51], to: [51, -51] }],
  });
}

function floorSink(base: LibraryEntry) {
  const body = productBody();
  well(body, iron, 0, 0, 0, 305, 305, 152, 21, 103);
  outlet(body, 0, -185.5, 67);
  for (let i = -7; i <= 7; i++) body.box(iron, 16 * i, 0, -6.5, 5, 263, 13);
  for (const side of [-1, 1]) body.box(iron, 0, 71 * side, -6.5, 263, 5, 13);
  return option(base, body, {
    manufacturer: "Zurn", model: "Z1900 NH", sheet: zurn("z1900"), material: iron, dimensions: [305, 305, 219], sizes: outlets, access: ["top", 457],
    connectors: [pipe("w", "No-hub outlet", sanitary, [0, 0, -219], down, size, nh)],
    reference: "Sani-Flor, 305 mm square, 152 mm sump. Z finish no-hub body 219 mm. 13 mm grate slots. Trap and vent downstream.",
  });
}

function trench(base: LibraryEntry) {
  const body = productBody();
  const { box } = body;
  // 8603N constant invert. No pitch change between modules.
  box(hdpe, 0, 0, -142, 2064, 122, 14);
  for (const side of [-1, 1]) {
    box(hdpe, 0, 56 * side, -73, 2064, 10, 126);
    box(iron, 0, 70 * side, -16, 2032, 19, 32);
  }
  for (let i = 0; i < 40; i++) box(iron, -990.6 + i * 50.8, 0, -12, 27, 129, 24);
  for (let i = -1; i <= 1; i++) box(iron, i * 508, 0, -14, 28, 135, 28);
  outlet(body, 0, -173, 56);
  return option(base, body, {
    manufacturer: "Zurn", model: "Z886 8603N", sheet: zurn("z886"), material: hdpe, dimensions: [2064, 159, 201], access: ["top", 457],
    connectors: [pipe("w", "Bottom outlet", sanitary, [0, 0, -201], down, size, nh)], sizes: outlets,
    reference: "p. 1. Neutral 135 mm invert. 2032 mm installed run, 2064 mm including overlap, 102 mm throat, 159 mm reveal. U2/U3/U4 bottom outlet. HDPE channel with iron grating. Grate slots and stub length schematic.",
  });
}

function floorCleanout(base: LibraryEntry) {
  const body = productBody();
  const { cylinder, box } = body;
  const bottom = p("riser_height", -1, -162);
  cylinder(iron, 0, 0, p("riser_height", -0.5, -129), 55, p("riser_height", 1, 66));
  cylinder(iron, 0, 0, -80, 64, 92);
  cylinder(brass, 0, 0, -28, 56, 47);
  cylinder(brass, 0, 0, -7, 65, 14);
  cylinder(dark, 0, 0, -1, 58, 2);
  cylinder(brass, 0, 0, 0, 56, 1);
  for (const x of [-42, 42]) {
    cylinder(steel, x, 0, 0, 6, 2);
    box(dark, x, 0, 1, 1, 8, 1);
  }
  return option(base, body, {
    manufacturer: "Zurn", model: "Z1400 NH 4", sheet: zurn("z1400"), material: iron, dimensions: [130, 130, 162], access: ["top", 457],
    connectors: [pipe("w", "Riser outlet", sanitary, [0, 0, bottom], down, size, nh)],
    reference: "4 in no-hub, 130 mm top, 121 mm body plus 41 mm adjustment. Field riser length below assembly follows Riser neck depth.",
  });
}

function ferrule(base: LibraryEntry, wall: boolean) {
  const body = productBody();
  const { cylinder, box } = body;
  if (wall) {
    cylinder(iron, 0, -37, 0, 56, 74, "y");
    cylinder(steel, 0, -75, 0, 76.2, 2, "y");
    cylinder(chrome, 0, -77, 0, 10, 2, "y");
    box(dark, 0, -78, 0, 12, 1, 1);
    return option(base, body, {
      manufacturer: "Sioux Chief", model: "870-6", sheet: "https://cdn.siouxchief.com/prodscmwebsite/SpecSheets/870%20SERIES%20-%20STAINLESS%20STEEL%20WALL%20CLEANOUT%20COVER%20-%20SPEC%20SHEET.PDF",
      material: steel, dimensions: [152.4, 78, 152.4], access: ["right", 457],
      connectors: [pipe("w", "Field cleanout body", sanitary, [0, 0, 0], rear, size, nh)],
      reference: "870 series. 6 in, 22 gauge stainless wall cover. 4 in cast iron ferrule and fixing screw by others. Body depth schematic.",
      symbol: [{ kind: "rect", center: [0, -39], size: [152.4, 78] }],
    });
  }
  cylinder(iron, 0, 0, -38, 55, 76);
  cylinder(iron, 0, 0, -21, 60, 42);
  cylinder(dark, 0, 0, -2, 50, 4);
  box(iron, 0, 0, 0, 34, 9, 2);
  return option(base, body, {
    manufacturer: "Zurn", model: "Z1440 NH 4", sheet: zurn("z1440"), material: iron, dimensions: [120, 120, 76], access: ["top", 457],
    connectors: [pipe("w", "No-hub outlet", sanitary, [0, 0, -76], down, size, nh)],
    reference: "4 in ferrule, 76 mm high, cast iron body and ABS plug. Outside diameter schematic.",
    symbol: [{ kind: "circle", center: [0, 0], radius: 60 }, { kind: "rect", center: [0, 0], size: [34, 9] }],
  });
}

function inline(base: LibraryEntry, valve: boolean) {
  const body = productBody();
  const { cylinder, box } = body;
  const w = valve ? 304 : 225;
  // Manufacturer shows a half inch of invert drop across the backwater valve.
  const outZ = valve ? -12.7 : 0;
  if (valve) {
    cylinder(iron, -107, 0, 0, 55, 90, "x");
    cylinder(iron, 107, 0, outZ, 55, 90, "x");
    cylinder(iron, 0, 0, 8, 91, 151);
    cylinder(iron, 0, 0, 91, 95, 15);
    cylinder(dark, 0, 0, 99, 90, 2);
    cylinder(iron, 0, 0, 105, 95, 10);
    for (let i = 0; i < 8; i++) cylinder(steel, 88 * Math.cos(i * Math.PI / 4), 88 * Math.sin(i * Math.PI / 4), 115, 6, 10);
  } else {
    cylinder(iron, 0, 0, 0, 55, w, "x");
    cylinder(iron, 0, 0, 44, 58, 64);
    cylinder(dark, 0, 0, 71, 50, 10);
    box(iron, 0, 0, 76, 24, 9, 2);
  }
  return option(base, body, {
    manufacturer: "Zurn", model: valve ? "Z1090 NH 4" : "Z1445 NH 4", sheet: zurn(valve ? "z1090" : "z1445"),
    dimensions: [w, valve ? 190 : 116, valve ? 188 : 132], material: iron, access: ["top", 457],
    connectors: [pipe("in", "No-hub inlet", sanitary, [-w / 2, 0, 0], left, size, nh), pipe("out", "No-hub outlet", sanitary, [w / 2, 0, outZ], right, size, nh)],
    reference: valve ? "4 in flapper check. Inlet and outlet each 152 mm from cover center, 12.7 mm drop. Bolted lid and internal PVC flapper." :
      "4 in straight cleanout tee. 225 mm between no-hub ends. 76 mm from axis to plug. Allow overhead removal.",
    symbol: [{ kind: "rect", center: [0, 0], size: [w, 110] }, { kind: "circle", center: [0, 0], radius: valve ? 95 : 58 }],
  });
}

function ventCap(base: LibraryEntry) {
  const body = productBody();
  const { cylinder } = body;
  cylinder(iron, 0, 0, 11, p("vent_size", 0.5, 8), 22);
  cylinder(iron, 0, 0, 70, 95.25, 12);
  for (let i = 0; i < 16; i++) cylinder(iron, Math.cos(i * Math.PI / 8) * 69, Math.sin(i * Math.PI / 8) * 69, 38, 4, 60);
  cylinder(iron, 0, 0, 11, 76, 8);
  cylinder(steel, 76, 0, 11, 5, 12, "x");
  return option(base, body, {
    manufacturer: "Sioux Chief", model: "868-V234", material: iron, dimensions: [190.5, 190.5, 76.2], access: ["top", 305],
    sheet: "https://cdn.siouxchief.com/prodscmwebsite/SpecSheets/868-V234%20-%20VENT%20CAP%20-%20SPEC%20SHEET.PDF",
    connectors: [pipe("v", "Vent stack below cap", "vent", [0, 0, 0], down, p("vent_size"), nh)],
    sizes: ventSizes,
    reference: "868 series. Top diameter 7½ in, 3 in high, cast iron with set screw. Nominal 2, 3 or 4 in vent pipe below cap. Field riser and roof penetration by installer.",
  });
}

function roofDrain(base: LibraryEntry, overflow: boolean) {
  const body = productBody();
  const { cylinder } = body;
  outlet(body, 0, -104, 58);
  cylinder(iron, 0, 0, -47, 146, 82);
  cylinder(iron, 0, 0, -6, 190.5, 12);
  cylinder(iron, 0, 0, 5, 158, 10);
  cylinder(dark, 0, 0, 10, 138, 3);
  if (overflow) cylinder(iron, 0, 0, p("dam_height", 0.5), 122, p("dam_height"));
  for (let i = 0; i < 30; i++) cylinder(iron, Math.cos(i * Math.PI / 15) * 142, Math.sin(i * Math.PI / 15) * 142, 52, 6, 89);
  cylinder(iron, 0, 0, 98, 151, 11);
  cylinder(iron, 0, 0, 108, 138, 10);
  cylinder(iron, 0, 0, 116, 119, 6);
  for (const x of [-171, 171]) for (const y of [-38, 38]) cylinder(steel, x, y, 6, 7, 12);
  return option(base, body, {
    manufacturer: "Zurn", model: overflow ? "ZC100 NH W2" : "ZC100 NH", material: iron, dimensions: [381, 381, 252], access: ["top", 610],
    sheet: zurn("z100"), connectors: [pipe("out", "No-hub storm outlet", "storm", [0, 0, -133], down, size, nh)],
    sizes: roofOutlets,
    reference: "15 in roof drain with cast iron dome, 133 mm no-hub body below deck. 103 sq in dome free area." + (overflow ? " W2 option, 2 in internal water dam." : ""),
  });
}

/** Keep earlier fixtures readable for models that pinned it. */
export function earlierFixtureProducts(bases: readonly LibraryEntry[]): LibraryEntry[] {
  return bases.flatMap(base => {
    if (base.id === "builtin:plumbing-floor-drain@1") return [floorDrain(base, 1)];
    if (base.id === "builtin:plumbing-wc-flush-tank@1") return [closet(base, "K-3999", 1)];
    return [];
  });
}

/** Independent catalog options. Already-placed project types keep their own geometry. */
export function fixtureProducts(bases: readonly LibraryEntry[]): LibraryEntry[] {
  const byId = new Map(bases.map(entry => [entry.id, entry]));
  function fixture(key: string) {
    const base = byId.get("builtin:plumbing-" + key + "@1") ?? byId.get("builtin:" + key + "@1");
    if (!base) throw new Error("Unknown starter fixture " + key);
    return base;
  }
  return [
    closet(fixture("wc-flush-tank"), "K-3999", 2), closet(fixture("wc-flush-tank-private"), "K-3999"), closet(fixture("wc-flushometer"), "K-4325"), urinal(fixture("urinal")),
    lavatory(fixture("lavatory"), false), handSink(fixture("hand-sink")),
    sink(fixture("sink-1"), 1), dropInSink(fixture("sink-1")), sink(fixture("sink-2"), 2), sink(fixture("sink-3"), 3), mop(fixture("mop-sink")),
    floorDrain(fixture("floor-drain"), 2), floorSink(fixture("floor-sink")), trench(fixture("trench-drain")), hoseBibb(fixture("hose-bibb")),
    fountain(fixture("drinking-fountain")), iceMaker(fixture("ice-maker")), dishwasher(fixture("dishwasher")),
    floorCleanout(fixture("cleanout-floor")), ferrule(fixture("cleanout-wall"), true), inline(fixture("cleanout-inline"), false),
    ferrule(fixture("cleanout"), false), ventCap(fixture("vtr")), roofDrain(fixture("roof-drain"), false),
    roofDrain(fixture("overflow-roof-drain"), true), inline(fixture("backwater-valve"), true),
    closet(fixture("water-closet-floor"), "K-4350"), lavatory(fixture("lavatory-wall"), true),
  ];
}
