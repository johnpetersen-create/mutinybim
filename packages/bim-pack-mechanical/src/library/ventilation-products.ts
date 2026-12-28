import {
  productBody, productOption, type Dim, type LibraryEntry, type ParamDef,
  type PartConnector, type PartTypeDefinition, type ProductOption,
} from "@permitzip/bim-kernel";
import { MECHANICAL_MATERIAL as metal } from "../materials";

const aluminum = "architecture.aluminum_frame";
const dark = "architecture.charcoal_metal";
const steel = metal.galvanizedDuct;
const p = (param: string, scale = 1, add = 0): Dim => ({ param, scale, add });
const cfm = p("airflow");
const literature = "https://content.greenheck.com/public/DAMProd/Original/10002/";

/** A new equipment family can be copied for coordination, or selected with
 * a specific rating and cut sheet. Keep both ids stable for pinned projects. */
export function family(
  version: string, key: string, name: string,
  values: PartTypeDefinition["typeValues"], params: ParamDef[],
  symbol: PartTypeDefinition["symbol"], data: ProductOption, hosting?: LibraryEntry["hosting"],
): LibraryEntry[] {
  const base: LibraryEntry = {
    id: "builtin:" + key + "@1",
    ...(hosting ? { hosting } : {}),
    definition: {
      familyName: name, typeName: "Coordination template", category: key.startsWith("gravity-") ? "duct_accessory" : "mechanical_equipment",
      typeParams: params, typeValues: values, instanceParams: [{ name: "serves", label: "Serves", kind: "text" }],
      geometry: data.geometry, connectors: data.connectors ?? [], symbol, tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: version },
    },
  };
  return [base, productOption(base, data)];
}

export function rating(name: string, label: string, unit: ParamDef["unit"], min = 0, max?: number): ParamDef {
  return { name, label, unit, kind: unit === "mm" ? "length" : "number", min, ...(max === undefined ? {} : { max }) };
}

const atCurb = (z: number): Dim => p("curb_height", 1, z);

/** The selected damper is the routable inlet. The spun shroud discharges
 * through a continuous open annulus, represented by an atmospheric port. */
function roof(version: string, powered: boolean) {
  const { box, cylinder, geometry } = productBody();
  const cap = powered ? 432 : 483, diameter = powered ? 552 : 521;
  const height = powered ? 371 : 184;
  const damper = powered ? 254 : 203.2;
  const throat = powered ? 344 : 210;
  const ring = powered ? 146 : 82;
  const side = cap - 32;
  for (const s of [-1, 1]) {
    box(steel, s * (side - 20) / 2, 0, p("curb_height", 0.5), 20, side, p("curb_height"));
    box(steel, 0, s * (side - 20) / 2, p("curb_height", 0.5), side - 40, 20, p("curb_height"));
    box(aluminum, s * (cap - 4) / 2, 0, atCurb(-22), 4, cap, 44);
    box(aluminum, 0, s * (cap - 4) / 2, atCurb(-22), cap - 8, 4, 44);
    box(steel, s * (damper + 3) / 2, 0, 37, 3, damper + 6, 74);
    box(steel, 0, s * (damper + 3) / 2, 37, damper, 3, 74);
  }
  for (let i = -2; i <= 2; i++) box(dark, 0, i * damper / 5, 41, damper, 5, 52);
  box(aluminum, 0, 0, atCurb(-2), cap, cap, 4);
  cylinder(aluminum, 0, 0, atCurb(8), throat / 2 + 14, 16);
  cylinder(dark, 0, 0, atCurb(ring / 2), throat / 2, ring);
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    cylinder(aluminum, throat / 2 * Math.cos(angle), throat / 2 * Math.sin(angle), atCurb(ring / 2), 3, ring);
  }
  for (let i = 1; i <= 3; i++) cylinder(steel, 0, 0, atCurb(i * ring / 4), throat / 2 + 1, 3);
  const edge = diameter / 2;
  cylinder(dark, 0, 0, atCurb(ring), edge - 4, 4);
  cylinder(aluminum, 0, 0, atCurb(ring + 4), edge, 6);
  cylinder(aluminum, 0, 0, atCurb(ring + 41), edge - 6, 72);
  cylinder(aluminum, 0, 0, atCurb(ring + 83), edge - 18, 12);
  if (powered) {
    cylinder(dark, 0, 0, atCurb(236), 211, 10);
    cylinder(aluminum, 0, 0, atCurb(299), 219, 116);
    cylinder(aluminum, 0, 0, atCurb(364), 204, 14);
    box(steel, 180, 0, atCurb(-83), 76, 130, 128);
  } else cylinder(aluminum, 0, 0, atCurb(height - 6.5), edge - 34, 13);
  const ports: PartConnector[] = [
    { id: "inlet", label: "Square damper", domain: "duct", systemKind: "exhaust_air", shape: "rect", width: damper, height: damper,
      position: [0, 0, 0], direction: [0, 0, -1], flowDirection: "in", flow: cfm, endType: "mechanical.flanged" },
    { id: "discharge", label: "Open discharge", domain: "duct", systemKind: "exhaust_air", shape: "round", diameter: throat,
      position: [edge, 0, atCurb(ring + 4)], direction: [1, 0, 0], flowDirection: "out", flow: cfm, endType: "mechanical.atmosphere", openAsDesigned: true },
  ];
  if (powered) ports.push(
    { id: "power", label: "Motor supply", domain: "electrical", systemKind: "power", voltage: 115, poles: 1, role: "load", motorHp: 0.1, loadClass: "motor",
      position: [218, 20, atCurb(-83)], direction: [1, 0, 0], shape: "none", flowDirection: "in" },
    { id: "controls", label: "Remote speed input", domain: "electrical", systemKind: "electrical.controls",
      position: [218, -20, atCurb(-83)], direction: [1, 0, 0], shape: "none", flowDirection: "in", openAsDesigned: true },
  );
  const values = { airflow: powered ? 332 : 300, curb_height: 305, cap_width: cap, cover_diameter: diameter, damper_size: damper, head_height: height };
  return family(version, powered ? "exhaust-roof-080" : "gravity-relief-8", powered ? "Downblast roof exhaust fan" : "Gravity relief hood", values, [
    rating("airflow", "Design exhaust", "cfm", 0, powered ? 551 : undefined),
    rating("curb_height", "Field curb height", "mm", 180, 1200),
    rating("cap_width", "Cap width", "mm"), rating("cover_diameter", "Cover diameter", "mm"),
    rating("damper_size", "Square damper", "mm"), rating("head_height", "Head height", "mm"),
  ], [{ kind: "rect", center: [0, 0], size: [cap, cap] }, { kind: "circle", center: [0, 0], radius: edge }, { kind: "rect", center: [0, 0], size: [damper, damper] }], {
    manufacturer: "Greenheck", model: powered ? "G-080-VG" : "GRSR-8", material: aluminum, geometry, connectors: ports,
    sheet: literature + (powered ? "GGB_catalog.pdf" : "GravityVentilators_catalog.pdf"),
    reference: (powered ? "G / GB p. 17. 10 in damper, 13½ in roof opening. 332 CFM at 0.5 in wg, 1725 rpm. Check selected motor and operating point."
      : "Gravity ventilators p. 14. Relief configuration, 8 in damper and 8¼ in throat. Confirm pressure loss at project airflow.") +
      " Field curb, screen, discharge and wiring locations are schematic. Check curb fit and site access.",
    access: ["top", 610],
  });
}

function cabinet(version: string) {
  const { box, geometry, cylinder } = productBody();
  const w = 356, d = 302, h = 286;
  box(steel, 0, 0, h / 2, w, d, h);
  for (const s of [-1, 1]) {
    box(dark, 0, s * 152, 143, 209, 2, 209);
    box(steel, 0, s * 163.5, 43, 203, 25, 3);
    box(steel, 0, s * 163.5, 243, 203, 25, 3);
    box(steel, s * 100, 0, 288, 28, 254, 4);
    box(steel, s * 100, 0, 296, 4, 254, 14);
    for (const x of [-100, 100]) box(steel, x, s * 163.5, 143, 3, 25, 197);
    for (const y of [-119, 119]) cylinder(dark, s * 108, y, 290, 4, 1);
  }
  box(dark, 179, 0, 127, 2, 266, 228);
  box(steel, 181, 0, 127, 3, 261, 223);
  box(steel, -182, -68, 163, 8, 115, 101);
  for (const y of [-105, 105]) for (const z of [40, 214]) cylinder(dark, 184, y, z, 4, 3, "x");
  const connectors: PartConnector[] = [
    { id: "power", label: "115 V motor", domain: "electrical", systemKind: "power", voltage: 115, poles: 1,
      position: [-186, -68, 163], direction: [-1, 0, 0], shape: "none", flowDirection: "in", role: "load", loadClass: "motor", flow: 115 * 1.33 },
  ];
  for (const s of [-1, 1]) connectors.push({
    id: s === 1 ? "inlet" : "discharge", label: s === 1 ? "Inlet" : "Discharge", domain: "duct", systemKind: "exhaust_air",
    shape: "rect", width: 203.2, height: 203.2, endType: "mechanical.slip", position: [0, s * 176, 143],
    direction: [0, s, 0], flowDirection: s === 1 ? "in" : "out", flow: cfm,
  });
  return family(version, "cabinet-exhaust-390", "Inline cabinet exhaust fan", { airflow: 339, watts: 161, width: w, depth: d, height: h }, [
    rating("airflow", "Design exhaust", "cfm", 0, 400), rating("watts", "Max input", "w"),
    rating("width", "Cabinet width", "mm"), rating("depth", "Cabinet depth", "mm"), rating("height", "Cabinet height", "mm"),
  ], [{ kind: "rect", center: [0, 0], size: [w, d] }, { kind: "line", from: [-w / 2, d / 2], to: [w / 2, -d / 2] }], {
    manufacturer: "Greenheck", model: "CSP-A390", geometry, material: steel, connectors,
    sheet: literature + "SPCSP_catalog.pdf", access: ["right", 914],
    reference: "SP / CSP p. 10. 8 × 8 in collars, 1 in projections. 339 CFM at 0.5 in wg. 1,350 rpm, 1.33 A at 115 V. Entry and collar centers schematic. Confirm fan curve and actual electrical load.",
  }, "ceiling_space");
}

export function ventilationFamilies(version: string): LibraryEntry[] {
  return [...roof(version, true), ...roof(version, false), ...cabinet(version)];
}
