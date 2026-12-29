import {
  connectionTypeSchema, productBody, productOption,
  type ClearanceZone, type ConnectionTypeEntry, type Dim, type LibraryEntry,
  type ParamDef, type PartConnector, type ProductOption,
} from "@permitzip/bim-kernel";

const IN = 25.4;
const blue = "plumbing_gas.equipment_enamel_blue";
const grey = "plumbing_gas.equipment_enamel_grey";
const brass = "plumbing_gas.brass_bronze";
const black = "plumbing_gas.black_steel";
const steel = "plumbing_gas.stainless_304";
const chrome = "plumbing_gas.chrome_fixture";
const pvc = "plumbing_gas.pvc_white";
const iron = "plumbing_gas.cast_iron_dwv";
const cold = "domestic_cold_water";
const hot = "domestic_hot_water";
const loop = "domestic_hot_water_return";
const gas = "natural_gas";
const waste = "indirect_waste";
const threaded = "plumbing_gas.threaded";
const flange = "plumbing_gas.flanged";
const diameter = { param: "connection_size" };
const vent = { param: "flue_size" };
const radial = (param: string, add = 0): Dim => ({ param, scale: 0.5, add });
type Point = [number, number, number];
const L: Point = [-1, 0, 0], R: Point = [1, 0, 0], F: Point = [0, -1, 0], B: Point = [0, 1, 0], U: Point = [0, 0, 1], D: Point = [0, 0, -1];

// Keep the primary documents with the type, including when copied between projects.
const literature = {
  65: "https://assets.hotwater.com/damroot/Original/10017/ACGSS00125.pdf",
  66: "https://assets.hotwater.com/damroot/Original/10001/AOSRE50608.pdf",
  67: "https://www.rinnai.us/residential/product-detail/ru199in",
  68: "https://www.stiebel-eltron-usa.com/sites/default/files/pdf/tech-specs-tempra.pdf",
  69: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/20441-source/639250050540000000/es-plt-pdf.pdf",
  70: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/494723-source/639227485960000000/es-lf009-2611.pdf",
  // Zurn BF-375 rev. N (8/24).
  97: "https://www.zurn.com/media-library/web_documents/pdfs/specsheets/bf-375-pdf",
  71: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/20383-source/639250050510000000/es-lf25aub-pdf.pdf",
  72: "https://www.bmeters.com/wp-content/uploads/2023/07/v26.3_WDE-K50_DS.pdf",
  73: "https://www.tacocomfort.com/documents/FileLibrary/100-1.8.pdf",
  74: "https://files.zurn.com/spec-sheets/z1172.pdf",
  80: "https://www.maxitrol.com/download/69/325-l-2psi-prod-page-en/1664/325l-2psi-lever-acting-design.pdf",
  81: "https://www.asc-es.com/resource/Stainless%20Steel%20150%20Threaded%20MSS%20Tee%20Heavy%20Pattern%20Submittal",
  82: "https://www.vulcanequipment.com/sites/default/files/webdam_asset/86180559.pdf",
  83: "https://www.vulcanequipment.com/sites/default/files/webdam_asset/85620951.pdf",
  84: "https://www.vulcanequipment.com/sites/default/files/webdam_asset/85620925.pdf",
  85: "https://www.apator.com/sites/default/files/documents/2022.156.en-ug-g25.pdf",
  89: "https://assets.hotwater.com/damroot/Original/10001/AOSTT35200.pdf",
  90: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/15962-source/639250020430000000/es-wq-cws150-pdf.pdf",
  91: "https://assets.hotwater.com/damroot/Original/10004/AOSBG56000.pdf",
  92: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/20379-source/639250050510000000/es-lf1170-lfl1170-pdf.pdf",
  93: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/19837-source/639252896790000000/es-lftp300-2544.pdf",
  95: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/633913-source/639325377600000000/es-lf007s-0626.pdf",
  96: "https://www.watts.com/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/20402-source/639250050510000000/es-lf800m4qt-2409.pdf",
};

/** Different ratings and connection sizes need their own catalog rows. */
export const equipmentConnectionTypes: readonly ConnectionTypeEntry[] = [
  ["BTH199", "Cyclone Flex BTH-199", { cw: '1-1/2"', hw: '1-1/2"', g: '3/4"' }, 199.9, 120, 600],
  ["RU199I", "Rinnai RU199iN", { cw: '3/4"', hw: '3/4"', g: '3/4"' }, 199, 120, 480],
  ["TEMPRA24", "Tempra 24 Plus, two 50 A circuits", { cw: '3/4"', hw: '3/4"' }, 0, 240, 24000],
  ["V36S6BN", "Vulcan range", { g: '1"' }, 215],
  ["VLG400", "Vulcan fryer", { g: '3/4"' }, 120],
  ["VCRG36M", "Vulcan manual griddle", { g: '3/4"' }, 75],
  ["TACO007", "Taco stainless circulator", {}, 0, 115, 87.4],
  ["Z11721000", "Zurn grease interceptor, 100 gpm", { w: '3"' }],
  ["CN2300", "A. O. Smith neutralizer", { w: '1/2"' }],
  ["TJV140", "Jacketed storage tank", { hw: '2-1/2"', cw: '2-1/2"' }],
  ["M4418W", "Watts simplex softener, verify drain and 120 V supply load", { cw: '1-1/2"' }],
].map(([designator, description, sizes, mbh, voltage, loadVa]) => connectionTypeSchema.parse({
  type: "connection_type", designator, description, trade: mbh ? "gas" : "plumbing",
  quantities: { sizes, ...(mbh ? { mbh } : {}) },
  ...(voltage ? { voltage, poles: voltage === 240 ? 2 : 1, loadVa, loadClass: designator === "TEMPRA24" ? "heating" : "motor" } : {}),
  comments: "Verify project loads, pipe sizing and supply pressures independently.",
}));

/** Fixed manufacturer envelope. Service zones are separate project allowances.
 * Port stubs terminate exactly at the defined routing point. */
function assembly() {
  const { geometry, box, cylinder } = productBody();
  const connectors: PartConnector[] = [];
  function stub(at: Point, normal: Point, radius: Dim, length: number, mat: string) {
    cylinder(mat, at[0] - normal[0] * length / 2, at[1] - normal[1] * length / 2, at[2] - normal[2] * length / 2, radius, length, normal[0] ? "x" : normal[1] ? "y" : "z");
  }
  function port(id: string, label: string, systemKind: string, position: Point, direction: Point, size: number | { param: string }, flowDirection: "in" | "out", endType = threaded, length = 24, open = false) {
    const air = systemKind === "mechanical.flue" || systemKind === "mechanical.combustion_air";
    connectors.push({ id, label, domain: air ? "duct" : "pipe", systemKind, position, direction, shape: "round", diameter: size, endType, flowDirection, ...(open ? { openAsDesigned: true } : {}) });
    const material = air ? pvc : endType === flange ? grey : systemKind === gas ? black : brass;
    stub(position, direction, typeof size === "number" ? size / 2 + 3 : radial(size.param, 3), length, material);
    stub(position, direction, typeof size === "number" ? size / 2 - 1 : radial(size.param, -1), 1, black);
  }
  function electric(position: Point, direction: Point, voltage: number, flow?: number, id = "power") {
    connectors.push({ id, label: id === "power" ? "Power" : "Second circuit", domain: "electrical", systemKind: "power", flowDirection: "in", position, direction, shape: "none", voltage, poles: voltage > 120 ? 2 : 1, ...(flow ? { flow } : {}) });
    stub(position, direction, 9, 18, black);
  }
  function inline(system: string, width: number, z: number, end = threaded, length = 23) {
    port("in", "Inlet", system, [-width / 2, 0, z], L, diameter, "in", end, length);
    port("out", "Outlet", system, [width / 2, 0, z], R, diameter, "out", end, length);
  }
  function controls(position: Point, direction: Point) {
    connectors.push({ id: "control", label: "Optional controller", domain: "electrical", systemKind: "electrical.controls", flowDirection: "bidirectional", shape: "none", position, direction, openAsDesigned: true });
    stub(position, direction, 6, 18, black);
  }
  return { geometry, box, cylinder, port, electric, inline, controls, connectors };
}
type Values = Record<string, number | string>;
type Body = ReturnType<typeof assembly>;

export function equipmentProducts(bases: readonly LibraryEntry[]): LibraryEntry[] {
  const result: LibraryEntry[] = [];
  function add(slug: string, index: keyof typeof literature, make: string, model: string, material: string, body: Body, dims: [number, number, number, number], reference: string,
    values: Values = {}, access: ProductOption["access"] = ["right", 610], sizes?: ProductOption["sizes"], clearances: ClearanceZone[] = []) {
    const base = bases.find(entry => entry.id === "builtin:plumbing-" + slug + "@1");
    if (!base) return;
    const [width, depth, height, connection_size] = dims;
    const d = base.definition;
    // Reuse the trade role, tags and symbol, never the generic performance or loss assumptions.
    const productValues: Values = { width, depth, height, connection_size, ...values };
    for (const key of ["default_connection_type", "plumbing_source", "heater_kind", "backflow_kind", "asse_standard", "role", "primer_kind"]) {
      if (typeof d.typeValues[key] === "string") productValues[key] ??= d.typeValues[key];
    }
    const typeParams = Object.entries(productValues).map(([name, value]): ParamDef => {
      const existing = d.typeParams.find(p => p.name === name);
      if (existing) return existing;
      const label = name.replace(/_/g, " ");
      if (typeof value === "string") return { name, label, kind: "text" };
      if (name.endsWith("_size")) return { name, label, kind: "length", unit: "mm", min: 5 };
      return { name, label, kind: "number", unit: "none", min: 0 };
    });
    const option = productOption({ ...base, definition: { ...d, typeValues: productValues, typeParams, clearances } }, {
      manufacturer: make, model, material, geometry: body.geometry, connectors: body.connectors, reference, sheet: literature[index], access, sizes,
    });
    result.push(option);
  }

  // A. O. Smith cylindrical units, body centred on the floor datum.
  for (const id of [65, 66, 89] as const) {
    const body = assembly();
    const { box, cylinder, electric, port } = body;
    const r = (id === 65 ? 27.75 : id === 66 ? 23 : 30) * IN / 2;
    const h = (id === 65 ? 76.5 : id === 66 ? 49.25 : 87) * IN;
    const z = id === 65 ? 64 * IN : h;
    cylinder(blue, 0, 0, z / 2, r, z - 22);
    for (const t of [10, z - 10]) cylinder(grey, 0, 0, t, r, 20);
    for (const t of [z * 0.18, z * 0.77]) {
      box(grey, 0, -r, t, 144, 22, 176);
      for (const x of [-56, 56]) for (const dz of [-70, 70]) cylinder(chrome, x, -r - 12, t + dz, 4, 3, "y");
    }
    if (id === 89) {
      // Figure 1 has four G tappings, bottom F, three 1 in ports and ¾ in well.
      for (const [name, service, side, pos, flow] of [
        ["cw", cold, L, 21.5, "in"], ["hw", hot, R, 72.5, "out"],
        ["lower", cold, R, 21.5, "in"], ["upper", hot, L, 72.5, "out"],
      ] as const) port(name, name + " G tapping", service, [side[0] * (r + 15), 0, pos * IN], side, diameter, flow, threaded, 25, name === "lower" || name === "upper");
      port("drain", "Bottom F tapping", waste, [0, 0, 0], D, 38.1, "out");
      port("hwr", "Return tapping", loop, [0, r + 20, 21.5 * IN], B, IN, "in", threaded, 28, true);
      port("tp_relief", "Upper accessory tapping", waste, [0, r + 20, 68 * IN], B, IN, "out", threaded, 28);
      port("aux", "Spare lower tapping", loop, [0, -r - 20, 28 * IN], F, IN, "in", threaded, 28, true);
      cylinder(brass, 0, -r, 38 * IN, 15, 41, "y");
      for (const x of [-8 * IN, 0]) cylinder(grey, x, 0, h, 31, 13);
      body.controls([0, -r - 30, 38 * IN], F);
      add("buffer-tank", 89, "A. O. Smith", "TJV-140A", blue, body, [2*r, 2*r, h, 63.5], "AOSTT35200 p. 2, figure 1. 140 gal jacketed storage tank, four 2½ in tappings. Confirm accessory port offsets, relief, bulb well controls and return with engineer.", { capacity_gal: 140, working_pressure_psi: 160, default_connection_type: "TJV140" });
      continue;
    }
    port("drain", "Drain valve", waste, [id === 65 ? -109 : 0, -r - 42, 76.2], F, 19.05, "out", threaded, 74, true);
    if (id === 65) port("tp_relief", "T&P discharge", waste, [-176, -r-45, 56.375 * IN], F, 19.05, "out", threaded, 106);
    else port("tp_relief", "T&P discharge", waste, [-r-45, 0, 40.375 * IN], L, 19.05, "out", threaded, 55);
    if (id === 66) {
      for (const x of [-102, 102]) cylinder(x < 0 ? "plumbing_gas.pex_red" : "plumbing_gas.pex_blue", x, 0, h + 4, 25, 8);
      port("cw", "Cold inlet", cold, [102, 0, h+25], U, diameter, "in");
      port("hw", "Hot outlet", hot, [-102, 0, h+25], U, diameter, "out");
      electric([0, 82, h+12], U, 240, 4500);
      add("water-heater-electric-tank", 66, "A. O. Smith", "ENS-50", blue, body, [2*r, 2*r, h, 19.05], "AOSRE50608, ENS-50. 50 gal nominal, 46 gal rated. Dual 4.5 kW elements, non-simultaneous. Verify nipples and service projections.", { capacity_gal: 50, input_watts: 4500 });
    } else {
      cylinder(black, 0, 0, z+39, 236, 78);
      box(grey, 0, 0, z+130, 375, 320, 118);
      cylinder(grey, 0, 44, z+193, 119, 115);
      box(black, 0, -r-16, z-91, 203, 38, 113);
      box(chrome, 0, -r-37, z-91, 138, 6, 72);
      port("cw", "Cold inlet", cold, [0, -r-38, 6.3125*IN], F, diameter, "in", threaded, 48);
      port("hw", "Hot outlet", hot, [0, -259, z+86], U, diameter, "out", threaded, 94);
      port("hwr", "Recirculation", loop, [0, -r-38, 18.25*IN], F, 19.05, "in", threaded, 48);
      port("g", "Natural gas", gas, [r+6, 194, 75.5*IN], R, 19.05, "in", threaded, 304);
      port("intake", "Combustion intake", "mechanical.combustion_air", [r+52, 118, 70*IN], R, vent, "in", "mechanical.slip", 337);
      port("flue", "Exhaust elbow", "mechanical.flue", [288, -r-46, 11.25*IN], F, vent, "out", "mechanical.slip", 220);
      port("condensate", "Condensate trap", "condensate", [131, -r-78, 85], F, 19.05, "out", "plumbing_gas.solvent_weld", 130);
      electric([151, 0, z+203], U, 120, 600);
      body.controls([-145, -102, z+203], U);
      add("water-heater-tank", 65, "A. O. Smith", "BTH-199 Cyclone Flex", blue, body, [2*r, 2*r, h, 38.1], "ACGSS00125 pp. 2–5. Direct vent, 100 gal. Recovery at 100°F rise. Vent length depends on diameter. Angled stubs represented orthogonally. Verify offsets, condensate stub, elbow and BMS option.", { default_connection_type: "BTH199", capacity_gal: 100, input_mbh: 199.9, thermal_efficiency: 0.96, recovery_gph: 230, flue_size: 76.2 }, ["right", 610], { param: "flue_size", mm: [50.8, 76.2, 101.6] });
    }
  }

  for (const combustion of [true, false]) {
    const body = assembly();
    const { box, cylinder, port, electric } = body;
    const [w, h, d] = combustion ? [470, 670, 290] : [420, 369, 117];
    box(grey, 0, 5, h/2, w, d-10, h);
    box(pvc, 0, -d/2+7, h/2, w-8, 11, h-6);
    for (const x of [-w/2+18, w/2-18]) for (const z of [16, h-16]) cylinder(steel, x, -d/2, z, 5, 4, "y");
    box(black, 0, -d/2, h*0.24, 96, 8, 80);
    box(chrome, 0, -d/2-5, h*0.24+12, 65, 2, 33);
    for (const x of [-26, 0, 26]) cylinder(grey, x, -d/2-6, h*0.24-21, 7, 4, "y");
    if (combustion) {
      port("cw", "Cold water", cold, [-7, 55, -29], D, diameter, "in", threaded, 36);
      port("hw", "Hot water", hot, [-127, -11, -29], D, diameter, "out", threaded, 36);
      port("g", "Gas supply", gas, [144, 74, -29], D, 19.05, "in", threaded, 36);
      port("tp_relief", "Pressure relief valve", waste, [-29,-48,-29], D, 19.05, "out", threaded, 36);
      port("condensate", "Condensate drain", "condensate", [102,-60,-29], D, 12.7, "out", threaded, 36);
      for (const x of [-80, 80]) {
        cylinder(black, x, 0, h+10, radial("flue_size", 14), 22);
        port(x < 0 ? "flue" : "intake", x < 0 ? "Exhaust" : "Combustion air", x < 0 ? "mechanical.flue" : "mechanical.combustion_air", [x,0,h+49], U, vent, x < 0 ? "out" : "in", "mechanical.slip", 38);
      }
      electric([-181, 56, -12], D, 120, 480);
      body.controls([-181, 0, -12], D);
      add("water-heater-gas-tankless", 67, "Rinnai", "RU199iN", pvc, body, [w,d,h,19.05], "RUi-SP-1 p. 2. Twin-pipe direct vent, 199,000 BTU/h, hot/cold/gas NPT. 120 V 4 A maximum. Verify vent lengths, PRV fitting and remote wiring.", {
        default_connection_type: "RU199I", input_mbh: 199, flue_size: 50.8, max_flow_gpm: 9.8,
      }, ["right", 610], { param: "flue_size", mm: [50.8, 76.2] }, [
        { id: "isolation", name: "Bottom piping", face: "bottom", purpose: "service_access", depth: 305 },
        ...(["top","front","back"] as const).map(face => ({ id: "housing_"+face, name: "Housing clearance", face, purpose: "keep_out", depth: 51 })),
      ]);
    } else {
      port("cw", "Cold inlet", cold, [90,0,-24], D, diameter, "in", threaded, 30);
      port("hw", "Hot outlet", hot, [-90,0,-24], D, diameter, "out", threaded, 30);
      electric([104, 0, h+12], U, 240, 12000);
      electric([150, 0, h+12], U, 240, 12000, "power_2");
      add("water-heater-electric-tankless", 68, "Stiebel Eltron", "Tempra 24 Plus 224199", pvc, body, [w,d,h,19.05], "Tempra technical data, 240 V configuration, two independent 50 A circuits, ¾ in NPT. Electrical entry and plumbing offsets schematic.", { default_connection_type: "TEMPRA24", input_watts: 24000 });
    }
  }
  {
    const body = assembly();
    const { cylinder, port } = body;
    const r = 5.25 * IN, height = 13.5 * IN;
    cylinder(grey, 0,0,height/2, r, height-112);
    for (const sign of [-1,1]) {
      for (let n=0; n<8; n++) cylinder(grey, 0,0, height/2+sign*(height/2-53+n*6), r*Math.sqrt(1-(n/8)**2), 7);
    }
    cylinder(black,0,0,height*0.49,r+2,12);
    cylinder(black,0,0,height-9,13,18);
    port("cw", "Male water connection", cold, [0,0,0], D, diameter, "in");
    add("expansion-tank",69,"Watts","PLT-12-M1",grey,body,[r*2,r*2,height,19.05],"ES-PLT p. 2. 4.5 gal, 20 psi air pre-charge, 150 psi maximum. Valve cap and weld seam schematic.",{ volume_gal: 4.5, precharge_psi: 20 }, ["top",305]);
  }

  // Shut-off handles, four test cocks and cover bolts share the same bore datum.
  for (const rp of [true,false]) {
    const body = assembly();
    const { cylinder, box, inline, port } = body;
    const w = rp ? 543 : 495, core = rp ? 343 : 340;
    inline(cold,w,0,threaded,40);
    cylinder(brass, 0,0,0,51,core,"x");
    for (const sign of [-1,1]) {
      const x = sign * (core+w)/4;
      cylinder(brass,x,0,0,41,(w-core)/2-17,"x");
      cylinder(brass,x,0,45,15,50);
      box(blue,x-sign*52,0,68,142,16,9);
      cylinder(steel,x,0,75,9,7);
      cylinder(brass,sign*(core/2-10),0,0,58,18,"x");
    }
    box(brass,0,0,32,230,91,55);
    box(grey,0,0,62,244,101,12);
    for (const x of [-105,-35,35,105]) for (const y of [-39,39]) cylinder(steel,x,y,75,7,14);
    for (const x of [-196,-94,51,124]) {
      cylinder(brass,x,0,77,10,57);
      cylinder(blue,x,-11,90,6,22,"y");
    }
    if (rp) {
      cylinder(brass,0,0,-53,54,57);
      cylinder(grey,0,0,-76,66,9);
      port("relief","Relief discharge to air gap",waste,[0,0,-108],D,50.8,"out",threaded,39,true);
    }
    add(rp?"rpz":"dcva",rp?70:95,"Watts",rp?"LF009M2QT 2 in":"LF007M1QT 2 in",brass,body,[w,rp?151:156,rp?222:159,50.8],
      rp?"ES-LF009 p. 4, A 543 mm, D 343 mm. Relief is open to an air gap. Size indirect waste separately.":"ES-LF007S p. 3, unstrained 2 in assembly. 495 mm face to face. Test cocks shown closed.",{},["top",610]);
  }
  {
    // 4 in reduced pressure zone, NRS gate valves, flanged. BF-375's 4 in row: A 956, B 495 without valves, D 114, E 464.
    const body = assembly();
    const { box, cylinder, inline, port } = body;
    const end = 956, core = 495, valve = (end - core) / 2;
    inline(cold, end, 0, flange, 24);
    cylinder(blue, 0, 0, 0, 72, core, "x");
    for (const sign of [-1, 1]) {
      const x = sign * (core + valve) / 2;
      for (const face of [core / 2 + 12, end / 2 - 12]) cylinder(grey, sign * face, 0, 0, 114, 24, "x");
      cylinder(blue, x, 0, 0, 68, valve - 40, "x");
      cylinder(blue, x, 0, 150, 58, 180);
      cylinder(steel, x, 0, 340, 14, 200);
      cylinder(black, x, 0, 454, 100, 20);
      box(blue, sign * 120, 0, 92, 170, 170, 70);
    }
    cylinder(blue, 0, 0, -92, 62, 60);
    port("relief", "Relief discharge to air gap", waste, [0, 0, -160], D, 50.8, "out", threaded, 39, true);
    add("rpz", 97, "Zurn Wilkins", "375 4 in NRS flanged", blue, body, [end, 229, 624, 101.6],
      "BF-375 rev. N, 4 in: 956 mm face to face with NRS gate valves, 464 mm above the centreline, 229 mm wide, ANSI B16.42 class 150 flanges. Relief port size, position and body shape are indicative. Confirm the air gap, relief drain, clearances and pressure loss with the maker.",
      {}, ["top", 610]);
  }
  {
    const body = assembly();
    const { cylinder, inline } = body;
    inline(cold,225,0);
    cylinder(brass,0,0,0,45,193,"x");
    cylinder(brass,0,0,-28,47,85);
    cylinder(black,0,0,-75,45,16);
    cylinder(brass,0,0,53,60,34);
    cylinder(grey,0,0,118,41,101);
    cylinder(brass,0,0,171,29,12);
    cylinder(steel,0,0,190,8,26);
    for (let i=0; i<8; i++) cylinder(steel,52*Math.cos(i*Math.PI/4),52*Math.sin(i*Math.PI/4),75,5,11);
    add("prv",71,"Watts","LF25AUB-Z3 2 in",brass,body,[225,120,286,50.8],"ES-LF25AUB p. 2. 2 in single-union valve, A1 225, C 286, D 83 mm. Strainer and adjustment hardware illustrative.",{},["top",345]);
  }
  {
    const body = assembly();
    const { cylinder, inline } = body;
    inline(cold,200,0,flange);
    cylinder(blue,0,0,0,42,180,"x");
    for (const x of [-89,89]) {
      cylinder(blue,x,0,0,78,18,"x");
      for (let i=0;i<4;i++) cylinder(black,x,61*Math.sin(i*Math.PI/2+0.785),61*Math.cos(i*Math.PI/2+0.785),8,19,"x");
    }
    cylinder(blue,0,0,45,62,70);
    cylinder(blue,0,0,83,74,12);
    for (let i=0;i<6;i++) cylinder(brass,61*Math.sin(i*Math.PI/3),61*Math.cos(i*Math.PI/3),94,5,10);
    cylinder(pvc,0,0,109,47,38);
    cylinder(chrome,0,0,128,41,4);
    body.box(black,0,0,130,51,15,1);
    add("water-meter",72,"B METERS","WDE-K50 DN50",blue,body,[200,156,208,50],"WDE-K50 p. 2. DN50 cold water, Q3 40 m³/h, L 200 mm, H 130 mm, h 78 mm. Bare meter. Verify mating flange drilling.",{ nominal_m3h: 40, plumbing_source: "water_meter" },["top",305]);
  }
  {
    const body = assembly();
    const { cylinder, box, inline } = body;
    inline(loop,162,0,flange,47);
    cylinder(steel,0,0,0,50,66,"y");
    for (const x of [-71,71]) {
      cylinder(steel,x,0,0,42,16,"x");
      for (const y of [-32,32]) cylinder(black,x,y,0,6,17,"x");
    }
    cylinder(grey,0,-75,0,48,90,"y");
    cylinder(black,0,-123,0,42,9,"y");
    for (let n=0;n<5;n++) cylinder(black,0,-54-n*12,0,49,3,"y");
    box(grey,0,-75,62,69,65,37);
    body.electric([0,-75,91],U,115,87.4);
    add("recirc-pump",73,"Taco","007-SF5",steel,body,[162,162,141,19.05],"101-029 p. 2. Stainless, 6⅜ in flange spacing. 115 V, 0.76 A, 1/25 hp. Maximum flow and head are separate limits.",{ motor_hp: 0.04, pump_shutoff_head_ft:10, max_flow_gpm:23, voltage:115, default_connection_type:"TACO007" },["right",305],{param:"connection_size",mm:[19.05,25.4,31.75,38.1]});
  }
  {
    const body = assembly();
    const { box, cylinder } = body;
    box(black,0,0,328,1040,828,656);
    box(grey,0,0,660,1086,854,20);
    box(black,0,0,678,1062,832,16);
    for (const x of [-370,370]) {
      box(steel,x,0,685,29,128,2);
      for (const y of [-50,50]) cylinder(black,x,y,686,8,2);
    }
    for (const x of [-490,-250,0,250,490]) for (const y of [-390,390]) cylinder(steel,x,y,684,8,5);
    cylinder(brass,446,0,685,33,5);
    body.inline("sanitary",1086,584,threaded,51);
    add("grease-interceptor",74,"Zurn","Z1172-1000 100 gpm",black,body,[1086,854,686,76.2],"Z1172 size 1000, high threaded inlet and outlet at 584 mm. 110 gal water, 200 lb grease. Internal bypass, coordinate separate flow control.", { default_connection_type:"Z11721000", rated_gpm:100, grease_capacity_lb:200, liquid_capacity_gal:110, plumbing_source:"grease_interceptor" },["top",915]);
  }
  {
    const body = assembly();
    const { cylinder } = body;
    body.inline(gas,149,0,threaded,28);
    cylinder(grey,0,0,0,22,123,"x");
    cylinder(grey,0,0,28,66,20);
    cylinder(brass,0,0,34,69,3);
    cylinder(grey,0,0,40,69,8);
    for (let n=0;n<8;n++) {
      const theta=n*Math.PI/4;
      cylinder(steel,61*Math.cos(theta),61*Math.sin(theta),46,3,4);
    }
    cylinder(grey,0,0,75,17,62);
    cylinder(black,0,0,108,18,6);
    cylinder(brass,40,0,54,10,20);
    cylinder(grey,40,0,65,12,4);
    add("gas-regulator",80,"Maxitrol","325-5L with vent limiter",grey,body,[149,138,133,25.4],"7th edition pp. 52–54, maximum design envelope. Upright installation with ⅜ in vent limiter accessory. Verify regulator sizing against operating pressures.",{capacity_mbh:600,appliance_limit_mbh:425, inlet_rating_psi:2},["top",305],{param:"connection_size",mm:[19.05,25.4]});
  }
  {
    const body = assembly();
    const { cylinder, port } = body;
    cylinder(steel,0,0,0,16,61.21);
    cylinder(steel,13,0,0,16,30,"x");
    for (const z of [-26,26]) cylinder(steel,0,0,z,18,9);
    cylinder(steel,26,0,0,18,9,"x");
    port("in","Gas supply",gas,[0,0,30.6],U,diameter,"in",threaded,10);
    port("out","Appliance",gas,[30.48,0,0],R,diameter,"out",threaded,10);
    cylinder(black,0,0,{param:"leg_size",scale:-0.5,add:-30},13.3,{param:"leg_size"});
    cylinder(grey,0,0,{param:"leg_size",scale:-1,add:-30},18,20);
    add("sediment-trap",81,"Trenton","SS316-62006 tee + field drip leg",steel,body,[49,36,172.2,19.05],"MSS SP-114 heavy pattern ¾ in NPT stainless tee. Field nipple length is a project allowance, verify cap and leg materials. Finish represents stainless steel.",{leg_size:101.6},["bottom",305],{param:"leg_size",mm:[76.2,101.6,152.4]});
  }

  // Commercial gas equipment with atmospheric burners. Hood, make-up air and
  // fire suppression belong to the installation, not these appliance bodies.
  for (const id of [82,83,84] as const) {
    const body = assembly();
    const { box,cylinder,port } = body;
    const range=id===82, fryer=id===83;
    const w=(fryer?15.5:36)*IN, d=(range?34:fryer?29.75:30.5)*IN, h=(range?57:fryer?47.625:16)*IN;
    const top=(range?36:fryer?34.625:12.5)*IN, leg=(id===84?4:6)*IN;
    const front=-d/2, back=d/2;
    for (const x of [-w/2+40,w/2-40]) for(const y of [front+70,back-70]){
      cylinder(steel,x,y,leg/2,21,leg);
      cylinder(black,x,y,9,22,18);
    }
    box(steel,0,8,(top+leg-20)/2,w,d-54,top-leg-20);
    box(grey,0,front+24,leg+12,w-12,26,24);
    box(steel,0,0,top-18,w,d-26,18);
    if (range || fryer) {
      box(steel,0,back-47,(top+h)/2-10,w,94,h-top+20);
      box(black,0,back-47,h-4,w-55,46,9);
      box(grey,0,front+23,top*0.5,w-50,26,top*0.55);
      box(steel,0,front+7,top*0.5,w-68,12,top*0.55-12);
      box(black,0,front-2,top*0.68,w*0.69,23,24);
    }
    if (range) {
      box(steel,0,back-124,h-12,w,248,24);
      for(const x of [-292,0,292]) for(const y of [-189,132]){
        box(iron,x,y,top-7,283,302,10);
        cylinder(brass,x,y,top+2,64,5);
        cylinder(iron,x,y,top+4,55,7);
        for(const dx of [-106,106]) box(black,x+dx,y,top,14,270,14);
      }
    } else if(fryer) {
      box(iron,0,-10,top-7,356,356,11);
      for(const x of [-85,85]) {
        box(steel,x,-10,top,161,330,24);
        box(grey,x,-10,top+8,148,310,10);
        for(let i=-2;i<=2;i++) box(chrome,x+i*27,-10,top+14,3,305,4);
        box(steel,x,-182,top+50,13,13,110);
        cylinder(black,x,-280,top+100,14,212,"y");
      }
      box(steel,0,back-106,top+100,350,40,19);
    } else {
      box(chrome,0,back-320,top-7,w-24,24*IN,15);
      box(steel,0,back-11,(top+h)/2,w,15,h-top);
      for(const x of [-w/2+6,w/2-6]) box(steel,x,back-320,(top+h)/2,12,24*IN,h-top);
      box(black,0,front+98,top-8,w-75,39,8);
      box(grey,-300,front+31,57,168,26,91);
      box(black,-300,front+9,77,125,24,12);
      for(let n=0;n<14;n++) box(black,-390+n*60,front+17,top-44,41,4,12);
    }
    if(!fryer) for(let i=0;i<(range?6:3);i++){
      const x=range?(i-2.5)*130:(i-1)*305;
      cylinder(black,x,front+15,top-95,32,47,"y");
      box(grey,x,front-11,top-95,10,7,45);
    }
    port("g","Rear natural gas",gas,[range?0:fryer?0:w/2-1.75*IN,back,(range?28:fryer?7.55:7)*IN],B,diameter,"in",threaded,52);
    add(range?"gas-range":fryer?"gas-fryer":"gas-grill",id,"Vulcan",range?"36S-6BN":fryer?"LG400":"VCRG36-M",steel,body,[w,d,h,range?25.4:19.05],
      range?"Page 2, standard gas oven with six open burners. 36 in working height. Verify rear gas offset and hood separately.":
      fryer?"Page 2, 45–50 lb frypot. 14 × 14 in tank with ¾ in NPT rear fitting. Verify lateral offset, oil handling, hood and adjacent burner separation.":
      "Page 2, three burners and grease drawer. Inlet 7 in high, 1¾ in from right side. Minimum 4 in legs. Coordinate separate hood.",
      {default_connection_type:range?"V36S6BN":fryer?"VLG400":"VCRG36M",input_mbh:range?215:fryer?120:75},
      ["right",915],undefined,(["left","front","back"] as const).map(face=>({face,id:"wall_"+face,name:"Combustible clearance",purpose:"keep_out",depth:(range&&face!=="left"?10:6)*IN})));
  }
  {
    const body = assembly();
    const { box, cylinder, port } = body;
    box(grey,0,0,170,444,301,340);
    box(steel,0,0,165,456,313,14);
    box(black,0,-151,248,224,70,126);
    box(grey,0,-187,243,215,13,108);
    box(black,0,-194,261,158,3,29);
    for(let n=0;n<8;n++) box(pvc,-67+n*19,-197,261,10,4,20);
    for(const x of [-140,140]) cylinder(steel,x,-15.5,345,42,20);
    port("in","Utility · G2 BS",gas,[-140,-15.5,380],U,diameter,"in","plumbing_gas.bspp",32);
    port("out","Service · G2 BS",gas,[140,-15.5,380],U,diameter,"out","plumbing_gas.bspp",32);
    body.controls([93,-203,213],F);
    add("gas-meter",85,"Apator","UG G25 G2 BS",grey,body,[456,313,380,50.8],"Steel body, p. 2, 280 mm spacing, 380 mm height with G2 BS parallel threads. Register projects beyond casing. Optional NI-3 pulse output.",{nominal_m3h:25,maximum_m3h:40,minimum_m3h:0.25,pressure_limit_bar:0.5,plumbing_source:"gas_meter"});
  }
  {
    const body=assembly();
    const { box, cylinder, port }=body;
    cylinder(blue,-240,0,832,203,1560);
    for(const z of [40,1617]) cylinder(black,-240,0,z,188,80);
    cylinder(grey,-240,0,1652,133,39);
    cylinder(black,-240,0,1702,66,103);
    cylinder(black,-240,0,1734,33,155,"x");
    box(grey,-240,-66,1797,180,90,144);
    box(black,-240,-114,1808,158,7,86);
    box(blue,-240,-119,1818,113,5,36);
    for(const x of [-285,-255,-225,-195]) cylinder(chrome,x,-122,1783,8,5,"y");
    cylinder(grey,240,0,501,228.5,1002);
    cylinder(black,240,0,996,229,40);
    cylinder(black,240,0,32,228.5,64);
    cylinder(pvc,0,0,1693,7,480,"x");
    cylinder(pvc,240,0,1352,7,681);
    port("in","Cold feed",cold,[-340,0,1734],L,diameter,"in",threaded,36);
    cylinder(grey,-52,0,1734,29,255,"x");
    port("out","Softened water · project elbow",cold,[53,115,1734],B,diameter,"out",threaded,125);
    port("w","Backwash · air gap",waste,[-240,100,1734],B,{param:"drain_size"},"out",threaded,48);
    port("overflow","Brine overflow · air gap",waste,[240,249,900],B,{param:"overflow_size"},"out","plumbing_gas.hose_barb",42);
    body.electric([-240,-87,1869],U,120);
    add("water-softener",90,"Watts","M4418W",blue,body,[937,498,1869,38.1],"68105559 simplex. 16 × 65 in vessel and 18 × 40 in brine tank. A/B 1734 mm, C 1869. Allow 44 × 24 × 75 in. Verify drain sizes, end fittings, port offsets and 120 V load with supplier.",{default_connection_type:"M4418W",capacity_kilograins:120,service_flow_gpm:57,pressure_drop_psi:15,backwash_gpm:7,salt_capacity_lb:400,drain_size:25.4,overflow_size:19.05});
  }
  {
    const body=assembly();
    const { cylinder,box }=body;
    cylinder(pvc,0,0,0,30.16,362,"x");
    for(const s of [-1,1]){
      cylinder(grey,s*178,0,0,32,22,"x");
      cylinder(pvc,s*201,0,0,17,38,"x");
      cylinder(black,s*216,0,0,20,12,"x");
      cylinder(black,s*117,0,0,33,17,"x");
      box(black,s*117,0,-31,24,60,9);
    }
    body.inline("condensate",476.25,0,threaded,25);
    add("condensate-neutralizer",91,"A. O. Smith","CN2-300",pvc,body,[476.25,60.325,69.85,12.7],"AOSBG56000 dimensions A–C. ½ in FNPT, 18¾ in long with 2⅜ in tube. Verify slope and media replacement access.",{default_connection_type:"CN2300",min_input_mbh:75,max_input_mbh:300,media:"Calcite and magnesium oxide"},["top",305]);
  }
  {
    const body=assembly();
    const { cylinder,port }=body;
    cylinder(brass,0,0,0,19,114,"x");
    cylinder(brass,0,0,-10,21,94);
    for(const x of [-43,43]) cylinder(brass,x,0,0,24,17,"x");
    cylinder(brass,0,0,-55,24,17);
    cylinder(grey,0,0,29,23,8);
    cylinder(black,0,0,44,24,26);
    for(let n=0;n<12;n++) cylinder(grey,23*Math.cos(n*Math.PI/6),23*Math.sin(n*Math.PI/6),44,2,23);
    port("cw","Cold",cold,[67.5,0,0],R,diameter,"in");
    port("hw","Hot",hot,[-67.5,0,0],L,diameter,"in");
    port("out","Tempered",hot,[0,0,-86],D,diameter,"out");
    add("mixing-valve",92,"Watts","LF1170M2-UT 1 in",brass,body,[135,50,143,25.4],"Page 2, threaded union model. A 135, B 143, C 86 mm. Integral check valves and lockable adjustment.",{min_setting_f:90,max_setting_f:160},["top",152]);
  }
  {
    const body=assembly();
    const { cylinder, port }=body;
    cylinder(brass,0,0,55,14,77);
    for(const z of [23,42,75,88]) cylinder(brass,0,0,z,16,7);
    cylinder(black,0,0,31,14.5,4);
    cylinder(black,0,0,55,5,29,"y");
    port("cw","Cold feed",cold,[0,0,110],U,diameter,"in");
    port("out","Trap seal supply",cold,[0,0,0],D,diameter,"out");
    add("trap-primer",93,"Watts","LFTP300T",brass,body,[32,32,110,12.7],"ES-LFTP300, ½ in threaded inlet and outlet. Single outlet version, verify vertical installation.",{minimum_psi:20,maximum_psi:80,trigger_drop_psi:10},["right",152]);
  }
  {
    const body=assembly();
    const { cylinder, box, port }=body;
    cylinder(brass,0,0,77,20,122);
    cylinder(brass,0,0,127,33,49);
    cylinder(brass,60,0,121,20,95,"x");
    cylinder(black,0,0,164,14,28);
    cylinder(grey,0,0,177,43.5,26);
    cylinder(steel,0,0,189,12,4);
    for(const [x,z] of [[0,48],[84,121]] as const) {
      cylinder(brass,x,0,z,24,50,"y");
      cylinder(brass,x,-23,z,9,36,"y");
      box(blue,x,-42,z,x?69:17,6,x?17:69);
    }
    for(const [x,z] of [[0,81],[50,121]] as const) {
      cylinder(brass,x,-20,z,7,32,"y");
      cylinder(steel,x,-35,z,5,9,"y");
    }
    port("in","Supply",cold,[0,0,0],D,diameter,"in");
    port("out","Protected service",cold,[124,0,121],R,diameter,"out");
    add("pvb",96,"Watts","LF800M4QT 1 in",brass,body,[191,89,191,25.4],"ES-LF800M4QT p. 3. 121 mm outlet elevation, 124 mm outlet reach, 87 mm canopy. Test cocks closed. Keep atmospheric opening clear.",{min_height_above_outlet_in:12},["top",305]);
  }
  return result;
}
