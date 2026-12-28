import {
  connectionTypeSchema, productBody, productOption,
  type ConnectionTypeEntry, type LibraryEntry, type PartConnector,
} from "@permitzip/bim-kernel";

const ratings = [
  { kw: 18, amps: 21.7, elements: 3 },
  { kw: 24, amps: 28.9, elements: 6 },
];
export const commercialHeaterConnections: ConnectionTypeEntry[] = ratings.map(({ kw }) => connectionTypeSchema.parse({
  type: "connection_type", designator: "DRE52-" + kw, description: "Gold Series DRE-52, " + kw + " kW",
  trade: "plumbing", voltage: 480, poles: 3, loadVa: kw * 1000, loadClass: "heating", continuous: true,
  quantities: { sizes: { cw: '1-1/4"', hw: '1-1/4"' } },
}));

/** AOSCE15300 p. 2. Use the dimensioned inches. The metric column is
 * labelled MM but contains centimetres (e.g. 55¾ in / 142). */
export function commercialHeaters(starters: readonly LibraryEntry[]): LibraryEntry[] {
  const original = starters.find(r => r.id === "builtin:plumbing-water-heater-electric-tank@1");
  if (!original) throw new Error("The commercial water heaters start from the electric tank heater, and the plumbing library has none.");
  const inch = 25.4, diameter = 21.75 * inch, r = diameter / 2, h = 55.75 * inch, d = 27 * inch;
  const inlet = 5.25 * inch, relief = h - 190, panel = r - d;
  const enamel = "plumbing_gas.equipment_enamel_grey", trim = "plumbing_gas.stainless_304";
  const dark = "plumbing_gas.black_steel", brass = "plumbing_gas.brass_bronze";
  return ratings.map(({ kw, amps, elements }) => {
    const { geometry, cylinder, box } = productBody();
    cylinder(dark, 0, 0, 18, r - 13, 36);
    cylinder(enamel, 0, 0, h / 2, r - 4, h - 72);
    for (const end of [0, h - 36]) {
      cylinder(trim, 0, 0, end + 18, r, 36);
      cylinder(dark, 0, 0, end + 18, r + 1, 4);
    }
    for (const x of [-101, 101]) {
      cylinder(dark, x, 0, h, 27, 4);
      cylinder(brass, x, 0, h + 4, 18, 5);
    }
    // Control compartment with hinges and latches. Element positions and
    // field fittings are indicative. There is no dedicated return nozzle.
    box(enamel, 0, (panel - 170) / 2, h / 2, 424, -panel - 170, h - 110);
    box(dark, 0, panel, h / 2, 415, 4, h - 118);
    box(enamel, 0, panel - 4, h / 2, 406, 6, h - 128);
    for (const z of [101, h / 2, h - 101]) {
      cylinder(trim, -205, panel - 7, z, 9, 55);
      cylinder(dark, 178, panel - 10, z, 9, 8, "y");
    }
    for (let i = 0; i < elements; i++) cylinder(brass, -44, -r + 84, 218 + i * (h - 436) / (elements - 1), 20, 168, "y");
    box(trim, 78, panel - 9, h - 259, 111, 4, 202);
    cylinder(trim, 140, panel + 62, h - 45, 29, 20);
    cylinder(brass, 0, 0, h + 11, 21, 22);
    cylinder(brass, 0, r, inlet, 21, 38, "y");
    cylinder(brass, 0, r + 24, relief, 16, 65, "y");
    cylinder(brass, 0, r + 52, relief - 14, 17, 55);
    box(trim, 0, r + 46, relief + 21, 7, 64, 5);
    cylinder(brass, -r - 9, 0, inlet, 16, 55, "x");
    cylinder(dark, -r - 20, 0, inlet + 25, 22, 6);
    const water = { param: "connection_size" };
    const connectors: PartConnector[] = [
      { id: "cw", label: "Cold inlet", systemKind: "domestic_cold_water", domain: "pipe", shape: "round", position: [0, r + 19, inlet], direction: [0, 1, 0], diameter: water, endType: "plumbing_gas.threaded", flowDirection: "in" },
      { id: "hw", label: "Hot outlet", systemKind: "domestic_hot_water", domain: "pipe", shape: "round", position: [0, 0, h + 22], direction: [0, 0, 1], diameter: water, endType: "plumbing_gas.threaded", flowDirection: "out" },
      { id: "tp_relief", label: "T&P discharge", systemKind: "indirect_waste", domain: "pipe", shape: "round", position: [0, r + 69, relief - 18], direction: [0, 1, 0], diameter: 19.05, endType: "plumbing_gas.threaded", flowDirection: "out" },
      { id: "drain", label: "Service drain valve", systemKind: "indirect_waste", domain: "pipe", shape: "round", position: [-r - 36.5, 0, inlet], direction: [-1, 0, 0], diameter: 19.05, endType: "plumbing_gas.threaded", flowDirection: "out", openAsDesigned: true },
      { id: "power", label: "480 V three phase", systemKind: "power", domain: "electrical", shape: "none", position: [140, panel + 62, h - 35], direction: [0, 0, 1], voltage: 480, poles: 3, loadClass: "heating", continuous: true, role: "load", flowDirection: "in", flow: { param: "input_watts" } },
    ];
    const entry = productOption(original, {
      manufacturer: "A. O. Smith", model: "DRE-52-" + kw, material: enamel, geometry, connectors,
      sheet: "https://assets.hotwater.com/damroot/Original/10001/AOSCE15300.pdf",
      reference: "Gold Series AOSCE15300 pp. 1–4. 50 gal, " + elements + " elements, " + amps + " A at 480 V three phase. 1¼ in NPT top hot and low rear cold at 5¼ in. Connect recirculation at field piping. Verify service drain thread, relief valve, conduit and fitting projections.",
      values: { width: diameter, depth: d, height: h, input_watts: kw * 1000, capacity_gal: 50, default_connection_type: "DRE52-" + kw, connection_size: 31.75 },
      access: ["front", 914],
    });
    entry.definition.typeParams.push(
      { name: "capacity_gal", label: "Nominal capacity (gal)", kind: "number", unit: "none", min: 1 },
      { name: "input_watts", label: "Input power", kind: "number", unit: "w", min: 1 },
    );
    entry.definition.symbol = [
      { kind: "circle", center: [0, 0], radius: r, fill: "mask" },
      { kind: "rect", center: [0, (panel - 170) / 2], size: [424, -panel - 170] },
      { kind: "circle", center: [0, 0], radius: 21 },
    ];
    return entry;
  });
}
