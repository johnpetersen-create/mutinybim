// SPDX-License-Identifier: Apache-2.0
import { productBody, type Dim, type ParamDef, type PartConnector, type PartPrimitive, type PartTypeDefinition } from "@permitzip/bim-kernel";
import {
  ADA_CURB_RAMP_TYPE,
  CIVIL_MATERIAL,
  CONSTRUCTION_ENTRANCE_TYPE,
  DECIDUOUS_TREE_TYPE,
  DUMPSTER_ENCLOSURE_TYPE,
  EVERGREEN_TREE_TYPE,
  FDC_TYPE,
  FIRE_HYDRANT_TYPE,
  GATE_VALVE_TYPE,
  INLET_PROTECTION_TYPE,
  MANHOLE_TYPE,
  OUTFALL_TYPE,
  PIV_TYPE,
  SANITARY_CLEANOUT_TYPE,
  SANITARY_MANHOLE_TYPE,
  SHRUB_MASS_TYPE,
  SITE_BOLLARD_TYPE,
  STORM_INLET_TYPE,
  TAPPING_SLEEVE_TYPE,
  WATER_METER_VAULT_TYPE,
  UTILITY_SERVICE,
} from "@permitzip/bim-pack-civil";
import { CURATED_VISUAL_ASSETS, CURATED_VISUAL_ASSET_ID } from "../curated-visual-assets";

const IN = 25.4;

type Reference = { source: string; url: string; scope: string; additional?: string };
type LengthSetting = [string, string, number, number, number];

const iron = "architecture.charcoal_metal";
const plated = "architecture.galvanized_steel";
const enamel = "architecture.equipment_enamel";
const concrete = "architecture.concrete_slab";
const fdot = "https://www.fdot.gov/docs/default-source/design/standardplans/2028/idx/";
const mueller = "https://www.muellercompany.com/sites/muellercompany.com/files/uploads/media/";
const oldcastle = "https://oldcastleinfrastructure.com/wp-content/uploads/2018/11/";
const ncsu = "https://plants.ces.ncsu.edu/plants/";
const p = (param: string, scale = 1, add = 0): Dim => ({ param, scale, add });

function firstConnector(type: PartTypeDefinition) {
  const [connector] = type.connectors;
  if (!connector) throw new Error(`showcase: ${type.familyName} needs a connector`);
  return connector;
}

// A reference describes just the identified component of an assembly. Do not
// set manufacturer/model or listing fields for the whole installation.
function study(typeId: string, template: PartTypeDefinition, geometry: PartPrimitive[], ref: Reference,
  settings: LengthSetting[] = [], overrides: Partial<PartTypeDefinition> = {}) {
  const strings: [string, string, string][] = [
    ["design_basis", "Design reference", ref.source],
    ["reference_scope", "Dimensions and limitations", ref.scope],
  ];
  if (ref.url) strings.push(["cut_sheet", "Source document", ref.url]);
  if (ref.additional) strings.push(["related_reference", "Companion reference", ref.additional]);
  if (!template.typeValues.material_id) {
    const material = geometry[0]?.material;
    if (!material) throw new Error(`showcase: ${typeId} needs a material on its first shape`);
    strings.push(["material_id", "Primary material", material]);
  }
  const fields: ParamDef[] = strings.map(([name, label]) => ({ name, label, kind: "text" }));
  const dims: ParamDef[] = settings.map(([name, label, , min, max]) => ({ name, label, kind: "length", min, max }));
  const definition: PartTypeDefinition = {
    ...template, geometry,
    typeParams: [...template.typeParams, ...fields, ...dims],
    typeValues: { ...template.typeValues, ...Object.fromEntries(strings.map(([name, , value]) => [name, value])),
      ...Object.fromEntries(settings.map(([name, , value]) => [name, value])) },
    ...overrides,
  };
  return { typeId, definition };
}

function artwork(id: string) {
  const asset = CURATED_VISUAL_ASSETS.find(a => a.id === id);
  return asset ? { uri: asset.uri, format: asset.format ?? "glb" } : undefined;
}

// Fixed project pipe ends surround the manufacturer's shorter MJ body.
// 7334 and 7414, 8 in row: B = 10.5, F = 12.68, A = 21.5, J = 11.75.
function valve(variant: "water" | "fire" | "post") {
  const post = variant === "post";
  const z = post ? -1067 : 0;
  const end = post ? 220 : 200;
  const half = 5.25 * IN;
  const { geometry, box, cylinder } = productBody();
  cylinder(iron, 0, 0, z, 116, 2 * half, "x");
  for (const side of [-1, 1]) {
    cylinder(iron, side * (end + half) / 2, 0, z, 4.575 * IN, end - half, "x");
    cylinder(enamel, side * (half - 11), 0, z, 6.34 * IN, 22, "x");
    for (let j = 0; j < 6; j++) {
      const a = Math.PI * (j + 0.5) / 3;
      cylinder(plated, side * half, 5.875 * IN * Math.cos(a), z + 5.875 * IN * Math.sin(a), 9, 45, "x");
    }
  }
  cylinder(enamel, 0, 0, z + 120, 96, 330);
  for (const h of [175, 201]) box(enamel, 0, 0, z + h, 172, 16.36 * IN, 25);
  for (const x of [-65, 65]) for (const y of [-174, 174]) cylinder(plated, x, y, z + 188, 10, 76);
  cylinder(enamel, 0, 0, z + 325, 68, 128);
  cylinder(iron, 0, 0, z + 414, 85, 52);
  cylinder(enamel, 0, 0, z + 450, 42, 55);
  if (variant !== "water") cylinder(enamel, 0, 0, z + 438, 6 * IN, 15);
  box(iron, 0, 0, z + 21.5 * IN - 35, 2 * IN, 2 * IN, 70);
  if (post) {
    // Adjustable post length is a site dimension measured from its base.
    cylinder(iron, 0, 0, z + 498, 96, 100);
    cylinder(iron, 0, 0, p("post_extension", 0.5, z + 548), 2.4 * IN, p("post_extension"));
    const head = (delta: number) => p("post_extension", 1, z + 548 + delta);
    cylinder(enamel, 0, 0, head(65), 5.563 * IN / 2, 300);
    cylinder(enamel, 0, 0, head(298), 91, 190);
    for (const side of [-1, 1]) box(iron, 0, side * 89, head(302), 98, 15, 66);
    cylinder(iron, 0, 0, head(401), 104, 22);
    box(iron, 0, 0, head(423), 52, 52, 22);
  }
  const base = post ? PIV_TYPE : GATE_VALVE_TYPE;
  const water = variant === "water";
  return study(post ? "civil-piv" : water ? "civil-gate-valve" : "civil-fire-gate-valve", base, geometry, {
    source: post ? "Mueller A20806 E post and 7414 A valve" : water ? "Mueller A-2361 · 7334 A" : "Mueller 2361 with post plate · 7414 A",
    url: mueller + (post ? "a20806_rev-e.pdf" : water ? "7334_rev_a_web.pdf" : "7414_rev_a_web.pdf"),
    ...(post ? { additional: mueller + "7414_rev_a_web.pdf" } : {}),
    scope: "8 in MJ body. 10.5 in between ends, 12.68 in flange OD, six fasteners per end. Project tails meet the existing main. Confirm joint kits and listings." +
      (post ? " Adjustable 5.563 / 4.800 in post barrels. No supervisory switch specified." : ""),
  }, post ? [["post_extension", "Post extension from lower bell", 1830, 900, 3300]] : [], {
    typeName: post ? "8 in. gate with adjustable indicator post" : water ? base.typeName : "8 in. resilient wedge with indicator plate",
    connectors: base.connectors.map(c => ({ ...c, systemKind: water ? UTILITY_SERVICE.water : UTILITY_SERVICE.fireWater, role: "passthrough" })),
  });
}

function hose(id: string, label: string, position: [Dim, Dim, Dim], direction: [number, number, number],
  diameterIn: number, flowDirection: "in" | "out"): PartConnector {
  return { id, label, domain: "pipe", systemKind: UTILITY_SERVICE.fireWater, shape: "round", diameter: diameterIn * IN,
    position, direction, flowDirection, openAsDesigned: true };
}

// The original site lead is at local -1067. A project bury dimension moves
// the grade plane and all exposed hardware without moving that pipe endpoint.
function fireFixture(hydrant: boolean) {
  const { geometry, cylinder, box } = productBody();
  const grade = (offset: number) => p("bury", 1, offset - 1067);
  const ports: PartConnector[] = [];
  cylinder(iron, 0, 0, -1067, 105, 210);
  cylinder(iron, 0, 0, p("bury", 0.5, -1067), hydrant ? 100 : 60, p("bury"));
  if (hydrant) {
    cylinder(iron, -125, 0, -1067, 89, 250, "x");
    cylinder(iron, -235, 0, -1067, 135, 30, "x");
    for (const h of [22, 51]) cylinder(enamel, 0, 0, grade(h), 167, 28);
    cylinder(enamel, 0, 0, grade(343), 123, 558);
    cylinder(enamel, 0, 0, grade(454), 168, 242);
    for (const s of [-1, 1]) {
      cylinder(enamel, 0, 163 * s, grade(18 * IN), 64, 118, "y");
      cylinder(iron, 0, 228 * s, grade(18 * IN), 52, 12, "y");
      ports.push(hose(s < 0 ? "hose_s" : "hose_n", "Hose nozzle", [0, 234 * s, grade(18 * IN)], [0, s, 0], 2.5, "out"));
    }
    cylinder(enamel, 175, 0, grade(18 * IN), 83, 122, "x");
    cylinder(iron, 244, 0, grade(18 * IN), 74, 16, "x");
    ports.push(hose("pumper", "Pumper nozzle", [252, 0, grade(18 * IN)], [1, 0, 0], 4.5, "out"));
    cylinder(enamel, 0, 0, grade(638), 145, 32);
    for (let j = 0; j < 5; j++) cylinder(enamel, 0, 0, grade(667 + 26 * j), 132 - 17 * j, 26);
    box(iron, 0, 0, grade(784 + (32 * IN - 784) / 2), 44, 44, 32 * IN - 784);
    ports.unshift({ ...firstConnector(FIRE_HYDRANT_TYPE), role: "load" });
  } else {
    cylinder(iron, 0, 100, -1067, 60, 200, "y");
    cylinder(plated, 0, 0, grade(15), 125, 30);
    cylinder(plated, 0, 0, grade(250), 76, 470);
    const reach = Math.sqrt((7.25 * IN) ** 2 - 90 ** 2);
    cylinder(plated, 0, 0, grade(24 * IN - 69), 69, 254, "x");
    for (const s of [-1, 1]) {
      cylinder(plated, s * 90, -reach / 2, grade(24 * IN - 69), 47, reach, "y");
      cylinder(iron, s * 90, -reach + 15, grade(24 * IN - 69), 57, 30, "y");
      ports.push(hose(s < 0 ? "hose_w" : "hose_e", "Fire department inlet", [s * 90, -reach, grade(24 * IN - 69)], [0, -1, 0], 2.5, "in"));
    }
    ports.unshift({ ...firstConnector(FDC_TYPE), role: "source", flowDirection: "out" });
  }
  return study(hydrant ? "civil-fire-hydrant" : "civil-fdc", hydrant ? FIRE_HYDRANT_TYPE : FDC_TYPE, geometry, hydrant ? {
    source: "Mueller Super Centurion 250 · A-423 · FH-133 G", url: mueller + "fh-133_rev-g.pdf",
    scope: "6 in MJ shoe. 18 in nozzle center and 32 in overall above grade. Project nozzle sizes and connector projections require local thread confirmation.",
  } : {
    source: "Potter Roemer 5761 · PR-5761 pp. 1–2", url: "https://assets.morrisgroupint.com/assets/918c6acd-6eba-4b27-96d7-f5947695b830.pdf",
    scope: "4 in × two 2½ in double clapper. 24 in overall, 7¼ in swing radius. Project riser, elbow and inlet spacing. Verify local threads and check valve.",
  }, [["bury", "Main center below grade", 1707, 600, 3500]], { connectors: ports });
}

function tappingSleeve() {
  const { geometry, cylinder, box } = productBody();
  // ROMAC SST table, 4 in outlet, 5.60–19.30 in range. Project 9.05 in pipe OD.
  const pipe = 9.05 * IN / 2;
  cylinder(iron, 0, 0, 0, pipe, 600, "x");
  cylinder(plated, 0, 0, 0, pipe + 6, 16 * IN, "x");
  for (const side of [-1, 1]) {
    box(plated, 0, side * (pipe + 15), 0, 16 * IN, 38, 28);
    for (let i = -2; i <= 2; i++) cylinder(iron, i * 3 * IN, side * (pipe + 21), 0, 9, 100);
  }
  const face = pipe + 4 * IN;
  cylinder(plated, 0, pipe + 2 * IN, 0, 2.25 * IN, 4 * IN, "y");
  cylinder(iron, 0, face - 13, 0, 115, 26, "y");
  cylinder(iron, 0, (face + 350) / 2, 0, 66, 350 - face, "y");
  cylinder(enamel, 0, (face + 350) / 2, 94, 48, 188);
  box(iron, 0, (face + 350) / 2, 199, 50, 50, 22);
  return study("civil-tapping-sleeve", TAPPING_SLEEVE_TYPE, geometry, {
    source: "Romac SST · 4 in tap · catalog 6-2", url: "https://www.romac.net/CATALOG/SST-SSTIII-Dimensions.pdf",
    additional: "https://www.romac.net/Submittals/SST/sst-di-flg-sub.pdf",
    scope: "16 in sleeve, 10 bolts, 4 in branch rise. Project 8 in main and short valve envelope. Verify actual OD, valve face length and restraint before procurement.",
  }, [], { typeName: "8 in. × 4 in. wet tap", connectors: TAPPING_SLEEVE_TYPE.connectors.map(c => c.id === "branch" ? { ...c, diameter: 4 * IN } : c) });
}

function meterVault() {
  // Fixed wall penetrations at ±914 keep the 4 in site service in place.
  const { geometry, cylinder, box } = productBody();
  const h = p("vault_depth", 1, -250);
  const z = p("vault_depth", -0.5);
  for (const side of [-1, 1]) {
    box(concrete, 0, side * 547, z, 1828, 125, h);
    box(concrete, side * 852, 0, z, 124, 969, h);
    cylinder(enamel, side * 390, 0, -900, 99, 210, "x");
    cylinder(iron, side * 390, 0, -790, 35, 220);
    cylinder(plated, side * 390, 0, -675, 98, 16);
  }
  box(concrete, 0, 0, p("vault_depth", -1, 62.5), 1828, 1219, 125);
  for (const side of [-1, 1]) {
    box(concrete, side * 620, 0, -62.5, 588, 1219, 125);
    box(concrete, 0, side * 467.75, -62.5, 652, 283.5, 125);
  }
  box(iron, 0, 0, -18, 650, 650, 36);
  box(plated, 0, -252, 4, 120, 18, 8);
  cylinder(iron, 0, 0, -900, 57, 1828, "x");
  cylinder(plated, 0, 0, -900, 136, 328, "x");
  cylinder(iron, 0, 0, -758, 82, 100);
  return study("civil-water-meter-vault", WATER_METER_VAULT_TYPE, geometry, {
    source: "Project vault · Town of Cary 4 in meter arrangement reference", url: oldcastle + "450-810MV-4-Cary.pdf",
    scope: "Project 1828 × 1219 mm outside envelope, 4 in service, access cover and meter placeholders. Drawing shows a larger installation. Check required valve spacing, clearances, drainage and local utility standards.",
  }, [["vault_depth", "Vault depth", 1524, 1250, 3000]]);
}

function cleanout() {
  const { geometry, cylinder, box } = productBody();
  cylinder(iron, 0, 0, -900, 84, 400, "x");
  cylinder(iron, 0, 0, p("riser", 0.5, -960.5), 84, p("riser", 1, -121));
  cylinder(enamel, 0, 0, p("riser", 1, -970), 105, 102);
  cylinder(plated, 0, 0, p("riser", 1, -909.5), 119, 19);
  box(iron, 0, 0, p("riser", 1, -897), 42, 42, 6);
  return study("civil-sanitary-cleanout", SANITARY_CLEANOUT_TYPE, geometry, {
    source: "Zurn Z1400 · 6 in no-hub top reference", url: "https://files.zurn.com/spec-sheets/z1400.pdf",
    scope: "Use C = 210 and E = 121 mm for the cleanout head. Riser, cover envelope and through lateral are project geometry. Verify site loading and exterior exposure.",
  }, [["riser", "Pipe center to grade", 2120, 350, 4000]]);
}

function drainage(kind: "sanitary" | "storm" | "inlet" | "outfall") {
  const { geometry, cylinder, box } = productBody();
  const sanitary = kind === "sanitary";
  const template = sanitary ? SANITARY_MANHOLE_TYPE : kind === "inlet" ? STORM_INLET_TYPE : kind === "outfall" ? OUTFALL_TYPE : MANHOLE_TYPE;
  const base = sanitary ? 0 : -600;
  const top = (offset: number) => p("barrel_height", 1, base + offset);
  const part = (id: string, height: number, ref: Reference) => study(id, template, geometry, ref, [], {
    instanceParams: [...template.instanceParams, { name: "barrel_height", label: "Base to finished rim", kind: "length", default: height, min: 1200, max: 10000 }],
  });
  if (kind === "inlet") {
    const mid = p("barrel_height", 0.5, base + 50);
    box(concrete, 0, 0, base + 75, 1244.6, 914.4, 150);
    for (const s of [-1, 1]) {
      box(concrete, s * 21.5 * IN, 0, mid, 6 * IN, 24 * IN, p("barrel_height", 1, -250));
      box(concrete, 0, s * 15 * IN, mid, 49 * IN, 6 * IN, p("barrel_height", 1, -250));
      box(iron, 0, s * 12.5 * IN, top(-50), 39 * IN, IN, 100);
    }
    for (let i = 0; i < 14; i++) box(iron, (i - 6.5) * 37 * IN / 15, 0, top(-20), 14, 24 * IN, 40);
    return part("civil-inlet-grate", 2094, { source: "FDOT 425-052 · sheet 2 · Type C", url: fdot + "425-052e.pdf",
      scope: "24 × 37 in opening and 6 in precast walls. Set depth at each rim. Grate profiles, penetrations and reinforcement require shop drawings." });
  }
  if (kind === "outfall") {
    box(concrete, -160, 0, base + 100, 1520, 2130, 200);
    box(concrete, 475, 0, p("barrel_height", 0.5, base + 100), 250, 2130, p("barrel_height", 1, -200));
    for (const s of [-1, 1]) box(concrete, -285, s * 970, p("barrel_height", 0.25, base + 150), 1270, 190, p("barrel_height", 0.5, -100));
    cylinder(iron, 320, 0, 300, 255, 60, "x");
    cylinder(concrete, 320, 0, 300, 229, 66, "x");
    return part("civil-outfall-hw", 1795, { source: "Project 18 in outfall · FDOT 430-011 detail family", url: "https://www.fdot.gov/design/standardplans/current",
      scope: "Project dimensions. U-shaped concrete wall and apron with indicated pipe face only. No hydraulic, energy dissipation or rebar design." });
  }
  cylinder(concrete, 0, 0, p("barrel_height", 0.5, base - 50), 735, p("barrel_height", 1, -380));
  cylinder(concrete, 0, 0, base + 70, 815, 140);
  cylinder(concrete, 0, 0, top(-180), 755, 120);
  cylinder(concrete, 0, 0, top(-90), 416, 60);
  cylinder(iron, 0, 0, top(-43), 375, 34);
  cylinder(plated, 0, 0, top(-13), 318, 26);
  for (let i = -2; i <= 2; i++) box(iron, 0, i * 87, top(1), 490, 12, 2);
  return part(sanitary ? "civil-sanitary-manhole" : "civil-manhole-48", sanitary ? 2320 : 1921, {
    source: sanitary ? "Oldcastle SC San MH · W-MH-21" : "FDOT 425-015 · manhole tops",
    url: sanitary ? oldcastle + "MA_TEL_xxVaries_40-50-DIA-Sanitary-Manhole-Suffolk-County_125691.pdf" : fdot + "425-015.pdf",
    scope: "Project 48 in nominal chamber with base, riser, seat and cover envelopes. Ports retain design invert references. Confirm wall thickness, pipe openings, reinforcement and lid load class.",
  });
}

function enclosure() {
  const { box, cylinder, geometry } = productBody();
  const masonry = CIVIL_MATERIAL.cmuMasonry;
  const width = p("pad_width");
  box(concrete, 0, 0, 75, width, 3660, 150);
  box(masonry, 0, 1730, 1050, width, 200, 1800);
  box(concrete, 0, 1730, 1990, width, 230, 80);
  for (const side of [-1, 1]) {
    const wall = p("pad_width", side * 0.5, -side * 100);
    box(masonry, wall, -100, 1050, 200, 3260, 1800);
    box(concrete, wall, -100, 1990, 230, 3260, 80);
    cylinder(iron, wall, -1760, 1090, 54, 1880);
    box(CIVIL_MATERIAL.darkBronzeMetal, p("pad_width", side * 0.25, -side * 86), -1790, 1080, p("pad_width", 0.5, -244), 42, 1660);
    for (const h of [350, 1060, 1750]) box(plated, p("pad_width", side * 0.25, -side * 86), -1818, h, p("pad_width", 0.5, -244), 14, 44);
  }
  return study("civil-dumpster-enclosure", DUMPSTER_ENCLOSURE_TYPE, geometry, {
    source: "Showcase site detail · CMU enclosure", url: "",
    scope: "Project-specific 3660 mm deep slab, 200 mm walls, coping, twin leaves and posts. Verify hauler clearance, hinges, foundations and wind loading.",
  }, [["pad_width", "Enclosure width", 3660, 2500, 7000]], {
    symbol: [{ kind: "rect", center: [0, 0], size: [width, 3660] }, ...DUMPSTER_ENCLOSURE_TYPE.symbol.slice(1)],
  });
}

function ramp() {
  const { box, geometry } = productBody();
  const width = p("ramp_width");
  box(CIVIL_MATERIAL.concreteSidewalk, 0, 0, 40, width, 1829, 80);
  box(CIVIL_MATERIAL.adaTactileYellow, 0, -609.5, 86, width, 610, 12);
  for (const side of [-1, 1]) box(concrete, p("ramp_width", side * 0.5, side * 75), 0, 65, 150, 1829, 130);
  return study("civil-ada-curb-ramp", ADA_CURB_RAMP_TYPE, geometry, {
    source: "FDOT 522-002 · curb ramps and detectable warnings", url: fdot + "522-002.pdf",
    scope: "5 ft project width, full-width 610 mm warning zone. Plan and flat coordination envelope only. Slope, flares, drainage and tactile dome layout require site detailing.",
  }, [["ramp_width", "Clear approach width", 1524, 1220, 3600]], {
    typeName: "Curb ramp · 6 ft approach and warning strip",
    symbol: [{ kind: "rect", center: [0, 0], size: [width, 1829] }, { kind: "rect", center: [0, -609.5], size: [width, 610] }, ...ADA_CURB_RAMP_TYPE.symbol.slice(2)],
  });
}

function bollard() {
  const { cylinder, geometry } = productBody();
  const paint = CIVIL_MATERIAL.safetyYellowSteel;
  const radius = 6.625 * IN / 2;
  cylinder(concrete, 0, 0, p("embedment", -0.5), 220, p("embedment"));
  cylinder(paint, 0, 0, p("exposure", 0.5, -8), radius, p("exposure", 1, -16));
  cylinder(paint, 0, 0, p("exposure", 1, -8), radius - 4, 16);
  for (const d of [85, 130]) cylinder(plated, 0, 0, p("exposure", 1, -d), radius + 0.5, 20);
  return study("civil-site-bollard", SITE_BOLLARD_TYPE, geometry, {
    source: "Reliance R-1007-06 · pipe diameter reference", url: "https://www.reliance-foundry.com/shop/bollard/pipe/6-inch/steel-pipe-bollard-6-inch-dia",
    scope: "6⅝ in OD. Site-selected exposed length, bands and concrete embedment. No impact rating or engineered footing implied.",
    // No 3D file: one has a fixed height, and this pipe is as tall as its type says.
  }, [["exposure", "Height above grade", 42 * IN, 600, 2000], ["embedment", "Foundation depth", 900, 300, 2000]]);
}

function erosion(entrance: boolean) {
  const { box, geometry } = productBody();
  if (entrance) {
    const length = p("pad_length");
    box(iron, 0, 0, 2, 6096, length, 4);
    box(CIVIL_MATERIAL.crushedStone, 0, 0, p("stone_depth", 0.5, 4), 6096, length, p("stone_depth"));
    return study("civil-esc-ce", CONSTRUCTION_ENTRANCE_TYPE, geometry, {
      source: "US EPA · Construction Track-Out Controls", url: "https://www.epa.gov/system/files/documents/2021-11/bmp-construction-track-out-controls.pdf",
      scope: "Project 20 ft approach. Gravel over filter cloth. Minimum stone thickness 6 in. Size to the site traffic and local permit.",
    }, [["pad_length", "Stabilized length", 15240, 3000, 30000], ["stone_depth", "Stone layer", 180, 152.4, 600]], {
      symbol: [{ kind: "rect", center: [0, 0], size: [6096, length] }, ...[-1, 1].map(s => ({
        kind: "line" as const, from: [-3048, p("pad_length", s / 2)] as [Dim, Dim], to: [3048, p("pad_length", -s / 2)] as [Dim, Dim],
      }))],
    });
  }
  box(iron, 0, 0, p("sack_depth", -0.5), 890, 560, p("sack_depth"));
  for (const side of [-1, 1]) {
    box(plated, 0, side * 304, 0, 990, 24, 26);
    box(plated, side * 480, 0, 0, 28, 590, 26);
    box(iron, side * 411, 0, 24, 20, 160, 28);
  }
  return study("civil-esc-ip", { ...INLET_PROTECTION_TYPE, typeValues: { material_id: iron } }, geometry, {
    source: "US EPA · Storm Drain Inlet Protection", url: "https://www.epa.gov/system/files/documents/2021-11/bmp-storm-drain-inlet-protection.pdf",
    scope: "Project basket envelope sized for the Type C opening. Support bars and lifting straps are indicative. Verify fabric, bypass flow, inlet depth and manufacturer fit.",
  }, [["sack_depth", "Basket depth", 500, 200, 900]], {
    typeName: "Grate inlet protection · suspended basket",
  });
}

function landscape(kind: "deciduous" | "evergreen" | "shrub") {
  const shrub = kind === "shrub";
  const evergreen = kind === "evergreen";
  const base = shrub ? SHRUB_MASS_TYPE : evergreen ? EVERGREEN_TREE_TYPE : DECIDUOUS_TREE_TYPE;
  const { cylinder, geometry } = productBody();
  const material = shrub ? CIVIL_MATERIAL.foliageShrub : evergreen ? CIVIL_MATERIAL.foliageEvergreen : CIVIL_MATERIAL.foliageDeciduous;
  const height = (s: number) => p("plant_height", s);
  const span = (s: number) => p("canopy_width", s);
  const stem = evergreen ? 0.12 : shrub ? 0 : 0.39;
  if (!shrub) cylinder(CIVIL_MATERIAL.treeBark, 0, 0, height(stem / 2), p("trunk_caliper", 0.5), height(stem));
  const rings = evergreen ? [1, 0.93, 0.81, 0.72, 0.58, 0.45, 0.31, 0.16] : [0.67, 0.86, 1, 0.94, 0.74, 0.46];
  const thickness = (1 - stem) / rings.length;
  rings.forEach((scale, i) => cylinder(material, 0, 0, height(stem + (i + 0.5) * thickness), span(scale / 2), height(thickness)));
  const outline = Array.from({ length: 48 }, (_, i): [Dim, Dim] => {
    const angle = i * Math.PI / 24;
    const r = 0.5 - (evergreen ? 0.08 : 0.04) * (1 - Math.cos(angle * (evergreen ? 12 : 8)));
    return [span(r * Math.cos(angle)), span(r * Math.sin(angle))];
  });
  const ref = shrub ? { source: "NC State Extension · Inkberry", url: ncsu + "ilex-glabra/" }
    : evergreen ? { source: "NC State Extension · Green Giant", url: ncsu + "thuja-green-giant/" }
    : { source: "NC State Extension · Red maple and northern red oak", url: ncsu + "acer-rubrum/", additional: ncsu + "quercus-rubra/" };
  return study(shrub ? "civil-shrub-mass" : "civil-tree-" + kind, base, geometry, {
    ...ref, scope: "Species reference only. Installed height, spread and caliper follow the project planting schedule. Canopy silhouettes are schematic, not growth predictions.",
  }, [], {
    instanceParams: [
      { name: "plant_height", label: "Plant height", kind: "length", min: 100, default: shrub ? 762 : evergreen ? 2438.4 : 3657.6 },
      { name: "canopy_width", label: "Canopy spread", kind: "length", min: 100, default: shrub ? 914.4 : evergreen ? 3048 : 6096 },
      ...(!shrub ? [{ name: "trunk_caliper", label: "Trunk caliper", kind: "length" as const, min: 1, default: (evergreen ? 2 : 2.5) * IN }] : []),
    ],
    symbol: [{ kind: "polyline", points: outline, closed: true }, ...base.symbol.slice(1)],
    ...(shrub ? {} : { visualAsset: artwork(evergreen ? CURATED_VISUAL_ASSET_ID.evergreenCypress : CURATED_VISUAL_ASSET_ID.deciduousTree) }),
  });
}

export function showcaseCivilTypes() {
  return [
    drainage("inlet"), drainage("storm"), drainage("outfall"),
    fireFixture(true), valve("water"), valve("fire"), valve("post"), fireFixture(false),
    tappingSleeve(), meterVault(), drainage("sanitary"), cleanout(),
    enclosure(), ramp(), bollard(), erosion(true), erosion(false),
    landscape("deciduous"), landscape("evergreen"), landscape("shrub"),
  ];
}
