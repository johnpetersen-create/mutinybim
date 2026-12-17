// SPDX-License-Identifier: Apache-2.0
import { BUILTIN_LIBRARY_VERSION, productBody, type ParamDef, type PartConnector, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { allowance, length, mm, signal, textField } from "./showcase-coordination";

const inch = 25.4;
const metal = "electrical.emt_conduit";
const body = "electrical.luminaire_housing";
const lens = "electrical.luminaire_diffuser";
const bronze = "architecture.bronze_fixture";
const dark = "architecture.charcoal_metal";
const acuity = "https://img.acuitybrands.com/public-assets/catalog/";
type Fixture = Pick<PartTypeDefinition, "typeName" | "description" | "typeParams" | "typeValues" | "geometry" | "connectors" | "clearances">;

function lighting(
  model: string, document: string, notes: string, material: string,
  watts: number, lumens: number, position: PartConnector["position"], direction: PartConnector["direction"],
  geometry: PartTypeDefinition["geometry"], access: ReturnType<typeof allowance>,
): Fixture {
  const typeParams: ParamDef[] = [
    textField("manufacturer", "Manufacturer / basis"), textField("model", "Model / assembly"),
    textField("material_id", "Housing"), textField("cut_sheet", "Product literature"), textField("reference_notes", "Dimensional basis"),
    { name: "watts", label: "Input power", kind: "number", unit: "w", min: 0 },
    { name: "lumens", label: "Light output (lm)", kind: "number", min: 0 },
    { name: "voltage", label: "Project voltage", kind: "number", unit: "v", min: 120, max: 277 }, access.param,
  ];
  return {
    typeName: model, description: notes, geometry, typeParams, clearances: access.clearances,
    typeValues: { manufacturer: "Lithonia Lighting", model, material_id: material, cut_sheet: acuity + document,
      watts, lumens, voltage: 277, reference_notes: notes + " Wiring entries and trim details are schematic. Circuit VA assumes unity power factor.", service_depth: access.depth },
    connectors: [
      { id: "power", label: "Supply", domain: "electrical", systemKind: "power", shape: "none", flowDirection: "in",
        position, direction, voltage: mm("voltage"), poles: 1, flow: mm("watts"), loadClass: "lighting", continuous: true },
    ],
  };
}

export function troffer(): Fixture {
  const { box, cylinder, geometry } = productBody();
  const w = 47.75 * inch, d = 23.75 * inch, h = 3.25 * inch;
  box(body, 0, 0, 36, w - 34, d - 34, 60);
  for (const s of [-1, 1]) {
    box(body, 0, s * (d / 2 - 10), 4, w, 20, 8);
    box(body, s * (w / 2 - 10), 0, 4, 20, d - 40, 8);
    box(metal, s * 420, 0, 68, 20, d - 54, 4);
    box(body, 0, s * 86, 4, w - 40, 7, 8);
  }
  box(lens, 0, 0, 3, w - 40, d - 40, 6);
  box(metal, 0, 140, (66 + h) / 2, 360, 88, h - 66);
  for (const x of [-120, 120]) cylinder(dark, x, 140, h - 1, 11, 2);
  const f = lighting("Lithonia 2GTL4 40L LP835", "207809/gtl.pdf",
    "GTL 2×4 performance table, 3500 K. 47.75 × 23.75 × 3.25 in. Project emergency and switching options require separate selection.",
    body, 29.83, 3922, [-120, 140, h], [0, 0, 1], geometry, allowance("top", 125));
  f.connectors.push(signal("control", "Dimming", [120, 140, h], [0, 0, 1]));
  f.typeParams.push(length("length", "Tray length", w, w), length("width", "Tray width", d, d));
  Object.assign(f.typeValues, { length: w, width: d });
  return f;
}

export function downlight(lumenPackage: 1000 | 1500 = 1500): Fixture {
  const { box, cylinder, geometry } = productBody();
  const h = 5.6875 * inch;
  cylinder(body, 0, 0, 3, 3.75 * inch, 6);
  cylinder(lens, 0, 0, -1, 3.125 * inch, 2);
  cylinder(metal, 0, 0, 55, 88, 98);
  cylinder(body, 0, 0, 110, 66, 12);
  for (let x = -48; x <= 48; x += 12) box(metal, x, 0, (116 + h) / 2, 3, 74, h - 116);
  for (const s of [-1, 1]) {
    box(metal, 20, 107 * s, 19, mm("hanger_span"), 10, 22);
    box(metal, -85, 99 * s, 28, 45, 6, 42);
  }
  box(metal, 143, 0, 46, 95, 160, 80);
  box(body, 143, 0, 88, 98, 162, 4);
  for (const y of [-55, 0, 55]) cylinder(dark, 143, y, 91, 11, 2);
  const roof = lumenPackage === 1000;
  const f = lighting(roof ? "Lithonia LDN6 35/10 LO6AR MVOLT" : "Lithonia LDN6 35/15 MVOLT", "564909/ldn6.pdf",
    (roof ? "LDN6 35/10 LO6AR photometry, 987.1 lm at 10.44 W." : "LDN6 pp. 1, 4. 1500 lm package.") +
    " 6¼ in aperture, 7⅛ in ceiling opening and 7½ in trim. Bar hangers for 12–24 in centers.",
    body, roof ? 10.44 : 17.5, roof ? 987.1 : 1514, [143, -55, 92], [0, 0, 1], geometry, allowance("top", 100));
  f.connectors.push(signal("control", "Dimming", [143, 55, 92], [0, 0, 1]));
  f.typeParams.push(length("hanger_span", "Joist spacing", 12 * inch, 24 * inch), length("length", "Trim diameter", 190.5, 190.5), length("width", "Trim width", 190.5, 190.5));
  Object.assign(f.typeValues, { length: 190.5, width: 190.5, hanger_span: 16 * inch });
  return f;
}

export function sconce(rating: "P1" | "P2" = "P2"): Fixture {
  const { box, cylinder, geometry } = productBody();
  const w = 11.5 * inch, d = 7 * inch, h = 9 * inch;
  box(bronze, 0, 19.05, h / 2, w - 16, 38.1, h - 8);
  box(bronze, 0, d / 2 + 10, h - 38, w, d - 20, 76);
  box(bronze, 0, 67, 84, w - 32, 58, 138);
  box(dark, 0, 135, 148, w - 22, 72, 9);
  for (let x = -100; x <= 100; x += 40) {
    box(lens, x, 138, 140, 33, 50, 8);
    box(dark, x, 100, h - 5, 6, 135, 10);
  }
  for (const x of [-46, 46]) cylinder(metal, x, 2, 103, 12, 4, "y");
  const f = lighting(`Lithonia WDGE2 LED ${rating} 30K T3M`, "1008038/wdge2-led_precision_refractive_optic.pdf?abl_version=07%2f21%2f2026+04%3a06%3a17&DOC_Type=SPEC_SHEET",
    "WDGE2 pp. 1–2. 11½ W × 7 D × 9 H in with 1½ in return. Type III medium, 3000 K, 80 CRI. Verify emergency driver and actual photometry separately.",
    bronze, rating === "P1" ? 11 : 19, rating === "P1" ? 1205 : 1964, [-46, 0, 103], [0, -1, 0], geometry, allowance("left", 300));
  f.connectors.push(signal("control", "Lighting control", [46, 0, 103], [0, -1, 0]));
  f.typeParams.push(length("length", "Overall width", w, w), length("width", "Projection", d, d));
  Object.assign(f.typeValues, { length: w, width: d });
  return f;
}

export function siteLight(kind: "pole" | "bollard", finish: string): PartTypeDefinition {
  const pole = kind === "pole";
  const { box, cylinder, geometry } = productBody();
  if (pole) {
    // 16 ft pole plus a 24 in exposed pier is the project's 18 ft mounting height.
    const base = 24 * inch, top = base + 16 * 12 * inch;
    cylinder("civil.concrete_sidewalk", 0, 0, base / 2, 240, base);
    box(metal, 0, 0, base + 10, 10.5 * inch, 10.5 * inch, 20);
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      const k = Math.SQRT1_2 / 2;
      cylinder(metal, mm("bolt_circle", x * k), mm("bolt_circle", y * k), base - 140, 9.525, 18 * inch);
      cylinder(dark, mm("bolt_circle", x * k), mm("bolt_circle", y * k), base + 39, 18, 26);
    }
    cylinder(finish, 0, 0, (top + base + 20) / 2, 2 * inch, top - base - 20);
    box(dark, 51, 0, base + 500, 9, 57, 155);
    box(finish, 125, 0, top - 66, 202, 67, 66);
    box(finish, 370, 0, top - 43, 420, 280, 86);
    for (const y of [-80, 0, 80]) box(lens, 370, y, top - 90, 320, 70, 8);
  } else {
    cylinder(metal, 0, 0, 15, 3.9 * inch, 30);
    for (let i = 0; i < 3; i++) {
      const a = Math.PI * 2 * i / 3;
      cylinder(metal, 1.875 * inch * Math.cos(a), 1.875 * inch * Math.sin(a), -88, inch / 4, 11 * inch);
    }
    cylinder(finish, 0, 0, 434, 4 * inch, 808);
    cylinder(lens, 0, 0, 931, 92, 186);
    for (let i = 0; i < 5; i++) cylinder(finish, 0, 0, 848 + 40 * i, 4 * inch, 10);
    cylinder(finish, 0, 0, 1045.4, 4 * inch, 42.8);
  }
  const f = lighting(pole ? "18 ft site light · RSS 16 4B support" : "42 in project bollard · KBR8 body study",
    pole ? "47768/pole-rss.pdf" : "252374/kbr8-led.pdf", pole
      ? "RSS anchorage chart. 4 in steel pole, 10½ in square plate and ¾ × 18 in anchors. Pier, arm and 17 W Type V head are project design. Verify wind loads and foundation."
      : "KBR8 LED construction and anchorage. 8 in diameter, three ½ × 11 in bolts. Sheet states both 40 and 42 in. This study uses 42 in. 4 W / 400 lm is a project target outside the listed driver options.",
    finish, pole ? 17 : 4, pole ? 1950 : 400, [0, 0, 0], [0, 0, -1], geometry, allowance("front", 600));
  if (pole) {
    f.typeParams.push(length("bolt_circle", "Anchor bolt circle", 7.5 * inch, 8.5 * inch));
    f.typeValues.bolt_circle = 8 * inch;
  }
  return {
    ...f, familyName: pole ? "Exterior Site Light Pole" : "Exterior Lighted Bollard",
    category: "lighting_fixture", hosting: "floor", instanceParams: [], tagFields: ["mark"],
    symbol: pole ? [
      { kind: "circle", center: [0, 0], radius: 360 },
      { kind: "line", from: [-360, 0], to: [360, 0] },
      { kind: "line", from: [0, -360], to: [0, 360] },
    ] : [{ kind: "circle", center: [0, 0], radius: 160 }, { kind: "circle", center: [0, 0], radius: 75 }],
    source: { kind: "builtin", libraryVersion: BUILTIN_LIBRARY_VERSION },
  };
}
